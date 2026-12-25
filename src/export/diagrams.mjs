/**
 * Boards, ERDs and the workspace graph as plain HTML and SVG, for the project
 * export (page.mjs). Everything here is pure: data in, markup out. It needs no
 * browser and no React, so the exported file needs neither, and tests can run it.
 *
 * How a diagram is built: boxes are absolutely positioned <div>s (so the
 * browser wraps their text), and lines are one <svg> underneath. Shapes and
 * crow's-foot ends follow the editors (BoardEditor.tsx, ErdEditor.tsx); the
 * matching styles are in style.mjs.
 *
 * A board connection without a chosen side (agents often leave it out) takes
 * the sides that give the shortest line around the other shapes. The board
 * editor asks `openSides` here for the same sides.
 *
 * One deliberate difference from the editors: line labels are drawn over the
 * shapes, so none is hidden in a file where nothing can be moved.
 *
 * The review tab (src/review/) uses the same drawings and passes `mark`: given
 * a slot such as "nodes/<id>" or "fields/<table>/<id>", it returns the class and
 * piece id to put on that element, or null.
 */
import { getSmoothStepPath } from "@xyflow/react";

/** Size of a graph card. Keep in step with layoutGraph in src/graphLayout.ts. */
const CARD_W = 190, CARD_H = 48;
/** Default size per board shape. Keep in step with KINDS in BoardEditor.tsx. */
const SHAPE_SIZE = { box: [160, 70], service: [160, 80], database: [150, 90], client: [160, 80], queue: [160, 60], storage: [150, 80], external: [160, 70], actor: [120, 60], decision: [130, 100], note: [180, 110], text: [180, 40], group: [360, 240], boundary: [420, 280], doc: [200, 90] };
const CONTAINERS = new Set(["group", "boundary"]);
/** Row heights of an ERD table. Fixed here and in style.mjs, because lines end at a row's middle. */
const HEAD_H = 28, ROW_H = 22;
/** Free space around a diagram, enough for lines that loop around the outside. */
const PAD = 50;

export const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Files are written by hand and by agents too, so a number may be missing or text. */
const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);
const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
/** A colour from a file goes into a style attribute: allow only what a colour can contain. */
const color = (c) => (typeof c === "string" && /^[#\w(),.%\s-]{1,60}$/.test(c) ? c : null);

const unmarked = () => null;
/** Attributes for an element that belongs to a change under review. */
const attrs = (cls, m) => `class="${cls}${m?.cls ? ` ${m.cls}` : ""}"${m ? ` data-piece="${esc(m.piece)}"` : ""}`;

/** Wrap positioned parts in a frame that starts at 0,0. `parts` gets the offset to add to every coordinate. */
function frame(boxes, label, parts) {
  const minX = Math.min(...boxes.map((b) => b.x)) - PAD, minY = Math.min(...boxes.map((b) => b.y)) - PAD;
  const w = Math.ceil(Math.max(...boxes.map((b) => b.x + b.w)) + PAD - minX), h = Math.ceil(Math.max(...boxes.map((b) => b.y + b.h)) + PAD - minY);
  const { lines, nodes, labels } = parts;
  const view = `viewBox="${minX} ${minY} ${w} ${h}" width="${w}" height="${h}"`;
  const at = (b) => `left:${b.x - minX}px;top:${b.y - minY}px;width:${b.w}px;`;
  return `<div class="dia" tabindex="0" role="group" aria-label="${esc(label)}" data-w="${w}" data-h="${h}"><div class="dia-size" style="width:${w}px;height:${h}px"><div class="dia-in" style="width:${w}px;height:${h}px">`
    + `${nodes.filter((n) => n.under).map((n) => n.html(at(n.box))).join("")}<svg class="lines" aria-hidden="true" ${view}>${lines.join("")}</svg>`
    + `${nodes.filter((n) => !n.under).map((n) => n.html(at(n.box))).join("")}<svg class="lines" aria-hidden="true" ${view}>${labels.join("")}</svg></div></div></div>`;
}

const lineLabel = (text, x, y, m) => { const w = String(text).length * 6.6 + 10; return `<g${m ? ` ${attrs("", m)}` : ""} transform="translate(${x},${y})"><rect class="lb" x="${-w / 2}" y="-9" width="${w}" height="18" rx="3"/><text class="lt">${esc(text)}</text></g>`; };

// ---------------------------------------------------------------- boards

const SIDES = { t: "top", r: "right", b: "bottom", l: "left" };
const sidePoint = (b, s) => (s === "t" ? [b.x + b.w / 2, b.y] : s === "b" ? [b.x + b.w / 2, b.y + b.h] : s === "l" ? [b.x, b.y + b.h / 2] : [b.x + b.w, b.y + b.h / 2]);
/** How many of `boxes` a line runs through. The line has only horizontal and vertical parts (its rounded corners are ignored). */
function crossed(path, boxes) {
  const p = [...path.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]);
  return boxes.filter((b) => p.some(([x, y], i) => { const [u, v] = p[i + 1] ?? [x, y]; return Math.max(x, u) > b.x + 1 && Math.min(x, u) < b.x + b.w - 1 && Math.max(y, v) > b.y + 1 && Math.min(y, v) < b.y + b.h - 1; })).length;
}
/** The line from box a to box b. A side the file names is kept; an open side is chosen to avoid `obstacles`, then to be short and straight. */
function route(a, b, from, to, obstacles) {
  let best;
  for (const s of SIDES[from] ? [from] : "rblt") for (const t of SIDES[to] ? [to] : "lrtb") {
    const [sourceX, sourceY] = sidePoint(a, s), [targetX, targetY] = sidePoint(b, t);
    const [path, x, y] = getSmoothStepPath({ sourceX, sourceY, sourcePosition: SIDES[s], targetX, targetY, targetPosition: SIDES[t] });
    // Facing sides (right to left, bottom to top) look calmest, so another pair must save some distance.
    const facing = "rl lr bt tb".includes(s + t);
    const cost = crossed(path, obstacles) * 10_000 + Math.abs(sourceX - targetX) + Math.abs(sourceY - targetY) + (facing ? 0 : 60);
    if (!best || cost < best.cost) best = { path, x, y, cost, from: s, to: t };
  }
  return best;
}

/** Where each shape is on the board, by id. */
function boxesOf(nodes) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  /** A child's x/y count from its parent; `seen` stops a parent loop in a broken file. */
  const place = (n, seen = new Set()) => {
    const p = byId.get(n.parent);
    const own = { x: num(n.x, 0), y: num(n.y, 0), depth: 0 };
    if (!p || seen.has(n.id)) return own;
    const base = place(p, seen.add(n.id));
    return { x: base.x + own.x, y: base.y + own.y, depth: base.depth + 1 };
  };
  return new Map(nodes.map((n) => { const [w, h] = SHAPE_SIZE[n.kind] ?? SHAPE_SIZE.box; return [n.id, { ...place(n), w: num(n.width, w), h: num(n.height, h) }]; }));
}
const obstaclesOf = (nodes, boxes) => nodes.filter((n) => !CONTAINERS.has(n.kind)).map((n) => boxes.get(n.id));

/** The sides each connection with an open side leaves from and arrives at, by connection id: { from: "r", to: "l" }. */
export function openSides(nodes, edges) {
  const open = edges.filter((e) => !SIDES[e.fromHandle] || !SIDES[e.toHandle]);
  if (!open.length) return new Map();
  const boxes = boxesOf(nodes);
  // The editor asks again on every step of a drag. On a very large board, going around every shape would make that stutter.
  const obstacles = open.length * nodes.length > 10_000 ? [] : obstaclesOf(nodes, boxes);
  return new Map(open.filter((e) => boxes.has(e.from) && boxes.has(e.to)).map((e) => [e.id, route(boxes.get(e.from), boxes.get(e.to), e.fromHandle, e.toHandle, obstacles)]));
}

/**
 * @param {object} board  parsed *.board.json
 * @param {(id: string) => {title: string, href: string} | null} item  finds an exported item by id
 */
export function boardDiagram(board, item, mark = unmarked) {
  const nodes = list(board.nodes);
  if (!nodes.length) return "";
  const boxes = boxesOf(nodes);
  const obstacles = obstaclesOf(nodes, boxes);
  const lines = [], labels = [];
  for (const e of list(board.edges)) {
    const a = boxes.get(e.from), b = boxes.get(e.to);
    if (!a || !b) continue;
    const { path, x: lx, y: ly } = route(a, b, e.fromHandle, e.toHandle, obstacles);
    lines.push(`<path ${attrs(`ln${e.style === "dashed" ? " dash" : ""}`, mark(`edges/${e.id}`))} d="${path}"${e.arrow === "none" ? "" : ' marker-end="url(#arrow)"'}${e.arrow === "both" ? ' marker-start="url(#arrow)"' : ""}/>`);
    if (e.label) labels.push(lineLabel(e.label, lx, ly, mark(`edges/${e.id}`)));
  }
  const shapes = nodes.map((n) => {
    const box = boxes.get(n.id), under = CONTAINERS.has(n.kind);
    const linked = n.ref ? item(n.ref) : null;
    const plain = under || n.kind === "note" || n.kind === "text";
    const c = color(n.color);
    const kind = SHAPE_SIZE[n.kind] ? n.kind : "box";
    const html = (at) => `<div ${attrs(`jn k-${kind}`, mark(`nodes/${n.id}`))} style="${at}height:${box.h}px;${c ? `border-color:${c};background:color-mix(in srgb, ${c} 16%, var(--node))` : ""}">`
      + `${plain ? "" : `<div class="kind">${n.kind === "doc" ? "linked item" : esc(n.kind)}</div>`}<div class="lbl">${esc(n.label || linked?.title)}</div>${n.text ? `<div class="txt">${esc(n.text)}</div>` : ""}`
      + `${linked ? `<a class="open" href="${linked.href}">Open “${esc(linked.title)}”</a>` : ""}</div>`;
    return { box, under, html };
  });
  // Outer groups first, so an inner group is drawn on top of the one around it.
  shapes.sort((x, y) => x.box.depth - y.box.depth);
  return frame([...boxes.values()], `Diagram: ${board.title ?? "board"}. The same content is listed as text below.`, { lines, nodes: shapes, labels });
}

/** The board in words: shapes nested as on the board, then connections. For screen readers, search and copying. */
export function boardText(board) {
  const nodes = list(board.nodes), edges = list(board.edges);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const name = (n) => (n ? n.label || `Unnamed ${n.kind}` : "(missing)");
  const done = new Set();
  const branch = (items) => (items.length ? `<ul>${items.map((n) => { done.add(n.id); return `<li>${esc(name(n))} <span class="muted">${esc(n.kind)}</span>${n.text ? `<br>${esc(n.text)}` : ""}${branch(nodes.filter((c) => c.parent === n.id && !done.has(c.id)))}</li>`; }).join("")}</ul>` : "");
  const shapes = branch(nodes.filter((n) => !byId.has(n.parent)));
  const arrow = { none: "—", both: "↔" };
  return `<h3>Shapes (${nodes.length})</h3>${shapes}${edges.length ? `<h3>Connections (${edges.length})</h3><ul>${edges.map((e) => `<li>${esc(name(byId.get(e.from)))} ${arrow[e.arrow] ?? "→"} ${esc(name(byId.get(e.to)))}${e.label ? `: ${esc(e.label)}` : ""}</li>`).join("")}</ul>` : ""}`;
}

// ---------------------------------------------------------------- ERDs

const keyOf = (f) => (f.pk ? "PK" : f.references ? "FK" : f.unique ? "UQ" : "");

export function erdDiagram(erd, mark = unmarked) {
  const entities = list(erd.entities);
  if (!entities.length) return "";
  const byId = new Map(entities.map((e) => [e.id, e]));
  const boxes = new Map(entities.map((e, i) => {
    const fields = list(e.fields);
    // Nothing is measured here, so allow generous letter widths (12 px text, 11 px monospace types).
    const w = Math.ceil(Math.max(210, String(e.name).length * 8 + 60, ...fields.map((f) => 60 + String(f.name).length * 7 + String(f.type ?? "").length * 6.8)));
    const foot = e.description ? Math.ceil((String(e.description).length * 6) / (w - 20)) * 16 + 8 : 0;
    return [e.id, { x: num(e.x, (i % 4) * 280), y: num(e.y, Math.floor(i / 4) * 260), w, h: HEAD_H + fields.length * ROW_H + foot + 3 }];
  }));

  /** Where a relationship meets a table: at its field's row, or at the heading when no field is named. */
  const rowY = (end) => { const i = list(byId.get(end.entity).fields).findIndex((f) => f.id === end.field); return boxes.get(end.entity).y + (i < 0 ? HEAD_H / 2 : HEAD_H + (i + 0.5) * ROW_H + 1); };
  /** Crow's foot: fork = many, bar = one, circle = optional. `d` points away from the table. */
  const foot = (x, y, d, end) => {
    const bar = (at) => `<path class="ln" d="M${x + d * at},${y - 7}v14"/>`, ring = (at) => `<circle class="ring" cx="${x + d * at}" cy="${y}" r="4.5"/>`;
    return end.cardinality === "many"
      ? `<path class="ln" d="M${x + d * 14},${y}L${x},${y - 8}M${x + d * 14},${y}L${x},${y + 8}"/>${end.optional ? ring(22) : bar(19)}`
      : `${bar(9)}${end.optional ? ring(19) : bar(15)}`;
  };
  const lines = [], labels = [];
  for (const r of list(erd.relationships)) {
    const a = boxes.get(r.from?.entity), b = boxes.get(r.to?.entity);
    if (!a || !b) continue;
    const self = a === b, right = self || a.x + a.w / 2 <= b.x + b.w / 2;
    const ds = right ? 1 : -1, dt = self ? 1 : -ds;
    const sourceX = ds > 0 ? a.x + a.w : a.x, targetX = dt > 0 ? b.x + b.w : b.x, sourceY = rowY(r.from), targetY = rowY(r.to);
    const side = (d) => (d > 0 ? "right" : "left");
    const [path, lx, ly] = getSmoothStepPath({ sourceX, sourceY, sourcePosition: side(ds), targetX, targetY, targetPosition: side(dt), offset: 24, borderRadius: 6 });
    lines.push(`<g ${attrs("rel", mark(`relationships/${r.id}`))}><path class="ln" d="${path}"/>${foot(sourceX, sourceY, ds, r.from)}${foot(targetX, targetY, dt, r.to)}</g>`);
    if (r.name) labels.push(lineLabel(r.name, lx, ly, mark(`relationships/${r.id}`)));
  }
  const tables = entities.map((e) => {
    const c = color(e.color);
    const rows = list(e.fields).map((f) => `<div ${attrs("frow", mark(`fields/${e.id}/${f.id}`))}><span class="key${f.references && !f.pk ? " fk" : ""}">${keyOf(f)}</span><span class="nm">${esc(f.name)}${f.nullable === false && !f.pk ? '<b class="nn">*</b>' : ""}</span><span class="ty">${esc(f.type)}</span></div>`).join("");
    return { box: boxes.get(e.id), html: (at) => `<div ${attrs("ent", mark(`entities/${e.id}`))} style="${at}${c ? `border-color:${c}` : ""}"><div class="ehead"${c ? ` style="background:color-mix(in srgb, ${c} 30%, var(--node))"` : ""}>${esc(e.name)}</div>${rows}${e.description ? `<div class="efoot">${esc(e.description)}</div>` : ""}</div>` };
  });
  return frame([...boxes.values()], `Diagram: ${erd.title ?? "ERD"}. The same content is listed as text below.`, { lines, nodes: tables, labels });
}

/** Every table with its fields, then relationships: the ERD in words. */
export function erdText(erd) {
  const entities = list(erd.entities), rels = list(erd.relationships);
  const byId = new Map(entities.map((e) => [e.id, e]));
  const fieldName = (e, id) => list(e?.fields).find((f) => f.id === id)?.name;
  const target = (ref) => { const e = byId.get(ref.entity), f = fieldName(e, ref.field); return `${e?.name ?? "(missing)"}${f ? `.${f}` : ""}`; };
  const notes = (f) => [f.nullable === false || f.pk ? "required" : "", f.unique && !f.pk ? "unique" : "", f.default ? `default ${f.default}` : "", f.references ? `references ${target(f.references)}` : "", f.note ?? ""].filter(Boolean).join("; ");
  const tables = entities.map((e) => `<h3>${esc(e.name)}</h3>${e.description ? `<p>${esc(e.description)}</p>` : ""}<div class="wide"><table><thead><tr><th scope="col">Field</th><th scope="col">Type</th><th scope="col">Key</th><th scope="col">Notes</th></tr></thead><tbody>${list(e.fields).map((f) => `<tr><td>${esc(f.name)}</td><td><code>${esc(f.type)}</code></td><td>${keyOf(f)}</td><td>${esc(notes(f))}</td></tr>`).join("")}</tbody></table></div>`).join("");
  const many = (end) => `${end?.optional ? "optional " : ""}${end?.cardinality ?? "?"}`;
  return `${tables}${rels.length ? `<h3>Relationships (${rels.length})</h3><ul>${rels.map((r) => `<li>${esc(target(r.from ?? {}))} (${esc(many(r.from))}) → ${esc(target(r.to ?? {}))} (${esc(many(r.to))})${r.name ? `: ${esc(r.name)}` : ""}</li>`).join("")}</ul>` : ""}`;
}

// ---------------------------------------------------------------- graph

/** Where the line from a card's middle towards (tx, ty) leaves the card. */
function border(cx, cy, tx, ty) {
  const dx = tx - cx, dy = ty - cy;
  if (!dx && !dy) return [cx, cy];
  const s = Math.min(Math.abs((CARD_W / 2 + 4) / (dx || 1e-9)), Math.abs((CARD_H / 2 + 4) / (dy || 1e-9)));
  return [cx + dx * s, cy + dy * s];
}

/**
 * @param {{nodes: object[], edges: object[]}} graph  Workspace.graph() output
 * @param {Map<string, {x: number, y: number}>} positions  from layoutGraph
 * @param {(path: string | null) => string | null} href  address of an exported item
 */
export function graphDiagram(graph, positions, href) {
  if (!graph.nodes.length) return "";
  const boxes = new Map(graph.nodes.map((n) => [n.key, { ...positions.get(n.key), w: CARD_W, h: CARD_H }]));
  const pair = (e) => [e.from, e.to].sort().join("|");
  const total = new Map(), seen = new Map();
  for (const e of graph.edges) total.set(pair(e), (total.get(pair(e)) ?? 0) + 1);
  const lines = [], labels = [];
  for (const e of graph.edges) {
    const a = boxes.get(e.from), b = boxes.get(e.to);
    if (!a || !b || a === b) continue;
    // Several links between the same two items fan out, whichever way they point.
    const i = seen.get(pair(e)) ?? 0;
    seen.set(pair(e), i + 1);
    const bend = (i - (total.get(pair(e)) - 1) / 2) * 56 * (e.from < e.to ? 1 : -1);
    const ax = a.x + CARD_W / 2, ay = a.y + CARD_H / 2, bx = b.x + CARD_W / 2, by = b.y + CARD_H / 2;
    const len = Math.max(1, Math.hypot(bx - ax, by - ay));
    const cx = (ax + bx) / 2 - ((by - ay) / len) * bend, cy = (ay + by) / 2 + ((bx - ax) / len) * bend;
    const [sx, sy] = border(ax, ay, cx, cy), [tx, ty] = border(bx, by, cx, cy);
    lines.push(`<path class="ln${e.explicit ? " typed" : " dash"}" d="M${sx},${sy}Q${cx},${cy} ${tx},${ty}" marker-end="url(#${e.explicit ? "arrow-typed" : "arrow"})"/>`);
    if (e.explicit) labels.push(lineLabel(e.type, (sx + 2 * cx + tx) / 4, (sy + 2 * cy + ty) / 4));
  }
  const nodes = graph.nodes.map((n) => ({
    box: boxes.get(n.key),
    html: (at) => { const to = href(n.path); const tag = to ? "a" : "div"; return `<${tag} class="gn t-${esc(n.type)}"${to ? ` href="${to}"` : ""} style="${at}height:${CARD_H}px"><b>${esc(n.title)}</b><span>${n.missing ? "missing" : esc([n.kind ?? n.type, n.status].filter(Boolean).join(" · "))}</span></${tag}>`; },
  }));
  return frame([...boxes.values()], "Graph of all items and their links. Each item's page lists its links as text.", { lines, nodes, labels });
}
