/**
 * "Build this" in a real browser, with a stand-in for Claude Code: ask for a box,
 * read what will run, start, follow, stop, and find the result in Review.
 * tests/build.test.mjs checks the rules behind it. Build first.
 *
 * Usage:  node tests/ui-build.mjs
 * Not part of `npm test`, because it needs Playwright and a browser. It reads
 * JDC_PLAYWRIGHT, JDC_BROWSERS and JDC_SHOTS as described in ui-smoke.mjs.
 */
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { programs } from "../desktop/service.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIN = process.platform === "win32";
const PORT = 5020;
const load = createRequire(path.resolve(process.env.JDC_PLAYWRIGHT || REPO, "x.js"));
let playwright;
try { playwright = load("playwright-core"); } catch { playwright = load("playwright"); }

const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "jdc-build-")));
const shots = path.resolve(process.env.JDC_SHOTS || path.join(base, "shots"));
await fs.mkdir(shots, { recursive: true });

// The stand-in: signed in once the file "signed-in" exists, and it waits for the file "go" before it ends.
const agent = path.join(base, WIN ? "claude.cmd" : "claude");
await fs.writeFile(path.join(base, "claude.mjs"), `
import fs from "node:fs"; import path from "node:path";
const here = import.meta.dirname, args = process.argv.slice(2), say = (m) => console.log(JSON.stringify(m)), has = (f) => fs.existsSync(path.join(here, f));
if (args[0] === "--version") { console.log("2.1.358 (Claude Code)"); process.exit(0); }
if (args[1] === "status") process.exit(has("signed-in") ? 0 : 1);
for await (const _ of process.stdin);
const does = (name, input) => say({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "tool_use", id: String(Math.random()), name, input }] } });
say({ type: "system", subtype: "init", session_id: "0b7e2f64-stand-in" });
say({ type: "assistant", parent_tool_use_id: null, message: { content: [{ type: "text", text: "I read the box and the sign-in requirement. I will write the login and logout routes, then their test." }] } });
does("Read", { file_path: path.resolve("jdc/docs/sign-in-requirement.md") });
fs.mkdirSync("src/auth", { recursive: true });
fs.writeFileSync("src/auth/login.js", "export const login = () => {}\\n"); does("Write", { file_path: path.resolve("src/auth/login.js") });
fs.writeFileSync("src/auth/logout.js", "export const logout = () => {}\\n"); does("Write", { file_path: path.resolve("src/auth/logout.js") });
does("Bash", { command: "npm install express-rate-limit" });
while (!has("go")) await new Promise((r) => setTimeout(r, 50));
say({ type: "result", subtype: "success", is_error: false, result: "The login and logout routes are written. The rate limit is not, because I was not allowed to install a package.", permission_denials: [{ tool_name: "Bash", tool_input: { command: "npm install express-rate-limit" } }] });
`);
await fs.writeFile(agent, WIN ? `@"${process.execPath}" "%~dp0claude.mjs" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/claude.mjs" "$@"\n`, { mode: 0o755 });

const env = { ...process.env, JDC_RUNTIME_DIR: path.join(base, "runtime"), JDC_STATE_DIR: path.join(base, "state"), JDC_CLAUDE: agent, JDC_CODEX: path.join(base, "none") };
const { service: program } = await programs();
let failures = 0;
const until = async (check, what, ms = 10000) => { for (const end = Date.now() + ms; !(await check());) { if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 100)); } };
const there = (file) => fs.access(file).then(() => true, () => false);

for (const name of (process.env.JDC_BROWSERS || "chromium").split(",")) {
  const ws = path.join(base, `shop-${name}`), go = path.join(base, "go");
  await fs.cp(path.join(REPO, "examples", "sample-design"), ws, { recursive: true });
  for (const args of [["init", "-q"], ["add", "-A"], ["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-qm", "x"]]) spawnSync("git", args, { cwd: ws });
  for (const f of [go, path.join(base, "signed-in")]) await fs.rm(f, { force: true });

  const service = spawn(program, [ws, "--no-open", "--port", String(PORT), "--dist", path.join(REPO, "dist")], { env });
  await new Promise((resolve, reject) => { let log = ""; for (const s of [service.stdout, service.stderr]) s.on("data", (d) => { log += d; if (log.includes("Press Ctrl+C")) resolve(); }); service.once("exit", () => reject(new Error(log))); });
  const installed = name === "chrome" || name === "msedge";
  const browser = await playwright[installed ? "chromium" : name].launch(installed ? { channel: name } : {});
  const page = await browser.newPage({ viewport: { width: 1200, height: 860 }, deviceScaleFactor: 2 });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  // Each step goes on where the one before ended, so the first failure ends the run.
  let broken = false;
  const step = async (title, run) => { if (broken) return; try { await run(); console.log(`ok      [${name}] ${title}`); } catch (e) { failures++; broken = true; console.log(`FAILED  [${name}] ${title}\n        ${String(e?.message || e).split("\n").slice(0, 8).join("\n        ")}`); await page.screenshot({ path: path.join(shots, `${process.platform}-${name}-build-failed-${failures}.png`) }).catch(() => {}); } };
  const picture = (what) => page.waitForTimeout(350).then(() => page.screenshot({ path: path.join(shots, `${process.platform}-${name}-build-${what}.png`) }));
  const dialog = page.getByRole("dialog", { name: "Build this" });
  const startButton = dialog.getByRole("button", { name: "Start build" });
  const box = page.locator('.react-flow__node[data-id="api"]');
  const ask = async () => { await box.click({ button: "right" }); await page.getByRole("menuitem", { name: "Build this…" }).click(); await dialog.waitFor(); };

  await page.goto(`http://127.0.0.1:${PORT}`);
  await step("says what is missing before a build can start", async () => {
    await page.locator(".statusbar .item.ws").waitFor();
    await page.keyboard.press("Control+p");
    await page.locator(".palette input").fill("sign-in system");
    await page.keyboard.press("Enter");
    await box.click({ button: "right" });
    await picture("menu");
    await page.keyboard.press("Escape");
    await ask();
    await dialog.getByText("Claude Code is not signed in").waitFor();
    if (await startButton.isEnabled()) throw new Error("Start can be pressed");
    await dialog.getByRole("button", { name: "Codex" }).click();
    await dialog.getByText("Codex is not installed").waitFor();
    await dialog.getByRole("button", { name: "Claude Code" }).click();
    await fs.writeFile(path.join(base, "signed-in"), "");
    await dialog.getByRole("button", { name: "Check again" }).click();
    await until(() => startButton.isEnabled(), "the Start button");
  });
  await step("shows the folder, the command and the text, and runs nothing yet", async () => {
    await dialog.getByText(ws, { exact: true }).waitFor();
    await dialog.getByText("--permission-mode acceptEdits").waitFor();
    await picture("ask");
    await dialog.getByText("What the agent is told").click();
    await dialog.getByText("/api/login, /api/logout").first().waitFor();
    if (await there(path.join(ws, "src"))) throw new Error("something ran already");
  });
  await step("follows the build, also after the dialog was closed", async () => {
    await dialog.getByLabel("Anything to add?").fill("Use Express");
    await startButton.click();
    await dialog.getByText("Run npm install express-rate-limit").waitFor();
    await picture("running");
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.locator(".statusbar").getByRole("button", { name: "Building Auth API" }).click();
    await dialog.getByText("Building: Auth API").waitFor();
  });
  await step("ends with the files and a way to Review", async () => {
    await fs.writeFile(go, "");
    await dialog.getByText("Built: Auth API").waitFor();
    await dialog.getByRole("button", { name: "src/auth/login.js" }).waitFor();
    await picture("done");
    await dialog.getByRole("button", { name: "Open Review" }).click();
    await page.getByText("Build: Auth API").first().waitFor();
    await picture("review");
    await page.getByRole("button", { name: /^Apply/ }).first().click();
  });
  await step("shows on the box that it has code", async () => {
    await page.getByRole("tab", { name: /sign-in-system|Sign-in system/i }).click();
    await page.getByRole("button", { name: "Show the 2 pinned code files of Auth API" }).click();
    await page.locator(".code-panel").getByText("for Auth API").first().waitFor();
    await picture("pinned");
  });
  await step("stops a build", async () => {
    await fs.rm(go);
    await fs.rm(path.join(ws, "src"), { recursive: true });
    await ask();
    await until(() => startButton.isEnabled(), "the Start button");
    await startButton.click();
    await dialog.getByText("Run npm install express-rate-limit").waitFor();
    await dialog.getByRole("button", { name: "Stop" }).click();
    await dialog.getByText("Stopped: Auth API").waitFor();
  });
  await step("ran without script errors", () => { if (errors.length) throw new Error(errors.join("\n")); });
  await browser.close();
  await new Promise((resolve) => { service.once("exit", resolve); service.kill(); });
}
await fs.rm(path.join(base), { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
console.log(failures ? `${failures} step(s) failed` : "All steps passed");
process.exit(failures ? 1 : 0);
