/** `jdc mcp`: the canvas as MCP tools (desktop/core/src/mcp.rs), driven the way a client does it. */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { openWorkspace } from "./service.mjs";

const NEW = "2026-07-28";
const META = {
  "io.modelcontextprotocol/protocolVersion": NEW,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "claude-code", version: "1" },
};
let ws, clients;
beforeEach(async () => { clients = []; ws = await openWorkspace({ review: true }); });
afterEach(async () => { for (const c of clients) c.child.kill(); await ws.done(); });

/** Titles of the items, without the AGENTS.md that every project has. */
const titles = (items) => items.filter((i) => i.path !== "AGENTS.md").map((i) => i.title);

/** Start `jdc mcp` as a client does. `ask` sends a request; `use` calls a tool and gives its answer. */
function connect({ cwd = ws.root, env = {} } = {}) {
  const child = spawn(ws.program, ["mcp"], { cwd, env: { ...ws.env, CLAUDE_PROJECT_DIR: "", ...env }, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map(), stray = [];
  let last = 0;
  createInterface({ input: child.stdout }).on("line", (l) => {
    const m = JSON.parse(l);
    if (waiting.has(m.id)) waiting.get(m.id)(m); else stray.push(m);
    waiting.delete(m.id);
  });
  const write = (text) => child.stdin.write(`${text}\n`);
  const ask = (method, params = { _meta: META }, id = ++last) => new Promise((r) => { waiting.set(id, r); write(JSON.stringify({ jsonrpc: "2.0", id, method, params })); });
  const use = async (name, args, meta = META) => {
    const { result, error } = await ask("tools/call", { name, arguments: args, ...(meta && { _meta: meta }) });
    assert.equal(error, undefined, JSON.stringify(error));
    const [{ text }] = result.content;
    let value = text;
    try { value = JSON.parse(text); } catch { /* Markdown */ }
    return result.isError ? { failed: value.error } : value;
  };
  const client = { child, ask, use, write, stray };
  clients.push(client);
  return client;
}

test("a client of the current version needs no handshake", async () => {
  const c = connect();
  const { result } = await c.ask("server/discover");
  assert.deepEqual([result.resultType, result.supportedVersions, result.cacheScope], ["complete", [NEW], "public"]);
  assert.equal(result._meta["io.modelcontextprotocol/serverInfo"].name, "data-canvas");
  const list = (await c.ask("tools/list")).result;
  assert.ok(list.ttlMs > 0);
  assert.equal(list.tools.length, 18);
  assert.equal((await c.use("project_status")).project, "Test");
  const wrong = await c.ask("tools/list", { _meta: { ...META, "io.modelcontextprotocol/protocolVersion": "2099-01-01" } });
  assert.deepEqual([wrong.error.code, wrong.error.data.supported], [-32022, [NEW]]);
  assert.equal((await c.ask("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": NEW } })).error.code, -32602);
  assert.equal((await c.ask("ping")).error.code, -32601);
});

test("an older client starts with initialize", async () => {
  const c = connect();
  const hello = (v) => c.ask("initialize", { protocolVersion: v, capabilities: {}, clientInfo: { name: "old", version: "1" } });
  assert.ok((await c.ask("server/discover", {})).error, "this answer tells it to use initialize");
  assert.equal((await hello("2025-06-18")).result.protocolVersion, "2025-06-18");
  assert.equal((await hello("1999-01-01")).result.protocolVersion, "2025-11-25");
  c.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
  assert.deepEqual((await c.ask("ping", {})).result, {});
  const { result } = await c.ask("tools/list", {});
  assert.deepEqual(Object.keys(result), ["tools"]);
  assert.equal((await c.use("project_status", undefined, null)).project, "Test");
  assert.deepEqual(c.stray, [], "a notification gets no answer");
});

test("broken messages get an error and do not stop the server", async () => {
  const c = connect();
  c.write("{ nope");
  c.write("");
  c.write('{"jsonrpc":"2.0","id":null,"method":"tools/list"}');
  assert.equal((await c.ask("tools/call", { name: "rm_rf", _meta: META })).error.code, -32602);
  assert.deepEqual(c.stray.map((m) => m.error.code), [-32700, -32600]);
  assert.match((await c.use("read_item", {})).failed.message, /item: is required/);
  assert.match((await c.use("list_items", { type: "poem", colour: 1 })).failed.message, /doc, board, erd.*colour: is not an argument/);
});

test("changes are held, submitted with reasons, and decided by the person", async () => {
  const c = connect();
  const doc = await c.use("create_item", { type: "doc", title: "Login", kind: "requirement", content: "# Login\n" });
  assert.match(doc.review, /submit_work/);
  const board = await c.use("create_item", { type: "board", title: "Auth", data: { nodes: [{ kind: "service", label: "API", x: 0, y: 0 }] } });
  const [api] = board.data.nodes;
  const edit = await c.use("edit_diagram", { item: board.id, if_revision: board.rev, ops: [
    { op: "add", collection: "nodes", value: { id: "db", kind: "database", label: "DB", x: 300, y: 0 } },
    { op: "add", collection: "edges", value: { from: api.id, to: "db" } },
  ] });
  assert.deepEqual([edit.created.length, edit.data, typeof edit.review], [2, undefined, "string"]);
  assert.equal((await c.use("edit_diagram", { item: board.id, if_revision: board.rev, ops: [{ op: "set", key: "title", value: "X" }] })).failed.code, "REVISION_CONFLICT");
  const text = await c.use("update_item", { item: doc.id, if_revision: doc.rev, content: "# Login\n\nWith a password.\n", status: "proposed", tags: null });
  assert.notEqual(text.rev, doc.rev);
  assert.match((await c.use("link_items", { from: board.id, type: "implements", to: doc.id })).review, /submit_work/);
  const read = await c.use("read_item", { item: doc.id });
  assert.match(read.content, /password/);
  assert.deepEqual([read.status, read.links.incoming.length, read.body], ["proposed", 1, undefined]);
  assert.deepEqual(titles(await ws.listItems()), [], "the person's files are as they were");

  assert.equal((await c.use("submit_work", { title: "Login", why: "People need to sign in." })).proposal.status, "ready");
  const { proposal } = await ws.get("/api/review");
  assert.deepEqual([proposal.agent, proposal.why], ["Claude Code", "People need to sign in."]);
  // Waiting holds up nothing else, and ends when the person decides.
  const waiting = c.use("review_status", { wait_seconds: 30 });
  assert.equal((await c.use("project_status")).held.status, "ready");
  await ws.send("POST", "/api/review/send-back", { note: "Name the database." });
  const answer = await waiting;
  assert.deepEqual([answer.proposal.status, answer.decision.note], ["sent_back", "Name the database."]);
});

test("a cancelled wait ends without an answer", async () => {
  const c = connect();
  await c.use("create_item", { type: "doc", title: "A" });
  await c.use("submit_work", { title: "A", why: "B" });
  let answered = false;
  c.ask("tools/call", { name: "review_status", arguments: { wait_seconds: 40 }, _meta: META }, "wait").then(() => { answered = true; });
  c.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "wait" } }));
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(answered, false);
  const ended = new Promise((r) => c.child.once("exit", r));
  c.child.stdin.end();
  assert.equal(await ended, 0, "it stops when the client closes the input");
});

test("while review is off, changes count at once and the work gets a timeline entry", async () => {
  await ws.send("POST", "/api/review/mode", { enabled: false });
  const c = connect();
  const doc = await c.use("create_item", { type: "doc", title: "Plan" });
  assert.equal(doc.review, undefined);
  assert.deepEqual(titles(await ws.listItems()), ["Plan"]);
  assert.ok((await c.use("submit_work", { title: "Plan", why: "To start.", items: [doc.id] })).timeline.id);
  assert.match(JSON.stringify(await c.use("read_timeline", { item: doc.id })), /To start/);
  assert.equal((await c.use("delete_item", { item: doc.id, if_revision: "old" })).failed.code, "REVISION_CONFLICT");
  assert.ok((await c.use("delete_item", { item: doc.id, if_revision: doc.rev })).trashed);
});

test("code: pins, stale marks, impact and context", async () => {
  await ws.write("src/login.js", "export function login() {}\n");
  await ws.scan();
  const c = connect();
  const doc = await c.use("create_item", { type: "doc", title: "Login" });
  await c.use("pin_code", { item: doc.id, add: ["src/login.js"] });
  assert.match(await c.use("get_context", { item: doc.id }), /export function login/);
  assert.match(JSON.stringify(await c.use("check_impact", { item: "src/login.js" })), new RegExp(doc.id));
  const all = await c.use("check_project");
  assert.deepEqual([all.problems, all.stale, typeof all.requirements], [[], [], "object"]);
  const narrowed = await c.use("pin_code", { item: doc.id, move: { from: "src/login.js", to: "src/login.js @ login" } });
  assert.deepEqual([narrowed.files[0].part, narrowed.stale], ["login", false]);
  assert.equal((await c.use("pin_code", { item: doc.id })).failed.code, "INVALID_INPUT");
  await ws.writeRaw("jdc/boards/b.board.json", JSON.stringify({ formatVersion: 1, id: "board-b", type: "board", title: "B", nodes: [{ id: "n1", kind: "service", label: "Login", x: 0, y: 0 }], edges: [] }));
  await ws.scan();
  assert.equal((await c.use("pin_code", { item: "board-b", box: "n1", add: ["src/login.js"] })).files[0].boxLabel, "Login");
  assert.ok((await c.use("search", { query: "login" })).length);
  assert.equal((await c.use("get_schema", { type: "board" })).type, "object");
});

test("agent access off, another project open, or the app closed: a clear refusal", async () => {
  const other = path.join(ws.base, "other");
  await fs.mkdir(path.join(other, "jdc"), { recursive: true });
  await fs.mkdir(path.join(other, "src"));
  await fs.writeFile(path.join(other, "jdc/jdc.json"), "{}");
  const lost = connect({ cwd: path.join(other, "src") });
  assert.match((await lost.use("project_status")).warning, /another project/);
  assert.equal((await lost.use("create_item", { type: "doc", title: "A" })).failed.code, "WRONG_PROJECT");
  assert.deepEqual(titles(await connect({ cwd: ws.base }).use("list_items")), [], "a folder that is no project may use any canvas");
  const c = connect({ cwd: other, env: { CLAUDE_PROJECT_DIR: ws.root } });
  assert.deepEqual(titles(await c.use("list_items")), [], "Claude Code says which project it is in");

  await ws.send("POST", "/api/access", { enabled: false });
  assert.equal((await c.use("list_items")).failed.code, "ACCESS_DISABLED");
  await ws.stop();
  assert.equal((await c.use("project_status")).failed.code, "APP_UNAVAILABLE");
  await ws.start();
  await ws.send("POST", "/api/access", { enabled: true });
  assert.deepEqual(titles(await c.use("list_items")), [], "it finds the app again after a restart");
});
