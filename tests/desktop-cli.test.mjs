// The `jdc` script the desktop app writes for coding agents (desktop/cli-wrapper.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cliWrapper } from "../desktop/cli-wrapper.mjs";

test("the shell script passes arguments through and reports a closed app", { skip: process.platform === "win32" }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "jdc it's $HOME "));
  const script = path.join(dir, "echo.mjs");
  await writeFile(script, "console.log(JSON.stringify(process.argv.slice(2)))");
  const run = (exe, ...args) => execFileSync("sh", ["-c", cliWrapper({ exe, script, platform: "linux" }), "jdc", ...args], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(run(process.execPath, "a b", "$x", '{"k":"v"}')), ["a b", "$x", '{"k":"v"}']);
  assert.throws(() => run(path.join(dir, "gone")), (e) => e.status === 2 && JSON.parse(e.stdout).error.code === "APP_UNAVAILABLE");
});

test("the Windows script keeps the user's name out of the file and doubles percent signs", () => {
  const text = cliWrapper({ platform: "win32", env: { LOCALAPPDATA: "C:\\Users\\José\\AppData\\Local" }, exe: "C:\\Users\\José\\AppData\\Local\\Programs\\Data Canvas.exe", script: "D:\\100%\\jdc.mjs" });
  assert(text.includes('"%LOCALAPPDATA%\\Programs\\Data Canvas.exe" "D:\\100%%\\jdc.mjs" %*'));
  assert(!text.includes("José"));
});
