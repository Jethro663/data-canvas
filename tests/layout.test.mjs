/**
 * The one folder jdc/ (desktop/core/src/layout.rs): new projects keep everything
 * in it, older ones keep working, and moving an older one over loses nothing.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { codeOf, openWorkspace } from "./service.mjs";

const doc = (id, title, body = "") => `---\nid: ${id}\ntitle: ${title}\ntype: note\nstatus: draft\n---\n# ${title}\n\n${body}`;
const board = (id) => JSON.stringify({ formatVersion: 1, id, type: "board", title: id, nodes: [], edges: [] });
const MANIFEST = JSON.stringify({ formatVersion: 1, id: "ws-old", name: "Old", settings: {} });
const LAYOUT = "/api/workspace/layout";

/** Every file and its bytes, without .jdc. */
async function snapshot(root) {
  const out = {};
  for (const e of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
    const rel = path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join("/");
    if (e.isFile() && !rel.startsWith(".jdc/")) out[rel] = await fs.readFile(path.join(root, rel), "latin1");
  }
  return out;
}

/** An older project that also has its own docs, models and assets. */
const OLD = {
  "jdc.json": MANIFEST,
  "links.json": JSON.stringify({ formatVersion: 1, links: [{ id: "lnk-1", from: "doc-a", type: "documents", to: "board-a" }, { id: "lnk-2", from: "doc-hand", type: "tests", to: "doc-a" }] }),
  "AGENTS.md": "# Old — J-D-C design workspace\n\nMy own rule.\n\n| Path | What |\n| --- | --- |\n| `docs/*.md` | Documents. |\n| `links.json` | Links. |\n",
  "docs/a.md": doc("doc-a", "A", "[b](sub/b.md) [readme](../README.md#top) [code](../src/app.ts) ![shot](../assets/shot%201.png) ![logo](../assets/logo.png) [plain](plain.md) [[board-a]]\r\n"),
  "docs/sub/b.md": doc("doc-b", "B", "[a](../a.md) [board](../../boards/a.board.json) [out](../../../elsewhere.md)"),
  "docs/hand.md": "---\nid: doc-hand\n---\n# By hand",
  "docs/plain.md": "# The project's own\n\n[a](a.md)",
  "docs/site.md": "---\nid: intro\ntitle: Docusaurus\n---\n# Docusaurus",
  "boards/a.board.json": board("board-a"),
  "boards/broken.board.json": "{ not json",
  "models/user.py": "class User: pass\n",
  "models/m.erd.json": JSON.stringify({ formatVersion: 1, id: "erd-m", type: "erd", title: "M", entities: [], relationships: [] }),
  "assets/shot 1.png": "png", "assets/logo.png": "logo", "assets/a.svg": "<svg/>", "assets/other.png": "x",
  "timeline/2026-12-25-162714-first.md": "---\nid: tl-1\ntitle: First\ntype: timeline\nat: \"2026-12-25T16:27:14.000Z\"\nsource: note\nitems:\n  - doc-a\n---\n# First\n\n- [A](../docs/a.md)\n- [Readme](../README.md)\n",
  "src/app.ts": "import logo from '../assets/logo.png'\n",
  "README.md": "# Project\n\nSee [the plan](docs/a.md), [own](docs/plain.md).\n",
};

test("a new project has one folder, and AGENTS.md", async () => {
  const ws = await openWorkspace();
  try {
    assert.deepEqual((await fs.readdir(ws.root)).filter((n) => n !== ".jdc").sort(), ["AGENTS.md", "jdc"]);
    assert.match(await ws.read("AGENTS.md"), /\| `jdc\/docs\/\*\.md` \|/);
    await ws.write("src/a.ts", "export const a = 1");
    await ws.scan();
    const a = await ws.createItem({ type: "doc", title: "One" }), b = await ws.createItem({ type: "board", title: "Two" }), c = await ws.createItem({ type: "erd", title: "Three" });
    assert.deepEqual([a.path, b.path, c.path], ["jdc/docs/one.md", "jdc/boards/two.board.json", "jdc/models/three.erd.json"]);
    await ws.addLink({ from: a.id, type: "documents", to: b.id });
    await ws.changePins({ item: a.id, add: ["src/a.ts"] });
    const entry = await ws.send("POST", "/api/timeline", { title: "Chose", items: [a.id] });
    assert.match(entry.path, /^jdc\/timeline\//);
    assert.match(await ws.read(entry.path), /\[One\]\(\.\.\/docs\/one\.md\)/);
    assert.equal(await ws.read("jdc/links.json").then((t) => JSON.parse(t).links.length), 1);
    assert.deepEqual((await fs.readdir(ws.root)).filter((n) => n !== ".jdc").sort(), ["AGENTS.md", "jdc", "src"]);
    const { home, oldLayout, initialized } = await ws.get("/api/workspace");
    assert.deepEqual([home, oldLayout, initialized], ["jdc/", false, true]);
    assert.deepEqual(await ws.problems(), []);
    for (const p of ["jdc", "jdc/jdc.json", "jdc/links.json"]) {
      assert.equal(await codeOf(ws.move(p, "elsewhere")), "PERMISSION_DENIED");
      assert.equal(await codeOf(ws.send("DELETE", `/api/file?path=${p}&force=1`)), "PERMISSION_DENIED");
    }
  } finally { await ws.done(); }
});

test("an older project keeps its layout until it is moved", async () => {
  const ws = await openWorkspace({ files: { "jdc.json": MANIFEST, "links.json": OLD["links.json"], "docs/a.md": OLD["docs/a.md"] } });
  try {
    assert.equal((await ws.createItem({ type: "doc", title: "New" })).path, "docs/new.md");
    assert.equal(existsSync(ws.file("jdc")), false);
    const { home, oldLayout, name } = await ws.get("/api/workspace");
    assert.deepEqual([home, oldLayout, name], ["", true, "Old"]);
    assert.match(await ws.read("AGENTS.md"), /\| `docs\/\*\.md` \|/);
  } finally { await ws.done(); }
});

test("moving over takes what is J-D-C's, and nothing gets lost", async () => {
  const ws = await openWorkspace({ files: OLD, init: false });
  try {
    await fs.writeFile(path.join(ws.base, "elsewhere.md"), "# Outside the project");
    await ws.changePins({ item: "doc-a", add: ["src/app.ts"] });
    const first = await ws.readItem("doc-b");
    await ws.updateItem("doc-b", { content: `${first.content}\nmore`, ifRevision: first.rev });
    const gone = await ws.createItem({ type: "doc", title: "Gone" });
    await ws.deleteItem(gone.id);
    const before = await snapshot(ws.root), graph = await ws.graph(), problems = await ws.problems();

    assert.equal(await codeOf(ws.send("POST", LAYOUT, undefined, "agent")), "PERMISSION_DENIED");
    const plan = await ws.get(LAYOUT);
    assert.deepEqual(await snapshot(ws.root), before, "looking changes nothing");
    const { moved, edited, problems: failed } = await ws.send("POST", LAYOUT);
    assert.deepEqual([moved, failed], [plan.moves.length, []]);

    const after = await snapshot(ws.root);
    assert.deepEqual(Object.keys(after).filter((p) => !p.startsWith("jdc/")).sort(), ["AGENTS.md", "README.md", "assets/logo.png", "assets/other.png", "boards/broken.board.json", "docs/plain.md", "docs/site.md", "models/user.py", "src/app.ts"]);
    assert.deepEqual(plan.stays.map((s) => s.path), ["assets/logo.png", "assets/other.png", "boards/broken.board.json", "docs/plain.md", "docs/site.md", "models/user.py"]);
    assert.equal(Object.keys(after).length, Object.keys(before).length);
    assert.deepEqual(edited.filter((p) => !p.startsWith("jdc/")).sort(), [...plan.edits].sort());
    // Every file is there with its bytes, except where a link had to change.
    for (const { from, to } of plan.moves) if (!edited.includes(to)) assert.equal(after[to], before[from], to);
    assert.match(after["jdc/docs/a.md"], /\[b\]\(sub\/b\.md\) \[readme\]\(\.\.\/\.\.\/README\.md#top\) \[code\]\(\.\.\/\.\.\/src\/app\.ts\) !\[shot\]\(\.\.\/assets\/shot%201\.png\) !\[logo\]\(\.\.\/\.\.\/assets\/logo\.png\) \[plain\]\(\.\.\/\.\.\/docs\/plain\.md\) \[\[board-a\]\]\r\n$/);
    assert.match(after["jdc/docs/sub/b.md"], /\[a\]\(\.\.\/a\.md\) \[board\]\(\.\.\/\.\.\/boards\/a\.board\.json\) \[out\]\(\.\.\/\.\.\/\.\.\/\.\.\/elsewhere\.md\)/);
    assert.match(after["docs/plain.md"], /\[a\]\(\.\.\/jdc\/docs\/a\.md\)/);
    assert.match(after["README.md"], /\[the plan\]\(jdc\/docs\/a\.md\), \[own\]\(docs\/plain\.md\)/);
    assert.match(after["jdc/timeline/2026-12-25-162714-first.md"], /\[A\]\(\.\.\/docs\/a\.md\)\n- \[Readme\]\(\.\.\/\.\.\/README\.md\)/);
    assert.match(after["AGENTS.md"], /My own rule[^]*`jdc\/docs\/\*\.md` [^]*`jdc\/links\.json` /);

    // The same graph and problems as before, history, trash, pins, timeline.
    const shape = (g) => [g.nodes.map((n) => n.key).sort(), g.edges.map((e) => `${e.from} ${e.type} ${e.to}`).sort()];
    assert.deepEqual(shape(await ws.graph()), shape(graph));
    const messages = (list) => list.map((p) => p.message).sort();
    assert.deepEqual(messages(await ws.problems()), messages(problems));
    const [version] = (await ws.history("doc-b")).slice(-1);
    assert.equal((await ws.get("/api/items/doc-b/history", { version: version.version })).content, first.content);
    assert.equal((await ws.pins("doc-a")).files[0].state, "ok");
    assert.equal((await ws.timeline({ item: "doc-a" })).length, 1);
    await ws.restoreTrash((await ws.listTrash())[0].name);
    assert.equal((await ws.readItem(gone.id)).path, "jdc/docs/gone.md");

    const { home, oldLayout, name } = await ws.get("/api/workspace");
    assert.deepEqual([home, oldLayout, name], ["jdc/", false, "Old"]);
    // The same after a restart, and a second move finds nothing.
    await ws.scan();
    assert.equal((await ws.readItem("doc-a")).path, "jdc/docs/a.md");
    assert.equal(await codeOf(ws.send("POST", LAYOUT)), "INVALID_INPUT");
  } finally { await ws.done(); }
});

test("a move that was cut off half way can be finished", async () => {
  // As a crash leaves it: some files moved, no link corrected yet.
  const half = Object.fromEntries(Object.entries(OLD).map(([p, body]) => [["docs/a.md", "links.json", "timeline/2026-12-25-162714-first.md"].includes(p) ? `jdc/${p}` : p, body]));
  const ws = await openWorkspace({ files: half, init: false });
  try {
    assert.equal((await ws.get("/api/links")).length, 2, "the links are found in the new place");
    assert.equal((await ws.get("/api/workspace")).oldLayout, true);
    await ws.send("POST", LAYOUT);
    assert.match(await ws.read("jdc/docs/a.md"), /\]\(\.\.\/\.\.\/README\.md#top\)/);
    assert.match(await ws.read("README.md"), /\(jdc\/docs\/a\.md\)/);
    assert.equal((await ws.get("/api/workspace")).home, "jdc/");
    assert.equal((await ws.get("/api/links")).length, 2);
  } finally { await ws.done(); }
});

test("a move that fails says so, keeps every file, and works the next time", async () => {
  const ws = await openWorkspace({ files: { ...OLD, "jdc/docs": "a file where a folder must go" }, init: false });
  try {
    const before = await snapshot(ws.root);
    await assert.rejects(ws.send("POST", LAYOUT), /Moved \d+ of \d+ files, then stopped/);
    assert.equal(Object.keys(await snapshot(ws.root)).length, Object.keys(before).length);
    assert.equal((await ws.readItem("doc-a")).id, "doc-a");
    await fs.rm(ws.file("jdc/docs"));
    await ws.scan();
    await ws.send("POST", LAYOUT);
    assert.equal((await ws.readItem("doc-a")).path, "jdc/docs/a.md");
    assert.deepEqual((await ws.problems()).filter((p) => /Id "/.test(p.message)), []);
  } finally { await ws.done(); }
});

test("the move is refused while it could mix things up", async () => {
  const ws = await openWorkspace({ files: { ...OLD, "jdc/links.json": '{"formatVersion":1,"links":[]}' }, init: false, review: true });
  try {
    await assert.rejects(ws.get(LAYOUT), /both in the top folder and in jdc/);
    await fs.rm(ws.file("jdc/links.json"));
    await ws.scan();
    await ws.createItem({ type: "doc", title: "Held" }, "agent");
    await assert.rejects(ws.send("POST", LAYOUT), /waiting for review/);
    assert.equal(existsSync(ws.file("jdc/docs/a.md")), false);
  } finally { await ws.done(); }
  // A program or script called "jdc" is in the way: the project keeps the old layout.
  const taken = await openWorkspace({ files: { jdc: "#!/bin/sh\n" } });
  try {
    assert.equal((await taken.createItem({ type: "doc", title: "One" })).path, "docs/one.md");
    assert.equal((await taken.get("/api/workspace")).oldLayout, false);
    assert.equal(await taken.read("jdc"), "#!/bin/sh\n");
  } finally { await taken.done(); }
});
