// Workspace service tests. They run against a throw-away folder and check the
// rules agents and the UI depend on: schema validation, revision conflicts,
// patch cascades, protected deletes, history and frontmatter round trips.
// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFrontmatter, setFrontmatterKeys, splitFrontmatter } from "../src/frontmatter.mjs";
import { codeOf, openWorkspace } from "./service.mjs";

const metaOf = (text) => parseFrontmatter(splitFrontmatter(text).fm);

async function freshWorkspace() {
  const ws = await openWorkspace();
  return { ws, done: () => ws.done() };
}

test("creates a document with frontmatter and finds it by search", async () => {
  const { ws, done } = await freshWorkspace();
  try {
    const doc = await ws.createItem({ type: "doc", title: "Login flow", kind: "requirement", tags: ["auth"], content: "# Login flow\n\nPasswords are hashed.\n" }, "agent");
    assert.equal(doc.path, "jdc/docs/login-flow.md");
    assert.equal(doc.status, "draft");
    const hits = await ws.search("hashed");
    assert.ok(hits.some((h) => h.id === doc.id));
  } finally { await done(); }
});

test("rejects a stale revision and leaves the file unchanged", async () => {
  const { ws, done } = await freshWorkspace();
  try {
    const doc = await ws.createItem({ type: "doc", title: "Notes" }, "ui");
    const first = await ws.updateItem(doc.id, { ifRevision: doc.rev, meta: { status: "review" } }, "ui");
    assert.equal(await codeOf(ws.updateItem(doc.id, { ifRevision: doc.rev, meta: { status: "approved" } }, "agent")), "REVISION_CONFLICT");
    const text = await ws.read(doc.path);
    assert.equal(metaOf(text).status, "review");
    assert.notEqual(first.rev, doc.rev);
  } finally { await done(); }
});

test("validates board patches and cascades node removal to edges", async () => {
  const { ws, done } = await freshWorkspace();
  try {
    const board = await ws.createItem({ type: "board", title: "System" }, "agent");
    const { item: r1 } = await ws.patchItem(board.id, { ifRevision: board.rev, ops: [
      { op: "add", collection: "nodes", value: { id: "a", kind: "service", label: "API", x: 0, y: 0 } },
      { op: "add", collection: "nodes", value: { id: "b", kind: "database", label: "DB", x: 200, y: 0 } },
      { op: "add", collection: "edges", value: { from: "a", to: "b" } },
    ] }, "agent");
    assert.equal(r1.data.edges.length, 1);
    assert.equal(await codeOf(ws.patchItem(board.id, { ifRevision: r1.rev, ops: [{ op: "add", collection: "edges", value: { from: "a", to: "missing" } }] }, "agent")), "INVALID_INPUT");
    const { item: r2 } = await ws.patchItem(board.id, { ifRevision: r1.rev, ops: [{ op: "remove", collection: "nodes", id: "b" }] }, "agent");
    assert.equal(r2.data.nodes.length, 1);
    assert.equal(r2.data.edges.length, 0);
  } finally { await done(); }
});

test("refuses to delete an item other items point to unless forced", async () => {
  const { ws, done } = await freshWorkspace();
  try {
    const req = await ws.createItem({ type: "doc", title: "Requirement" }, "ui");
    await ws.createItem({ type: "doc", title: "Test plan", content: `# Test plan\n\nCovers [[${req.id}]].\n` }, "ui");
    assert.equal(await codeOf(ws.deleteItem(req.id, {}, "agent")), "BROKEN_REFERENCE");
    const res = await ws.deleteItem(req.id, { force: true }, "agent");
    assert.ok(res.trashed);
    const trash = await ws.listTrash();
    assert.equal(trash.length, 1);
  } finally { await done(); }
});

test("keeps the previous version in history on every overwrite", async () => {
  const { ws, done } = await freshWorkspace();
  try {
    const doc = await ws.createItem({ type: "doc", title: "History", content: "# History\n\nv1\n" }, "ui");
    // With the line ends, because the random id of the document can have "v1" in it too.
    await ws.updateItem(doc.id, { ifRevision: doc.rev, content: doc.content.replace("\nv1\n", "\nv2\n") }, "agent");
    const versions = await ws.history(doc.id);
    assert.equal(versions.length, 1);
  } finally { await done(); }
});

test("frontmatter edits keep unknown keys and the body", () => {
  const src = "---\nid: doc-1\ntitle: A\nowner: dana\n---\n# Body\n";
  const out = setFrontmatterKeys(src, { status: "approved", title: "B" });
  const meta = metaOf(out);
  const { body } = splitFrontmatter(out);
  assert.equal(meta.owner, "dana");
  assert.equal(meta.title, "B");
  assert.equal(meta.status, "approved");
  assert.equal(body.trim(), "# Body");
});

test("builds the workspace graph from typed links, [[id]] mentions and board cards", async () => {
  const { ws, done } = await freshWorkspace();
  try {
    const req = await ws.createItem({ type: "doc", title: "Requirement" }, "ui");
    const api = await ws.createItem({ type: "doc", title: "API", content: `# API\n\nSee [[${req.id}]] and [[${req.id}]] again, and [[doc-gone]].\n` }, "ui");
    const board = await ws.createItem({ type: "board", title: "System", data: { nodes: [{ id: "n1", kind: "doc", label: "Req", ref: req.id, x: 0, y: 0 }], edges: [] } }, "ui");
    const lonely = await ws.createItem({ type: "erd", title: "Model" }, "ui");
    await ws.addLink({ from: api.id, type: "implements", to: req.id }, "ui");

    const g = await ws.graph();
    const node = (k) => g.nodes.find((n) => n.key === k);
    assert.equal(node(req.id).degree, 3);
    assert.equal(node(lonely.id).degree, 0);
    assert.ok(node("doc-gone").missing, "a broken [[id]] shows up as a missing node");
    const mention = g.edges.find((e) => e.from === api.id && e.to === req.id && e.implicit);
    assert.equal(mention.count, 2, "repeated mentions fold into one edge");
    assert.ok(g.edges.some((e) => e.from === api.id && e.to === req.id && e.explicit && e.type === "implements"));
    assert.ok(g.edges.some((e) => e.from === board.id && e.to === req.id && e.via.includes("board card")));

    const focused = await ws.graph({ focus: board.id, depth: 1 });
    assert.deepEqual(focused.nodes.map((n) => n.key).sort(), [board.id, req.id].sort());
    assert.equal(focused.focus, board.id);
    assert.equal((await ws.graph({ focus: board.id, depth: 2 })).nodes.length, 3, "depth 2 reaches the API doc through the requirement");
    assert.equal((await ws.graph({ focus: board.id, depth: 3 })).nodes.length, 4, "depth 3 also reaches the API doc's broken mention");
    assert.ok((await ws.graph({ implicit: false })).edges.every((e) => e.explicit));
  } finally { await done(); }
});

test("search finds hyphenated and underscored words in document text", async () => {
  const { ws, done } = await freshWorkspace();
  try {
    const doc = await ws.createItem({ type: "doc", title: "Terms", content: "# Terms\n\n- A server-side session keyed by user_id.\n" }, "agent");
    for (const q of ["server-side", "user_id"]) assert.deepEqual((await ws.search(q)).map((h) => h.id), [doc.id], q);
    assert.deepEqual((await ws.search("keyed"))[0].matches, ["A server-side session keyed by user_id."]);
  } finally { await done(); }
});

test("agents cannot set a document status or kind outside the documented lists", async () => {
  const { ws, done } = await freshWorkspace();
  try {
    assert.equal(await codeOf(ws.createItem({ type: "doc", title: "A", status: "done" }, "agent")), "INVALID_INPUT");
    const doc = await ws.createItem({ type: "doc", title: "B" }, "agent");
    assert.equal(await codeOf(ws.updateItem(doc.id, { meta: { status: "done" } }, "agent")), "INVALID_INPUT");
    assert.equal(await codeOf(ws.updateItem(doc.id, { meta: { type: "story" } }, "agent")), "INVALID_INPUT");
    assert.equal((await ws.readItem(doc.id)).rev, doc.rev);
    assert.equal((await ws.updateItem(doc.id, { meta: { status: "approved" } }, "agent")).status, "approved");
  } finally { await done(); }
});

test("moving a file or folder keeps its history and is announced once", async () => {
  const { ws, done } = await freshWorkspace();
  try {
    const doc = await ws.createItem({ type: "doc", title: "Plan" }, "agent");
    await ws.updateItem(doc.id, { meta: { status: "approved" } }, "agent");
    const events = await ws.listen();
    await ws.move("jdc/docs/plan.md", "jdc/docs/sub/plan.md", "agent");
    assert.equal((await ws.history(doc.id)).length, 1);
    await ws.move("jdc/docs/sub", "jdc/docs/renamed", "agent");
    assert.equal((await ws.history(doc.id)).length, 1);
    await new Promise((r) => setTimeout(r, 500)); // longer than the watcher's 150 ms debounce
    assert.deepEqual(events.filter((e) => e.actor === "outside"), []);
    assert.equal(events.filter((e) => e.type === "moved").length, 2);
  } finally { await done(); }
});

test("an image the app writes is announced once, not again as an outside edit", async () => {
  const { ws, done } = await freshWorkspace();
  try {
    const events = await ws.listen();
    await ws.writeRaw("assets/dot.png", Buffer.from([0, 1, 2]), { actor: "ui" });
    await new Promise((r) => setTimeout(r, 600)); // longer than the watcher waits
    assert.deepEqual(events.filter((e) => e.path === "assets/dot.png").map((e) => e.actor), ["ui"]);
  } finally { await done(); }
});

test("the app and the service edit frontmatter the same way", async () => {
  const { ws, done } = await freshWorkspace();
  try {
    const texts = [
      "---\nid: doc-a\ntitle: A # note\nowner: dana\ntags:\n  - x\n  - y\n---\n# Body\n", "\uFEFF---\r\nid: doc-b\r\ntitle: \"Caf\u00e9: notes\"\r\ntags: [a b, 'c']\r\n---\r\nBody\r\n",
      "---\nid: doc-c\nkind:\n  - one\n---\n", "---\nid: doc-d\ntitle: x\n...\nbody\n---\n",
    ];
    const updates = [{ status: "approved" }, { title: "true", tags: ["x", "y z", "3d", "c:d"] }, { title: "a: b # c", tags: null }, { title: "'q' and more", owner: "null" }];
    for (const [i, text] of texts.entries()) for (const [k, meta] of updates.entries()) {
      const rel = `jdc/docs/${i}-${k}.md`, own = text.replace(/doc-./, `doc-${i}-${k}`);
      await ws.writeRaw(rel, own);
      assert.deepEqual((await ws.readItem(rel)).frontmatter, metaOf(own), own);
      await ws.updateItem(rel, { meta });
      assert.equal(await ws.read(rel), setFrontmatterKeys(own, meta), `${JSON.stringify(own)} ${JSON.stringify(meta)}`);
    }
  } finally { await done(); }
});
