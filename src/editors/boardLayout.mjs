/**
 * Where the shapes of a board go: for boards that the code scan drafts, and for
 * the Arrange button of the board editor.
 *
 * Arrangement: shapes stand in the cells of a grid about the shape of a screen.
 * Good is: connected shapes side by side, arrows that run down or to the right,
 * few crossings, no line that has to pass another shape. Groups are arranged
 * inside first and then moved as one shape.
 *
 * The free space is for the lines (boardRoute.mjs runs them there). More space
 * makes the whole board smaller on the screen, and so harder to read.
 */

/** Free space between columns and between rows. */
const SIDE_GAP = 80, STEP_GAP = 80;
/** Inside a group: the border, and room for its name on top. */
const BORDER = 36, NAME_H = 48;
/** The part of a laptop screen that a board gets. */
const SCREEN = { w: 900, h: 560 };
/** How long to look for a better arrangement: moves to try, and less of them on a large board so that it stays under about a second. */
const TRIES = 30_000, WORK = 6_000_000;

/**
 * The order in which arrows run forward, but for the ones that close a circle
 * (Eades, Lin and Smyth 1993): shapes nothing points at first, shapes that point
 * at nothing last, and in a circle the one that uses most and is used least.
 */
function orderOf(ids, links) {
  const left = new Set(ids), out = new Map(ids.map((id) => [id, 0])), into = new Map(ids.map((id) => [id, 0])), head = [], tail = [];
  for (const [a, b] of links) { out.set(a, out.get(a) + 1); into.set(b, into.get(b) + 1); }
  const take = (id, list) => { left.delete(id); list.push(id); for (const [a, b] of links) { if (a === id) into.set(b, into.get(b) - 1); if (b === id) out.set(a, out.get(a) - 1); } };
  while (left.size) {
    const now = [...left], end = now.find((id) => !out.get(id));
    if (end !== undefined) { take(end, tail); continue; }
    const start = now.find((id) => !into.get(id));
    if (start !== undefined) { take(start, head); continue; }
    take(now.reduce((x, y) => (out.get(y) - into.get(y) > out.get(x) - into.get(x) ? y : x)), head);
  }
  return [...head, ...tail.reverse()];
}

/**
 * How bad an arrangement is. `at` holds [column, row] per shape. The numbers are
 * weights: a line that is one cell longer costs 1. Change them and look at a few
 * boards; tests/board-layout.test.mjs keeps the least that must stay true.
 */
const COST = { across: 0.5, against: 3.5, sideways: 0.4, through: 5, cross: 1.6, size: 1.2, loose: 0.6 };

/** Arrange shapes that stand in the same group, or outside of all groups, in the cells of a grid. */
function arrange(ids, links, size) {
  const n = ids.length, index = new Map(ids.map((id, i) => [id, i])), order = orderOf(ids, links), rank = new Map(order.map((id, i) => [id, i]));
  // Two shapes that use each other are one line here, in the direction of the order.
  const pairs = [...new Set(links.map(([a, b]) => (rank.get(a) < rank.get(b) ? `${index.get(a)} ${index.get(b)}` : `${index.get(b)} ${index.get(a)}`)))].map((k) => k.split(" ").map(Number));
  const own = ids.map((_, i) => pairs.flatMap((p, k) => (p.includes(i) ? [k] : [])));
  const cellW = ids.reduce((sum, id) => sum + size.get(id).w, 0) / n + SIDE_GAP, cellH = ids.reduce((sum, id) => sum + size.get(id).h, 0) / n + STEP_GAP;
  const cols = Math.min(n, Math.max(2, Math.ceil(Math.sqrt((n * cellH * SCREEN.w) / (cellW * SCREEN.h))) + 1)), rows = Math.min(n, Math.ceil(n / cols) + 2);

  // This runs some hundred thousand times, so plain numbers in arrays: cell, column and row of each shape, both ends of each line.
  const cells = new Int16Array(cols * rows).fill(-1), at = new Int16Array(n), col = new Int16Array(n), row = new Int16Array(n);
  const A = Int16Array.from(pairs, (p) => p[0]), B = Int16Array.from(pairs, (p) => p[1]), m = pairs.length;
  const put = (i, cell) => { cells[cell] = i; if (i >= 0) { at[i] = cell; col[i] = cell % cols; row[i] = Math.floor(cell / cols); } };
  order.forEach((id, k) => put(index.get(id), k));
  const turn = (p, q, r) => (col[q] - col[p]) * (row[r] - row[p]) - (row[q] - row[p]) * (col[r] - col[p]);
  /** Do the straight lines j and k cross? */
  const cut = (j, k) => {
    const a = A[j], b = B[j], c = A[k], d = B[k];
    if (a === c || a === d || b === c || b === d) return false;
    return turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;
  };
  /** Does the straight line k pass the shape in this cell closely? */
  const passes = (k, cell, x, y) => {
    const i = cells[cell], a = A[k], b = B[k], ax = col[a], ay = row[a], bx = col[b], by = row[b];
    if (i < 0 || i === a || i === b || (x < ax && x < bx) || (x > ax && x > bx) || (y < ay && y < by) || (y > ay && y > by)) return false;
    const off = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    return off * off < 0.16 * ((bx - ax) ** 2 + (by - ay) ** 2);
  };
  const length = (k) => { const dx = col[B[k]] - col[A[k]], dy = row[B[k]] - row[A[k]]; return Math.abs(dx) + Math.abs(dy) + (dx && dy ? COST.across : 0) + (dy < 0 ? COST.against : dy ? 0 : dx < 0 ? COST.against / 2 : COST.sideways); };
  /** The part of the cost that a change of the two cells can change; `mine` are the lines of the shapes in them. */
  const cost = (from, to, mine) => {
    let sum = 0, x1 = cols, x2 = 0, y1 = rows, y2 = 0, loose = 0, count = 0;
    const fx = from % cols, fy = Math.floor(from / cols), tx = to % cols, ty = Math.floor(to / cols);
    for (const k of mine) {
      const a = A[k], b = B[k];
      sum += length(k);
      for (let y = Math.min(row[a], row[b]); y <= Math.max(row[a], row[b]); y++) for (let x = Math.min(col[a], col[b]); x <= Math.max(col[a], col[b]); x++) if (passes(k, y * cols + x, x, y)) sum += COST.through;
      for (let j = 0; j < m; j++) if (cut(j, k)) sum += mine.includes(j) ? COST.cross / 2 : COST.cross;
    }
    for (let j = 0; j < m; j++) if (!mine.includes(j)) { if (passes(j, from, fx, fy)) sum += COST.through; if (passes(j, to, tx, ty)) sum += COST.through; }
    for (let i = 0; i < n; i++) { const x = col[i], y = row[i]; if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; if (!own[i].length) { loose += y; count++; } }
    return sum + (count * y2 - loose) * COST.loose + n * COST.size * Math.max(1, ((x2 - x1 + 1) * cellW) / SCREEN.w, ((y2 - y1 + 1) * cellH) / SCREEN.h);
  };
  // Annealing: try moves, at first also ones that make it worse. Its own random numbers, so a board always gets the same arrangement.
  let seed = 7;
  const random = (max) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * max); };
  const move = (from, to) => { const i = cells[from], j = cells[to]; put(i, to); put(j, from); };
  const tries = Math.min(TRIES, Math.floor(WORK / (n + (4 * pairs.length * (pairs.length + 4)) / n)));
  let now = 0, least = 0, best = [...at];
  for (let t = 0; t < tries && n > 1; t++) {
    const from = at[random(n)], to = random(cells.length);
    if (from === to) continue;
    const mine = cells[to] < 0 ? own[cells[from]] : [...own[cells[from]], ...own[cells[to]].filter((k) => !own[cells[from]].includes(k))], before = cost(from, to, mine);
    move(from, to);
    const change = cost(from, to, mine) - before, heat = 4 * (1 - t / tries) ** 2;
    if (change <= 0 || random(1e6) / 1e6 < Math.exp(-change / heat)) { now += change; if (now < least - 1e-9) { least = now; best = [...at]; } } else move(to, from);
  }

  // Cells to places. A column is as wide as its widest shape; empty columns and rows take no space.
  const across = Array(cols).fill(0), down = Array(rows).fill(0);
  ids.forEach((id, i) => { put(i, best[i]); across[col[i]] = Math.max(across[col[i]], size.get(id).w); down[row[i]] = Math.max(down[row[i]], size.get(id).h); });
  const starts = (sizes, gap) => { let v = 0; return sizes.map((s) => { const start = v; if (s) v += s + gap; return start; }); };
  const xs = starts(across, SIDE_GAP), ys = starts(down, STEP_GAP);
  return {
    at: new Map(ids.map((id, i) => [id, { x: xs[col[i]] + (across[col[i]] - size.get(id).w) / 2, y: ys[row[i]] + (down[row[i]] - size.get(id).h) / 2 }])),
    w: Math.max(...across.map((s, i) => (s ? xs[i] + s : 0))), h: Math.max(...down.map((s, i) => (s ? ys[i] + s : 0))),
  };
}

/**
 * @param {{id: string, parent?: string, w: number, h: number}[]} shapes
 * @param {{from: string, to: string}[]} edges
 * @returns {Map<string, {x: number, y: number, w: number, h: number}>} place and size per shape id. As in the file, a
 *   shape in a group counts from the corner of that group. Only groups change size: each fits what is in it.
 */
export function layoutBoard(shapes, edges) {
  const byId = new Map(shapes.map((s) => [s.id, s])), size = new Map(shapes.map((s) => [s.id, { w: s.w, h: s.h }])), out = new Map();
  /** From a shape outwards. Stops at a group that is, by a mistake in the file, inside itself. */
  const chain = (id) => { const list = [id]; for (let p = byId.get(id).parent; p && byId.has(p) && !list.includes(p); p = byId.get(p).parent) list.push(p); return list; };
  const inside = new Map([[undefined, []]]);
  for (const s of shapes) { const p = chain(s.id)[1]; inside.set(p, [...(inside.get(p) ?? []), s.id]); }
  // A line between shapes in different groups pulls on the two groups that stand side by side.
  const links = new Map([...inside.keys()].map((k) => [k, new Map()]));
  for (const e of edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    const a = chain(e.from), b = chain(e.to), shared = a.find((id) => b.includes(id)), x = shared === undefined ? a.at(-1) : a[a.indexOf(shared) - 1], y = shared === undefined ? b.at(-1) : b[b.indexOf(shared) - 1];
    if (x !== undefined && y !== undefined && x !== y) links.get(shared).set(`${x}\n${y}`, [x, y]);
  }
  const visit = (id) => {
    const ids = inside.get(id);
    for (const c of ids) if (inside.has(c)) visit(c);
    const { at, w, h } = arrange(ids, [...links.get(id).values()], size);
    const [left, top] = id === undefined ? [0, 0] : [BORDER, NAME_H];
    for (const [c, p] of at) out.set(c, { x: Math.round(p.x + left), y: Math.round(p.y + top), ...size.get(c) });
    if (id !== undefined) size.set(id, { w: Math.ceil(w + 2 * BORDER), h: Math.ceil(h + NAME_H + BORDER) });
  };
  if (inside.get(undefined).length) visit(undefined);
  return out;
}
