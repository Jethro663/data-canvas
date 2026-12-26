//! Code that changed while an agent worked, for the Review tab.
//!
//! An agent edits code files directly, so they never wait in the draft
//! (`review.rs`). This works out what is different in them since the agent
//! started: the real files are compared with the Git commit that was checked out
//! then. Nothing here writes a code file. Undoing an agent's edit could take the
//! person's own unsaved-in-Git work with it, so the app only shows and passes on notes.
//!
//! What the person had changed but not committed when the agent started is
//! remembered too (`early`), so their work is not shown as the agent's.
//!
//! Git is asked only to read its database (`ls-tree`, `cat-file`) and its ignore
//! rules. Commands that compare the working folder, such as `git status` and `git
//! diff`, can run programs named in the project's own .git/config, and a project
//! from elsewhere must not be able to do that. So the comparing is done here.

use crate::code::is_secret_file;
use crate::util::*;
use crate::workspace::{Workspace, is_ignored, item_type_of};
use crate::pins::pin_files;
use serde_json::{Map, Value, json};
use sha1::Sha1;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;

// Settings a developer may want to change.

/// Larger files are listed without their text.
const MAX_TEXT: usize = 400 * 1024;
/// Text sent to the page for one review, both versions together. The rest is only listed.
const MAX_TOTAL: usize = 6 * 1024 * 1024;
/// Most files listed. `cut` counts the others.
const MAX_FILES: usize = 1000;
/// Larger files, such as videos, are not read at all, so a change in one is not noticed.
const MAX_READ: u64 = 20 * 1024 * 1024;

/// A file that was not as in the commit when the agent started.
struct Early {
    /// None: it did not exist.
    rev: Option<String>,
    /// None when it did not exist, or is not text that the review shows.
    text: Option<String>,
}

/// How the code was when the agent started.
pub struct Start {
    commit: String,
    early: BTreeMap<String, Early>,
}

/// What stays the same between two looks, so that the second is quick.
#[derive(Default)]
pub struct Cache {
    /// The commit, and Git's hash of each file in it.
    tree: Option<(String, BTreeMap<String, String>)>,
    /// Per file its revision, and Git's hash of the content as it is and with LF line ends.
    hashes: HashMap<String, (String, [String; 2])>,
}

/// Run Git and return what it prints, None when it fails.
fn git(root: &Path, args: &[&str], input: Vec<u8>) -> Option<Vec<u8>> {
    let mut cmd = Command::new("git");
    cmd.args(["--no-pager", "-c", "core.fsmonitor=false"]).args(args).current_dir(root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    // Set when the app was started from a Git hook; they would point at another project.
    for name in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_PREFIX", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_NAMESPACE"] {
        cmd.env_remove(name);
    }
    // Never wait for a password, take a lock, or fetch missing objects.
    cmd.envs([("GIT_TERMINAL_PROMPT", "0"), ("GIT_OPTIONAL_LOCKS", "0"), ("GIT_NO_LAZY_FETCH", "1"), ("GIT_NO_REPLACE_OBJECTS", "1")]);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000); // no console window
    let mut child = cmd.spawn().ok()?;
    let mut stdin = child.stdin.take()?;
    // On its own thread: Git answers while it still reads.
    let writer = thread::spawn(move || drop(stdin.write_all(&input)));
    let out = child.wait_with_output().ok()?;
    let _ = writer.join();
    out.status.success().then_some(out.stdout)
}

/// Is this folder, or one around it, a Git project? Checked first, because on a
/// Mac without developer tools running `git` opens a window that offers them.
pub fn in_git(root: &Path) -> bool {
    root.ancestors().any(|dir| dir.join(".git").exists())
}

fn head(root: &Path) -> Option<String> {
    let out = git(root, &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], Vec::new())?;
    Some(String::from_utf8(out).ok()?.trim().to_string()).filter(|s| !s.is_empty())
}

/// Every ordinary file below `root` in a commit. Links and submodules are left out.
fn tree_of(root: &Path, commit: &str) -> Option<BTreeMap<String, String>> {
    let out = git(root, &["ls-tree", "-r", "-z", commit], Vec::new())?;
    let row = |line: &[u8]| {
        let (facts, path) = std::str::from_utf8(line).ok()?.split_once('\t')?;
        let mut facts = facts.split(' ');
        let mode = facts.next()?;
        (mode.starts_with("100")).then(|| Some((path.to_string(), facts.nth(1)?.to_string())))?
    };
    Some(out.split(|b| *b == 0).filter_map(row).collect())
}

/// The content of several files in Git's database.
fn blobs(root: &Path, hashes: &BTreeSet<&str>) -> HashMap<String, Vec<u8>> {
    let mut found = HashMap::new();
    if hashes.is_empty() {
        return found;
    }
    let ask: String = hashes.iter().map(|h| format!("{h}\n")).collect();
    let out = git(root, &["cat-file", "--batch"], ask.into_bytes()).unwrap_or_default();
    // Each answer: "<hash> blob <size>", a line break, the content, a line break. Or "<hash> missing".
    let mut rest = &out[..];
    while let Some(end) = rest.iter().position(|b| *b == b'\n') {
        let line = String::from_utf8_lossy(&rest[..end]).into_owned();
        rest = &rest[end + 1..];
        let mut words = line.split(' ');
        if let (Some(hash), Some("blob"), Some(size)) = (words.next(), words.next(), words.next().and_then(|n| n.parse::<usize>().ok())) {
            let Some(content) = rest.get(..size) else { break };
            found.insert(hash.to_string(), content.to_vec());
            rest = rest.get(size + 1..).unwrap_or_default();
        }
    }
    found
}

/// Which of these files Git ignores.
fn ignored(root: &Path, files: &[&str]) -> BTreeSet<String> {
    if files.is_empty() {
        return BTreeSet::new();
    }
    // It fails when it finds none.
    let out = git(root, &["check-ignore", "--no-index", "-z", "--stdin"], files.join("\0").into_bytes()).unwrap_or_default();
    out.split(|b| *b == 0).filter_map(|p| String::from_utf8(p.to_vec()).ok()).collect()
}

/// Git's name for a content. Projects with 64-digit names use SHA-256.
fn blob_hash(bytes: &[u8], long: bool) -> String {
    let head = format!("blob {}\0", bytes.len());
    let hex = |d: &[u8]| d.iter().map(|b| format!("{b:02x}")).collect();
    if long { hex(&Sha256::new().chain_update(head).chain_update(bytes).finalize()) } else { hex(&Sha1::new().chain_update(head).chain_update(bytes).finalize()) }
}

fn with_lf(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    for (i, b) in bytes.iter().enumerate() {
        if *b != b'\r' || bytes.get(i + 1) != Some(&b'\n') {
            out.push(*b);
        }
    }
    out
}

/// Git LFS keeps a small note in the commit in place of a large file. Is this the note of this content?
fn is_lfs_note_of(note: &[u8], bytes: &[u8]) -> bool {
    let hash: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
    note.starts_with(b"version https://git-lfs") && String::from_utf8_lossy(note).contains(&hash)
}

/// Files this is about: everything that is not part of the canvas, which has its own review.
fn is_code_side(rel: &str) -> bool {
    item_type_of(rel) == "file" && rel != "AGENTS.md" && !is_ignored(rel)
}

fn content(ws: &Workspace, rel: &str) -> Option<Vec<u8>> {
    if let Some(bytes) = ws.bytes(rel) {
        return Some(bytes.to_vec());
    }
    let file = join(ws.root(), rel);
    fs::metadata(&file).ok().filter(|m| m.len() <= MAX_READ)?;
    fs::read(file).ok()
}

/// Text that can be shown, or why not: "secret", "large" or "binary".
fn shown(rel: &str, bytes: Vec<u8>) -> std::result::Result<String, &'static str> {
    if is_secret_file(rel) {
        return Err("secret");
    }
    if bytes.contains(&0) {
        return Err("binary");
    }
    if bytes.len() > MAX_TEXT {
        return Err("large");
    }
    String::from_utf8(bytes).map_err(|_| "binary")
}

/// Code files with their revisions, and without those that Git ignores, such as what a build makes.
pub fn code_revisions(ws: &Workspace) -> BTreeMap<String, String> {
    let files: Vec<&str> = ws.files().filter(|rel| is_code_side(rel)).collect();
    let skip = if in_git(ws.root()) { ignored(ws.root(), &files) } else { BTreeSet::new() };
    files.into_iter().filter(|rel| !skip.contains(*rel)).filter_map(|rel| Some((rel.to_string(), ws.rev(rel)?.to_string()))).collect()
}

impl Cache {
    /// Files that are not as in the commit, with Git's hash of the committed content (None: not in it).
    fn differing(&mut self, ws: &Workspace, commit: &str) -> Option<BTreeMap<String, Option<String>>> {
        if self.tree.as_ref().is_none_or(|(c, _)| c != commit) {
            self.tree = Some((commit.into(), tree_of(ws.root(), commit)?));
            self.hashes.clear();
        }
        let tree = &self.tree.as_ref()?.1;
        let mut out = BTreeMap::new();
        let mut new = Vec::new();
        for rel in ws.files().filter(|rel| is_code_side(rel)) {
            let Some(hash) = tree.get(rel) else {
                new.push(rel);
                continue;
            };
            let rev = ws.rev(rel).unwrap_or_default();
            if self.hashes.get(rel).is_none_or(|(r, _)| r != rev) {
                let Some(bytes) = content(ws, rel) else { continue };
                let long = hash.len() == 64;
                let raw = blob_hash(&bytes, long);
                // Git for Windows checks files out with CR LF by default.
                let lf = if bytes.contains(&b'\r') { blob_hash(&with_lf(&bytes), long) } else { raw.clone() };
                self.hashes.insert(rel.into(), (rev.into(), [raw, lf]));
            }
            if !self.hashes[rel].1.contains(hash) {
                out.insert(rel.to_string(), Some(hash.clone()));
            }
        }
        let skip = ignored(ws.root(), &new);
        out.extend(new.into_iter().filter(|rel| !skip.contains(*rel)).map(|rel| (rel.to_string(), None)));
        // The index leaves out some files, for example in a very large project. Only a file that is really gone counts.
        let gone = tree.iter().filter(|(rel, _)| !ws.has(rel) && is_code_side(rel) && fs::symlink_metadata(join(ws.root(), rel)).is_err());
        out.extend(gone.map(|(rel, hash)| (rel.clone(), Some(hash.clone()))));
        Some(out)
    }
}

impl Start {
    /// Remember how the code is now. None when the folder is not in Git, or has no commit yet.
    pub fn now(ws: &Workspace, cache: &mut Cache) -> Option<Start> {
        if !in_git(ws.root()) {
            return None;
        }
        let commit = head(ws.root())?;
        let mut early = BTreeMap::new();
        for rel in cache.differing(ws, &commit)?.into_keys() {
            let text = content(ws, &rel).filter(|_| ws.has(&rel)).and_then(|b| shown(&rel, b).ok());
            early.insert(rel.clone(), Early { rev: ws.rev(&rel).map(String::from), text });
        }
        Some(Start { commit, early })
    }

    /// Keep it over a restart: the facts go into the state of the proposal, the texts into `dir`.
    pub fn save(&self, dir: &Path) -> Result<Value> {
        let mut early = Map::new();
        for (rel, e) in &self.early {
            if let Some(text) = &e.text {
                atomic_write(&join(dir, rel), text.as_bytes())?;
            }
            early.insert(rel.clone(), json!(e.rev));
        }
        Ok(json!({ "commit": self.commit, "early": early }))
    }

    pub fn load(dir: &Path, saved: &Value) -> Option<Start> {
        let early = saved["early"].as_object()?.iter();
        let early = early.map(|(rel, rev)| (rel.clone(), Early { rev: rev.as_str().map(String::from), text: safe_resolve(dir, rel).ok().and_then(|f| fs::read_to_string(f).ok()) }));
        Some(Start { commit: some_text(saved, "commit")?.into(), early: early.collect() })
    }
}

/// What the Review tab shows: `{ state, moved, cut, files }`.
///   state   "ok"; "no_git", "no_commit" or "failed" when there is nothing to compare with
///   moved   another commit is checked out than when the agent started
///   files   { path, from, change, rev, early, mixed, items, base, now, hidden }:
///     change  "added", "modified", "deleted" or "moved" (from `from`, same content)
///     early   it was already like this when the agent started
///     mixed   the person had changed it before; `base` is their version, not the commit's
///     items   ids of the items it is pinned to in the draft
///     hidden  why there is no text: "secret", "binary", "large" or "many"
pub fn describe(live: &Workspace, draft: &Workspace, start: Option<&Start>, cache: &mut Cache) -> Value {
    let nothing = |state: &str| json!({ "state": state, "moved": false, "cut": 0, "files": [] });
    if !in_git(live.root()) {
        return nothing("no_git");
    }
    let now = head(live.root());
    let Some(start) = start else { return nothing(if now.is_some() { "failed" } else { "no_commit" }) };
    let Some(mut changed) = cache.differing(live, &start.commit) else { return nothing("failed") };
    // A file the person had changed is worth a look even when it is as in the commit
    // again: then their change is gone.
    for (rel, e) in &start.early {
        if !changed.contains_key(rel) && live.rev(rel) != e.rev.as_deref() {
            changed.insert(rel.clone(), cache.tree.as_ref().and_then(|(_, t)| t.get(rel).cloned()));
        }
    }

    let mut pinned: HashMap<String, Vec<String>> = HashMap::new();
    for (item, (_, data)) in pin_files(draft) {
        for p in list(&data, "files") {
            // An item can pin several parts of one file.
            let items = pinned.entry(text(p, "path").into()).or_default();
            if !items.contains(&item) {
                items.push(item.clone());
            }
        }
    }

    struct Row { path: String, from: Option<String>, hash: Option<String>, early: bool, mixed: bool, items: Vec<String> }
    let mut rows: Vec<Row> = changed
        .into_iter()
        .map(|(path, hash)| {
            let before = start.early.get(&path);
            let early = before.is_some_and(|e| e.rev.as_deref() == live.rev(&path));
            Row { items: pinned.remove(&path).unwrap_or_default(), from: None, early, mixed: before.is_some() && !early, hash, path }
        })
        .collect();

    // A new file with exactly the content of one that is gone was moved.
    let hash_len = rows.iter().find_map(|r| r.hash.as_ref().map(String::len));
    let gone: Vec<usize> = (0..rows.len()).filter(|i| !live.has(&rows[*i].path) && !rows[*i].mixed && rows[*i].hash.is_some()).collect();
    if !gone.is_empty() {
        let mut taken = BTreeSet::new();
        for i in 0..rows.len() {
            if rows[i].hash.is_some() || rows[i].mixed || !live.has(&rows[i].path) {
                continue;
            }
            let Some(bytes) = content(live, &rows[i].path).filter(|b| !b.is_empty()) else { continue };
            let hash = blob_hash(&with_lf(&bytes), hash_len == Some(64));
            if let Some(g) = gone.iter().find(|g| !taken.contains(*g) && rows[**g].early == rows[i].early && rows[**g].hash.as_deref() == Some(&hash)) {
                taken.insert(*g);
                rows[i].from = Some(rows[*g].path.clone());
                rows[i].hash = Some(hash);
                // Its pins may still name the old place.
                let items = rows[*g].items.clone();
                rows[i].items.extend(items);
                rows[i].items.dedup();
            }
        }
        let mut at = 0;
        rows.retain(|_| (!taken.contains(&at), at += 1).0);
    }

    // The most useful first, in case there are too many.
    rows.sort_by(|a, b| (a.early, a.items.is_empty()).cmp(&(b.early, b.items.is_empty())).then_with(|| compare(&a.path, &b.path)));
    let cut = rows.len().saturating_sub(MAX_FILES);
    rows.truncate(MAX_FILES);
    let mut old = blobs(live.root(), &rows.iter().filter(|r| !r.mixed).filter_map(|r| r.hash.as_deref()).collect());
    let mut left = MAX_TOTAL;
    let mut files = Vec::new();
    for r in rows {
        let (mut base, mut now, mut hidden) = (None, None, None);
        let exists = live.has(&r.path);
        let existed = if r.mixed { start.early[&r.path].rev.is_some() } else { r.hash.is_some() };
        if exists {
            match content(live, &r.path).ok_or("large") {
                Ok(bytes) => {
                    if !r.mixed && r.from.is_none() && r.hash.as_ref().and_then(|h| old.get(h)).is_some_and(|note| is_lfs_note_of(note, &bytes)) {
                        continue;
                    }
                    shown(&r.path, bytes).map_or_else(|why| hidden = Some(why), |t| now = Some(t));
                }
                Err(why) => hidden = Some(why),
            }
        }
        if existed && r.mixed {
            base = start.early[&r.path].text.clone();
            if base.is_none() {
                hidden = hidden.or(Some(if is_secret_file(&r.path) { "secret" } else { "binary" }));
            }
        } else if let Some(hash) = &r.hash {
            // Two files can have the same content, so it is copied, not taken.
            match old.get_mut(hash).ok_or("large").and_then(|b| shown(&r.path, b.clone())) {
                Ok(t) => base = Some(t),
                Err(why) => hidden = hidden.or(Some(why)),
            }
        }
        let size = base.as_ref().map_or(0, String::len) + now.as_ref().map_or(0, String::len);
        if hidden.is_none() && size > left {
            hidden = Some("many");
        }
        if hidden.is_some() {
            (base, now) = (None, None);
        } else {
            left -= size;
        }
        let change = match (existed, exists) {
            _ if r.from.is_some() => "moved",
            (false, _) => "added",
            (_, false) => "deleted",
            _ => "modified",
        };
        files.push(json!({ "path": r.path, "from": r.from, "change": change, "rev": live.rev(&r.path), "early": r.early, "mixed": r.mixed, "items": r.items, "base": base, "now": now, "hidden": hidden }));
    }
    json!({ "state": "ok", "moved": now.as_ref() != Some(&start.commit), "cut": cut, "files": files })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_a_content_as_git_does() {
        // git hash-object of "hello\n", in both kinds of project
        assert_eq!(blob_hash(b"hello\n", false), "ce013625030ba8dba906f756967f9e9ca394464a");
        assert_eq!(blob_hash(b"hello\n", true), "2cf8d83d9ee29543b34a87727421fdecb7e3f3a183d337639025de576db9ebb4");
        assert_eq!(with_lf(b"a\r\nb\rc\r\n"), b"a\nb\rc\n");
    }
}
