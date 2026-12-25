/**
 * Timeline: what changed in the workspace, when and why, in words.
 *
 * One Markdown file per entry, `timeline/YYYY-MM-DD-HHMMSS-<title>.md` (UTC), so
 * two entries never fight over one file, the folder sorts itself, and it reads
 * well in Git or any editor. There are three sources:
 *   review  the app writes it when the person keeps an agent's changes. The app
 *           fills in what changed; the agent gave the why (`jdc review submit`).
 *   note    the person asked for it, with "New note" in the Timeline tab.
 *   agent   an agent wrote it with `jdc timeline add` while review was off.
 *
 * Frontmatter: id, title, type: timeline, at, source, by (the agent), items (ids
 * of the documents, boards and ERDs it is about). The body starts with the
 * title and a line with the time, then sections; see `compose`. An entry is not
 * a "doc": it can be searched, but it is not in the graph, the item list, the
 * traceability report or the export.
 *
 * Entries are a record: the app adds notes to the end, and refuses every other
 * change (`refuseEntry`, used by the write path in workspace.mjs).
 *
 * desktop/core/src/timeline.rs does the same; change the two together.
 */
import { parseFrontmatter, splitFrontmatter, yamlScalar } from "./frontmatter.mjs";
import { JdcError, newId, slugify } from "./util.mjs";

/** The full name is checked, so another file someone keeps in a "timeline" folder stays an ordinary document. */
const ENTRY = /^timeline\/(\d{4}-\d\d-\d\d)-(\d\d)(\d\d)(\d\d)-[^/]+\.md$/i;
/** Longest text taken from an agent or person per section, and most lines per list. An entry is a summary. */
const MAX_TEXT = 4000;
const MAX_LINES = 20;
/** Entries returned when the caller does not say how many. */
export const DEFAULT_LIMIT = 50;

export const isEntryPath = (rel) => ENTRY.test(rel);

export function refuseEntry(rel) {
  if (isEntryPath(rel)) throw new JdcError("PERMISSION_DENIED", `"${rel}" is a timeline entry. Entries are a record and do not change; the person can add a note to one in the app.`);
}

// ------------------------------------------------------------------ reading

/** Title line and the line with the time; the app shows both itself. */
const TOP = /^\s*# .*\r?\n\s*(?:_.*_\r?\n\s*)?/;

/** One entry as facts plus its Markdown. Tolerates missing keys, because people may edit the file elsewhere. */
export function parseEntry(rel, title, text) {
  const { fm, body } = splitFrontmatter(text);
  const meta = parseFrontmatter(fm);
  const string = (v) => (typeof v === "string" && v ? v : null);
  const [, day, h, m, s] = ENTRY.exec(rel);
  return {
    id: string(meta.id) ?? `path:${rel}`, path: rel, title,
    at: string(meta.at) ?? `${day}T${h}:${m}:${s}.000Z`,
    source: string(meta.source) ?? "note", by: string(meta.by),
    items: Array.isArray(meta.items) ? meta.items : [],
    body: body.replace(TOP, ""),
  };
}

/** Newest first. `item` (id or path) keeps only entries about that item, which may be deleted by now. */
export function listEntries(ws, { item, limit = DEFAULT_LIMIT } = {}) {
  const id = item && !ws.byId.has(item) ? ws.index.get(item)?.id ?? item : item;
  const out = [];
  for (const e of ws.index.values()) {
    const bytes = e.type === "timeline" && ws.cache.get(e.path);
    if (!bytes) continue;
    const entry = parseEntry(e.path, e.title, bytes.toString("utf8"));
    if (!id || entry.items.includes(id)) out.push(entry);
  }
  const key = (e) => `${e.at} ${e.path}`;
  return out.sort((a, b) => (key(a) < key(b) ? 1 : -1)).slice(0, limit);
}

// ------------------------------------------------------------------ writing

const oneLine = (v) => (typeof v === "string" ? v : "").split(/\s+/).filter(Boolean).join(" ");
/** Text from outside. Its headings get smaller, so they cannot pass for the entry's own sections. */
const clean = (v) => (typeof v === "string" ? v : "").replace(/\r\n/g, "\n").trim().slice(0, MAX_TEXT).trim().replace(/^#{1,3}(\s)/gm, "####$1");
/** One bullet per line, unless the text already is a list. */
const bullets = (v) => {
  const text = clean(v);
  if (!text || /^\s*([-*+]|\d+[.)])\s/m.test(text)) return text;
  return text.split("\n").filter((l) => l.trim()).map((l) => `- ${l.trim()}`).join("\n");
};
const capped = (lines, indent = "") => (lines.length <= MAX_LINES ? lines : [...lines.slice(0, MAX_LINES), `${indent}- and ${lines.length - MAX_LINES} more`]);
const strings = (v) => (Array.isArray(v) ? v : []).map(oneLine).filter(Boolean);

const WORD = { added: "New", modified: "Changed", moved: "Moved", deleted: "Deleted" };
const TYPE = { doc: "document", board: "board", erd: "ERD" };

/** A link that also works outside the app, for as long as the file stays where it is. */
function linkTo({ path: rel, title }) {
  const href = rel.split("/").map((p) => encodeURIComponent(p).replace(/\(/g, "%28").replace(/\)/g, "%29")).join("/");
  return `[${oneLine(title).replace(/[[\]\\]/g, "\\$&")}](../${href})`;
}

function changeLines(c) {
  const line = c.type === "links" ? "- Changed links between items"
    : `- ${WORD[c.change]} ${TYPE[c.type] ?? "file"}: ${c.change === "deleted" ? oneLine(c.title) : linkTo(c)}${c.change === "moved" ? `, from \`${c.from}\`` : ""}`;
  return [line, ...capped(strings(c.kept).map((s) => `  - ${s}`), "  ")];
}

/** The time as people read it, in UTC like the file name. */
const shown = (at) => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;

function compose(id, at, e) {
  const by = oneLine(e.by).slice(0, 60);
  const who = { review: `${by || "an agent"}, kept after review`, note: "a note by the person", agent: by || "an agent" }[e.source];
  const items = [...new Set(e.changes.filter((c) => TYPE[c.type] && c.id).map((c) => c.id))];
  const front = [
    `id: ${id}`, `title: ${yamlScalar(e.title)}`, "type: timeline", `at: ${yamlScalar(at)}`, `source: ${e.source}`,
    ...(by ? [`by: ${yamlScalar(by)}`] : []),
    ...(items.length ? ["items:", ...items.map((i) => `  - ${yamlScalar(i)}`)] : []),
  ];
  const rejected = (Array.isArray(e.rejected) ? e.rejected : []).filter((r) => oneLine(r?.label)).map((r) => `- ${oneLine(r?.label)}${oneLine(r?.note) ? `. Reason: ${oneLine(r.note)}` : ""}`);
  const sections = [
    [null, clean(e.message)],
    ["Why", clean(e.why) || (e.source === "note" ? "" : "The agent gave no reason.")],
    ["Decisions", bullets(e.decisions)],
    ["Risks", bullets(e.risks)],
    e.source === "review" ? ["What changed", e.changes.flatMap(changeLines).join("\n")] : ["About", e.changes.map((c) => `- ${linkTo(c)}`).join("\n")],
    ["Not kept", capped(rejected).join("\n")],
  ];
  const body = sections.filter(([, text]) => text).map(([name, text]) => `\n${name ? `## ${name}\n\n` : ""}${text}\n`).join("");
  return `---\n${front.join("\n")}\n---\n# ${e.title}\n\n_${shown(at)}, ${who}_\n${body}`;
}

/**
 * Write an entry. Returns { id, path, title }.
 * `changes`: { type, change, id, title, path, from?, kept? }, where `kept` is a
 * list of sentences about the parts that changed.
 */
export async function addEntry(ws, input) {
  const changes = input.changes ?? [];
  const first = changes[0]?.type === "links" ? "links between items" : oneLine(changes[0]?.title);
  const title = oneLine(input.title).slice(0, 120).trim() || (first && `Changes to ${first}${changes.length > 1 ? ` and ${changes.length - 1} more` : ""}`);
  if (!title) throw new JdcError("INVALID_INPUT", "A timeline entry needs a title.");
  const at = new Date().toISOString(), id = newId("tl");
  const rel = await ws.uniquePath("timeline", `${at.slice(0, 10)}-${at.slice(11, 19).replace(/:/g, "")}-${slugify(title)}`, ".md");
  await ws.writeRaw(rel, Buffer.from(compose(id, at, { ...input, title, changes })), { actor: "timeline" });
  return { id, path: rel, title };
}

/** An entry someone asked for. `items` lists ids or paths of what it is about. */
export function noteEntry(ws, body, source) {
  const changes = (Array.isArray(body.items) ? body.items : []).map((i) => ws.resolve(String(i))).filter((e, i, all) => all.indexOf(e) === i).map((e) => ({ type: e.type, id: e.id, title: e.title, path: e.path }));
  if (!oneLine(body.title)) throw new JdcError("INVALID_INPUT", "A timeline entry needs a title.");
  return addEntry(ws, { title: body.title, message: body.message, why: body.why, decisions: body.decisions, risks: body.risks, by: source === "agent" ? body.agent : null, source, changes });
}

/** Add a note below an entry. What was written before stays as it is. */
export async function addNote(ws, idOrPath, text) {
  const entry = ws.resolve(idOrPath);
  if (entry.type !== "timeline") throw new JdcError("INVALID_INPUT", `"${entry.path}" is not a timeline entry.`);
  const note = clean(text);
  if (!note) throw new JdcError("INVALID_INPUT", "The note is empty.");
  const before = (await ws.readFileBytes(entry.path)).toString("utf8").trimEnd();
  const heading = /^## Added later\s*$/m.test(before) ? "\n" : "\n\n## Added later\n\n";
  const line = `- ${shown(new Date().toISOString())}: ${note.replace(/\n(?=[^\n])/g, "\n  ")}\n`;
  await ws.writeRaw(entry.path, Buffer.from(before + heading + line), { actor: "timeline", ifRevision: entry.rev });
  return { id: entry.id, path: entry.path, title: entry.title };
}
