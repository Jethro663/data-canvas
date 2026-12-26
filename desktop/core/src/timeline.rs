//! Timeline: what changed in the workspace, when and why, in words.
//!
//! One Markdown file per entry, `jdc/timeline/YYYY-MM-DD-HHMMSS-<title>.md` (UTC), so
//! two entries never fight over one file, the folder sorts itself, and it reads
//! well in Git or any editor. There are three sources:
//!   review  the app writes it when the person keeps an agent's changes. The app
//!           fills in what changed; the agent gave the why (`jdc review submit`).
//!   note    the person asked for it, with "New note" in the Timeline tab.
//!   agent   an agent wrote it with `jdc timeline add` while review was off.
//!
//! Frontmatter: id, title, type: timeline, at, source, by (the agent), items (ids
//! of the documents, boards and ERDs it is about). The body starts with the
//! title and a line with the time, then sections; see `compose`. An entry is not
//! a "doc": it can be searched, but it is not in the graph, the item list, the
//! traceability report or the export.
//!
//! Entries are a record: the app adds notes to the end, and refuses every other
//! change (`refuse_entry`, used by the write path in `workspace.rs`).

use crate::frontmatter::{self, yaml_scalar};
use crate::layout::relative_link;
use crate::util::*;
use crate::workspace::Workspace;
use indexmap::IndexSet;
use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

macro_rules! re {
    ($name:ident, $pattern:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).unwrap());
    };
}
// The full name is checked, so another file someone keeps in a "timeline" folder stays an ordinary document.
re!(ENTRY, r"(?i)^(?:jdc/)?timeline/([0-9]{4}-[0-9]{2}-[0-9]{2})-([0-9]{2})([0-9]{2})([0-9]{2})-[^/]+\.md$");
// Title line and the line with the time; the app shows both itself.
re!(TOP, r"^\s*# .*\r?\n\s*(?:_.*_\r?\n\s*)?");
re!(BIG_HEADING, r"(?m)^#{1,3}(\s)");
re!(LIST_LINE, r"(?m)^\s*([-*+]|[0-9]+[.)])\s");
re!(NOTES, r"(?m)^## Added later\s*$");

/// Longest text taken per section, and most lines per list. An entry is a summary.
const MAX_TEXT: usize = 4000;
const MAX_LINES: usize = 20;
/// Entries returned when the caller does not say how many.
pub const DEFAULT_LIMIT: usize = 50;

pub fn is_entry_path(rel: &str) -> bool {
    ENTRY.is_match(rel)
}

pub fn refuse_entry(rel: &str) -> Result<()> {
    if is_entry_path(rel) {
        return Err(err("PERMISSION_DENIED", format!("\"{rel}\" is a timeline entry. Entries are a record and do not change; the person can add a note to one in the app.")));
    }
    Ok(())
}

// ---------------------------------------------------------------- reading

/// One entry as facts plus its Markdown. Tolerates missing keys, because people may edit the file elsewhere.
pub fn parse_entry(rel: &str, title: &str, content: &str) -> Value {
    let (fm, body) = frontmatter::split(content);
    let meta = Value::Object(frontmatter::parse(fm));
    let from_name = ENTRY.captures(rel).map(|m| format!("{}T{}:{}:{}.000Z", &m[1], &m[2], &m[3], &m[4])).unwrap_or_default();
    json!({
        "id": some_text(&meta, "id").map_or_else(|| format!("path:{rel}"), String::from), "path": rel, "title": title,
        "at": some_text(&meta, "at").unwrap_or(&from_name), "source": some_text(&meta, "source").unwrap_or("note"), "by": some_text(&meta, "by"),
        "items": list(&meta, "items"), "body": TOP.replace(body, ""),
    })
}

// ---------------------------------------------------------------- writing

fn clean(v: &Value, key: &str) -> String {
    let normal = text(v, key).replace("\r\n", "\n");
    // Headings from outside get smaller, so they cannot pass for the entry's own sections.
    BIG_HEADING.replace_all(cut(normal.trim(), MAX_TEXT).trim(), "####$1").into_owned()
}

/// One bullet per line, unless the text already is a list.
fn bullets(v: &Value, key: &str) -> String {
    let text = clean(v, key);
    if text.is_empty() || LIST_LINE.is_match(&text) {
        return text;
    }
    text.split('\n').filter(|l| !l.trim().is_empty()).map(|l| format!("- {}", l.trim())).collect::<Vec<_>>().join("\n")
}

fn capped(mut lines: Vec<String>, indent: &str) -> Vec<String> {
    if lines.len() > MAX_LINES {
        let more = lines.len() - MAX_LINES;
        lines.truncate(MAX_LINES);
        lines.push(format!("{indent}- and {more} more"));
    }
    lines
}

fn type_word(c: &Value) -> Option<&'static str> {
    match text(c, "type") {
        "doc" => Some("document"),
        "board" => Some("board"),
        "erd" => Some("ERD"),
        _ => None,
    }
}

/// A link that also works outside the app, for as long as the file stays where it is.
fn link_to(c: &Value, from: &str) -> String {
    let href = relative_link(from, text(c, "path"));
    let mut title = String::new();
    for ch in one_line(text(c, "title")).chars() {
        if "[]\\".contains(ch) {
            title.push('\\');
        }
        title.push(ch);
    }
    format!("[{title}]({href})")
}

fn change_lines(c: &Value, rel: &str) -> Vec<String> {
    let change = text(c, "change");
    let line = if text(c, "type") == "links" {
        "- Changed links between items".to_string()
    } else {
        let word = match change {
            "added" => "New",
            "moved" => "Moved",
            "deleted" => "Deleted",
            _ => "Changed",
        };
        let target = if change == "deleted" { one_line(text(c, "title")) } else { link_to(c, rel) };
        let from = if change == "moved" { format!(", from `{}`", text(c, "from")) } else { String::new() };
        format!("- {word} {}: {target}{from}", type_word(c).unwrap_or("file"))
    };
    let parts = list(c, "kept").iter().filter_map(Value::as_str).map(one_line).filter(|s| !s.is_empty()).map(|s| format!("  - {s}")).collect();
    std::iter::once(line).chain(capped(parts, "  ")).collect()
}

fn rejected_line(r: &Value) -> String {
    let note = one_line(text(r, "note"));
    format!("- {}{}", one_line(text(r, "label")), if note.is_empty() { note } else { format!(". Reason: {note}") })
}

/// The time as people read it, in UTC like the file name.
fn shown(at: &str) -> String {
    format!("{} {} UTC", &at[..10], &at[11..16])
}

/// `rel` is the path the entry will have.
fn compose(rel: &str, id: &str, at: &str, title: &str, source: &str, e: &Value) -> String {
    let by = one_line(text(e, "by"));
    let by = cut(&by, 60);
    let agent = if by.is_empty() { "an agent" } else { by };
    let who = match source {
        "review" => format!("{agent}, kept after review"),
        "note" => "a note by the person".into(),
        _ => agent.into(),
    };
    let scalar = |s: &str| yaml_scalar(&json!(s));
    let changes = list(e, "changes");
    let items: IndexSet<&str> = changes.iter().filter(|c| type_word(c).is_some()).filter_map(|c| some_text(c, "id")).collect();
    let mut front = vec![format!("id: {id}"), format!("title: {}", scalar(title)), "type: timeline".into(), format!("at: {}", scalar(at)), format!("source: {source}")];
    if !by.is_empty() {
        front.push(format!("by: {}", scalar(by)));
    }
    if !items.is_empty() {
        front.push("items:".into());
        front.extend(items.iter().map(|i| format!("  - {}", scalar(i))));
    }
    let mut why = clean(e, "why");
    if why.is_empty() && source != "note" {
        why = "The agent gave no reason.".into();
    }
    let about = if source == "review" {
        ("What changed", changes.iter().flat_map(|c| change_lines(c, rel)).collect::<Vec<_>>())
    } else {
        ("About", changes.iter().map(|c| format!("- {}", link_to(c, rel))).collect())
    };
    let rejected = capped(list(e, "rejected").iter().filter(|r| !one_line(text(r, "label")).is_empty()).map(rejected_line).collect(), "");
    let sections = [("", clean(e, "message")), ("Why", why), ("Decisions", bullets(e, "decisions")), ("Risks", bullets(e, "risks")), (about.0, about.1.join("\n")), ("Not kept", rejected.join("\n"))];
    let mut out = format!("---\n{}\n---\n# {title}\n\n_{}, {who}_\n", front.join("\n"), shown(at));
    for (name, text) in sections.iter().filter(|(_, text)| !text.is_empty()) {
        let heading = if name.is_empty() { String::new() } else { format!("## {name}\n\n") };
        out += &format!("\n{heading}{text}\n");
    }
    out
}

/// Write an entry. `e`: title, message, why, decisions, risks, by, rejected and
/// `changes`: { type, change, id, title, path, from?, kept? }, where `kept` is a
/// list of sentences about the parts that changed. Returns { id, path, title }.
pub fn add_entry(ws: &mut Workspace, source: &str, e: &Value) -> Result<Value> {
    let changes = list(e, "changes");
    let mut title = cut(&one_line(text(e, "title")), 120).trim().to_string();
    if let Some(first) = changes.first().filter(|_| title.is_empty()) {
        let first = if text(first, "type") == "links" { "links between items".into() } else { one_line(text(first, "title")) };
        let more = if changes.len() > 1 { format!(" and {} more", changes.len() - 1) } else { String::new() };
        title = format!("Changes to {first}{more}");
    }
    if title.is_empty() {
        return Err(err("INVALID_INPUT", "A timeline entry needs a title."));
    }
    let (at, id) = (iso_now(), new_id("tl"));
    let rel = ws.unique_path(&format!("{}timeline", ws.home()), &format!("{}-{}-{}", &at[..10], at[11..19].replace(':', ""), slugify(&title)), ".md");
    ws.write_raw(&rel, compose(&rel, &id, &at, &title, source, e).as_bytes(), "timeline", None)?;
    Ok(json!({ "id": id, "path": rel, "title": title }))
}

/// An entry someone asked for. `items` lists ids or paths of what it is about.
pub fn note_entry(ws: &mut Workspace, body: &Value, source: &str) -> Result<Value> {
    let mut changes: Vec<Value> = Vec::new();
    for item in list(body, "items") {
        let facts = ws.facts(&plain(item))?;
        if !changes.contains(&facts) {
            changes.push(facts);
        }
    }
    if one_line(text(body, "title")).is_empty() {
        return Err(err("INVALID_INPUT", "A timeline entry needs a title."));
    }
    let by = if source == "agent" { body["agent"].clone() } else { Value::Null };
    add_entry(ws, source, &json!({ "title": body["title"], "message": body["message"], "why": body["why"], "decisions": body["decisions"], "risks": body["risks"], "by": by, "changes": changes }))
}

/// Add a note below an entry. What was written before stays as it is.
pub fn add_note(ws: &mut Workspace, id_or_path: &str, body: &Value) -> Result<Value> {
    let entry = ws.facts(id_or_path)?;
    let path = text(&entry, "path");
    if text(&entry, "type") != "timeline" {
        return Err(err("INVALID_INPUT", format!("\"{path}\" is not a timeline entry.")));
    }
    let note = clean(body, "text");
    if note.is_empty() {
        return Err(err("INVALID_INPUT", "The note is empty."));
    }
    let bytes = ws.read_file_bytes(path)?;
    let before = String::from_utf8_lossy(&bytes);
    let before = before.trim_end();
    let heading = if NOTES.is_match(before) { "\n" } else { "\n\n## Added later\n\n" };
    // Later lines are indented, so they stay part of this bullet.
    let note = note.split('\n').enumerate().map(|(i, l)| if i == 0 || l.is_empty() { l.to_string() } else { format!("  {l}") }).collect::<Vec<_>>().join("\n");
    let rev = ws.rev(path).map(String::from);
    ws.write_raw(path, format!("{before}{heading}- {}: {note}\n", shown(&iso_now())).as_bytes(), "timeline", rev.as_deref())?;
    Ok(json!({ "id": entry["id"], "path": path, "title": entry["title"] }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_full_entry_names_are_entries() {
        assert!(is_entry_path("timeline/2026-12-25-162714-add-sign-in.md"));
        assert!(is_entry_path("jdc/timeline/2026-12-25-162714-add-sign-in.md"));
        for p in ["timeline/plan.md", "docs/timeline/2026-12-25-162714-x.md", "timeline/2026-12-25-162714-x/y.md"] {
            assert!(!is_entry_path(p), "{p}");
        }
    }

    #[test]
    fn an_entry_reads_back_as_it_was_written() {
        let e = json!({ "title": "x", "why": "# Because", "decisions": "one\ntwo", "by": "Claude Code", "changes": [{ "type": "doc", "change": "added", "id": "doc-a", "title": "A [b]", "path": "docs/a (1).md", "kept": ["New text"] }] });
        let file = compose("timeline/2026-12-25-162714-say-hi.md", "tl-1", "2026-12-25T16:27:14.000Z", "Say \"hi\"", "review", &e);
        let read = parse_entry("timeline/2026-12-25-162714-say-hi.md", "t", &file);
        assert_eq!(read["items"], json!(["doc-a"]));
        assert_eq!(read["body"], "## Why\n\n#### Because\n\n## Decisions\n\n- one\n- two\n\n## What changed\n\n- New document: [A \\[b\\]](../docs/a%20%281%29.md)\n  - New text\n");
        assert_eq!(frontmatter::parse(frontmatter::split(&file).0)["title"], "Say \"hi\"");
    }
}
