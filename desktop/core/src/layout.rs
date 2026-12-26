//! Where J-D-C keeps its files in a project, and moving an older project over.
//!
//! Everything the app makes goes into one visible folder, `jdc/`: the manifest,
//! links, docs, boards, models, assets, pins and timeline. Two things stay
//! outside: `AGENTS.md`, because agents look for it in the top folder, and the
//! hidden `.jdc/` with old versions and deleted files. Folders made before this
//! rule have all of it in the top folder. They keep working as they are, and new
//! items join the old ones there, until the person moves them over.
//!
//! The rules of the move:
//!   - Only what is surely J-D-C's moves. A project often has its own `docs`,
//!     `models` or `assets`, and moving those would break it. What stays is
//!     listed with the reason, and still opens.
//!   - Old versions, deleted files and links follow. Ids do not change.
//!   - It can be done again. Links are corrected after the files have moved, and
//!     only links that no longer lead anywhere, so it does not matter what an
//!     earlier attempt got done. The manifest moves last: until then the project
//!     counts as an old one, and the app offers the move again.

use crate::frontmatter;
use crate::schemas;
use crate::util::*;
use crate::workspace::{Entry, Workspace, resolve_link};
use regex::Regex;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::LazyLock;
use std::{fs, io};

/// The one folder, as the start of a path.
pub const HOME: &str = "jdc/";

/// Folders that older versions made in the top folder.
const OLD_FOLDERS: [&str; 6] = ["docs", "boards", "models", "assets", "pins", "timeline"];

/// Links to files in Markdown: `[a](b.md)`, `![a](<b c.png>)`, `[a]: b.md` and `<img src="b.png">`.
/// The address is the only group that matches.
static LINKS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?m)\]\(\s*(?:<([^>\r\n]+)>|([^)\s<]+))|^ {0,3}\[[^\]^\r\n][^\]\r\n]*\]:[ \t]*([^\s<]+)|\b(?:src|href)="([^"\r\n]+)""#).unwrap());
static SCHEME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:[A-Za-z][A-Za-z0-9+.-]*:|[/#?])").unwrap());

/// A path without the `jdc/` in front, so that a rule holds for both places.
pub fn inner(rel: &str) -> &str {
    rel.strip_prefix(HOME).unwrap_or(rel)
}

/// Is this a file that every workspace needs, in either place?
pub fn is_required(rel: &str) -> bool {
    matches!(inner(rel), "jdc.json" | "links.json")
}

/// Where new files go: `jdc/`, or "" for a project that still has the old layout.
pub fn home(ws: &Workspace) -> &'static str {
    if ws.has("jdc/jdc.json") {
        HOME
    } else if ws.has("jdc.json") || ws.has("jdc") || ws.entries().any(is_ours) {
        "" // `has("jdc")`: a file with that name is in the way of the folder
    } else {
        HOME
    }
}

/// Should the app offer to move this project over?
pub fn is_old(ws: &Workspace) -> bool {
    home(ws).is_empty() && refusal(ws).is_none() && ws.root().file_name().is_none_or(|n| n != "jdc") && ws.entries().any(is_ours)
}

/// Why this project cannot be moved.
fn refusal(ws: &Workspace) -> Option<&'static str> {
    if ws.has("jdc") {
        return Some("This folder has a file called \"jdc\", so there cannot be a folder with that name. Rename the file first.");
    }
    let both = |name: &str| ws.has(name) && ws.has(&format!("{HOME}{name}"));
    if both("jdc.json") || both("links.json") {
        return Some("This project has J-D-C files both in the top folder and in jdc/, and they may say different things. Compare jdc.json and links.json with the ones in jdc/, and delete those you do not need.");
    }
    None
}

/// Surely made by or for J-D-C, and still in the old place?
fn is_ours(e: &Entry) -> bool {
    let top = e.path.split_once('/').map_or("", |(top, _)| top);
    match e.kind_of_file {
        "workspace" | "pins" | "timeline" => top != "jdc",
        "links" => top != "jdc" && e.errors.is_empty(),
        "board" | "erd" => is_item_folder(top),
        // Other tools write documents with an id too (Docusaurus does), but not with J-D-C's type and status.
        "doc" => is_item_folder(top) && has_id(e) && e.status.is_some() && has_type(e),
        _ => false,
    }
}

fn is_item_folder(top: &str) -> bool {
    matches!(top, "docs" | "boards" | "models")
}

/// Has an id of its own, so links to it do not go by its path.
fn has_id(e: &Entry) -> bool {
    e.id.as_ref().is_some_and(|id| !id.starts_with("path:"))
}

fn has_type(e: &Entry) -> bool {
    let text = String::from_utf8_lossy(e.bytes.as_deref().unwrap_or_default());
    frontmatter::parse(frontmatter::split(&text).0).get("type").is_some_and(|t| schemas::doc_kinds().contains(t))
}

/// What the move would do.
pub struct Plan {
    /// From and to.
    moves: Vec<(String, String)>,
    /// Files in the old folders that stay, and why.
    stays: Vec<(String, &'static str)>,
}

pub fn plan(ws: &Workspace) -> Result<Plan> {
    if let Some(why) = refusal(ws) {
        return Err(err("INVALID_INPUT", why));
    }
    // A document someone wrote by hand is J-D-C's too once a typed link or a pin uses its id.
    let mut used: HashSet<String> = ws.links().iter().flat_map(|l| [text(l, "from"), text(l, "to")]).map(String::from).collect();
    used.extend(ws.entries().filter(|e| e.kind_of_file == "pins").filter_map(Entry::data).map(|d| text(&d, "item").to_string()));
    let mut out = Plan { moves: Vec::new(), stays: Vec::new() };
    let mut assets = Vec::new();
    for e in ws.entries() {
        let top = e.path.split_once('/').map_or("", |(top, _)| top);
        let ours = is_ours(e) || (e.kind_of_file == "doc" && is_item_folder(top) && e.id.as_ref().is_some_and(|id| has_id(e) && used.contains(id)));
        if ours && is_item_folder(top) && !(has_id(e) && e.errors.is_empty()) {
            // Links to it go by its path, or the app cannot read it.
            out.stays.push((e.path.clone(), "It has a problem. Fix it (see the Problems panel) and move again."));
        } else if ours {
            let to = format!("{HOME}{}", e.path);
            if join(ws.root(), &to).exists() {
                out.stays.push((e.path.clone(), "There is already a file with this name in jdc/."));
            } else {
                out.moves.push((e.path.clone(), to));
            }
        } else if top == "assets" {
            assets.push(e);
        } else if is_item_folder(top) {
            out.stays.push((e.path.clone(), "Not made by J-D-C."));
        }
    }
    plan_assets(ws, &assets, &mut out);
    let order = |p: &String| (is_required(p), p == "jdc.json");
    out.moves.sort_by(|a, b| order(&a.0).cmp(&order(&b.0)).then_with(|| compare(&a.0, &b.0)));
    out.stays.sort_by(|a, b| compare(&a.0, &b.0));
    Ok(out)
}

/// An image moves when a moving document shows it, or when it is the exported
/// picture of a moving diagram. It stays when a file that is not Markdown names
/// it, because that may be the project's code and nobody would correct it.
fn plan_assets(ws: &Workspace, assets: &[&Entry], out: &mut Plan) {
    let moving: Vec<&Entry> = out.moves.iter().filter_map(|(from, _)| ws.entry(from)).collect();
    let mut wanted: HashSet<String> = HashSet::new();
    for e in &moving {
        match e.kind_of_file {
            "doc" => wanted.extend(links_of(&String::from_utf8_lossy(e.bytes.as_deref().unwrap_or_default())).into_iter().filter_map(|l| target(&e.path, l).map(|(path, _)| path))),
            "board" | "erd" => wanted.extend(["png", "svg"].map(|ext| format!("assets/{}.{ext}", export_name(&e.path)))),
            _ => {}
        }
    }
    let ours: HashSet<&str> = moving.iter().map(|e| e.path.as_str()).collect();
    let mut names: HashMap<&str, bool> = assets.iter().filter(|e| wanted.contains(&e.path)).map(|e| (base_name(&e.path), false)).collect();
    if !names.is_empty() {
        let any = names.keys().map(|n| regex::escape(n)).collect::<Vec<_>>().join("|");
        let any = regex::bytes::Regex::new(&any).ok();
        for e in ws.entries().filter(|e| e.kind_of_file == "file" && !ours.contains(e.path.as_str())) {
            let Some(bytes) = e.bytes.as_deref() else { continue };
            match &any {
                Some(any) => for m in any.find_iter(bytes) {
                    if let Some(named) = std::str::from_utf8(m.as_bytes()).ok().and_then(|n| names.get_mut(n)) {
                        *named = true;
                    }
                },
                None => names.values_mut().for_each(|named| *named = true), // far too many names to look for
            }
        }
    }
    for e in assets {
        let to = format!("{HOME}{}", e.path);
        let why = if !wanted.contains(&e.path) {
            "No J-D-C document shows it."
        } else if names.get(base_name(&e.path)) == Some(&true) {
            "Other files in the project name it."
        } else if join(ws.root(), &to).exists() {
            "There is already a file with this name in jdc/."
        } else {
            out.moves.push((e.path.clone(), to));
            continue;
        };
        out.stays.push((e.path.clone(), why));
    }
}

/// The name the editors give an exported diagram: that of its file (BoardEditor.tsx, ErdEditor.tsx).
fn export_name(rel: &str) -> &str {
    let base = base_name(rel);
    base.strip_suffix(".board.json").or_else(|| base.strip_suffix(".erd.json")).unwrap_or(base)
}

// ------------------------------------------------------------------- links

fn links_of(text: &str) -> Vec<&str> {
    LINKS.captures_iter(text).filter_map(|m| m.iter().skip(1).flatten().next().map(|g| g.as_str())).collect()
}

/// The path a link in the file `from` leads to, and what follows it (`#heading`). None for web addresses.
fn target<'a>(from: &str, link: &'a str) -> Option<(String, &'a str)> {
    if SCHEME.is_match(link) {
        return None;
    }
    let end = link.find(['#', '?']).unwrap_or(link.len());
    Some((resolve_link(from, &decode(&link[..end])), &link[end..]))
}

/// The address of `to` as written in the file `from`.
pub fn relative_link(from: &str, to: &str) -> String {
    let dir: Vec<&str> = parent_of(from).split('/').filter(|p| !p.is_empty()).collect();
    let to: Vec<&str> = to.split('/').collect();
    let same = dir.iter().zip(&to[..to.len() - 1]).take_while(|(a, b)| a == b).count();
    let up = std::iter::repeat_n("..".to_string(), dir.len() - same);
    let down = to[same..].iter().map(|p| encode(p).replace('(', "%28").replace(')', "%29"));
    up.chain(down).collect::<Vec<_>>().join("/")
}

/// Correct the links in the Markdown file `rel` that lead nowhere since the
/// move. None when nothing changes. `exists` tells whether a path exists now.
fn repair(rel: &str, text: &str, exists: &dyn Fn(&str) -> bool) -> Option<String> {
    let mut out = String::with_capacity(text.len());
    let mut done = 0;
    for m in LINKS.captures_iter(text) {
        let Some(link) = m.iter().skip(1).flatten().next() else { continue };
        let Some((now, rest)) = target(rel, link.as_str()) else { continue };
        if exists(&now) {
            continue;
        }
        // What it meant when this file was still in the old place.
        let Some((meant, _)) = target(inner(rel), link.as_str()) else { continue };
        let moved = format!("{HOME}{meant}");
        let Some(place) = [meant, moved].into_iter().find(|p| exists(p)) else { continue };
        out.push_str(&text[done..link.start()]);
        out.push_str(&relative_link(rel, &place));
        out.push_str(rest);
        done = link.end();
    }
    if done == 0 {
        return None;
    }
    out.push_str(&text[done..]);
    Some(out)
}

/// Every Markdown file with links to correct, and its new text. `now` gives the
/// path of a file after the move.
fn repairs(ws: &Workspace, now: &dyn Fn(&str) -> String, exists: &dyn Fn(&str) -> bool) -> Vec<(String, String)> {
    let markdown = ws.entries().filter(|e| matches!(e.kind_of_file, "doc" | "timeline"));
    let mut out: Vec<(String, String)> = markdown.filter_map(|e| Some((e.path.clone(), repair(&now(&e.path), ws.text(&e.path)?, exists)?))).collect();
    out.sort_by(|a, b| compare(&a.0, &b.0));
    out
}

// -------------------------------------------------------------------- move

/// What the move would do, for the person: `moves` { from, to }, `stays`
/// { path, why } and `edits`, the files outside `jdc/` whose text changes.
pub fn preview(ws: &Workspace) -> Result<Value> {
    let plan = plan(ws)?;
    let to: HashMap<&str, &str> = plan.moves.iter().map(|(from, to)| (from.as_str(), to.as_str())).collect();
    let arrives: HashSet<&str> = to.values().copied().collect();
    let exists = |p: &str| arrives.contains(p) || (!to.contains_key(p) && join(ws.root(), p).exists());
    let now = |p: &str| to.get(p).map_or_else(|| p.to_string(), |t| (*t).to_string());
    let mut edits: Vec<String> = repairs(ws, &now, &exists).into_iter().map(|(rel, _)| rel).filter(|rel| !to.contains_key(rel.as_str()) && !rel.starts_with(HOME)).collect();
    if ws.text("AGENTS.md").is_some_and(|t| new_guide(t).is_some()) && !edits.iter().any(|e| e == "AGENTS.md") {
        edits.push("AGENTS.md".into());
    }
    let moves: Vec<Value> = plan.moves.iter().map(|(from, to)| json!({ "from": from, "to": to })).collect();
    let stays: Vec<Value> = plan.stays.iter().map(|(path, why)| json!({ "path": path, "why": why })).collect();
    Ok(json!({ "moves": moves, "stays": stays, "edits": edits }))
}

/// Move everything J-D-C has in the top folder into `jdc/`. Returns
/// { moved, edited, problems }, where `problems` are sentences about files whose
/// links could not be corrected.
pub fn move_over(ws: &mut Workspace) -> Result<Value> {
    let plan = plan(ws)?;
    if plan.moves.is_empty() {
        return Err(err("INVALID_INPUT", "There is nothing to move."));
    }
    let (last, first): (Vec<_>, Vec<_>) = plan.moves.iter().partition(|(from, _)| is_required(from));
    let mut moved = 0;
    let stopped = |moved: usize, e: JdcError| err("IO_ERROR", format!("Moved {moved} of {} files, then stopped: {} Nothing is lost. Move again to finish.", plan.moves.len(), e.message));
    ws.relocate(&first, &mut moved).map_err(|e| stopped(moved, e))?;
    for dir in OLD_FOLDERS {
        remove_empty(&join(ws.root(), dir));
    }
    for dir in ["docs", "boards", "models", "assets"] {
        fs::create_dir_all(join(ws.root(), &format!("{HOME}{dir}")))?;
    }

    let (mut edited, mut problems) = (Vec::new(), Vec::new());
    let root = ws.root().to_path_buf();
    let mut texts = repairs(ws, &|p| p.to_string(), &|p| join(&root, p).exists());
    let guide = texts.iter().position(|(rel, _)| rel == "AGENTS.md").map(|i| texts.remove(i).1).or_else(|| ws.text("AGENTS.md").map(String::from));
    if let Some(guide) = guide {
        let guide = new_guide(&guide).unwrap_or(guide);
        if ws.text("AGENTS.md") != Some(&guide) {
            texts.push(("AGENTS.md".into(), guide));
        }
    }
    for (rel, text) in texts {
        let actor = if ws.entry(&rel).is_some_and(|e| e.kind_of_file == "timeline") { "timeline" } else { "app" };
        let rev = ws.rev(&rel).map(String::from);
        match ws.write_raw(&rel, text.as_bytes(), actor, rev.as_deref()) {
            Ok(_) => edited.push(rel),
            Err(e) => problems.push(format!("The links in {rel} still show the old place: {}", e.message)),
        }
    }
    ws.move_trash_notes();
    ws.relocate(&last, &mut moved).map_err(|e| stopped(moved, e))?;
    Ok(json!({ "moved": moved, "edited": edited, "problems": problems }))
}

/// Where a deleted file belongs after the move, None when it was not J-D-C's.
pub fn new_place(rel: &str, id: &str) -> Option<String> {
    let top = rel.split_once('/').map_or("", |(top, _)| top);
    let ours = matches!(top, "pins" | "timeline") || is_required(rel) || (is_item_folder(top) && !id.is_empty() && !id.starts_with("path:"));
    (ours && !rel.starts_with(HOME)).then(|| format!("{HOME}{rel}"))
}

/// An AGENTS.md from an older version names the old places in its table. Change
/// only those cells: the rest may have been edited. None when there are none.
fn new_guide(text: &str) -> Option<String> {
    if !text.contains("J-D-C") {
        return None;
    }
    let mut out = text.to_string();
    for place in ["jdc.json", "docs/*.md", "boards/*.board.json", "models/*.erd.json", "links.json", "pins/*.json", "assets/", "timeline/"] {
        out = out.replace(&format!("\n| `{place}` |"), &format!("\n| `{HOME}{place}` |"));
    }
    (out != text).then_some(out)
}

/// Remove a folder when neither it nor a folder in it has any file.
fn remove_empty(dir: &Path) {
    fn has_files(dir: &Path) -> io::Result<bool> {
        for e in fs::read_dir(dir)? {
            let e = e?;
            if !e.file_type()?.is_dir() || has_files(&e.path())? {
                return Ok(true);
            }
        }
        Ok(false)
    }
    /// `remove_dir` refuses a folder with something in it, so a file added just now is safe.
    fn remove(dir: &Path) -> io::Result<()> {
        for e in fs::read_dir(dir)? {
            remove(&e?.path())?;
        }
        fs::remove_dir(dir)
    }
    let real = fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir());
    if real && matches!(has_files(dir), Ok(false)) {
        let _ = remove(dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_are_written_from_the_file_they_are_in() {
        assert_eq!(relative_link("jdc/docs/a.md", "jdc/docs/b.md"), "b.md");
        assert_eq!(relative_link("jdc/docs/a.md", "README.md"), "../../README.md");
        assert_eq!(relative_link("README.md", "jdc/docs/a (1).md"), "jdc/docs/a%20%281%29.md");
        assert_eq!(relative_link("jdc/docs/a.md", "../other/x.md"), "../../../other/x.md");
    }

    #[test]
    fn only_links_that_broke_are_corrected() {
        let files = ["jdc/docs/a.md", "jdc/docs/b.md", "jdc/assets/x y.png", "README.md", "src/a.ts"];
        let exists = |p: &str| files.contains(&p);
        let text = "[b](b.md) ![x](<../assets/x y.png>) [r](../README.md#top) [s]: no\n[s]: ../src/a.ts\r\n[w](https://x.y/README.md) [gone](../gone.md) <img src=\"../README.md\">";
        let now = repair("jdc/docs/a.md", text, &exists).unwrap();
        assert_eq!(now, "[b](b.md) ![x](<../assets/x y.png>) [r](../../README.md#top) [s]: no\n[s]: ../../src/a.ts\r\n[w](https://x.y/README.md) [gone](../gone.md) <img src=\"../../README.md\">");
        assert_eq!(repair("jdc/docs/a.md", &now, &exists), None);
        assert_eq!(repair("README.md", "[a](docs/a.md?x#y) `docs/a.md`", &exists).unwrap(), "[a](jdc/docs/a.md?x#y) `docs/a.md`");
    }
}
