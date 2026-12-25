//! Minimal Markdown frontmatter reader and in-place editor.
//!
//! J-D-C needs a few simple keys (id, title, type, status, tags). `set_keys`
//! replaces or adds only the lines of the keys it changes. Everything else in
//! the file, such as key order and comments, stays byte for byte the same.

use crate::util::plain;
use regex::Regex;
use serde_json::{Map, Value};
use std::sync::LazyLock;

macro_rules! re {
    ($name:ident, $pattern:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).unwrap());
    };
}
re!(OPEN, r"^\x{feff}?---\r?\n");
re!(KEY, r"^([A-Za-z_][0-9A-Za-z_-]*):\s*(.*)$");
re!(COMMENT, r"\s+#.*$");
re!(LIST_ITEM, r"^\s+-\s+");
re!(PLAIN_SCALAR, r"^[A-Za-z_][0-9A-Za-z_ .\-/]*$");
re!(KEYWORD, r"(?i)^(true|false|null|yes|no|~)$");

/// Split a file into its raw frontmatter (None when there is none) and the body.
pub fn split(text: &str) -> (Option<&str>, &str) {
    let Some(open) = OPEN.find(text) else { return (None, text) };
    let mut at = open.end();
    for line in text[open.end()..].split_inclusive('\n') {
        if matches!(line.trim_end(), "---" | "...") {
            return (Some(&text[open.end()..at]), &text[at + line.len()..]);
        }
        at += line.len();
    }
    (None, text)
}

fn unquote(v: &str) -> String {
    let s = v.trim();
    // Written by yaml_scalar below, so \" and \\ inside must become " and \ again.
    if s.len() > 1 && s.starts_with('"') && s.ends_with('"') && let Ok(plain) = serde_json::from_str(s) {
        return plain;
    }
    for q in ['"', '\''] {
        if s.starts_with(q) && s.ends_with(q) {
            return s.get(1..s.len().max(2) - 1).unwrap_or("").to_string();
        }
    }
    s.to_string()
}

/// Read the simple top-level keys. Each value is a string or a list of strings.
/// Nested YAML is ignored here but kept in the file.
pub fn parse(fm: Option<&str>) -> Map<String, Value> {
    let mut out = Map::new();
    let lines: Vec<&str> = fm.unwrap_or("").lines().collect();
    let mut i = 0;
    while i < lines.len() {
        let found = KEY.captures(lines[i]);
        i += 1;
        let Some(m) = found else { continue };
        let val = COMMENT.replace(m.get(2).map_or("", |v| v.as_str()), "");
        let trimmed = val.trim();
        let value = if val.is_empty() {
            let mut items = Vec::new();
            while let Some(item) = lines.get(i).and_then(|l| LIST_ITEM.find(l).map(|m| &l[m.end()..])) {
                items.push(Value::String(unquote(item)));
                i += 1;
            }
            if items.is_empty() { Value::String(String::new()) } else { Value::Array(items) }
        } else if trimmed.len() >= 2 && trimmed.starts_with('[') && trimmed.ends_with(']') {
            trimmed[1..trimmed.len() - 1].split(',').map(unquote).filter(|s| !s.is_empty()).map(Value::String).collect()
        } else {
            Value::String(unquote(&val))
        };
        out.insert(m[1].to_string(), value);
    }
    out
}

pub fn yaml_scalar(v: &Value) -> String {
    let s = plain(v);
    if PLAIN_SCALAR.is_match(&s) && !KEYWORD.is_match(&s) { s } else { Value::String(s).to_string() }
}

fn yaml_line(key: &str, value: &Value) -> String {
    match value {
        Value::Array(a) => format!("{key}: [{}]", a.iter().map(yaml_scalar).collect::<Vec<_>>().join(", ")),
        v => format!("{key}: {}", yaml_scalar(v)),
    }
}

fn is_blank(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::String(s) => s.is_empty(),
        Value::Array(a) => a.is_empty(),
        _ => false,
    }
}

/// Return `text` with the given keys set, or removed when a value is null or
/// empty. Adds a frontmatter block when the file has none.
pub fn set_keys(text: &str, updates: &Map<String, Value>) -> String {
    let eol = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let bom = if text.starts_with('\u{feff}') { "\u{feff}" } else { "" };
    let (fm, body) = split(text);
    let mut lines: Vec<String> = fm.unwrap_or("").lines().map(String::from).collect();
    for (key, value) in updates {
        let new = (!is_blank(value)).then(|| yaml_line(key, value));
        match lines.iter().position(|l| l.strip_prefix(key.as_str()).is_some_and(|r| r.starts_with(':'))) {
            Some(at) => {
                // Indented lines below the key, such as list items, belong to it.
                let extra = lines[at + 1..].iter().take_while(|l| l.starts_with(char::is_whitespace) && !l.trim().is_empty()).count();
                lines.splice(at..=at + extra, new);
            }
            None => lines.extend(new),
        }
    }
    if fm.is_none() && lines.is_empty() {
        return text.to_string();
    }
    let body = if fm.is_none() { &body[bom.len()..] } else { body };
    if lines.is_empty() {
        return format!("{bom}{body}");
    }
    format!("{bom}---{eol}{}{eol}---{eol}{body}", lines.join(eol))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn set(text: &str, updates: Value) -> String {
        set_keys(text, updates.as_object().unwrap())
    }

    #[test]
    fn keeps_unknown_keys_and_the_body() {
        let out = set("---\nid: doc-1\ntitle: A # note\nowner: dana\ntags:\n  - x\n  - y\n---\n# Body\n", json!({ "status": "approved", "title": "B", "tags": null }));
        assert_eq!(out, "---\nid: doc-1\ntitle: B\nowner: dana\nstatus: approved\n---\n# Body\n");
    }

    #[test]
    fn keeps_a_byte_order_mark_and_windows_line_endings() {
        let src = "\u{feff}---\r\nid: doc-bom\r\ntitle: Notepad\r\n---\r\n# Body\r\n";
        assert_eq!(parse(split(src).0)["id"], "doc-bom");
        assert_eq!(set(src, json!({ "status": "review" })), "\u{feff}---\r\nid: doc-bom\r\ntitle: Notepad\r\nstatus: review\r\n---\r\n# Body\r\n");
        assert_eq!(set("\u{feff}x", json!({ "id": "a" })), "\u{feff}---\nid: a\n---\nx");
    }

    #[test]
    fn quotes_in_a_title_survive() {
        let title = r#"Rename "users" to C:\accounts"#;
        assert_eq!(parse(split(&set("x", json!({ "title": title }))).0)["title"], title);
    }

    #[test]
    fn reads_lists_and_quotes() {
        let m = parse(Some("tags: [a, 'b c', \"\"]\nkind:\n  - one\n  - \"two\"\ntitle: \"x: y\"\nbad: \"\n"));
        assert_eq!(Value::Object(m), json!({ "tags": ["a", "b c"], "kind": ["one", "two"], "title": "x: y", "bad": "" }));
        assert_eq!(set("", json!({ "title": "yes", "n": "3 pigs", "tags": ["a b", "c:d"] })), "---\ntitle: \"yes\"\nn: \"3 pigs\"\ntags: [a b, \"c:d\"]\n---\n");
    }
}
