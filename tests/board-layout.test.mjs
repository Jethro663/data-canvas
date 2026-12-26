// Where the shapes of a board go, and how its lines find their way (src/editors/boardLayout.mjs, boardRoute.mjs).
import assert from "node:assert/strict";
import { test } from "node:test";
import { layoutBoard } from "../src/editors/boardLayout.mjs";
import { routeBoard } from "../src/editors/boardRoute.mjs";

/** The parts of a real project: twelve folders, some of which use each other both ways. It was once drawn as one thin row. */
const PARTS = "backend frontend data resources app database config src components engine pages sqlite".split(" ");
const LINES = "app>database backend>app config>app database>app frontend>engine src>components src>pages src>engine components>src components>engine engine>src pages>src pages>engine pages>components app>sqlite database>sqlite resources>backend src>backend engine>backend"
  .split(" ").map((l, i) => { const [from, to] = l.split(">"); return { id: `e${i}`, from, to, ...(i > 13 ? { label: "HTTP" } : {}) }; });
const shapes = PARTS.map((id) => ({ id, w: 210, h: 84 }));
const overlap = (a, b, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
const pairs = (list) => list.flatMap((a, i) => list.slice(i + 1).map((b) => [a, b]));
/** The straight parts of a line as thin boxes, without its ends. */
const partsOf = (points) => points.slice(1).map(([x, y], i) => { const [u, v] = points[i]; return { x: Math.min(x, u), y: Math.min(y, v), w: Math.abs(x - u), h: Math.abs(y - v) }; });

test("a board fits a screen at a readable size, with room between the shapes", () => {
  const at = [...layoutBoard(shapes, LINES).values()];
  assert.equal(at.length, PARTS.length);
  for (const [a, b] of pairs(at)) assert.ok(!overlap(a, b, 60), "two shapes stand too close");
  const w = Math.max(...at.map((b) => b.x + b.w)), h = Math.max(...at.map((b) => b.y + b.h));
  assert.ok(Math.min(900 / w, 560 / h) > 0.65, `${w} x ${h} is too large`);
});

test("most arrows run down or to the right, and the same board always gets the same places", () => {
  const at = layoutBoard(shapes, LINES), oneWay = LINES.filter((e) => !LINES.some((o) => o.from === e.to && o.to === e.from));
  const against = oneWay.filter((e) => { const a = at.get(e.from), b = at.get(e.to); return b.y < a.y || (b.y === a.y && b.x < a.x); });
  assert.ok(against.length <= 2, against.map((e) => `${e.from}>${e.to}`).join());
  assert.deepEqual([...layoutBoard(shapes, LINES)], [...at]);
});

test("no line runs through a shape or on top of another line, and labels stay free", () => {
  const boxes = layoutBoard(shapes, LINES), ways = routeBoard(LINES, boxes, PARTS), labels = [];
  assert.equal(ways.size, LINES.length);
  for (const e of LINES) {
    const way = ways.get(e.id);
    for (const [id, b] of boxes) for (const p of partsOf(way.points)) assert.ok(!overlap(p, { x: b.x + 1, y: b.y + 1, w: b.w - 2, h: b.h - 2 }), `${e.from}>${e.to} runs through ${id}`);
    if (e.label) labels.push({ x: way.label[0] - 20, y: way.label[1] - 9, w: 40, h: 18 });
  }
  for (const [a, b] of pairs([...ways.values()])) for (const p of partsOf(a.points)) for (const q of partsOf(b.points)) if ((p.w === 0) === (q.w === 0)) assert.ok(!overlap(p, q, 4), "two lines run on top of each other");
  for (const l of labels) for (const b of boxes.values()) assert.ok(!overlap(l, b), "a label is on a shape");
  for (const [a, b] of pairs(labels)) assert.ok(!overlap(a, b), "two labels cover each other");
});

test("a side that the file names is kept, and meets the dot in the middle", () => {
  const boxes = new Map([["a", { x: 0, y: 0, w: 200, h: 80 }], ["b", { x: 400, y: 0, w: 200, h: 80 }]]);
  const way = routeBoard([{ id: "e", from: "a", to: "b", fromHandle: "b", toHandle: "t" }, { id: "f", from: "a", to: "b", fromHandle: "b" }, { id: "gone", from: "a", to: "x" }], boxes, ["a", "b"]);
  assert.deepEqual([way.get("e").from, way.get("e").to, way.get("e").points[0], way.get("e").points.at(-1)], ["b", "t", [100, 80], [500, 0]]);
  assert.equal(way.get("f").from, "b");
  assert.equal(way.has("gone"), false);
});

test("a group is arranged inside, fits what is in it, and a broken file does no harm", () => {
  const at = layoutBoard([{ id: "g", w: 10, h: 10 }, { id: "a", parent: "g", w: 160, h: 80 }, { id: "b", parent: "g", w: 160, h: 80 }, { id: "out", w: 160, h: 80 }], [{ from: "a", to: "b" }, { from: "b", to: "out" }, { from: "a", to: "nobody" }]);
  const g = at.get("g");
  for (const id of ["a", "b"]) { const b = at.get(id); assert.ok(b.x > 0 && b.y > 30 && b.x + b.w < g.w && b.y + b.h < g.h); }
  assert.ok(!overlap(g, at.get("out"), 60) && !overlap(at.get("a"), at.get("b"), 60));
  assert.equal(layoutBoard([], []).size, 0);
  const loop = layoutBoard([{ id: "x", parent: "y", w: 100, h: 50 }, { id: "y", parent: "x", w: 100, h: 50 }, { id: "z", parent: "z", w: 100, h: 50 }], []);
  assert.ok([...loop.values()].every((b) => Number.isFinite(b.x) && Number.isFinite(b.w)));
});
