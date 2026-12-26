/**
 * Gets the two programs of the browser version ready: `jdc-server` (the service,
 * in Rust) and `jdc` (the command for agents). They end up in bin/.
 *
 * Nobody needs Rust to start the app. For every version of the service on main,
 * GitHub builds the programs and puts them in a release (the `publish` job in
 * .github/workflows/desktop.yml). A version is named by a hash of its source
 * files, so a copy of this repository always gets the programs that belong to
 * it, and nothing is downloaded or built again until that source changes. When
 * there is no download, because you changed the source or your kind of computer
 * has none, Rust's `cargo` builds the programs here.
 *
 * Usage:  node desktop/service.mjs                 make bin/ ready, print the path of jdc-server
 *         node desktop/service.mjs run [options]   the same, then start it (npm start)
 *         node desktop/service.mjs version         print the hash
 *         node desktop/service.mjs download        make bin/ ready from the download only
 *         node desktop/service.mjs use <folder>    put programs that were built elsewhere into bin/
 *         node desktop/service.mjs pack <folder>   compress built programs for the release
 *                                 [cargo's output folder] [platform-architecture]
 * JDC_DOWNLOADS replaces the address of the releases, for tests or a mirror.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const BIN = path.join(REPO, "bin");
const MARK = path.join(BIN, "version.txt"); // which version is in bin/
const EXE = process.platform === "win32" ? ".exe" : "";
const PROGRAMS = ["jdc-server", "jdc"];
const DOWNLOADS = process.env.JDC_DOWNLOADS || "https://github.com/Jethro663/data-canvas/releases/download";
const say = (text) => console.error(text); // standard output is only for the answer

/** Names the version of the service in this folder: a hash of everything it is built from. */
export function version(root = HERE) {
  const files = ["Cargo.lock", "Cargo.toml", "core/Cargo.toml", ...fs.readdirSync(path.join(root, "core/src"), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile()).map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join("/"))].sort();
  const hash = createHash("sha256");
  // Git may have changed the line endings on Windows; that is still the same version.
  for (const f of files) hash.update(`${f}\0${fs.readFileSync(path.join(root, f), "utf8").replaceAll("\r\n", "\n")}\0`);
  return hash.digest("hex").slice(0, 12);
}

/** Put programs into bin/. `find` gives the bytes of one. A running program is moved aside, because Windows does not allow replacing it. */
function install(find) {
  fs.mkdirSync(BIN, { recursive: true });
  for (const name of PROGRAMS) {
    const file = path.join(BIN, name + EXE), fresh = `${file}.new`, old = `${file}.${Date.now()}.old`;
    fs.writeFileSync(fresh, find(name), { mode: 0o755 });
    if (fs.existsSync(file)) fs.renameSync(file, old);
    fs.renameSync(fresh, file);
  }
  for (const f of fs.readdirSync(BIN)) if (f.endsWith(".old")) try { fs.rmSync(path.join(BIN, f)); } catch { /* still running; the next update removes it */ }
}

/** Get the programs from the release. Returns why that did not work, or null. */
async function download(v) {
  const system = `${process.platform}-${process.arch}`;
  const got = {};
  try {
    for (const name of PROGRAMS) {
      const res = await fetch(`${DOWNLOADS}/service-${v}/${name}-${system}.gz`, { signal: AbortSignal.timeout(120000) });
      if (res.status === 404) return `there is no download of version ${v} for ${system}`;
      if (!res.ok) return `the download answered ${res.status}`;
      got[name] = gunzipSync(Buffer.from(await res.arrayBuffer()));
    }
  } catch (e) { return `the download failed (${e.cause?.message || e.message})`; }
  install((name) => got[name]);
  // A program built for a newer system does not start on an old one.
  const test = spawnSync(path.join(BIN, `jdc${EXE}`), ["help"]);
  return test.status === 0 ? null : "the downloaded program does not run on this system";
}

function build() {
  const cargo = spawnSync("cargo", ["build", "--release", "--locked", "-p", "jdc-core", "--bins"], { cwd: HERE, stdio: ["ignore", 2, 2] });
  if (cargo.error) return "Rust is not installed";
  if (cargo.status !== 0) return "the build failed, see above";
  const target = process.env.CARGO_TARGET_DIR ? path.resolve(HERE, process.env.CARGO_TARGET_DIR) : path.join(HERE, "target");
  install((name) => fs.readFileSync(path.join(target, "release", name + EXE)));
  return null;
}

/** Make bin/ ready if it is not, and return the paths of both programs. */
export async function programs({ downloadOnly = false } = {}) {
  const v = version();
  const paths = { service: path.join(BIN, `jdc-server${EXE}`), jdc: path.join(BIN, `jdc${EXE}`) };
  const ready = () => { try { return fs.readFileSync(MARK, "utf8").trim() === v && fs.existsSync(paths.service) && fs.existsSync(paths.jdc); } catch { return false; } };
  if (ready()) return paths;
  say(`Getting the J-D-C service (version ${v})...`);
  const noDownload = await download(v);
  if (noDownload) {
    if (downloadOnly) throw new Error(`Could not get the J-D-C service: ${noDownload}.`);
    say(`No download: ${noDownload}. Building it with Rust instead; this takes a few minutes, once.`);
    const noBuild = build();
    if (noBuild) throw new Error(`Could not get the J-D-C service: ${noDownload}, and ${noBuild}.\nRight after a change on GitHub the download needs about 15 minutes; then start again.\nOr install Rust from https://rustup.rs/ and start again.`);
  }
  fs.writeFileSync(MARK, `${v}\n`);
  return paths;
}

/** What the start scripts pass to jdc-server besides the person's own options. */
export const OPTIONS = ["--dist", path.join(REPO, "dist"), "--state-dir", path.join(REPO, ".jdc-local")];

async function main([command, ...args]) {
  if (command === "version") return console.log(version());
  if (command === "pack") {
    const [to, from = path.join(HERE, "target/release"), system = `${process.platform}-${process.arch}`] = args;
    fs.mkdirSync(to, { recursive: true });
    for (const name of PROGRAMS) fs.writeFileSync(path.join(to, `${name}-${system}.gz`), gzipSync(fs.readFileSync(path.join(from, name + (system.startsWith("win32") ? ".exe" : ""))), { level: 9 }));
    return;
  }
  if (command === "use") {
    install((name) => fs.readFileSync(path.join(args[0], name + EXE)));
    return fs.writeFileSync(MARK, `${version()}\n`);
  }
  const { service } = await programs({ downloadOnly: command === "download" });
  if (command !== "run") return console.log(service);
  const child = spawn(service, [...OPTIONS, ...args], { stdio: "inherit" });
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => child.kill(s)); // stop together
  child.on("exit", (code) => process.exit(code ?? 1));
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e) => { say(e.message); process.exit(1); });
}
