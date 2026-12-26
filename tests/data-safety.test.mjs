/**
 * Nothing a person wrote may get lost: same names in the trash, files other
 * programs change or delete, two agents at once, a crash in the middle.
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { buildReview } from "../src/review/pieces.mjs";
import { codeOf, openWorkspace, until } from "./service.mjs";

let ws;
const file = (rel) => ws.file(rel);
const put = (rel, body) => ws.write(rel, body);
const board = (nodes) => JSON.stringify({ formatVersion: 1, id: "board-x", type: "board", title: "X", nodes, edges: [] });

beforeEach(async () => { ws = await openWorkspace(); });
afterEach(() => ws.done());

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
  await put("jdc/docs/x/a.md", "---\nid: doc-a\n---\n# A");
  await put("jdc/docs/x/node_modules/hidden.txt", "kept too");
  await put("jdc/docs/out.md", "[[doc-a]]");
  await ws.scan();
  assert.equal(await codeOf(ws.deleteItem("jdc/docs/x", {}, "ui")), "BROKEN_REFERENCE");
  const { trashed } = await ws.deleteItem("jdc/docs/x", { force: true }, "ui");
  assert.equal(await codeOf(ws.readItem("doc-a")), "NOT_FOUND");
  await ws.restoreTrash(trashed, "ui");
  assert.equal((await ws.readItem("doc-a")).path, "jdc/docs/x/a.md");
  assert.equal(await fs.readFile(file("jdc/docs/x/node_modules/hidden.txt"), "utf8"), "kept too");
});

test("a document another program deletes goes to the trash, a moved one does not", async () => {
  const [gone] = [await ws.createItem({ type: "doc", title: "Gone", content: "precious" }, "ui"), await ws.createItem({ type: "doc", title: "Moved" }, "ui")];
  await fs.rename(file("jdc/docs/moved.md"), file("jdc/docs/elsewhere.md"));
  await fs.rm(file("jdc/docs/gone.md"));
  await until(async () => (await ws.listTrash()).length, "the deleted document in the trash");
  await until(async () => (await ws.tree()).files.some((f) => f.path === "jdc/docs/elsewhere.md"), "the moved document");
  const [t, ...more] = await ws.listTrash();
  assert.deepEqual([t.originalPath, t.actor, more.length], ["jdc/docs/gone.md", "outside", 0]);
  await ws.restoreTrash(t.name, "ui");
  assert.match((await ws.readItem(gone.id)).content, /precious/);
});

test("a file that is missing only while it is being replaced stays known", async () => {
  const doc = await ws.createItem({ type: "doc", title: "Blink" });
  await fs.rename(file(doc.path), file("away.tmp"));
  await fs.rename(file("away.tmp"), file(doc.path));
  await new Promise((r) => setTimeout(r, 600)); // longer than the watcher waits
  assert.equal((await ws.readItem(doc.id)).path, doc.path);
  assert.deepEqual(await ws.listTrash(), []);
});

test("a change builds on what another program saved a moment ago", async () => {
  await put("jdc/boards/x.board.json", board([]));
  await ws.scan();
  await put("jdc/boards/x.board.json", board([{ id: "outside", kind: "box", x: 0, y: 0 }]));
  const { item } = await ws.patchItem("board-x", { ops: [{ op: "add", collection: "nodes", value: { id: "mine" } }] }, "agent");
  assert.deepEqual(item.data.nodes.map((n) => n.id), ["outside", "mine"]);
});

test("a file in another encoding is not opened as text or damaged", async () => {
  const bytes = Buffer.from("# Caf\xe9\n", "latin1");
  await put("jdc/docs/old.md", bytes);
  await ws.scan();
  const item = await ws.readItem("jdc/docs/old.md");
  assert.deepEqual([item.binary, item.content], [true, undefined]);
  assert.equal(await codeOf(ws.updateItem("jdc/docs/old.md", { meta: { status: "draft" } }, "ui")), "INVALID_FILE");
  await ws.updateItem("jdc/docs/old.md", { content: "new" }, "ui");
  await ws.restoreHistory("jdc/docs/old.md", (await ws.history("jdc/docs/old.md"))[0].version, "ui");
  assert.deepEqual(await fs.readFile(file("jdc/docs/old.md")), bytes);
});

test("very long names can be saved, moved and deleted, and keep their history", async () => {
  const deep = `jdc/docs/${"a-rather-long-folder-name-for-one-project/".repeat(6)}`, name = `${"設".repeat(75)}.md`;
  if (process.platform === "win32") return; // paths over 260 characters depend on a Windows setting
  await put(deep + name, "one");
  await ws.scan();
  await ws.updateItem(deep + name, { content: "two" }, "ui");
  await ws.move(deep.slice(0, -1), "jdc/docs/short", "ui");
  assert.equal((await ws.history(`jdc/docs/short/${name}`)).length, 1);
  assert.equal(await codeOf(ws.deleteItem(`jdc/docs/short/${name}`, {}, "ui")), "OK");
});

test("nothing can be put where the app would not show it, and required files stay", async () => {
  assert.equal(await codeOf(ws.createItem({ type: "doc", title: "Plan", path: "build/" }, "ui")), "INVALID_INPUT");
  assert.equal(await codeOf(ws.mkdir("jdc/docs/vendor")), "INVALID_INPUT");
  assert.equal(await codeOf(ws.move("jdc/docs", "target", "ui")), "INVALID_INPUT");
  assert.equal(await codeOf(ws.move("jdc/links.json", "jdc/docs/links.json", "ui")), "PERMISSION_DENIED");
});

test("when two files share an id, the second gets it once the first is gone", async () => {
  await put("jdc/docs/a.md", "---\nid: same\n---\n# A");
  await put("jdc/docs/b.md", "---\nid: same\n---\n# B");
  await ws.scan();
  assert.equal((await ws.readItem("jdc/docs/b.md")).problems.length, 1);
  await ws.deleteItem("jdc/docs/a.md", { force: true }, "ui");
  const b = await ws.readItem("same");
  assert.deepEqual([b.path, b.problems.length], ["jdc/docs/b.md", 0]);
});

test("a crash while an agent's draft is open loses neither side", async () => {
  await ws.send("POST", "/api/review/mode", { enabled: true });
  await ws.createItem({ type: "doc", title: "One", id: "doc-one" }, "ui");
  await ws.createItem({ type: "doc", title: "Held" }, "agent");
  await ws.updateItem("doc-one", { content: "---\nid: doc-one\n---\nnew" }, "ui");
  await ws.stop("SIGKILL");
  await ws.start();
  assert.deepEqual((await ws.get("/api/review")).proposal.changes.map((c) => c.path), ["jdc/docs/held.md"]);
  assert.match((await ws.readItem("doc-one", "agent")).content, /new/);
});

test("agents that change one board at the same time all get their change in", async () => {
  await ws.createItem({ type: "board", title: "X", id: "board-x" });
  await Promise.all(Array.from({ length: 20 }, (_, i) => ws.patchItem("board-x", { ops: [{ op: "add", collection: "nodes", value: { id: `n${i}` } }] }, "agent")));
  const { rev, data } = await ws.readItem("board-x");
  assert.equal(data.nodes.length, 20);
  const saves = await Promise.all(Array.from({ length: 5 }, (_, i) => codeOf(ws.updateItem("board-x", { ifRevision: rev, data: { ...data, title: `T${i}` } }, "agent"))));
  assert.deepEqual(saves.sort(), ["OK", ...Array(4).fill("REVISION_CONFLICT")]);
});

test("an agent that sends only the body of a document does not cost it its id", async () => {
  await put("jdc/docs/a.md", "---\r\nid: doc-a\r\ntitle: A\r\nowner: dana\r\n---\r\nold");
  await ws.scan();
  const save = (content) => ws.updateItem("doc-a", { content }, "agent"), text = () => fs.readFile(file("jdc/docs/a.md"), "utf8");
  await save("\uFEFF# New\n");
  assert.equal(await text(), "---\r\nid: doc-a\r\ntitle: A\r\nowner: dana\r\n---\r\n# New\n");
  await save("---\ntitle: B\n---\n# New\n");
  assert.equal((await ws.readItem("doc-a")).title, "B");
  assert.equal(await codeOf(save("---\nid: doc-b\n---\nx")), "INVALID_INPUT");
  // In the window a person sees the whole file and may take the frontmatter out.
  await ws.updateItem("doc-a", { content: "plain" }, "ui");
  assert.equal(await text(), "plain");
});

test("Git does not see .jdc, and a person can change that", async () => {
  await ws.writeRaw("jdc/docs/a.md", "one", { actor: "ui" });
  await ws.writeRaw("jdc/docs/a.md", "two", { actor: "ui" });
  assert.equal(await fs.readFile(file(".jdc/.gitignore"), "utf8"), "*\n");
  await put(".jdc/.gitignore", "");
  await ws.writeRaw("jdc/docs/a.md", "three", { actor: "ui" });
  assert.equal(await fs.readFile(file(".jdc/.gitignore"), "utf8"), "");
});

test("a review names the item that code was pinned to, and the files", async () => {
  await put("jdc/docs/a.md", "---\nid: doc-a\ntitle: Sign in\n---\nx");
  await put("src/a.ts", "export {};\n");
  await ws.scan();
  await ws.send("POST", "/api/review/mode", { enabled: true });
  await ws.changePins({ item: "doc-a", add: ["src/a.ts"] }, "agent");
  const { proposal } = await ws.get("/api/review", { full: 1 });
  const [piece] = buildReview(proposal.changes).pieces;
  assert.equal(piece.label, 'Pinned code of "Sign in"');
  assert.deepEqual(piece.details, [{ key: "pins", after: "src/a.ts" }]);
});
