/** Holding an agent's changes for review (server/review.mjs). Merging is tested in review-pieces.test.mjs. */
import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Workspace } from "../server/workspace.mjs";
import { Review } from "../server/review.mjs";

let base, n = 0, ws, review;
const read = (rel) => fs.readFile(path.join(ws.root, rel), "utf8");
const agent = (change) => review.run(async () => { const result = await change(await review.workspaceFor(true)); await review.touched(); return result; });
const changes = async () => (await review.run(() => review.describe({ full: true }))).proposal?.changes ?? [];
const decide = (files, more) => review.run(() => review.decide({ files, ...more }));
/** The document doc-one with this text, frontmatter included. */
const ONE = (text) => `---\nid: doc-one\ntitle: One\n---\n${text}`;
/** What the app sends to take or drop a whole file. */
const whole = (c, take) => ({ path: c.path, draftRev: c.draftRev, liveRev: c.liveRev, take });

before(async () => { base = await fs.mkdtemp(path.join(os.tmpdir(), "jdc-review-")); });
after(() => fs.rm(base, { recursive: true, force: true }));
beforeEach(async () => {
  ws = new Workspace(path.join(base, String(n++)));
  await fs.mkdir(ws.root);
  await ws.scan();
  await ws.init({ name: "T" });
  await ws.createItem({ type: "doc", title: "One", id: "doc-one", content: "# One\n\nfirst\n" }, "ui");
  await ws.createItem({ type: "doc", title: "Two", id: "doc-two" }, "ui");
  review = new Review(ws, () => {});
});
afterEach(() => { ws.close(); review.draft?.close(); });

test("an agent's change is held, and only the agent sees it", async () => {
  await agent((d) => d.updateItem("doc-one", { content: ONE("changed") }, "agent"));
  assert.match(await read("docs/one.md"), /first/);
  const seen = await review.run(async () => (await review.workspaceFor(false)).readItem("docs/one.md"));
  assert.equal(seen.content, ONE("changed"));
  const [c, ...rest] = await changes();
  assert.deepEqual([c.path, c.change, c.draft, rest.length], ["docs/one.md", "modified", ONE("changed"), 0]);
  assert.match(c.base, /first/);
});

test("reading alone creates no draft", async () => {
  assert.equal(await review.run(() => review.workspaceFor(false)), ws);
  assert.equal((await review.describe()).proposal, null);
});

test("keeping writes the file, keeps history and ends the proposal", async () => {
  await agent((d) => d.createItem({ type: "doc", title: "New", id: "doc-new" }, "agent"));
  await agent((d) => d.updateItem("doc-one", { content: ONE("changed") }, "agent"));
  const answer = await decide((await changes()).map((c) => whole(c, "draft")), { kept: ["a"], rejected: [] });
  assert.equal(answer.proposal, null);
  assert.equal(answer.decision.action, "finished");
  assert.equal(await read("docs/one.md"), ONE("changed"));
  assert.equal(ws.resolve("doc-new").path, "docs/new.md");
  assert.equal((await ws.history("docs/one.md"))[0].replacedBy, "review");
  assert.deepEqual(await fs.readdir(path.join(ws.root, ".jdc/review")), ["decision.json"]);
});

test("rejecting leaves the real files alone", async () => {
  const before = await read("docs/one.md");
  await agent((d) => d.updateItem("doc-one", { content: ONE("changed") }, "agent"));
  await agent((d) => d.deleteItem("doc-two", {}, "agent"));
  assert.deepEqual((await changes()).map((c) => c.change), ["modified", "deleted"]);
  assert.equal((await decide((await changes()).map((c) => whole(c, "none")))).proposal, null);
  assert.equal(await read("docs/one.md"), before);
  assert.ok(ws.resolve("doc-two"));
});

test("a kept delete goes to the trash", async () => {
  await agent((d) => d.deleteItem("doc-two", {}, "agent"));
  await decide((await changes()).map((c) => whole(c, "delete")));
  assert.throws(() => ws.resolve("doc-two"), { code: "NOT_FOUND" });
  assert.equal((await ws.listTrash())[0].originalPath, "docs/two.md");
});

test("a move is recognised, and can be kept or undone", async () => {
  await agent((d) => d.move("docs/one.md", "docs/sub/uno.md", "agent"));
  let [c] = await changes();
  assert.deepEqual([c.change, c.from, c.path], ["moved", "docs/one.md", "docs/sub/uno.md"]);
  await decide([{ ...whole(c, "none"), move: false }]);
  assert.equal(ws.resolve("doc-one").path, "docs/one.md");
  assert.equal((await changes()).length, 0);
  await agent((d) => d.move("docs/one.md", "docs/sub/uno.md", "agent"));
  [c] = await changes();
  await decide([{ ...whole(c, "none"), move: true }]);
  assert.equal(ws.resolve("doc-one").path, "docs/sub/uno.md");
});

test("the person's own edits reach the draft unless the agent changed the same file", async () => {
  await agent((d) => d.updateItem("doc-one", { content: ONE("agent") }, "agent"));
  await ws.updateItem("docs/one.md", { content: "person" }, "ui");
  await ws.updateItem("doc-two", { meta: { status: "approved" } }, "ui");
  await ws.createItem({ type: "doc", title: "Three", id: "doc-three" }, "ui");
  const draft = await review.run(() => review.workspaceFor(false));
  assert.equal(draft.resolve("doc-two").status, "approved");
  assert.ok(draft.resolve("doc-three"));
  const [c, ...rest] = await changes();
  assert.equal(rest.length, 0);
  assert.deepEqual([c.draft, c.live], [ONE("agent"), "person"]);
  assert.match(c.base, /first/);
});

test("the same edit on both sides is no longer a proposal", async () => {
  await agent((d) => d.updateItem("doc-one", { content: ONE("same") }, "agent"));
  await ws.updateItem("docs/one.md", { content: ONE("same") }, "ui");
  assert.deepEqual(await changes(), []);
});

test("nothing is written when a listed file changed after it was looked at", async () => {
  await agent((d) => d.updateItem("doc-one", { content: "a" }, "agent"));
  await agent((d) => d.updateItem("doc-two", { content: "b" }, "agent"));
  const files = (await changes()).map((c) => whole(c, "draft"));
  await agent((d) => d.updateItem("docs/two.md", { content: "c" }, "agent"));
  await assert.rejects(decide(files), { code: "REVISION_CONFLICT" });
  assert.match(await read("docs/one.md"), /first/);
  // Deciding about the first only leaves the second waiting.
  assert.deepEqual((await decide(files.slice(0, 1))).proposal.changes.map((c) => c.path), ["docs/two.md"]);
});

test("sending back writes nothing and gives the agent the note", async () => {
  await assert.rejects(review.submit({}), { code: "INVALID_INPUT" });
  await agent((d) => d.updateItem("doc-one", { content: "a" }, "agent"));
  assert.equal((await review.submit({ title: "Reset" })).proposal.status, "ready");
  const { proposal, decision } = await review.sendBack({ note: "reuse users", rejected: [{ label: "x", note: "no" }] });
  assert.equal(proposal.status, "sent_back");
  assert.deepEqual([decision.action, decision.title, decision.note], ["sent_back", "Reset", "reuse users"]);
  assert.match(await read("docs/one.md"), /first/);
  await agent((d) => d.updateItem("docs/one.md", { content: "b" }, "agent"));
  assert.equal((await review.describe()).proposal.status, "working");
});

test("a proposal survives a restart of the app", async () => {
  await agent((d) => d.updateItem("doc-one", { content: "a" }, "agent"));
  await review.submit({ title: "Kept" });
  await ws.updateItem("doc-two", { content: "while closed" }, "ui");
  review = new Review(ws, () => {});
  await review.load();
  const { proposal } = await review.describe();
  assert.deepEqual([proposal.title, proposal.changes.map((c) => c.path)], ["Kept", ["docs/one.md"]]);
});

test("binary files are held and kept too", async () => {
  const bytes = Buffer.from([0, 255, 1]);
  await ws.writeRaw("assets/a.png", bytes, { actor: "ui" });
  await agent((d) => d.writeRaw("assets/a.png", Buffer.from([9]), { actor: "agent" }));
  assert.deepEqual(await fs.readFile(path.join(ws.root, "assets/a.png")), bytes);
  const [c] = await changes();
  assert.equal(c.binary, true);
  await decide([whole(c, "draft")]);
  assert.deepEqual(await fs.readFile(path.join(ws.root, "assets/a.png")), Buffer.from([9]));
});

test("an agent can restore from the real trash and history into its draft", async () => {
  await ws.updateItem("doc-one", { content: "newer" }, "ui");
  const { trashed } = await ws.deleteItem("doc-two", {}, "ui");
  await agent((d) => d.restoreTrash(trashed, "agent"));
  await agent(async (d) => d.restoreHistory("docs/one.md", (await d.history("docs/one.md"))[0].version, "agent"));
  assert.deepEqual((await changes()).map((c) => [c.path, c.change]), [["docs/one.md", "modified"], ["docs/two.md", "added"]]);
  assert.equal((await ws.listTrash()).length, 1);
});

test("what is kept becomes one timeline entry with the agent's reasons", async () => {
  await agent((d) => d.updateItem("doc-one", { content: ONE("changed") }, "agent"));
  await agent((d) => d.createItem({ type: "doc", title: "New", id: "doc-new" }, "agent"));
  await agent((d) => d.deleteItem("doc-two", {}, "agent"));
  await review.run(() => review.submit({ title: "Say \"hi\"", why: "## Because", decisions: "a\nb", agent: "Claude Code" }));
  const all = await changes();
  const take = { "docs/one.md": "content", "docs/new.md": "draft", "docs/two.md": "none" };
  const { entry } = await decide(all.map((c) => ({ ...whole(c, take[c.path]), content: ONE("merged"), kept: c.path === "docs/one.md" ? ["Changed text: One"] : [] })), { rejected: [{ label: "Removed document: Two", note: "still needed" }] });
  assert.match(entry.path, /^timeline\/\d{4}-\d\d-\d\d-\d{6}-say-hi\.md$/);
  const [e, ...rest] = ws.timeline();
  assert.equal(rest.length, 0);
  assert.deepEqual([e.id, e.title, e.source, e.by, [...e.items].sort()], [entry.id, "Say \"hi\"", "review", "Claude Code", ["doc-new", ws.resolve("docs/one.md").id].sort()]);
  assert.equal(e.body, "## Why\n\n#### Because\n\n## Decisions\n\n- a\n- b\n\n## What changed\n\n- New document: [New](../docs/new.md)\n- Changed document: [One](../docs/one.md)\n  - Changed text: One\n\n## Not kept\n\n- Removed document: Two. Reason: still needed\n");
});

test("rejecting everything writes no entry", async () => {
  await agent((d) => d.updateItem("doc-one", { content: ONE("changed") }, "agent"));
  assert.equal((await decide((await changes()).map((c) => whole(c, "none")))).entry, null);
  assert.deepEqual(ws.timeline(), []);
});
