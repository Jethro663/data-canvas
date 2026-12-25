/** Timeline entries (server/timeline.mjs): notes by hand, and that nothing rewrites an entry. Entries from a review are tested in review.test.mjs. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Workspace } from "../server/workspace.mjs";
import { addNote, noteEntry } from "../server/timeline.mjs";

let ws, entry;
const file = () => fs.readFile(path.join(ws.root, entry.path), "utf8");

before(async () => {
  ws = new Workspace(await fs.mkdtemp(path.join(os.tmpdir(), "jdc-timeline-")));
  await ws.scan();
  await ws.createItem({ type: "doc", title: "One", id: "doc-one" }, "ui");
  await ws.createItem({ type: "doc", title: "Two", id: "doc-two" }, "ui");
  entry = await noteEntry(ws, { title: "Chose One", message: "Two was slow.", items: ["docs/one.md", "doc-one"] }, "note");
});
after(async () => { ws.close(); await fs.rm(ws.root, { recursive: true, force: true }); });

test("a note names its items once and is found by id, path and search", () => {
  const [e] = ws.timeline({ item: "doc-one" });
  assert.deepEqual([e.title, e.source, e.by, e.items], ["Chose One", "note", null, ["doc-one"]]);
  assert.equal(e.body, "Two was slow.\n\n## About\n\n- [One](../docs/one.md)\n");
  assert.equal(ws.timeline({ item: "docs/one.md" }).length, 1);
  assert.equal(ws.timeline({ item: "doc-two" }).length, 0);
  assert.equal(ws.search("slow", { type: "timeline" }).length, 1);
});

test("an entry is not an item: no graph node, and it never blocks deleting", async () => {
  assert.ok(!ws.graph().nodes.some((n) => n.path === entry.path));
  assert.ok(!ws.listItems().some((i) => i.path === entry.path));
  await ws.deleteItem("doc-one", {}, "ui");
  assert.equal(ws.timeline({ item: "doc-one" }).length, 1);
  assert.deepEqual(ws.problems(), []);
});

test("nothing rewrites, moves or deletes an entry", async () => {
  const before = await file(), refused = { code: "PERMISSION_DENIED" };
  for (const actor of ["ui", "agent"]) {
    await assert.rejects(ws.writeRaw(entry.path, Buffer.from("x"), { actor }), refused);
    await assert.rejects(ws.updateItem(entry.id, { content: "x" }, actor), refused);
    await assert.rejects(ws.deleteItem(entry.id, { force: true }, actor), refused);
    await assert.rejects(ws.move("timeline", "docs/t", actor), refused);
    await assert.rejects(ws.createItem({ type: "doc", title: "x", path: "timeline/2026-01-01-000000-x.md" }, actor), refused);
  }
  assert.equal(await file(), before);
  // Someone's own document in a folder of that name is not an entry.
  assert.equal((await ws.createItem({ type: "doc", title: "Plan", path: "timeline/plan.md" }, "ui")).type, "doc");
});

test("a later note goes below what was written", async () => {
  const before = await file();
  await addNote(ws, entry.id, "It broke.\n\n## Fixed");
  await addNote(ws, entry.id, "Again.");
  const now = await file();
  assert.ok(now.startsWith(before.trimEnd()));
  assert.match(now, /\n\n## Added later\n\n- [\d-]+ [\d:]+ UTC: It broke\.\n\n {2}#### Fixed\n- [\d-]+ [\d:]+ UTC: Again\.\n$/);
  await assert.rejects(addNote(ws, "doc-two", "x"), { code: "INVALID_INPUT" });
});
