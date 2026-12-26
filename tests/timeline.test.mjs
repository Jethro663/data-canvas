/** Timeline entries (desktop/core/src/timeline.rs): notes by hand, and that nothing rewrites an entry. Entries from a review are tested in review.test.mjs. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { openWorkspace } from "./service.mjs";

let ws, entry;
const file = () => ws.read(entry.path);
const addNote = (id, text) => ws.send("POST", `/api/timeline/${id}/notes`, { text });

before(async () => {
  ws = await openWorkspace();
  await ws.createItem({ type: "doc", title: "One", id: "doc-one" }, "ui");
  await ws.createItem({ type: "doc", title: "Two", id: "doc-two" }, "ui");
  entry = await ws.send("POST", "/api/timeline", { title: "Chose One", message: "Two was slow.", items: ["jdc/docs/one.md", "doc-one"] });
});
after(() => ws.done());

test("a note names its items once and is found by id, path and search", async () => {
  const [e] = await ws.timeline({ item: "doc-one" });
  assert.deepEqual([e.title, e.source, e.by, e.items], ["Chose One", "note", null, ["doc-one"]]);
  assert.equal(e.body, "Two was slow.\n\n## About\n\n- [One](../docs/one.md)\n");
  assert.equal((await ws.timeline({ item: "jdc/docs/one.md" })).length, 1);
  assert.equal((await ws.timeline({ item: "doc-two" })).length, 0);
  assert.equal((await ws.search("slow", { type: "timeline" })).length, 1);
});

test("an entry is not an item: no graph node, and it never blocks deleting", async () => {
  assert.ok(!(await ws.graph()).nodes.some((n) => n.path === entry.path));
  assert.ok(!(await ws.listItems()).some((i) => i.path === entry.path));
  await ws.deleteItem("doc-one", {}, "ui");
  assert.equal((await ws.timeline({ item: "doc-one" })).length, 1);
  assert.deepEqual(await ws.problems(), []);
});

test("nothing rewrites, moves or deletes an entry", async () => {
  const before = await file(), refused = { code: "PERMISSION_DENIED" };
  for (const actor of ["ui", "agent"]) {
    await assert.rejects(ws.writeRaw(entry.path, Buffer.from("x"), { actor }), refused);
    await assert.rejects(ws.updateItem(entry.id, { content: "x" }, actor), refused);
    await assert.rejects(ws.deleteItem(entry.id, { force: true }, actor), refused);
    await assert.rejects(ws.move("jdc/timeline", "jdc/docs/t", actor), refused);
    await assert.rejects(ws.createItem({ type: "doc", title: "x", path: "timeline/2026-01-01-000000-x.md" }, actor), refused);
  }
  assert.equal(await file(), before);
  // Someone's own document in a folder of that name is not an entry.
  assert.equal((await ws.createItem({ type: "doc", title: "Plan", path: "timeline/plan.md" }, "ui")).type, "doc");
});

test("a later note goes below what was written", async () => {
  const before = await file();
  await addNote(entry.id, "It broke.\n\n## Fixed");
  await addNote(entry.id, "Again.");
  const now = await file();
  assert.ok(now.startsWith(before.trimEnd()));
  assert.match(now, /\n\n## Added later\n\n- [\d-]+ [\d:]+ UTC: It broke\.\n\n {2}#### Fixed\n- [\d-]+ [\d:]+ UTC: Again\.\n$/);
  await assert.rejects(addNote("doc-two", "x"), { code: "INVALID_INPUT" });
});
