/** "Build this" on a box of a board (desktop/core/src/build.rs), with stand-ins for Claude Code and Codex. */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { openWorkspace, until, codeOf } from "./service.mjs";

let ws, agents;
const windows = process.platform === "win32";
const git = (...args) => assert.equal(spawnSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd: ws.root }).status, 0);

/**
 * A program that answers like the real ones, and in a build does what AGENT_PLAY in
 * the file "play.mjs" says. It keeps what it was given in "seen.json".
 */
const STAND_IN = `
import fs from "node:fs"; import path from "node:path"; import { fileURLToPath, pathToFileURL } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url)), args = process.argv.slice(2), who = path.basename(fileURLToPath(import.meta.url), ".mjs");
if (args[0] === "--version") { console.log(fs.existsSync(path.join(here, "old")) ? "0.0.9" : who === "claude" ? "2.1.358 (Claude Code)" : "codex-cli 0.180.0"); process.exit(0); }
if (args[1] === "status") process.exit(fs.existsSync(path.join(here, "signed-out")) ? 1 : 0);
let task = ""; for await (const d of process.stdin) task += d;
fs.writeFileSync(path.join(here, "seen.json"), JSON.stringify({ args, task, cwd: process.cwd(), env: Object.keys(process.env) }));
const say = (m) => console.log(JSON.stringify(m));
const { default: play } = await import(pathToFileURL(path.join(here, "play.mjs")));
await play({ say, write: (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); }, args });
`;
async function standIn(name) {
  await fs.writeFile(path.join(agents, `${name}.mjs`), STAND_IN);
  const file = path.join(agents, windows ? `${name}.cmd` : name);
  await fs.writeFile(file, windows ? `@"${process.execPath}" "%~dp0${name}.mjs" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/${name}.mjs" "$@"\n`, { mode: 0o755 });
  return file;
}
const play = (body) => fs.writeFile(path.join(agents, "play.mjs"), `export default async ({ say, write, args }) => {\n${body}\n}`);
const seen = async () => JSON.parse(await fs.readFile(path.join(agents, "seen.json"), "utf8"));
const plan = (box = "n-api", actor) => ws.send("POST", "/api/build/plan", { board: "board-app", box }, actor);
const start = (p, more = {}, actor) => ws.send("POST", "/api/build/start", { plan: p.plan, agent: "claude", ...more }, actor);
const build = () => ws.get("/api/build");
const ended = () => until(async () => { const b = await build(); return ["done", "failed", "stopped"].includes(b?.state) && b; }, "the build to end", 20000);
const DONE = `say({ type: "result", subtype: "success", is_error: false, result: "Built the API. Not tested.", permission_denials: [] });`;

const BOARD = {
  formatVersion: 1, id: "board-app", type: "board", title: "App",
  nodes: [
    { id: "n-server", kind: "group", label: "Server", x: 0, y: 0, width: 400, height: 300 },
    { id: "n-api", kind: "service", label: "Orders API", text: "Takes orders, token=sk_live_a1B2c3D4e5F6g7H8", x: 20, y: 40, width: 160, height: 80, parent: "n-server" },
    { id: "n-db", kind: "database", label: "Orders DB", text: "MySQL", x: 600, y: 40 },
    { id: "n-far", kind: "service", label: "Unrelated thing", x: 3000, y: 3000 },
    { id: "n-note", kind: "note", label: "Never delete an order", x: 200, y: 60, width: 100, height: 60 },
    { id: "n-login", kind: "doc", label: "", ref: "doc-login", x: 600, y: 400 },
  ],
  edges: [{ id: "e1", from: "n-api", to: "n-db", label: "saves" }],
};

beforeEach(async () => {
  ws = await openWorkspace({ review: true, files: { "src/db.js": "export const db = 1\n", ".gitignore": ".jdc/\ndist/\n" } });
  agents = path.join(ws.base, "agents");
  await fs.mkdir(agents);
  await ws.stop();
  Object.assign(ws.env, { JDC_CLAUDE: await standIn("claude"), JDC_CODEX: await standIn("codex") });
  await ws.start();
  await ws.writeRaw("jdc/boards/app.board.json", JSON.stringify(BOARD));
  await ws.createItem({ type: "doc", title: "Login", id: "doc-login" });
  await ws.changePins({ item: "board-app", box: "n-db", add: ["src/db.js"] });
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "x");
});
afterEach(() => ws.done());

test("shows the task, the folder and the command before anything runs", async () => {
  const p = await plan();
  assert.deepEqual([p.label, p.folder, p.git, p.review, p.blocked], ["Orders API", ws.root, true, true, null]);
  for (const part of ["Takes orders", "Server (group)", "Orders API -> Orders DB [saves]", "Its code: src/db.js", "Never delete an order"]) assert.ok(p.prompt.includes(part), part);
  assert.ok(!p.prompt.slice(0, p.prompt.indexOf("# Pack")).includes("Unrelated thing"));
  assert.ok(!p.prompt.includes("sk_live_"), "secrets stay here");
  const [claude, codex] = p.agents;
  assert.deepEqual([claude.problem, codex.problem], [undefined, undefined]);
  assert.match(claude.command, /--permission-mode acceptEdits/);
  assert.match(codex.command, /--sandbox workspace-write/);
  await assert.rejects(seen(), "nothing ran");
  assert.equal(await build(), null);
});

test("pins the new files to the box and leaves the result in Review", async () => {
  await play(`
    say({ type: "system", subtype: "init", session_id: "abc" });
    say({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "Starting." }, { type: "tool_use", name: "Write", input: { file_path: process.cwd() + "/src/orders.js" } }] } });
    write("src/orders.js", "export const orders = []\\n"); write("src/orders.test.js", "test\\n"); write("src/db.js", "export const db = 2\\n");
    write("dist/out.js", "ignored\\n"); write("package-lock.json", "{}\\n"); write(".env", "KEY=1\\n");
    say({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "npm test" } }] } });
    say({ type: "system", subtype: "permission_denied", tool_name: "Bash", tool_use_id: "t2" }); // names the step only by its id
    say({ type: "result", subtype: "success", is_error: false, result: "Built the API. Not tested.", permission_denials: [{ tool_name: "Bash", tool_input: { command: "npm test" } }] });`);
  await start(await plan(), { extra: "Use plain Node." });
  const b = await ended();
  assert.equal(b.state, "done", JSON.stringify(b));
  assert.deepEqual([b.resume, b.agent, b.result.review], ["claude --resume abc", "Claude Code", true]);
  assert.deepEqual(b.log.map((l) => [l.kind, l.text]).slice(0, 5), [["say", "Starting."], ["do", "Write src/orders.js"], ["do", "Run npm test"], ["no", "Run npm test"]]);
  assert.deepEqual(b.result.pinned, ["src/orders.js", "src/orders.test.js"]);
  assert.deepEqual(b.result.changed, ["src/db.js"]);
  assert.ok(!b.result.new.includes("dist/out.js"));

  const { args, task, cwd } = await seen();
  assert.equal(await fs.realpath(cwd), ws.root);
  assert.ok(task.endsWith("Use plain Node.\n") && !args.some((a) => a.includes("Orders")));
  assert.ok(args.includes("--strict-mcp-config") && !args.join().match(/bypass|danger|skip/));

  assert.deepEqual((await ws.pins("board-app")).files.map((f) => f.path), ["src/db.js"], "the real pins wait for the person");
  const { proposal } = await ws.get("/api/review", { full: 1 });
  assert.deepEqual([proposal.status, proposal.title, proposal.agent, proposal.message, proposal.risks], ["ready", "Build: Orders API", "Claude Code", "Built the API. Not tested.", "Not allowed, so not done: Run npm test"]);
  assert.deepEqual(proposal.code.files.filter((f) => f.items.length).map((f) => f.path), ["src/db.js", "src/orders.js", "src/orders.test.js"]);
  await ws.send("POST", "/api/review/decide", { files: proposal.changes.map((c) => ({ path: c.path, draftRev: c.draftRev, liveRev: c.liveRev, take: "draft" })), kept: [], rejected: [] });
  const pins = (await ws.pins("board-app")).files;
  assert.deepEqual(pins.map((f) => [f.path, f.boxLabel]), [["src/db.js", "Orders DB"], ["src/orders.js", "Orders API"], ["src/orders.test.js", "Orders API"]]);
});

test("nobody but the person can start one, and only what was shown", async () => {
  await play(DONE);
  const p = await plan();
  for (const [method, route] of [["POST", "plan"], ["POST", "start"], ["POST", "stop"], ["GET", ""]]) assert.equal(await codeOf(ws.send(method, `/api/build${route && `/${route}`}`, method === "POST" ? { board: "board-app", box: "n-api", plan: p.plan, agent: "claude" } : undefined, "agent")), "PERMISSION_DENIED", route);
  const raw = (headers, token = ws.tokens.ui) => fetch(`${ws.url}/api/build/start`, { method: "POST", headers: { ...(token && { "X-JDC-Token": token }), ...headers }, body: JSON.stringify({ plan: p.plan, agent: "claude" }) }).then((r) => r.status);
  assert.equal(await raw({ Origin: "https://example.com" }), 403, "a web page");
  assert.equal(await raw({}, ""), 403, "no token");
  assert.equal((await fetch(`${ws.url}/api/session`, { headers: { "Sec-Fetch-Site": "cross-site" } })).status, 403);
  await assert.rejects(seen(), "nothing ran");
  // A request cannot name a program, and a plan works once.
  assert.equal(await codeOf(start({ plan: "made-up" })), "NOT_NOW");
  assert.equal(await codeOf(start(await plan(), { agent: "/bin/sh" })), "INVALID_INPUT");
  const again = await plan();
  await start(again);
  await ended();
  assert.equal(await codeOf(start(again)), "NOT_NOW");
});

test("stops when asked, says so, and shows what was written until then", async () => {
  await play(`write("src/half.js", "half\\n"); say({ type: "assistant", message: { content: [{ type: "text", text: "Working" }] } }); await new Promise((r) => setTimeout(r, 60000));`);
  await start(await plan());
  await until(async () => (await build()).log.length, "the first step");
  assert.equal(await codeOf(start(await plan())), "NOT_NOW", "one at a time");
  assert.equal(await codeOf(ws.scan()), "NOT_NOW", "the folder stays open");
  await ws.send("POST", "/api/build/stop", {});
  const b = await ended();
  assert.deepEqual([b.state, b.result.new, b.result.review], ["stopped", ["src/half.js"], true]);
  assert.match((await ws.get("/api/review")).proposal.message, /^You stopped this build/);
  // The next one has to wait until the person has decided.
  assert.match((await plan()).blocked, /waiting in Review/);
});

test("ends with the app", { skip: windows && "a test cannot close a program properly on Windows" }, async () => {
  await play(`write("pid.txt", String(process.pid)); await new Promise((r) => setTimeout(r, 60000));`);
  await start(await plan());
  const pid = Number(await until(() => ws.read("pid.txt").catch(() => ""), "the agent"));
  await ws.stop();
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, "the agent to end");
  await ws.start();
});

test("says plainly why an agent cannot be used", async () => {
  await fs.writeFile(path.join(agents, "signed-out"), "");
  assert.match((await plan()).agents[0].problem, /not signed in.*claude auth login/);
  await fs.writeFile(path.join(agents, "old"), "");
  assert.match((await plan()).agents[0].problem, /too old/);
  await fs.rm(ws.env.JDC_CLAUDE);
  const [claude] = (await plan()).agents;
  assert.deepEqual([claude.found, /not installed/.test(claude.problem)], [false, true]);
  await ws.send("POST", "/api/access", { enabled: false });
  assert.match((await plan()).blocked, /Agent access is off/);
});

test("an error of the agent is shown, not hidden", async () => {
  await play(`say({ type: "result", subtype: "success", is_error: true, result: "You've hit your session limit" }); process.exitCode = 1;`);
  await start(await plan());
  const b = await ended();
  assert.deepEqual([b.state, b.result.message, b.result.review], ["failed", "You've hit your session limit", false]);
});

test("the project's own agent settings are left out unless the person ticks them", async () => {
  await ws.write(".claude/settings.json", "{}");
  await play(DONE);
  const p = await plan();
  assert.deepEqual(p.agents[0].projectSettings, [".claude/settings.json"]);
  await start(p); await ended();
  assert.ok((await seen()).args.includes("--setting-sources"));
  await start(await plan(), { projectSettings: true }); await ended();
  assert.ok(!(await seen()).args.includes("--setting-sources"));
});

test("Codex: its events, and a box that stands for a document", async () => {
  await play(`
    say({ type: "thread.started", thread_id: "t1" });
    say({ type: "item.started", item: { type: "command_execution", command: "ls", status: "in_progress" } });
    write("src/login.js", "x\\n");
    say({ type: "item.completed", item: { type: "file_change", status: "completed", changes: [{ path: process.cwd() + "/src/login.js", kind: "add" }] } });
    say({ type: "item.completed", item: { type: "agent_message", text: "Login is built." } }); say({ type: "turn.completed" });`);
  await start(await plan("n-login"), { agent: "codex" });
  const b = await ended();
  assert.deepEqual([b.state, b.agent, b.resume, b.result.message], ["done", "Codex", "codex resume t1", "Login is built."]);
  assert.deepEqual(b.log.map((l) => l.text), ["Run ls", "Write src/login.js", "Login is built."]);
  assert.deepEqual((await ws.get("/api/pins", { item: "doc-login" }, "agent")).files.map((f) => f.path), ["src/login.js"]);
});

test("the same file can be pinned to two boxes, and each pin is taken off alone", async () => {
  const change = (body) => ws.changePins({ item: "board-app", ...body });
  await change({ box: "n-api", add: ["src/db.js"] });
  await change({ add: ["src/db.js"] });
  assert.deepEqual((await ws.pins("board-app")).files.map((f) => f.box), ["n-db", "n-api", undefined]);
  await change({ remove: ["src/db.js"] });
  assert.deepEqual((await change({ box: "n-db", remove: ["src/db.js"] })).files.map((f) => f.box), ["n-api"]);
  assert.equal(await codeOf(change({ box: "n-gone", add: ["src/db.js"] })), "NOT_FOUND");
});
