/**
 * How big the tables of an ERD are and where they go. Used by the ERD editor
 * (drawing and the Arrange button), the MySQL import, the code scan, the HTML
 * export and the review.
 *
 * Sizes are worked out from the text, never measured, and everything that draws
 * a table uses the sizes from here. That is the point of this file: when the
 * layout and the drawing disagree about a size, tables cover each other.
 *
 * Arrangement: tables that others point at go left, the tables that depend on
 * them go right. Groups that share no relationship stand apart, and tables with
 * no relationship at all are packed together below, out of the way of the lines.
 */

/** Row heights. Keep in step with `.ent` in src/index.css, src/review/review.css and src/export/style.mjs. */
export const HEAD_H = 28, ROW_H = 22;
/** A table is as wide as its text, within these limits. Longer text ends in "…". */
const MIN_W = 210, MAX_W = 340;
/** Most lines of the description under a table, and the height of a line. The whole text is in the inspector. */
const FOOT_LINES = 3, FOOT_LINE_H = 16;

/** Free space between columns (the lines run there, see erdRoute.mjs), between tables in a column, and around a group. */
const COLUMN_GAP = 140, TABLE_GAP = 48, GROUP_GAP = 110;
/** Gaps in the block of tables without relationships. No line runs there, so they can stand closer. */
const LOOSE_GAP = 36;
/** How much wider than tall the whole diagram should be, about the shape of a screen, and the least height worth splitting a column for. */
const SHAPE = 1.6, MIN_COLUMN = 900;

const list = (v) => (Array.isArray(v) ? v : []);
const length = (v) => String(v ?? "").length;

/** The text under a table. Of "Read from <path> (<kind of file>)", which the code scan writes, only the file name: the rest is the same everywhere. */
export const footText = (e) => {
  const text = String(e.description ?? "");
  if (typeof e.code !== "string" || !e.code) return text;
  const [before, after] = text.split(`Read from ${e.code}`);
  return after === undefined ? text : `${before}${e.code.slice(e.code.lastIndexOf("/") + 1)}${after.replace(/^ \([^)]*\)/, "")}`;
};

/** @returns {{ w: number, h: number, foot: number, lines: number }} size of a table; `foot` is the height of its description, `lines` how many lines fit */
export function tableSize(e) {
  const fields = list(e.fields);
  // Generous letter widths: a little empty space is better than cut text.
  const text = Math.max(length(e.name) * 8.4 + 60, ...fields.map((f) => 68 + length(f.name) * 7.3 + Math.min(160, length(f.type) * 7)));
  const w = Math.ceil(Math.min(MAX_W, Math.max(MIN_W, text)));
  const said = footText(e);
  const lines = Math.min(FOOT_LINES, Math.ceil((said.length * 7) / (w - 26))), foot = lines ? lines * FOOT_LINE_H + 8 : 0;
  return { w, h: HEAD_H + fields.length * ROW_H + foot + 3, foot, lines };
}

/** The tables of each group that is connected by relationships, in the order of the file. */
function groupsOf(ids, links) {
  const group = new Map(ids.map((id) => [id, [id]]));
  for (const [a, b] of links) {
    const x = group.get(a), y = group.get(b);
    if (x === y) continue;
    const [big, small] = x.length >= y.length ? [x, y] : [y, x];
    for (const id of small) { big.push(id); group.set(id, big); }
  }
  const order = new Map(ids.map((id, i) => [id, i]));
  return [...new Set(group.values())].map((g) => g.sort((a, b) => order.get(a) - order.get(b)));
}

/** Column number of each table: right of everything it points at. `links` are [table, the table it points at]. */
function layersOf(ids, links) {
  const parents = new Map(ids.map((id) => [id, []])), children = new Map(ids.map((id) => [id, []]));
  const depth = new Map(), open = new Set(), order = [];
  for (const [from, to] of links) parents.get(from).push(to);
  const visit = (id) => {
    open.add(id);
    let d = 0;
    for (const p of parents.get(id)) {
      if (open.has(p)) continue; // tables that point at each other in a circle
      if (!depth.has(p)) visit(p);
      children.get(p).push(id);
      d = Math.max(d, depth.get(p) + 1);
    }
    open.delete(id);
    depth.set(id, d);
    order.push(id);
  };
  for (const id of ids) if (!depth.has(id)) visit(id);
  // Move a table right until it stands beside the first one that needs it: shorter lines.
  for (const id of order.reverse()) {
    const next = children.get(id).map((c) => depth.get(c));
    if (next.length) depth.set(id, Math.max(depth.get(id), Math.min(...next) - 1));
  }
  const layers = [];
  for (const id of ids) (layers[depth.get(id)] ??= []).push(id);
  return layers.filter(Boolean);
}

/** Place one connected group with its top left corner at 0,0. */
function placeGroup(ids, links, size) {
  const layers = layersOf(ids, links), near = new Map(ids.map((id) => [id, []]));
  for (const [a, b] of links) { near.get(a).push(b); near.get(b).push(a); }
  // Order each column by where the related tables stand, a few times from both sides, so that lines cross less.
  const rank = new Map();
  const number = (layer) => layer.forEach((id, i) => rank.set(id, (i + 0.5) / layer.length));
  layers.forEach(number);
  for (let turn = 0; turn < 8; turn++) {
    for (const layer of turn % 2 ? [...layers].reverse() : layers) {
      const wish = new Map(layer.map((id) => [id, near.get(id).reduce((sum, n) => sum + rank.get(n), 0) / near.get(id).length]));
      layer.sort((a, b) => wish.get(a) - wish.get(b));
      number(layer);
    }
  }
  const area = ids.reduce((sum, id) => sum + (size.get(id).w + COLUMN_GAP) * (size.get(id).h + TABLE_GAP), 0);
  const limit = Math.max(MIN_COLUMN, Math.sqrt(area / SHAPE));
  const columns = [];
  for (const layer of layers) {
    // A tall layer continues in more columns, about equally full.
    const tall = layer.reduce((sum, id) => sum + size.get(id).h + TABLE_GAP, 0), share = tall / Math.ceil(tall / limit);
    let column = [], y = 0;
    for (const id of layer) {
      const h = size.get(id).h + TABLE_GAP;
      if (y > 0 && y + h / 2 > share) { columns.push(column); column = []; y = 0; }
      column.push(id);
      y += h;
    }
    columns.push(column);
  }
  const heights = columns.map((c) => c.reduce((sum, id) => sum + size.get(id).h + TABLE_GAP, -TABLE_GAP)), height = Math.max(...heights);
  const at = new Map();
  let x = 0;
  columns.forEach((column, i) => {
    let y = Math.round((height - heights[i]) / 2);
    for (const id of column) { at.set(id, { x, y }); y += size.get(id).h + TABLE_GAP; }
    x += Math.max(...column.map((id) => size.get(id).w)) + COLUMN_GAP;
  });
  return { at, w: x - COLUMN_GAP, h: height };
}

/**
 * @param {{id: string, name?: string, fields?: object[]}[]} entities
 * @param {{from: object, to: object}[]} relationships
 * @returns {Map<string, {x: number, y: number}>} position per entity id
 */
export function layoutErd(entities, relationships) {
  const size = new Map(entities.map((e) => [e.id, tableSize(e)]));
  const links = [];
  for (const r of relationships) {
    const from = r.from?.entity, to = r.to?.entity;
    if (from === to || !size.has(from) || !size.has(to)) continue;
    // The side with "one" is the table that is pointed at.
    links.push(r.to.cardinality !== "one" && r.from.cardinality === "one" ? [to, from] : [from, to]);
  }
  const groups = groupsOf([...size.keys()], links);
  const placed = groups.filter((g) => g.length > 1).map((g) => { const own = new Set(g); return placeGroup(g, links.filter(([a]) => own.has(a)), size); });
  placed.sort((a, b) => b.w * b.h - a.w * a.h);
  const loose = groups.filter((g) => g.length === 1).map(([id]) => id);

  const positions = new Map();
  const looseArea = loose.reduce((sum, id) => sum + (size.get(id).w + LOOSE_GAP) * (size.get(id).h + LOOSE_GAP), 0);
  const area = looseArea + placed.reduce((sum, g) => sum + (g.w + GROUP_GAP) * (g.h + GROUP_GAP), 0);
  const width = Math.max(...placed.map((g) => g.w), Math.sqrt(area * SHAPE));
  // Groups side by side in rows, the largest first.
  let x = 0, y = 0, row = 0;
  for (const g of placed) {
    if (x > 0 && x + g.w > width) { x = 0; y += row + GROUP_GAP; row = 0; }
    for (const [id, p] of g.at) positions.set(id, { x: p.x + x, y: p.y + y });
    x += g.w + GROUP_GAP;
    row = Math.max(row, g.h);
  }
  if (!loose.length) return positions;
  // Tables without relationships: each goes to the shortest column, so they stay close to the order of the file.
  const top = placed.length ? y + row + GROUP_GAP : 0, step = Math.max(...loose.map((id) => size.get(id).w)) + LOOSE_GAP;
  const ends = Array(Math.min(loose.length, Math.max(1, Math.floor((width + LOOSE_GAP) / step)))).fill(top);
  for (const id of loose) {
    const c = ends.indexOf(Math.min(...ends));
    positions.set(id, { x: c * step, y: ends[c] });
    ends[c] += size.get(id).h + LOOSE_GAP;
  }
  return positions;
}

/** The y below all tables that have a place, for adding more. 0 when there are none. */
export const bottomOf = (entities) => (entities.length ? Math.max(...entities.map((e) => (Number.isFinite(e.y) ? e.y : 0) + tableSize(e).h)) + GROUP_GAP : 0);

/** Where each table of a file is. An agent may leave x and y out; such tables are arranged below the others. */
export function placesOf(entities, relationships) {
  const known = entities.filter((e) => Number.isFinite(e.x) && Number.isFinite(e.y));
  const at = new Map(known.map((e) => [e.id, { x: e.x, y: e.y }]));
  if (known.length === entities.length) return at;
  const left = known.length ? Math.min(...known.map((e) => e.x)) : 0, top = bottomOf(known);
  for (const [id, p] of layoutErd(entities.filter((e) => !at.has(e.id)), relationships)) at.set(id, { x: p.x + left, y: p.y + top });
  return at;
}
