//! Reading code: which files are code, which are tests, what they define and
//! import, and what must never leave the computer. Used for pinned files, packs
//! and the impact check. Pure: paths and text in, data out.
//!
//! It looks at lines with patterns and does not parse, so it can miss things,
//! such as a file that is loaded by a computed name. The patterns, file
//! extensions and names of secret files are in `code-rules.json`, which the code
//! scan in the page (`src/scan/`) reads too, so a new language needs no code.
//!
//! Secrets are kept out in two ways:
//!   - `is_secret_file`: files that exist to hold secrets, such as .env or a
//!     private key. They are never read into a pack and cannot be pinned.
//!   - `redact`: values in other files that look like a password, key or token
//!     are replaced. It prefers to replace too much. It cannot recognise every
//!     secret, such as a password in the middle of a sentence.

use crate::util::{base_name, ext_name, is_true, list, parent_of, text};
use indexmap::{IndexMap, IndexSet};
use regex::{Captures, Regex, RegexBuilder};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock};

struct Rules {
    code_ext: HashSet<String>,
    skip: Vec<Regex>,
    tests: Vec<Regex>,
    not_tests: Regex,
    secret_names: Vec<Regex>,
    secret_except: Regex,
    secret_values: Vec<Regex>,
    secret_assign: Vec<Regex>,
    not_secret: Regex,
    secret_bare: Regex,
    bare_ext: HashSet<String>,
    symbols: HashMap<String, Vec<Regex>>,
    owners: HashMap<String, Vec<Regex>>,
    blocks: HashMap<String, String>,
    imports: HashMap<String, Vec<Regex>>,
    by_name: HashMap<String, Arc<ByName>>,
    routes: Vec<Regex>,
    not_symbols: HashSet<String>,
    stop_words: HashSet<String>,
}

/// A language where a file uses another by naming its type, without an import line.
struct ByName {
    group: String,
    type_: Regex,
    space: Regex,
    use_: Option<Regex>,
}

static RULES: LazyLock<Rules> = LazyLock::new(|| {
    let rules: Value = serde_json::from_str(include_str!("code-rules.json")).expect("code-rules.json is valid");
    let one = |r: &Value| RegexBuilder::new(r.as_str().unwrap_or_else(|| text(r, "re"))).case_insensitive(is_true(r, "i")).build().expect("code-rules.json has valid patterns");
    let all = |r: &Value| -> Vec<Regex> { r.as_array().into_iter().flatten().map(one).collect() };
    let words = |key: &str| -> HashSet<String> { list(&rules, key).iter().filter_map(|v| v.as_str().map(String::from)).collect() };
    let by_ext = |key: &str| -> HashMap<String, Vec<Regex>> {
        let groups = rules[key].as_object().into_iter().flatten();
        groups.flat_map(|(exts, r)| exts.split(' ').map(|e| (e.to_string(), all(r))).collect::<Vec<_>>()).collect()
    };
    let by_name = rules["byName"].as_object().into_iter().flatten().flat_map(|(exts, r)| {
        let rule = Arc::new(ByName { group: exts.clone(), type_: one(&r["type"]), space: one(&r["space"]), use_: r.get("use").map(one) });
        exts.split(' ').map(move |e| (e.to_string(), rule.clone())).collect::<Vec<_>>()
    });
    let blocks = rules["blocks"].as_object().into_iter().flatten().flat_map(|(exts, how)| exts.split(' ').map(|e| (e.to_string(), how.as_str().unwrap_or("").to_string())));
    Rules {
        owners: by_ext("owners"), blocks: blocks.collect(),
        by_name: by_name.collect(),
        code_ext: words("codeExt"), skip: all(&rules["skip"]), tests: all(&rules["tests"]), not_tests: one(&rules["notTests"]),
        secret_names: all(&rules["secretNames"]), secret_except: one(&rules["secretNamesExcept"]), secret_values: all(&rules["secretValues"]), secret_assign: all(&rules["secretAssign"]),
        not_secret: one(&rules["secretAssignExcept"]),
        secret_bare: one(&rules["secretBare"]), bare_ext: words("secretBareExt"), symbols: by_ext("symbols"), imports: by_ext("imports"), routes: all(&rules["routes"]),
        not_symbols: words("notSymbols"), stop_words: words("stopWords"),
    }
});

fn ext_of(rel: &str) -> String {
    ext_name(rel).to_lowercase()
}

pub fn lines_of(text: &str) -> impl Iterator<Item = &str> {
    text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l))
}

fn any(rules: &[Regex], rel: &str) -> bool {
    rules.iter().any(|r| r.is_match(rel))
}

/// Source code worth reading: not generated, not a lock file, not a secret.
pub fn is_code(rel: &str) -> bool {
    RULES.code_ext.contains(&ext_of(rel)) && !any(&RULES.skip, rel) && !is_secret_file(rel)
}

pub fn is_test(rel: &str) -> bool {
    any(&RULES.tests, rel) && !RULES.not_tests.is_match(rel)
}

pub fn is_secret_file(rel: &str) -> bool {
    any(&RULES.secret_names, rel) && !RULES.secret_except.is_match(rel)
}

/// Fingerprint of a file's content. Line endings do not count: Git may change them between computers.
pub fn fingerprint(bytes: &[u8]) -> String {
    let mut hash = Sha256::new();
    let mut rest = bytes;
    while let Some(at) = rest.windows(2).position(|w| w == b"\r\n") {
        hash.update(&rest[..at]);
        rest = &rest[at + 1..];
    }
    hash.update(rest);
    hash.finalize().iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// Rough number of tokens a model needs: about one for 3.5 bytes of code or English text.
pub fn tokens_of(text: &str) -> usize {
    (text.len() * 2).div_ceil(7)
}

// ----------------------------------------------------------------- secrets

const HIDDEN: &str = "[removed]";

/// A reference to a secret kept elsewhere, such as `${TOKEN}` or an environment variable's name.
fn is_reference(v: &str) -> bool {
    static NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[A-Z][0-9A-Z]*(_[0-9A-Z]+)+$").unwrap());
    v.contains("${") || v.contains("{{") || v.starts_with('<') || v.starts_with("[removed") || NAME.is_match(v)
}

fn looks_random(v: &str) -> bool {
    v.bytes().any(|b| b.is_ascii_uppercase()) && v.bytes().any(|b| b.is_ascii_lowercase()) && v.bytes().filter(u8::is_ascii_digit).count() >= 3
}

/// Replace values that look like secrets. Returns the text and how many were replaced.
pub fn redact(rel: &str, text: &str) -> (String, usize) {
    static KEY_END: LazyLock<Regex> = LazyLock::new(|| Regex::new("^-----END [0-9A-Za-z ]*-----").unwrap());
    static LONG: LazyLock<Regex> = LazyLock::new(|| Regex::new("[0-9A-Za-z+/_-]{32,}").unwrap());
    let bare = RULES.bare_ext.contains(&ext_of(rel));
    let (mut count, mut in_key) = (0, false);
    let mut out: Vec<String> = Vec::new();
    for line in text.split('\n') {
        if in_key {
            in_key = !line.contains("-----END ");
            continue;
        }
        let mut line = line.to_string();
        if let Some(begin) = line.find("-----BEGIN ").filter(|b| line[*b..].contains("PRIVATE KEY")) {
            let end = line[begin..].find("-----END ").map(|e| begin + e);
            in_key = end.is_none();
            count += 1;
            line = format!("{}{HIDDEN}{}", &line[..begin], end.map_or(String::new(), |e| KEY_END.replace(&line[e..], "").into_owned()));
        }
        for r in &RULES.secret_values {
            line = r.replace_all(&line, |_: &Captures| { count += 1; HIDDEN }).into_owned();
        }
        for r in RULES.secret_assign.iter().chain(bare.then_some(&RULES.secret_bare)) {
            line = r
                .replace_all(&line, |m: &Captures| {
                    if is_reference(&m[2]) || RULES.not_secret.is_match(&m[1]) {
                        return m[0].to_string();
                    }
                    count += 1;
                    format!("{}{HIDDEN}{}", &m[1], &m[3])
                })
                .into_owned();
        }
        line = LONG
            .replace_all(&line, |m: &Captures| {
                if !looks_random(&m[0]) {
                    return m[0].to_string();
                }
                count += 1;
                HIDDEN.into()
            })
            .into_owned();
        out.push(line);
    }
    (out.join("\n"), count)
}

// ------------------------------------------------------- what a file holds

fn each_match(rules: Option<&Vec<Regex>>, text: &str, mut found: impl FnMut(&Captures, usize, &str)) {
    let Some(rules) = rules else { return };
    for (i, line) in lines_of(text).enumerate() {
        for m in rules.iter().flat_map(|r| r.captures_iter(line)) {
            found(&m, i, line);
        }
    }
}

pub struct Symbol {
    pub line: usize,
    pub name: String,
    pub text: String,
}

/// Names a file defines, in order.
pub fn symbols_of(rel: &str, text: &str) -> Vec<Symbol> {
    let mut out: Vec<Symbol> = Vec::new();
    each_match(RULES.symbols.get(&ext_of(rel)), text, |m, i, line| {
        if !RULES.not_symbols.contains(&m[1]) && out.last().is_none_or(|s| s.line != i + 1) {
            out.push(Symbol { line: i + 1, name: m[1].into(), text: line.trim_end().into() });
        }
    });
    out
}

/// Lines that say whose the functions below or on them are, such as `impl Store` in Rust: line and name.
pub fn owners_of(rel: &str, text: &str) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    each_match(RULES.owners.get(&ext_of(rel)), text, |m, i, _| out.push((i + 1, m[1].into())));
    out
}

/// How a block ends in this language: "braces", "indent" or "sql" (`blocks` in code-rules.json).
/// A file that is not code, such as a Makefile, goes by its indentation.
pub fn blocks_of(rel: &str) -> &'static str {
    let ext = ext_of(rel);
    RULES.blocks.get(&ext).map_or(if RULES.code_ext.contains(&ext) { "braces" } else { "indent" }, String::as_str)
}

/// API routes a file defines, such as `GET /users`.
pub fn routes_of(text: &str) -> IndexSet<String> {
    let mut out = IndexSet::new();
    each_match(Some(&RULES.routes), text, |m, _, _| {
        if m[2].starts_with('/') {
            let method = m[1].to_uppercase();
            let any = ["ROUTE", "HANDLE", "REQUEST", "ALL", "ANY"].iter().any(|w| method.contains(w));
            out.insert(format!("{} {}", if any { "ANY" } else { &method }, &m[2]));
        }
    });
    out
}

fn singular(w: &str) -> String {
    if w.len() > 4 && w.ends_with('s') && !w.ends_with("ss") { w[..w.len() - 1].into() } else { w.into() }
}

/// Lower-case words of a name or sentence: "signInForm" gives sign, in, form. "sign-in" also gives signin.
pub fn words_of(text: &str) -> IndexSet<String> {
    static RUN: LazyLock<Regex> = LazyLock::new(|| Regex::new("[0-9A-Za-z]+(?:[-_][0-9A-Za-z]+)*").unwrap());
    static HUMP: LazyLock<Regex> = LazyLock::new(|| Regex::new("([a-z0-9])([A-Z])").unwrap());
    static CAPS: LazyLock<Regex> = LazyLock::new(|| Regex::new("([A-Z])([A-Z][a-z])").unwrap());
    let mut out = IndexSet::new();
    for run in RUN.find_iter(text) {
        let split = HUMP.replace_all(run.as_str(), "$1-$2");
        let split = CAPS.replace_all(&split, "$1-$2").to_lowercase();
        let parts: Vec<&str> = split.split(['-', '_']).filter(|p| !p.is_empty()).collect();
        out.extend(parts.iter().map(|p| singular(p)));
        if parts.len() > 1 && parts.len() < 4 {
            out.insert(singular(&parts.concat()));
        }
    }
    out
}

pub fn is_search_word(w: &str) -> bool {
    w.len() > 2 && !RULES.stop_words.contains(w) && !w.bytes().all(|b| b.is_ascii_digit())
}

// ----------------------------------------------------------------- imports

const JS_ENDS: &[&str] = &[
    "", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".vue", ".svelte", ".css", ".scss", ".json", ".dart", ".rb", ".h", ".hpp", ".php", "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs",
];

/// Join and tidy a relative path. A path that leaves the top folder keeps its "..", so it matches no file.
fn join_rel(base: &str, rel: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for p in base.split('/').chain(rel.split('/')) {
        match p {
            "" | "." => {}
            ".." if parts.last().is_some_and(|l| *l != "..") => drop(parts.pop()),
            p => parts.push(p),
        }
    }
    parts.join("/")
}

/// `use a::{b, c::d}` as a list of paths; `as` names and `*` are dropped.
fn rust_paths(spec: &str) -> Vec<String> {
    let Some(open) = spec.find('{') else {
        let name = spec.split(" as ").next().unwrap_or(spec).trim_end_matches([' ', '\t']);
        let name = name.strip_suffix("::*").or_else(|| name.strip_suffix("::")).unwrap_or(name);
        return vec![name.trim().to_string()];
    };
    let (before, mut depth, mut parts, mut part) = (&spec[..open], 0, Vec::new(), String::new());
    for c in spec[open + 1..].chars() {
        match c {
            '}' if depth == 0 => break,
            ',' if depth == 0 => {
                parts.push(std::mem::take(&mut part));
                continue;
            }
            '{' => depth += 1,
            '}' => depth -= 1,
            _ => {}
        }
        part.push(c);
    }
    parts.push(part);
    parts.iter().map(|p| p.trim()).filter(|p| !p.is_empty()).flat_map(|p| rust_paths(&format!("{before}{p}"))).collect()
}

/// The first namespace a file declares, or "".
fn space_of<'t>(rule: &ByName, text: &'t str) -> &'t str {
    lines_of(text).find_map(|l| rule.space.captures(l)).map_or("", |m| m.get(1).map_or("", |g| g.as_str()))
}

fn first_group<'t>(rule: &Regex, line: &'t str) -> Option<&'t str> {
    rule.captures(line)?.get(1).map(|g| g.as_str())
}

/// Finds which files of the workspace a file imports.
///
/// C# names a namespace and not a file, and Java and Kotlin need no import inside
/// a package. There, a file uses the files that declare the types it names, when
/// it can see their namespace. This misses extension methods, which are called
/// without naming their class, and counts a type that is only named in a text.
pub struct ImportFinder<'a> {
    files: IndexSet<&'a str>,
    /// Last path part without extension, lower case, and the paths that have it.
    tails: HashMap<String, Vec<&'a str>>,
    /// Folders and the Go files in them.
    folders: IndexMap<&'a str, Vec<&'a str>>,
    /// Language and type name, and the files that declare it with their namespace.
    types: HashMap<(&'static str, String), Vec<(&'a str, String)>>,
    /// Namespaces of "global using" lines.
    everywhere: HashSet<String>,
}

fn stem_of(rel: &str) -> &str {
    let base = base_name(rel);
    &base[..base.len() - ext_name(rel).len()]
}

impl<'a> ImportFinder<'a> {
    /// Takes every code file: path and text.
    pub fn new<T: AsRef<str>>(code: &[(&'a str, T)]) -> Self {
        let mut finder = ImportFinder { files: code.iter().map(|(p, _)| *p).collect(), tails: HashMap::new(), folders: IndexMap::new(), types: HashMap::new(), everywhere: HashSet::new() };
        for (path, text) in code {
            let Some(rule) = RULES.by_name.get(&ext_of(path)) else { continue };
            let text = text.as_ref();
            let (space, mut own) = (space_of(rule, text), IndexSet::new());
            for line in lines_of(text) {
                own.extend(first_group(&rule.type_, line));
                if line.trim_start_matches([' ', '\t']).strip_prefix("global").is_some_and(|r| r.starts_with([' ', '\t'])) {
                    finder.everywhere.extend(rule.use_.as_ref().and_then(|u| first_group(u, line)).map(String::from));
                }
            }
            for name in own {
                finder.types.entry((rule.group.as_str(), name.into())).or_default().push((path, space.into()));
            }
        }
        for f in &finder.files {
            finder.tails.entry(stem_of(f).to_lowercase()).or_default().push(f);
            if f.ends_with(".go") && !is_test(f) {
                finder.folders.entry(parent_of(f)).or_default().push(f);
            }
        }
        finder
    }

    /// The first of these paths that exists.
    fn first(&self, paths: impl IntoIterator<Item = String>) -> Vec<&'a str> {
        paths.into_iter().find_map(|p| self.files.get(p.as_str()).copied()).into_iter().collect()
    }

    /// Files whose path ends with these parts, ignoring case. At least `min` parts must agree, or all when there are fewer.
    fn tail(&self, parts: &[&str], exts: &[&str], min: usize) -> Vec<&'a str> {
        let want: Vec<String> = parts.iter().map(|p| p.to_lowercase()).collect();
        let fits = |f: &&&str| {
            if !exts.contains(&ext_of(f).as_str()) {
                return false;
            }
            let low = f[..f.len() - ext_name(f).len()].to_lowercase();
            let have: Vec<&str> = low.split('/').collect();
            let same = want.iter().rev().zip(have.iter().rev()).take_while(|(a, b)| a == *b).count();
            same >= min || same == have.len()
        };
        want.last().and_then(|w| self.tails.get(w)).into_iter().flatten().filter(fits).copied().collect()
    }

    pub fn imports_of(&self, rel: &str, text: &str) -> IndexSet<&'a str> {
        let mut found = IndexSet::new();
        each_match(RULES.imports.get(&ext_of(rel)), text, |m, _, _| found.extend(self.resolve(rel, m[1].trim()).into_iter().filter(|f| *f != rel)));
        if let Some(rule) = RULES.by_name.get(&ext_of(rel)) {
            found.extend(self.named(rule, text).into_iter().filter(|f| *f != rel));
        }
        found
    }

    /// Files that declare a type this text names and can see, in the order of the names.
    fn named(&self, rule: &'static ByName, text: &str) -> Vec<&'a str> {
        static NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new("[0-9A-Za-z_]+").unwrap());
        let own = space_of(rule, text);
        let uses: HashSet<&str> = lines_of(text).filter_map(|l| first_group(rule.use_.as_ref()?, l)).chain(self.everywhere.iter().map(String::as_str)).collect();
        // C# also sees the namespaces around its own: Shop.Data sees Shop.
        let sees = |space: &str, name: &str| {
            let around = || space.is_empty() || own.strip_prefix(space).is_some_and(|r| r.starts_with('.')) || uses.contains(space) || text.contains(&format!("{space}.{name}"));
            space == own || (rule.use_.is_some() && around())
        };
        let (mut seen, mut out) = (HashSet::new(), Vec::new());
        for line in lines_of(text) {
            let start = line.trim_start_matches([' ', '\t']);
            if start.starts_with('*') || start.starts_with("/*") {
                continue; // inside a comment
            }
            for name in NAME.find_iter(line.split("//").next().unwrap_or("")).map(|m| m.as_str()).filter(|n| seen.insert(*n)) {
                let files = self.types.get(&(rule.group.as_str(), name.to_string())).into_iter().flatten();
                out.extend(files.filter(|(_, space)| sees(space, name)).map(|(path, _)| *path));
            }
        }
        out
    }

    fn near(&self, base: &str, spec: &str) -> Vec<&'a str> {
        static JS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\.[cm]?jsx?$").unwrap());
        let p = join_rel(base, spec);
        let short = JS.replace(&p, "").into_owned();
        self.first(JS_ENDS.iter().map(|e| format!("{p}{e}")).chain(JS_ENDS.iter().map(|e| format!("{short}{e}"))))
    }

    fn resolve(&self, rel: &str, spec: &str) -> Vec<&'a str> {
        let (ext, dir) = (ext_of(rel), parent_of(rel));
        let or = |a: Vec<&'a str>, b: &dyn Fn() -> Vec<&'a str>| if a.is_empty() { b() } else { a };
        match ext.as_str() {
            ".rs" => return rust_paths(spec).iter().flat_map(|p| self.rust(rel, &p.split("::").collect::<Vec<_>>())).collect(),
            ".py" => {
                let name = spec.trim_start_matches('.');
                let dots = spec.len() - name.len();
                let parts: Vec<&str> = name.split('.').filter(|p| !p.is_empty()).collect();
                if dots == 0 {
                    return self.tail(&parts, &[".py"], parts.len()).into_iter().take(1).collect();
                }
                let base = join_rel(dir, &format!("{}{}", "../".repeat(dots - 1), parts.join("/")));
                return self.first([format!("{base}.py"), format!("{base}/__init__.py")]);
            }
            ".go" => {
                let mut fits: Vec<_> = self.folders.iter().filter(|(d, _)| !d.is_empty() && (spec == **d || spec.strip_suffix(**d).is_some_and(|s| s.ends_with('/')))).collect();
                fits.sort_by_key(|(d, _)| std::cmp::Reverse(d.len()));
                return fits.first().map_or_else(Vec::new, |(_, files)| (*files).clone());
            }
            ".java" | ".kt" | ".scala" => {
                let parts: Vec<&str> = spec.split('.').filter(|p| !p.is_empty()).collect();
                return if parts.len() > 1 { self.tail(&parts, &[".java", ".kt", ".scala"], parts.len()) } else { Vec::new() };
            }
            ".php" if spec.contains('\\') => return self.tail(&spec.split('\\').filter(|p| !p.is_empty()).collect::<Vec<_>>(), &[".php"], 2),
            ".c" | ".h" | ".cc" | ".cpp" | ".hpp" => return or(self.near(dir, spec), &|| self.first([spec.to_string(), format!("include/{spec}"), format!("src/{spec}")])),
            _ => {}
        }
        if let Some(rest) = spec.strip_prefix("@/").or_else(|| spec.strip_prefix("~/")) {
            return or(self.near("src", rest), &|| self.near("", rest));
        }
        if let Some(rest) = spec.strip_prefix('/') {
            return or(self.near("", rest), &|| self.near("public", rest));
        }
        // A bare name is a package, except in these languages, where it is a file next to this one.
        let bare_is_file = matches!(ext.as_str(), ".php" | ".rb" | ".dart" | ".css" | ".scss" | ".less" | ".html");
        if (spec.starts_with('.') || bare_is_file) && !spec.contains(':') { self.near(dir, spec) } else { Vec::new() }
    }

    /// `crate::a::b::C` is a/b.rs, a/b/mod.rs, a.rs or a/mod.rs, whichever exists first.
    fn rust(&self, rel: &str, parts: &[&str]) -> Vec<&'a str> {
        let (own, dir) = (base_name(rel), parent_of(rel));
        let rest = &parts[1..];
        let root = match parts[0] {
            "super" if own == "mod.rs" => Some(parent_of(dir).to_string()),
            "super" => Some(dir.to_string()),
            "self" if matches!(own, "mod.rs" | "lib.rs" | "main.rs") => Some(dir.to_string()),
            "self" => Some(join_rel(dir, stem_of(own))),
            "crate" => format!("/{rel}").rfind("/src/").map(|at| rel[..at + 3].to_string()), // up to and including "src"
            // Another crate of this workspace, as tests and binaries use: my_app::auth is <my-app or app>/src/auth.rs.
            other => self.files.iter().filter(|f| **f == "src/lib.rs" || f.ends_with("/src/lib.rs")).map(|f| parent_of(f)).find(|r| match parent_of(r) {
                "" => !matches!(other, "std" | "core" | "alloc") && !rest.is_empty(),
                folder => {
                    let name = base_name(folder).replace('-', "_");
                    other == name || other.strip_suffix(&name).is_some_and(|o| o.ends_with('_'))
                }
            }).map(String::from),
        };
        let Some(root) = root else { return Vec::new() };
        for n in (1..=rest.len()).rev() {
            let p = join_rel(&root, &rest[..n].join("/"));
            let hit = self.first([format!("{p}.rs"), format!("{p}/mod.rs")]);
            if !hit.is_empty() {
                return hit;
            }
        }
        Vec::new()
    }
}

// -------------------------------------------------------------- .gitignore

struct IgnoreRule {
    keep: bool,
    folder: bool,
    re: Regex,
}

/// One .gitignore pattern as a regular expression on paths inside its folder.
fn ignore_rule(line: &str) -> Option<IgnoreRule> {
    let line = line.strip_suffix('\r').unwrap_or(line);
    let bare = line.trim_end_matches(' ');
    let line = if bare.ends_with('\\') && bare.len() < line.len() { &line[..=bare.len()] } else { bare };
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let (keep, line) = line.strip_prefix('!').map_or((false, line), |l| (true, l));
    let (folder, line) = line.strip_suffix('/').map_or((false, line), |l| (true, l));
    let anchored = line.contains('/');
    let p: Vec<char> = line.strip_prefix('/').unwrap_or(line).chars().collect();
    if p.is_empty() {
        return None;
    }
    let mut re = String::from(if anchored { "^" } else { "^(?:.*/)?" });
    let mut i = 0;
    while i < p.len() {
        let set_end = (p[i] == '[').then(|| (i + 2..p.len()).find(|j| p[*j] == ']')).flatten();
        if p[i..].starts_with(&['*', '*', '/']) {
            re += "(?:.*/)?";
            i += 2;
        } else if p[i..].starts_with(&['*', '*']) {
            re += ".*";
            i += 1;
        } else if p[i] == '*' {
            re += "[^/]*";
        } else if p[i] == '?' {
            re += "[^/]";
        } else if let Some(end) = set_end {
            let set: String = p[i + 1..end].iter().collect();
            let (not, set) = set.strip_prefix('!').map_or(("", set.as_str()), |s| ("^", s));
            re += &format!("[{not}{}]", set.replace('\\', "\\\\").replace('[', "\\["));
            i = end;
        } else {
            if p[i] == '\\' && i + 1 < p.len() {
                i += 1;
            }
            re += &regex::escape(&p[i].to_string());
        }
        i += 1;
    }
    Regex::new(&(re + "$")).ok().map(|re| IgnoreRule { keep, folder, re })
}

/// The .gitignore files of a workspace.
pub struct Ignores {
    sets: Vec<(String, Vec<IgnoreRule>)>,
    known: HashMap<String, bool>,
}

impl Ignores {
    /// From pairs of path and text.
    pub fn new<'a>(files: impl Iterator<Item = (&'a str, String)>) -> Self {
        let mut sets: Vec<_> = files.map(|(rel, text)| (rel[..rel.len() - base_name(rel).len()].to_string(), text.split('\n').filter_map(ignore_rule).collect::<Vec<_>>())).collect();
        sets.sort_by_key(|(dir, _)| dir.len());
        Ignores { sets, known: HashMap::new() }
    }

    fn matches(&self, rel: &str, is_folder: bool) -> bool {
        let mut ignored = false;
        for (dir, rules) in &self.sets {
            let Some(inside) = rel.strip_prefix(dir.as_str()) else { continue };
            for r in rules {
                if (is_folder || !r.folder) && r.re.is_match(inside) {
                    ignored = !r.keep;
                }
            }
        }
        ignored
    }

    /// Nothing below an ignored folder can be brought back, as in Git.
    fn folder(&mut self, dir: &str) -> bool {
        if dir.is_empty() {
            return false;
        }
        if let Some(known) = self.known.get(dir) {
            return *known;
        }
        let ignored = self.folder(parent_of(dir)) || self.matches(dir, true);
        self.known.insert(dir.into(), ignored);
        ignored
    }

    pub fn has(&mut self, rel: &str) -> bool {
        self.folder(parent_of(rel)) || self.matches(rel, false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_what_repopack_missed() {
        let names = |rel: &str, text: &str| symbols_of(rel, text).into_iter().map(|s| s.name).collect::<Vec<_>>();
        assert_eq!(names("a.rs", "pub(crate) async fn read_all() {}\nstruct Entry;"), ["read_all", "Entry"]);
        assert_eq!(names("a.ts", "export const signIn = async () => {\n  if (x) {\n}\nclass A {\n  async load(id) {"), ["signIn", "A", "load"]);
    }

    #[test]
    fn hides_secrets_and_keeps_references() {
        let hidden = |s: &str| redact("a.ts", s).0;
        assert_eq!(hidden("const dbPassword = \"hunter22\";"), "const dbPassword = \"[removed]\";");
        assert_eq!(hidden("key: process.env.API_KEY, secret: \"JWT_SECRET\""), "key: process.env.API_KEY, secret: \"JWT_SECRET\"");
        assert_eq!(redact("a.pem.txt", "a\n-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----\nb"), ("a\n[removed]\nb".into(), 1));
        assert!(is_secret_file("config/.env.local") && !is_secret_file(".env.example"));
    }

    #[test]
    fn hides_known_keys_and_not_budgets() {
        let hidden = |s: &str| redact("a.ts", s).0;
        // A budget of tokens is a number, not a token.
        for plain in ["TokenBudget = \"unlimited\"", "token_count: \"three hundred\"", "token: process.env.TOKEN", "password: ${DB_PASSWORD}", "const tokens = countTokens(text);"] {
            assert_eq!(hidden(plain), plain);
        }
        assert_eq!(hidden("tokenLimitKey = \"abcdef123\""), "tokenLimitKey = \"[removed]\"");
        // Put together here, so that scanners of this repository do not take the samples for real keys.
        for key in [["AKIA", "IOSFODNN7EXAMPLE"].concat(), format!("ghp_{}", "a1B2".repeat(9)), format!("sk-{}{}", "ant-api03-", "a1B2c3D4".repeat(5))] {
            assert_eq!(hidden(&format!("use({key})")), "use([removed])");
        }
        assert!(!redact("a.yaml", "url: postgres://me:pass1234@host/db").0.contains("pass1234"));
        assert_eq!(redact("a.yaml", "password: ${DB_PASSWORD}").0, "password: ${DB_PASSWORD}");
        assert!([".env", "a/.env.local", "id_rsa", "server.pem"].iter().all(|f| is_secret_file(f)) && !is_secret_file("src/env.ts"));
    }

    #[test]
    fn follows_imports_in_other_languages() {
        let finder = ImportFinder::new(&["src/lib.rs", "src/db/mod.rs", "app/a.py", "app/b.py", "web/src/x.ts", "web/src/y/index.ts"].map(|p| (p, "")));
        let of = |rel: &str, text: &str| finder.imports_of(rel, text).into_iter().collect::<Vec<_>>();
        assert_eq!(of("src/lib.rs", "use crate::db::{Pool, self};"), ["src/db/mod.rs"]);
        assert_eq!(of("app/a.py", "from .b import c"), ["app/b.py"]);
        assert_eq!(of("web/src/x.ts", "import z from './y'\nimport react from 'react'"), ["web/src/y/index.ts"]);
    }

    #[test]
    fn follows_imports() {
        let finder = ImportFinder::new(&["core/src/lib.rs", "core/src/a.rs", "core/src/b/mod.rs", "core/src/bin/x.rs"].map(|p| (p, "")));
        let of = |rel: &str, text: &str| finder.imports_of(rel, text).into_iter().collect::<Vec<_>>();
        assert_eq!(of("core/src/lib.rs", "use crate::{a::Thing, b::{self, c}};"), ["core/src/a.rs", "core/src/b/mod.rs"]);
        assert_eq!(of("core/src/bin/x.rs", "use my_core::a::Thing;"), ["core/src/a.rs"]);
    }

    #[test]
    fn follows_types_where_no_file_is_imported() {
        let code = [("Core/User.cs", "namespace Shop.Core;\npublic record User(int Id);\n"), ("Core/Store.cs", "namespace Shop.Core;\nclass Store { User Find() => null; }\n"), ("Other/User.cs", "namespace Other;\nclass User {}\n"), ("App.cs", "using Shop.Core;\n// Store\nclass App { User u; }\n")];
        let finder = ImportFinder::new(&code);
        let of = |i: usize| finder.imports_of(code[i].0, code[i].1).into_iter().collect::<Vec<_>>();
        assert_eq!(of(1), ["Core/User.cs"]);
        assert_eq!(of(3), ["Core/User.cs"]);
        let code = [
            ("Core/User.cs", "\u{feff}namespace Shop.Core;\npublic sealed record User(int Id);\n"), ("Core/Data/Store.cs", "namespace Shop.Core.Data;\npublic partial class Store { public User Find() => null; }\n"),
            ("Other/User.cs", "namespace Other;\nclass User {}\n"), ("App/Global.cs", "global using Shop.Core.Data;\n"), ("App/Main.cs", "namespace App;\n// asks the User\nclass Main { Store s; }\n"),
            ("App/Full.cs", "namespace App;\nclass Full { Shop.Core.User u; }\n"), ("j/a/Order.java", "package a;\npublic class Order {}\n"), ("j/a/Cart.java", "package a;\nclass Cart { Order o; }\n"), ("j/b/Order.kt", "package b\ndata class Order(val id: Int)\n"),
        ];
        let finder = ImportFinder::new(&code);
        let of = |i: usize| finder.imports_of(code[i].0, code[i].1).into_iter().collect::<Vec<_>>();
        assert_eq!(of(1), ["Core/User.cs"], "a namespace around its own, and not the User of another project");
        assert_eq!(of(4), ["Core/Data/Store.cs"], "through a global using; a comment does not count");
        assert_eq!(of(5), ["Core/User.cs"]);
        assert_eq!(of(7), ["j/a/Order.java"]);
    }

    #[test]
    fn line_endings_do_not_change_a_fingerprint() {
        assert_eq!(fingerprint(b"a\r\nb\r\n"), fingerprint(b"a\nb\n"));
        assert_ne!(fingerprint(b"a\rb"), fingerprint(b"a\nb"));
    }
}
