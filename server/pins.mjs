/**
 * Pinned code: which code files belong to a canvas item, and whether they
 * changed since someone last checked that the item still fits them.
 *
 * Each item with pins has one small file, pins/<item id>.json, so two people or
 * agents working on different items never edit the same file:
 *   { "formatVersion": 1, "item": "doc-login", "files": [
 *     { "id": "pin-…", "path": "src/login.ts", "fingerprint": "…", "checked": "<time>", "by": "ui" } ] }
 * `fingerprint` is the content at the last check (see `fingerprint` in code.mjs).
 *
 * The state of a pin is worked out each time and never stored, so nobody can
 * forget to update it:
 *   ok       the file is as it was at the last check
 *   changed  its content differs: the item is stale until someone checks it
 *   moved    the path is gone, but one file with the same content exists: `now`
 *   missing  the path is gone: the item is stale
 */
import path from "node:path";
import { fingerprint, isSecretFile } from "./code.mjs";
import { JdcError, newId } from "./util.mjs";
import { FORMAT_VERSION } from "./schemas.mjs";

const list = (v) => (Array.isArray(v) ? v : []);

/** Item id -> index entry of its pin file. When two files name the same item, the first by path counts; `problems` reports the other. */
export function pinFiles(ws) {
  const out = new Map();
  for (const e of [...ws.index.values()].filter((e) => e.type === "pins" && !e.errors.length).sort((a, b) => (a.path < b.path ? -1 : 1))) if (!out.has(e.data.item)) out.set(e.data.item, e);
  return out;
}

const printOf = (ws, e) => { const bytes = ws.cache.get(e.path); return bytes ? (e.fingerprint ??= fingerprint(bytes)) : null; };

function pinState(ws, pin) {
  const e = ws.index.get(pin.path);
  if (e) return { state: printOf(ws, e) === pin.fingerprint ? "ok" : "changed" };
  const same = [...ws.index.values()].filter((x) => x.type === "file" && path.posix.extname(x.path) === path.posix.extname(pin.path) && printOf(ws, x) === pin.fingerprint);
  return same.length === 1 ? { state: "moved", now: same[0].path } : { state: "missing" };
}

/** The pins of one item with their states, for the API. */
export function describePins(ws, id, entry = pinFiles(ws).get(id)) {
  const item = ws.index.get(ws.byId.get(id));
  const files = list(entry?.data.files).map((pin) => ({ path: pin.path, ...pinState(ws, pin), checked: pin.checked ?? null, by: pin.by ?? null }));
  return { item: id, title: item?.title ?? null, path: item?.path ?? null, type: item?.type ?? null, stale: files.some((f) => f.state === "changed" || f.state === "missing"), files };
}

/** Every item with pins, by path. */
export function allPins(ws) {
  const key = (p) => p.path ?? "~" + p.item;
  return [...pinFiles(ws)].map(([id, e]) => describePins(ws, id, e)).filter((p) => p.files.length).sort((a, b) => (key(a) < key(b) ? -1 : 1));
}

/** Ids of the items whose code changed, for the marks in lists. */
export const staleIds = (ws) => new Set(allPins(ws).filter((p) => p.stale).map((p) => p.item));

export function pinProblems(ws) {
  const out = [], used = pinFiles(ws);
  for (const e of ws.index.values()) {
    if (e.type !== "pins" || e.errors.length) continue;
    const add = (message) => out.push({ path: e.path, id: e.id, severity: "warning", message });
    if (used.get(e.data.item) !== e) add(`${used.get(e.data.item).path} already holds the pins of "${e.data.item}". This file is not used.`);
    else if (!ws.byId.has(e.data.item)) add(`Holds pins of "${e.data.item}", which does not exist.`);
    else for (const f of describePins(ws, e.data.item, e).files) if (f.state === "missing") add(`Pinned file "${f.path}" does not exist.`);
  }
  return out;
}

/** The file a path means, when it can be pinned. */
function pinnable(ws, given) {
  const e = ws.resolve(String(given ?? ""));
  if (e.type !== "file") throw new JdcError("INVALID_INPUT", `"${e.path}" is part of the canvas. Use a link for that; pins are for code files.`);
  if (isSecretFile(e.path)) throw new JdcError("INVALID_INPUT", `"${e.path}" looks like a file that holds secrets, so it cannot be pinned.`);
  if (!ws.cache.has(e.path)) throw new JdcError("INVALID_INPUT", `"${e.path}" is not a text file, or is too large.`);
  return e;
}

/**
 * Change the pins of an item: { item, add: [paths], remove: [paths], check }.
 * `check: true` says the item still fits its code as it is now; `check: [paths]`
 * says so for some files. Adding a file counts as checking it. A moved file gets
 * its new path. A missing file stays as it is until it is removed.
 */
export async function changePins(ws, body, actor) {
  const item = ws.resolve(body.item);
  if (!["doc", "board", "erd"].includes(item.type)) throw new JdcError("INVALID_INPUT", `"${item.path}" is not a document, board or ERD.`);
  const add = list(body.add).map((p) => pinnable(ws, p));
  const entry = pinFiles(ws).get(item.id);
  const data = entry ? structuredClone(entry.data) : { formatVersion: FORMAT_VERSION, item: item.id, files: [] };
  const now = new Date().toISOString();
  const same = (a, b) => String(a).replace(/\\/g, "/").replace(/^\.\//, "") === b;
  const fit = (pin, e) => Object.assign(pin, { path: e.path, fingerprint: printOf(ws, e), checked: now, by: actor });
  for (const p of list(body.remove)) {
    const i = data.files.findIndex((f) => same(p, f.path));
    if (i < 0) throw new JdcError("NOT_FOUND", `"${p}" is not pinned to "${item.title}".`);
    data.files.splice(i, 1);
  }
  if (Array.isArray(body.check)) for (const p of body.check) if (!data.files.some((f) => same(p, f.path))) throw new JdcError("NOT_FOUND", `"${p}" is not pinned to "${item.title}".`);
  for (const pin of data.files) {
    if (body.check !== true && !list(body.check).some((p) => same(p, pin.path))) continue;
    const s = pinState(ws, pin);
    if (s.state !== "missing") fit(pin, ws.index.get(s.now ?? pin.path));
  }
  for (const e of add) {
    let pin = data.files.find((f) => f.path === e.path);
    if (!pin) data.files.push(pin = { id: newId("pin") });
    fit(pin, e);
  }
  if (!add.length && !list(body.remove).length && !body.check) throw new JdcError("INVALID_INPUT", "Pass add, remove or check.");
  if (entry || data.files.length) {
    const rel = entry?.path ?? (await ws.uniquePath("pins", pinFileName(item.id), ".json"));
    await ws.writeRaw(rel, Buffer.from(JSON.stringify(data, null, 2) + "\n"), { actor, ifRevision: entry?.rev });
  }
  return describePins(ws, item.id);
}

/** Item ids are usually safe as file names; "path:docs/a.md" and others lose their special characters. */
const pinFileName = (id) => id.toLowerCase().replace(/[^0-9a-z_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "item";
