// Platform tests: the parts of J-D-C that behave differently on Windows, macOS
// and Linux. They run the real service and the real `jdc` command through the
// shells people and agents use, plus the file-system cases that differ (case,
// backslashes, reserved names, byte-order marks, folders deleted while open).
//
// The service and CLI are copied to a temporary folder with a space in its
// name first. That checks quoting, and it keeps your own .jdc-local settings
// (recent workspaces) untouched. No build and no node_modules are needed.
// Run with: npm test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Workspace } from "../server/workspace.mjs";
import { parseFrontmatter, setFrontmatterKeys, splitFrontmatter } from "../server/frontmatter.mjs";
import { cliCommandFor, slugify } from "../server/util.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIN = process.platform === "win32";
const RM = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };

// JDC_TEST_RUST=<folder with jdc and jdc-server> runs the same tests on the
// desktop app's Rust service and command instead of the Node ones.
const RUST = process.env.JDC_TEST_RUST && path.resolve(process.env.JDC_TEST_RUST);
const program = (name, app) => (RUST ? [path.join(RUST, `${name === "main" ? "jdc-server" : "jdc"}${WIN ? ".exe" : ""}`)] : [process.execPath, path.join(app, name === "main" ? "server/main.mjs" : "bin/jdc.mjs")]);

let base, wsDir, child, status, env;
let log = "";

/** Wait until `check` returns something truthy, for file-watcher results. */
async function until(check, what, ms = 15000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}\n${log}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Run the CLI without a shell and return { code, json }. */
function jdc(...args) {
  const [command, ...first] = program("jdc", path.join(base, "My Apps"));
  const r = spawnSync(command, [...first, ...args], { env, encoding: "utf8" });
  let json;
  try { json = JSON.parse(r.stdout); } catch { assert.fail(`Not JSON (exit ${r.status}): ${r.stdout}\n${r.stderr}`); }
  return { code: r.status, json, stderr: r.stderr };
}

before(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), "jdc platform "));
  const app = path.join(base, "My Apps");
  for (const name of ["server", "bin", "jdc", "jdc.cmd", "package.json"]) await fs.cp(path.join(REPO, name), path.join(app, name), { recursive: true });
  wsDir = path.join(base, "Design Café");
  await fs.mkdir(wsDir);
  // These tests check the files right after `jdc`, so agent review must not hold the changes.
  await fs.mkdir(path.join(base, "state"));
  await fs.writeFile(path.join(base, "state", "state.json"), '{ "agentReview": false }');
  env = { ...process.env, JDC_RUNTIME_DIR: path.join(base, "runtime"), JDC_STATE_DIR: path.join(base, "state") };
  const [command, ...first] = program("main", app);
  child = spawn(command, [...first, wsDir, "--init", ...(RUST ? ["--state-dir", path.join(base, "state")] : ["--no-open"]), "--port", "4960"], { env });
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  await until(() => log.includes("Press Ctrl+C"), "the service to start");
  status = jdc("status").json;
});

after(async () => {
  if (child.exitCode === null && child.signalCode === null) { const gone = new Promise((r) => child.once("exit", r)); child.kill(); await gone; }
  await fs.rm(base, RM);
});

test("the service opens a folder with spaces and accents in its path", () => {
  assert.equal(status.workspace.root, wsDir);
  assert.equal(status.workspace.watching, true);
});

// The exact command text the app shows to agents must work when pasted into a shell.
const shells = WIN
  ? [
    { name: "cmd", run: (c) => spawnSync(c, { shell: true, env, encoding: "utf8" }) },
    { name: "Windows PowerShell", run: (c) => spawnSync("powershell.exe", ["-NoProfile", "-Command", c], { env, encoding: "utf8" }), powershell: true },
    { name: "PowerShell 7", run: (c) => spawnSync("pwsh.exe", ["-NoProfile", "-Command", c], { env, encoding: "utf8" }), powershell: true },
    { name: "Git Bash", run: (c) => spawnSync("C:\\Program Files\\Git\\bin\\bash.exe", ["-c", c], { env, encoding: "utf8" }) },
  ]
  : [{ name: "sh", run: (c) => spawnSync("sh", ["-c", c], { env, encoding: "utf8" }) }];
for (const shell of shells) {
  test(`the jdc command runs in ${shell.name}`, (t) => {
    // A quoted path is only text to PowerShell unless "&" comes first, and Git
    // Bash cannot start a .cmd file with a space in its path, so it uses the sh
    // script next to it. The AGENTS.md written on Windows says both.
    let cli = status.cli;
    if (shell.powershell) cli = `& ${cli}`;
    if (shell.name === "Git Bash") cli = cli.replace('.cmd"', '"');
    const r = shell.run(`${cli} item create --type doc --title "Made in ${shell.name}"`);
    if (r.error?.code === "ENOENT") return t.skip(`${shell.name} is not installed`);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(JSON.parse(r.stdout).title, `Made in ${shell.name}`);
  });
}

if (WIN) {
  test("an install path without spaces needs no quotes, so it runs the same in every shell", () => {
    const cli = cliCommandFor(REPO);
    if (cli.startsWith('"')) return;
    for (const shell of shells) {
      const r = shell.run(`${cli} search "two words"`);
      if (r.error?.code !== "ENOENT") assert.ok(Array.isArray(JSON.parse(r.stdout)), `${shell.name}: ${r.stdout}${r.stderr}`);
    }
  });
}

test("CLI errors are JSON with exit code 1, and nothing crashes on the way out", () => {
  const r = jdc("item", "get", "nope");
  assert.equal(r.json.error.code, "NOT_FOUND");
  assert.equal(r.stderr, "");
  assert.equal(r.code, 1);
});

test("CLI reports a closed app with exit code 2", () => {
  const [command, ...first] = program("jdc", path.join(base, "My Apps"));
  const r = spawnSync(command, [...first, "status"], { env: { ...env, JDC_RUNTIME_DIR: path.join(base, "nowhere") }, encoding: "utf8" });
  assert.equal(JSON.parse(r.stdout).error.code, "APP_UNAVAILABLE");
  assert.equal(r.status, 2);
});

test("a long CLI error reaches a pipe complete", () => {
  const title = "x".repeat(5000);
  const nodes = Array.from({ length: 200 }, (_, i) => ({ id: `n${i}`, kind: 5, label: title.slice(0, 20), x: "no", y: 0 }));
  const r = jdc("item", "create", "--type", "board", "--title", "Bad", "--data", JSON.stringify({ nodes }));
  assert.equal(r.code, 1);
  assert.equal(r.json.error.code, "INVALID_INPUT");
});

test("paths may be typed with backslashes or slashes", () => {
  const made = jdc("item", "create", "--type", "doc", "--title", "Slashes", "--path", "docs\\deep\\slashes.md").json;
  assert.equal(made.path, "docs/deep/slashes.md");
  assert.equal(jdc("item", "get", "docs/deep/slashes.md").json.id, made.id);
  assert.equal(jdc("item", "get", "docs\\deep\\slashes.md").json.id, made.id);
});

test("non-ASCII text survives the command line and the disk", async () => {
  const made = jdc("item", "create", "--type", "doc", "--title", "Café 設計", "--path", "docs/Café 設計.md", "--content", "# Café 設計\n").json;
  assert.equal(made.title, "Café 設計");
  assert.match(await fs.readFile(path.join(wsDir, "docs", "Café 設計.md"), "utf8"), /# Café 設計/);
});

test("input files saved by Windows tools (UTF-8 with BOM, UTF-16) are read", async () => {
  const json = JSON.stringify({ description: "From PowerShell é" });
  for (const [name, bytes] of [["bom.json", Buffer.from("\uFEFF" + json)], ["utf16.json", Buffer.from("\uFEFF" + json, "utf16le")]]) {
    const file = path.join(base, name);
    await fs.writeFile(file, bytes);
    const r = jdc("item", "create", "--type", "board", "--title", name, "--data-file", file);
    assert.equal(r.code, 0, JSON.stringify(r.json));
    assert.equal(r.json.data.description, "From PowerShell é");
  }
});

test("changes made by other programs are noticed, in new folders too", async () => {
  const has = (p) => jdc("tree").json.files.some((f) => f.path === p);
  await fs.mkdir(path.join(wsDir, "docs", "new", "deeper"), { recursive: true });
  await fs.writeFile(path.join(wsDir, "docs", "new", "deeper", "outside.md"), "# Outside\n\nv1\n");
  await until(() => has("docs/new/deeper/outside.md"), "the new file");
  await fs.writeFile(path.join(wsDir, "docs", "new", "deeper", "outside.md"), "# Outside\n\nzebra\n");
  await until(() => jdc("search", "zebra").json.length === 1, "the edit");
  assert.ok(jdc("item", "history", "docs/new/deeper/outside.md").json.length >= 1, "the version before the outside edit is kept");
  await fs.rm(path.join(wsDir, "docs", "new"), RM);
  await until(() => !has("docs/new/deeper/outside.md"), "the delete");
});

test("a file the app has saved is still watched when another program edits it in place", async () => {
  const doc = jdc("item", "create", "--type", "doc", "--title", "Shared").json;
  const { rev } = jdc("item", "meta", doc.id, "--status", "approved").json;
  await new Promise((r) => setTimeout(r, 1000)); // the save's own events are over
  await fs.appendFile(path.join(wsDir, doc.path), "\nquagga\n");
  await until(() => jdc("search", "quagga").json.length === 1, "the edit");
  assert.notEqual(jdc("item", "list").json.find((x) => x.id === doc.id).rev, rev);
});

test("a folder that is deleted and made again is still watched", async () => {
  const dir = path.join(wsDir, "docs", "again");
  for (const word of ["okapi", "tapir"]) {
    await fs.rm(dir, RM);
    await fs.mkdir(dir);
    await new Promise((r) => setTimeout(r, 600));
    await fs.writeFile(path.join(dir, `${word}.md`), `# ${word}\n`);
    await until(() => jdc("search", word).json.length === 1, word);
  }
});

test("fast saves succeed while another program keeps reading the file", async () => {
  let doc = jdc("item", "create", "--type", "doc", "--title", "Busy").json;
  const ws = await new Workspace(wsDir).open();
  let stop = false;
  const file = path.join(wsDir, doc.path);
  // Two readers that open and close the file all the time, like a virus scanner
  // and an indexer. The short pause matters: Windows refuses to replace a file
  // that is open without any gap, and no amount of retrying can change that.
  const readers = Array.from({ length: 2 }, async () => {
    while (!stop) {
      await fs.readFile(file).catch((e) => { if (!["ENOENT", "EPERM", "EBUSY", "EACCES"].includes(e.code)) throw e; });
      await new Promise((r) => setTimeout(r, 5));
    }
  });
  try {
    for (let i = 0; i < 150; i++) doc = await ws.updateItem(doc.id, { ifRevision: doc.rev, content: `# Busy\n\n${i}\n` }, "ui").then((x) => ({ ...x, id: doc.path }));
  } finally { stop = true; await Promise.all(readers); ws.close(); }
  assert.match(await fs.readFile(file, "utf8"), /149/);
  assert.deepEqual((await fs.readdir(path.dirname(file))).filter((n) => n.includes("jdc-tmp")), []);
});

test("content that starts with frontmatter dashes is read as content, not as an option", () => {
  const doc = jdc("item", "create", "--type", "doc", "--title", "Dashes").json;
  const text = `---\nid: ${doc.id}\ntitle: Dashes\n---\n# Dashes\n\nnew text\n`;
  jdc("item", "update", doc.id, "--if-revision", doc.rev, "--content", text);
  assert.equal(jdc("item", "get", doc.id).json.content, text);
});

test("renaming only the case of a file name works", async () => {
  const made = jdc("item", "create", "--type", "doc", "--title", "Case", "--path", "docs/case.md").json;
  jdc("item", "meta", made.id, "--status", "approved"); // leaves one version in the history
  const r = jdc("file", "move", "docs/case.md", "docs/Case.md");
  assert.equal(r.code, 0, JSON.stringify(r.json));
  assert.ok((await fs.readdir(path.join(wsDir, "docs"))).includes("Case.md"));
  assert.equal(jdc("item", "get", made.id).json.path, "docs/Case.md");
  assert.equal(jdc("item", "history", made.id).json.length, 1, "the history survives the rename");
  await new Promise((done) => setTimeout(done, 1000)); // let the watcher report the old name
  assert.deepEqual(jdc("tree").json.files.map((f) => f.path).filter((p) => /^docs\/case\.md$/i.test(p)), ["docs/Case.md"]);
});

test("the private .jdc folder cannot be written under another spelling", () => {
  for (const p of [".jdc/x.md", ".JDC/x.md", ".jdc./x.md", ".jdc /x.md"]) {
    const r = jdc("file", "write", p, "--content", "no");
    assert.equal(r.json.error?.code, "PERMISSION_DENIED", `${p}: ${JSON.stringify(r.json)}`);
  }
});

test("names Windows cannot store are refused on Windows", { skip: !WIN && "only Windows has these limits" }, () => {
  // "a:b.md" would silently write a hidden stream of a file called "a".
  for (const p of ["docs/a:b.md", "docs/con.md", "docs/what?.md", "docs/dot./a.md"]) {
    const r = jdc("file", "write", p, "--content", "no");
    assert.equal(r.json.error?.code, "INVALID_INPUT", `${p}: ${JSON.stringify(r.json)}`);
  }
});

test("titles never turn into file names reserved on Windows", () => {
  for (const t of ["Con", "AUX", "nul", "COM1", "lpt9"]) assert.doesNotMatch(slugify(t), /^(con|prn|aux|nul|com\d|lpt\d)$/i);
  assert.equal(slugify("Console"), "console");
});

test("files with a byte-order mark or Windows line endings keep them", async () => {
  const src = "\uFEFF---\r\nid: doc-bom\r\ntitle: Notepad\r\n---\r\n# Body\r\n";
  const { fm, body } = splitFrontmatter(src);
  assert.equal(parseFrontmatter(fm).id, "doc-bom");
  assert.equal(body, "# Body\r\n");
  assert.equal(setFrontmatterKeys(src, { status: "review" }), "\uFEFF---\r\nid: doc-bom\r\ntitle: Notepad\r\nstatus: review\r\n---\r\n# Body\r\n");
  await fs.writeFile(path.join(wsDir, "boards", "bom.board.json"), "\uFEFF" + JSON.stringify({ formatVersion: 1, id: "board-bom", type: "board", title: "Bom", nodes: [], edges: [] }));
  const got = await until(() => { const r = jdc("item", "get", "boards/bom.board.json").json; return r.error ? null : r; }, "the board");
  assert.deepEqual(got.errors, []);
  assert.equal(got.id, "board-bom");
});

test("the service survives its workspace folder being deleted", async () => {
  const gone = path.join(base, "gone");
  assert.equal(jdc("open", gone, "--init").code, 0);
  await fs.rm(gone, RM);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(child.exitCode, null, log);
  assert.equal(jdc("status").code, 0);
  assert.equal(jdc("open", wsDir).code, 0);
});
