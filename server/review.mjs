/**
 * Agent review: hold an agent's changes until the person keeps or rejects them.
 *
 * While review is on, everything an agent does goes to a draft: a second
 * Workspace in .jdc/review/draft that starts as a copy of the open one. The
 * agent reads, searches and checks its own draft with the usual commands, and
 * the real files do not move. The proposal is simply how the draft differs from
 * its base, so there is no list of edits that could go out of step.
 *
 * Folder layout (nothing here is a source of truth for the workspace):
 *   .jdc/review/draft/         what the agent sees and changes
 *   .jdc/review/base/          text files as they were when the draft got them
 *   .jdc/review/state.json     status, title, and per file which version it started from
 *   .jdc/review/decision.json  the person's last answer, for the agent to read
 *
 * The person can go on working meanwhile. A file the agent has not touched
 * follows the real one (`sync`). For a file both changed, base, draft and live
 * text go to the app, which merges piece by piece (src/review/pieces.mjs) and
 * sends back the finished content (`decide`). So the rules for merging exist
 * once, in the app, and not in each service.
 *
 * What the person keeps becomes one entry on the timeline (timeline.mjs), with
 * the reasons the agent gave when it submitted.
 *
 * What it cannot do: stop a program that edits the real files directly.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { Workspace, itemTypeOf, textOf } from "./workspace.mjs";
import { addEntry } from "./timeline.mjs";
import { atomicWrite, newId, replaceFile, JdcError } from "./util.mjs";

/** Added to each answer to a held change, so an agent knows even if its AGENTS.md is older than this feature. */
export const HELD = "Held for review: the person sees this change and decides. Your own jdc commands already show it. When everything is ready, run: jdc review submit --title \"...\" --why \"...\" --decisions \"...\" --risks \"...\" --wait";

const now = () => new Date().toISOString();
const readJson = async (file) => { try { return JSON.parse(await fs.readFile(file, "utf8")); } catch { return null; } };

/** Title of a file for a person. A pins file only knows the id of its item. */
function titleIn(ws, e) {
  const item = e.type === "pins" ? ws.index.get(ws.byId.get(e.data?.item)) : null;
  return item ? `Pinned code of "${item.title}"` : e.title;
}

export class Review {
  /**
   * @param {Workspace} live the open workspace
   * @param {(event: object) => void} emit tells the UI that the proposal changed
   */
  constructor(live, emit) {
    this.live = live;
    this.emit = emit;
    this.dir = path.join(live.root, ".jdc", "review");
    this.draft = null; // Workspace, or null while nothing is held
    this.state = null; // { id, status, title, message, startedAt, updatedAt, base, and from submit: why, decisions, risks, agent }
    this.decision = null;
    this.queue = Promise.resolve();
  }

  /** Pick up a proposal that was waiting when the app closed. */
  async load() {
    this.decision = await readJson(path.join(this.dir, "decision.json"));
    const state = await readJson(path.join(this.dir, "state.json"));
    if (!state?.base) return;
    this.state = state;
    await this.openDraft();
  }

  async openDraft() {
    const root = await this.live.ownFolder("review", "draft");
    this.draft = new Workspace(root);
    this.draft.fallbackRoot = this.live.root;
    await this.draft.scan(); // no watcher: only this class and the agent's commands change it
  }

  /** Run one task at a time: a sync between an agent's read and its write would mix two states. */
  run(task) {
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }

  save() { return atomicWrite(path.join(this.dir, "state.json"), JSON.stringify(this.state, null, 2) + "\n"); }

  // ------------------------------------------------------------------ the draft

  /** The workspace an agent's request works on. Call inside `run`. */
  async workspaceFor(write) {
    if (!this.draft && write) {
      await fs.rm(this.dir, { recursive: true, force: true });
      this.state = { id: newId("prop"), status: "working", title: null, message: null, startedAt: now(), updatedAt: now(), base: {} };
      await this.openDraft();
      for (const rel of this.live.dirs) { await fs.mkdir(path.join(this.draft.root, rel), { recursive: true }); this.draft.dirs.add(rel); }
    }
    if (!this.draft) return this.live;
    await this.sync();
    return this.draft;
  }

  /** Make the draft's copy of one file the same as the real one, or absent when that is gone. */
  async take(rel) {
    const live = this.live.index.get(rel);
    const target = path.join(this.draft.root, rel), base = path.join(this.dir, "base", rel);
    this.draft.removeFromIndex(rel);
    if (!live) {
      await fs.rm(target, { force: true });
      await fs.rm(base, { force: true });
      delete this.state.base[rel];
    } else {
      const bytes = this.live.cache.get(rel);
      // Each file is replaced in one step. A crash that left it missing or half
      // written would look as if the agent had deleted or changed it.
      if (bytes) {
        await replaceFile(target, (tmp) => fs.writeFile(tmp, bytes));
        await replaceFile(base, (tmp) => fs.writeFile(tmp, bytes));
      } else {
        // Images and other large files: a link costs no space. Saves replace
        // files instead of writing into them, so the original stays as it is.
        const real = path.join(this.live.root, rel);
        await replaceFile(target, (tmp) => fs.link(real, tmp).catch(() => fs.copyFile(real, tmp)));
      }
      const copy = await this.draft.indexFile(rel);
      for (let d = path.posix.dirname(rel); d !== "."; d = path.posix.dirname(d)) this.draft.dirs.add(d);
      this.state.base[rel] = { rev: live.rev, draft: copy?.rev ?? null, id: live.id, title: live.title };
    }
    if (rel === "links.json") await this.draft.loadLinks();
  }

  /** Bring files that the agent has not touched up to date with the real ones. */
  async sync() {
    const { base } = this.state;
    const stale = [];
    for (const rel of new Set([...Object.keys(base), ...this.live.index.keys()])) {
      const from = base[rel], live = this.live.index.get(rel)?.rev, draft = this.draft.index.get(rel)?.rev;
      if (from?.rev === live) continue;
      if (draft === from?.draft || draft === live) stale.push(rel);
    }
    // Gone files first: a moved file's id must be free before its new path is read.
    stale.sort((a, b) => Number(this.live.index.has(a)) - Number(this.live.index.has(b)));
    for (const rel of stale) await this.take(rel);
    if (stale.length) await this.save();
  }

  /** After an agent's write: remember it and tell the UI. */
  async touched() {
    this.state.updatedAt = now();
    if (this.state.status === "sent_back") this.state.status = "working";
    await this.save();
    this.emit({ type: "review" });
  }

  // ------------------------------------------------------------------ the proposal

  /** Files that differ from their base. `draftRev`/`liveRev` are null when there is no such file. */
  changes() {
    if (!this.draft) return [];
    const { base } = this.state;
    const rev = (ws, rel) => ws.index.get(rel)?.rev ?? null;
    const row = (rel, change, from = null) => {
      const e = this.draft.index.get(rel);
      return { path: rel, from, change, type: itemTypeOf(rel), id: e ? e.id : base[rel].id, title: e ? titleIn(this.draft, e) : base[rel].title, draftRev: rev(this.draft, rel), liveRev: rev(this.live, from ?? rel) };
    };
    const out = [];
    const gone = Object.keys(base).filter((rel) => !this.draft.index.has(rel));
    for (const [rel, e] of this.draft.index) {
      if (base[rel]) { if (base[rel].draft !== e.rev) out.push(row(rel, "modified")); continue; }
      // The same item under another path was moved. Items without an id of their own are recognised by content.
      const at = gone.findIndex((g) => (e.id && !e.id.startsWith("path:") ? base[g].id === e.id : base[g].draft === e.rev));
      out.push(at < 0 ? row(rel, "added") : row(rel, "moved", gone.splice(at, 1)[0]));
    }
    for (const rel of gone) out.push(row(rel, "deleted"));
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** The proposal and the last decision. `full` adds the base, draft and live text of each file for the review screen. */
  async describe({ full = false } = {}) {
    if (this.draft) await this.sync();
    const changes = this.changes();
    if (full) {
      const text = (ws, rel) => textOf(ws.cache.get(rel));
      for (const c of changes) {
        const old = c.from ?? c.path;
        c.base = this.state.base[old] ? await fs.readFile(path.join(this.dir, "base", old), "utf8").catch(() => null) : null;
        c.draft = text(this.draft, c.path);
        c.live = text(this.live, old);
        c.binary = [[c.draftRev, c.draft], [c.liveRev, c.live]].some(([r, t]) => r !== null && t === null);
      }
    }
    const { base: _, ...state } = this.state ?? {};
    return { proposal: changes.length ? { ...state, changes } : null, decision: this.decision };
  }

  /** The agent says it is done, what the proposal is about and why. A second submit keeps what it does not repeat. */
  async submit(body) {
    if (this.draft) await this.sync();
    if (!this.changes().length) throw new JdcError("INVALID_INPUT", "Nothing is held for review.");
    this.state.status = "ready";
    for (const key of ["title", "message", "why", "decisions", "risks", "agent"]) if (typeof body[key] === "string" && body[key]) this.state[key] = body[key];
    this.state.updatedAt = now();
    await this.save();
    this.emit({ type: "review", status: "ready" });
    return this.describe();
  }

  /**
   * Put a draft that the app made itself (the code scan, src/scan/) into review:
   * { title, message, why?, agent?, files: [{ path, content, ifRevision? }], pins: [{ item, add?, check? }] }.
   * A file with `ifRevision` replaces that version; without it, the file must be
   * new. It is all or nothing, and never mixes with changes already waiting.
   */
  async propose(body) {
    const { files, pins } = body;
    if (this.draft) await this.sync();
    if (this.changes().length) throw new JdcError("ALREADY_EXISTS", "Other changes are waiting for review. Keep or reject those first.");
    const list = (v) => (Array.isArray(v) ? v : []);
    for (const f of list(files)) {
      if (!["doc", "board", "erd"].includes(itemTypeOf(String(f.path)))) throw new JdcError("INVALID_INPUT", `"${f.path}" is not a document, board or ERD.`);
      if (!f.ifRevision && this.live.index.has(f.path)) throw new JdcError("ALREADY_EXISTS", `"${f.path}" already exists.`);
    }
    const draft = await this.workspaceFor(true);
    try {
      for (const f of list(files)) await draft.writeRaw(f.path, Buffer.from(String(f.content ?? "")), { actor: "scan", ifRevision: f.ifRevision });
      for (const p of list(pins)) await draft.changePins(p, "scan");
      this.state.by = "scan";
      return await this.submit(body);
    } catch (err) {
      await fs.rm(this.dir, { recursive: true, force: true, maxRetries: 5 });
      if (this.decision) await atomicWrite(path.join(this.dir, "decision.json"), JSON.stringify(this.decision, null, 2) + "\n");
      this.draft = null;
      this.state = null;
      throw err;
    }
  }

  // ------------------------------------------------------------------ the decision

  async record(action, { note, kept, rejected }) {
    const list = (v) => (Array.isArray(v) ? v : []);
    this.decision = { action, at: now(), title: this.state.title, note: note || null, kept: list(kept), rejected: list(rejected) };
    await atomicWrite(path.join(this.dir, "decision.json"), JSON.stringify(this.decision, null, 2) + "\n");
  }

  /** Return the whole proposal to the agent with a note. Nothing is written to the workspace. */
  async sendBack(body) {
    if (!this.changes().length) throw new JdcError("NOT_FOUND", "Nothing is held for review.");
    this.state.status = "sent_back";
    await this.record("sent_back", body);
    await this.save();
    this.emit({ type: "review" });
    return this.describe();
  }

  /**
   * Finish the listed files: write what the person kept, drop the rest.
   * Each file: { path, draftRev, liveRev, move?, take, content?, kept? }
   *   draftRev, liveRev  the versions the person looked at; if either changed since, nothing at all is written
   *   move               for a moved file: true to move the real one too
   *   take               "content" (write `content`), "draft" (the agent's file as it is), "delete" or "none"
   *   kept               sentences about what was kept in it, for the timeline
   * Files not listed, such as one the agent added a moment ago, keep waiting.
   */
  async decide(body) {
    if (this.draft) await this.sync();
    const waiting = new Map(this.changes().map((c) => [c.path, c]));
    const files = Array.isArray(body.files) ? body.files : [];
    for (const f of files) {
      const c = waiting.get(f.path);
      if (!c || c.draftRev !== (f.draftRev ?? null) || c.liveRev !== (f.liveRev ?? null)) throw new JdcError("REVISION_CONFLICT", `"${f.path}" changed while you were reviewing it. Nothing was written; look at it again.`, { path: f.path });
      if (!["content", "draft", "delete", "none"].includes(f.take)) throw new JdcError("INVALID_INPUT", `take must be content, draft, delete or none (got "${f.take}").`);
      if (f.move && this.live.index.has(c.path)) throw new JdcError("ALREADY_EXISTS", `"${c.path}" already exists.`);
    }
    if (!files.length) throw new JdcError("INVALID_INPUT", "files must list at least one held file.");
    const { title, message, why, decisions, risks, agent } = this.state, kept = [];
    for (const f of files) {
      const c = waiting.get(f.path);
      if (c.from && f.move) await this.live.move(c.from, c.path, "review");
      const target = c.from && !f.move ? c.from : c.path;
      // Large and binary files have no content revision to check against.
      const ifRevision = this.live.cache.has(target) ? c.liveRev : undefined;
      const write = (bytes) => this.live.writeRaw(target, bytes, { actor: "review", ifRevision });
      if (f.take === "content") await write(Buffer.from(String(f.content ?? "")));
      if (f.take === "draft" && c.draftRev !== null) await write(await fs.readFile(path.join(this.draft.root, c.path)));
      if (f.take === "delete" && this.live.index.has(target)) await this.live.deleteItem(target, { force: true }, "review");
      const moved = !!(c.from && f.move);
      if (f.take !== "none" || moved) kept.push({ type: c.type, id: c.id, title: c.title, change: c.from && !moved ? "modified" : c.change, path: target, from: c.from, kept: f.kept });
      if (c.from) await this.take(c.from);
      await this.take(c.path);
    }
    if (this.changes().length) {
      await this.record("finished", body);
      await this.save();
    } else {
      await fs.rm(this.dir, { recursive: true, force: true, maxRetries: 5 });
      await this.record("finished", body);
      this.draft = null;
      this.state = null;
    }
    this.emit({ type: "review" });
    let entry = null;
    if (kept.length) {
      try {
        entry = await addEntry(this.live, { source: "review", by: agent, title, message, why, decisions, risks, changes: kept, rejected: body.rejected });
      } catch (err) { throw new JdcError("IO_ERROR", `The changes were applied, but not written to the timeline: ${err.message}`); }
    }
    return { ...(await this.describe()), entry };
  }
}
