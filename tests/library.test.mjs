// The Library's content (src/library/lessons) and what "Use this" copies into a project.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkSemantics, SCHEMAS, validate } from "../server/schemas.mjs";
import { Workspace } from "../server/workspace.mjs";
import { diagramItems, guideMarkdown } from "../src/library/copy.mjs";
import { LESSONS } from "../src/library/lessons/index.mjs";

/** Widest drawing that is still readable on a phone (see lessons/shared.mjs). Tables may be a little wider. */
const MAX_WIDTH = 470, MAX_ERD_WIDTH = 540;
const absolute = (nodes) => {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const at = (n) => { const p = byId.get(n.parent); const o = p ? at(p) : { x: 0, y: 0 }; return { x: o.x + n.x, y: o.y + n.y }; };
  return nodes.map((n) => ({ ...n, ...at(n) }));
};

test("lesson ids are unique", () => assert.equal(new Set(LESSONS.map((l) => l.id)).size, LESSONS.length));

for (const l of LESSONS) {
  test(`${l.id}: the diagrams are valid, narrow and tidy`, () => {
    for (const d of [l.board, l.flow]) {
      const file = { formatVersion: 1, id: "x", type: "board", title: "x", ...d };
      assert.deepEqual(validate(SCHEMAS.board, file), []);
      assert.deepEqual(checkSemantics("board", file), []);
      const boxes = absolute(d.nodes);
      const width = Math.max(...boxes.map((b) => b.x + b.width)) - Math.min(...boxes.map((b) => b.x));
      assert(width <= MAX_WIDTH, `${width} wide`);
      const solid = boxes.filter((b) => !["boundary", "group"].includes(b.kind));
      for (const [i, a] of solid.entries()) for (const b of solid.slice(i + 1)) {
        assert(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, `${a.id} covers ${b.id}`);
      }
      for (const n of boxes.filter((b) => b.parent)) {
        const p = boxes.find((b) => b.id === n.parent);
        assert(n.x >= p.x && n.y >= p.y && n.x + n.width <= p.x + p.width && n.y + n.height <= p.y + p.height, `${n.id} sticks out of ${p.id}`);
      }
      for (const e of d.edges) assert(/^[trbl]$/.test(e.fromHandle) && /^[trbl]$/.test(e.toHandle), `${e.id} needs two sides`);
    }
    if (l.erd) {
      const file = { formatVersion: 1, id: "x", type: "erd", ...l.erd };
      assert.deepEqual(validate(SCHEMAS.erd, file), []);
      assert.deepEqual(checkSemantics("erd", file), []);
      assert(Math.max(...l.erd.entities.map((e) => e.x + 210)) <= MAX_ERD_WIDTH);
    }
  });

  test(`${l.id}: every step and part points at something on the board`, () => {
    const nodes = new Set(l.board.nodes.map((n) => n.id)), ids = [...nodes, ...l.board.edges.map((e) => e.id)];
    assert.equal(new Set(ids).size, ids.length, "a shape and a line share an id");
    for (const w of l.walks) for (const s of w.steps) for (const id of s.at) assert(ids.includes(id), `"${w.title}" names ${id}`);
    for (const n of l.board.nodes.filter((x) => !["boundary", "group"].includes(x.kind))) assert(l.parts[n.id], `${n.id} has no explanation`);
    for (const id of Object.keys(l.parts)) assert(l.board.nodes.find((n) => n.id === id)?.label, `part ${id}`);
    assert(l.walks.some((w) => w.trouble), "one story should show what goes wrong");
  });

  test(`${l.id}: has every section, and sources with https links`, () => {
    for (const k of ["use", "avoid", "breaks", "check", "sources"]) assert(l[k].length >= 2, k);
    for (const s of l.sources) { assert.equal(new URL(s.url).protocol, "https:"); assert(["web", "pdf", "book"].includes(s.kind)); }
  });
}

test("a copy becomes ordinary files without problems, twice under the same name", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "jdc-library-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const ws = new Workspace(root);
  t.after(() => ws.close?.());
  await ws.init("t");
  for (const l of [...LESSONS, LESSONS[0]]) {
    const ids = {};
    for (const { role, ...item } of diagramItems(l, l.title)) ids[role] = (await ws.createItem(item, "ui")).id;
    const guide = await ws.createItem({ type: "doc", title: l.title, kind: "doc", content: guideMarkdown(l, l.title, ids) }, "ui");
    for (const id of Object.values(ids)) { assert(guide.content.includes(`[[${id}]]`)); await ws.addLink({ from: id, type: "documents", to: guide.id }, "ui"); }
    assert(!guide.content.includes("undefined"));
  }
  assert.deepEqual(ws.problems(), []);
});
