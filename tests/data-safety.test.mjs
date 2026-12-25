/**
 * Nothing a person wrote may get lost: same names in the trash, files other
 * programs change or delete, two agents at once, a crash in the middle.
 * desktop/conformance.mjs sends the same cases to the Rust service.
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Workspace, outdated } from "../server/workspace.mjs";
import { Review } from "../server/review.mjs";
import { buildReview } from "../src/review/pieces.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let root, ws;
const file = (rel) => path.join(root, rel);
const put = async (rel, body) => { await fs.mkdir(path.dirname(file(rel)), { recursive: true }); await fs.writeFile(file(rel), body); };
const codeOf = async (promise) => { try { await promise; return "OK"; } catch (e) { return e.code; } };
async function until(check, what) {
  for (const end = Date.now() + 8000; !(await check());) { if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 50)); }
}
const board = (nodes) => JSON.stringify({ formatVersion: 1, id: "board-x", type: "board", title: "X", nodes, edges: [] });

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "jdc-safe-"));
  ws = await new Workspace(root).open();
  await ws.init({ name: "T" });
});
afterEach(async () => { ws.close(); await fs.rm(root, { recursive: true, force: true, maxRetries: 10 }); });

test("files with the same name deleted at the same moment all stay in the trash", async () => {
  for (let i = 0; i < 25; i++) await put(`p${i}/README.md`, `# ${i}`);
  await ws.scan();
  await Promise.all(Array.from({ length: 25 }, (_, i) => ws.deleteItem(`p${i}/README.md`, {}, "ui")));
  const trash = await ws.listTrash();
  assert.equal(trash.length, 25);
  for (const t of trash) await ws.restoreTrash(t.name, "ui");
  for (let i = 0; i < 25; i++) assert.equal(await fs.readFile(file(`p${i}/README.md`), "utf8"), `# ${i}`);
});

test("a folder can be deleted and restored as a whole", async () => {
  await put("docs/x/a.md", "---\nid: doc-a\n---\n# A");
  await put("docs/x/node_modules/hidden.txt", "kept too");
  await put("docs/out.md", "[[doc-a]]");
  await ws.scan();
  assert.equal(await codeOf(ws.deleteItem("docs/x", {}, "ui")), "BROKEN_REFERENCE");
  const { trashed } = await ws.deleteItem("docs/x", { force: true }, "ui");
  assert.equal(ws.byId.has("doc-a"), false);
  await ws.restoreTrash(trashed, "ui");
  assert.equal(ws.byId.get("doc-a"), "docs/x/a.md");
  assert.equal(await fs.readFile(file("docs/x/node_modules/hidden.txt"), "utf8"), "kept too");
});

test("a document another program deletes goes to the trash, a moved one does not", async () => {
  const [gone] = [await ws.createItem({ type: "doc", title: "Gone", content: "precious" }, "ui"), await ws.createItem({ type: "doc", title: "Moved" }, "ui")];
  await fs.rename(file("docs/moved.md"), file("docs/elsewhere.md"));
  await fs.rm(file("docs/gone.md"));
  await until(async () => (await ws.listTrash()).length, "the deleted document in the trash");
  await until(() => ws.index.has("docs/elsewhere.md"), "the moved document");
  const [t, ...more] = await ws.listTrash();
  assert.deepEqual([t.originalPath, t.actor, more.length], ["docs/gone.md", "outside", 0]);
  await ws.restoreTrash(t.name, "ui");
  assert.match((await ws.readItem(gone.id)).content, /precious/);
});

test("a file that is missing only while it is being replaced stays known", async () => {
  const doc = await ws.createItem({ type: "doc", title: "Blink" });
  await fs.rename(file(doc.path), file("away.tmp"));
  const looking = ws.onFsChange(doc.path);
  await fs.rename(file("away.tmp"), file(doc.path));
  await looking;
  assert.equal(ws.resolve(doc.id).path, doc.path);
});

test("a change builds on what another program saved a moment ago", async () => {
  await put("boards/x.board.json", board([]));
  await ws.scan();
  await put("boards/x.board.json", board([{ id: "outside", kind: "box", x: 0, y: 0 }]));
  const { item } = await ws.patchItem("board-x", { ops: [{ op: "add", collection: "nodes", value: { id: "mine" } }] }, "agent");
  assert.deepEqual(item.data.nodes.map((n) => n.id), ["outside", "mine"]);
});

test("a file in another encoding is not opened as text or damaged", async () => {
  const bytes = Buffer.from("# Caf\xe9\n", "latin1");
  await put("docs/old.md", bytes);
  await ws.scan();
  const item = await ws.readItem("docs/old.md");
  assert.deepEqual([item.binary, item.content], [true, undefined]);
  assert.equal(await codeOf(ws.updateItem("docs/old.md", { meta: { status: "draft" } }, "ui")), "INVALID_FILE");
  await ws.updateItem("docs/old.md", { content: "new" }, "ui");
  await ws.restoreHistory("docs/old.md", (await ws.history("docs/old.md"))[0].version, "ui");
  assert.deepEqual(await fs.readFile(file("docs/old.md")), bytes);
});

test("very long names can be saved, moved and deleted, and keep their history", async () => {
  const deep = `docs/${"a-rather-long-folder-name-for-one-project/".repeat(6)}`, name = `${"設".repeat(75)}.md`;
  if (process.platform === "win32") return; // paths over 260 characters depend on a Windows setting
  await put(deep + name, "one");
  await ws.scan();
  await ws.updateItem(deep + name, { content: "two" }, "ui");
  await ws.move(deep.slice(0, -1), "docs/short", "ui");
  assert.equal((await ws.history(`docs/short/${name}`)).length, 1);
  assert.equal(await codeOf(ws.deleteItem(`docs/short/${name}`, {}, "ui")), "OK");
});

test("nothing can be put where the app would not show it, and required files stay", async () => {
  assert.equal(await codeOf(ws.createItem({ type: "doc", title: "Plan", path: "build/" }, "ui")), "INVALID_INPUT");
  assert.equal(await codeOf(ws.mkdir("docs/vendor")), "INVALID_INPUT");
  assert.equal(await codeOf(ws.move("docs", "target", "ui")), "INVALID_INPUT");
  assert.equal(await codeOf(ws.move("links.json", "docs/links.json", "ui")), "PERMISSION_DENIED");
});

test("when two files share an id, the second gets it once the first is gone", async () => {
  await put("docs/a.md", "---\nid: same\n---\n# A");
  await put("docs/b.md", "---\nid: same\n---\n# B");
  await ws.scan();
  assert.equal((await ws.readItem("docs/b.md")).problems.length, 1);
  await ws.deleteItem("docs/a.md", { force: true }, "ui");
  const b = await ws.readItem("same");
  assert.deepEqual([b.path, b.problems.length], ["docs/b.md", 0]);
});

test("history reaches back beyond an hour of autosaves", () => {
  const name = (h, m) => `2026-12-25T${String(h).padStart(2, "0")}-${String(m).padStart(2, "0")}-00-000Z__rev__ui.md`;
  const names = [name(1, 5), ...Array.from({ length: 60 }, (_, m) => name(9, m))];
  const kept = names.filter((n) => !outdated(names).includes(n));
  assert.equal(kept.length, 22);
  assert.deepEqual(kept.slice(0, 3), [name(1, 5), name(9, 0), name(9, 40)]);
});

test("a crash while the draft catches up does not look like changes by the agent", async () => {
  const review = new Review(ws, () => {});
  await ws.createItem({ type: "doc", title: "One", id: "doc-one" }, "ui");
  await review.run(async () => (await review.workspaceFor(true)).createItem({ type: "doc", title: "Held" }, "agent"));
  await review.touched();
  await ws.updateItem("doc-one", { content: "---\nid: doc-one\n---\nnew" }, "ui");
  // The crash comes right after each file is written and before the new state is.
  review.save = async () => { throw new Error("crash"); };
  await assert.rejects(review.run(() => review.describe()), /crash/);
  const again = new Review(ws, () => {});
  await again.load();
  assert.deepEqual((await again.describe()).proposal.changes.map((c) => c.path), ["docs/held.md"]);
});

test("agents that change one board at the same time all get their change in", async () => {
  const env = { ...process.env, JDC_RUNTIME_DIR: file(".run"), JDC_STATE_DIR: file(".state") };
  await put(".state/state.json", JSON.stringify({ agentReview: false }));
  await put("boards/x.board.json", board([]));
  const child = spawn(process.execPath, [path.join(REPO, "server/main.mjs"), root, "--no-open", "--port", "5390"], { env });
  try {
    await new Promise((resolve, reject) => { let out = ""; child.stdout.on("data", (d) => { out += d; if (out.includes("Press Ctrl+C")) resolve(); }); child.on("exit", () => reject(new Error(out))); });
    const run = JSON.parse(await fs.readFile(file(".run/runtime.json"), "utf8"));
    const send = (method, route, body) => fetch(run.url + route, { method, headers: { "X-JDC-Token": run.agentToken }, body: body && JSON.stringify(body) });
    await Promise.all(Array.from({ length: 20 }, (_, i) => send("POST", "/api/items/board-x/patch", { ops: [{ op: "add", collection: "nodes", value: { id: `n${i}` } }] })));
    const { rev, data } = await (await send("GET", "/api/items/board-x")).json();
    assert.equal(data.nodes.length, 20);
    const saves = await Promise.all(Array.from({ length: 5 }, (_, i) => send("PUT", "/api/items/board-x", { ifRevision: rev, data: { ...data, title: `T${i}` } })));
    assert.equal(saves.filter((r) => r.status === 200).length, 1);
  } finally { await new Promise((r) => { child.removeAllListeners("exit"); child.on("exit", r); child.kill(); }); }
});

test("an agent that sends only the body of a document does not cost it its id", async () => {
  await put("docs/a.md", "---\r\nid: doc-a\r\ntitle: A\r\nowner: dana\r\n---\r\nold");
  await ws.scan();
  const save = (content) => ws.updateItem("doc-a", { content }, "agent"), text = () => fs.readFile(file("docs/a.md"), "utf8");
  await save("\uFEFF# New\n");
  assert.equal(await text(), "---\r\nid: doc-a\r\ntitle: A\r\nowner: dana\r\n---\r\n# New\n");
  await save("---\ntitle: B\n---\n# New\n");
  assert.equal(ws.resolve("doc-a").title, "B");
  assert.equal(await codeOf(save("---\nid: doc-b\n---\nx")), "INVALID_INPUT");
  // In the window a person sees the whole file and may take the frontmatter out.
  await ws.updateItem("doc-a", { content: "plain" }, "ui");
  assert.equal(await text(), "plain");
});

test("Git does not see .jdc, and a person can change that", async () => {
  await ws.writeRaw("docs/a.md", Buffer.from("one"), { actor: "ui" });
  await ws.writeRaw("docs/a.md", Buffer.from("two"), { actor: "ui" });
  assert.equal(await fs.readFile(file(".jdc/.gitignore"), "utf8"), "*\n");
  await put(".jdc/.gitignore", "");
  await ws.writeRaw("docs/a.md", Buffer.from("three"), { actor: "ui" });
  assert.equal(await fs.readFile(file(".jdc/.gitignore"), "utf8"), "");
});

test("a review names the item that code was pinned to, and the files", async () => {
  await put("docs/a.md", "---\nid: doc-a\ntitle: Sign in\n---\nx");
  await put("src/a.ts", "export {};\n");
  await ws.scan();
  const review = new Review(ws, () => {});
  await review.run(async () => { await (await review.workspaceFor(true)).changePins({ item: "doc-a", add: ["src/a.ts"] }, "agent"); });
  const { proposal } = await review.run(() => review.describe({ full: true }));
  const [piece] = buildReview(proposal.changes).pieces;
  assert.equal(piece.label, 'Pinned code of "Sign in"');
  assert.deepEqual(piece.details, [{ key: "pins", after: "src/a.ts" }]);
});
