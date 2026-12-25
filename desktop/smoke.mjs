/**
 * Smoke test for a packaged desktop app: does it open, show the workspace, and
 * answer the `jdc` command it installs?
 *
 * Usage:  node desktop/smoke.mjs <path to the app's executable> [screenshot.png]
 *
 * It copies the sample workspace to a temporary folder (with a space and an
 * accented letter in its name, which is where paths usually break), starts the
 * app on it with separate app data, and looks at the window through Chromium's
 * debugging port. Needs Node 22+ (built-in WebSocket). On Linux without a
 * screen, run it under xvfb-run. Set JDC_SMOKE_ARGS="--no-sandbox" when running
 * as root or where the system blocks Chromium's sandbox.
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [exe, screenshot] = process.argv.slice(2);
assert(exe && existsSync(exe), "Pass the path of the packaged executable.");
const DEBUG_PORT = 9339;
const windows = process.platform === "win32";
const temp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "jdc smoke é-")));
const workspace = path.join(temp, "workspace");
const data = path.join(temp, "data");
const netLog = path.join(temp, "network.json"); // Chromium writes every request here
// Not cpSync: on Windows it can write to a wrong folder when the path has accents.
await cp(fileURLToPath(new URL("../examples/sample-design", import.meta.url)), workspace, { recursive: true });
assert(existsSync(path.join(workspace, "jdc.json")), `The sample was not copied to ${workspace}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn) {
  let last;
  for (const end = Date.now() + 60_000; Date.now() < end; await sleep(300)) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
  }
  throw new Error(`Timed out waiting for ${what}. ${last?.message ?? ""}`);
}

const env = { ...process.env, JDC_DESKTOP_DATA: data, JDC_RUNTIME_DIR: path.join(temp, "runtime") };
delete env.ELECTRON_RUN_AS_NODE;
const app = spawn(exe, [...(process.env.JDC_SMOKE_ARGS || "").split(" ").filter(Boolean), `--remote-debugging-port=${DEBUG_PORT}`, `--log-net-log=${netLog}`, workspace], { env, stdio: "inherit" });
const exited = new Promise((r) => app.on("exit", r));

function jdc(...args) {
  const file = path.join(data, "bin", windows ? "jdc.cmd" : "jdc");
  // PATH without Node: the command must work on a computer that has none.
  const clean = { ...env, PATH: windows ? `${process.env.SystemRoot}\\System32` : "/usr/bin:/bin" };
  return JSON.parse(windows ? execFileSync(`"${file}" ${args.join(" ")}`, { env: clean, shell: true }) : execFileSync(file, args, { env: clean }));
}

try {
  const page = await until("the window", async () => (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()).find((t) => t.type === "page" && t.url.startsWith("http://127.0.0.1")));
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const waiting = new Map();
  socket.onmessage = (m) => { const r = JSON.parse(m.data); waiting.get(r.id)?.(r.result); };
  const cdp = (method, params = {}) => new Promise((resolve) => { waiting.set(++id, resolve); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => (await cdp("Runtime.evaluate", { expression, returnByValue: true })).result.value;

  await until("the file explorer", () => evaluate("!!document.querySelector('.sidebar') && document.querySelector('.sidebar').innerText.includes('docs')"));
  console.log("ok  window shows the sample workspace");

  const status = jdc("status");
  assert.equal(path.resolve(status.workspace.root), workspace);
  assert(status.cli.includes(data.replaceAll("\\", windows ? "/" : "\\")), "the app must advertise the jdc command it installed");
  console.log("ok  jdc works without Node.js on the PATH");

  const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
  if (windows && existsSync(gitBash)) {
    const out = execFileSync(gitBash, [path.join(data, "bin", "jdc").replaceAll("\\", "/"), "search", "sign in"], { env });
    assert(JSON.parse(out).length > 0);
    console.log("ok  jdc works in Git Bash");
  }

  const made = jdc("item", "create", "--type", "doc", "--title", "SmokeTest");
  await until("the new document in the window", () => evaluate("document.body.innerText.includes('SmokeTest')"));
  assert(existsSync(path.join(workspace, made.path)));
  console.log("ok  a document made with jdc appears in the window and on disk");

  if (screenshot) writeFileSync(screenshot, Buffer.from((await cdp("Page.captureScreenshot")).data, "base64"));

  cdp("Page.close"); // same as closing the window; the reply may never come
  if (process.platform === "darwin") await sleep(2000).then(() => app.kill("SIGTERM")); // macOS apps outlive their window
  const code = await Promise.race([exited, sleep(20_000).then(() => "still running")]);
  assert.equal(code, 0, `the app should quit cleanly, got: ${code}`);
  assert(!existsSync(path.join(temp, "runtime", "runtime.json")), "the runtime file should be gone after quitting");
  assert(JSON.parse(readFileSync(path.join(data, "state.json"), "utf8")).recent.includes(workspace));
  console.log("ok  quits cleanly and remembers the workspace");

  // "Localhost only" is a promise in the README. Chromium has habits of its own.
  const urls = readFileSync(netLog, "utf8").match(/(https?|wss?):\/\/[^"\s\\;]+/g) ?? [];
  assert(urls.some((u) => u.includes("127.0.0.1")), "the network log should list the app's own requests");
  assert.deepEqual([...new Set(urls.filter((u) => new URL(u).hostname !== "127.0.0.1"))], [], "the app contacted another computer");
  console.log("ok  no network requests beyond this computer");
} finally {
  app.kill();
}
