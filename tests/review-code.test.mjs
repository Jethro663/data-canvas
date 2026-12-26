/** Code that an agent changed, next to its canvas change in Review (desktop/core/src/code_changes.rs). */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { openWorkspace, until } from "./service.mjs";
import { codeDiff } from "../src/lineDiff.mjs";

let ws;
const git = (...args) => { const r = spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args], { cwd: ws.root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
const commit = () => { git("add", "-A"); git("commit", "-qm", "x"); };
const code = async () => (await ws.get("/api/review", { full: 1 })).proposal.code;
const files = async () => Object.fromEntries((await code()).files.map((f) => [f.path, f]));
/** Change files as another program does, and wait until the service has read them. */
const edit = async (changes) => { 
  for (const [rel, body] of Object.entries(changes)) await (body === null ? fs.rm(ws.file(rel)) : ws.write(rel, body));
  const rev = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
  await until(async () => {
    const known = new Map((await ws.tree()).files.map((f) => [f.path, f.rev]));
    // Files without a known text ending have a revision of another kind.
    return Object.entries(changes).every(([rel, body]) => (body === null ? !known.has(rel) : known.get(rel) === rev(body) || known.get(rel)?.startsWith("m")));
  }, "the service to read the files");
};
const canvas = () => ws.updateItem("doc-login", { content: `---\nid: doc-login\ntitle: Login\n---\nround ${++round}\n` }, "agent");
let round = 0;

beforeEach(async () => {
  ws = await openWorkspace({ review: true, files: { "src/login.js": "one\ntwo\nthree\n", "src/old.js": "old\n", "src/mine.js": "a\nb\nc\n", ".gitignore": "*.log\n.jdc/\n" } });
  await ws.createItem({ type: "doc", title: "Login", id: "doc-login" }, "ui");
  await ws.changePins({ item: "doc-login", add: ["src/login.js"] }, "ui");
});
afterEach(() => ws.done());

test("shows what the agent changed, with the item it is pinned to", async () => {
  git("init", "-q"); commit();
  await ws.readItem("doc-login", "agent");
  await edit({ "src/login.js": "one\n2\nthree\n", "src/old.js": null, "src/new.js": "new\n", "debug.log": "x", "config/.env.local": "KEY=1\n" });
  // A second pin of the same item, on one part of the file, does not name the item twice.
  await ws.changePins({ item: "doc-login", add: ["src/login.js @ three"] }, "agent");
  await canvas();
  const c = await code(), by = await files();
  assert.deepEqual([c.state, c.moved, c.cut], ["ok", false, 0]);
  assert.deepEqual(Object.keys(by).sort(), ["config/.env.local", "src/login.js", "src/new.js", "src/old.js"]);
  assert.equal(c.files[0].path, "src/login.js", "pinned code comes first");
  const { change, base, now, early, mixed, items } = by["src/login.js"];
  assert.deepEqual({ change, base, now, early, mixed, items }, { change: "modified", base: "one\ntwo\nthree\n", now: "one\n2\nthree\n", early: false, mixed: false, items: ["doc-login"] });
  assert.deepEqual([by["src/new.js"].change, by["src/new.js"].base, by["src/old.js"].change, by["src/old.js"].now], ["added", null, "deleted", null]);
  assert.deepEqual([by["config/.env.local"].hidden, by["config/.env.local"].now], ["secret", null]);
  // The agent's own look at the proposal stays short.
  assert.equal((await ws.get("/api/review", {}, "agent")).proposal.code, undefined);
});

test("the person's own uncommitted work is told apart, also after a restart", async () => {
  git("init", "-q"); commit();
  await edit({ "src/mine.js": "a\nMINE\nc\n", "src/old.js": "old, but mine\n" });
  await ws.readItem("doc-login", "agent"); // the agent starts here
  await edit({ "src/mine.js": "a\nMINE\nc\nagent\n" });
  await canvas();
  const check = async () => {
    const by = await files();
    assert.deepEqual([by["src/mine.js"].mixed, by["src/mine.js"].early, by["src/mine.js"].base], [true, false, "a\nMINE\nc\n"]);
    assert.deepEqual([by["src/old.js"].early, by["src/old.js"].base], [true, "old\n"]);
  };
  await check();
  await ws.stop(); await ws.start();
  await check();
  // Back to the committed text: the person's change is gone, and that must show.
  await edit({ "src/mine.js": "a\nb\nc\n" });
  assert.deepEqual([(await files())["src/mine.js"].base, (await files())["src/mine.js"].now], ["a\nMINE\nc\n", "a\nb\nc\n"]);
});

test("a commit by the agent does not hide its code, and a finished review starts anew", async () => {
  git("init", "-q"); commit();
  await ws.readItem("doc-login", "agent");
  await edit({ "src/login.js": "one\n2\nthree\n" });
  commit();
  await canvas();
  assert.deepEqual([(await code()).moved, (await files())["src/login.js"].base], [true, "one\ntwo\nthree\n"]);
  const all = (await ws.get("/api/review", { full: 1 })).proposal.changes.map((c) => ({ path: c.path, draftRev: c.draftRev, liveRev: c.liveRev, take: "draft" }));
  await edit({ "src/old.js": "seen in the first review\n" });
  await ws.send("POST", "/api/review/decide", { files: all, kept: [], rejected: [{ label: "Code needs work: src/login.js", path: "src/login.js", note: "Use 22" }] });
  assert.equal(await ws.read("src/login.js"), "one\n2\nthree\n", "the app never changes code");
  assert.equal((await ws.get("/api/review", {}, "agent")).decision.rejected[0].note, "Use 22");
  await edit({ "src/login.js": "one\n22\nthree\n" });
  await canvas();
  const by = await files();
  assert.equal(by["src/login.js"].base, "one\n2\nthree\n");
  assert.equal(by["src/old.js"].early, true);
});

test("line ends, moves and other projects' settings", async (t) => {
  git("init", "-q"); commit();
  await ws.readItem("doc-login", "agent");
  // Like Git for Windows: CR LF in the folder, LF in the commit.
  await edit({ "src/mine.js": "a\r\nb\r\nc\r\n", "src/old.js": null, "lib/moved.js": "old\n" });
  // A project can name programs to run in its own settings. Reading the code must not start them.
  const slashes = (p) => p.replaceAll("\\", "/"), sprung = path.join(ws.base, "sprung"), trap = path.join(ws.base, "trap.sh");
  await fs.writeFile(trap, `#!/bin/sh\necho x >> '${slashes(sprung)}'\ncat\n`, { mode: 0o755 });
  for (const key of ["core.fsmonitor", "diff.external", "filter.x.clean", "filter.x.smudge", "diff.x.textconv"]) git("config", key, slashes(trap));
  await ws.write(".git/info/attributes", "*.js filter=x diff=x\n");
  // Make sure that the trap works: ordinary Git commands do start it. Some sandboxes prevent that.
  spawnSync("git", ["diff"], { cwd: ws.root, input: "" });
  const works = await fs.rm(sprung).then(() => true, () => false);
  t.diagnostic(works ? "git diff springs the trap" : "git diff did not spring the trap here, so this part proves nothing");
  await canvas();
  const by = await files();
  assert.deepEqual(Object.keys(by), ["lib/moved.js"]);
  assert.deepEqual([by["lib/moved.js"].change, by["lib/moved.js"].from], ["moved", "src/old.js"]);
  await assert.rejects(fs.access(sprung));
});

test("a project without Git, or without a commit, says so", async () => {
  await canvas();
  assert.equal((await code()).state, "no_git");
  git("init", "-q");
  assert.equal((await code()).state, "no_commit");
});

test("a canvas in a folder of a larger project shows the code of that folder", async () => {
  const repo = ws.base;
  const run = (...args) => assert.equal(spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd: repo }).status, 0);
  await fs.writeFile(path.join(repo, ".gitignore"), "run/\nstate/\n*.tmp.js\n"); // outside the canvas folder, but it counts
  run("init", "-q"); run("add", "-A"); run("commit", "-qm", "x");
  await ws.readItem("doc-login", "agent");
  await edit({ "src/login.js": "one\n", "src/x.tmp.js": "x\n" });
  await canvas();
  assert.deepEqual(Object.keys(await files()), ["src/login.js"]);
});

test("the diff has line numbers, some lines around a change, and no false last line", () => {
  const old = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  const d = codeDiff(old, old.replace("line 2\n", "line two\n").replace("line 15\n", "").replaceAll("\n", "\r\n"));
  assert.deepEqual([d.added, d.removed, d.hunks.length], [1, 2, 2]);
  assert.deepEqual(d.hunks[0].map((l) => `${l.t} ${l.a} ${l.b}`), ["same 1 1", "del 2 null", "add null 2", "same 3 3", "same 4 4", "same 5 5"]);
  assert.deepEqual([d.hunks[1][0].a, d.hunks[1].at(-1).a, d.hunks[1].at(-1).b], [12, 18, 17]);
  const fresh = codeDiff(null, "a\n\nb\n"), gone = codeDiff("a\n", null);
  assert.deepEqual([fresh.added, fresh.removed, gone.added, gone.removed], [3, 0, 0, 1]);
  assert.deepEqual(codeDiff("", "").hunks, []);
});
