// Board copy/paste tests. They check the rules in src/editors/boardClipboard.mjs:
// nested children come along, dangling connections are dropped, positions stay
// absolute, and every paste gets fresh ids. Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { copySelection, parseClipboard, pasteNodes, payloadBounds, CLIPBOARD_FORMAT } from "../src/editors/boardClipboard.mjs";

const board = {
  id: "board-1",
  nodes: [
    { id: "g", kind: "boundary", label: "VPC", x: 100, y: 100, width: 400, height: 300 },
    { id: "api", kind: "service", label: "API", x: 20, y: 40, width: 160, height: 80, parent: "g", custom: { keep: true } },
    { id: "db", kind: "database", label: "DB", x: 220, y: 40, width: 150, height: 90, parent: "g" },
    { id: "web", kind: "client", label: "Web", x: -200, y: 120, width: 160, height: 80 },
    { id: "spec", kind: "doc", label: "", ref: "doc-123", x: 600, y: 0, width: 200, height: 90 },
  ],
  edges: [
    { id: "e1", from: "web", to: "api", label: "HTTPS" },
    { id: "e2", from: "api", to: "db", style: "dashed" },
    { id: "e3", from: "spec", to: "web" },
  ],
};

let counter = 0;
const newId = (p) => `${p}-new${++counter}`;

test("copying a container brings its nested nodes and their connections", () => {
  const clip = copySelection(board, ["g"]);
  assert.equal(clip.format, CLIPBOARD_FORMAT);
  assert.equal(clip.source, "board-1");
  assert.deepEqual(clip.nodes.map((n) => n.id), ["g", "api", "db"]);
  assert.deepEqual(clip.edges.map((e) => e.id), ["e2"], "edge to the uncopied web client is dropped");
  assert.equal(clip.nodes[1].parent, "g", "children keep their parent and relative position");
  assert.equal(clip.nodes[1].x, 20);
  assert.deepEqual(clip.nodes[1].custom, { keep: true }, "unknown fields are kept");
});

test("a child copied without its parent gets an absolute position", () => {
  const clip = copySelection(board, ["api", "web"]);
  const api = clip.nodes.find((n) => n.id === "api");
  assert.equal(api.parent, undefined);
  assert.deepEqual([api.x, api.y], [120, 140]);
  assert.deepEqual(clip.edges.map((e) => e.id), ["e1"]);
  assert.deepEqual(payloadBounds(clip), { x: -200, y: 120, width: 480, height: 100 });
});

test("copying does not change the board and returns null for an empty selection", () => {
  const before = JSON.stringify(board);
  copySelection(board, ["api"]);
  assert.equal(JSON.stringify(board), before);
  assert.equal(copySelection(board, []), null);
  assert.equal(copySelection(board, ["missing"]), null);
});

test("pasting makes fresh ids, remaps parents and edges, and offsets top-level nodes", () => {
  const clip = parseClipboard(JSON.stringify(copySelection(board, ["g", "web"])));
  const taken = new Set(board.nodes.map((n) => n.id));
  const { nodes, edges } = pasteNodes(clip, { offset: { x: 30, y: 30 }, newId, takenIds: taken });
  assert.equal(nodes.length, 4);
  assert.ok(nodes.every((n) => !taken.has(n.id)), "no id clashes with the board");
  assert.equal(new Set(nodes.map((n) => n.id)).size, 4);
  const g = nodes.find((n) => n.label === "VPC"), api = nodes.find((n) => n.label === "API"), web = nodes.find((n) => n.label === "Web");
  assert.deepEqual([g.x, g.y], [130, 130], "top-level node moved by the offset");
  assert.equal(api.parent, g.id);
  assert.deepEqual([api.x, api.y], [20, 40], "nested node keeps its relative position");
  assert.deepEqual([web.x, web.y], [-170, 150]);
  assert.equal(edges.length, 2);
  const https = edges.find((e) => e.label === "HTTPS");
  assert.deepEqual([https.from, https.to], [web.id, api.id]);
  assert.ok(!["e1", "e2"].includes(https.id));
});

test("doc cards keep their link when pasted", () => {
  const clip = copySelection(board, ["spec"]);
  const { nodes } = pasteNodes(clip, { newId });
  assert.equal(nodes[0].ref, "doc-123");
});

test("parseClipboard ignores text that is not a board selection", () => {
  assert.equal(parseClipboard("hello"), null);
  assert.equal(parseClipboard("{not json"), null);
  assert.equal(parseClipboard(JSON.stringify({ nodes: [], edges: [] })), null);
  assert.equal(parseClipboard(JSON.stringify({ format: CLIPBOARD_FORMAT, nodes: [], edges: [] })), null);
});
