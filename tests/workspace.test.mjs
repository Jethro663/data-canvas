// Workspace service tests. They run against a throw-away folder and check the
// rules agents and the UI depend on: schema validation, revision conflicts,
// patch cascades, protected deletes, history and frontmatter round trips.
// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Workspace } from "../server/workspace.mjs";
import { agentsGuide } from "../server/agents-guide.mjs";
import { parseFrontmatter, setFrontmatterKeys, splitFrontmatter } from "../server/frontmatter.mjs";

const metaOf = (text) => parseFrontmatter(splitFrontmatter(text).fm);

async function freshWorkspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "jdc-test-"));
  const ws = new Workspace(root);
  await ws.init({ name: "Test", agentsGuide: agentsGuide({ name: "Test", cliCommand: "jdc" }) });
  await ws.open();
  return { root, ws, done: async () => { ws.close(); await fs.rm(root, { recursive: true, force: true }); } };
}

const codeOf = async (promise) => { try { await promise; return "OK"; } catch (e) { return e.code; } };

test("creates a document with frontmatter and finds it by search", async () => {
  const { ws, done } = await freshWorkspace();
  try {
    const doc = await ws.createItem({ type: "doc", title: "Login flow", kind: "requirement", tags: ["auth"], content: "# Login flow\n\nPasswords are hashed.\n" }, "agent");
    assert.equal(doc.path, "docs/login-flow.md");
    assert.equal(doc.status, "draft");
    const hits = ws.search("hashed");
    assert.ok(hits.some((h) => h.id === doc.id));
  } finally { await done(); }
});

test("rejects a stale revision and leaves the file unchanged", async () => {
  const { root, ws, done } = await freshWorkspace();
  try {
    const doc = await ws.createItem({ type: "doc", title: "Notes" }, "ui");
    const first = await ws.updateItem(doc.id, { ifRevision: doc.rev, meta: { status: "review" } }, "ui");
    assert.equal(await codeOf(ws.updateItem(doc.id, { ifRevision: doc.rev, meta: { status: "approved" } }, "agent")), "REVISION_CONFLICT");
    const text = await fs.readFile(path.join(root, doc.path), "utf8");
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
    await ws.updateItem(doc.id, { ifRevision: doc.rev, content: doc.content.replace("v1", "v2") }, "agent");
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
