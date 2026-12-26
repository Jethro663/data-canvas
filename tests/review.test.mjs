/** Holding an agent's changes for review (desktop/core/src/review.rs). Merging is tested in review-pieces.test.mjs. */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { codeOf, openWorkspace } from "./service.mjs";

let ws;
const read = (rel) => ws.read(rel);
const describe = () => ws.get("/api/review", { full: 1 });
const changes = async () => (await describe()).proposal?.changes ?? [];
const decide = (files, more) => ws.send("POST", "/api/review/decide", { files, ...more });
const submit = (body) => ws.send("POST", "/api/review/submit", body, "agent");
/** The document doc-one with this text, frontmatter included. */
const ONE = (text) => `---\nid: doc-one\ntitle: One\n---\n${text}`;
/** What the app sends to take or drop a whole file. */
const whole = (c, take) => ({ path: c.path, draftRev: c.draftRev, liveRev: c.liveRev, take });

beforeEach(async () => {
  ws = await openWorkspace({ review: true });
  await ws.createItem({ type: "doc", title: "One", id: "doc-one", content: "# One\n\nfirst\n" }, "ui");
  await ws.createItem({ type: "doc", title: "Two", id: "doc-two" }, "ui");
});
afterEach(() => ws.done());

test("an agent's change is held, and only the agent sees it", async () => {
  await ws.updateItem("doc-one", { content: ONE("changed") }, "agent");
  assert.match(await read("jdc/docs/one.md"), /first/);
  const seen = await ws.readItem("jdc/docs/one.md", "agent");
  assert.equal(seen.content, ONE("changed"));
  const [c, ...rest] = await changes();
  assert.deepEqual([c.path, c.change, c.draft, rest.length], ["jdc/docs/one.md", "modified", ONE("changed"), 0]);
  assert.match(c.base, /first/);
});

test("reading alone creates no draft", async () => {
  await ws.readItem("doc-one", "agent");
  assert.equal((await describe()).proposal, null);
  await assert.rejects(fs.access(ws.file(".jdc/review")));
});

test("keeping writes the file, keeps history and ends the proposal", async () => {
  await ws.createItem({ type: "doc", title: "New", id: "doc-new" }, "agent");
  await ws.updateItem("doc-one", { content: ONE("changed") }, "agent");
  const answer = await decide((await changes()).map((c) => whole(c, "draft")), { kept: ["a"], rejected: [] });
  assert.equal(answer.proposal, null);
  assert.equal(answer.decision.action, "finished");
  assert.equal(await read("jdc/docs/one.md"), ONE("changed"));
  assert.equal((await ws.readItem("doc-new")).path, "jdc/docs/new.md");
  assert.equal((await ws.history("jdc/docs/one.md"))[0].replacedBy, "review");
  assert.deepEqual(await fs.readdir(ws.file(".jdc/review")), ["decision.json"]);
});

test("rejecting leaves the real files alone", async () => {
  const before = await read("jdc/docs/one.md");
  await ws.updateItem("doc-one", { content: ONE("changed") }, "agent");
  await ws.deleteItem("doc-two", {}, "agent");
  assert.deepEqual((await changes()).map((c) => c.change), ["modified", "deleted"]);
  assert.equal((await decide((await changes()).map((c) => whole(c, "none")))).proposal, null);
  assert.equal(await read("jdc/docs/one.md"), before);
  assert.ok(await ws.readItem("doc-two"));
});

test("a kept delete goes to the trash", async () => {
  await ws.deleteItem("doc-two", {}, "agent");
  await decide((await changes()).map((c) => whole(c, "delete")));
  assert.equal(await codeOf(ws.readItem("doc-two")), "NOT_FOUND");
  assert.equal((await ws.listTrash())[0].originalPath, "jdc/docs/two.md");
});

test("a move is recognised, and can be kept or undone", async () => {
  await ws.move("jdc/docs/one.md", "jdc/docs/sub/uno.md", "agent");
  let [c] = await changes();
  assert.deepEqual([c.change, c.from, c.path], ["moved", "jdc/docs/one.md", "jdc/docs/sub/uno.md"]);
  await decide([{ ...whole(c, "none"), move: false }]);
  assert.equal((await ws.readItem("doc-one")).path, "jdc/docs/one.md");
  assert.equal((await changes()).length, 0);
  await ws.move("jdc/docs/one.md", "jdc/docs/sub/uno.md", "agent");
  [c] = await changes();
  await decide([{ ...whole(c, "none"), move: true }]);
  assert.equal((await ws.readItem("doc-one")).path, "jdc/docs/sub/uno.md");
});

test("the person's own edits reach the draft unless the agent changed the same file", async () => {
  await ws.updateItem("doc-one", { content: ONE("agent") }, "agent");
  await ws.updateItem("jdc/docs/one.md", { content: "person" }, "ui");
  await ws.updateItem("doc-two", { meta: { status: "approved" } }, "ui");
  await ws.createItem({ type: "doc", title: "Three", id: "doc-three" }, "ui");
  assert.equal((await ws.readItem("doc-two", "agent")).status, "approved");
  assert.ok(await ws.readItem("doc-three", "agent"));
  const [c, ...rest] = await changes();
  assert.equal(rest.length, 0);
  assert.deepEqual([c.draft, c.live], [ONE("agent"), "person"]);
  assert.match(c.base, /first/);
});

test("the same edit on both sides is no longer a proposal", async () => {
  await ws.updateItem("doc-one", { content: ONE("same") }, "agent");
  await ws.updateItem("jdc/docs/one.md", { content: ONE("same") }, "ui");
  assert.deepEqual(await changes(), []);
});

test("nothing is written when a listed file changed after it was looked at", async () => {
  await ws.updateItem("doc-one", { content: "a" }, "agent");
  await ws.updateItem("doc-two", { content: "b" }, "agent");
  const files = (await changes()).map((c) => whole(c, "draft"));
  await ws.updateItem("jdc/docs/two.md", { content: "c" }, "agent");
  await assert.rejects(decide(files), { code: "REVISION_CONFLICT" });
  assert.match(await read("jdc/docs/one.md"), /first/);
  // Deciding about the first only leaves the second waiting.
  assert.deepEqual((await decide(files.slice(0, 1))).proposal.changes.map((c) => c.path), ["jdc/docs/two.md"]);
});

test("sending back writes nothing and gives the agent the note", async () => {
  await assert.rejects(submit({}), { code: "INVALID_INPUT" });
  await ws.updateItem("doc-one", { content: "a" }, "agent");
  assert.equal((await submit({ title: "Reset" })).proposal.status, "ready");
  const { proposal, decision } = await ws.send("POST", "/api/review/send-back", { note: "reuse users", rejected: [{ label: "x", note: "no" }] });
  assert.equal(proposal.status, "sent_back");
  assert.deepEqual([decision.action, decision.title, decision.note], ["sent_back", "Reset", "reuse users"]);
  assert.match(await read("jdc/docs/one.md"), /first/);
  await ws.updateItem("jdc/docs/one.md", { content: "b" }, "agent");
  assert.equal((await describe()).proposal.status, "working");
});

test("a proposal survives a restart of the app", async () => {
  await ws.updateItem("doc-one", { content: "a" }, "agent");
  await submit({ title: "Kept" });
  await ws.stop();
  await ws.write("jdc/docs/two.md", "---\nid: doc-two\n---\nwhile closed");
  await ws.start();
  const { proposal } = await describe();
  assert.deepEqual([proposal.title, proposal.changes.map((c) => c.path)], ["Kept", ["jdc/docs/one.md"]]);
});

test("binary files are held and kept too", async () => {
  const bytes = Buffer.from([0, 255, 1]);
  await ws.writeRaw("assets/a.png", bytes, { actor: "ui" });
  await ws.writeRaw("assets/a.png", Buffer.from([9]), { actor: "agent" });
  assert.deepEqual(await fs.readFile(ws.file("assets/a.png")), bytes);
  const [c] = await changes();
  assert.equal(c.binary, true);
  await decide([whole(c, "draft")]);
  assert.deepEqual(await fs.readFile(ws.file("assets/a.png")), Buffer.from([9]));
});

test("an agent can restore from the real trash and history into its draft", async () => {
  await ws.updateItem("doc-one", { content: "newer" }, "ui");
  const { trashed } = await ws.deleteItem("doc-two", {}, "ui");
  await ws.restoreTrash(trashed, "agent");
  await ws.restoreHistory("jdc/docs/one.md", (await ws.history("jdc/docs/one.md", "agent"))[0].version, "agent");
  assert.deepEqual((await changes()).map((c) => [c.path, c.change]), [["jdc/docs/one.md", "modified"], ["jdc/docs/two.md", "added"]]);
  assert.equal((await ws.listTrash()).length, 1);
});

test("what is kept becomes one timeline entry with the agent's reasons", async () => {
  await ws.updateItem("doc-one", { content: ONE("changed") }, "agent");
  await ws.createItem({ type: "doc", title: "New", id: "doc-new" }, "agent");
  await ws.deleteItem("doc-two", {}, "agent");
  await submit({ title: "Say \"hi\"", why: "## Because", decisions: "a\nb", agent: "Claude Code" });
  const all = await changes();
  const take = { "jdc/docs/one.md": "content", "jdc/docs/new.md": "draft", "jdc/docs/two.md": "none" };
  const { entry } = await decide(all.map((c) => ({ ...whole(c, take[c.path]), content: ONE("merged"), kept: c.path === "jdc/docs/one.md" ? ["Changed text: One"] : [] })), { rejected: [{ label: "Removed document: Two", note: "still needed" }] });
  assert.match(entry.path, /^jdc\/timeline\/\d{4}-\d\d-\d\d-\d{6}-say-hi\.md$/);
  const [e, ...rest] = await ws.timeline();
  assert.equal(rest.length, 0);
  assert.deepEqual([e.id, e.title, e.source, e.by, [...e.items].sort()], [entry.id, "Say \"hi\"", "review", "Claude Code", ["doc-new", (await ws.readItem("jdc/docs/one.md")).id].sort()]);
  assert.equal(e.body, "## Why\n\n#### Because\n\n## Decisions\n\n- a\n- b\n\n## What changed\n\n- New document: [New](../docs/new.md)\n- Changed document: [One](../docs/one.md)\n  - Changed text: One\n\n## Not kept\n\n- Removed document: Two. Reason: still needed\n");
});

test("rejecting everything writes no entry", async () => {
  await ws.updateItem("doc-one", { content: ONE("changed") }, "agent");
  assert.equal((await decide((await changes()).map((c) => whole(c, "none")))).entry, null);
  assert.deepEqual(await ws.timeline(), []);
});
