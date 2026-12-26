/**
 * The lines of a board: which side of a shape each one leaves, and a way with
 * only horizontal and vertical parts that goes around the other shapes. Used by
 * the board editor, the HTML export and the review.
 *
 * What makes a busy board readable is that no two lines look like one:
 *   - Lines that meet a shape on the same side get a place of their own there.
 *   - Lines that run through the same gap run beside each other.
 * A side that the file names is kept, and that line meets the dot in the middle.
 *
 * How: every line first takes its shortest way. Then the ends are spread over
 * the sides, and each part of a line is moved, a small step at a time, to where
 * it covers and crosses the others least.
 */

const DIR = { t: [0, -1], b: [0, 1], l: [-1, 0], r: [1, 0] };
/** Straight room a line needs beside a shape before it turns, and at least the length of an arrowhead. */
const OUT = 28, ARROW = 18;
/** Distance between lines side by side, and between the ends of lines on one side. */
const TRACK = 12, END_GAP = 24, SLIDE = 8;
/** Ends use this part of a side; near a corner a line looks as if it misses the shape. */
const SPREAD = 0.7;
/** On these shapes a side is a point or an arc, so every line meets the middle. */
const POINTED = new Set(["decision", "queue", "actor"]);
/** The editor asks again on every step of a drag. Above these sizes lines do not go around shapes, or do not make way for each other (the last number: until the shape is dropped). */
const TOO_MANY = 10_000, TOO_MANY_LINES = 150, LINES_IN_DRAG = 40;

const vertical = (side) => side === "t" || side === "b";
const middle = (b, side) => (vertical(side) ? b.x + b.w / 2 : b.y + b.h / 2);
const edgeOf = (b, side) => (side === "t" ? b.y : side === "b" ? b.y + b.h : side === "l" ? b.x : b.x + b.w);

/**
 * A line is kept as the places of its parts: `at[0]` is the x of a vertical
 * part, `at[1]` the y of the horizontal part after it, and so on (the other way
 * round when it starts from the left or right side). So moving one part can
 * never make a line slant or come apart.
 */
function pointsOf(line) {
  const { at, s, start, end } = line, first = vertical(s) ? 0 : 1, points = [];
  for (let i = 0; i <= at.length; i++) {
    const before = i ? at[i - 1] : start, after = i < at.length ? at[i] : end;
    points.push((i + first) % 2 ? [before, after] : [after, before]);
  }
  return points;
}

const throughBoxes = (points, boxes) => {
  let n = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1], [bx, by] = points[i], x1 = Math.min(ax, bx), x2 = Math.max(ax, bx), y1 = Math.min(ay, by), y2 = Math.max(ay, by);
    for (const b of boxes) if (x2 > b.x - 5 && x1 < b.x + b.w + 5 && y2 > b.y - 5 && y1 < b.y + b.h + 5) n += x2 > b.x + 1 && x1 < b.x + b.w - 1 && y2 > b.y + 1 && y1 < b.y + b.h - 1 ? 1 : 0.02;
  }
  return n;
};
const lengthOf = (points) => points.reduce((n, p, i) => (i ? n + Math.abs(p[0] - points[i - 1][0]) + Math.abs(p[1] - points[i - 1][1]) : 0), 0);
const bendsOf = (points) => tidy(points).length - 2;

/** Drop points that change nothing. */
function tidy(points) {
  const out = [];
  for (const p of points) {
    const a = out.at(-1), b = out.at(-2);
    if (a && a[0] === p[0] && a[1] === p[1]) continue;
    if (b && ((a[0] === b[0] && a[0] === p[0]) || (a[1] === b[1] && a[1] === p[1]))) out.pop();
    out.push(p);
  }
  return out;
}

/** What is wrong with a line by itself: it runs through shapes, leaves a shape backwards, or has no room for its arrow. At `limit` it stops counting. */
function ownCost(line, points, limit = Infinity) {
  const d = DIR[line.s], e = DIR[line.t], n = points.length - 1;
  const out = (points[1][0] - points[0][0]) * d[0] + (points[1][1] - points[0][1]) * d[1], back = (points[n - 1][0] - points[n][0]) * e[0] + (points[n - 1][1] - points[n][1]) * e[1];
  const cramped = (v) => (v < 0 ? 9000 : v < ARROW ? 60 : 0);
  // The ends of a line touch its own two shapes, so only the parts between are held against those.
  const cost = cramped(out) + cramped(back) + lengthOf(points) + bendsOf(points) * 14;
  return cost >= limit ? Infinity : cost + throughBoxes(points, line.others) * 10_000 + throughBoxes(points.slice(1, -1), line.own) * 10_000;
}

/** Left, top, right and bottom of a line. */
const boxOf = (points) => { const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };

/** The cost of two lines that look like one. */
const ON_TOP = 250;
/** How much two lines get in each other's way: running on top of each other is far worse than crossing. */
function between(p, q) {
  let cost = 0;
  const e = p.box ??= boxOf(p), f = q.box ??= boxOf(q);
  if (e[0] > f[2] + TRACK || f[0] > e[2] + TRACK || e[1] > f[3] + TRACK || f[1] > e[3] + TRACK) return 0;
  for (let i = 1; i < p.length; i++) {
    const ax = p[i - 1][0], ay = p[i - 1][1], bx = p[i][0], by = p[i][1], v = ax === bx;
    const a1 = v ? Math.min(ay, by) : Math.min(ax, bx), a2 = v ? Math.max(ay, by) : Math.max(ax, bx), a = v ? ax : ay;
    if (a1 === a2 || (v ? a < f[0] - TRACK || a > f[2] + TRACK || a1 > f[3] + 4 || a2 < f[1] - 4 : a < f[1] - TRACK || a > f[3] + TRACK || a1 > f[2] + 4 || a2 < f[0] - 4)) continue;
    for (let j = 1; j < q.length; j++) {
      const cx = q[j - 1][0], cy = q[j - 1][1], dx = q[j][0], dy = q[j][1], w = cx === dx;
      const b1 = w ? Math.min(cy, dy) : Math.min(cx, dx), b2 = w ? Math.max(cy, dy) : Math.max(cx, dx), b = w ? cx : cy;
      if (b1 === b2) continue;
      if (v === w) { const near = Math.abs(a - b), shared = Math.min(a2, b2) - Math.max(a1, b1); if (near < TRACK - 1 && shared > -4) cost += near < 5 ? ON_TOP + shared : 60; }
      else if (a > b1 && a < b2 && b > a1 && b < a2) cost += 45;
    }
  }
  return cost;
}

/** The shortest way from a to b by itself. Sides that the file names are kept. */
function shortest(a, b, from, to, obstacles) {
  const nested = holds(a, b) || holds(b, a), others = obstacles.filter((o) => o !== a && o !== b), own = nested ? [] : [a, b];
  let best;
  for (const s of from ? [from] : "rblt") for (const t of to ? [to] : "lrtb") {
    const start = edgeOf(a, s), end = edgeOf(b, t), d = DIR[s][0] + DIR[s][1], e = DIR[t][0] + DIR[t][1], c0 = middle(a, s), c1 = middle(b, t);
    const across = vertical(s) === vertical(t), facing = across && s !== t, room = facing && (end - start) * d > 0 ? Math.min(OUT, ((end - start) * d) / 2) : OUT;
    const p = start + d * room, q = end + e * room, ways = [];
    if (across) {
      ways.push([c0, facing && (end - start) * d > 0 ? (start + end) / 2 : d === e ? (d > 0 ? Math.max(p, q) : Math.min(p, q)) : p, c1]);
      // Out, along a gap between other shapes, and in.
      for (const o of [...others, ...own]) for (const g of vertical(s) ? [o.x - OUT, o.x + o.w + OUT] : [o.y - OUT, o.y + o.h + OUT]) ways.push([c0, p, g, q, c1]);
      for (const o of others) for (const g of vertical(s) ? [o.y - OUT, o.y + o.h + OUT] : [o.x - OUT, o.x + o.w + OUT]) ways.push([c0, g, c1]);
    } else {
      ways.push([c0, c1], [c0, p, q, c1]);
      for (const o of [...others, ...own]) {
        for (const g of vertical(s) ? [o.x - OUT, o.x + o.w + OUT] : [o.y - OUT, o.y + o.h + OUT]) ways.push([c0, p, g, c1]);
        for (const g of vertical(s) ? [o.y - OUT, o.y + o.h + OUT] : [o.x - OUT, o.x + o.w + OUT]) ways.push([c0, g, q, c1]);
      }
    }
    for (const at of ways) {
      const line = { s, t, start, end, at, own, others };
      // Facing sides (right to left, bottom to top) look calmest, so another pair must save some distance.
      const extra = facing ? 0 : 60;
      line.cost = ownCost(line, pointsOf(line), best ? best.cost - extra : Infinity) + extra;
      if (!best || line.cost < best.cost) best = line;
    }
  }
  return best;
}
const holds = (a, b) => a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;

/** Give the ends on each side of each shape places of their own, in the order in which their lines go off. */
function spreadEnds(lines) {
  const sides = new Map();
  for (const line of lines) for (const last of [false, true]) {
    const key = `${last ? line.to : line.from}\n${last ? line.t : line.s}`, points = pointsOf(line), box = last ? line.b : line.a, v = vertical(last ? line.t : line.s) ? 0 : 1;
    const far = last ? points[0][v] + points.at(-3)?.[v] : points.at(-1)[v] + points[2]?.[v];
    if (!sides.has(key)) sides.set(key, []);
    sides.get(key).push({ line, last, box, side: last ? line.t : line.s, fixed: last ? line.fixedT : line.fixedS, far: far || 0 });
  }
  const groups = [];
  for (const ends of sides.values()) {
    const { box, side } = ends[0], open = ends.filter((e) => !e.fixed).sort((a, b) => a.far - b.far), dot = open.length < ends.length;
    if (!open.length) continue;
    const size = vertical(side) ? box.w : box.h, step = Math.min(END_GAP, (size * SPREAD) / (open.length + (dot ? 1 : 0)));
    const half = Math.floor(open.length / 2);
    open.forEach((end, i) => put(end, middle(box, side) + (dot ? (i < half ? i - half : i - half + 1) : i - (open.length - 1) / 2) * step));
    groups.push(open);
  }
  // Where a line only has a small step because its two ends are not level, level them if nothing is in the way.
  const free = (end, v) => { const own = sides.get(`${end.last ? end.line.to : end.line.from}\n${end.side}`), half = ((vertical(end.side) ? end.box.w : end.box.h) * SPREAD) / 2; return !end.fixed && Math.abs(v - middle(end.box, end.side)) <= half && own.every((o) => o === end || Math.abs(placeOf(o) - v) >= TRACK - 1); };
  for (const group of groups) for (const end of group) {
    if (end.last || end.line.at.length !== 3) continue;
    const other = sides.get(`${end.line.to}\n${end.line.t}`).find((o) => o.line === end.line && o.last), mine = placeOf(end), theirs = placeOf(other);
    if (free(end, theirs)) put(end, theirs); else if (free(other, mine)) put(other, mine);
  }
  return groups;
}
const placeOf = (end) => (end.last ? end.line.at.at(-1) : end.line.at[0]);
const put = (end, v) => { end.line.at[end.last ? end.line.at.length - 1 : 0] = v; };

/** Move the parts of the lines until they get in each other's way as little as they can. */
function makeWay(lines, groups) {
  const paths = new Map(lines.map((l) => [l, pointsOf(l)]));
  const cost = (line, limit = Infinity) => { const p = pointsOf(line); let n = ownCost(line, p, limit); for (const [other, q] of paths) { if (n >= limit) return Infinity; if (other !== line) n += between(p, q); } return n; };
  /** What two lines cost after both changed. */
  const both = (a, b) => { paths.set(a, pointsOf(a)); paths.set(b, pointsOf(b)); return cost(a) + cost(b) - between(paths.get(a), paths.get(b)); };
  for (let turn = 0; turn < 4; turn++) {
    let changed = false;
    for (const line of lines) {
      for (let i = 1; i < line.at.length - 1; i++) {
        const was = line.at[i];
        let best = was, least = cost(line);
        for (const step of [1, -1, 2, -2, 3, -3, 4, -4]) {
          line.at[i] = was + step * TRACK;
          const now = cost(line, least);
          if (now < least - 0.5) { least = now; best = line.at[i]; }
        }
        line.at[i] = best;
        if (best !== was) { changed = true; paths.set(line, pointsOf(line)); }
      }
    }
    // An end that lands on top of another line slides a little along its side.
    for (const ends of groups) for (const end of ends) {
      const { line, box, side } = end, was = placeOf(end), half = ((vertical(side) ? box.w : box.h) * SPREAD) / 2, before = cost(line);
      if (before < ON_TOP) continue;
      let best = was, least = before;
      for (const step of [SLIDE, -SLIDE]) {
        if (Math.abs(was + step - middle(box, side)) > half || ends.some((o) => o !== end && Math.abs(placeOf(o) - was - step) < TRACK - 1)) continue;
        put(end, was + step);
        const now = cost(line, least);
        if (now < least - 0.5) { least = now; best = was + step; }
      }
      put(end, best);
      if (best !== was) { changed = true; paths.set(line, pointsOf(line)); }
    }
    // Two ends on one side change places when that saves a crossing.
    for (const ends of groups) for (let i = 1; i < ends.length; i++) {
      const [a, b] = [ends[i - 1], ends[i]], pa = placeOf(a), pb = placeOf(b);
      if (a.line === b.line) continue;
      const before = both(a.line, b.line);
      put(a, pb); put(b, pa);
      if (both(a.line, b.line) < before - 0.5) { ends[i - 1] = b; ends[i] = a; changed = true; } else { put(a, pa); put(b, pb); both(a.line, b.line); }
    }
    // Two lines that look like one change places in the gap, which no single step can do.
    const inner = lines.flatMap((line) => line.at.slice(1, -1).map((_, i) => ({ line, i: i + 1, v: vertical(line.s) === (i % 2 === 1) })));
    for (let i = 0; i < inner.length; i++) for (let j = 0; j < i; j++) {
      const a = inner[i], b = inner[j], pa = a.line.at[a.i], pb = b.line.at[b.i];
      if (a.line === b.line || a.v !== b.v || pa === pb || Math.abs(pa - pb) > 3 * TRACK || between(paths.get(a.line), paths.get(b.line)) < ON_TOP) continue;
      const before = both(a.line, b.line);
      a.line.at[a.i] = pb; b.line.at[b.i] = pa;
      if (both(a.line, b.line) < before - 0.5) changed = true; else { a.line.at[a.i] = pa; b.line.at[b.i] = pb; both(a.line, b.line); }
    }
    if (!changed) break;
  }
}

/** SVG path with rounded corners. */
function pathOf(points, radius = 7) {
  let d = `M${points[0]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i - 1], [x, y] = points[i], [nx, ny] = points[i + 1];
    const r = Math.min(radius, (Math.abs(x - px) + Math.abs(y - py)) / 2, (Math.abs(nx - x) + Math.abs(ny - y)) / 2);
    d += `L${x - Math.sign(x - px) * r},${y - Math.sign(y - py) * r}Q${x},${y} ${x + Math.sign(nx - x) * r},${y + Math.sign(ny - y) * r}`;
  }
  return `${d}L${points.at(-1)}`;
}

/** A spot on the line for its label: not on a shape, not on another label, and if possible not on another line. */
function labelSpot(points, text, boxes, labels, others) {
  const w = String(text).length * 7 + 12, h = 20;
  let best, least = Infinity;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1], [bx, by] = points[i], size = Math.abs(bx - ax) + Math.abs(by - ay);
    for (const f of [0.5, 0.35, 0.65, 0.2, 0.8]) {
      const x = ax + (bx - ax) * f, y = ay + (by - ay) * f, box = { x: x - w / 2, y: y - h / 2, w, h };
      const on = (o) => o.x < box.x + w && o.x + o.w > box.x && o.y < box.y + h && o.y + o.h > box.y;
      // Room on both sides, so that the line is still seen to pass under the label.
      const short = size < (ax === bx ? h : w) + 24 ? 80 : 0;
      const cost = boxes.filter(on).length * 2000 + labels.filter(on).length * 1000 + others.filter((q) => throughBoxes(q, [box]) >= 1).length * 100 + short + Math.abs(f - 0.5) * 40 - Math.min(size, 200) / 10;
      if (cost < least) { least = cost; best = box; }
    }
  }
  labels.push(best);
  return [best.x + w / 2, best.y + h / 2];
}

/**
 * @param {{id: string, from: string, to: string, label?: string, fromHandle?: string, toHandle?: string}[]} edges
 * @param {Map<string, {x: number, y: number, w: number, h: number, kind?: string}>} boxes  place and size per shape id
 * @param {string[]} solid  ids of the shapes that lines go around: all but groups and boundaries
 * @param {boolean} [dragging]  a shape is being dragged, so be quick
 * @returns {Map<string, { path: string, points: number[][], label: number[], from: string, to: string }>} per connection id;
 *   from and to are the sides ("t", "r", "b", "l"). Connections of missing shapes are left out.
 */
export function routeBoard(edges, boxes, solid, dragging = false) {
  const drawn = edges.filter((e) => boxes.has(e.from) && boxes.has(e.to)), all = solid.map((id) => boxes.get(id)), obstacles = drawn.length * boxes.size > TOO_MANY ? [] : all;
  const lines = drawn.map((e) => {
    const a = boxes.get(e.from), b = boxes.get(e.to), from = DIR[e.fromHandle] ? e.fromHandle : null, to = DIR[e.toHandle] ? e.toHandle : null;
    return { ...shortest(a, b, from, to, obstacles), id: e.id, text: e.label, a, b, from: e.from, to: e.to, fixedS: !!from || POINTED.has(a.kind), fixedT: !!to || POINTED.has(b.kind) };
  });
  const groups = spreadEnds(lines);
  if (obstacles.length && lines.length <= (dragging ? LINES_IN_DRAG : TOO_MANY_LINES)) makeWay(lines, groups);
  const ways = lines.map((l) => tidy(pointsOf(l))), labels = [];
  return new Map(lines.map((l, i) => [l.id, { path: pathOf(ways[i]), points: ways[i], label: l.text ? labelSpot(ways[i], l.text, obstacles, labels, ways.filter((w) => w !== ways[i])) : ways[i][0], from: l.s, to: l.t }]));
}
