/**
 * Workspace store: everything J-D-C knows about one design folder.
 *
 * Source of truth is always the files in the folder. This class keeps an
 * in-memory index (titles, ids, revisions, search text, links, problems) that
 * is rebuilt from the files on open and refreshed when files change, whether
 * the change came from the app, the `jdc` CLI, or an agent editing files
 * directly.
 *
 * Item types are decided by file name:
 *   *.md          document (Markdown, optional frontmatter: id, title, type, status, tags)
 *   *.board.json  system design canvas
 *   *.erd.json    entity-relationship model
 *   timeline/<time>-<title>.md  timeline entry: what changed and why (timeline.mjs)
 *   links.json    typed links between item ids (workspace root)
 *   jdc.json      workspace manifest (workspace root)
 *   pins/*.json   code files pinned to an item, one file per item (pins.mjs)
 * Any other file is listed in the explorer and can be read or written as raw text.
 *
 * Safety rules (see AGENTS.md in a workspace):
 *   - every write is atomic and checked against the caller's revision when given;
 *   - the previous bytes of a file go to .jdc/history before it is overwritten,
 *     including when the overwrite happened outside the app;
 *   - deletes move files to .jdc/trash; nothing is permanently deleted here.
 *
 * Settings a developer may want to change are the constants below.
 */
import { promises as fs, watch as fsWatch, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { splitFrontmatter, parseFrontmatter, setFrontmatterKeys } from "./frontmatter.mjs";
import { SCHEMAS, FORMAT_VERSION, validate, checkSemantics, LINK_TYPES, STATUSES, DOC_KINDS } from "./schemas.mjs";
import { buildTraceability, countCriteria } from "./traceability.mjs";
import { isCode, isTest, gitignore, ImportFinder, linesOf, routesOf } from "./code.mjs";
import { allPins, changePins, describePins, pinProblems, staleIds } from "./pins.mjs";
import { buildPack, findItem } from "./pack.mjs";
import { buildImpact } from "./impact.mjs";
import { isEntryPath, listEntries, refuseEntry } from "./timeline.mjs";
import { revisionOf, newId, atomicWrite, replaceFile, exists, shortName, slugify, stripBom, renameFile, sleep, JdcError, safeResolve, toRel } from "./util.mjs";

/** Folders never scanned (dependencies, VCS, build output, J-D-C's own cache). */
const IGNORED_DIRS = new Set([".git", ".hg", ".svn", "node_modules", ".jdc", "dist", "build", "vendor", ".venv", "venv", "target", "__pycache__", ".next", ".cache"]);
/**
 * Files listed that are not part of the canvas, such as code. Documents, boards
 * and ERDs do not count, so that a large codebase never hides them.
 */
const MAX_FILES = 20000;
/** Stop looking after this many files of any kind: someone opened a whole disk. */
const MAX_WALK = 200000;
/** Text files larger than this are listed but not indexed or cached. */
const MAX_INDEX_BYTES = 2 * 1024 * 1024;
/**
 * Old versions kept per file: the newest ones, and before those one per hour of
 * work, up to the limit. Boards save every few seconds, so keeping only the
 * newest would lose yesterday's version within minutes.
 */
const HISTORY_NEWEST = 20;
const HISTORY_LIMIT = 100;
/** Longest name, in bytes, of a file or folder made from another name. File systems allow 255. */
const MAX_NAME = 200;
const TMP_FILE = /\.jdc-tmp-[0-9a-f]+$/;
/** Longer code files are left out of packs and the impact check. */
const MAX_CODE_BYTES = 400 * 1024;
/** Text of code sent to the page for one scan. A project with more is read in part, and the page says so. */
const MAX_SCAN_BYTES = 60 * 1024 * 1024;
/** Styles and data say nothing about tables, routes or parts, so a scan gets them without their text. */
const NO_SCAN_TEXT = /\.(css|scss|less|json)$/i, SCAN_ANYWAY = /(^|\/)(package|composer)\.json$/i;
const TEXT_EXT = new Set([".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".csv", ".sql", ".mmd", ".js", ".mjs", ".ts", ".tsx", ".jsx", ".css", ".html", ".xml", ".svg", ".php", ".py", ".sh", ".bat", ".toml", ".ini",
  ".mts", ".cts", ".cjs", ".vue", ".svelte", ".scss", ".less", ".rs", ".go", ".rb", ".java", ".kt", ".cs", ".swift", ".scala", ".dart", ".c", ".h", ".cc", ".cpp", ".hpp", ".prisma", ".graphql", ".proto", ".ps1"]);

export function itemTypeOf(rel) {
  const base = rel.split("/").pop().toLowerCase();
  if (rel === "jdc.json") return "workspace";
  if (rel === "links.json") return "links";
  if (/^pins\/[^/]+\.json$/.test(rel)) return "pins";
  if (base.endsWith(".board.json")) return "board";
  if (base.endsWith(".erd.json")) return "erd";
  if (isEntryPath(rel)) return "timeline";
  if (base.endsWith(".md") || base.endsWith(".markdown")) return "doc";
  return "file";
}

export function isTextPath(rel) {
  const ext = path.extname(rel).toLowerCase();
  return TEXT_EXT.has(ext) || /(^|\/)(readme|license|agents|claude)(\.\w+)?$|(^|\/)(\.gitignore|dockerfile|makefile)$/i.test(rel);
}

/** Folder each item type is created in by default. */
const DEFAULT_DIR = { doc: "docs", board: "boards", erd: "models" };
const ID_PREFIX = { doc: "doc", board: "board", erd: "erd" };

/**
 * Pull plain words out of a Markdown body for search (cheap, not a full renderer).
 * Hyphens and underscores inside a word stay, so "server-side" and "user_id" can be found.
 */
function markdownText(body) {
  return body.replace(/```[\s\S]*?```/g, (m) => m.replace(/```\w*/g, " ")).replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[#>*`|~]+|(?<![\p{L}\p{N}])[-_]+|[-_]+(?![\p{L}\p{N}])/gu, " ");
}

/**
 * Refuse a document status or kind that is not in the documented lists. Agents
 * and scripts only: the app's own editors offer the lists as menus. Files that
 * already hold another value stay as they are until someone sets that key.
 */
function checkDocMeta({ status, type }) {
  if (status != null && !STATUSES.includes(status)) throw new JdcError("INVALID_INPUT", `Status must be one of: ${STATUSES.join(", ")} (got "${status}").`);
  if (type != null && !DOC_KINDS.includes(type)) throw new JdcError("INVALID_INPUT", `Kind must be one of: ${DOC_KINDS.join(", ")} (got "${type}").`);
}

/** A hand-written file may hold a list or number where text belongs; one such title must not break search. */
const asText = (v) => (v == null || typeof v === "string" ? v : String(v));
const asList = (v) => (Array.isArray(v) ? v : []);

/** Relative .md links and [[id]] mentions inside a Markdown body. */
function markdownRefs(body, fromRel) {
  const refs = [];
  for (const m of body.matchAll(/\]\(([^)\s#]+\.(?:md|markdown|board\.json|erd\.json))(?:#[^)]*)?\)/gi)) {
    if (/^[a-z]+:/i.test(m[1])) continue;
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), decodeURIComponent(m[1])));
    refs.push({ kind: "path", target });
  }
  for (const m of body.matchAll(/\[\[([\w:.-]+)\]\]/g)) refs.push({ kind: "id", target: m[1] });
  return refs;
}

/**
 * Structured edits must not introduce broken structure, such as an edge to a
 * node that does not exist or a relationship to a missing field. Problems the
 * file already had are tolerated so an agent can still fix other things;
 * only errors that the edit itself would add are refused (nothing is saved).
 * Edits from the app's own editors skip this check: a person may pass through
 * a half-finished state (two fields with the same name while renaming), and
 * the editor shows those problems in place instead of losing the autosave.
 */
function rejectNewErrors(type, before, after) {
  const had = new Set(checkSemantics(type, before || {}).filter((p) => p.severity === "error").map((p) => p.message));
  const added = checkSemantics(type, after).filter((p) => p.severity === "error" && !had.has(p.message));
  if (added.length) throw new JdcError("INVALID_INPUT", `The change would break the ${type === "erd" ? "model" : "board"}; nothing was saved: ${added[0].message}`, { errors: added.map((p) => p.message) });
}

/** Text of a file, or null when it is not valid UTF-8. Showing such a file as UTF-8 and saving that would damage it. */
export function textOf(bytes) {
  if (!bytes) return null;
  const text = bytes.toString("utf8");
  return text.includes("\ufffd") && !Buffer.from(text).equals(bytes) ? null : text;
}

/** Folder name in .jdc/history of a file's old versions. "/" in its path becomes "__". */
const historyKey = (rel) => shortName(rel.replace(/\//g, "__"), MAX_NAME);

/** Which old versions to drop (see HISTORY_NEWEST). `names` start with the time and are sorted. */
export function outdated(names) {
  const older = names.slice(0, Math.max(0, names.length - HISTORY_NEWEST));
  const hour = (n) => n.slice(0, 13); // 2026-12-25T10
  // The first of an hour is what the file was before that hour's work.
  const keep = older.filter((n, i) => i === 0 || hour(older[i - 1]) !== hour(n));
  const kept = new Set(keep.slice(-(HISTORY_LIMIT - HISTORY_NEWEST)));
  return older.filter((n) => !kept.has(n));
}

/** Refuse a new folder that the app would never show. */
function refuseHidden(dir) {
  const name = dir.split("/").find((p) => IGNORED_DIRS.has(p));
  if (name) throw new JdcError("INVALID_INPUT", `J-D-C does not show folders named "${name}", so nothing can be put there. Choose another name.`);
}

function refusePointedAt(what, incoming) {
  if (incoming.length) throw new JdcError("BROKEN_REFERENCE", `${incoming.length} item(s) point to "${what}". Remove those links first, or pass force to delete anyway.`, { incoming });
}

export class Workspace {
  /**
   * @param {string} root absolute folder path
   * @param {(event: object) => void} emit receives change events for the UI (SSE)
   */
  constructor(root, emit = () => {}) {
    this.root = path.resolve(root);
    this.emit = emit;
    this.index = new Map(); // rel path -> entry
    this.byId = new Map(); // id -> rel path
    this.clashes = new Set(); // files whose id another file uses (entry.takenId)
    this.cache = new Map(); // rel path -> Buffer (last known bytes, for history of outside edits)
    this.dirs = new Set();
    this.links = [];
    this.linksRev = null;
    this.manifest = null;
    this.pending = new Map(); // rel -> timer (debounced watcher events)
    this.selfWrites = new Map(); // rel -> rev written by the app, to tell app writes from outside edits
    this.gone = []; // files another program removed a moment ago (see keepDeleted)
    this.reading = new Map(); // rel -> the last started read of it (see indexFile)
    this.watcher = null;
    this.dirWatchers = null; // Linux: folder -> its watcher
    this.truncated = false;
    this.fallbackRoot = null; // set for a review draft: also find history and trash of the real workspace
  }

  // ---------------------------------------------------------------- lifecycle

  async open() {
    const st = await fs.stat(this.root).catch(() => null);
    if (!st || !st.isDirectory()) throw new JdcError("NOT_FOUND", `Folder not found: ${this.root}`);
    await this.scan();
    this.startWatcher();
    return this;
  }

  close() {
    this.watcher?.close();
    clearInterval(this.pollTimer);
    for (const t of this.pending.values()) clearTimeout(t);
    if (this.gone.length) this.keepDeleted().catch(() => {});
  }

  /** Create jdc.json, AGENTS.md (only if absent) and the standard folders. */
  async init({ name, agentsGuide }) {
    const manifestPath = path.join(this.root, "jdc.json");
    if (!(await exists(manifestPath))) {
      const manifest = { formatVersion: FORMAT_VERSION, id: newId("ws"), name: name || path.basename(this.root), created: new Date().toISOString(), settings: {} };
      await this.writeRaw("jdc.json", Buffer.from(JSON.stringify(manifest, null, 2) + "\n"), { actor: "app" });
    }
    for (const dir of ["docs", "boards", "models", "assets"]) await fs.mkdir(path.join(this.root, dir), { recursive: true });
    if (!(await exists(path.join(this.root, "links.json")))) {
      await this.writeRaw("links.json", Buffer.from(JSON.stringify({ formatVersion: FORMAT_VERSION, links: [] }, null, 2) + "\n"), { actor: "app" });
    }
    if (agentsGuide && !(await exists(path.join(this.root, "AGENTS.md")))) {
      await this.writeRaw("AGENTS.md", Buffer.from(agentsGuide), { actor: "app" });
    }
    await this.scan();
    this.emit({ type: "tree" });
  }

  async scan() {
    // Requests come in while this runs, so the old index is never emptied. First
    // list what is there, then drop what is gone, then read the files. Dropping
    // goes first, or a moved file's id would still seem to be in use.
    this.truncated = false;
    const seen = new Set();
    const files = [];
    let looked = 0, other = 0;
    const walk = async (absDir) => {
      let entries;
      try { entries = await fs.readdir(absDir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        if (looked >= MAX_WALK) { this.truncated = true; return; }
        const abs = path.join(absDir, ent.name);
        const rel = toRel(this.root, abs);
        if (ent.isDirectory()) {
          if (IGNORED_DIRS.has(ent.name)) continue;
          seen.add(rel);
          this.dirs.add(rel);
          this.watchDir(rel); // before reading it, so nothing added meanwhile is missed
          await walk(abs);
        } else if (ent.isFile() && TMP_FILE.test(ent.name)) {
          // A crash in the middle of a save leaves its temporary file. The file it was for is whole, so remove it.
          const st = await fs.stat(abs).catch(() => null);
          if (st && Date.now() - st.mtimeMs > 3600_000) await fs.rm(abs, { force: true }).catch(() => {});
        } else if (ent.isFile()) {
          looked++;
          if (itemTypeOf(rel) === "file" && ++other > MAX_FILES) { this.truncated = true; continue; }
          seen.add(rel);
          files.push(rel);
        }
      }
    };
    await walk(this.root);
    for (const rel of [...this.dirs, ...this.index.keys()]) {
      if (seen.has(rel)) continue;
      if ((await exists(path.join(this.root, rel))) && this.spelledSo(rel)) continue; // made a moment ago
      this.dirs.delete(rel);
      this.outsideGone(rel);
    }
    for (const rel of files) await this.indexFile(rel, { quiet: true });
    await this.loadLinks();
  }

  startWatcher() {
    if (process.platform === "linux") {
      this.dirWatchers = new Map();
      this.watcher = { close: () => { for (const w of this.dirWatchers?.values() ?? []) w.close(); this.dirWatchers = null; } };
      for (const rel of ["", ...this.dirs]) this.watchDir(rel);
      return;
    }
    try {
      this.watcher = fsWatch(this.root, { recursive: true }, (_evt, filename) => { if (filename) this.queueFsChange(String(filename).split(path.sep).join("/")); });
      // Windows reports an error here when the workspace folder itself is deleted
      // or its drive is unplugged. Without a listener that would end the service.
      this.watcher.on("error", (err) => { this.watcher?.close(); this.startPolling(err); });
    } catch (err) {
      this.startPolling(err);
    }
  }

  /** Handle a file-system event a moment later, once a burst of events for the same file is over. */
  queueFsChange(rel) {
    if (rel.split("/").some((part) => IGNORED_DIRS.has(part))) return;
    if (TMP_FILE.test(rel)) return;
    clearTimeout(this.pending.get(rel));
    this.pending.set(rel, setTimeout(() => { this.pending.delete(rel); this.onFsChange(rel).catch(() => {}); }, 150));
  }

  /**
   * Linux only: watch one folder, not its subfolders. Node's own recursive mode
   * watches each file there, and in Node 22 it goes deaf to a file once that
   * file is replaced by a rename, which is how every save here works. A folder
   * watcher sees both replaced files and files edited in place.
   */
  watchDir(rel) {
    if (!this.dirWatchers || this.dirWatchers.has(rel)) return;
    try {
      const w = fsWatch(path.join(this.root, rel), (type, name) => {
        if (!name) return;
        const child = rel ? `${rel}/${name}` : String(name);
        // A folder that was removed or replaced needs a new watcher; onFsChange adds it.
        if (type === "rename") this.unwatchDir(child);
        this.queueFsChange(child);
      });
      w.on("error", (err) => { this.watcher?.close(); this.startPolling(err); });
      this.dirWatchers.set(rel, w);
    } catch (err) {
      if (err.code === "ENOENT") return; // removed in the meantime
      this.watcher?.close();
      this.startPolling(err); // for example, the system's limit on watchers is reached
    }
  }

  unwatchDir(rel) {
    for (const [dir, w] of this.dirWatchers ?? []) if (dir === rel || dir.startsWith(rel + "/")) { w.close(); this.dirWatchers.delete(dir); }
  }

  /** Recursive watching is unavailable on some file systems, or stopped; look every 2 s instead. */
  startPolling(err) {
    this.watcher = null;
    this.watchError = String(err.message || err);
    clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => this.poll().catch(() => {}), 2000);
  }

  /**
   * Is `rel` on disk with exactly this spelling? Windows and macOS find
   * "case.md" when the file is really "Case.md", so after such a rename the
   * event for the old name must count as a removal, not as a second file.
   */
  spelledSo(rel) {
    if (process.platform !== "win32" && process.platform !== "darwin") return true;
    let dir = this.root;
    for (const part of rel.split("/")) {
      let names = [];
      try { names = readdirSync(dir); } catch { /* counts as not there */ }
      if (!names.some((n) => n.normalize() === part.normalize())) return false;
      dir = path.join(dir, part);
    }
    return true;
  }

  async poll() {
    const before = new Map([...this.index].map(([k, v]) => [k, v.mtime]));
    const prevDirs = new Set(this.dirs);
    const prevCache = this.cache;
    await this.scan();
    this.cache = new Map([...prevCache, ...this.cache]);
    let changed = prevDirs.size !== this.dirs.size;
    for (const [rel, entry] of this.index) if (before.get(rel) !== entry.mtime) { changed = true; this.emit({ type: "changed", path: rel, id: entry.id, rev: entry.rev, actor: "outside" }); }
    for (const rel of before.keys()) if (!this.index.has(rel)) { changed = true; this.emit({ type: "removed", path: rel }); }
    if (changed) this.emit({ type: "tree" });
  }

  /**
   * Look at one file before changing it: another program may have written it a
   * moment ago, and building on the old content would undo that.
   */
  async catchUp(rel) {
    clearTimeout(this.pending.get(rel));
    this.pending.delete(rel);
    await this.onFsChange(rel);
  }

  /** Drop a file that is no longer on disk, and remember its content for `keepDeleted`. */
  outsideGone(rel) {
    const entry = this.index.get(rel), bytes = this.cache.get(rel);
    this.removeFromIndex(rel);
    if (!entry || entry.type === "file" || !bytes?.length) return;
    // The other half of a move can arrive a little later, so wait before calling it deleted.
    if (!this.gone.length) this.pending.set("", setTimeout(() => { this.pending.delete(""); this.keepDeleted().catch(() => {}); }, 300));
    this.gone.push({ entry, bytes });
  }

  /**
   * Another program deleted these files. The index still had their content, so
   * put it in the trash. A file that was only moved is not deleted. Other kinds
   * of files, such as source code, are left to Git.
   */
  async keepDeleted() {
    for (const { entry, bytes } of this.gone.splice(0)) {
      const missing = await fs.lstat(path.join(this.root, entry.path)).then(() => false, (err) => err.code === "ENOENT");
      const moved = this.byId.has(entry.id) || [...this.index.values()].some((o) => o.rev === entry.rev);
      // A folder that cannot be read right now, or an unplugged drive, is not a deletion.
      if (missing && !moved && (await exists(this.root))) await this.toTrash(entry.path, entry.id, "outside", (file) => fs.writeFile(file, bytes));
    }
  }

  /** Called (debounced) for every file-system event inside the workspace. */
  async onFsChange(rel) {
    const abs = path.join(this.root, rel);
    // No await in here or before the removal below: a save that ends in between would be undone in the index.
    const look = () => { try { const st = statSync(abs); return this.spelledSo(rel) ? st : null; } catch { return null; } };
    let st = look();
    // Windows can report a file as missing or unreadable while it is being replaced, so look twice.
    if (!st && (this.index.has(rel) || this.dirs.has(rel))) { await sleep(30); st = look(); }
    if (!st) {
      if (this.index.has(rel)) {
        const old = this.index.get(rel);
        this.outsideGone(rel);
        this.emit({ type: "removed", path: rel, id: old.id, actor: "outside" });
        this.emit({ type: "tree" });
      } else if (this.dirs.has(rel)) {
        for (const d of [...this.dirs]) if (d === rel || d.startsWith(rel + "/")) this.dirs.delete(d);
        for (const p of [...this.index.keys()]) if (p.startsWith(rel + "/")) this.outsideGone(p);
        this.emit({ type: "tree" });
      }
      return;
    }
    if (st.isDirectory()) {
      if (!this.dirs.has(rel) || (this.dirWatchers && !this.dirWatchers.has(rel))) { await this.scan(); this.emit({ type: "tree" }); }
      return;
    }
    const prevRev = this.index.get(rel)?.rev;
    const isNew = !prevRev;
    const prevBytes = this.cache.get(rel);
    const entry = await this.indexFile(rel);
    if (!entry) return;
    const selfRev = this.selfWrites.get(rel);
    if (selfRev === entry.rev || prevRev === entry.rev) return; // our own write, already announced, or nothing new
    if (prevBytes && revisionOf(prevBytes) !== entry.rev) await this.saveHistory(rel, prevBytes, "outside");
    if (rel === "links.json") await this.loadLinks();
    this.emit({ type: "changed", path: rel, id: entry.id, rev: entry.rev, actor: "outside" });
    if (isNew) {
      for (let d = path.posix.dirname(rel); d !== "." && !this.dirs.has(d); d = path.posix.dirname(d)) this.dirs.add(d);
      this.emit({ type: "tree" });
    }
  }

  removeFromIndex(rel) {
    const entry = this.index.get(rel);
    this.clashes.delete(rel);
    this.index.delete(rel);
    this.cache.delete(rel);
    if (entry?.id) this.releaseId(entry.id, rel);
  }

  /** `rel` no longer uses this id. If another file was waiting for it, that one gets it now. */
  releaseId(id, rel) {
    if (this.byId.get(id) !== rel) return;
    this.byId.delete(id);
    const heir = [...this.clashes].map((p) => this.index.get(p)).find((e) => e?.takenId === id);
    if (!heir) return;
    this.byId.delete(heir.id);
    this.byId.set(id, heir.path);
    this.clashes.delete(heir.path);
    heir.id = id;
    delete heir.takenId;
    heir.problems = heir.problems.filter((p) => !p.message.startsWith(`Id "${id}" is also used by `));
  }

  // ------------------------------------------------------------------ indexing

  /**
   * Read one file and (re)build its index entry. Reads of the same file wait
   * for each other: if an older read finished last, the index would hold old
   * content, and the next edit would build on that and undo newer work.
   */
  async indexFile(rel, options) {
    const before = this.reading.get(rel);
    const read = (async () => { await before?.catch(() => {}); return this.readIntoIndex(rel, options); })();
    this.reading.set(rel, read);
    try { return await read; } finally { if (this.reading.get(rel) === read) this.reading.delete(rel); }
  }

  async readIntoIndex(rel, { quiet = false } = {}) {
    const abs = path.join(this.root, rel);
    let st;
    try { st = await fs.stat(abs); } catch { return null; }
    const type = itemTypeOf(rel);
    const entry = { path: rel, type, id: null, title: path.basename(rel), rev: null, mtime: st.mtimeMs, size: st.size, kind: null, status: null, tags: [], text: "", refs: [], errors: [], problems: [] };
    const indexable = (type !== "file" || isTextPath(rel)) && st.size <= MAX_INDEX_BYTES;
    if (indexable) {
      const bytes = await fs.readFile(abs);
      entry.rev = revisionOf(bytes);
      this.cache.set(rel, bytes);
      const text = bytes.toString("utf8");
      try { this.describe(entry, text); } catch (err) { entry.errors.push(String(err.message || err)); }
    } else {
      entry.rev = `m${Math.round(st.mtimeMs).toString(36)}-${st.size.toString(36)}`;
    }
    // No await from here on: a request in between would not find the item by its id.
    const prev = this.index.get(rel);
    this.clashes.delete(rel);
    if (prev?.id && prev.id !== entry.id) this.releaseId(prev.id, rel);
    if (!entry.id) entry.id = type === "file" ? null : `path:${rel}`;
    if (entry.id) {
      const clash = this.byId.get(entry.id);
      if (clash && clash !== rel && this.index.has(clash)) {
        entry.problems.push({ severity: "error", message: `Id "${entry.id}" is also used by ${clash}. Give one of them a new id.` });
        entry.takenId = entry.id;
        this.clashes.add(rel);
        entry.id = `path:${rel}`;
      }
      this.byId.set(entry.id, rel);
    }
    this.index.set(rel, entry);
    if (!quiet && rel === "jdc.json") this.manifest = entry.data ?? this.manifest;
    return entry;
  }

  /** Fill title/id/search text/problems of an entry from file text. */
  describe(entry, text) {
    const { type, path: rel } = entry;
    if (type === "doc") {
      const { fm, body } = splitFrontmatter(text);
      const meta = parseFrontmatter(fm);
      entry.id = typeof meta.id === "string" && meta.id ? meta.id : null;
      const heading = /^#\s+(.+)$/m.exec(body);
      entry.title = asText(meta.title) || (heading ? heading[1].trim() : path.basename(rel).replace(/\.(md|markdown)$/i, ""));
      entry.kind = asText(meta.type) || "doc";
      entry.status = asText(meta.status) || null;
      entry.tags = Array.isArray(meta.tags) ? meta.tags : meta.tags ? [meta.tags] : [];
      entry.text = `${entry.title}\n${markdownText(body)}`;
      entry.refs = markdownRefs(body, rel);
      if (entry.kind === "requirement") entry.criteria = countCriteria(body);
      return;
    }
    if (type === "timeline") {
      // No refs: an entry tells what was true then. It must not keep an item from being deleted.
      const { fm, body } = splitFrontmatter(text);
      const meta = parseFrontmatter(fm);
      entry.id = typeof meta.id === "string" && meta.id ? meta.id : null;
      entry.title = asText(meta.title) || entry.title;
      entry.text = `${entry.title}\n${markdownText(body)}`;
      return;
    }
    if (type === "file") { entry.text = text.length < 200000 ? text : ""; return; }
    let data;
    try { data = JSON.parse(stripBom(text)); } catch (err) { entry.errors.push(`Invalid JSON: ${err.message}`); return; }
    entry.data = data;
    if (type === "workspace") { entry.id = "workspace"; entry.title = data.name || "Workspace"; this.manifest = data; }
    if (type === "links") { entry.id = "links"; entry.title = "Links"; }
    if (type === "pins") entry.title = `Pinned code of ${asText(data.item) ?? ""}`;
    const schema = SCHEMAS[type];
    if (schema) for (const e of validate(schema, data)) entry.errors.push(e);
    if (data.formatVersion > FORMAT_VERSION) entry.errors.push(`formatVersion ${data.formatVersion} is newer than this app supports (${FORMAT_VERSION}); the app will not save it.`);
    if (type === "board" || type === "erd") {
      entry.id = typeof data.id === "string" && data.id ? data.id : null;
      entry.title = asText(data.title) || path.basename(rel);
      entry.status = asText(data.status) || null;
      entry.kind = type;
      entry.tags = Array.isArray(data.tags) ? data.tags : [];
      if (!entry.errors.length) entry.problems.push(...checkSemantics(type, data));
      const words = [entry.title, data.description || ""];
      if (type === "board") {
        for (const n of asList(data.nodes)) { words.push(n.label || "", n.text || ""); if (n.ref) entry.refs.push({ kind: "id", target: n.ref, via: n.id }); }
        for (const e of asList(data.edges)) words.push(e.label || "");
      } else {
        for (const en of asList(data.entities)) { words.push(en.name, en.description || ""); for (const f of asList(en.fields)) words.push(f.name, f.type || "", f.note || ""); }
        for (const r of asList(data.relationships)) words.push(r.name || "", r.note || "");
      }
      entry.text = words.join("\n");
    }
    delete entry.dataCache;
  }

  async loadLinks() {
    const entry = this.index.get("links.json");
    this.links = entry?.data && Array.isArray(entry.data.links) ? entry.data.links.filter((l) => l && typeof l === "object") : [];
    this.linksRev = entry?.rev ?? null;
  }

  // ------------------------------------------------------------------ queries

  /** `stale` tells that the item's pinned code changed; lists pass the ids they worked out once. */
  publicEntry(e, stale = staleIds(this)) {
    return { id: e.id, path: e.path, type: e.type, title: e.title, kind: e.kind, status: e.status, tags: e.tags, rev: e.rev, size: e.size, mtime: e.mtime, errors: e.errors, problemCount: e.problems.length, stale: stale.has(e.id) };
  }

  summary() {
    return {
      root: this.root,
      name: this.manifest?.name || path.basename(this.root),
      initialized: this.index.has("jdc.json"),
      manifest: this.manifest,
      truncated: this.truncated,
      watching: !!this.watcher,
      watchError: this.watchError || null,
    };
  }

  tree() {
    const stale = staleIds(this);
    return {
      dirs: [...this.dirs].sort(),
      files: [...this.index.values()].map((e) => this.publicEntry(e, stale)).sort((a, b) => a.path.localeCompare(b.path)),
    };
  }

  listItems({ type, status, tag, kind } = {}) {
    const marks = staleIds(this);
    return [...this.index.values()]
      .filter((e) => ["doc", "board", "erd"].includes(e.type))
      .filter((e) => !type || e.type === type)
      .filter((e) => !status || e.status === status)
      .filter((e) => !kind || e.kind === kind)
      .filter((e) => !tag || e.tags.includes(tag))
      .map((e) => this.publicEntry(e, marks))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Find an entry by id, or by workspace-relative path. */
  resolve(idOrPath) {
    if (!idOrPath) throw new JdcError("INVALID_INPUT", "An item id or path is required.");
    // Accept docs\login.md and ./docs/login.md too; the index uses docs/login.md.
    const typed = idOrPath.replace(/\\/g, "/").replace(/^\.\//, "");
    const rel = this.byId.get(idOrPath) ?? (this.index.has(idOrPath) ? idOrPath : this.index.has(typed) ? typed : null);
    if (!rel) throw new JdcError("NOT_FOUND", `No item or file "${idOrPath}". Try \`jdc item list\` or \`jdc search\`.`);
    return this.index.get(rel);
  }

  /** Links in and out of an id: explicit (links.json) plus implicit (Markdown links, board node refs). */
  linksFor(id) {
    const entry = this.index.get(this.byId.get(id));
    const out = [];
    const inbound = [];
    for (const l of this.links) {
      if (l.from === id) out.push({ ...l, explicit: true });
      if (l.to === id) inbound.push({ ...l, explicit: true });
    }
    const targetId = (ref, from) => {
      if (ref.kind === "id") return ref.target;
      const e = this.index.get(ref.target);
      return e?.id ?? `missing:${ref.target}`;
    };
    if (entry) for (const ref of entry.refs) out.push({ from: id, type: "references", to: targetId(ref, entry), implicit: true });
    for (const e of this.index.values()) {
      if (e.id === id) continue;
      for (const ref of e.refs) if (targetId(ref, e) === id) inbound.push({ from: e.id, type: "references", to: id, implicit: true });
    }
    const label = (x) => { const p = this.byId.get(x); return p ? this.index.get(p).title : null; };
    for (const l of out) l.toTitle = label(l.to);
    for (const l of inbound) l.fromTitle = label(l.from);
    return { outgoing: out, incoming: inbound };
  }

  /**
   * The whole workspace as a graph, for the graph view and `jdc graph`.
   *
   * Nodes are documents, boards and ERDs. An item without an id (a plain
   * Markdown file) still appears, keyed "path:<relative path>", because
   * relative Markdown links can point to it. A link whose target does not
   * exist becomes a node with `missing: true`, so broken links stay visible.
   *
   * Edges are the explicit typed links in links.json plus the implicit
   * "references" found in content (Markdown links, [[id]] mentions, board
   * cards). Repeated implicit references between the same two items are
   * folded into one edge with a `count`.
   *
   * Options:
   *   focus  an item id or path: keep only items within `depth` links of it
   *          (links followed in both directions), for an impact view.
   *   depth  how many links away from `focus` to keep (default 1, max 10).
   *   implicit  false to leave out the implicit references.
   */
  graph({ focus, depth = 1, implicit = true } = {}) {
    const nodes = new Map();
    const keyOf = (e) => e.id ?? `path:${e.path}`;
    for (const e of this.index.values()) {
      if (!["doc", "board", "erd"].includes(e.type)) continue;
      nodes.set(keyOf(e), { key: keyOf(e), id: e.id, path: e.path, type: e.type, title: e.title, kind: e.kind, status: e.status, tags: e.tags, problemCount: e.problems.length + e.errors.length });
    }
    const missing = (key, label) => {
      if (!nodes.has(key)) nodes.set(key, { key, id: null, path: null, type: "missing", title: label, kind: null, status: null, tags: [], problemCount: 0, missing: true });
      return key;
    };
    const idKey = (id) => (nodes.has(id) ? id : missing(id, id));
    const edges = [];
    for (const l of this.links) {
      if (!l || typeof l.from !== "string" || typeof l.to !== "string") continue;
      edges.push({ key: l.id || `${l.from}>${l.type}>${l.to}`, from: idKey(l.from), to: idKey(l.to), type: l.type, explicit: true, linkId: l.id ?? null, ...(l.note ? { note: l.note } : {}) });
    }
    if (implicit) {
      const folded = new Map();
      for (const e of this.index.values()) {
        if (!nodes.has(keyOf(e)) || !e.refs?.length) continue;
        const from = keyOf(e);
        for (const ref of e.refs) {
          let to;
          if (ref.kind === "id") to = idKey(ref.target);
          else { const t = this.index.get(ref.target); to = t && nodes.has(keyOf(t)) ? keyOf(t) : missing(`missing:${ref.target}`, ref.target); }
          if (to === from) continue;
          const k = `${from}>references>${to}`;
          const via = ref.via ? "board card" : ref.kind === "id" ? "[[id]] mention" : "Markdown link";
          const seen = folded.get(k);
          if (seen) { seen.count++; if (!seen.via.includes(via)) seen.via.push(via); continue; }
          const edge = { key: k, from, to, type: "references", implicit: true, count: 1, via: [via] };
          folded.set(k, edge);
          edges.push(edge);
        }
      }
    }
    let keep = null;
    let startKey = null;
    const limit = Math.max(0, Math.min(10, Number.isFinite(Number(depth)) ? Number(depth) : 1));
    if (focus) {
      startKey = keyOf(this.resolve(focus));
      const near = new Map();
      for (const ed of edges) {
        if (!near.has(ed.from)) near.set(ed.from, new Set());
        if (!near.has(ed.to)) near.set(ed.to, new Set());
        near.get(ed.from).add(ed.to);
        near.get(ed.to).add(ed.from);
      }
      keep = new Map([[startKey, 0]]);
      let frontier = [startKey];
      for (let d = 1; d <= limit && frontier.length; d++) {
        const next = [];
        for (const k of frontier) for (const n of near.get(k) ?? []) if (!keep.has(n)) { keep.set(n, d); next.push(n); }
        frontier = next;
      }
    }
    const degree = new Map();
    const outEdges = keep ? edges.filter((ed) => keep.has(ed.from) && keep.has(ed.to)) : edges;
    for (const ed of outEdges) { degree.set(ed.from, (degree.get(ed.from) ?? 0) + 1); degree.set(ed.to, (degree.get(ed.to) ?? 0) + 1); }
    const outNodes = [...nodes.values()]
      .filter((n) => !keep || keep.has(n.key))
      .map((n) => ({ ...n, degree: degree.get(n.key) ?? 0, ...(keep ? { distance: keep.get(n.key) } : {}) }))
      .sort((a, b) => (a.path ?? "~").localeCompare(b.path ?? "~") || a.key.localeCompare(b.key));
    return { nodes: outNodes, edges: outEdges, ...(startKey ? { focus: startKey, depth: limit } : {}) };
  }

  /** Requirements with what implements and tests them, plus the gaps (rules in traceability.mjs). */
  traceability() {
    return buildTraceability(this.graph(), { name: this.summary().name, criteriaOf: (key) => this.resolve(key).criteria ?? { done: 0, total: 0 } });
  }

  /** Code files of the workspace that a pack may show: { path, text }, by path. Leaves out what .gitignore names. */
  codeFiles() {
    const ignored = gitignore([...this.index.values()].filter((e) => path.posix.basename(e.path) === ".gitignore" && this.cache.has(e.path)).map((e) => [e.path, this.cache.get(e.path).toString("utf8")]));
    return [...this.index.values()].filter((e) => e.type === "file" && e.size <= MAX_CODE_BYTES && isCode(e.path) && this.cache.has(e.path) && !ignored(e.path))
      .map((e) => ({ path: e.path, text: this.cache.get(e.path).toString("utf8") })).sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /**
   * All code, for the scan and the drift check, which run in the page
   * (src/scan/): { path, lines, test, imports, routes, text }. `text` is null
   * where it cannot help or the limit is reached; `cut` counts the latter.
   */
  codeForScan() {
    const code = this.codeFiles(), finder = new ImportFinder(code);
    let left = MAX_SCAN_BYTES, cut = 0;
    const files = code.map(({ path: rel, text }) => {
      const useful = !NO_SCAN_TEXT.test(rel) || SCAN_ANYWAY.test(rel), size = this.index.get(rel).size;
      const fits = useful && size <= left;
      if (fits) left -= size; else if (useful) cut++;
      return { path: rel, lines: linesOf(text).length, test: isTest(rel), imports: finder.importsOf(rel, text), routes: routesOf(text), text: fits ? text : null };
    });
    return { files, cut, truncated: this.truncated };
  }

  /** Pinned code: of one item, or of every item that has pins (rules in pins.mjs). */
  pins(item) {
    if (!item) return allPins(this);
    const e = findItem(this, item);
    if (!["doc", "board", "erd"].includes(e.type)) throw new JdcError("INVALID_INPUT", `"${e.path}" is not a document, board or ERD. To see which items a file is pinned to, use the impact check.`);
    return describePins(this, e.id);
  }
  changePins(body, actor) { return changePins(this, { ...body, item: findItem(this, body.item).path }, actor); }
  /** One Markdown file for an agent (pack.mjs). */
  pack(options) { return buildPack(this, options); }
  /** What a change of an item or file touches (impact.mjs). */
  impact(item) { return buildImpact(this, findItem(this, item).path); }

  /** Timeline entries, newest first: { id, path, title, at, source, by, items, body } (timeline.mjs). */
  timeline(options) { return listEntries(this, options); }

  async readItem(idOrPath) {
    // Another program may have saved the file a moment ago. Take that in first,
    // so the content and the revision returned here belong together.
    const { path: rel } = this.resolve(idOrPath);
    await this.catchUp(rel);
    const entry = this.resolve(rel);
    const abs = path.join(this.root, entry.path);
    const bytes = entry.size <= MAX_INDEX_BYTES ? await fs.readFile(abs) : null;
    const result = { ...this.publicEntry(entry), problems: entry.problems };
    const text = entry.type !== "file" || isTextPath(entry.path) ? textOf(bytes) : null;
    if (text !== null) {
      result.content = text;
      if (entry.type === "doc" || entry.type === "timeline") {
        const { fm, body } = splitFrontmatter(result.content);
        result.frontmatter = parseFrontmatter(fm);
        result.body = body;
      } else if (entry.data !== undefined) {
        result.data = entry.data;
      }
    } else {
      result.binary = true;
    }
    if (entry.id) result.links = this.linksFor(entry.id);
    return result;
  }

  search(q, { type, limit = 50 } = {}) {
    const terms = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const hits = [], stale = staleIds(this);
    for (const e of this.index.values()) {
      if (type && e.type !== type) continue;
      const hay = `${e.path}\n${e.text}`.toLowerCase();
      if (!terms.every((t) => hay.includes(t))) continue;
      let score = 0;
      const title = (e.title || "").toLowerCase();
      for (const t of terms) {
        if (title.includes(t)) score += 10;
        if (e.path.toLowerCase().includes(t)) score += 4;
        score += Math.min(10, hay.split(t).length - 1);
      }
      const lines = e.text.split("\n");
      const matches = [];
      for (let i = 0; i < lines.length && matches.length < 3; i++) {
        const low = lines[i].toLowerCase();
        if (terms.some((t) => low.includes(t))) matches.push(lines[i].trim().slice(0, 200));
      }
      hits.push({ ...this.publicEntry(e, stale), score, matches });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  problems() {
    const out = [];
    const known = (id) => this.byId.has(id);
    for (const e of this.index.values()) {
      for (const msg of e.errors) out.push({ path: e.path, id: e.id, severity: "error", message: msg });
      for (const p of e.problems) out.push({ path: e.path, id: e.id, ...p });
      for (const ref of e.refs) {
        if (ref.kind === "id" && !known(ref.target)) out.push({ path: e.path, id: e.id, severity: "warning", message: `Points to missing item "${ref.target}".` });
        if (ref.kind === "path" && !this.index.has(ref.target)) out.push({ path: e.path, id: e.id, severity: "warning", message: `Links to missing file "${ref.target}".` });
      }
    }
    for (const l of this.links) {
      if (!known(l.from) || !known(l.to)) out.push({ path: "links.json", id: l.id, severity: "warning", message: `Link ${l.id} (${l.from} ${l.type} ${l.to}) has a missing end.` });
    }
    out.push(...pinProblems(this));
    return out;
  }

  // ------------------------------------------------------------------ writes

  /**
   * The single write path. Saves the previous bytes to history, writes
   * atomically, reindexes and announces the change.
   */
  async writeRaw(rel, bytes, { actor = "app", ifRevision } = {}) {
    const abs = await safeResolve(this.root, rel);
    rel = toRel(this.root, abs);
    if (rel === "" || rel.split("/").some((p) => p === ".jdc")) throw new JdcError("PERMISSION_DENIED", "J-D-C's own .jdc folder cannot be written through the API.");
    if (actor !== "timeline") refuseEntry(rel);
    const current = await fs.readFile(abs).catch((err) => {
      if (err.code === "ENOENT" || err.code === "ENOTDIR") return null;
      // Without the old bytes there is nothing for the history, so do not overwrite them.
      throw new JdcError("IO_ERROR", `"${rel}" is there but cannot be read, so it was not replaced.`);
    });
    if (!current) refuseHidden(path.posix.dirname(rel));
    if (ifRevision && current && revisionOf(current) !== ifRevision) {
      throw new JdcError("REVISION_CONFLICT", `"${rel}" changed since revision ${ifRevision}. Read it again and reapply your change.`, { currentRevision: revisionOf(current), path: rel });
    }
    if (ifRevision && !current) throw new JdcError("NOT_FOUND", `"${rel}" no longer exists.`);
    if (current) {
      if (current.equals(bytes)) return this.index.get(rel) ?? (await this.indexFile(rel));
      await this.saveHistory(rel, current, actor);
    }
    const isNew = !current;
    await atomicWrite(abs, bytes);
    const rev = revisionOf(bytes);
    this.markSelfWrite(rel, rev);
    for (let d = path.posix.dirname(rel); d !== "."; d = path.posix.dirname(d)) this.dirs.add(d);
    const entry = await this.indexFile(rel);
    // Images and other files that are not text have a revision made of time and size, known only now.
    if (entry && entry.rev !== rev) this.markSelfWrite(rel, entry.rev);
    if (rel === "links.json") await this.loadLinks();
    this.emit({ type: "changed", path: rel, id: entry?.id, rev, actor });
    if (isNew) this.emit({ type: "tree" });
    return entry;
  }

  /** Remember for 3 s that the app itself produced this revision, so the watcher does not announce it again. */
  markSelfWrite(rel, rev) {
    this.selfWrites.set(rel, rev);
    setTimeout(() => { if (this.selfWrites.get(rel) === rev) this.selfWrites.delete(rel); }, 3000);
  }

  /** Old versions follow a moved file. If the new path already has some, both are kept. */
  async moveHistory(from, to) {
    const base = path.join(this.root, ".jdc", "history");
    const source = path.join(base, historyKey(from)), target = path.join(base, historyKey(to));
    const [a, b] = await Promise.all([source, target].map((p) => fs.stat(p).catch(() => null)));
    if (!a) return;
    // When only the case changes, Windows and macOS see one folder under both
    // names. Merging and then removing the old one would delete the history.
    if (!b || (a.ino === b.ino && a.dev === b.dev)) { await renameFile(source, target); return; }
    for (const f of await fs.readdir(source)) await renameFile(path.join(source, f), path.join(target, f));
    await fs.rm(source, { recursive: true, force: true });
  }

  /**
   * New text for a document from an agent, which often sends only the body. A
   * text without frontmatter keeps the old one, and a frontmatter without the id
   * gets it back: links, pins and the timeline find a document by its id.
   */
  keepId(entry, text) {
    const old = this.cache.get(entry.path)?.toString("utf8") ?? "", { fm, body } = splitFrontmatter(old);
    if (fm === null) return text;
    const given = splitFrontmatter(text).fm;
    if (given === null) return old.slice(0, old.length - body.length) + stripBom(text);
    const id = parseFrontmatter(fm).id, now = parseFrontmatter(given).id;
    if (!id || id === now) return text;
    if (now) throw new JdcError("INVALID_INPUT", `The id of "${entry.path}" is "${id}" and cannot become "${now}", because links and pins use it.`);
    return setFrontmatterKeys(text, { id });
  }

  /**
   * Make a folder inside .jdc. It holds old versions, deleted files and copies of
   * the whole project, so the first time it gets a .gitignore that keeps them
   * out of Git. A person who wants them there can empty that file.
   */
  async ownFolder(...parts) {
    const dir = path.join(this.root, ".jdc", ...parts);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(this.root, ".jdc", ".gitignore"), "*\n", { flag: "wx" }).catch(() => {}); // it is there already
    return dir;
  }

  async saveHistory(rel, bytes, actor) {
    const dir = await this.ownFolder("history", historyKey(rel));
    const stamp = new Date().toISOString().replace(/[:.]/g, "-"), ext = path.extname(rel);
    // In one step, so that a full disk or a crash leaves no half version that could be restored later.
    await replaceFile(path.join(dir, `${stamp}__${revisionOf(bytes)}__${actor}${ext && ext.length <= 20 ? ext : ".txt"}`), (tmp) => fs.writeFile(tmp, bytes));
    for (const old of outdated((await fs.readdir(dir)).sort())) await fs.rm(path.join(dir, old), { force: true });
  }

  async uniquePath(dir, stem, ext) {
    let candidate = `${dir ? dir + "/" : ""}${stem}${ext}`;
    for (let i = 2; await exists(path.join(this.root, candidate)); i++) candidate = `${dir ? dir + "/" : ""}${stem}-${i}${ext}`;
    return candidate;
  }

  /**
   * Create an item. Input: { type: doc|board|erd, title, path?, kind?, status?,
   * tags?, content? (Markdown body for docs), data? (partial JSON for boards/ERDs) }.
   */
  async createItem(input, actor) {
    const type = input.type;
    if (!["doc", "board", "erd"].includes(type)) throw new JdcError("INVALID_INPUT", `type must be doc, board or erd (got "${type}").`);
    const title = String(input.title || "").trim() || `Untitled ${type}`;
    const ext = type === "doc" ? ".md" : `.${type}.json`;
    let rel = input.path ? String(input.path).replace(/\\/g, "/").replace(/^\/+/, "") : null;
    if (rel && !rel.endsWith(ext)) rel = rel.endsWith("/") ? `${rel}${slugify(title)}${ext}` : `${rel}${ext}`;
    if (!rel) rel = await this.uniquePath(DEFAULT_DIR[type], slugify(title), ext);
    else if (await exists(path.join(this.root, rel))) throw new JdcError("ALREADY_EXISTS", `"${rel}" already exists.`);
    const id = input.id || newId(ID_PREFIX[type]);
    if (this.byId.has(id)) throw new JdcError("ALREADY_EXISTS", `Id "${id}" is already used by ${this.byId.get(id)}.`);
    let bytes;
    if (type === "doc") {
      if (actor !== "ui") checkDocMeta({ status: input.status, type: input.kind });
      const meta = { id, title, type: input.kind || "doc", status: input.status || "draft", tags: input.tags?.length ? input.tags : null };
      const body = input.content != null ? String(input.content) : `# ${title}\n\n`;
      bytes = Buffer.from(setFrontmatterKeys(body, meta));
    } else {
      const base = type === "board"
        ? { formatVersion: FORMAT_VERSION, id, type, title, status: input.status || "draft", description: "", nodes: [], edges: [] }
        : { formatVersion: FORMAT_VERSION, id, type, title, status: input.status || "draft", description: "", entities: [], relationships: [] };
      const data = { ...base, ...(input.data || {}), formatVersion: FORMAT_VERSION, id, type, title: input.data?.title || title };
      this.fillIds(type, data);
      const errors = validate(SCHEMAS[type], data);
      if (errors.length) throw new JdcError("INVALID_INPUT", "The item does not match its schema.", { errors });
      bytes = Buffer.from(JSON.stringify(data, null, 2) + "\n");
    }
    const entry = await this.writeRaw(rel, bytes, { actor });
    return this.readItem(entry.id);
  }

  /** Give generated ids to nested objects that were created without one. */
  fillIds(type, data) {
    const ensure = (list, prefix) => { for (const x of list || []) if (!x.id) x.id = newId(prefix); };
    if (type === "board") { ensure(data.nodes, "n"); ensure(data.edges, "e"); }
    if (type === "erd") {
      ensure(data.entities, "ent");
      for (const en of data.entities || []) { en.fields ||= []; ensure(en.fields, "f"); ensure(en.indexes, "idx"); }
      ensure(data.relationships, "rel");
    }
  }

  /**
   * Replace an item's whole content. Docs accept `content` (full Markdown text)
   * or `meta` (frontmatter keys to set); boards/ERDs accept `data` (full JSON).
   */
  async updateItem(idOrPath, { ifRevision, content, data, meta }, actor) {
    const { path: rel } = this.resolve(idOrPath);
    await this.catchUp(rel);
    const entry = this.resolve(rel);
    if (entry.errors.some((e) => e.includes("newer than this app"))) throw new JdcError("UNSUPPORTED_VERSION", `"${entry.path}" uses a newer format; update J-D-C before saving it.`);
    let bytes;
    if (entry.type === "doc" || entry.type === "file") {
      let text = content != null ? String(content) : textOf(await fs.readFile(path.join(this.root, entry.path)));
      if (text === null) throw new JdcError("INVALID_FILE", `"${entry.path}" is not UTF-8 text, so changing it here would damage it.`);
      if (content != null && entry.type === "doc" && actor !== "ui") text = this.keepId(entry, text);
      if (meta && entry.type === "doc" && actor !== "ui") checkDocMeta(meta);
      if (meta && entry.type === "doc") text = setFrontmatterKeys(text, meta);
      bytes = Buffer.from(text);
    } else if (data !== undefined) {
      if ((entry.type === "board" || entry.type === "erd") && data && typeof data === "object" && !Array.isArray(data)) {
        data = { ...data, formatVersion: data.formatVersion ?? FORMAT_VERSION, type: entry.type, id: data.id || entry.id };
        this.fillIds(entry.type, data);
      }
      const schema = SCHEMAS[entry.type];
      const errors = schema ? validate(schema, data) : [];
      if (errors.length) throw new JdcError("INVALID_INPUT", "The new content does not match its schema.", { errors });
      if (actor !== "ui" && (entry.type === "board" || entry.type === "erd")) rejectNewErrors(entry.type, entry.data, data);
      bytes = Buffer.from(JSON.stringify(data, null, 2) + "\n");
    } else if (content != null) {
      bytes = Buffer.from(String(content));
    } else {
      throw new JdcError("INVALID_INPUT", "Provide content (Markdown/text), data (JSON) or meta (frontmatter).");
    }
    await this.writeRaw(entry.path, bytes, { actor, ifRevision });
    return this.readItem(entry.path);
  }

  /**
   * Apply small structured operations to a board or ERD.
   *   { op: "set", key, value }                       top-level field (title, description, status ...)
   *   { op: "add", collection, value }                 append; id generated when missing
   *   { op: "update", collection, id, set }            shallow merge; a null value removes that key
   *   { op: "remove", collection, id }                 remove; connected edges/relationships go too,
   *                                                    and a removed field leaves its entity's indexes
   * collection: "nodes", "edges", "entities", "relationships",
   *             "entities/<entityId>/fields", "entities/<entityId>/indexes".
   * Returns the updated item and the ids created by "add" ops.
   */
  async patchItem(idOrPath, { ifRevision, ops }, actor) {
    const { path: rel } = this.resolve(idOrPath);
    await this.catchUp(rel);
    const entry = this.resolve(rel);
    if (!["board", "erd"].includes(entry.type)) throw new JdcError("INVALID_INPUT", "Patch operations work on boards and ERDs. For documents use update with content or meta.");
    if (!Array.isArray(ops) || !ops.length) throw new JdcError("INVALID_INPUT", "ops must be a non-empty array.");
    if (entry.errors.length) throw new JdcError("INVALID_FILE", `"${entry.path}" is invalid; fix it first: ${entry.errors[0]}`);
    const data = structuredClone(entry.data);
    const created = [];
    const prefixes = { nodes: "n", edges: "e", entities: "ent", relationships: "rel", fields: "f", indexes: "idx" };
    const getList = (collection) => {
      const parts = String(collection || "").split("/");
      if (parts.length === 1) {
        if (!Array.isArray(data[parts[0]])) throw new JdcError("INVALID_INPUT", `Unknown collection "${collection}".`);
        return { list: data[parts[0]], name: parts[0] };
      }
      if (parts.length === 3 && parts[0] === "entities") {
        const en = (data.entities || []).find((x) => x.id === parts[1] || x.name === parts[1]);
        if (!en) throw new JdcError("NOT_FOUND", `Entity "${parts[1]}" not found.`);
        en[parts[2]] ||= [];
        return { list: en[parts[2]], name: parts[2] };
      }
      throw new JdcError("INVALID_INPUT", `Unknown collection "${collection}".`);
    };
    const findIdx = (list, id) => {
      const i = list.findIndex((x) => x.id === id || (x.name && x.name === id));
      if (i < 0) throw new JdcError("NOT_FOUND", `"${id}" not found.`);
      return i;
    };
    for (const op of ops) {
      if (op.op === "set") {
        if (["id", "type", "formatVersion"].includes(op.key)) throw new JdcError("INVALID_INPUT", `"${op.key}" cannot be changed.`);
        if (op.value === null) delete data[op.key]; else data[op.key] = op.value;
      } else if (op.op === "add") {
        const { list, name } = getList(op.collection);
        const value = { ...(op.value || {}) };
        if (!value.id) value.id = newId(prefixes[name] || "x");
        if (list.some((x) => x.id === value.id)) throw new JdcError("ALREADY_EXISTS", `Id "${value.id}" already exists in ${op.collection}.`);
        if (name === "entities") { value.fields ||= []; for (const f of value.fields) if (!f.id) f.id = newId("f"); }
        if (name === "nodes") { value.x ??= 0; value.y ??= 0; value.kind ||= "box"; }
        list.push(value);
        created.push({ collection: op.collection, id: value.id });
      } else if (op.op === "update") {
        const { list } = getList(op.collection);
        const i = findIdx(list, op.id);
        for (const [k, v] of Object.entries(op.set || {})) {
          if (k === "id") continue;
          if (v === null) delete list[i][k]; else list[i][k] = v;
        }
      } else if (op.op === "remove") {
        const { list, name } = getList(op.collection);
        const i = findIdx(list, op.id);
        const removedId = list[i].id;
        list.splice(i, 1);
        if (name === "nodes") {
          data.edges = (data.edges || []).filter((e) => e.from !== removedId && e.to !== removedId);
          for (const n of data.nodes) if (n.parent === removedId) delete n.parent;
        }
        if (name === "entities") data.relationships = (data.relationships || []).filter((r) => r.from?.entity !== removedId && r.to?.entity !== removedId);
        // A removed field also leaves every index of its entity; indexes left empty go too.
        if (name === "fields") {
          const en = (data.entities || []).find((x) => x.fields === list);
          if (en?.indexes) en.indexes = en.indexes.map((ix) => ({ ...ix, fields: (ix.fields || []).filter((f) => f !== removedId) })).filter((ix) => ix.fields.length);
        }
      } else {
        throw new JdcError("INVALID_INPUT", `Unknown op "${op.op}". Use set, add, update or remove.`);
      }
    }
    const errors = validate(SCHEMAS[entry.type], data);
    if (errors.length) throw new JdcError("INVALID_INPUT", "The result does not match the schema; nothing was saved.", { errors });
    if (actor !== "ui") rejectNewErrors(entry.type, entry.data, data);
    await this.writeRaw(entry.path, Buffer.from(JSON.stringify(data, null, 2) + "\n"), { actor, ifRevision });
    return { item: await this.readItem(entry.path), created };
  }

  /** Move a file or folder to .jdc/trash. Refuses when other items point at it unless force is set. */
  async deleteItem(idOrPath, { ifRevision, force } = {}, actor) {
    const folder = String(idOrPath ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (this.dirs.has(folder) && !this.byId.has(idOrPath)) return this.deleteFolder(folder, force, actor);
    const entry = this.resolve(idOrPath);
    if (ifRevision && entry.rev !== ifRevision) throw new JdcError("REVISION_CONFLICT", `"${entry.path}" changed since revision ${ifRevision}.`, { currentRevision: entry.rev });
    if (["jdc.json", "links.json"].includes(entry.path)) throw new JdcError("PERMISSION_DENIED", `${entry.path} is required by the workspace.`);
    refuseEntry(entry.path);
    if (entry.id && !force) {
      refusePointedAt(entry.title, this.linksFor(entry.id).incoming);
    }
    const name = await this.toTrash(entry.path, entry.id, actor, (file) => renameFile(path.join(this.root, entry.path), file));
    this.removeFromIndex(entry.path);
    this.selfWrites.set(entry.path, "deleted");
    this.emit({ type: "removed", path: entry.path, id: entry.id, actor });
    this.emit({ type: "tree" });
    return { trashed: name, path: entry.path };
  }

  /** The folder goes to the trash as a whole, with anything in it that the app does not list. */
  async deleteFolder(rel, force, actor) {
    const inside = [...this.index.values()].filter((e) => e.path.startsWith(rel + "/"));
    for (const e of inside) refuseEntry(e.path);
    if (!force) {
      const ids = [...new Set(inside.map((e) => e.id).filter(Boolean))].sort();
      refusePointedAt(rel, ids.flatMap((id) => this.linksFor(id).incoming.filter((l) => !ids.includes(l.from))));
    }
    const name = await this.toTrash(rel, null, actor, (target) => renameFile(path.join(this.root, rel), target));
    for (const d of [...this.dirs]) if (d === rel || d.startsWith(rel + "/")) this.dirs.delete(d);
    this.unwatchDir(rel);
    for (const e of inside) {
      this.removeFromIndex(e.path);
      this.emit({ type: "removed", path: e.path, id: e.id, actor });
    }
    this.emit({ type: "tree" });
    return { trashed: name, path: rel };
  }

  /**
   * Put something in the trash: `put` gets the path to create there. The note
   * about it is written first, so a crash in between cannot leave a deleted file
   * that the Trash panel does not know. Returns its name in the trash.
   */
  async toTrash(rel, id, actor, put) {
    const trash = await this.ownFolder("trash");
    const deletedAt = new Date().toISOString(), stamp = deletedAt.replace(/[:.]/g, "-");
    const base = shortName(path.posix.basename(rel), MAX_NAME);
    const note = JSON.stringify({ originalPath: rel, id, deletedAt, actor }, null, 2) + "\n";
    // Files with the same name can be deleted in the same millisecond, and must not replace each other.
    for (let n = 1; ; n++) {
      const name = `${stamp}${n === 1 ? "" : `-${n}`}__${base}`;
      const noteFile = path.join(trash, `${name}.jdc-trash.json`);
      try { await fs.writeFile(noteFile, note, { flag: "wx" }); } catch (err) { if (err.code === "EEXIST") continue; throw err; }
      try { await put(path.join(trash, name)); } catch (err) { await fs.rm(noteFile, { force: true }); throw err; }
      return name;
    }
  }

  /** Files in a folder of .jdc, newest first (their names start with the time). */
  async kept(...folder) {
    const out = [];
    for (const root of [this.root, this.fallbackRoot]) {
      if (!root) continue;
      const dir = path.join(root, ".jdc", ...folder);
      for (const name of await fs.readdir(dir).catch(() => [])) if (!TMP_FILE.test(name)) out.push({ dir, name });
    }
    return out.sort((a, b) => (a.name < b.name ? 1 : -1));
  }

  async listTrash() {
    const out = [];
    for (const { dir, name } of await this.kept("trash")) {
      if (!name.endsWith(".jdc-trash.json") || !(await exists(path.join(dir, name.slice(0, -".jdc-trash.json".length))))) continue;
      const info = await fs.readFile(path.join(dir, name), "utf8").then(JSON.parse).catch(() => ({}));
      out.push({ name: name.replace(/\.jdc-trash\.json$/, ""), ...info });
    }
    return out;
  }

  async restoreTrash(name, actor) {
    const own = path.join(this.root, ".jdc", "trash");
    const dir = (await this.kept("trash")).find((f) => f.name === path.basename(name))?.dir ?? own;
    const metaPath = path.join(dir, `${path.basename(name)}.jdc-trash.json`);
    const info = JSON.parse(await fs.readFile(metaPath, "utf8").catch(() => { throw new JdcError("NOT_FOUND", `Nothing in trash named "${name}".`); }));
    let target = info.originalPath;
    if (await exists(path.join(this.root, target))) {
      const ext = target.match(/(\.board\.json|\.erd\.json|\.[^./]+)$/)?.[0] || "";
      target = await this.uniquePath(path.posix.dirname(target) === "." ? "" : path.posix.dirname(target), path.posix.basename(target, ext) + "-restored", ext);
    }
    const file = path.join(dir, path.basename(name));
    if ((await fs.stat(file)).isDirectory()) {
      if (dir !== own) throw new JdcError("INVALID_INPUT", "Only the person can restore a folder, in the app.");
      await fs.mkdir(path.dirname(path.join(this.root, target)), { recursive: true });
      await renameFile(file, path.join(this.root, target));
      await fs.rm(metaPath, { force: true });
      await this.scan();
      for (const e of this.index.values()) {
        if (!e.path.startsWith(target + "/")) continue;
        this.markSelfWrite(e.path, e.rev);
        this.emit({ type: "changed", path: e.path, id: e.id, rev: e.rev, actor });
      }
      this.emit({ type: "tree" });
      return { restored: target };
    }
    const bytes = await fs.readFile(file);
    await this.writeRaw(target, bytes, { actor });
    if (dir !== own) return { restored: target }; // a draft leaves the real trash alone
    await fs.rm(path.join(dir, path.basename(name)), { force: true });
    await fs.rm(metaPath, { force: true });
    return { restored: target };
  }

  /** Rename or move a file or folder inside the workspace. Ids do not change, so id links keep working. */
  async move(fromRel, toRel_, actor) {
    const fromAbs = await safeResolve(this.root, fromRel);
    const toAbs = await safeResolve(this.root, toRel_);
    if (!(await exists(fromAbs))) throw new JdcError("NOT_FOUND", `"${fromRel}" does not exist.`);
    // On Windows and macOS "Case.md" exists as soon as "case.md" does. Same file
    // and same letters means only the case changes, which is a normal rename.
    const sameFile = async () => { const [a, b] = await Promise.all([fs.stat(fromAbs), fs.stat(toAbs)]); return a.ino === b.ino && a.dev === b.dev; };
    const caseOnly = fromAbs !== toAbs && fromAbs.toLowerCase() === toAbs.toLowerCase();
    if ((await exists(toAbs)) && !(caseOnly && (await sameFile()))) throw new JdcError("ALREADY_EXISTS", `"${toRel_}" already exists.`);
    const from = toRel(this.root, fromAbs), to = toRel(this.root, toAbs);
    if (["jdc.json", "links.json"].includes(from)) throw new JdcError("PERMISSION_DENIED", `${from} is required by the workspace.`);
    const isDir = (await fs.stat(fromAbs)).isDirectory();
    refuseHidden(isDir ? to : path.posix.dirname(to));
    refuseEntry(to);
    const inside = [...this.index.keys()].filter((rel) => rel.startsWith(from + "/"));
    for (const rel of [from, ...inside]) refuseEntry(rel);
    await fs.mkdir(path.dirname(toAbs), { recursive: true });
    await renameFile(fromAbs, toAbs);
    if (isDir) for (const p of inside) await this.moveHistory(p, to + p.slice(from.length));
    else await this.moveHistory(from, to);
    await this.scan();
    // The watcher will report the new paths too; mark them as our own so the
    // move is not also logged as an outside edit.
    for (const [rel, entry] of this.index) if (rel === to || rel.startsWith(to + "/")) this.markSelfWrite(rel, entry.rev);
    this.emit({ type: "moved", from, to, actor });
    this.emit({ type: "tree" });
    return { from, to };
  }

  async mkdir(rel) {
    const abs = await safeResolve(this.root, rel);
    refuseHidden(toRel(this.root, abs));
    await fs.mkdir(abs, { recursive: true });
    for (let d = toRel(this.root, abs); d && d !== "."; d = path.posix.dirname(d)) this.dirs.add(d);
    this.emit({ type: "tree" });
    return { path: toRel(this.root, abs) };
  }

  async readFileBytes(rel) {
    const abs = await safeResolve(this.root, rel);
    return fs.readFile(abs).catch(() => { throw new JdcError("NOT_FOUND", `"${rel}" does not exist.`); });
  }

  // ------------------------------------------------------------------ links

  async saveLinks(mutate, actor) {
    await this.catchUp("links.json");
    const entry = this.index.get("links.json");
    const doc = entry?.data && Array.isArray(entry.data.links) ? structuredClone(entry.data) : { formatVersion: FORMAT_VERSION, links: [] };
    const result = mutate(doc.links);
    await this.writeRaw("links.json", Buffer.from(JSON.stringify(doc, null, 2) + "\n"), { actor, ifRevision: entry?.rev });
    return result;
  }

  async addLink({ from, type, to, note }, actor) {
    if (!LINK_TYPES.includes(type)) throw new JdcError("INVALID_INPUT", `Link type must be one of: ${LINK_TYPES.join(", ")}.`);
    const a = this.resolve(from), b = this.resolve(to);
    if (!a.id || !b.id) throw new JdcError("INVALID_INPUT", "Both ends must be items with ids.");
    if (a.id === b.id) throw new JdcError("INVALID_INPUT", "An item cannot link to itself.");
    return this.saveLinks((links) => {
      const dupe = links.find((l) => l?.from === a.id && l.to === b.id && l.type === type);
      if (dupe) return dupe;
      const link = { id: newId("lnk"), from: a.id, type, to: b.id, ...(note ? { note } : {}) };
      links.push(link);
      return link;
    }, actor);
  }

  async removeLink(id, actor) {
    return this.saveLinks((links) => {
      const i = links.findIndex((l) => l?.id === id);
      if (i < 0) throw new JdcError("NOT_FOUND", `No link "${id}".`);
      return links.splice(i, 1)[0];
    }, actor);
  }

  // ------------------------------------------------------------------ history

  async history(idOrPath) {
    const entry = this.resolve(idOrPath);
    return (await this.kept("history", historyKey(entry.path))).map(({ name: n }) => {
      const [stamp, rev, actor] = n.replace(/\.[^.]+$/, "").split("__");
      const when = stamp.replace(/^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, "$1T$2:$3:$4.$5Z");
      return { version: n, savedAt: when, rev, replacedBy: actor };
    });
  }

  async readHistory(idOrPath, version) {
    const { bytes, ...found } = await this.historyBytes(idOrPath, version);
    return { ...found, content: bytes.toString("utf8") };
  }

  async historyBytes(idOrPath, version) {
    const entry = this.resolve(idOrPath);
    const found = (await this.kept("history", historyKey(entry.path))).find((f) => f.name === path.basename(version));
    if (!found) throw new JdcError("NOT_FOUND", `No history version "${version}".`);
    const bytes = await fs.readFile(path.join(found.dir, found.name));
    return { path: entry.path, version, bytes };
  }

  async restoreHistory(idOrPath, version, actor) {
    const { path: rel, bytes } = await this.historyBytes(idOrPath, version);
    await this.writeRaw(rel, bytes, { actor });
    return this.readItem(rel);
  }
}
