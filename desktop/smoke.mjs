/**
 * Test of the finished desktop app: does the installed program open a window,
 * show the workspace, and do what a person needs of it?
 *
 * Usage:  node desktop/smoke.mjs <path to the app's executable> [screenshot.png]
 *
 * It copies the sample workspace to a temporary folder (with a space and an
 * accented letter in its name, which is where paths usually break) and starts
 * the app on it with separate app data. Close other copies of the app first.
 * How it looks into the window depends on the system's browser engine:
 *   Linux    WebKitWebDriver (package webkit2gtk-driver); needs a screen, so
 *            run it under xvfb-run on a server
 *   Windows  WebView2's debugging port 9339, which must be switched on first by
 *            the policy in desktop.yml; needs Node 22+ (built-in WebSocket)
 *   macOS    nothing can drive WKWebView, so only the checks from outside run
 */
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { cp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const [exe, screenshot] = process.argv.slice(2);
assert(exe && existsSync(exe), "Pass the path of the app's executable.");
const { platform } = process;
const windows = platform === "win32";
const temp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "jdc smoke é-")));
const workspace = path.join(temp, "workspace");
const data = path.join(temp, "data");
const runtime = path.join(temp, "runtime", "runtime.json");
// Not cpSync: on Windows it can write to a wrong folder when the path has accents.
for (const name of ["workspace", "second"]) await cp(path.join(import.meta.dirname, "../examples/sample-design"), path.join(temp, name), { recursive: true });
assert(existsSync(path.join(workspace, "jdc.json")), `The sample was not copied to ${workspace}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 60_000) {
  let last;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
  }
  throw new Error(`Timed out waiting for ${what}. ${last?.message ?? ""}`);
}
const step = (text) => console.log(`ok  ${text}`);

const env = { ...process.env, JDC_DESKTOP_DATA: data, JDC_RUNTIME_DIR: path.dirname(runtime) };
let page; // { evaluate(js), screenshot() }: a look into the window
let child;

if (platform === "linux") {
  // The driver starts the app itself. Downloads go to a folder of our own.
  mkdirSync(path.join(temp, "config"));
  mkdirSync(path.join(temp, "Downloads"));
  writeFileSync(path.join(temp, "config/user-dirs.dirs"), `XDG_DOWNLOAD_DIR="${temp}/Downloads"\n`);
  child = spawn("WebKitWebDriver", ["--port=4460"], { env: { ...env, XDG_CONFIG_HOME: path.join(temp, "config"), TAURI_AUTOMATION: "true", TAURI_WEBVIEW_AUTOMATION: "true" }, stdio: "inherit" });
  const wd = async (method, route, body) => {
    const r = await (await fetch(`http://127.0.0.1:4460${route}`, { method, body: body && JSON.stringify(body) })).json();
    if (r.value?.error) throw new Error(`${r.value.error}: ${r.value.message}`);
    return r.value;
  };
  await until("WebKitWebDriver", () => wd("GET", "/status"));
  const { sessionId } = await wd("POST", "/session", { capabilities: { alwaysMatch: { "webkitgtk:browserOptions": { binary: path.resolve(exe), args: [workspace] } } } });
  page = {
    evaluate: (js) => wd("POST", `/session/${sessionId}/execute/sync`, { script: `return (${js})`, args: [] }),
    screenshot: () => wd("GET", `/session/${sessionId}/screenshot`),
  };
} else {
  child = spawn(exe, [workspace], { env, stdio: "inherit" });
}
/** Windows: attach to WebView2's debugging port. */
async function attach() {
  const target = await until("the window", async () => (await (await fetch("http://127.0.0.1:9339/json/list")).json()).find((t) => t.type === "page" && t.url.startsWith("http://127.0.0.1")));
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const waiting = new Map();
  socket.onmessage = (m) => { const r = JSON.parse(m.data); waiting.get(r.id)?.(r.result); };
  const cdp = (method, params = {}) => new Promise((resolve) => { waiting.set(++id, resolve); socket.send(JSON.stringify({ id, method, params })); });
  page = {
    plain: async (expression) => (await cdp("Runtime.evaluate", { expression, returnByValue: true, userGesture: false })).result.value,
    mouse: async (x, y) => { for (const type of ["mousePressed", "mouseReleased"]) await cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }); },
    evaluate: async (expression) => { const r = await cdp("Runtime.evaluate", { expression, returnByValue: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description); return r.result.value; },
    screenshot: async () => (await cdp("Page.captureScreenshot")).data,
  };
}

const cli = path.join(data, "bin", windows ? "jdc.exe" : "jdc");
// PATH without Node: the command must work on a computer that has none.
const clean = { ...env, PATH: windows ? `${process.env.SystemRoot}\\System32` : "/usr/bin:/bin" };
const jdc = (...args) => JSON.parse(execFileSync(cli, args, { env: clean }));
const shows = (text) => until(`"${text}" in the window`, () => page.evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`), 20_000);
const click = (selector, text = "") => until(`a click on ${selector} ${text}`, () => page.evaluate(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.innerText.includes(${JSON.stringify(text)})); e?.click(); return !!e })()`), 20_000);
const key = (init) => page.evaluate(`void document.body.dispatchEvent(new KeyboardEvent("keydown", ${JSON.stringify({ bubbles: true, cancelable: true, ...init })}))`);
/** Addresses this app and its browser processes are connected to, from the system's own tables. */
function connections(pid) {
  if (windows) {
    const script = `$all = Get-CimInstance Win32_Process; $ids = @(${pid}); do { $n = $ids.Count; $ids = @($ids + ($all | Where-Object { $ids -contains $_.ParentProcessId }).ProcessId | Select-Object -Unique) } while ($ids.Count -gt $n); Get-NetTCPConnection | Where-Object { $ids -contains $_.OwningProcess -and $_.State -ne 'Listen' } | ForEach-Object { $_.RemoteAddress }`;
    return execFileSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8" }).split(/\s+/).filter(Boolean);
  }
  if (platform === "darwin") {
    const out = execFileSync("sh", ["-c", "lsof -nP -iTCP -iUDP || true"], { encoding: "utf8" });
    return out.split("\n").filter((l) => /^(data-canv|com\.apple)/.test(l)).map((l) => /->\[?(.+?)\]?:\d+/.exec(l)?.[1]).filter(Boolean);
  }
  const procs = readdirSync("/proc").filter((p) => /^\d+$/.test(p)).flatMap((p) => { try { return [[+p, +readFileSync(`/proc/${p}/stat`, "utf8").replace(/^.*\) \S+ /, "").split(" ")[0]]]; } catch { return []; } });
  const family = new Set([pid]);
  for (let n = 0; n !== family.size;) { n = family.size; for (const [p, parent] of procs) if (family.has(parent)) family.add(p); }
  const sockets = new Set([...family].flatMap((p) => { try { return readdirSync(`/proc/${p}/fd`).flatMap((fd) => { try { return /^socket:\[(\d+)/.exec(readlinkSync(`/proc/${p}/fd/${fd}`))?.[1] ?? []; } catch { return []; } }); } catch { return []; } }));
  const hex = (h) => (h.length === 8 ? h.match(/../g).reverse().map((x) => parseInt(x, 16)).join(".") : h === "0".repeat(32) ? "::" : h === `${"0".repeat(24)}01000000` ? "::1" : h);
  return ["tcp", "tcp6", "udp", "udp6"].flatMap((f) => { try { return readFileSync(`/proc/net/${f}`, "utf8").trim().split("\n").slice(1).map((l) => l.trim().split(/\s+/)).filter((l) => sockets.has(l[9])).map((l) => hex(l[2].split(":")[0])); } catch { return []; } });
}
function captureScreen(file) {
  if (platform === "darwin") execFileSync("screencapture", ["-x", file]);
  if (windows) execFileSync("powershell.exe", ["-NoProfile", "-Command", `Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $b = [Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object Drawing.Bitmap $b.Width, $b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size); $i.Save('${path.resolve(file)}')`]);
}
const local = (a) => /^\[?(127\.|::1|::ffff:127\.|0\.0\.0\.0|::\]?$)/.test(a);

let pid;
try {
  const status = await until("the app to answer jdc", () => jdc("status"));
  pid = status.pid;
  assert.equal(path.resolve(status.workspace.root), workspace);
  assert(status.cli.includes("data") && status.cli.includes("jdc"), `the app must advertise the jdc command it installed, not ${status.cli}`);
  step("jdc works without Node.js and names the open workspace");
  if (windows) await attach();

  if (page) {
    await until("the file explorer", () => page.evaluate("document.querySelector('.sidebar')?.innerText.includes('docs')"));
    step("the window shows the workspace");
  } else {
    // The page connects to the live events after its script has run, so a
    // connection from WebKit's network process means the UI is up.
    await until("the window's page to connect", () => connections(pid).some((a) => a.startsWith("127.")));
    step("the window's page runs and is connected to the service");
  }

  const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
  if (windows && existsSync(gitBash)) {
    const out = execFileSync(gitBash, ["-c", `${status.cli} search "sign in"`], { env });
    assert(JSON.parse(out).length > 0);
    step("the advertised jdc command works in Git Bash");
  }

  const made = jdc("item", "create", "--type", "doc", "--title", "SmokeTest", "--content", "# SmokeTest\n\n[outside](https://example.invalid/)\n");
  assert(existsSync(path.join(workspace, made.path)));
  if (page) {
    await shows("Agent updated");
    step("a document made with jdc appears in the window");
    if (screenshot) writeFileSync(screenshot, Buffer.from(await page.screenshot(), "base64"));

    const width = await page.evaluate("innerWidth");
    await key({ key: "=", ctrlKey: true });
    await until("the page to zoom", async () => Math.abs((await page.evaluate("innerWidth")) * 1.1 - width) < 3, 5000);
    await key({ key: "0", ctrlKey: true });
    await until("the zoom to reset", async () => (await page.evaluate("innerWidth")) === width, 5000);
    step("zoom keys work");

    // A diagram exported to SQL is a file made by the page itself (a blob).
    await page.evaluate("void (() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['select 1;'])); a.download = 'smoke test.sql'; a.click() })()");
    const saved = await until("the download", () => page.evaluate("/Saved (.+\\.sql)/.exec(document.body.innerText)?.[1]"), 10_000);
    assert.equal(readFileSync(saved, "utf8"), "select 1;");
    if (platform === "linux") assert(readdirSync(path.join(temp, "Downloads")).length === 1);
    step(`downloads are saved (${path.basename(saved)}) and the window says where`);

    if (windows) {
      // TEMPORARY: which downloads does WebView2 let through?
      const toasts = () => page.evaluate("document.querySelector('.toasts').innerText + ' | dialogs: ' + [...document.querySelectorAll('.dialog')].map((d) => d.innerText).join()");
      const saved = async (what, name) => { let ok = false; for (let i = 0; i < 80 && !ok; i++) { ok = (await toasts()).includes(name); await sleep(100); } console.log(`PROBE ${what}: ${ok ? "saved" : "NOT SAVED"}; ${JSON.stringify(await toasts())}`); };
      const at = (selector, text) => page.evaluate(`(() => { const r = [...document.querySelectorAll('${selector}')].find((b) => b.innerText.includes('${text}')).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`);
      const exp = await at(".menu button", "Export"), brand = await at(".brand", "J-D-C");
      const blob = (name) => page.plain(`(() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['x'], { type: 'text/html' })); a.download = '${name}'; a.click(); return navigator.userActivation.isActive })()`);
      const quiet = () => sleep(6000);
      await page.mouse(...exp); await saved("1 real Export", "sign-in"); await quiet();
      await page.mouse(...exp); await saved("2 real Export again", "sign-in"); await quiet();
      await page.mouse(...brand); console.log("active", await blob("late1.html")); await saved("3 html right after a click", "late1"); await quiet();
      await page.mouse(...brand); await sleep(7000); console.log("active", await blob("late2.sql")); await saved("4 sql 7 s after a click", "late2"); await quiet();
      await page.mouse(...exp); await saved("5 real Export", "sign-in"); await quiet();
      await page.mouse(...brand); await sleep(7000); console.log("active", await blob("late3.html")); await saved("6 html 7 s after a click", "late3"); await quiet();
      await page.mouse(...exp); await saved("7 real Export", "sign-in"); await quiet();
      await page.plain("void (() => { const f = window.fetch; window.fetch = async (...a) => { if (String(a[0]).startsWith('/api/graph')) await new Promise((r) => setTimeout(r, 7000)); return f(...a) } })()");
      await page.mouse(...exp); await sleep(7000); await saved("8 real Export that takes 7 s", "sign-in"); await quiet();
    }
    await click(".menu button", "Export");
    const exported = await until("the project export", () => page.evaluate("/Saved (.+\\.html)/.exec(document.body.innerText)?.[1]"), 20_000);
    const html = readFileSync(exported, "utf8");
    assert(html.trimEnd().endsWith("</html>") && html.includes("Sign-in requirement") && html.includes("user_roles"), "the exported file should be complete");
    assert(!html.includes("token=") && !html.includes(workspace), "the exported file should hold no access token and no path of this computer");
    step(`the project exports as one HTML file (${path.basename(exported)})`);

    const before = await page.evaluate("location.href");
    await page.evaluate("void (() => { const a = document.createElement('a'); a.href = 'about:blank#'; a.href = 'nonsense://outside'; document.body.append(a); a.click(); a.remove() })()");
    await sleep(300);
    assert.equal(await page.evaluate("location.href"), before);
    step("a link cannot take the window to another site");
  }

  // Opening the app again must not start a second one.
  const again = spawn(exe, [path.join(temp, "second")], { env, stdio: "inherit" });
  const code = await Promise.race([new Promise((r) => again.on("exit", (c) => r(c ?? 0))), sleep(15_000).then(() => "still running")]);
  if (code === "still running") again.kill();
  assert.equal(code, 0, `a second copy should hand over and stop, got: ${code}`);
  assert.equal(jdc("status").pid, pid);
  if (page) {
    await shows("Open this folder?");
    await click(".btn", "Open");
    await until("the second folder", () => path.basename(jdc("status").workspace.root) === "second");
  }
  step("starting the app again uses the open window");

  // "Localhost only" is a promise in the README.
  const remote = connections(pid);
  assert(remote.some((a) => a.startsWith("127.")), "the check should at least see the window's own connection");
  const outside = remote.filter((a) => !local(a));
  assert.deepEqual(outside, [], "the app is connected to another computer");
  step("no connections beyond this computer");

  if (!page && screenshot) captureScreen(screenshot);

  // Close the window the way its X button does.
  const close = () => {
    if (windows) execFileSync("taskkill", ["/pid", String(pid)]); // sends WM_CLOSE
    else if (platform === "linux") execFileSync("wmctrl", ["-c", "Data Canvas"]);
    else process.kill(pid, "SIGTERM");
  };
  if (page) {
    // Type into a document without saving; the app must not drop the text.
    const doc = jdc("item", "create", "--type", "doc", "--title", "Unsaved", "--content", "# Unsaved\n");
    await page.evaluate("localStorage.setItem('jdc:docMode', 'source')");
    await until("the text editor", () => page.evaluate(`(() => { const s = document.querySelector('.cm-content'); if (!s) [...document.querySelectorAll('.sidebar *')].find((e) => !e.children.length && e.textContent === 'Unsaved')?.click(); return !!s })()`), 20_000);
    await page.evaluate("void (document.querySelector('.cm-content').focus(), document.execCommand('insertText', false, 'kept words '))");
    await shows("1 unsaved");
    close();
    await shows("Close Data Canvas?");
    await click(".btn", "Cancel");
    await sleep(500);
    assert.equal(jdc("status").pid, pid);
    close();
    await click(".btn", "Save and close");
    await until("the text on disk", () => readFileSync(path.join(temp, "second", doc.path), "utf8").includes("kept words"), 5000);
    step("closing with unsaved text asks, can be cancelled, and saves");
  } else close();
  await until("the app to stop", () => { try { process.kill(pid, 0); return false; } catch { return true; } }, 15_000);
  assert(!existsSync(runtime), "the runtime file should be gone after quitting");
  const state = JSON.parse(readFileSync(path.join(data, "state.json"), "utf8"));
  assert(state.recent.map((r) => path.resolve(r)).includes(workspace));
  step("quits cleanly and remembers the workspace");
} catch (e) {
  // A picture of the whole screen shows what the app looked like when it failed.
  try { if (screenshot && !existsSync(screenshot)) captureScreen(screenshot); } catch { /* the failure below matters more */ }
  if (windows) console.log(execFileSync("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'data-canvas|webview2|jdc' } | Where-Object { $_.CommandLine -notmatch '--type=' } | Format-List Name, ProcessId, CommandLine; Get-Process | Where-Object MainWindowTitle | Format-Table Name, Id, MainWindowTitle; Get-NetTCPConnection -State Listen | Where-Object LocalPort -in 4848, 9339 | Format-Table"], { encoding: "utf8" }));
  throw e;
} finally {
  try { if (pid) process.kill(pid); } catch { /* it has stopped */ }
  child.kill();
}
