/**
 * Reading code: which files are code, which are tests, what they define and
 * import, and what must never leave the computer. Used for pinned files, packs
 * and the impact check. Pure: paths and text in, data out.
 *
 * It looks at lines with patterns and does not parse, so it can miss things,
 * such as a file that is loaded by a computed name. The patterns, file
 * extensions and names of secret files are in `code-rules.json`, which the
 * Rust service reads too. Change them there, and both services follow.
 *
 * Secrets are kept out in two ways:
 *   - `isSecretFile`: files that exist to hold secrets, such as .env or a
 *     private key. They are never read into a pack and cannot be pinned.
 *   - `redact`: values in other files that look like a password, key or token
 *     are replaced. It prefers to replace too much. It cannot recognise every
 *     secret, such as a password in the middle of a sentence.
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const RULES = JSON.parse(readFileSync(new URL("./code-rules.json", import.meta.url), "utf8"));
const regex = (r, flags = "") => new RegExp(typeof r === "string" ? r : r.re, (r.i ? "i" : "") + flags);
const all = (list, flags) => list.map((r) => regex(r, flags));
/** { ".js .ts": [rule] } becomes a map from each extension to its patterns. */
const byExt = (groups) => new Map(Object.entries(groups).flatMap(([exts, rules]) => { const res = all(rules, "g"); return exts.split(" ").map((e) => [e, res]); }));

const CODE_EXT = new Set(RULES.codeExt);
const SKIP = all(RULES.skip), TESTS = all(RULES.tests), NOT_TESTS = regex(RULES.notTests);
const SECRET_NAMES = all(RULES.secretNames), SECRET_EXCEPT = regex(RULES.secretNamesExcept);
const SECRET_VALUES = all(RULES.secretValues, "g"), SECRET_ASSIGN = all(RULES.secretAssign, "g"), SECRET_BARE = regex(RULES.secretBare, "g"), BARE_EXT = new Set(RULES.secretBareExt);
const NOT_SECRET = regex(RULES.secretAssignExcept);
/** Languages where a file uses another by naming its type, without an import line: extension -> { group, type, space, use }. */
const BY_NAME = new Map(Object.entries(RULES.byName).flatMap(([exts, r]) => { const rule = { group: exts, type: regex(r.type), space: regex(r.space), use: r.use ? regex(r.use) : null }; return exts.split(" ").map((e) => [e, rule]); }));
const SYMBOLS = byExt(RULES.symbols), IMPORTS = byExt(RULES.imports), ROUTES = all(RULES.routes, "g");
const NOT_SYMBOLS = new Set(RULES.notSymbols), STOP_WORDS = new Set(RULES.stopWords);

const extOf = (rel) => path.posix.extname(rel).toLowerCase();
export const linesOf = (text) => text.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));

/** Source code worth reading: not generated, not a lock file, not a secret. */
export const isCode = (rel) => CODE_EXT.has(extOf(rel)) && !SKIP.some((r) => r.test(rel)) && !isSecretFile(rel);
export const isTest = (rel) => TESTS.some((r) => r.test(rel)) && !NOT_TESTS.test(rel);
export const isSecretFile = (rel) => SECRET_NAMES.some((r) => r.test(rel)) && !SECRET_EXCEPT.test(rel);

/** Fingerprint of a file's content. Line endings do not count: Git may change them between computers. */
export const fingerprint = (bytes) => createHash("sha256").update(bytes.toString("latin1").replace(/\r\n/g, "\n"), "latin1").digest("hex").slice(0, 16);

/** Rough number of tokens a model needs: about one for 3.5 bytes of code or English text. */
export const tokensOf = (text) => Math.ceil(Buffer.byteLength(text) / BYTES_PER_TOKEN);
export const BYTES_PER_TOKEN = 3.5;

// ------------------------------------------------------------------ secrets

const HIDDEN = "[removed]";
/** A reference to a secret kept elsewhere, such as ${TOKEN}, {{ token }}, <your key> or an environment variable's name. */
const isReference = (v) => /\$\{|\{\{|^<|^\[removed/.test(v) || /^[A-Z][0-9A-Z]*(_[0-9A-Z]+)+$/.test(v);
const looksRandom = (v) => /[A-Z]/.test(v) && /[a-z]/.test(v) && (v.match(/[0-9]/g) ?? []).length >= 3;

/** Replace values that look like secrets. Returns { text, count }. */
export function redact(rel, text) {
  let count = 0, inKey = false;
  const hide = () => { count++; return HIDDEN; };
  const value = (whole, before, v, after) => (isReference(v) || NOT_SECRET.test(before) ? whole : before + hide() + after);
  const bare = BARE_EXT.has(extOf(rel));
  const out = [];
  for (let line of text.split("\n")) {
    if (inKey) { if (line.includes("-----END ")) inKey = false; continue; }
    const begin = line.indexOf("-----BEGIN ");
    if (begin >= 0 && line.includes("PRIVATE KEY", begin)) {
      const end = line.indexOf("-----END ", begin);
      inKey = end < 0;
      const rest = end < 0 ? "" : line.slice(end).replace(/^-----END [0-9A-Za-z ]*-----/, "");
      line = line.slice(0, begin) + hide() + rest;
    }
    for (const r of SECRET_VALUES) line = line.replace(r, hide);
    for (const r of SECRET_ASSIGN) line = line.replace(r, value);
    if (bare) line = line.replace(SECRET_BARE, value);
    out.push(line.replace(/[0-9A-Za-z+/_-]{32,}/g, (v) => (looksRandom(v) ? hide() : v)));
  }
  return { text: out.join("\n"), count };
}

// ------------------------------------------------------------------ what a file holds

function eachMatch(rules, text, use) {
  if (!rules) return;
  linesOf(text).forEach((line, i) => { for (const r of rules) for (const m of line.matchAll(r)) use(m, i, line); });
}

/** Names a file defines: [{ line, name, text }], in order. */
export function symbolsOf(rel, text) {
  const out = [];
  eachMatch(SYMBOLS.get(extOf(rel)), text, (m, i, line) => { if (!NOT_SYMBOLS.has(m[1]) && out.at(-1)?.line !== i + 1) out.push({ line: i + 1, name: m[1], text: line.trimEnd() }); });
  return out;
}

/** API routes a file defines: ["GET /users"]. */
export function routesOf(text) {
  const out = new Set();
  eachMatch(ROUTES, text, (m) => { const p = m.at(-1); if (p.startsWith("/")) out.add(`${/route|handle|request|all|any/i.test(m[1]) ? "ANY" : m[1].toUpperCase()} ${p}`); });
  return [...out];
}

/** Lower-case words of a name or sentence: "signInForm" gives sign, in, form. "sign-in" also gives signin. */
export function wordsOf(text) {
  const out = new Set();
  for (const [run] of text.matchAll(/[0-9A-Za-z]+(?:[-_][0-9A-Za-z]+)*/g)) {
    const parts = run.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z])([A-Z][a-z])/g, "$1-$2").toLowerCase().split(/[-_]+/).filter(Boolean);
    for (const p of parts) out.add(singular(p));
    if (parts.length > 1 && parts.length < 4) out.add(singular(parts.join("")));
  }
  return out;
}
const singular = (w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
export const isSearchWord = (w) => w.length > 2 && !STOP_WORDS.has(w) && !/^[0-9]+$/.test(w);

// ------------------------------------------------------------------ imports

const JS_ENDS = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".vue", ".svelte", ".css", ".scss", ".json", ".dart", ".rb", ".h", ".hpp", ".php", "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs"];

/** `use a::{b, c::d}` as a list of paths; `as` names and `*` are dropped. */
function rustPaths(spec) {
  const open = spec.indexOf("{");
  if (open < 0) return [spec.replace(/ as .*/, "").replace(/::\*?[ \t]*$/, "").trim()];
  const before = spec.slice(0, open), out = [];
  let depth = 0, part = "";
  for (const c of spec.slice(open + 1)) {
    if (c === "}" && depth === 0) break;
    if (c === "," && depth === 0) { out.push(part); part = ""; continue; }
    if (c === "{") depth++;
    if (c === "}") depth--;
    part += c;
  }
  return [...out, part].map((p) => p.trim()).filter(Boolean).flatMap((p) => rustPaths(before + p));
}

/** The first namespace a file declares, or "". */
const spaceOf = (rule, text) => { for (const line of linesOf(text)) { const m = rule.space.exec(line); if (m) return m[1]; } return ""; };

/**
 * Finds which files of the workspace a file imports. Takes every code file as { path, text }.
 *
 * C# names a namespace and not a file, and Java and Kotlin need no import inside
 * a package. There, a file uses the files that declare the types it names, when
 * it can see their namespace. This misses extension methods, which are called
 * without naming their class, and counts a type that is only named in a text.
 */
export class ImportFinder {
  constructor(code) {
    const files = code.map((f) => f.path);
    this.files = new Set(files);
    this.types = new Map(); // "<language> <type>" -> [{ path, space }]
    this.everywhere = new Set(); // namespaces of "global using" lines
    for (const f of code) {
      const rule = BY_NAME.get(extOf(f.path));
      if (!rule) continue;
      const space = spaceOf(rule, f.text), own = new Set();
      for (const line of linesOf(f.text)) {
        const type = rule.type.exec(line)?.[1];
        if (type) own.add(type);
        if (/^[ \t]*global[ \t]/.test(line)) { const used = rule.use?.exec(line)?.[1]; if (used) this.everywhere.add(used); }
      }
      for (const type of own) { const key = `${rule.group} ${type}`; this.types.set(key, [...(this.types.get(key) ?? []), { path: f.path, space }]); }
    }
    this.tails = new Map(); // last path part without extension, lower case -> paths
    this.folders = new Map(); // folder -> Go files in it
    for (const f of files) {
      const stem = path.posix.basename(f, path.posix.extname(f)).toLowerCase();
      this.tails.set(stem, [...(this.tails.get(stem) ?? []), f]);
      if (f.endsWith(".go") && !isTest(f)) { const d = path.posix.dirname(f); this.folders.set(d, [...(this.folders.get(d) ?? []), f]); }
    }
  }

  /** The first of these paths that exists. */
  first(paths) { const hit = paths.find((p) => this.files.has(p)); return hit ? [hit] : []; }

  /** Files whose path ends with these parts, ignoring case. At least `min` parts must agree, or all when there are fewer. */
  tail(parts, exts, min = parts.length) {
    const want = parts.map((p) => p.toLowerCase());
    return (this.tails.get(want.at(-1)) ?? []).filter((f) => {
      if (!exts.includes(extOf(f))) return false;
      const have = f.slice(0, -path.posix.extname(f).length).toLowerCase().split("/");
      let same = 0;
      while (same < want.length && same < have.length && want[want.length - 1 - same] === have[have.length - 1 - same]) same++;
      return same >= min || same === have.length;
    });
  }

  importsOf(rel, text) {
    const found = new Set();
    eachMatch(IMPORTS.get(extOf(rel)), text, (m) => { for (const f of this.resolve(rel, m[1].trim())) if (f !== rel) found.add(f); });
    const rule = BY_NAME.get(extOf(rel));
    if (rule) for (const f of this.named(rule, text)) if (f !== rel) found.add(f);
    return [...found];
  }

  /** Files that declare a type this text names and can see, in the order of the names. */
  named(rule, text) {
    const own = spaceOf(rule, text), uses = new Set(this.everywhere), seen = new Set(), out = [];
    if (rule.use) for (const line of linesOf(text)) { const used = rule.use.exec(line)?.[1]; if (used) uses.add(used); }
    // C# also sees the namespaces around its own: Shop.Data sees Shop.
    const sees = (space, name) => space === own || (rule.use !== null && (space === "" || own.startsWith(`${space}.`) || uses.has(space) || text.includes(`${space}.${name}`)));
    for (const line of linesOf(text)) {
      if (/^[ \t]*(\*|\/\*)/.test(line)) continue; // inside a comment
      for (const [name] of line.replace(/\/\/.*/, "").matchAll(/[0-9A-Za-z_]+/g)) {
        if (seen.has(name)) continue;
        seen.add(name);
        for (const t of this.types.get(`${rule.group} ${name}`) ?? []) if (sees(t.space, name)) out.push(t.path);
      }
    }
    return out;
  }

  resolve(rel, spec) {
    const ext = extOf(rel), dir = path.posix.dirname(rel);
    const near = (base, s) => { const p = path.posix.join(base, s).replace(/\/$/, ""); return this.first([...JS_ENDS.map((e) => p + e), ...JS_ENDS.map((e) => p.replace(/\.[cm]?jsx?$/, "") + e)]); };
    if (ext === ".rs") return rustPaths(spec).flatMap((p) => this.rust(rel, p.split("::")));
    if (ext === ".py") {
      const dots = /^\.*/.exec(spec)[0].length, parts = spec.slice(dots).split(".").filter(Boolean);
      if (!dots) return parts.length ? this.tail(parts, [".py"]).slice(0, 1) : [];
      const base = path.posix.join(dir, "../".repeat(dots - 1), ...parts);
      return this.first([`${base}.py`, `${base}/__init__.py`]);
    }
    if (ext === ".go") {
      const folder = [...this.folders.keys()].filter((d) => d !== "." && (spec === d || spec.endsWith(`/${d}`))).sort((a, b) => b.length - a.length)[0];
      return this.folders.get(folder) ?? [];
    }
    if ([".java", ".kt", ".scala"].includes(ext)) { const parts = spec.split(".").filter(Boolean); return parts.length > 1 ? this.tail(parts, [".java", ".kt", ".scala"]) : []; }
    if (ext === ".php" && spec.includes("\\")) return this.tail(spec.split("\\").filter(Boolean), [".php"], 2);
    if ([".c", ".h", ".cc", ".cpp", ".hpp"].includes(ext)) { const own = near(dir, spec); return own.length ? own : this.first([spec, `include/${spec}`, `src/${spec}`]); }
    if (spec.startsWith("@/") || spec.startsWith("~/")) { const own = near("src", spec.slice(2)); return own.length ? own : near("", spec.slice(2)); }
    if (spec.startsWith("/")) { const own = near("", spec.slice(1)); return own.length ? own : near("public", spec.slice(1)); }
    // A bare name is a package, except in these languages, where it is a file next to this one.
    if (spec.startsWith(".") || [".php", ".rb", ".dart", ".css", ".scss", ".less", ".html"].includes(ext)) return spec.includes(":") ? [] : near(dir, spec);
    return [];
  }

  /** `crate::a::b::C` is a/b.rs, a/b/mod.rs, a.rs or a/mod.rs, whichever exists first. */
  rust(rel, parts) {
    const at = `/${rel}`.lastIndexOf("/src/");
    let root = at < 0 ? null : rel.slice(0, at + 3); // up to and including "src"
    let rest = parts.slice(1);
    if (parts[0] === "super" || parts[0] === "self") {
      const own = path.posix.basename(rel);
      root = path.posix.dirname(rel);
      if (parts[0] === "self" && !["mod.rs", "lib.rs", "main.rs"].includes(own)) root = path.posix.join(root, own.slice(0, -3));
      if (parts[0] === "super" && own === "mod.rs") root = path.posix.dirname(root);
    } else if (parts[0] !== "crate") {
      // Another crate of this workspace, as tests and binaries use: my_app::auth is <my-app or app>/src/auth.rs.
      root = [...this.files].filter((f) => f === "src/lib.rs" || f.endsWith("/src/lib.rs")).map((f) => f.slice(0, -"/lib.rs".length))
        .find((r) => { const crate = r.split("/").at(-2)?.replaceAll("-", "_"); return crate === undefined ? !/^(std|core|alloc)$/.test(parts[0]) && rest.length > 0 : parts[0] === crate || parts[0].endsWith(`_${crate}`); }) ?? null;
    }
    if (root === null) return [];
    for (let n = rest.length; n > 0; n--) {
      const p = path.posix.join(root, ...rest.slice(0, n));
      const hit = this.first([`${p}.rs`, `${p}/mod.rs`]);
      if (hit.length) return hit;
    }
    return [];
  }
}

// ------------------------------------------------------------------ .gitignore

/** One .gitignore pattern as a regular expression on paths inside its folder. */
function ignoreRule(line) {
  let p = line.replace(/\r$/, "").replace(/(?<!\\) +$/, "");
  if (!p || p.startsWith("#")) return null;
  const keep = p.startsWith("!");
  if (keep) p = p.slice(1);
  const folder = p.endsWith("/");
  if (folder) p = p.slice(0, -1);
  const anchored = p.includes("/");
  p = p.replace(/^\//, "");
  if (!p) return null;
  let re = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (p.startsWith("**/", i)) { re += "(?:.*/)?"; i += 2; }
    else if (p.startsWith("**", i)) { re += ".*"; i += 1; }
    else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "[" && p.indexOf("]", i + 2) > 0) { const end = p.indexOf("]", i + 2); re += `[${p.slice(i + 1, end).replace(/^!/, "^").replace(/[\\[]/g, "\\$&")}]`; i = end; }
    else { const ch = c === "\\" && i + 1 < p.length ? p[++i] : c; re += /[0-9A-Za-z_/]/.test(ch) ? ch : ch.replace(/[\\^$.*+?()[\]{}|#&~ -]/, "\\$&"); }
  }
  try { return { keep, folder, re: new RegExp(`^${anchored ? "" : "(?:.*/)?"}${re}$`) }; } catch { return null; }
}

/** `ignores(path)` for the .gitignore files of a workspace, given as [path, text] pairs. */
export function gitignore(files) {
  const sets = files.map(([rel, text]) => ({ dir: path.posix.dirname(rel) === "." ? "" : `${path.posix.dirname(rel)}/`, rules: text.split("\n").map(ignoreRule).filter(Boolean) })).sort((a, b) => a.dir.length - b.dir.length);
  const known = new Map(); // folder -> ignored?
  const match = (rel, isFolder) => {
    let ignored = false;
    for (const { dir, rules } of sets) if (rel.startsWith(dir)) for (const r of rules) if ((isFolder || !r.folder) && r.re.test(rel.slice(dir.length))) ignored = !r.keep;
    return ignored;
  };
  // Nothing below an ignored folder can be brought back, as in Git.
  const folder = (dir) => { if (dir === ".") return false; if (!known.has(dir)) known.set(dir, folder(path.posix.dirname(dir)) || match(dir, true)); return known.get(dir); };
  return (rel) => folder(path.posix.dirname(rel)) || match(rel, false);
}
