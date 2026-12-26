// Project export tests: the HTML file (src/export/page.mjs) and its diagrams.
// The file is opened by other people, so most checks are about text from a
// workspace file never becoming markup or script. Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { addressesFor, buildPage } from "../src/export/page.mjs";
import { boardDiagram, boardText, erdDiagram, erdText, boardWays } from "../src/export/diagrams.mjs";

const EVIL = '"><script>alert(1)</script>';
const none = () => null;
const count = (text, part) => text.split(part).length - 1;

test("every item gets its own readable address", () => {
  const a = addressesFor(["docs/Sign in.md", "docs/sign-in.md", "docs/ünï.md", "Graph.md", "---.md"]);
  assert.equal(new Set(a.values()).size, 5);
  assert.equal(a.get("docs/ünï.md"), "docs-ünï");
  assert.notEqual(a.get("Graph.md"), "graph"); // taken by the graph page
  for (const v of a.values()) assert.match(v, /^[\p{L}\p{N}-]+$/u);
});

test("text from files is escaped everywhere and only the file's own script can run", () => {
  const item = (type, extra) => ({ address: `${type}-1`, id: `${type}-1`, path: `x/${EVIL}`, type, kind: type, title: EVIL, status: EVIL, tags: [EVIL], errors: [], ...extra });
  const node = { id: EVIL, kind: EVIL, label: EVIL, text: EVIL, color: EVIL, x: 0, y: 0 };
  const field = { id: "f", name: EVIL, type: EVIL, note: EVIL, default: EVIL };
  const items = [
    item("doc", { html: "<p>fine</p>" }),
    item("board", { path: "b", data: { title: EVIL, description: EVIL, nodes: [node], edges: [{ id: "e", from: EVIL, to: EVIL, label: EVIL }] } }),
    item("erd", { path: "e", sql: EVIL, data: { title: EVIL, entities: [{ id: "t", name: EVIL, description: EVIL, color: EVIL, fields: [field] }], relationships: [{ id: "r", name: EVIL, from: { entity: "t", cardinality: EVIL }, to: { entity: "t", cardinality: "one" } }] } }),
    item("board", { address: "bad", id: "bad", path: "bad", raw: EVIL, errors: [EVIL] }),
  ];
  const nodes = items.map((i) => ({ key: i.address, path: i.path, type: i.type, title: EVIL, kind: EVIL, status: EVIL }));
  const brief = { id: EVIL, title: EVIL, path: null, missing: true };
  const html = buildPage({
    name: EVIL, date: EVIL, nonce: "abc", items,
    graph: { nodes, edges: [{ key: "1", from: "doc-1", to: "board-1", type: EVIL, note: EVIL, explicit: true }] },
    positions: new Map(nodes.map((n, i) => [n.key, { x: i * 300, y: 0 }])),
    trace: { summary: { requirements: 1, implemented: 0, tested: 0, gaps: 1 }, requirements: [{ ...brief, status: EVIL, criteria: { done: 0, total: 1 }, implementedBy: [brief], testedBy: [], documentedBy: [], decisions: [], dependsOn: [] }], gaps: [{ item: brief, message: EVIL }] },
  });
  assert.equal(count(html, "<script"), 1);
  assert.equal(count(html, "</script"), 1);
  assert.match(html, /default-src 'none'; img-src data:;[^"]*script-src 'nonce-abc'/);
  assert.equal(count(html, "<article id="), 7); // overview, traceability, graph and four items
});

test("the board editor gets the same sides for a line without chosen sides", () => {
  const nodes = [{ id: "a", kind: "box", x: 0, y: 0 }, { id: "g", kind: "group", x: 400, y: 0 }, { id: "b", kind: "box", x: 0, y: 0, parent: "g" }];
  const at = boardWays(nodes, [{ id: "open", from: "a", to: "b" }, { id: "half", from: "a", to: "b", fromHandle: "b" }, { id: "set", from: "a", to: "b", fromHandle: "t", toHandle: "t" }, { id: "loose", from: "a", to: "gone" }]);
  assert.deepEqual([...at.keys()], ["open", "half", "set"]);
  assert.deepEqual([at.get("open").from, at.get("open").to, at.get("half").from], ["r", "l", "b"]);
});

test("a line without chosen sides goes around other shapes; a chosen side is kept", () => {
  // From a to c with b exactly in between: the straight line would look like a to b, b to c.
  const nodes = ["a", "b", "c"].map((id, i) => ({ id, kind: "box", x: i * 200, y: 0, width: 100, height: 60 }));
  const path = (edge) => /class="ln" d="([^"]+)"/.exec(boardDiagram({ nodes, edges: [{ id: "e", from: "a", to: "c", ...edge }] }, none))[1];
  assert.match(path({ fromHandle: "r", toHandle: "l" }), /^M100[ ,]30/);
  const ys = [...path({}).matchAll(/-?[\d.]+[ ,](-?[\d.]+)/g)].map((m) => +m[1]);
  assert(ys.some((y) => y < 0 || y > 60), "the line should leave the row of shapes");
});

test("nested shapes are placed from their group, and broken boards still draw", () => {
  const html = boardDiagram({ nodes: [{ id: "g", kind: "group", x: 100, y: 100 }, { id: "n", kind: "box", x: 20, y: 30, parent: "g", label: "in" }] }, none);
  assert.match(html, /k-group" style="left:50px;top:50px/);
  assert.match(html, /k-box" style="left:70px;top:80px/);
  const loop = { nodes: [{ id: "a", kind: "group", parent: "b" }, { id: "b", kind: "group", parent: "a" }], edges: [{ id: "e", from: "a", to: "gone" }] };
  assert(boardDiagram(loop, none) && boardText(loop));
  assert.equal(boardDiagram({}, none), "");
});

test("ERD text names keys, references and relationships", () => {
  const erd = { entities: [
    { id: "u", name: "users", fields: [{ id: "id", name: "id", type: "int", pk: true }] },
    { id: "p", name: "posts", fields: [{ id: "by", name: "author", type: "int", references: { entity: "u", field: "id" } }] },
  ], relationships: [{ id: "r", name: "writes", from: { entity: "p", field: "by", cardinality: "many" }, to: { entity: "u", field: "id", cardinality: "one" } }] };
  const text = erdText(erd);
  assert.match(text, /references users\.id/);
  assert.match(text, /posts\.author \(many\) → users\.id \(one\): writes/);
  assert.equal(count(erdDiagram(erd), 'class="ent"'), 2);
});
