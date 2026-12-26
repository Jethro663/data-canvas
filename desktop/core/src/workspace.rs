//! Workspace store: everything J-D-C knows about one design folder.
//!
//! The files in the folder are the source of truth. This keeps an index in
//! memory (titles, ids, revisions, search text, links, problems), built when
//! the folder opens and refreshed when files change, whether the change came
//! from the app, the `jdc` command or another program.
//!
//! Item types are decided by file name: `*.md` is a document, `*.board.json` a
//! system design board, `*.erd.json` a data model. In `jdc/`, or in the top
//! folder of an older project (layout.rs), `links.json` and `jdc.json` hold typed
//! links and the workspace's name, and `pins/*.json` the code files pinned to an
//! item, one file per item.
//! Other files are listed and can be read or written as raw text.
//!
//! Safety rules:
//!   - every write goes through `write_raw`: atomic, checked against the
//!     caller's revision when given, previous bytes kept in `.jdc/history`;
//!   - the version before an outside edit is kept there too;
//!   - deletes move files to `.jdc/trash`.
//!
//! All methods block and expect the caller to hold a lock, so two changes
//! never interleave.

use crate::code::{Ignores, ImportFinder, is_code, is_secret_file, is_test, lines_of, routes_of};
use crate::frontmatter;
use crate::parts::Part;
use crate::{impact, layout, pack, pins, sqlite};
use crate::schemas::{self, FORMAT_VERSION, SCHEMAS, check_semantics, validate};
use crate::timeline::{is_entry_path, parse_entry, refuse_entry};
use crate::trace;
use crate::util::*;
use indexmap::{IndexMap, IndexSet};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use regex::Regex;
use serde_json::{Map, Value, json};
use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{self, AtomicUsize};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};
use std::io::{self, ErrorKind, Write};
use std::{fs, thread};

// Settings a developer may want to change.

/// Folders never looked into: dependencies, version control, build output, J-D-C's own data.
const IGNORED_DIRS: &[&str] = &[".git", ".hg", ".svn", "node_modules", ".jdc", "dist", "build", "vendor", ".venv", "venv", "target", "__pycache__", ".next", ".cache"];
/// Files listed that are not part of the canvas, such as code. Documents, boards
/// and ERDs do not count, so that a large codebase never hides them.
const MAX_FILES: usize = 20_000;
/// Stop looking after this many files of any kind: someone opened a whole disk.
const MAX_WALK: usize = 200_000;
/// Larger text files are listed, but not indexed.
const MAX_INDEX_BYTES: u64 = 2 * 1024 * 1024;
/// Old versions kept per file: the newest ones, and before those one per hour of
/// work, up to the limit. Boards save every few seconds, so keeping only the
/// newest would lose yesterday's version within minutes.
const HISTORY_NEWEST: usize = 20;
const HISTORY_LIMIT: usize = 100;
/// Longest name, in bytes, of a file or folder made from another name. File systems allow 255.
const MAX_NAME: usize = 200;
/// Longer code files are left out of packs and the impact check.
const MAX_CODE_BYTES: u64 = 400 * 1024;
/// Text of code sent to the page for one scan. A project with more is read in part, and the page says so.
const MAX_SCAN_BYTES: u64 = 60 * 1024 * 1024;
/// How long a file must be quiet before an outside change is read.
const SETTLE: Duration = Duration::from_millis(150);
/// How often to look for changes where the system cannot report them.
const POLL: Duration = Duration::from_secs(2);
const TEXT_EXT: &[&str] = &[".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".csv", ".sql", ".mmd", ".js", ".mjs", ".ts", ".tsx", ".jsx", ".css", ".html", ".xml", ".svg", ".php", ".py", ".sh", ".bat", ".toml", ".ini",
    ".mts", ".cts", ".cjs", ".vue", ".svelte", ".scss", ".less", ".rs", ".go", ".rb", ".java", ".kt", ".cs", ".swift", ".scala", ".dart", ".c", ".h", ".cc", ".cpp", ".hpp", ".prisma", ".graphql", ".proto", ".ps1"];

macro_rules! re {
    ($name:ident, $pattern:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).unwrap());
    };
}
// Styles and data say nothing about tables, routes or parts, so a scan gets them without their text.
re!(NO_SCAN_TEXT, r"(?i)\.(css|scss|less|json)$");
re!(SCAN_ANYWAY, r"(?i)(^|/)(package|composer)\.json$");
re!(TEXT_NAME, r"(?i)(^|/)(readme|license|agents|claude)(\.[0-9A-Za-z_]+)?$|(^|/)(\.gitignore|dockerfile|makefile)$");
re!(HEADING, r"(?m)^#\s+([^\r\n\u{2028}\u{2029}]+)");
re!(MD_EXT, r"(?i)\.(md|markdown)$");
re!(CODE_BLOCK, r"(?s)```.*?```");
re!(CODE_FENCE, r"```[0-9A-Za-z_]*");
re!(MD_LINK, r"!?\[([^\]]*)\]\([^)]*\)");
re!(FILE_LINK, r"(?i)\]\(([^)\s#]+\.(?:md|markdown|board\.json|erd\.json))(?:#[^)]*)?\)");
re!(ID_LINK, r"\[\[([0-9A-Za-z_:.-]+)\]\]");
re!(TMP_FILE, r"\.jdc-tmp-[0-9a-f]+$");
re!(ITEM_EXT, r"(\.board\.json|\.erd\.json|\.[^./]+)$");

pub fn item_type_of(rel: &str) -> &'static str {
    let base = base_name(rel).to_lowercase();
    let own = layout::inner(rel);
    match own {
        "jdc.json" => "workspace",
        "links.json" => "links",
        _ if own.strip_prefix("pins/").is_some_and(|name| !name.contains('/') && name.len() > 5 && name.ends_with(".json")) => "pins",
        _ if base.ends_with(".board.json") => "board",
        _ if base.ends_with(".erd.json") => "erd",
        _ if is_entry_path(rel) => "timeline",
        _ if base.ends_with(".md") || base.ends_with(".markdown") => "doc",
        _ => "file",
    }
}

pub fn is_item(kind: &str) -> bool {
    matches!(kind, "doc" | "board" | "erd")
}

fn is_text_path(rel: &str) -> bool {
    TEXT_EXT.contains(&ext_name(rel).to_lowercase().as_str()) || TEXT_NAME.is_match(rel)
}

pub fn is_ignored(rel: &str) -> bool {
    rel.split('/').any(|p| IGNORED_DIRS.contains(&p)) || TMP_FILE.is_match(rel)
}

/// Plain words of a Markdown body for search (cheap, not a full renderer).
/// Hyphens and underscores inside a word stay, so "user_id" can be found.
fn markdown_text(body: &str) -> String {
    let s = CODE_BLOCK.replace_all(body, |m: &regex::Captures| CODE_FENCE.replace_all(&m[0], " ").into_owned());
    let s = MD_LINK.replace_all(&s, "$1");
    // Each run of marks becomes one space. A single - or _ inside a word stays.
    let mut out = String::with_capacity(s.len());
    let mut before = ' ';
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        let class: &[char] = if MARKS.contains(&c) { MARKS } else if DASHES.contains(&c) { DASHES } else { &[] };
        if class.is_empty() {
            out.push(c);
            before = c;
            continue;
        }
        let mut last = c;
        let mut run = 1;
        while let Some(n) = chars.next_if(|n| class.contains(n)) {
            last = n;
            run += 1;
        }
        let in_word = class == DASHES && before.is_alphanumeric() && chars.peek().is_some_and(|n| n.is_alphanumeric());
        match (in_word, run) {
            (true, 1) => out.push(c),
            (true, _) => out.push_str("  "),
            _ => out.push(' '),
        }
        before = last;
    }
    out
}

const MARKS: &[char] = &['#', '>', '*', '`', '|', '~'];
const DASHES: &[char] = &['-', '_'];

/// A mention of another item found in a file's content.
struct Ref {
    /// true: `target` is an item id. false: it is a file path.
    is_id: bool,
    target: String,
    from_card: bool,
}

/// Join a link in the file `from` to its folder and remove `.` and `..`.
pub fn resolve_link(from: &str, link: &str) -> String {
    let mut parts: Vec<&str> = parent_of(from).split('/').filter(|p| !p.is_empty()).collect();
    for p in link.split('/') {
        match p {
            "" | "." => {}
            ".." if parts.last().is_some_and(|l| *l != "..") => drop(parts.pop()),
            p => parts.push(p),
        }
    }
    parts.join("/")
}

/// Relative file links and `[[id]]` mentions inside a Markdown body.
fn markdown_refs(body: &str, from: &str) -> Vec<Ref> {
    let is_url = |t: &str| t.split_once(':').is_some_and(|(s, _)| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphabetic()));
    let files = FILE_LINK.captures_iter(body).filter(|m| !is_url(&m[1])).map(|m| Ref { is_id: false, target: resolve_link(from, &decode(&m[1])), from_card: false });
    let ids = ID_LINK.captures_iter(body).map(|m| Ref { is_id: true, target: m[1].to_string(), from_card: false });
    files.chain(ids).collect()
}

/// What the API shows of a file in lists. Written to JSON straight from the
/// index: the UI asks for the whole list after every change, so it must be quick.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row<'a> {
    id: Option<&'a str>,
    path: &'a str,
    #[serde(rename = "type")]
    kind_of_file: &'a str,
    title: &'a str,
    kind: Option<&'a str>,
    status: Option<&'a str>,
    tags: &'a [Value],
    rev: &'a str,
    size: u64,
    mtime: f64,
    errors: &'a [String],
    problem_count: usize,
    /// The item's pinned code changed since it was last checked.
    stale: bool,
}

/// Every folder and file, for the explorer.
#[derive(serde::Serialize)]
pub struct Tree<'a> {
    dirs: &'a BTreeSet<String>,
    files: Vec<Row<'a>>,
}

/// Parts of a file with their fingerprints.
pub type FoundParts = Arc<[(Part, String)]>;

/// What the index knows about one file.
pub struct Entry {
    pub path: String,
    pub kind_of_file: &'static str,
    pub id: Option<String>,
    /// The id in the file, when another file already uses it. `id` is then made from the path.
    taken_id: Option<String>,
    pub title: String,
    pub rev: String,
    mtime: f64,
    size: u64,
    pub kind: Option<String>,
    pub status: Option<String>,
    pub tags: Vec<Value>,
    refs: Vec<Ref>,
    /// The typed links in links.json.
    links: Vec<Value>,
    pub errors: Vec<String>,
    problems: Vec<Value>,
    criteria: (usize, usize),
    /// Path and text in lower case, separated by a line break, for search.
    haystack: String,
    /// Last known content, None for binary and very large files.
    pub bytes: Option<Arc<[u8]>>,
    /// See `code::fingerprint`. Worked out when a pin asks for it.
    pub fingerprint: OnceLock<String>,
    /// Parts that pins asked for, with their fingerprints (see `found` in pins.rs), so an unchanged file is read once.
    pub parts: Mutex<HashMap<String, FoundParts>>,
}

impl Entry {
    fn blank(rel: &str) -> Entry {
        Entry {
            path: rel.into(), kind_of_file: item_type_of(rel), id: None, taken_id: None, title: base_name(rel).into(), rev: String::new(), mtime: 0.0, size: 0,
            kind: None, status: None, tags: Vec::new(), refs: Vec::new(), links: Vec::new(), errors: Vec::new(), problems: Vec::new(), criteria: (0, 0), haystack: String::new(), bytes: None, fingerprint: OnceLock::new(), parts: Mutex::default(),
        }
    }

    /// Read and describe one file. None when it is gone or cannot be read.
    fn read(root: &Path, rel: &str) -> Option<Entry> {
        let abs = join(root, rel);
        let meta = fs::symlink_metadata(&abs).ok().filter(fs::Metadata::is_file)?;
        let kind_of_file = item_type_of(rel);
        let mut e = Entry { mtime: mtime_ms(&meta), size: meta.len(), ..Entry::blank(rel) };
        let mut text = String::new();
        if (kind_of_file != "file" || is_text_path(rel)) && e.size <= MAX_INDEX_BYTES {
            let bytes: Arc<[u8]> = fs::read(&abs).ok()?.into();
            e.rev = revision_of(&bytes);
            text = e.describe(&String::from_utf8_lossy(&bytes));
            e.bytes = Some(bytes);
        } else {
            e.rev = format!("m{:x}-{:x}", e.mtime.round() as u64, e.size);
        }
        e.haystack = format!("{rel}\n{text}").to_lowercase();
        if e.id.is_none() && kind_of_file != "file" {
            e.id = Some(format!("path:{rel}"));
        }
        Some(e)
    }

    /// Fill in everything that comes from the content. Returns the text to search.
    fn describe(&mut self, text: &str) -> String {
        match self.kind_of_file {
            "file" => return if text.len() < 200_000 { text.to_string() } else { String::new() },
            "timeline" => {
                // No refs: an entry tells what was true then. It must not keep an item from being deleted.
                let (fm, body) = frontmatter::split(text);
                let meta = Value::Object(frontmatter::parse(fm));
                self.id = some_text(&meta, "id").map(String::from);
                if let Some(title) = meta.get("title").map(plain).filter(|t| !t.is_empty()) {
                    self.title = title;
                }
                return format!("{}\n{}", self.title, markdown_text(body));
            }
            "doc" => {
                let (fm, body) = frontmatter::split(text);
                let meta = frontmatter::parse(fm);
                let get = |k: &str| meta.get(k).map(plain).filter(|s| !s.is_empty());
                self.id = meta.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
                self.title = get("title").or_else(|| HEADING.captures(body).map(|m| m[1].trim().to_string())).unwrap_or_else(|| MD_EXT.replace(base_name(&self.path), "").into_owned());
                self.kind = get("type").or(Some("doc".into()));
                self.status = get("status");
                self.tags = match meta.get("tags") {
                    Some(Value::Array(a)) => a.clone(),
                    Some(Value::String(s)) if !s.is_empty() => vec![json!(s)],
                    _ => Vec::new(),
                };
                self.refs = markdown_refs(body, &self.path);
                if self.kind.as_deref() == Some("requirement") {
                    self.criteria = trace::count_criteria(body);
                }
                return format!("{}\n{}", self.title, markdown_text(body));
            }
            _ => {}
        }
        let data: Value = match serde_json::from_str(strip_bom(text)) {
            Ok(v) => v,
            Err(e) => {
                self.errors.push(format!("Invalid JSON: {e}"));
                return String::new();
            }
        };
        self.errors = validate(&SCHEMAS[self.kind_of_file], &data);
        if let Some(v) = data.get("formatVersion").and_then(Value::as_f64).filter(|v| *v > FORMAT_VERSION as f64) {
            self.errors.push(format!("formatVersion {v} is newer than this app supports ({FORMAT_VERSION}); the app will not save it."));
        }
        match self.kind_of_file {
            "workspace" => {
                self.id = Some("workspace".into());
                self.title = some_text(&data, "name").unwrap_or("Workspace").into();
                return String::new();
            }
            "links" => {
                self.id = Some("links".into());
                self.title = "Links".into();
                self.links = list(&data, "links").to_vec();
                return String::new();
            }
            "pins" => {
                self.title = format!("Pinned code of {}", plain(&data["item"]));
                return String::new();
            }
            _ => {}
        }
        self.id = some_text(&data, "id").map(String::from);
        if let Some(title) = some_text(&data, "title") {
            self.title = title.into();
        }
        self.status = some_text(&data, "status").map(String::from);
        self.kind = Some(self.kind_of_file.into());
        self.tags = list(&data, "tags").to_vec();
        if self.errors.is_empty() {
            self.problems = check_semantics(self.kind_of_file, &data);
        }
        let mut words = vec![self.title.as_str(), text_of(&data, "description")];
        for n in list(&data, "nodes") {
            words.extend([text_of(n, "label"), text_of(n, "text")]);
            if let Some(target) = some_text(n, "ref") {
                self.refs.push(Ref { is_id: true, target: target.into(), from_card: true });
            }
        }
        words.extend(list(&data, "edges").iter().map(|e| text_of(e, "label")));
        for en in list(&data, "entities") {
            words.extend([text_of(en, "name"), text_of(en, "description")]);
            for f in list(en, "fields") {
                words.extend([text_of(f, "name"), text_of(f, "type"), text_of(f, "note")]);
            }
        }
        for r in list(&data, "relationships") {
            words.extend([text_of(r, "name"), text_of(r, "note")]);
        }
        words.join("\n")
    }

    /// The parsed content of a JSON item, None when it is not valid JSON.
    pub fn data(&self) -> Option<Value> {
        if matches!(self.kind_of_file, "doc" | "file" | "timeline") {
            return None;
        }
        serde_json::from_str(strip_bom(&String::from_utf8_lossy(self.bytes.as_deref()?))).ok()
    }

    /// What the API tells about an item, without its content.
    fn public(&self, stale: &HashSet<String>) -> Map<String, Value> {
        match serde_json::to_value(self.row(stale)) {
            Ok(Value::Object(map)) => map,
            _ => unreachable!("a struct becomes an object"),
        }
    }

    /// `stale` holds the ids of all stale items; lists work it out once.
    fn row(&self, stale: &HashSet<String>) -> Row<'_> {
        Row {
            id: self.id.as_deref(), path: &self.path, kind_of_file: self.kind_of_file, title: &self.title, kind: self.kind.as_deref(), status: self.status.as_deref(), tags: &self.tags,
            rev: &self.rev, size: self.size, mtime: self.mtime, errors: &self.errors, problem_count: self.problems.len(), stale: self.id.as_ref().is_some_and(|id| stale.contains(id)),
        }
    }

    /// Key of this item in the graph.
    pub fn key(&self) -> String {
        self.id.clone().unwrap_or_else(|| format!("path:{}", self.path))
    }
}

/// Same as `util::text`; `text` is a common variable name in this file.
fn text_of<'a>(v: &'a Value, key: &str) -> &'a str {
    text(v, key)
}

fn invalid(message: impl Into<String>) -> JdcError {
    err("INVALID_INPUT", message)
}

/// Refuse a document status or kind outside the documented lists. For agents
/// only: the app's own editors offer the lists as menus.
fn check_doc_meta(status: Option<&Value>, kind: Option<&Value>) -> Result<()> {
    for (what, value, allowed) in [("Status", status, schemas::statuses()), ("Kind", kind, schemas::doc_kinds())] {
        if let Some(v) = value.filter(|v| !v.is_null() && !allowed.contains(v)) {
            return Err(invalid(format!("{what} must be one of: {} (got \"{}\").", schemas::names(allowed), plain(v))));
        }
    }
    Ok(())
}

/// An agent's edit must not add structural errors, such as an edge to a
/// missing node. Errors the file already had are tolerated, so other things
/// can still be fixed. People may pass through a half-finished state, so edits
/// from the app's own editors skip this check.
fn reject_new_errors(kind: &str, before: Option<&Value>, after: &Value) -> Result<()> {
    let errors = |data: &Value| -> Vec<String> { check_semantics(kind, data).iter().filter(|p| text(p, "severity") == "error").map(|p| text(p, "message").to_string()).collect() };
    let had = before.map(errors).unwrap_or_default();
    let added: Vec<String> = errors(after).into_iter().filter(|m| !had.contains(m)).collect();
    if added.is_empty() {
        return Ok(());
    }
    let what = if kind == "erd" { "model" } else { "board" };
    Err(invalid(format!("The change would break the {what}; nothing was saved: {}", added[0])).with("errors", added))
}

fn is_missing(v: Option<&Value>) -> bool {
    v.is_none_or(|v| v.is_null() || v == "")
}

/// Give ids to the objects of a list that have none.
fn ensure_ids(owner: &mut Value, key: &str, prefix: &str) {
    for x in owner.get_mut(key).and_then(Value::as_array_mut).into_iter().flatten() {
        if let Some(o) = x.as_object_mut()
            && is_missing(o.get("id"))
        {
            o.insert("id".into(), json!(new_id(prefix)));
        }
    }
}

fn fill_ids(kind: &str, data: &mut Value) {
    if kind == "board" {
        ensure_ids(data, "nodes", "n");
        ensure_ids(data, "edges", "e");
        return;
    }
    ensure_ids(data, "entities", "ent");
    for en in data.get_mut("entities").and_then(Value::as_array_mut).into_iter().flatten() {
        if let Some(o) = en.as_object_mut()
            && o.get("fields").is_none_or(Value::is_null)
        {
            o.insert("fields".into(), json!([]));
        }
        ensure_ids(en, "fields", "f");
        ensure_ids(en, "indexes", "idx");
    }
    ensure_ids(data, "relationships", "rel");
}

/// Receives change events for the UI.
pub type Emit = Arc<dyn Fn(Value) + Send + Sync>;

/// What the watcher asks of the workspace.
pub enum Outside {
    /// These paths changed.
    Changed(Vec<String>),
    /// Look at everything.
    Poll,
    /// The system stopped reporting changes; from now on `Poll` arrives every 2 s.
    WatchFailed(String),
}

enum Signal {
    Path(PathBuf),
    Everything,
    Failed(String),
}

pub struct Workspace {
    root: PathBuf,
    index: IndexMap<String, Entry>,
    /// Positions in `index` sorted by path. Sorting as people expect is slow,
    /// so it is done once, and again only after files came or went.
    order: OnceLock<Vec<usize>>,
    by_id: HashMap<String, String>,
    /// Files whose id another file uses (`taken_id`).
    clashes: BTreeSet<String>,
    dirs: BTreeSet<String>,
    truncated: bool,
    emit: Emit,
    watcher: Option<RecommendedWatcher>,
    watch_error: Option<String>,
    /// Set for a review draft: also find history and trash of the real workspace.
    pub fallback_root: Option<PathBuf>,
}

impl Workspace {
    // ------------------------------------------------------------ lifecycle

    pub fn open(root: &Path, emit: Emit) -> Result<Workspace> {
        let root = absolute(root);
        if !root.is_dir() {
            return Err(err("NOT_FOUND", format!("Folder not found: {}", root.display())));
        }
        let mut ws = Workspace { root, index: IndexMap::new(), order: OnceLock::new(), by_id: HashMap::new(), clashes: BTreeSet::new(), dirs: BTreeSet::new(), truncated: false, emit, watcher: None, watch_error: None, fallback_root: None };
        ws.refresh("");
        Ok(ws)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    // What review.rs needs to compare two workspaces.

    pub fn files(&self) -> impl Iterator<Item = &str> {
        self.index.keys().map(String::as_str)
    }

    pub fn dirs(&self) -> &BTreeSet<String> {
        &self.dirs
    }

    pub fn has(&self, rel: &str) -> bool {
        self.index.contains_key(rel)
    }

    pub fn rev(&self, rel: &str) -> Option<&str> {
        self.index.get(rel).map(|e| e.rev.as_str())
    }

    /// Content of a text file, None for binary and very large files.
    pub fn bytes(&self, rel: &str) -> Option<&[u8]> {
        self.index.get(rel)?.bytes.as_deref()
    }

    /// Content of a file that is valid text, None for everything else.
    pub fn text(&self, rel: &str) -> Option<&str> {
        std::str::from_utf8(self.bytes(rel)?).ok()
    }

    pub fn id_and_title(&self, rel: &str) -> (Option<&str>, &str) {
        self.index.get(rel).map_or((None, ""), |e| (e.id.as_deref(), &e.title))
    }

    /// Title of a file for a person. A pins file only knows the id of its item.
    pub fn title_for_person(&self, rel: &str) -> String {
        let Some(e) = self.index.get(rel) else { return String::new() };
        let item = if e.kind_of_file == "pins" { e.data().and_then(|d| self.index.get(self.by_id.get(text_of(&d, "item"))?)) } else { None };
        item.map_or_else(|| e.title.clone(), |i| format!("Pinned code of \"{}\"", i.title))
    }

    /// Read one file again without announcing it or keeping its old version.
    pub fn reload(&mut self, rel: &str) {
        self.forget(rel);
        if let Some(e) = Entry::read(&self.root, rel) {
            self.remember(e);
            self.add_parents(rel);
        }
    }

    /// Start of the path of J-D-C's own files: "jdc/", or "" in a project with the old layout.
    pub fn home(&self) -> &'static str {
        layout::home(self)
    }

    /// Path of the manifest in use, whether it is there or not.
    fn manifest_path(&self) -> &'static str {
        if self.has("jdc/jdc.json") || !self.has("jdc.json") { "jdc/jdc.json" } else { "jdc.json" }
    }

    /// Path of the links file in use. While a move into `jdc/` is half done, the
    /// manifest and the links can be in different places.
    fn links_path(&self) -> String {
        let home = self.home();
        let other = if home.is_empty() { layout::HOME } else { "" };
        let place = |home: &str| format!("{home}links.json");
        if !self.has(&place(home)) && self.index.get(&place(other)).is_some_and(|e| e.errors.is_empty()) { place(other) } else { place(home) }
    }

    /// The typed links between items.
    pub fn links(&self) -> &[Value] {
        self.index.get(&self.links_path()).map_or(&[], |e| &e.links)
    }

    /// Create the manifest, links.json, AGENTS.md and the standard folders where they are missing.
    pub fn init(&mut self, name: Option<&str>, agents_guide: &str) -> Result<()> {
        let name = name.map_or_else(|| self.folder_name(), String::from);
        let manifest = json!({ "formatVersion": FORMAT_VERSION, "id": new_id("ws"), "name": name, "created": iso_now(), "settings": {} });
        let links = json!({ "formatVersion": FORMAT_VERSION, "links": [] });
        let home = self.home();
        let own = |name: &str| format!("{home}{name}");
        for (file, bytes) in [(own("jdc.json"), file_json(&manifest)), (own("links.json"), file_json(&links)), ("AGENTS.md".into(), agents_guide.as_bytes().to_vec())] {
            if !join(&self.root, &file).exists() {
                self.write_raw(&file, &bytes, "app", None)?;
            }
        }
        for dir in ["docs", "boards", "models", "assets"] {
            fs::create_dir_all(join(&self.root, &own(dir)))?;
        }
        self.refresh("");
        self.emit_tree();
        Ok(())
    }

    fn folder_name(&self) -> String {
        self.root.file_name().map_or_else(|| self.root.to_string_lossy().into_owned(), |n| n.to_string_lossy().into_owned())
    }

    /// The app must read the workspace's summary again.
    fn emit_layout(&self) {
        (self.emit)(json!({ "type": "workspace", "root": self.root.to_string_lossy() }));
    }

    fn emit_tree(&self) {
        (self.emit)(json!({ "type": "tree" }));
    }

    /// All files and folders below `start` on disk, in name order.
    fn walk(&mut self, start: &str) -> (Vec<String>, Vec<String>) {
        let (mut files, mut dirs) = (Vec::new(), Vec::new());
        let (mut looked, mut other) = (0, 0);
        let mut todo = vec![start.to_string()];
        while let Some(dir) = todo.pop() {
            self.watch_dir(&dir); // before reading it, so nothing added meanwhile is missed
            let Ok(entries) = fs::read_dir(join(&self.root, &dir)) else { continue };
            let mut entries: Vec<_> = entries.flatten().map(|e| (e.file_name().to_string_lossy().into_owned(), e.file_type())).collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            let mut below = Vec::new();
            for (name, kind) in entries {
                let Ok(kind) = kind else { continue };
                let rel = if dir.is_empty() { name.clone() } else { format!("{dir}/{name}") };
                if kind.is_dir() && !IGNORED_DIRS.contains(&name.as_str()) {
                    dirs.push(rel.clone());
                    below.push(rel);
                } else if kind.is_file() && TMP_FILE.is_match(&name) {
                    remove_old_temp(&join(&self.root, &rel));
                } else if kind.is_file() {
                    if looked >= MAX_WALK {
                        self.truncated = true;
                        return (files, dirs);
                    }
                    looked += 1;
                    if item_type_of(&rel) == "file" {
                        if other >= MAX_FILES {
                            self.truncated = true;
                            continue;
                        }
                        other += 1;
                    }
                    files.push(rel);
                }
            }
            todo.extend(below.into_iter().rev());
        }
        (files, dirs)
    }

    /// Make the index match the disk below the folder `start` ("" for all).
    /// Files with the same time and size are not read again.
    /// Returns what was removed, and the paths that were changed and added.
    fn refresh(&mut self, start: &str) -> (Vec<Entry>, Vec<String>, Vec<String>) {
        if start.is_empty() {
            self.truncated = false;
        }
        let (files, dirs) = self.walk(start);
        let below = |p: &str| start.is_empty() || p.strip_prefix(start).is_some_and(|r| r.starts_with('/'));
        self.dirs.retain(|d| !below(d));
        self.dirs.extend(dirs);
        if !start.is_empty() {
            self.dirs.insert(start.into());
        }
        let on_disk: HashSet<&str> = files.iter().map(String::as_str).collect();
        let gone: Vec<String> = self.index.keys().filter(|p| below(p) && !on_disk.contains(p.as_str())).cloned().collect();
        let removed: Vec<Entry> = gone.iter().filter_map(|p| self.forget(p)).collect();
        let stale: Vec<String> = files
            .iter()
            .filter(|p| self.index.get(*p).is_none_or(|e| fs::metadata(join(&self.root, p)).map_or(true, |m| mtime_ms(&m) != e.mtime || m.len() != e.size)))
            .cloned()
            .collect();
        let (mut changed, mut added) = (Vec::new(), Vec::new());
        for e in read_all(&self.root, &stale) {
            let path = e.path.clone();
            match self.index.get(&path) {
                Some(old) if old.rev == e.rev => {}
                Some(_) => changed.push(path),
                None => added.push(path),
            }
            self.keep_outside_version(&e);
            self.remember(e);
        }
        (removed, changed, added)
    }

    // ------------------------------------------------------------- watching

    /// Report outside changes to `handler`, a moment after they happen. The
    /// handler returns false once this workspace is no longer open.
    pub fn watch(&mut self, handler: impl Fn(Outside) -> bool + Send + 'static) {
        let (tx, rx) = channel();
        let started = self.start_watcher(tx);
        if let Err(e) = &started {
            self.watch_error = Some(e.to_string());
            self.watcher = None;
        }
        let root = self.watch_root();
        thread::spawn(move || settle_changes(&rx, &root, started.is_err(), &handler));
    }

    /// macOS reports real paths, so /var/x arrives as /private/var/x.
    fn watch_root(&self) -> PathBuf {
        if cfg!(target_os = "macos") { fs::canonicalize(&self.root).unwrap_or_else(|_| self.root.clone()) } else { self.root.clone() }
    }

    fn start_watcher(&mut self, tx: Sender<Signal>) -> notify::Result<()> {
        self.watcher = Some(notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            let signals = match event {
                Err(e) => vec![Signal::Failed(e.to_string())],
                Ok(e) if e.need_rescan() => vec![Signal::Everything],
                Ok(e) if matches!(e.kind, EventKind::Access(_)) => Vec::new(), // reading is not a change
                Ok(e) => e.paths.into_iter().map(Signal::Path).collect(),
            };
            for s in signals {
                let _ = tx.send(s);
            }
        })?);
        let root = self.watch_root();
        if !cfg!(target_os = "linux") {
            return self.watcher.as_mut().map_or(Ok(()), |w| w.watch(&root, RecursiveMode::Recursive));
        }
        // Linux counts watched folders against a limit, so leave out ignored ones.
        for rel in std::iter::once(String::new()).chain(self.dirs.clone()) {
            match self.watcher.as_mut().map(|w| w.watch(&join(&root, &rel), RecursiveMode::NonRecursive)) {
                Some(Err(e)) if !matches!(e.kind, notify::ErrorKind::PathNotFound) => return Err(e),
                _ => {}
            }
        }
        Ok(())
    }

    /// Linux: watch a folder that appeared or was replaced. Watching twice does no harm.
    fn watch_dir(&mut self, rel: &str) {
        if cfg!(target_os = "linux")
            && let Some(w) = &mut self.watcher
        {
            let _ = w.watch(&join(&self.root, rel), RecursiveMode::NonRecursive);
        }
    }

    /// Bring the index up to date after changes by other programs.
    pub fn outside_change(&mut self, change: Outside) {
        let paths = match change {
            Outside::Changed(paths) => paths,
            Outside::Poll => vec![String::new()],
            Outside::WatchFailed(message) => {
                self.watch_error = Some(message);
                self.watcher = None;
                return;
            }
        };
        let home = self.home();
        let (mut new_tree, mut gone) = (false, Vec::new());
        for rel in paths {
            new_tree |= self.outside_path(&rel, &mut gone);
        }
        self.keep_deleted(gone);
        if new_tree {
            self.emit_tree();
        }
        if home != self.home() {
            self.emit_layout(); // for example, Git switched to a version with the other layout
        }
    }

    fn announce(&self, kind: &str, path: &str, id: Option<&str>, actor: &str) {
        let rev = self.index.get(path).map(|e| e.rev.as_str());
        let mut event = json!({ "type": kind, "path": path, "id": id, "actor": actor });
        if let Some(rev) = rev {
            event["rev"] = json!(rev);
        }
        (self.emit)(event);
    }

    /// Look at one file before changing it: another program may have written it
    /// a moment ago, and building on the old content would undo that.
    fn catch_up(&mut self, rel: &str) {
        self.outside_change(Outside::Changed(vec![rel.into()]));
    }

    /// Another program deleted these files. The index still had their content, so
    /// put it in the trash. A file that was only moved is not deleted. Other kinds
    /// of files, such as source code, are left to Git.
    fn keep_deleted(&self, gone: Vec<Entry>) {
        let moved = |e: &Entry| self.index.values().any(|o| o.rev == e.rev) || e.id.as_ref().is_some_and(|id| self.by_id.contains_key(id));
        for e in gone {
            let Some(bytes) = e.bytes.as_ref().filter(|b| e.kind_of_file != "file" && !b.is_empty()) else { continue };
            // A folder that cannot be read right now, or an unplugged drive, is not a deletion.
            let missing = |p: &Path| fs::symlink_metadata(p).is_err_and(|e| e.kind() == ErrorKind::NotFound);
            if self.root.is_dir() && missing(&join(&self.root, &e.path)) && !moved(&e) {
                let _ = self.to_trash(&e.path, e.id.as_deref(), "outside", |file| fs::write(file, bytes));
            }
        }
    }

    /// Look at one path again. Returns true when files or folders were added or removed.
    /// Files that are no longer there are added to `gone`.
    fn outside_path(&mut self, rel: &str, gone: &mut Vec<Entry>) -> bool {
        if !rel.is_empty() && is_ignored(rel) {
            return false;
        }
        let meta = fs::symlink_metadata(join(&self.root, rel)).ok().filter(|_| self.spelled_so(rel));
        if meta.as_ref().is_some_and(fs::Metadata::is_dir) {
            let dirs = self.dirs.clone();
            let (removed, changed, added) = self.refresh(rel);
            for e in &removed {
                self.announce("removed", &e.path, e.id.as_deref(), "outside");
            }
            for p in &changed {
                self.announce("changed", p, self.index[p].id.as_deref(), "outside");
            }
            let new_tree = !removed.is_empty() || !added.is_empty() || dirs != self.dirs;
            gone.extend(removed);
            return new_tree;
        }
        if meta.is_none() {
            let below = format!("{rel}/");
            let paths: Vec<String> = self.index.keys().filter(|p| *p == rel || p.starts_with(&below)).cloned().collect();
            let dirs = self.dirs.len();
            self.dirs.retain(|d| d != rel && !d.starts_with(&below));
            for e in paths.iter().filter_map(|p| self.forget(p)).collect::<Vec<_>>() {
                self.announce("removed", &e.path, e.id.as_deref(), "outside");
                gone.push(e);
            }
            return !paths.is_empty() || dirs != self.dirs.len();
        }
        let Some(e) = Entry::read(&self.root, rel) else { return false };
        let old = self.index.get(rel).map(|old| old.rev.clone());
        if old.as_ref() == Some(&e.rev) {
            return false; // our own save, or nothing new
        }
        self.keep_outside_version(&e);
        self.remember(e);
        self.add_parents(rel);
        self.announce("changed", rel, self.index[rel].id.as_deref(), "outside");
        old.is_none()
    }

    /// Is `rel` on disk with exactly this spelling? Windows and macOS find
    /// "case.md" when the file is really "Case.md", so after such a rename the
    /// event for the old name must count as a removal, not as a second file.
    fn spelled_so(&self, rel: &str) -> bool {
        use unicode_normalization::UnicodeNormalization;
        if cfg!(target_os = "linux") {
            return true;
        }
        let mut dir = self.root.clone();
        for part in rel.split('/').filter(|p| !p.is_empty()) {
            let same = |n: std::ffi::OsString| n.to_string_lossy().nfc().eq(part.nfc());
            if !fs::read_dir(&dir).is_ok_and(|mut d| d.any(|e| e.is_ok_and(|e| same(e.file_name())))) {
                return false;
            }
            dir.push(part);
        }
        true
    }

    /// Before the index forgets what a file held, keep that version if another program replaced it.
    fn keep_outside_version(&self, new: &Entry) {
        if let Some(old) = self.index.get(&new.path).filter(|old| old.rev != new.rev)
            && let Some(bytes) = &old.bytes
        {
            let _ = self.save_history(&old.path, bytes, "outside");
        }
    }

    // ---------------------------------------------------------------- index

    fn forget(&mut self, rel: &str) -> Option<Entry> {
        self.order = OnceLock::new();
        self.clashes.remove(rel);
        let e = self.index.shift_remove(rel)?;
        if let Some(id) = &e.id {
            self.release_id(id, rel);
        }
        Some(e)
    }

    /// `rel` no longer uses this id. If another file was waiting for it, that one gets it now.
    fn release_id(&mut self, id: &str, rel: &str) {
        if self.by_id.get(id).is_none_or(|p| p != rel) {
            return;
        }
        self.by_id.remove(id);
        let heir = self.clashes.iter().find(|p| self.index.get(*p).is_some_and(|e| e.taken_id.as_deref() == Some(id))).cloned();
        let Some(e) = heir.as_ref().and_then(|p| self.index.get_mut(p)) else { return };
        self.by_id.remove(&format!("path:{}", e.path));
        self.by_id.insert(id.into(), e.path.clone());
        self.clashes.remove(&e.path);
        e.id = e.taken_id.take();
        e.problems.retain(|p| !text(p, "message").starts_with(&format!("Id \"{id}\" is also used by ")));
    }

    fn remember(&mut self, mut e: Entry) {
        let rel = e.path.clone();
        self.clashes.remove(&rel);
        if let Some(old) = self.index.get(&rel).and_then(|o| o.id.clone()) {
            if e.id.as_ref() == Some(&old) {
                self.by_id.remove(&old); // taken again below
            } else {
                self.release_id(&old, &rel);
            }
        }
        if let Some(id) = e.id.clone() {
            if let Some(other) = self.by_id.get(&id).filter(|p| **p != rel) {
                e.problems.push(json!({ "severity": "error", "message": format!("Id \"{id}\" is also used by {other}. Give one of them a new id.") }));
                e.id = Some(format!("path:{rel}"));
                e.taken_id = Some(id.clone());
                self.clashes.insert(rel.clone());
            }
            self.by_id.insert(e.id.clone().unwrap_or(id), rel.clone());
        }
        if self.index.insert(rel, e).is_none() {
            self.order = OnceLock::new();
        }
    }

    fn add_parents(&mut self, rel: &str) {
        let mut dir = parent_of(rel);
        while !dir.is_empty() {
            self.dirs.insert(dir.into());
            dir = parent_of(dir);
        }
    }

    // -------------------------------------------------------------- queries

    pub fn summary(&self) -> Value {
        let manifest = self.index.get(self.manifest_path());
        let initialized = manifest.is_some();
        let manifest = manifest.and_then(Entry::data);
        json!({
            "root": self.root.to_string_lossy(),
            "name": manifest.as_ref().and_then(|m| some_text(m, "name")).map_or_else(|| self.folder_name(), String::from),
            "initialized": initialized,
            "home": self.home(),
            "oldLayout": layout::is_old(self),
            "manifest": manifest,
            "truncated": self.truncated,
            "watching": self.watcher.is_some(),
            "watchError": self.watch_error,
        })
    }

    fn sorted(&self) -> Vec<&Entry> {
        let order = self.order.get_or_init(|| {
            let mut all: Vec<usize> = (0..self.index.len()).collect();
            all.sort_by(|a, b| compare(&self.index[*a].path, &self.index[*b].path));
            all
        });
        order.iter().map(|i| &self.index[*i]).collect()
    }

    fn rows(&self, keep: impl Fn(&&Entry) -> bool) -> Vec<Row<'_>> {
        let stale = pins::stale_ids(self);
        self.sorted().into_iter().filter(keep).map(|e| e.row(&stale)).collect()
    }

    pub fn tree(&self) -> Tree<'_> {
        Tree { dirs: &self.dirs, files: self.rows(|_| true) }
    }

    /// Documents, boards and ERDs, filtered by type, status, tag and kind where given.
    pub fn list_items(&self, want: impl Fn(&str) -> Option<String>) -> Vec<Row<'_>> {
        let (kind_of_file, status, tag, kind) = (want("type"), want("status"), want("tag"), want("kind"));
        let keep = |e: &&Entry| {
            is_item(e.kind_of_file)
                && kind_of_file.as_ref().is_none_or(|t| e.kind_of_file == t)
                && status.as_ref().is_none_or(|s| e.status.as_ref() == Some(s))
                && kind.as_ref().is_none_or(|k| e.kind.as_ref() == Some(k))
                && tag.as_ref().is_none_or(|t| e.tags.iter().any(|x| x == t))
        };
        self.rows(keep)
    }

    /// Find an entry by id or by path. `docs\login.md` and `./docs/login.md` work too.
    pub fn resolve(&self, id_or_path: &str) -> Result<&Entry> {
        if id_or_path.is_empty() {
            return Err(invalid("An item id or path is required."));
        }
        let slashes = id_or_path.replace('\\', "/");
        let typed = slashes.strip_prefix("./").unwrap_or(&slashes);
        self.by_id
            .get(id_or_path)
            .and_then(|p| self.index.get(p))
            .or_else(|| self.index.get(id_or_path))
            .or_else(|| self.index.get(typed))
            .ok_or_else(|| err("NOT_FOUND", format!("No item or file \"{id_or_path}\". Try `jdc item list` or `jdc search`.")))
    }

    fn target_id(&self, r: &Ref) -> String {
        if r.is_id {
            return r.target.clone();
        }
        self.index.get(&r.target).and_then(|e| e.id.clone()).unwrap_or_else(|| format!("missing:{}", r.target))
    }

    /// Links in and out of an item: typed ones from links.json and mentions found in content.
    pub fn links_for(&self, id: &str) -> Value {
        let title = |id: &str| self.by_id.get(id).map(|p| self.index[p].title.as_str());
        let (mut outgoing, mut incoming) = (Vec::new(), Vec::new());
        for l in self.links() {
            for (own, other, label, out) in [("from", "to", "toTitle", &mut outgoing), ("to", "from", "fromTitle", &mut incoming)] {
                if text(l, own) == id {
                    let mut l = l.clone();
                    l["explicit"] = json!(true);
                    l[label] = json!(title(text(&l, other)));
                    out.push(l);
                }
            }
        }
        if let Some(e) = self.by_id.get(id).map(|p| &self.index[p]) {
            for r in &e.refs {
                let to = self.target_id(r);
                outgoing.push(json!({ "from": id, "type": "references", "to": to, "implicit": true, "toTitle": title(&to) }));
            }
        }
        for e in self.index.values().filter(|e| e.id.as_deref() != Some(id)) {
            for _ in e.refs.iter().filter(|r| if r.is_id { r.target == id } else { self.target_id(r) == id }) {
                incoming.push(json!({ "from": e.id, "type": "references", "to": id, "implicit": true, "fromTitle": e.id.as_deref().and_then(title) }));
            }
        }
        json!({ "outgoing": outgoing, "incoming": incoming })
    }

    pub fn all_links(&self) -> Value {
        json!(self.links())
    }

    /// The workspace as a graph: items as nodes, links as edges. A link to
    /// something that does not exist becomes a node with `missing: true`.
    /// Repeated mentions between two items are one edge with a `count`.
    ///   focus     keep only items within `depth` links (0 to 10) of this item
    ///   implicit  false leaves out mentions and keeps only typed links
    pub fn graph(&self, focus: Option<&str>, depth: f64, implicit: bool) -> Result<Value> {
        let mut nodes: IndexMap<String, Value> = IndexMap::new();
        for e in self.index.values().filter(|e| is_item(e.kind_of_file)) {
            nodes.insert(e.key(), json!({ "key": e.key(), "id": e.id, "path": e.path, "type": e.kind_of_file, "title": e.title, "kind": e.kind, "status": e.status, "tags": e.tags, "problemCount": e.problems.len() + e.errors.len() }));
        }
        let mut add_missing = |key: String, label: &str| {
            if !nodes.contains_key(&key) {
                nodes.insert(key.clone(), json!({ "key": key, "id": null, "path": null, "type": "missing", "title": label, "kind": null, "status": null, "tags": [], "problemCount": 0, "missing": true }));
            }
            key
        };
        let mut edges: Vec<Value> = Vec::new();
        for l in self.links() {
            let (Some(from), Some(to)) = (l["from"].as_str(), l["to"].as_str()) else { continue };
            let kind = plain(&l["type"]);
            let key = some_text(l, "id").map_or_else(|| format!("{from}>{kind}>{to}"), String::from);
            let mut edge = json!({ "key": key, "from": add_missing(from.into(), from), "to": add_missing(to.into(), to), "type": l["type"], "explicit": true, "linkId": l["id"] });
            if let Some(note) = some_text(l, "note") {
                edge["note"] = json!(note);
            }
            edges.push(edge);
        }
        let mut folded: HashMap<(String, String), usize> = HashMap::new();
        for e in self.index.values().filter(|e| implicit && is_item(e.kind_of_file)) {
            let from = e.key();
            for r in &e.refs {
                let to = if r.is_id {
                    add_missing(r.target.clone(), &r.target)
                } else {
                    match self.index.get(&r.target).filter(|t| is_item(t.kind_of_file)) {
                        Some(t) => t.key(),
                        None => add_missing(format!("missing:{}", r.target), &r.target),
                    }
                };
                if to == from {
                    continue;
                }
                let via = json!(if r.from_card { "board card" } else if r.is_id { "[[id]] mention" } else { "Markdown link" });
                if let Some(at) = folded.get(&(from.clone(), to.clone())) {
                    let edge = &mut edges[*at];
                    edge["count"] = json!(edge["count"].as_u64().unwrap_or(0) + 1);
                    if let Some(seen) = edge["via"].as_array_mut().filter(|v| !v.contains(&via)) {
                        seen.push(via);
                    }
                    continue;
                }
                folded.insert((from.clone(), to.clone()), edges.len());
                edges.push(json!({ "key": format!("{from}>references>{to}"), "from": from, "to": to, "type": "references", "implicit": true, "count": 1, "via": [via] }));
            }
        }
        let depth = depth.clamp(0.0, 10.0);
        let start = focus.map(|f| self.resolve(f).map(Entry::key)).transpose()?;
        let mut distance: Option<HashMap<String, u32>> = None;
        if let Some(start) = &start {
            let mut near: HashMap<&str, IndexSet<&str>> = HashMap::new();
            for e in &edges {
                near.entry(text(e, "from")).or_default().insert(text(e, "to"));
                near.entry(text(e, "to")).or_default().insert(text(e, "from"));
            }
            let mut keep = HashMap::from([(start.clone(), 0)]);
            let mut frontier = vec![start.as_str()];
            for d in 1..=depth as u32 {
                let mut next = Vec::new();
                for n in frontier.iter().filter_map(|k| near.get(k)).flatten() {
                    if !keep.contains_key(*n) {
                        keep.insert((*n).to_string(), d);
                        next.push(*n);
                    }
                }
                frontier = next;
            }
            distance = Some(keep);
        }
        if let Some(keep) = &distance {
            edges.retain(|e| keep.contains_key(text(e, "from")) && keep.contains_key(text(e, "to")));
        }
        let mut degree: HashMap<&str, u32> = HashMap::new();
        for e in &edges {
            *degree.entry(text(e, "from")).or_default() += 1;
            *degree.entry(text(e, "to")).or_default() += 1;
        }
        let mut out: Vec<Value> = Vec::new();
        for (key, mut n) in nodes {
            if let Some(keep) = &distance {
                let Some(d) = keep.get(&key) else { continue };
                n["distance"] = json!(d);
            }
            n["degree"] = json!(degree.get(key.as_str()).copied().unwrap_or(0));
            out.push(n);
        }
        let path = |n: &Value| n["path"].as_str().unwrap_or("~").to_string();
        out.sort_by(|a, b| compare(&path(a), &path(b)).then_with(|| compare(text(a, "key"), text(b, "key"))));
        let mut graph = json!({ "nodes": out, "edges": edges });
        if let Some(start) = start {
            graph["focus"] = json!(start);
            graph["depth"] = if depth.fract() == 0.0 { json!(depth as u32) } else { json!(depth) };
        }
        Ok(graph)
    }

    /// Requirements with what implements and tests them, plus the gaps (see trace.rs).
    pub fn traceability(&self) -> Result<Value> {
        let name = plain(&self.summary()["name"]);
        Ok(trace::build(&self.graph(None, 1.0, true)?, &name, |key| self.resolve(key).map_or((0, 0), |e| e.criteria)))
    }

    /// Timeline entries, newest first: { id, path, title, at, source, by, items, body }.
    /// `item` (id or path) keeps only entries about that item, which may be deleted by now.
    pub fn timeline(&self, item: Option<&str>, limit: usize) -> Vec<Value> {
        let id = item.map(|i| if self.by_id.contains_key(i) { i } else { self.index.get(i).and_then(|e| e.id.as_deref()).unwrap_or(i) });
        let entries = self.index.values().filter(|e| e.kind_of_file == "timeline").filter_map(|e| Some(parse_entry(&e.path, &e.title, &String::from_utf8_lossy(e.bytes.as_deref()?))));
        let mut out: Vec<Value> = entries.filter(|e| id.is_none_or(|id| list(e, "items").iter().any(|i| i == id))).collect();
        out.sort_by(|a, b| (text_of(b, "at"), text_of(b, "path")).cmp(&(text_of(a, "at"), text_of(a, "path"))));
        out.truncate(limit);
        out
    }

    /// What a timeline entry says about an item: type, id, title and path.
    pub fn facts(&self, id_or_path: &str) -> Result<Value> {
        let e = self.resolve(id_or_path)?;
        Ok(json!({ "type": e.kind_of_file, "id": e.id, "title": e.title, "path": e.path }))
    }

    /// One item with its content, links and problems.
    pub fn read_item(&mut self, id_or_path: &str) -> Result<Value> {
        let rel = self.resolve(id_or_path)?.path.clone();
        // Another program may have saved the file a moment ago. Take that in
        // first, so the content and the revision returned here belong together.
        self.catch_up(&rel);
        let e = self.index.get(&rel).ok_or_else(|| err("NOT_FOUND", format!("\"{rel}\" no longer exists.")))?;
        let mut out = e.public(&pins::stale_ids(self));
        out.insert("problems".into(), json!(e.problems));
        // Text in another encoding counts as binary: showing it as UTF-8 and saving that would damage it.
        if let Some(content) = e.bytes.as_deref().and_then(|b| std::str::from_utf8(b).ok()) {
            out.insert("content".into(), json!(content));
            if matches!(e.kind_of_file, "doc" | "timeline") {
                let (fm, body) = frontmatter::split(content);
                out.insert("frontmatter".into(), Value::Object(frontmatter::parse(fm)));
                out.insert("body".into(), json!(body));
            } else if let Some(data) = e.data() {
                out.insert("data".into(), data);
            }
        } else {
            out.insert("binary".into(), json!(true));
        }
        if let Some(id) = &e.id {
            out.insert("links".into(), self.links_for(id));
        }
        Ok(Value::Object(out))
    }

    /// Items that contain every word of `query`, best match first.
    pub fn search(&self, query: &str, kind_of_file: Option<&str>, limit: usize) -> Value {
        let query = query.to_lowercase();
        let terms: Vec<&str> = query.split_whitespace().collect();
        if terms.is_empty() {
            return json!([]);
        }
        let mut hits: Vec<(usize, &Entry)> = Vec::new();
        for e in self.index.values().filter(|e| kind_of_file.is_none_or(|t| e.kind_of_file == t)) {
            if !terms.iter().all(|t| e.haystack.contains(t)) {
                continue;
            }
            let title = e.title.to_lowercase();
            let path = e.path.to_lowercase();
            let score = |t: &&str| usize::from(title.contains(*t)) * 10 + usize::from(path.contains(*t)) * 4 + e.haystack.matches(*t).take(10).count();
            hits.push((terms.iter().map(score).sum(), e));
        }
        hits.sort_by_key(|h| std::cmp::Reverse(h.0));
        hits.truncate(limit);
        let stale = pins::stale_ids(self);
        let shown = hits.into_iter().map(|(score, e)| {
            let mut out = e.public(&stale);
            out.insert("score".into(), json!(score));
            out.insert("matches".into(), json!(self.matching_lines(e, &terms)));
            Value::Object(out)
        });
        shown.collect()
    }

    /// Up to three lines of an item that contain a search word.
    fn matching_lines(&self, e: &Entry, terms: &[&str]) -> Vec<String> {
        // The index keeps lower-case text only. Describe the content again for
        // the few items shown, instead of holding every text twice in memory.
        let Some(bytes) = &e.bytes else { return Vec::new() };
        let again = Entry::blank(&e.path).describe(&String::from_utf8_lossy(bytes));
        let has_term = |l: &&str| { let low = l.to_lowercase(); terms.iter().any(|t| low.contains(t)) };
        again.split('\n').filter(has_term).take(3).map(|l| cut(l.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}'), 200).to_string()).collect()
    }

    /// Everything wrong in the workspace, for the Problems panel.
    pub fn problems(&self) -> Value {
        let mut out = Vec::new();
        for e in self.index.values() {
            let mut add = |severity: &str, message: String| out.push(json!({ "path": e.path, "id": e.id, "severity": severity, "message": message }));
            for m in &e.errors {
                add("error", m.clone());
            }
            for r in &e.refs {
                if r.is_id && !self.by_id.contains_key(&r.target) {
                    add("warning", format!("Points to missing item \"{}\".", r.target));
                } else if !r.is_id && !self.index.contains_key(&r.target) {
                    add("warning", format!("Links to missing file \"{}\".", r.target));
                }
            }
            for p in &e.problems {
                let mut p = p.clone();
                p["path"] = json!(e.path);
                p["id"] = json!(e.id);
                out.push(p);
            }
        }
        let links_path = self.links_path();
        for l in self.links() {
            if !self.by_id.contains_key(text(l, "from")) || !self.by_id.contains_key(text(l, "to")) {
                let message = format!("Link {} ({} {} {}) has a missing end.", text(l, "id"), text(l, "from"), text(l, "type"), text(l, "to"));
                out.push(json!({ "path": links_path, "id": l["id"], "severity": "warning", "message": message }));
            }
        }
        out.extend(pins::problems(self));
        json!(out)
    }

    // ------------------------------------------------- pinned code and packs

    pub fn entries(&self) -> impl Iterator<Item = &Entry> {
        self.index.values()
    }

    pub fn entry(&self, rel: &str) -> Option<&Entry> {
        self.index.get(rel)
    }

    pub fn by_id(&self, id: &str) -> Option<&Entry> {
        self.by_id.get(id).and_then(|p| self.index.get(p))
    }

    /// Find an item by id, path or exact title.
    pub fn find_item(&self, given: &str) -> Result<&Entry> {
        let want = given.trim();
        self.resolve(want).or_else(|e| {
            let low = want.to_lowercase();
            let mut same: Vec<&Entry> = self.entries().filter(|e| is_item(e.kind_of_file) && !want.is_empty() && e.title.to_lowercase() == low).collect();
            same.sort_by(|a, b| a.path.cmp(&b.path));
            match same[..] {
                [] => Err(e),
                [only] => Ok(only),
                _ => Err(invalid(format!("{} items are called \"{want}\": {}. Use the path or id.", same.len(), same.iter().map(|e| e.path.as_str()).collect::<Vec<_>>().join(", ")))),
            }
        })
    }

    /// Code files that a pack may show, with their text, by path. Leaves out what .gitignore names.
    pub fn code_files(&self) -> Vec<(&str, Cow<'_, str>)> {
        let text = |e: &Entry| e.bytes.as_deref().map(|b| String::from_utf8_lossy(b).into_owned());
        let mut ignored = Ignores::new(self.entries().filter(|e| base_name(&e.path) == ".gitignore").filter_map(|e| Some((e.path.as_str(), text(e)?))));
        let mut out: Vec<_> = self.entries().filter(|e| e.kind_of_file == "file" && e.size <= MAX_CODE_BYTES && is_code(&e.path) && !ignored.has(&e.path)).filter_map(|e| Some((e.path.as_str(), String::from_utf8_lossy(e.bytes.as_deref()?)))).collect();
        out.sort_by_key(|(path, _)| *path);
        out
    }

    /// All code, for the scan and the drift check, which run in the page
    /// (src/scan/): `{ path, lines, test, imports, routes, text }`. `text` is null
    /// where it cannot help or the limit is reached; `cut` counts the latter.
    /// `databases` are the SQLite files with the SQL that defines their tables
    /// (sqlite.rs): `{ path, test, sql, behind }`, or `sql: null` when unreadable.
    /// They count although .gitignore usually names them; their rows are never read.
    pub fn code_for_scan(&self) -> Value {
        let code = self.code_files();
        let finder = ImportFinder::new(&code);
        let (mut left, mut cut) = (MAX_SCAN_BYTES, 0);
        let files: Vec<Value> = code
            .iter()
            .map(|(rel, text)| {
                let useful = !NO_SCAN_TEXT.is_match(rel) || SCAN_ANYWAY.is_match(rel);
                let size = self.index[*rel].size;
                let fits = useful && size <= left;
                if fits {
                    left -= size;
                } else if useful {
                    cut += 1;
                }
                json!({ "path": rel, "lines": lines_of(text).count(), "test": is_test(rel), "imports": Vec::from_iter(finder.imports_of(rel, text)), "routes": Vec::from_iter(routes_of(text)), "text": fits.then_some(text) })
            })
            .collect();
        let mut databases: Vec<(&str, Value)> = self
            .entries()
            .filter(|e| e.kind_of_file == "file" && sqlite::is_database(&e.path) && !is_secret_file(&e.path))
            .filter_map(|e| {
                let (sql, behind) = match sqlite::read_schema(&safe_resolve(&self.root, &e.path).ok()?) {
                    Ok(schema) => schema.map(|s| (Some(s.sql), s.behind))?,
                    Err(_) => (None, false),
                };
                Some((e.path.as_str(), json!({ "path": e.path, "test": is_test(&e.path), "sql": sql, "behind": behind })))
            })
            .collect();
        databases.sort_by_key(|(path, _)| *path);
        let databases: Vec<Value> = databases.into_iter().map(|(_, v)| v).collect();
        json!({ "files": files, "databases": databases, "cut": cut, "truncated": self.truncated })
    }

    /// The named parts of a code file that a pin can point at (parts.rs).
    pub fn parts(&self, path: &str) -> Result<Value> {
        pins::list_parts(self, path)
    }

    /// Pinned code: of one item, or of every item that has pins (rules in pins.rs).
    pub fn pins(&self, item: Option<&str>) -> Result<Value> {
        let Some(item) = item else { return Ok(pins::all_pins(self)) };
        let e = self.find_item(item)?;
        if !is_item(e.kind_of_file) {
            return Err(invalid(format!("\"{}\" is not a document, board or ERD. To see which items a file is pinned to, use the impact check.", e.path)));
        }
        Ok(pins::describe_pins(self, &e.key()))
    }

    pub fn change_pins(&mut self, body: &Value, actor: &str) -> Result<Value> {
        let (id, change) = pins::change(self, body, actor)?;
        if let Some((rel, data, rev)) = change {
            self.write_raw(&rel, &file_json(&data), actor, rev.as_deref())?;
        }
        Ok(pins::describe_pins(self, &id))
    }

    /// One Markdown file for an agent (pack.rs).
    pub fn pack(&self, item: &str, budget: Option<&str>, mode: &str) -> Result<Value> {
        pack::build(self, item, budget, mode, None)
    }

    /// What a change of an item or file touches (impact.rs).
    pub fn impact(&self, item: &str) -> Result<Value> {
        impact::build(self, &self.find_item(item)?.path)
    }

    // --------------------------------------------------------------- writes

    /// The only way anything is written. Keeps the previous bytes in the
    /// history, writes atomically, updates the index and announces the change.
    /// Returns the workspace-relative path.
    pub fn write_raw(&mut self, rel: &str, bytes: &[u8], actor: &str, if_revision: Option<&str>) -> Result<String> {
        let abs = safe_resolve(&self.root, rel)?;
        let rel = to_rel(&self.root, &abs);
        if rel.is_empty() {
            return Err(invalid("A file name is required."));
        }
        if actor != "timeline" {
            refuse_entry(&rel)?;
        }
        let current = match fs::read(&abs) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == ErrorKind::NotFound => {
                self.refuse_hidden(parent_of(&rel))?;
                None
            }
            // Without the old bytes there is nothing for the history, so do not overwrite them.
            Err(_) => return Err(err("IO_ERROR", format!("\"{rel}\" is there but cannot be read, so it was not replaced."))),
        };
        if let Some(want) = if_revision {
            let Some(current) = &current else { return Err(err("NOT_FOUND", format!("\"{rel}\" no longer exists."))) };
            let now = revision_of(current);
            if now != want {
                return Err(err("REVISION_CONFLICT", format!("\"{rel}\" changed since revision {want}. Read it again and reapply your change.")).with("currentRevision", now).with("path", rel));
            }
        }
        let unchanged = current.as_deref() == Some(bytes);
        if let Some(current) = current.as_ref().filter(|_| !unchanged) {
            self.save_history(&rel, current, actor)?;
        }
        if !unchanged {
            atomic_write(&abs, bytes)?;
        }
        if unchanged && self.index.contains_key(&rel) {
            return Ok(rel);
        }
        if let Some(e) = Entry::read(&self.root, &rel) {
            self.remember(e);
        }
        self.add_parents(&rel);
        self.announce("changed", &rel, self.index.get(&rel).and_then(|e| e.id.as_deref()), actor);
        if current.is_none() {
            self.emit_tree();
        }
        Ok(rel)
    }

    /// Refuse a new folder that the app would never show.
    fn refuse_hidden(&self, dir: &str) -> Result<()> {
        match dir.split('/').find(|p| IGNORED_DIRS.contains(p)) {
            Some(name) => Err(invalid(format!("J-D-C does not show folders named \"{name}\", so nothing can be put there. Choose another name."))),
            None => Ok(()),
        }
    }

    /// `write_raw` for the API: returns the item's public fields.
    pub fn write_file(&mut self, rel: &str, bytes: &[u8], actor: &str, if_revision: Option<&str>) -> Result<Value> {
        let rel = self.write_raw(rel, bytes, actor, if_revision)?;
        Ok(self.index.get(&rel).map_or_else(|| json!({ "path": rel }), |e| Value::Object(e.public(&pins::stale_ids(self)))))
    }

    /// New text for a document from an agent, which often sends only the body. A
    /// text without frontmatter keeps the old one, and a frontmatter without the
    /// id gets it back: links, pins and the timeline find a document by its id.
    fn keep_id(&self, e: &Entry, text: String) -> Result<String> {
        let old = String::from_utf8_lossy(e.bytes.as_deref().unwrap_or_default());
        let (Some(fm), body) = frontmatter::split(&old) else { return Ok(text) };
        let Some(given) = frontmatter::split(&text).0 else { return Ok(format!("{}{}", &old[..old.len() - body.len()], strip_bom(&text))) };
        let (old_meta, new_meta) = (frontmatter::parse(Some(fm)), frontmatter::parse(Some(given)));
        let (id, now) = (old_meta.get("id").filter(|v| !is_missing(Some(v))), new_meta.get("id").filter(|v| !is_missing(Some(v))));
        match (id, now) {
            (Some(id), Some(now)) if id != now => Err(invalid(format!("The id of \"{}\" is \"{}\" and cannot become \"{}\", because links and pins use it.", e.path, plain(id), plain(now)))),
            (Some(id), None) => Ok(frontmatter::set_keys(&text, &serde_json::Map::from_iter([("id".to_string(), id.clone())]))),
            _ => Ok(text),
        }
    }

    /// Make a folder inside .jdc. It holds old versions, deleted files and copies
    /// of the whole project, so the first time it gets a .gitignore that keeps
    /// them out of Git. A person who wants them there can empty that file.
    pub fn own_folder(&self, name: impl AsRef<Path>) -> Result<PathBuf> {
        let own = self.root.join(".jdc");
        let dir = own.join(name);
        fs::create_dir_all(&dir)?;
        if let Ok(mut f) = fs::File::create_new(own.join(".gitignore")) {
            let _ = f.write_all(b"*\n");
        }
        Ok(dir)
    }

    fn save_history(&self, rel: &str, bytes: &[u8], actor: &str) -> Result<()> {
        let dir = self.own_folder(history_folder(rel))?;
        let ext = Some(ext_name(rel)).filter(|e| !e.is_empty() && e.len() <= 20).unwrap_or(".txt");
        // In one step, so that a full disk or a crash leaves no half version that could be restored later.
        replace_file(&dir.join(format!("{}__{}__{actor}{ext}", file_stamp(), revision_of(bytes))), |tmp| fs::write(tmp, bytes))?;
        for old in outdated(&names_in(&dir)) {
            let _ = fs::remove_file(dir.join(old));
        }
        Ok(())
    }

    /// Old versions follow a moved file. If the new path already has some, both are kept.
    fn move_history(&self, from: &str, to: &str) -> Result<()> {
        let base = self.root.join(".jdc");
        let (source, target) = (base.join(history_folder(from)), base.join(history_folder(to)));
        if !source.exists() {
            return Ok(());
        }
        // When only the case changes, Windows and macOS see one folder under
        // both names. Merging and removing the old one would delete the history.
        if !target.exists() || same_file::is_same_file(&source, &target)? {
            return Ok(rename_file(&source, &target)?);
        }
        for f in names_in(&source) {
            rename_file(&source.join(&f), &target.join(&f))?;
        }
        Ok(fs::remove_dir_all(&source)?)
    }

    pub fn unique_path(&self, dir: &str, stem: &str, ext: &str) -> String {
        let name = |n: usize| {
            let number = if n < 2 { String::new() } else { format!("-{n}") };
            if dir.is_empty() { format!("{stem}{number}{ext}") } else { format!("{dir}/{stem}{number}{ext}") }
        };
        (1..).map(name).find(|p| !join(&self.root, p).exists()).expect("some number is free")
    }

    /// Create an item from { type, title, path?, kind?, status?, tags?, id?,
    /// content? (Markdown) or data? (partial JSON for boards and ERDs) }.
    pub fn create_item(&mut self, input: &Value, actor: &str) -> Result<Value> {
        let kind = text(input, "type");
        let (folder, prefix) = match kind {
            "doc" => ("docs", "doc"),
            "board" => ("boards", "board"),
            "erd" => ("models", "erd"),
            _ => return Err(invalid(format!("type must be doc, board or erd (got \"{}\").", plain(&input["type"])))),
        };
        let given = plain(&input["title"]);
        let title = if given.trim().is_empty() { format!("Untitled {kind}") } else { given.trim().to_string() };
        let ext = if kind == "doc" { ".md".to_string() } else { format!(".{kind}.json") };
        let rel = match some_text(input, "path") {
            None => self.unique_path(&format!("{}{folder}", self.home()), &slugify(&title), &ext),
            Some(p) => {
                let p = p.replace('\\', "/");
                let p = p.trim_start_matches('/');
                let rel = if p.ends_with(&ext) { p.to_string() } else if p.ends_with('/') || p.is_empty() { format!("{p}{}{ext}", slugify(&title)) } else { format!("{p}{ext}") };
                if safe_resolve(&self.root, &rel)?.exists() {
                    return Err(err("ALREADY_EXISTS", format!("\"{rel}\" already exists.")));
                }
                rel
            }
        };
        let id = some_text(input, "id").map_or_else(|| new_id(prefix), String::from);
        if let Some(path) = self.by_id.get(&id) {
            return Err(err("ALREADY_EXISTS", format!("Id \"{id}\" is already used by {path}.")));
        }
        let status = some_text(input, "status").unwrap_or("draft");
        let bytes = if kind == "doc" {
            if actor != "ui" {
                check_doc_meta(input.get("status"), input.get("kind"))?;
            }
            let meta = json!({ "id": id, "title": title, "type": some_text(input, "kind").unwrap_or("doc"), "status": status, "tags": input["tags"] });
            let body = input.get("content").filter(|c| !c.is_null()).map_or_else(|| format!("# {title}\n\n"), plain);
            frontmatter::set_keys(&body, meta.as_object().expect("an object")).into_bytes()
        } else {
            let mut data = json!({ "formatVersion": FORMAT_VERSION, "id": id, "type": kind, "title": title, "status": status, "description": "" });
            for key in if kind == "board" { ["nodes", "edges"] } else { ["entities", "relationships"] } {
                data[key] = json!([]);
            }
            for (key, value) in input["data"].as_object().into_iter().flatten() {
                if !matches!(key.as_str(), "formatVersion" | "id" | "type") && !(key == "title" && is_missing(Some(value))) {
                    data[key] = value.clone();
                }
            }
            fill_ids(kind, &mut data);
            let errors = validate(&SCHEMAS[kind], &data);
            if !errors.is_empty() {
                return Err(invalid("The item does not match its schema.").with("errors", errors));
            }
            file_json(&data)
        };
        let rel = self.write_raw(&rel, &bytes, actor, None)?;
        self.read_item(&rel)
    }

    /// Replace an item's content with { content } (text), { data } (JSON), or
    /// for documents change only the frontmatter keys in { meta }.
    pub fn update_item(&mut self, id_or_path: &str, body: &Value, actor: &str) -> Result<Value> {
        let rel = self.resolve(id_or_path)?.path.clone();
        self.catch_up(&rel);
        let e = self.resolve(&rel)?;
        let kind = e.kind_of_file;
        if e.errors.iter().any(|m| m.contains("newer than this app")) {
            return Err(err("UNSUPPORTED_VERSION", format!("\"{rel}\" uses a newer format; update J-D-C before saving it.")));
        }
        let content = body.get("content").filter(|c| !c.is_null()).map(plain);
        let bytes = if matches!(kind, "doc" | "file") {
            let mut text = match content {
                Some(c) => c,
                None => String::from_utf8(fs::read(join(&self.root, &rel))?).map_err(|_| err("INVALID_FILE", format!("\"{rel}\" is not UTF-8 text, so changing it here would damage it.")))?,
            };
            if kind == "doc" && actor != "ui" && body.get("content").is_some_and(|c| !c.is_null()) {
                text = self.keep_id(e, text)?;
            }
            if let Some(meta) = body["meta"].as_object().filter(|_| kind == "doc") {
                if actor != "ui" {
                    check_doc_meta(meta.get("status"), meta.get("type"))?;
                }
                text = frontmatter::set_keys(&text, meta);
            }
            text.into_bytes()
        } else if let Some(data) = body.get("data") {
            let mut data = data.clone();
            if is_item(kind)
                && let Some(o) = data.as_object_mut()
            {
                if o.get("formatVersion").is_none_or(Value::is_null) {
                    o.insert("formatVersion".into(), json!(FORMAT_VERSION));
                }
                o.insert("type".into(), json!(kind));
                if is_missing(o.get("id")) {
                    o.insert("id".into(), json!(e.id));
                }
                fill_ids(kind, &mut data);
            }
            let errors = validate(&SCHEMAS[kind], &data);
            if !errors.is_empty() {
                return Err(invalid("The new content does not match its schema.").with("errors", errors));
            }
            if actor != "ui" && is_item(kind) {
                reject_new_errors(kind, e.data().as_ref(), &data)?;
            }
            file_json(&data)
        } else {
            content.ok_or_else(|| invalid("Provide content (Markdown/text), data (JSON) or meta (frontmatter)."))?.into_bytes()
        };
        self.write_raw(&rel, &bytes, actor, some_text(body, "ifRevision"))?;
        self.read_item(&rel)
    }

    /// Apply small operations to a board or ERD; all of them or none.
    ///   { op: "set", key, value }            top-level field; null removes it
    ///   { op: "add", collection, value }     append; an id is made when missing
    ///   { op: "update", collection, id, set }  null removes a key
    ///   { op: "remove", collection, id }     what pointed at it goes too
    pub fn patch_item(&mut self, id_or_path: &str, body: &Value, actor: &str) -> Result<Value> {
        let rel = self.resolve(id_or_path)?.path.clone();
        self.catch_up(&rel);
        let e = self.resolve(&rel)?;
        let kind = e.kind_of_file;
        if !matches!(kind, "board" | "erd") {
            return Err(invalid("Patch operations work on boards and ERDs. For documents use update with content or meta."));
        }
        let ops = list(body, "ops");
        if ops.is_empty() {
            return Err(invalid("ops must be a non-empty array."));
        }
        let before = e.data().filter(|_| e.errors.is_empty()).ok_or_else(|| err("INVALID_FILE", format!("\"{rel}\" is invalid; fix it first: {}", e.errors.first().map_or("", String::as_str))))?;
        let mut data = before.clone();
        let mut created = Vec::new();
        for op in ops {
            if let Some(id) = apply_op(&mut data, op)? {
                created.push(json!({ "collection": op["collection"], "id": id }));
            }
        }
        let errors = validate(&SCHEMAS[kind], &data);
        if !errors.is_empty() {
            return Err(invalid("The result does not match the schema; nothing was saved.").with("errors", errors));
        }
        if actor != "ui" {
            reject_new_errors(kind, Some(&before), &data)?;
        }
        self.write_raw(&rel, &file_json(&data), actor, some_text(body, "ifRevision"))?;
        Ok(json!({ "item": self.read_item(&rel)?, "created": created }))
    }

    /// Move a file or folder to the trash. Refuses while other items point at it, unless forced.
    pub fn delete_item(&mut self, id_or_path: &str, if_revision: Option<&str>, force: bool, actor: &str) -> Result<Value> {
        let folder = id_or_path.replace('\\', "/");
        let folder = folder.trim_matches('/');
        if self.dirs.contains(folder) && self.resolve(id_or_path).is_err() {
            return self.delete_folder(folder, force, actor);
        }
        let e = self.resolve(id_or_path)?;
        let (rel, id) = (e.path.clone(), e.id.clone());
        if let Some(want) = if_revision.filter(|r| *r != e.rev) {
            return Err(err("REVISION_CONFLICT", format!("\"{rel}\" changed since revision {want}.")).with("currentRevision", e.rev.clone()));
        }
        if layout::is_required(&rel) {
            return Err(err("PERMISSION_DENIED", format!("{rel} is required by the workspace.")));
        }
        refuse_entry(&rel)?;
        if let Some(id) = id.as_deref().filter(|_| !force) {
            refuse_pointed_at(&e.title, list(&self.links_for(id), "incoming"))?;
        }
        let source = join(&self.root, &rel);
        let name = self.to_trash(&rel, id.as_deref(), actor, |file| rename_file(&source, file))?;
        self.forget(&rel);
        self.announce("removed", &rel, id.as_deref(), actor);
        self.emit_tree();
        Ok(json!({ "trashed": name, "path": rel }))
    }

    /// The folder goes to the trash as a whole, with anything in it that the app does not list.
    fn delete_folder(&mut self, rel: &str, force: bool, actor: &str) -> Result<Value> {
        let below = format!("{rel}/");
        let inside: Vec<(String, Option<String>)> = self.index.values().filter(|e| e.path.starts_with(&below)).map(|e| (e.path.clone(), e.id.clone())).collect();
        for (path, _) in &inside {
            refuse_entry(path)?;
            if layout::is_required(path) {
                return Err(err("PERMISSION_DENIED", format!("{path} is required by the workspace.")));
            }
        }
        if !force {
            let ids: BTreeSet<&str> = inside.iter().filter_map(|(_, id)| id.as_deref()).collect();
            let from_outside = |l: &Value| !ids.contains(text(l, "from"));
            let incoming: Vec<Value> = ids.iter().flat_map(|id| list(&self.links_for(id), "incoming").iter().filter(|l| from_outside(l)).cloned().collect::<Vec<_>>()).collect();
            refuse_pointed_at(rel, &incoming)?;
        }
        let source = join(&self.root, rel);
        let name = self.to_trash(rel, None, actor, |target| rename_file(&source, target))?;
        self.dirs.retain(|d| d != rel && !d.starts_with(&below));
        for (path, id) in &inside {
            self.forget(path);
            self.announce("removed", path, id.as_deref(), actor);
        }
        self.emit_tree();
        Ok(json!({ "trashed": name, "path": rel }))
    }

    /// Put something in the trash: `put` gets the path to create there. The note
    /// about it is written first, so a crash in between cannot leave a deleted
    /// file that the Trash panel does not know. Returns its name in the trash.
    fn to_trash(&self, rel: &str, id: Option<&str>, actor: &str, put: impl FnOnce(&Path) -> io::Result<()>) -> Result<String> {
        let trash = self.own_folder("trash")?;
        let note = json!({ "originalPath": rel, "id": id, "deletedAt": iso_now(), "actor": actor });
        let (stamp, base) = (file_stamp(), short_name(base_name(rel), MAX_NAME));
        // Files with the same name can be deleted in the same millisecond, and must not replace each other.
        for n in 1.. {
            let name = if n == 1 { format!("{stamp}__{base}") } else { format!("{stamp}-{n}__{base}") };
            let note_file = trash.join(format!("{name}.jdc-trash.json"));
            let mut file = match fs::File::create_new(&note_file) {
                Ok(f) => f,
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.into()),
            };
            let done = file.write_all(&file_json(&note)).and_then(|()| put(&trash.join(&name)));
            done.inspect_err(|_| drop(fs::remove_file(&note_file)))?;
            return Ok(name);
        }
        unreachable!("some number is free")
    }

    /// Files in a folder of `.jdc`, newest first (their names start with the time).
    fn kept(&self, folder: &Path) -> Vec<(PathBuf, String)> {
        let dirs = std::iter::once(&self.root).chain(&self.fallback_root).map(|r| r.join(".jdc").join(folder));
        let mut out: Vec<_> = dirs.flat_map(|dir| names_in(&dir).into_iter().filter(|name| !name.contains(".jdc-tmp-")).map(move |name| (dir.clone(), name))).collect();
        out.sort_by(|a, b| b.1.cmp(&a.1));
        out
    }

    pub fn list_trash(&self) -> Value {
        let mut out = Vec::new();
        for (dir, file) in self.kept(Path::new("trash")) {
            let Some(name) = file.strip_suffix(".jdc-trash.json").filter(|name| dir.join(name).exists()) else { continue };
            let mut item = Map::from_iter([("name".to_string(), json!(name))]);
            if let Some(Value::Object(note)) = fs::read(dir.join(file)).ok().and_then(|b| serde_json::from_slice(&b).ok()) {
                item.extend(note);
            }
            out.push(Value::Object(item));
        }
        json!(out)
    }

    pub fn restore_trash(&mut self, name: &str, actor: &str) -> Result<Value> {
        let missing = || err("NOT_FOUND", format!("Nothing in trash named \"{name}\"."));
        let own = self.root.join(".jdc").join("trash");
        let name = Path::new(name).file_name().ok_or_else(missing)?;
        let dir = self.kept(Path::new("trash")).into_iter().find(|(_, n)| name == n.as_str()).map_or_else(|| own.clone(), |(dir, _)| dir);
        let file = dir.join(name);
        let mut note_file = file.clone().into_os_string();
        note_file.push(".jdc-trash.json");
        let note: Value = fs::read(&note_file).ok().and_then(|b| serde_json::from_slice(&b).ok()).ok_or_else(missing)?;
        let mut target = text(&note, "originalPath").to_string();
        if safe_resolve(&self.root, &target)?.exists() {
            let base = base_name(&target);
            let ext = ITEM_EXT.find(base).map_or("", |m| m.as_str());
            target = self.unique_path(parent_of(&target), &format!("{}-restored", &base[..base.len() - ext.len()]), ext);
        }
        if file.is_dir() {
            if dir != own {
                return Err(invalid("Only the person can restore a folder, in the app."));
            }
            let abs = join(&self.root, &target);
            fs::create_dir_all(abs.parent().unwrap_or(&self.root))?;
            rename_file(&file, &abs)?;
            let _ = fs::remove_file(&note_file);
            for rel in self.refresh("").2 {
                self.announce("changed", &rel, self.index[&rel].id.as_deref(), actor);
            }
            self.emit_tree();
            return Ok(json!({ "restored": target }));
        }
        let bytes = fs::read(&file)?;
        self.write_raw(&target, &bytes, actor, None)?;
        if dir == own {
            // A draft leaves the real trash alone.
            let _ = fs::remove_file(&file);
            let _ = fs::remove_file(&note_file);
        }
        Ok(json!({ "restored": target }))
    }

    /// Rename or move a file or folder. Ids stay the same, so links by id keep working.
    pub fn move_path(&mut self, from: &str, to: &str, actor: &str) -> Result<Value> {
        let (from_abs, to_abs) = (safe_resolve(&self.root, from)?, safe_resolve(&self.root, to)?);
        if !from_abs.exists() {
            return Err(err("NOT_FOUND", format!("\"{from}\" does not exist.")));
        }
        // On Windows and macOS "Case.md" exists as soon as "case.md" does. The same
        // file with the same letters means only the case changes: a normal rename.
        let lower = |p: &Path| p.to_string_lossy().to_lowercase();
        let case_only = from_abs != to_abs && lower(&from_abs) == lower(&to_abs);
        if to_abs.exists() && !(case_only && same_file::is_same_file(&from_abs, &to_abs)?) {
            return Err(err("ALREADY_EXISTS", format!("\"{to}\" already exists.")));
        }
        let (from, to) = (to_rel(&self.root, &from_abs), to_rel(&self.root, &to_abs));
        let is_dir = from_abs.is_dir();
        self.refuse_hidden(if is_dir { &to } else { parent_of(&to) })?;
        refuse_entry(&to)?;
        for rel in self.index.keys().filter(|rel| rel.strip_prefix(from.as_str()).is_some_and(|r| r.is_empty() || r.starts_with('/'))) {
            refuse_entry(rel)?;
            if layout::is_required(rel) {
                return Err(err("PERMISSION_DENIED", format!("{rel} is required by the workspace.")));
            }
        }
        if let Some(dir) = to_abs.parent() {
            fs::create_dir_all(dir)?;
        }
        let below = format!("{from}/");
        let inside: Vec<String> = self.index.keys().filter_map(|p| p.strip_prefix(&below)).map(String::from).collect();
        rename_file(&from_abs, &to_abs)?;
        if is_dir {
            for rest in inside {
                self.move_history(&format!("{from}/{rest}"), &format!("{to}/{rest}"))?;
            }
        } else {
            self.move_history(&from, &to)?;
        }
        self.refresh("");
        (self.emit)(json!({ "type": "moved", "from": from, "to": to, "actor": actor }));
        self.emit_tree();
        Ok(json!({ "from": from, "to": to }))
    }

    /// Move files with their old versions, for `layout::move_over`. Stops at the
    /// first that fails; `moved` counts the others.
    pub fn relocate(&mut self, moves: &[&(String, String)], moved: &mut usize) -> Result<()> {
        let done = moves.iter().try_for_each(|(from, to)| {
            let (source, target) = (safe_resolve(&self.root, from)?, safe_resolve(&self.root, to)?);
            if target.exists() {
                return Err(err("ALREADY_EXISTS", format!("\"{to}\" already exists.")));
            }
            fs::create_dir_all(target.parent().unwrap_or(&self.root))?;
            // History first: if the file then cannot be moved, its history goes back.
            self.move_history(from, to)?;
            if let Err(e) = rename_file(&source, &target) {
                self.move_history(to, from)?;
                return Err(err("IO_ERROR", format!("\"{from}\" could not be moved ({e}).")));
            }
            *moved += 1;
            Ok(())
        });
        self.refresh("");
        for (from, to) in moves.iter().filter(|(_, to)| self.has(to)) {
            (self.emit)(json!({ "type": "moved", "from": from, "to": to, "actor": "app" }));
        }
        self.emit_tree();
        self.emit_layout();
        done
    }

    /// After a move into `jdc/`: deleted files come back in the new place, with their history.
    pub fn move_trash_notes(&self) {
        let trash = self.root.join(".jdc").join("trash");
        for name in names_in(&trash).iter().filter(|n| n.ends_with(".jdc-trash.json")) {
            let file = trash.join(name);
            let Some(mut note) = fs::read(&file).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) else { continue };
            let from = text(&note, "originalPath").to_string();
            let Some(to) = layout::new_place(&from, text(&note, "id")) else { continue };
            note["originalPath"] = json!(to);
            if atomic_write(&file, &file_json(&note)).is_ok() && !self.has(&from) {
                let _ = self.move_history(&from, &to);
            }
        }
    }

    pub fn mkdir(&mut self, rel: &str) -> Result<Value> {
        let abs = safe_resolve(&self.root, rel)?;
        self.refuse_hidden(&to_rel(&self.root, &abs))?;
        fs::create_dir_all(&abs)?;
        let rel = to_rel(&self.root, &abs);
        if !rel.is_empty() {
            self.add_parents(&rel);
            self.dirs.insert(rel.clone());
            self.watch_dir(&rel);
        }
        self.emit_tree();
        Ok(json!({ "path": rel }))
    }

    pub fn read_file_bytes(&self, rel: &str) -> Result<Vec<u8>> {
        fs::read(safe_resolve(&self.root, rel)?).map_err(|_| err("NOT_FOUND", format!("\"{rel}\" does not exist.")))
    }

    // ---------------------------------------------------------------- links

    /// Change links.json: `edit` gets the list of links and returns the answer for the caller.
    fn save_links(&mut self, actor: &str, edit: impl FnOnce(&mut Vec<Value>) -> Result<Value>) -> Result<Value> {
        let rel = self.links_path();
        self.catch_up(&rel);
        let entry = self.index.get(&rel);
        let rev = entry.map(|e| e.rev.clone());
        let mut doc = entry.and_then(Entry::data).filter(|d| d["links"].is_array()).unwrap_or_else(|| json!({ "formatVersion": FORMAT_VERSION, "links": [] }));
        let result = edit(doc["links"].as_array_mut().expect("checked above"))?;
        self.write_raw(&rel, &file_json(&doc), actor, rev.as_deref())?;
        Ok(result)
    }

    pub fn add_link(&mut self, body: &Value, actor: &str) -> Result<Value> {
        let kind = &body["type"];
        if !schemas::link_types().contains(kind) {
            return Err(invalid(format!("Link type must be one of: {}.", schemas::names(schemas::link_types()))));
        }
        let (from, to) = (self.resolve(text(body, "from"))?.id.clone(), self.resolve(text(body, "to"))?.id.clone());
        let (Some(from), Some(to)) = (from, to) else { return Err(invalid("Both ends must be items with ids.")) };
        if from == to {
            return Err(invalid("An item cannot link to itself."));
        }
        let mut link = json!({ "id": new_id("lnk"), "from": from, "type": kind, "to": to });
        if let Some(note) = some_text(body, "note") {
            link["note"] = json!(note);
        }
        self.save_links(actor, |links| {
            if let Some(same) = links.iter().find(|l| l["from"] == link["from"] && l["to"] == link["to"] && l["type"] == link["type"]) {
                return Ok(same.clone());
            }
            links.push(link.clone());
            Ok(link)
        })
    }

    pub fn remove_link(&mut self, id: &str, actor: &str) -> Result<Value> {
        self.save_links(actor, |links| {
            let at = links.iter().position(|l| text(l, "id") == id).ok_or_else(|| err("NOT_FOUND", format!("No link \"{id}\".")))?;
            Ok(links.remove(at))
        })
    }

    // -------------------------------------------------------------- history

    /// Old versions of an item, newest first.
    pub fn history(&self, id_or_path: &str) -> Result<Value> {
        let names = self.kept(&history_folder(&self.resolve(id_or_path)?.path));
        let versions = names.iter().map(|(_, n)| {
            let stem = n.rfind('.').map_or(n.as_str(), |i| &n[..i]);
            let mut parts = stem.split("__");
            let (stamp, rev, actor) = (parts.next().unwrap_or(""), parts.next(), parts.next());
            // 2026-12-25T10-20-30-123Z back to 2026-12-25T10:20:30.123Z
            let time: Vec<&str> = stamp.split_once('T').map(|(_, t)| t.split('-').collect()).unwrap_or_default();
            let saved_at = if time.len() == 4 { format!("{}T{}:{}:{}.{}", &stamp[..stamp.find('T').unwrap_or(0)], time[0], time[1], time[2], time[3]) } else { stamp.to_string() };
            json!({ "version": n, "savedAt": saved_at, "rev": rev, "replacedBy": actor })
        });
        Ok(versions.collect())
    }

    fn history_bytes(&self, id_or_path: &str, version: &str) -> Result<(String, Vec<u8>)> {
        let rel = self.resolve(id_or_path)?.path.clone();
        let name = Path::new(version).file_name();
        let found = self.kept(&history_folder(&rel)).into_iter().find(|(_, n)| name.is_some_and(|name| name == n.as_str()));
        let bytes = found.and_then(|(dir, n)| fs::read(dir.join(n)).ok());
        Ok((rel, bytes.ok_or_else(|| err("NOT_FOUND", format!("No history version \"{version}\".")))?))
    }

    pub fn read_history(&self, id_or_path: &str, version: &str) -> Result<Value> {
        let (rel, bytes) = self.history_bytes(id_or_path, version)?;
        Ok(json!({ "path": rel, "version": version, "content": String::from_utf8_lossy(&bytes) }))
    }

    pub fn restore_history(&mut self, id_or_path: &str, version: &str, actor: &str) -> Result<Value> {
        let (rel, bytes) = self.history_bytes(id_or_path, version)?;
        self.write_raw(&rel, &bytes, actor, None)?;
        self.read_item(&rel)
    }
}

/// Folder in `.jdc` holding the old versions of a file. "/" in its path becomes "__".
fn history_folder(rel: &str) -> PathBuf {
    Path::new("history").join(short_name(&rel.replace('/', "__"), MAX_NAME))
}

/// Which old versions to drop (see HISTORY_NEWEST). `names` start with the time and are sorted.
fn outdated(names: &[String]) -> Vec<&String> {
    let older = &names[..names.len().saturating_sub(HISTORY_NEWEST)];
    let hour = |n: &str| n.get(..13).map(String::from); // 2026-12-25T10
    let (mut keep, mut drop) = (Vec::new(), Vec::new());
    for (i, name) in older.iter().enumerate() {
        // The first of an hour is what the file was before that hour's work.
        if i > 0 && hour(&older[i - 1]) == hour(name) { drop.push(name) } else { keep.push(name) }
    }
    drop.extend(&keep[..keep.len().saturating_sub(HISTORY_LIMIT - HISTORY_NEWEST)]);
    drop
}

fn refuse_pointed_at(what: &str, incoming: &[Value]) -> Result<()> {
    if incoming.is_empty() {
        return Ok(());
    }
    Err(err("BROKEN_REFERENCE", format!("{} item(s) point to \"{what}\". Remove those links first, or pass force to delete anyway.", incoming.len())).with("incoming", incoming))
}

/// A crash in the middle of a save leaves its temporary file. The file it was for is whole, so remove it.
fn remove_old_temp(file: &Path) {
    let age = fs::metadata(file).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
    if age.is_some_and(|a| a > Duration::from_secs(3600)) {
        let _ = fs::remove_file(file);
    }
}

/// Names in a folder, sorted; empty when it does not exist.
fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

/// Read many files using all processor cores, keeping their order.
fn read_all(root: &Path, files: &[String]) -> Vec<Entry> {
    let workers = thread::available_parallelism().map_or(1, usize::from).min(8).min(files.len() / 16 + 1);
    let next = AtomicUsize::new(0);
    let work = || {
        let mut out = Vec::new();
        loop {
            let i = next.fetch_add(1, atomic::Ordering::Relaxed);
            let Some(rel) = files.get(i) else { return out };
            out.extend(Entry::read(root, rel).map(|e| (i, e)));
        }
    };
    let mut all: Vec<(usize, Entry)> = thread::scope(|s| {
        let handles: Vec<_> = (1..workers).map(|_| s.spawn(work)).collect();
        let mut all = work();
        all.extend(handles.into_iter().flat_map(|h| h.join().expect("reading files does not panic")));
        all
    });
    all.sort_unstable_by_key(|(i, _)| *i);
    all.into_iter().map(|(_, e)| e).collect()
}

/// Collect file-system events until each path has been quiet for a moment, then
/// hand them over together. Ends when the workspace is closed.
fn settle_changes(rx: &Receiver<Signal>, root: &Path, mut polling: bool, handler: &dyn Fn(Outside) -> bool) {
    let mut waiting: HashMap<String, Instant> = HashMap::new();
    while !polling {
        let wait = waiting.values().min().map_or(Duration::from_secs(3600), |due| due.saturating_duration_since(Instant::now()));
        match rx.recv_timeout(wait) {
            Ok(Signal::Path(p)) => {
                if let Ok(rel) = p.strip_prefix(root) {
                    let rel = to_rel(Path::new(""), rel);
                    if !is_ignored(&rel) {
                        waiting.insert(rel, Instant::now() + SETTLE);
                    }
                }
            }
            Ok(Signal::Everything) => drop(waiting.insert(String::new(), Instant::now() + SETTLE)),
            Ok(Signal::Failed(message)) => {
                polling = true;
                if !handler(Outside::WatchFailed(message)) {
                    return;
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                let now = Instant::now();
                // Take what is almost due as well, so the two halves of a move arrive together.
                let now = now + SETTLE / 3;
                let mut due: Vec<String> = waiting.iter().filter(|(_, t)| **t <= now).map(|(p, _)| p.clone()).collect();
                due.sort();
                waiting.retain(|_, t| *t > now);
                if !due.is_empty() && !handler(Outside::Changed(due)) {
                    return;
                }
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
    loop {
        thread::sleep(POLL);
        if !handler(Outside::Poll) {
            return;
        }
    }
}

/// Apply one patch operation. Returns the id of an added object.
fn apply_op(data: &mut Value, op: &Value) -> Result<Option<String>> {
    let collection = text(op, "collection");
    let parts: Vec<&str> = collection.split('/').collect();
    let unknown = || invalid(format!("Unknown collection \"{collection}\"."));
    /// The list a collection path names, and the entity that owns it.
    fn find<'a>(data: &'a mut Value, parts: &[&str]) -> Result<Option<&'a mut Value>> {
        match parts {
            [name] => Ok(data.get_mut(*name)),
            ["entities", entity, name] => {
                let owner = data.get_mut("entities").and_then(Value::as_array_mut).into_iter().flatten().find(|e| text(e, "id") == *entity || text(e, "name") == *entity);
                let owner = owner.and_then(Value::as_object_mut).ok_or_else(|| err("NOT_FOUND", format!("Entity \"{entity}\" not found.")))?;
                let list = owner.entry(*name).or_insert(Value::Null);
                if list.is_null() {
                    *list = json!([]);
                }
                Ok(Some(list))
            }
            _ => Ok(None),
        }
    }
    let position = |list: &[Value]| {
        let id = text(op, "id");
        list.iter().position(|x| !id.is_empty() && (text(x, "id") == id || text(x, "name") == id)).ok_or_else(|| err("NOT_FOUND", format!("\"{id}\" not found.")))
    };
    let name = *parts.last().unwrap_or(&"");
    match text(op, "op") {
        "set" => {
            let key = text(op, "key");
            if key.is_empty() || matches!(key, "id" | "type" | "formatVersion") {
                return Err(invalid(format!("\"{key}\" cannot be changed.")));
            }
            let object = data.as_object_mut().expect("validated before");
            match op.get("value").filter(|v| !v.is_null()) {
                Some(v) => drop(object.insert(key.into(), v.clone())),
                None => drop(object.shift_remove(key)),
            }
            Ok(None)
        }
        "add" => {
            let list = find(data, &parts)?.and_then(Value::as_array_mut).ok_or_else(unknown)?;
            let mut value = json!({});
            for (k, v) in op["value"].as_object().into_iter().flatten() {
                value[k] = v.clone();
            }
            if is_missing(value.get("id")) {
                let prefix = match name {
                    "nodes" => "n",
                    "edges" => "e",
                    "entities" => "ent",
                    "relationships" => "rel",
                    "fields" => "f",
                    "indexes" => "idx",
                    _ => "x",
                };
                value["id"] = json!(new_id(prefix));
            }
            if list.iter().any(|x| x.get("id") == value.get("id")) {
                return Err(err("ALREADY_EXISTS", format!("Id \"{}\" already exists in {collection}.", plain(&value["id"]))));
            }
            let defaults = match name {
                "entities" => vec![("fields", json!([]))],
                "nodes" => vec![("x", json!(0)), ("y", json!(0)), ("kind", json!("box"))],
                _ => Vec::new(),
            };
            for (key, default) in defaults {
                if is_missing(value.get(key)) {
                    value[key] = default;
                }
            }
            if name == "entities" {
                ensure_ids(&mut value, "fields", "f");
            }
            let id = plain(&value["id"]);
            list.push(value);
            Ok(Some(id))
        }
        "update" => {
            let list = find(data, &parts)?.and_then(Value::as_array_mut).ok_or_else(unknown)?;
            let at = position(list)?;
            let object = list[at].as_object_mut().expect("validated before");
            for (k, v) in op["set"].as_object().into_iter().flatten().filter(|(k, _)| *k != "id") {
                if v.is_null() {
                    object.shift_remove(k);
                } else {
                    object.insert(k.clone(), v.clone());
                }
            }
            Ok(None)
        }
        "remove" => {
            let list = find(data, &parts)?.and_then(Value::as_array_mut).ok_or_else(unknown)?;
            let at = position(list)?;
            let gone = plain(&list.remove(at)["id"]);
            let retain = |list: Option<&mut Value>, keep: &dyn Fn(&Value) -> bool| {
                if let Some(list) = list.and_then(Value::as_array_mut) {
                    list.retain(keep);
                }
            };
            match parts[..] {
                ["nodes"] => {
                    retain(data.get_mut("edges"), &|e| text(e, "from") != gone && text(e, "to") != gone);
                    for n in data["nodes"].as_array_mut().into_iter().flatten().filter_map(Value::as_object_mut) {
                        if n.get("parent").is_some_and(|p| *p == gone) {
                            n.shift_remove("parent");
                        }
                    }
                }
                ["entities"] => retain(data.get_mut("relationships"), &|r| text(&r["from"], "entity") != gone && text(&r["to"], "entity") != gone),
                // A removed field also leaves its entity's indexes; indexes left empty go too.
                ["entities", owner, "fields"] => {
                    let entity = data["entities"].as_array_mut().into_iter().flatten().find(|e| text(e, "id") == owner || text(e, "name") == owner);
                    if let Some(indexes) = entity.and_then(|e| e.get_mut("indexes")) {
                        for ix in indexes.as_array_mut().into_iter().flatten() {
                            retain(ix.get_mut("fields"), &|f| *f != gone);
                        }
                        retain(Some(indexes), &|ix| ix["fields"].as_array().is_some_and(|f| !f.is_empty()));
                    }
                }
                _ => {}
            }
            Ok(None)
        }
        other => Err(invalid(format!("Unknown op \"{other}\". Use set, add, update or remove."))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_text_keeps_hyphens_inside_words() {
        assert_eq!(markdown_text("# A server-side `user_id` -- [link](x.md) a--b").trim(), "A server-side  user_id    link a  b");
        assert_eq!(markdown_text("```sql\nselect 1\n```"), " \nselect 1\n ");
    }

    #[test]
    fn history_reaches_back_beyond_an_hour_of_autosaves() {
        let name = |h: usize, m: usize| format!("2026-12-25T{h:02}-{m:02}-00-000Z__rev__ui.md");
        let names: Vec<String> = [name(1, 5)].into_iter().chain((0..60).map(|m| name(9, m))).collect();
        let drop = outdated(&names);
        let kept: Vec<&String> = names.iter().filter(|n| !drop.contains(n)).collect();
        assert_eq!(kept.len(), 22);
        assert_eq!(kept[..3], [&name(1, 5), &name(9, 0), &name(9, 40)]);
        let hourly: Vec<String> = (0..300).map(|i| format!("2026-12-{:02}T{:02}-00", i / 24 + 1, i % 24)).collect();
        assert_eq!(hourly.len() - outdated(&hourly).len(), HISTORY_LIMIT);
    }

    #[test]
    fn links_resolve_from_the_file_they_are_in() {
        let refs = markdown_refs("[a](../b/c%20d.md#x) [u](https://x.y/z.md) [[doc-1]]", "docs/a.md");
        assert_eq!(refs.iter().map(|r| r.target.as_str()).collect::<Vec<_>>(), ["b/c d.md", "doc-1"]);
    }
}
