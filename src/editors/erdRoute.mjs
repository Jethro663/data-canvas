/**
 * The lines of an ERD: which side of a table each line leaves, and a way with
 * only horizontal and vertical parts that goes around the other tables. Used by
 * the ERD editor, the HTML export and the review.
 *
 * Every line is: out of the table, along a column gap, across, along the gap
 * beside the other table, and in. What is chosen is the sides and the height at
 * which it goes across. Lines to the same table share a track, like a bus; lines
 * to different tables get tracks of their own, so they can be told apart.
 */
import { HEAD_H, ROW_H } from "./erdLayout.mjs";

/** Room for the crow's foot before a line may turn, and the distance between two tracks. */
const OUT = 32, TRACK = 8;
/** Tracks beside a table and tracks above or below one. More would not fit in the gaps of erdLayout.mjs. */
const SIDE_TRACKS = 9, ROW_TRACKS = 4;
/** Above this many line and table pairs, go straight: the editor asks again on every step of a drag. */
const TOO_MANY = 30_000;

/** Does the straight part from a to b run through one of the boxes? */
const hits = (ax, ay, bx, by, boxes) => {
  const x1 = Math.min(ax, bx), x2 = Math.max(ax, bx), y1 = Math.min(ay, by), y2 = Math.max(ay, by);
  let n = 0;
  for (const b of boxes) if (x2 > b.x + 1 && x1 < b.x + b.w - 1 && y2 > b.y + 1 && y1 < b.y + b.h - 1) n++;
  return n;
};
const crossed = (points, boxes) => points.reduce((n, [x, y], i) => (i ? n + hits(points[i - 1][0], points[i - 1][1], x, y, boxes) : 0), 0);

/** Drop points that change nothing. */
const tidy = (points) => {
  const out = [];
  for (const p of points) {
    const a = out.at(-1), b = out.at(-2);
    if (a && a[0] === p[0] && a[1] === p[1]) continue;
    if (b && ((a[0] === b[0] && a[0] === p[0]) || (a[1] === b[1] && a[1] === p[1]))) out.pop();
    out.push(p);
  }
  return out;
};

/** SVG path with rounded corners. */
function pathOf(points, radius = 6) {
  let d = `M${points[0]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i - 1], [x, y] = points[i], [nx, ny] = points[i + 1];
    const r = Math.min(radius, (Math.abs(x - px) + Math.abs(y - py)) / 2, (Math.abs(nx - x) + Math.abs(ny - y)) / 2);
    d += `L${x - Math.sign(x - px) * r},${y - Math.sign(y - py) * r}Q${x},${y} ${x + Math.sign(nx - x) * r},${y + Math.sign(ny - y) * r}`;
  }
  return `${d}L${points.at(-1)}`;
}

/** The middle of the longest part, for the name of the relationship. The crow's feet at both ends stay free. */
function labelSpot(points) {
  let best = [points[0], points[0]], size = -1;
  const last = points.length - 1, shy = ([x, y], [u]) => [x + Math.sign(u - x) * Math.min(28, Math.abs(u - x)), y];
  points.forEach((end, i) => { if (!i) return; const p = i === last ? shy(end, points[i - 1]) : end, q = i === 1 ? shy(points[0], points[1]) : points[i - 1], l = Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]); if (l > size) { size = l; best = [q, p]; } });
  return [(best[0][0] + best[1][0]) / 2, (best[0][1] + best[1][1]) / 2];
}

/**
 * @param {{id: string, fields?: {id: string}[]}[]} entities
 * @param {{id: string, from: object, to: object}[]} relationships
 * @param {Map<string, {x: number, y: number, w: number, h: number}>} boxes  place and size per entity id
 * @returns {Map<string, { path: string, points: number[][], label: number[], from: End, to: End }>} per relationship id;
 *   End is { x, y, side } with side 1 for right and -1 for left. Relationships of missing tables are left out.
 */
export function routeErd(entities, relationships, boxes) {
  const rows = new Map(entities.map((e) => [e.id, new Map((Array.isArray(e.fields) ? e.fields : []).map((f, i) => [f.id, i]))]));
  /** A line meets a table at its field's row, or at the heading when no field is named. */
  const rowY = (end) => { const i = rows.get(end.entity)?.get(end.field); return boxes.get(end.entity).y + (i === undefined ? HEAD_H / 2 : HEAD_H + (i + 0.5) * ROW_H + 1); };
  const drawn = relationships.filter((r) => boxes.has(r.from?.entity) && boxes.has(r.to?.entity));
  // Tracks are given out by place, so tables that stand near each other get different ones.
  const targets = [...new Set(drawn.map((r) => r.to.entity))].sort((a, b) => boxes.get(a).x - boxes.get(b).x || boxes.get(a).y - boxes.get(b).y);
  const track = new Map(targets.map((id, i) => [id, i]));
  const all = drawn.length * boxes.size > TOO_MANY ? [] : [...boxes.values()];

  return new Map(drawn.map((r) => {
    const a = boxes.get(r.from.entity), b = boxes.get(r.to.entity), sy = rowY(r.from), ty = rowY(r.to), t = track.get(r.to.entity);
    const beside = OUT + (t % SIDE_TRACKS) * TRACK, above = 12 + (t % ROW_TRACKS) * TRACK;
    const tries = [];
    for (const ds of [1, -1]) for (const dt of a === b ? [ds] : [1, -1]) {
      const sx = ds > 0 ? a.x + a.w : a.x, tx = dt > 0 ? b.x + b.w : b.x;
      let s1 = sx + ds * beside, t1 = tx + dt * beside;
      // Both ends on the same side: one shared track outside of the wider table.
      if (ds === dt && Math.abs(sx - tx) < 200) s1 = t1 = ds > 0 ? Math.max(s1, t1) : Math.min(s1, t1);
      // Tables that stand close: one track in the middle.
      if (ds !== dt && ds * (tx - sx) > 0 && ds * (tx - sx) < 2 * beside) s1 = t1 = (sx + tx) / 2;
      // Heights to go across at: straight from an end, or just above or below a table that stands between the two tracks.
      const heights = [sy, ty], x1 = Math.min(s1, t1), x2 = Math.max(s1, t1);
      if (s1 !== t1) for (const o of all) if (o.x < x2 && o.x + o.w > x1) heights.push(o.y - above, o.y + o.h + above);
      for (const y of s1 === t1 ? [sy] : heights) {
        const length = Math.abs(s1 - sx) + Math.abs(y - sy) + Math.abs(t1 - s1) + Math.abs(ty - y) + Math.abs(tx - t1);
        // Turning at the target keeps lines to one table together, so another height must save something.
        tries.push({ y, s1, t1, ds, dt, sx, tx, cost: length + (y === sy ? 0 : y === ty ? 20 : 70) });
      }
    }
    tries.sort((x, y) => x.cost - y.cost);
    let best, fewest = Infinity;
    for (const one of tries) {
      const { sx, tx, s1, t1, y } = one, points = tidy([[sx, sy], [s1, sy], [s1, y], [t1, y], [t1, ty], [tx, ty]]), n = crossed(points, all);
      if (n < fewest) { fewest = n; best = { ...one, points }; }
      if (!n) break;
    }
    return [r.id, { path: pathOf(best.points), points: best.points, label: labelSpot(best.points), from: { x: best.sx, y: sy, side: best.ds }, to: { x: best.tx, y: ty, side: best.dt } }];
  }));
}
