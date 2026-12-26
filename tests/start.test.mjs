/**
 * Getting the service ready (desktop/service.mjs): download, no download, and an
 * update, against a small web server that plays the release page. Runs on a copy
 * of the few files it needs, so your own bin/ is not touched.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { programs, version } from "../desktop/service.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXE = process.platform === "win32" ? ".exe" : "";
let base, app, files, server, asked = [];

before(async () => {
  const { service } = await programs();
  base = fs.mkdtempSync(path.join(os.tmpdir(), "jdc start "));
  app = path.join(base, "app");
  files = path.join(base, "files");
  for (const f of ["service.mjs", "Cargo.toml", "Cargo.lock", "core"]) fs.cpSync(path.join(REPO, "desktop", f), path.join(app, "desktop", f), { recursive: true });
  const packed = spawnSync(process.execPath, [path.join(REPO, "desktop/service.mjs"), "pack", path.join(files, `service-${version()}`), path.dirname(service)], { encoding: "utf8" });
  assert.equal(packed.status, 0, packed.stderr);
  server = http.createServer((req, res) => {
    asked.push(req.url);
    const file = path.join(files, req.url);
    if (fs.existsSync(file)) res.end(fs.readFileSync(file)); else { res.statusCode = 404; res.end(); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
});
after(() => { server.close(); fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });

/** Run the script in the copy, on a computer without Rust. */
function run(...args) {
  const env = { ...process.env, JDC_DOWNLOADS: `http://127.0.0.1:${server.address().port}`, PATH: base, Path: base };
  const child = spawn(process.execPath, [path.join(app, "desktop/service.mjs"), ...args], { env });
  let out = "", err = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { err += d; });
  return new Promise((r) => child.on("exit", (code) => r({ code, out: out.trim(), err })));
}

test("the first start downloads the programs, the next one asks for nothing", async () => {
  const first = await run();
  assert.equal(first.code, 0, first.err);
  assert.equal(path.resolve(first.out), path.join(fs.realpathSync(app), "bin", `jdc-server${EXE}`));
  assert.equal(spawnSync(path.join(app, "bin", `jdc${EXE}`), ["help"]).status, 0);
  assert.equal(asked.length, 2);
  assert.deepEqual(await run(), { code: 0, out: first.out, err: "" });
  assert.equal(asked.length, 2);
});

test("a changed source needs its own programs, also while the old ones run", async () => {
  const old = path.join(app, "bin", `jdc-server${EXE}`), v = version(path.join(app, "desktop"));
  const running = spawn(old, ["--no-open", "--port", "0"], { cwd: base, env: { ...process.env, JDC_RUNTIME_DIR: path.join(base, "run"), JDC_STATE_DIR: path.join(base, "state") } });
  await new Promise((r) => running.stdout.on("data", (d) => String(d).includes("Press Ctrl+C") && r()));
  try {
    fs.appendFileSync(path.join(app, "desktop/core/src/lib.rs"), "// changed\n");
    const none = await run();
    assert.equal(none.code, 1);
    assert.equal(none.out, "");
    assert.match(none.err, /no download of version .*, and Rust is not installed[\s\S]*rustup\.rs/);
    fs.cpSync(path.join(files, `service-${v}`), path.join(files, `service-${version(path.join(app, "desktop"))}`), { recursive: true });
    const now = await run();
    assert.equal(now.code, 0, now.err);
  } finally { await new Promise((r) => { running.on("exit", r); running.kill(); }); }
});

test("line endings do not make another version", () => {
  const file = path.join(app, "desktop/Cargo.toml"), was = version(path.join(app, "desktop"));
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\r?\n/g, "\r\n"));
  assert.equal(version(path.join(app, "desktop")), was);
});
