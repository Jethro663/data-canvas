/**
 * Makes what `tauri build` packs next to the app, in desktop/app/bin/:
 *   jdc-<target>                the command-line tool
 *   THIRD-PARTY-LICENSES.txt    license texts of the UI and Rust libraries used
 *
 * Usage:  node desktop/prepare.mjs [target triple]    (run by `npm run dist`)
 * For a Mac app that runs on both kinds of Mac: universal-apple-darwin.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const HERE = import.meta.dirname;
const OUT = path.join(HERE, "app/bin");
const run = (command, ...args) => execFileSync(command, args, { cwd: HERE, stdio: ["ignore", "pipe", "inherit"], maxBuffer: 1 << 28 }).toString();
mkdirSync(OUT, { recursive: true });

const target = process.argv[2];
const own = /host: (\S+)/.exec(run("rustc", "-vV"))[1];
const exe = process.platform === "win32" ? ".exe" : "";
const targets = target === "universal-apple-darwin" ? ["aarch64-apple-darwin", "x86_64-apple-darwin"] : [target ?? own];
for (const t of targets) {
  run("cargo", "build", "--release", "-p", "jdc-core", "--bins", ...(target ? ["--target", t] : []));
  copyFileSync(path.join(HERE, "target", target ? t : "", `release/jdc${exe}`), path.join(OUT, `jdc-${t}${exe}`));
}
if (targets.length > 1) run("lipo", "-create", "-output", path.join(OUT, `jdc-${target}`), ...targets.map((t) => path.join(OUT, `jdc-${t}`)));

// Every library that ends up in the program, with the license files it ships.
const meta = JSON.parse(run("cargo", "metadata", "--format-version", "1", "--locked", ...targets.flatMap((t) => ["--filter-platform", t])));
const packages = new Map(meta.packages.map((p) => [p.id, p]));
const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
const used = new Set();
const visit = (id) => {
  if (used.has(id)) return;
  used.add(id);
  for (const d of nodes.get(id).deps) if (d.dep_kinds.some((k) => k.kind === null)) visit(d.pkg);
};
meta.workspace_members.forEach(visit);
const texts = new Map(); // license text -> the libraries that carry it; most texts are shared
for (const id of used) {
  const p = packages.get(id);
  if (!p.source) continue; // ours
  const dir = path.dirname(p.manifest_path);
  const files = readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice|copyright|unlicense)/i.test(f) && !readdirSync(dir, { withFileTypes: true }).find((e) => e.name === f).isDirectory());
  const about = `${p.name} ${p.version} (${p.license ?? "see text"}) ${p.repository ?? ""}`.trim();
  const found = files.map((f) => readFileSync(path.join(dir, f), "utf8").trim());
  if (!found.length) found.push(`No license file in the package. Declared license: ${p.license}. Authors: ${p.authors.join(", ") || "see repository"}.`);
  for (const text of found) texts.set(text, [...(texts.get(text) ?? []), about]);
}
const ui = path.join(HERE, "../dist/.vite/license.md");
if (!existsSync(ui)) throw new Error("Build the UI first: npm run build");
const line = "=".repeat(78);
writeFileSync(path.join(OUT, "THIRD-PARTY-LICENSES.txt"), [
  "Data Canvas is made with the libraries below.", line, "PART 1: USER INTERFACE", line, readFileSync(ui, "utf8"),
  line, "PART 2: RUST LIBRARIES", ...[...texts].flatMap(([text, libs]) => [line, ...libs.sort(), "", text]),
].join("\n") + "\n");
console.log(`desktop/app/bin: jdc for ${targets.join(" and ")}; licenses of ${used.size - meta.workspace_members.length} Rust libraries.`);
