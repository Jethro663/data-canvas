/**
 * The code scan and the drift check. Both are one comparison: what the code
 * holds against what the canvas says.
 *
 *   scanCode(code)            what the code holds: tables, routes, parts
 *   compare(found, canvas)    a list of differences, each a row with a tick box
 *   buildDraft(rows, …)       the ticked rows as files and pins for a review
 *
 * On an empty canvas the differences are "there is no ERD yet" and so on, and
 * their draft is a whole ERD, API list and board. Later they are single tables,
 * columns, routes and parts. Nothing here writes a file: the person reviews the
 * draft like an agent's (desktop/core/src/review.rs, `propose`).
 *
 * How it stays honest, which matters more than finding everything:
 *   - What only the canvas has is never ticked by itself. It may be planned,
 *     and the scan may have missed it. The exception is what an earlier scan
 *     drew (it carries a `code` key with the path it came from): that one was
 *     in the code, so when it is gone, it is gone. A table drawn from a SQLite
 *     file is only gone when that file was read and does not have it: Git
 *     usually leaves such files out, so another computer may not have it.
 *   - An area with nothing in the code is not compared, instead of calling the
 *     whole ERD outdated.
 *   - What is uncertain is written on the item itself: a dashed line, a remark
 *     in the API list, a note on the column, and a page of what to check.
 *
 * It runs in the page, so both services share it (as with the MySQL import).
 */
import { layoutErd } from "../editors/erdLayout.mjs";
import { setFrontmatterKeys, splitFrontmatter } from "../frontmatter.mjs";
import { withoutComments } from "./text.mjs";
import { loose, readTables, SQLITE } from "./tables.mjs";
import { plainPath, readRoutes, routeKey } from "./routes.mjs";
import { connections, isProgram, partOf, readParts } from "./parts.mjs";

/** Folders whose code shows how something could be, not how the app is. */
const NOT_THE_APP = /(^|\/)(examples?|samples?|fixtures?|demos?|mocks?|__mocks__|stories|templates?\/examples?)\//i;
/** An item goes stale when one of its pinned files changes, so pin few: the files with the most in them. */
const MAX_PINS = 25;

const plural = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "x";
/** An id made from a name, so the same table keeps its id in every scan. */
const idMaker = (taken) => (prefix, name) => { const base = `${prefix}-${slug(name)}`; let id = base; for (let i = 2; taken.has(id); i++) id = `${base}-${i}`; taken.add(id); return id; };
const list = (v) => (Array.isArray(v) ? v : []);

// ------------------------------------------------------------------ what the code holds

/** @param {{ files: object[], databases?: object[], cut: number, truncated: boolean }} code  the answer of GET /api/code */
export function scanCode(code) {
  const notes = [];
  const left = code.files.filter((f) => !f.test && NOT_THE_APP.test(f.path)).length;
  const files = code.files.filter((f) => !f.test && f.text !== null && !NOT_THE_APP.test(f.path)).map((f) => ({ ...f, code: withoutComments(f.path, f.text) }));
  if (left) notes.push(`${plural(left, "file")} in example, sample and mock folders were not read.`);
  if (code.cut || code.truncated) notes.push("The project is very large, so a part of it was not read. Anything can be missing.");
  const tables = readTables(files, (code.databases ?? []).filter((d) => !d.test && !NOT_THE_APP.test(d.path))), routes = readRoutes(files);
  const context = { routes: routes.routes, calls: routes.calls, engine: tables.engine };
  const parts = readParts(files, context);
  return { files, databases: tables.databases, context, tables: tables.tables, routes: routes.routes, ...parts, notes: { general: notes, tables: tables.notes, routes: routes.notes, parts: parts.notes } };
}

// ------------------------------------------------------------------ the comparison

/** Types that mean the same in different languages. Used when an ERD was written by hand, in words of its own. */
const FAMILIES = [
  ["number", /^(tiny|small|medium|big)?(int|integer|serial|increments)\b|^(int|integer|bigint|long|short|byte|auto|bigauto|number|u?int\d*|unsigned\w*integer|int\d)\b/i],
  ["decimal", /^(decimal|numeric|float|double|real|money|bigdecimal)/i], ["yes or no", /^bool|^bit\b|^tinyint\(1\)/i],
  ["time", /^(date|time|timestamp|datetime|instant|zoned)/i], ["json", /^json/i], ["id", /^(uuid|guid|uniqueidentifier)/i],
  ["bytes", /^(blob|bytes|bytea|binary|varbinary|longblob)/i], ["text", /^(n?var)?char|^(tiny|medium|long|n|ci)?text|^str(ing)?\b|^string|^email|^url|^slug/i],
];
const family = (type) => FAMILIES.find(([name, re]) => re.test(type) && !(name === "number" && /^tinyint\(1\)/i.test(type)))?.[0] ?? null;
const sameType = (a, b, exact) => {
  if (!a || !b) return true;
  const plain = (t) => t.toLowerCase().replace(/\s+/g, "");
  if (plain(a) === plain(b)) return true;
  if (exact) return false;
  const x = family(a), y = family(b);
  return !x || !y || x === y;
};

/** Routes named in a document: `GET /users/{id}` anywhere in its text. */
export const routesIn = (body) => [...String(body).matchAll(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY)\s+(\/[^\s`|)"'<>]*(?:<[^\s>]*>[^\s`|)"']*)*)/g)].map((m) => ({ method: m[1], path: m[2].replace(/[.,;:]+$/, "") || "/", at: m.index }));
const answersTo = (a, b) => plainPath(a.path) === plainPath(b.path) && (a.method === b.method || a.method === "ANY" || b.method === "ANY");
/** A line of the list this file writes: "| `GET /users` | src/users.ts | |". */
const rowOf = (r) => `| \`${r.method} ${r.path.replaceAll("|", "\\|")}\` | ${r.file} | ${r.sure ? "" : "Address may be longer"} |`;

/**
 * @param {ReturnType<typeof scanCode>} found
 * @param {{ erds: object[], docs: object[], boards: object[] }} canvas  items as { id, path, title, rev, data | content }, without archived ones
 * @returns {{ rows: object[], areas: { erd: object, api: object, board: object } }}
 *   Row: { id, area, change: "new" | "add" | "change" | "remove", label, detail, on, fix, item, … }.
 *   `on` is the suggested tick; `fix: false` means there is nothing to draft, only something to know.
 */
export function compare(found, canvas) {
  const rows = [];
  const add = (row) => rows.push({ fix: true, on: true, detail: "", item: null, ...row });
  return { rows, areas: { erd: compareTables(found, canvas, add), api: compareRoutes(found, canvas, add), board: compareParts(found, canvas, add) } };
}

function compareTables(found, { erds }, add) {
  const { tables } = found;
  if (!tables.length) return { state: erds.length ? "unknown" : "none", why: noTables(found) };
  if (!erds.length) {
    add({ id: "erd/new", area: "erd", change: "new", label: `An ERD with ${plural(tables.length, "table")}`, detail: ways(tables) });
    return { state: "new" };
  }
  const drawn = erds.flatMap((item) => list(item.data.entities).map((e) => ({ item, e })));
  const at = (name) => drawn.find((d) => d.e.name === name) ?? drawn.find((d) => loose(d.e.name) === loose(name));
  const met = new Set(), home = new Map();
  for (const t of tables) { const d = at(t.name); if (d) { met.add(d.e); home.set(d.item, (home.get(d.item) ?? 0) + 1); } }
  // New tables go to the ERD that already has most of the code's tables.
  const main = [...home].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!main) {
    add({ id: "erd/new", area: "erd", change: "new", label: `An ERD with ${plural(tables.length, "table")}`, detail: `${ways(tables)}. None of them is in your ERDs.` });
    return { state: "new" };
  }
  for (const t of tables) {
    const d = at(t.name);
    if (!d) { add({ id: `erd/table/${t.name}`, area: "erd", change: "add", item: main, table: t, label: t.name, detail: `Table in ${t.file}` }); continue; }
    const scanned = typeof d.e.code === "string", fields = list(d.e.fields), key = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
    const seen = new Set();
    for (const f of t.fields) {
      const mine = fields.find((x) => x.name === f.name) ?? fields.find((x) => key(x.name) === key(f.name) || (f.ref && key(x.name) === key(`${f.name}_id`)));
      const base = { area: "erd", item: d.item, entity: d.e.id, table: t, field: f, label: `${d.e.name}.${f.name}` };
      if (!mine) { add({ ...base, id: `erd/field/${t.name}.${f.name}`, change: "add", detail: [f.type, `in ${t.file}`].filter(Boolean).join(", ") }); continue; }
      seen.add(mine);
      if (!sameType(mine.type, f.type, scanned)) add({ ...base, id: `erd/type/${t.name}.${f.name}`, change: "change", old: mine.id, detail: `${mine.type} on the canvas, ${f.type} in the code` });
    }
    for (const x of fields) if (!seen.has(x)) add({ id: `erd/gone/${t.name}.${x.name}`, area: "erd", change: "remove", on: false, item: d.item, entity: d.e.id, old: x.id, label: `${d.e.name}.${x.name}`, detail: `Not in ${t.file}. Planned, or gone?` });
  }
  // Compare only ERDs that are about this database: one with no table of the code may be a plan for later.
  for (const { item, e } of drawn) {
    if (met.has(e) || !home.has(item)) continue;
    const now = found.databases.find((d) => d.path === e.code);
    if (isDatabase(e.code) && (!now || now.tables.some((n) => loose(n) === loose(e.name)))) continue;
    const scanned = typeof e.code === "string";
    add({ id: `erd/gone/${e.id}`, area: "erd", change: "remove", on: scanned, item, entity: e.id, label: e.name, detail: scanned ? `An earlier scan read it from ${e.code}. It is not in the code now` : "On the canvas, not found in the code. Planned, or gone?" });
  }
  return { state: "compared", items: [...home.keys()], count: tables.length };
}

/** Was a table of an ERD read from a SQLite file? The same endings as in desktop/core/src/sqlite.rs. */
export const isDatabase = (path) => typeof path === "string" && /\.(sqlite3?|db3?|s3db)$/i.test(path);

/** "None" and "none that I can read" are different things. */
const noTables = ({ outside }) => { const db = outside.filter((o) => o.kind === "database").map((o) => o.label); return db.length ? `The code uses a database${db[0] === "Database" ? "" : ` (${db.join(", ")})`}, but the scan could not read how its tables are defined. Draw them yourself, or ask an agent to.` : "The scan found no table definitions in the code."; };

function compareRoutes(found, { docs }, add) {
  const { routes } = found;
  const api = docs.filter((d) => d.kind === "api").map((d) => ({ item: d, routes: routesIn(splitFrontmatter(d.content).body) })).filter((d) => d.routes.length);
  if (!routes.length) return { state: api.length ? "unknown" : "none", why: "The scan found no API routes in the code." };
  const scanned = api.find((d) => d.item.content.includes(TABLE_HEAD));
  if (!api.length) {
    const unsure = routes.filter((r) => !r.sure).length;
    add({ id: "api/new", area: "api", change: "new", label: `A list of ${plural(routes.length, "API route")}`, detail: `From ${plural(new Set(routes.map((r) => r.file)).size, "file")}${unsure ? `. ${unsure} may have a longer address` : ""}` });
    return { state: "new" };
  }
  const written = api.flatMap((d) => d.routes.map((r) => ({ ...r, item: d.item })));
  for (const r of routes) if (!written.some((w) => answersTo(w, r))) add({ id: `api/add/${routeKey(r)}`, area: "api", change: "add", route: r, item: scanned?.item ?? null, label: `${r.method} ${r.path}`, detail: `In ${r.file}${r.sure ? "" : ". The address may be longer"}` });
  const said = new Set();
  for (const w of written) {
    const k = `${w.item.id} ${routeKey(w)}`;
    if (said.has(k) || routes.some((r) => answersTo(w, r))) continue;
    said.add(k);
    // Only a line of the scan's own list can be taken out; other text is the person's.
    const line = lineAround(splitFrontmatter(w.item.content).body, w.at), own = w.item === scanned?.item && /^\| `[A-Z]+ \//.test(line);
    add({ id: `api/gone/${k}`, area: "api", change: "remove", fix: own, on: own, item: w.item, line, label: `${w.method} ${w.path}`, detail: own ? "An earlier scan found it. It is not in the code now" : `In "${w.item.title}", not found in the code. Planned, or gone?` });
  }
  return { state: "compared", items: api.map((d) => d.item), count: routes.length };
}
const lineAround = (text, at) => text.slice(text.lastIndexOf("\n", at) + 1, text.indexOf("\n", at) < 0 ? undefined : text.indexOf("\n", at));

function compareParts(found, { boards }, add) {
  const { parts, files, context } = found;
  if (!parts.length) return { state: "none", why: "The scan found no program code." };
  // Only a board that names its code can be compared. Boxes drawn by hand do not say which folder they mean.
  const item = boards.map((b) => ({ b, n: list(b.data.nodes).filter((n) => typeof n.code === "string").length })).sort((a, b) => b.n - a.n)[0];
  if (!item?.n) {
    add({ id: "board/new", area: "board", change: "new", label: `A board with ${plural(parts.length, "part")}`, detail: `${parts.slice(0, 4).map((p) => p.label).join(", ")}${parts.length > 4 ? ` and ${parts.length - 4} more` : ""}` });
    return { state: "new" };
  }
  const board = item.b, nodes = list(board.data.nodes).filter((n) => typeof n.code === "string"), byCode = new Map(nodes.map((n) => [n.code, n]));
  const name = (code) => byCode.get(code)?.label || code || "Top folder";
  const paths = nodes.filter((n) => !n.code.startsWith("lib:")).map((n) => n.code), program = files.filter((f) => isProgram(f.path));
  const row = (r) => add({ area: "board", item: board, ...r });
  const alive = new Set(program.map((f) => partOf(paths, f.path)));
  // A parent folder may be empty because all of its files moved to parts of their own.
  const gone = paths.filter((p) => !alive.has(p) && !program.some((f) => partOf([p], f.path) !== null));
  for (const p of gone) row({ id: `board/gone/${p}`, change: "remove", node: byCode.get(p).id, label: name(p), detail: `${p || "The top folder"} has no code any more` });
  const strays = new Map();
  for (const f of program) if (partOf(paths, f.path) === null) { const p = parts.map((x) => x.path).find((x) => partOf([x], f.path) !== null) ?? f.path; strays.set(p, (strays.get(p) ?? 0) + 1); }
  for (const [p, n] of strays) row({ id: `board/add/${p}`, change: "add", part: parts.find((x) => x.path === p) ?? { path: p, label: p, kind: "box", text: "" }, label: p || "Top folder", detail: `${plural(n, "file")} that no box on the board stands for` });

  const now = connections(files, [...paths.filter((p) => !gone.includes(p)), ...strays.keys()], context);
  const hidden = new Set(list(board.data.scan?.hidden).map((h) => list(h).join("\n")));
  const edges = list(board.data.edges), codeOf = new Map(nodes.map((n) => [n.id, n.code]));
  const drawn = new Set(edges.map((e) => `${codeOf.get(e.from)}\n${codeOf.get(e.to)}`));
  for (const l of now) {
    const key = `${l.from}\n${l.to}`;
    if (drawn.has(key) || hidden.has(key)) continue;
    const lib = l.to.startsWith("lib:");
    row({ id: `board/line/${key}`, change: "add", line: l, needs: [l.from, l.to].filter((p) => strays.has(p)).map((p) => `board/add/${p}`), label: `${name(l.from)} → ${lib ? l.to.split(":")[2] : name(l.to)}`, detail: l.evidence });
  }
  const still = new Set(now.map((l) => `${l.from}\n${l.to}`));
  for (const e of edges) {
    const from = codeOf.get(e.from), to = codeOf.get(e.to);
    if (typeof e.code !== "string" || from === undefined || to === undefined || gone.includes(from) || gone.includes(to) || still.has(`${from}\n${to}`)) continue;
    row({ id: `board/lost/${e.id}`, change: "remove", edge: e.id, label: `${name(from)} → ${name(to)}`, detail: "The code no longer shows this connection" });
  }
  return { state: "compared", items: [board], count: paths.length };
}

const ways = (tables) => { const n = new Map(); for (const t of tables) n.set(t.how, (n.get(t.how) ?? 0) + 1); return [...n].map(([how, c]) => (n.size > 1 ? `${c} from ${how}` : `From ${how}`)).join(", "); };

// ------------------------------------------------------------------ the draft

/** An ERD table made from a table of the code. References are filled in once every table has its ids. */
function entity(t, newId, place = {}) {
  const id = newId("ent", t.name), fieldIds = new Map(t.fields.map((f) => [f.name, newId(`f-${slug(t.name)}`, f.name)]));
  return {
    id, name: t.name, description: [t.description, `Read from ${t.file} (${t.how})`].filter(Boolean).join(" "), code: t.file, x: 0, y: 0, ...place,
    fields: t.fields.map((f) => erdField(f, fieldIds.get(f.name))),
    ...(t.indexes.length ? { indexes: t.indexes.map((x, i) => ({ id: newId(`idx-${slug(t.name)}`, String(i + 1)), ...(x.name ? { name: x.name } : {}), fields: x.fields.map((n) => fieldIds.get(n)), ...(x.unique ? { unique: true } : {}), ...(x.type ? { type: x.type } : {}) })) } : {}),
  };
}
const erdField = (f, id) => ({ id, name: f.name, ...(f.type ? { type: f.type } : {}), nullable: !!f.nullable && !f.pk, ...(f.pk ? { pk: true } : {}), ...(f.unique ? { unique: true } : {}), ...(f.note ? { note: f.note } : {}) });

/** Draw the references of some code tables between the entities of an ERD. */
function relate(data, tables, newId, only = () => true) {
  const at = (name) => data.entities.find((e) => e.name === name) ?? data.entities.find((e) => loose(e.name) === loose(name));
  for (const t of tables) {
    const from = at(t.name);
    for (const f of t.fields) {
      const to = f.ref && at(f.ref.table), field = from?.fields.find((x) => x.name === f.name);
      if (!to || !field || !only(t, f)) continue;
      const target = to.fields.find((x) => x.name === f.ref.field) ?? to.fields.find((x) => x.pk);
      field.references ??= { entity: to.id, ...(target ? { field: target.id } : {}) };
      if (data.relationships.some((r) => r.from?.entity === from.id && r.from?.field === field.id)) continue;
      const alone = f.unique || (f.pk && t.fields.filter((x) => x.pk).length === 1);
      data.relationships.push({ id: newId("rel", `${t.name}-${f.name}`), from: { entity: from.id, field: field.id, cardinality: alone ? "one" : "many", optional: true }, to: { entity: to.id, ...(target ? { field: target.id } : {}), cardinality: "one", ...(f.nullable ? { optional: true } : {}) } });
    }
  }
}

function newErd(found, id) {
  const newId = idMaker(new Set());
  const data = { formatVersion: 1, id, type: "erd", title: "Database, from the code", status: "draft", description: "Drafted by a code scan. It shows what the code defines, which can differ from the real database.", entities: found.tables.map((t) => entity(t, newId)), relationships: [] };
  relate(data, found.tables, newId);
  const at = layoutErd(data.entities, data.relationships);
  for (const e of data.entities) Object.assign(e, at.get(e.id));
  return data;
}

const NODE = { width: 210, height: 84 }, COLUMN = 320, ROW = 124;

/** Places boxes in columns, so that what uses something stands left of it. */
export function layoutParts(keys, lines) {
  const next = new Map(keys.map((k) => [k, lines.filter((l) => l.from === k && keys.includes(l.to)).sort((a, b) => b.n - a.n).map((l) => l.to)]));
  // Walk from the boxes that nothing points at. A line back to a box still being walked closes a circle and does not count.
  const into = (k) => lines.filter((l) => l.to === k).length, column = new Map(), order = [], open = new Set(), back = new Set();
  const walk = (k) => { if (column.has(k)) return; open.add(k); column.set(k, 0); for (const n of next.get(k)) if (open.has(n)) back.add(`${k}\n${n}`); else walk(n); open.delete(k); order.unshift(k); };
  for (const k of [...keys].sort((a, b) => into(a) - into(b) || next.get(b).length - next.get(a).length)) walk(k);
  for (const k of order) for (const n of next.get(k)) if (!back.has(`${k}\n${n}`)) column.set(n, Math.max(column.get(n), column.get(k) + 1));
  const columns = [];
  for (const k of order) (columns[column.get(k)] ??= []).push(k);
  const used = columns.filter(Boolean), tall = Math.max(...used.map((c) => c.length)), place = new Map();
  used.forEach((c, x) => {
    // Beside what points at it, to keep lines short.
    const wish = (k) => { const ys = lines.filter((l) => l.to === k && place.has(l.from)).map((l) => place.get(l.from).y); return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : 0; };
    [...c].sort((a, b) => wish(a) - wish(b)).forEach((k, i) => place.set(k, { x: x * COLUMN, y: Math.round((i + (tall - c.length) / 2) * ROW) }));
  });
  return place;
}

const partNode = (p, id, place) => {
  const text = [p.inside ? `In ${p.inside}` : "", p.text, p.rest ? "Rest of the folder" : ""].filter(Boolean).join(". ");
  return { id, kind: p.kind, label: p.label, ...(text ? { text } : {}), code: p.path, ...place, ...NODE };
};
const lineEdge = (l, id, from, to) => ({ id, from, to, ...(l.kind === "imports" ? {} : { label: l.kind }), ...(l.kind === "HTTP" ? { style: "dashed" } : {}), arrow: "end", code: l.kind });

function newBoard(found, id, erdId) {
  const newId = idMaker(new Set()), ids = new Map();
  const boxes = [...found.parts.map((p) => ({ key: p.path, p })), ...found.outside.map((o) => ({ key: o.key, o }))];
  const place = layoutParts(boxes.map((b) => b.key), found.lines);
  const nodes = boxes.map(({ key, p, o }) => {
    const nid = newId("n", p ? p.label : o.label);
    ids.set(key, nid);
    return p ? partNode(p, nid, place.get(key)) : { id: nid, kind: o.kind, label: o.label, code: key, ...(o.kind === "database" && erdId ? { ref: erdId } : {}), ...place.get(key), ...NODE };
  });
  const edges = found.lines.map((l) => lineEdge(l, newId("e", `${ids.get(l.from)}-${ids.get(l.to)}`), ids.get(l.from), ids.get(l.to)));
  return { formatVersion: 1, id, type: "board", title: "Parts of the code", status: "draft", description: "Drafted by a code scan. Each box is a folder. A solid line is an import that is in the code. A dashed line is a guess: one side mentions an address that the other answers.", scan: { hidden: found.hidden }, nodes, edges };
}

const TABLE_HEAD = "| Route | Code | Remark |\n| --- | --- | --- |";
const routeTable = (routes) => `${TABLE_HEAD}\n${routes.map(rowOf).join("\n")}\n`;
const doc = (meta, body) => setFrontmatterKeys(body, meta);

function newApi(routes, id) {
  return doc({ id, title: "API routes, from the code", type: "api", status: "draft", tags: ["from-code"] }, `# API routes, from the code\n\nDrafted by a code scan. It lists where a route is defined, and nothing about what it does.\n\n${routeTable(routes)}\n## Not known from the code scan\n\n- [ ] Who may call each route\n- [ ] What goes in and what comes back\n- [ ] Which routes are old and no longer used\n`);
}

/** The page of what to check: the scan's own doubts, and what no scan can see. */
function newNotes(found, id, ids, today) {
  const { notes } = found, say = (title, items) => (items.length ? `\n## ${title}\n\n${items.map((n) => `- [ ] ${n}`).join("\n")}\n` : "");
  const got = [found.parts.length && ids.board && `${plural(found.parts.length, "part")} on [[${ids.board}]]`, found.tables.length && ids.erd && `${plural(found.tables.length, "table")} in [[${ids.erd}]]. ${ways(found.tables)}`, found.routes.length && ids.api && `${plural(found.routes.length, "route")} in [[${ids.api}]]`].filter(Boolean);
  return doc({ id, title: "Code scan: what to check", type: "note", status: "draft", tags: ["from-code"] }, `# Code scan: what to check\n\nA scan on ${today} read ${plural(found.files.length, "file")} and drafted:\n\n${got.map((g) => `- ${g}`).join("\n")}\n\nIt reads the code as text and runs nothing. A thing that is missing here can still be in the code.\n${say("What the scan was not sure about", [...notes.general, ...notes.tables, ...notes.routes, ...notes.parts])}${say("What no scan can know", ["Why the parts are split this way. Write the reason as a decision.", "What is planned but not built, and what is built but no longer used.", "Which outside services are called without a package the scan knows.", ...(ids.erd ? ["Whether the real database matches what the code defines."] : [])])}`);
}

/**
 * Turn ticked rows into files and pins for POST /api/review/propose.
 * @param {object[]} rows    rows of `compare`, only the ticked ones
 * @param {object} found     the scan they come from
 * @param {{ ids: Set<string>, paths: Set<string> }} taken  what the workspace already uses
 * @param {{ today: string, home?: string }} options  `home` starts the paths of new items ("jdc/")
 */
export function buildDraft(rows, found, taken, { today, home = "" }) {
  const files = new Map(), pins = [], ticked = rows.filter((r) => r.fix), has = new Set(ticked.map((r) => r.id));
  const freeId = (id) => { let out = id; for (let i = 2; taken.ids.has(out); i++) out = `${id}-${i}`; return out; };
  const freePath = (stem, ext) => { let out = home + stem + ext; for (let i = 2; taken.paths.has(out); i++) out = `${home}${stem}-${i}${ext}`; return out; };
  const json = (data) => `${JSON.stringify(data, null, 2)}\n`;
  const put = (path, content, ifRevision) => files.set(path, { path, content, ...(ifRevision ? { ifRevision } : {}) });
  /** Pin the files an item was made from, most used first. An already pinned file counts as checked again. */
  const pin = (item, paths) => {
    const n = new Map();
    for (const p of paths) n.set(p, (n.get(p) ?? 0) + 1);
    const best = [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, MAX_PINS).map(([p]) => p);
    if (best.length) pins.push({ item, add: best });
  };

  /** Files to pin for tables. Not a database file: it changes with every row, which says nothing about the ERD. */
  const sources = (tables) => tables.filter((t) => t.how !== SQLITE).map((t) => t.file);

  // Whole new items.
  const ids = {};
  if (has.has("erd/new")) { ids.erd = freeId("erd-code"); put(freePath("models/code", ".erd.json"), json(newErd(found, ids.erd))); pin(ids.erd, sources(found.tables)); }
  if (has.has("api/new")) { ids.api = freeId("doc-code-routes"); put(freePath("docs/code-routes", ".md"), newApi(found.routes, ids.api)); pin(ids.api, found.routes.map((r) => r.file)); }
  if (has.has("board/new")) { ids.board = freeId("board-code"); put(freePath("boards/code", ".board.json"), json(newBoard(found, ids.board, ids.erd))); }
  if (ids.erd || ids.api || ids.board) put(freePath("docs/code-scan", ".md"), newNotes(found, freeId("doc-code-scan"), ids, today));

  // Changes to items that are there, each item once.
  const groups = new Map();
  for (const r of ticked) if (r.change !== "new" && r.item) groups.set(r.item, [...(groups.get(r.item) ?? []), r]);
  for (const [item, own] of groups) {
    if (own[0].area === "api") {
      let text = item.content;
      for (const r of own) if (r.change === "remove") text = text.replace(`${r.line}\n`, "");
      const more = own.filter((r) => r.change === "add").map((r) => rowOf(r.route));
      if (more.length) { const from = text.indexOf(TABLE_HEAD) + TABLE_HEAD.length, rest = text.slice(from), end = from + (/^(?:\n\|[^\n]*)*/.exec(rest)?.[0].length ?? 0); text = `${text.slice(0, end)}\n${more.join("\n")}${text.slice(end)}`; }
      put(item.path, text, item.rev);
      pin(item.id, own.filter((r) => r.route).map((r) => r.route.file));
      continue;
    }
    const data = structuredClone(item.data);
    if (own[0].area === "erd") patchErd(data, own); else patchBoard(data, own, has);
    put(item.path, json(data), item.rev);
    if (own[0].area === "erd") pin(item.id, sources(own.filter((r) => r.table).map((r) => r.table)));
  }
  // Routes for a canvas whose API documents are all written by hand: a list of their own.
  const loners = ticked.filter((r) => r.area === "api" && r.change === "add" && !r.item).map((r) => r.route);
  if (loners.length) { const id = freeId("doc-code-routes"); put(freePath("docs/code-routes", ".md"), newApi(loners, id)); pin(id, loners.map((r) => r.file)); }
  return { files: [...files.values()], pins };
}

function patchErd(data, rows) {
  data.entities ??= []; data.relationships ??= [];
  const newId = idMaker(new Set([...data.entities.flatMap((e) => [e.id, ...list(e.fields).map((f) => f.id), ...list(e.indexes).map((x) => x.id)]), ...data.relationships.map((r) => r.id)]));
  for (const r of rows.filter((x) => x.change === "remove")) {
    if (r.old) { const e = data.entities.find((x) => x.id === r.entity); e.fields = e.fields.filter((f) => f.id !== r.old); if (e.indexes) e.indexes = e.indexes.filter((x) => !x.fields.includes(r.old)); } else data.entities = data.entities.filter((e) => e.id !== r.entity);
    // What pointed at it, or came from it, goes too.
    const hit = (end) => end?.entity === r.entity && (!r.old || end.field === r.old);
    data.relationships = data.relationships.filter((x) => !hit(x.from) && !hit(x.to));
    for (const e of data.entities) for (const f of list(e.fields)) if (hit(f.references)) delete f.references;
  }
  for (const r of rows.filter((x) => x.change === "change")) { const f = data.entities.find((e) => e.id === r.entity).fields.find((x) => x.id === r.old); f.type = r.field.type; }
  const bottom = Math.max(0, ...data.entities.map((e) => (e.y ?? 0) + list(e.fields).length * 22 + 120)), left = Math.min(...data.entities.map((e) => e.x ?? 0), 0);
  const fresh = rows.filter((x) => x.change === "add" && !x.entity).map((r) => entity(r.table, newId));
  for (const r of rows.filter((x) => x.change === "add" && x.entity)) data.entities.find((e) => e.id === r.entity).fields.push(erdField(r.field, newId(`f-${slug(r.table.name)}`, r.field.name)));
  data.entities.push(...fresh);
  const names = new Set(fresh.map((e) => e.name)), fields = new Set(rows.filter((r) => r.change === "add" && r.field).map((r) => r.field));
  relate(data, rows.filter((r) => r.table).map((r) => r.table).filter((t, i, all) => all.indexOf(t) === i), newId, (t, f) => names.has(t.name) || fields.has(f));
  const at = layoutErd(fresh, data.relationships.filter((r) => fresh.some((e) => e.id === r.from.entity) && fresh.some((e) => e.id === r.to.entity)));
  for (const e of fresh) { const p = at.get(e.id); Object.assign(e, { x: p.x + left, y: p.y + bottom }); }
}

function patchBoard(data, rows, ticked) {
  data.nodes ??= []; data.edges ??= [];
  const newId = idMaker(new Set([...data.nodes, ...data.edges].map((x) => x.id)));
  const idOf = (code) => data.nodes.find((n) => n.code === code)?.id;
  const bottom = Math.max(0, ...data.nodes.map((n) => (n.parent ? 0 : (n.y ?? 0) + (n.height ?? 80)))) + 60;
  let x = 0;
  const place = () => ({ x: (x++) * COLUMN, y: bottom });
  for (const r of rows) {
    if (r.node) { data.nodes = data.nodes.filter((n) => n.id !== r.node); data.edges = data.edges.filter((e) => e.from !== r.node && e.to !== r.node); }
    if (r.edge) data.edges = data.edges.filter((e) => e.id !== r.edge);
    if (r.part) data.nodes.push(partNode(r.part, newId("n", r.part.label), place()));
  }
  for (const { line, needs } of rows.filter((r) => r.line)) {
    if (!needs.every((n) => ticked.has(n))) continue; // its box was not ticked
    if (line.to.startsWith("lib:") && !idOf(line.to)) { const [, kind, label] = line.to.split(":"); data.nodes.push({ id: newId("n", label), kind, label, code: line.to, ...place(), ...NODE }); }
    const from = idOf(line.from), to = idOf(line.to);
    if (from && to) data.edges.push(lineEdge(line, newId("e", `${from}-${to}`), from, to));
  }
}

/** The differences as text to paste to an agent, for the person who wants the code changed and not the canvas. */
export function asText(rows, found) {
  const names = { erd: "Tables (ERD)", api: "API routes", board: "Parts (board)" }, unsure = Object.values(found.notes).flat();
  const said = { add: "In the code, not on the canvas", change: "Different", remove: "On the canvas, not in the code", new: "Not drawn yet" };
  const parts = Object.keys(names).map((area) => [names[area], rows.filter((r) => r.area === area)]).filter(([, own]) => own.length);
  return `# Differences between the code and the canvas\n\nFound by reading the code as text, so check each one in the code before you act on it.\n${parts.map(([name, own]) => `\n## ${name}\n\n${own.map((r) => `- ${said[r.change]}: \`${r.label}\`. ${r.detail}${r.item ? ` (${r.item.path})` : ""}`).join("\n")}\n`).join("")}${unsure.length ? `\n## What the scan was not sure about\n\n${unsure.map((n) => `- ${n}`).join("\n")}\n` : ""}`;
}
