//! Pinned code: which code files belong to a canvas item, and whether they
//! changed since someone last checked that the item still fits them.
//!
//! Each item with pins has one small file, jdc/pins/<item id>.json, so two people or
//! agents working on different items never edit the same file:
//!   { "formatVersion": 1, "item": "doc-login", "files": [
//!     { "id": "pin-…", "path": "src/login.ts", "fingerprint": "…", "checked": "<time>", "by": "ui" } ] }
//! `fingerprint` is the content at the last check (see `fingerprint` in `code.rs`).
//!
//! The state of a pin is worked out each time and never stored, so nobody can
//! forget to update it:
//!   ok       the file is as it was at the last check
//!   changed  its content differs: the item is stale until someone checks it
//!   moved    the path is gone, but one file with the same content exists: `now`
//!   missing  the path is gone: the item is stale

use crate::code::{fingerprint, is_secret_file};
use crate::schemas::FORMAT_VERSION;
use crate::util::*;
use crate::workspace::{Entry, Workspace, is_item};
use indexmap::IndexMap;
use serde_json::{Value, json};
use std::collections::HashSet;

pub struct Pin {
    pub path: String,
    /// "ok", "changed", "moved" or "missing".
    pub state: &'static str,
    /// Where a moved file is now.
    pub now: Option<String>,
    checked: Value,
    by: Value,
}

impl Pin {
    /// Where the file is, None when it is missing.
    pub fn place(&self) -> Option<&str> {
        if self.state == "missing" { None } else { Some(self.now.as_deref().unwrap_or(&self.path)) }
    }
}

/// Item id and its pin file. When two files name the same item, the first by path counts.
pub fn pin_files(ws: &Workspace) -> IndexMap<String, (&Entry, Value)> {
    let mut entries: Vec<&Entry> = ws.entries().filter(|e| e.kind_of_file == "pins" && e.errors.is_empty()).collect();
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    let mut out = IndexMap::new();
    for e in entries {
        let data = e.data().unwrap_or_default();
        out.entry(text(&data, "item").to_string()).or_insert((e, data));
    }
    out
}

fn print_of(e: &Entry) -> Option<&str> {
    e.bytes.as_deref().map(|b| e.fingerprint.get_or_init(|| fingerprint(b)).as_str())
}

fn state(ws: &Workspace, pin: &Value) -> (&'static str, Option<String>) {
    let (path, print) = (text(pin, "path"), some_text(pin, "fingerprint"));
    if let Some(e) = ws.entry(path) {
        return (if print_of(e) == print { "ok" } else { "changed" }, None);
    }
    let same: Vec<&Entry> = ws.entries().filter(|e| e.kind_of_file == "file" && ext_name(&e.path) == ext_name(path) && print_of(e).is_some() && print_of(e) == print).collect();
    if let [only] = same[..] { ("moved", Some(only.path.clone())) } else { ("missing", None) }
}

/// The pins in a pin file, with their states.
fn read(ws: &Workspace, data: &Value) -> Vec<Pin> {
    let pin = |p: &Value| {
        let (state, now) = state(ws, p);
        Pin { path: text(p, "path").into(), state, now, checked: p["checked"].clone(), by: p["by"].clone() }
    };
    list(data, "files").iter().map(pin).collect()
}

pub fn pins_of(ws: &Workspace, id: &str) -> Vec<Pin> {
    pin_files(ws).get(id).map(|(_, data)| read(ws, data)).unwrap_or_default()
}

fn is_stale(pins: &[Pin]) -> bool {
    pins.iter().any(|p| matches!(p.state, "changed" | "missing"))
}

/// The pins of one item for the API.
fn describe(ws: &Workspace, id: &str, pins: &[Pin]) -> Value {
    let item = ws.by_id(id);
    let files: Vec<Value> = pins
        .iter()
        .map(|p| {
            let mut out = json!({ "path": p.path, "state": p.state, "checked": p.checked, "by": p.by });
            if let Some(now) = &p.now {
                out["now"] = json!(now);
            }
            out
        })
        .collect();
    json!({ "item": id, "title": item.map(|e| &e.title), "path": item.map(|e| &e.path), "type": item.map(|e| e.kind_of_file), "stale": is_stale(pins), "files": files })
}

pub fn describe_pins(ws: &Workspace, id: &str) -> Value {
    describe(ws, id, &pins_of(ws, id))
}

/// Every item with pins, by path.
pub fn all_pins(ws: &Workspace) -> Value {
    let mut out: Vec<Value> = pin_files(ws).iter().map(|(id, (_, data))| describe(ws, id, &read(ws, data))).filter(|p| !list(p, "files").is_empty()).collect();
    out.sort_by_key(|p| some_text(p, "path").map_or_else(|| format!("~{}", text(p, "item")), String::from));
    json!(out)
}

/// Ids of the items whose code changed, for the marks in lists.
pub fn stale_ids(ws: &Workspace) -> HashSet<String> {
    pin_files(ws).into_iter().filter(|(_, (_, data))| is_stale(&read(ws, data))).map(|(id, _)| id).collect()
}

pub fn problems(ws: &Workspace) -> Vec<Value> {
    let mut out = Vec::new();
    let used = pin_files(ws);
    for e in ws.entries().filter(|e| e.kind_of_file == "pins" && e.errors.is_empty()) {
        let data = e.data().unwrap_or_default();
        let item = text(&data, "item");
        let mut add = |message: String| out.push(json!({ "path": e.path, "id": e.id, "severity": "warning", "message": message }));
        let first = &used[item].0.path;
        if *first != e.path {
            add(format!("{first} already holds the pins of \"{item}\". This file is not used."));
        } else if ws.by_id(item).is_none() {
            add(format!("Holds pins of \"{item}\", which does not exist."));
        } else {
            for p in read(ws, &data).iter().filter(|p| p.state == "missing") {
                add(format!("Pinned file \"{}\" does not exist.", p.path));
            }
        }
    }
    out
}

fn invalid(message: String) -> JdcError {
    err("INVALID_INPUT", message)
}

/// The file a path means, when it can be pinned.
fn pinnable<'a>(ws: &'a Workspace, given: &str) -> Result<&'a Entry> {
    let e = ws.resolve(given)?;
    if e.kind_of_file != "file" {
        return Err(invalid(format!("\"{}\" is part of the canvas. Use a link for that; pins are for code files.", e.path)));
    }
    if is_secret_file(&e.path) {
        return Err(invalid(format!("\"{}\" looks like a file that holds secrets, so it cannot be pinned.", e.path)));
    }
    if e.bytes.is_none() {
        return Err(invalid(format!("\"{}\" is not a text file, or is too large.", e.path)));
    }
    Ok(e)
}

/// Item ids are usually safe as file names; "path:docs/a.md" and others lose their special characters.
fn pin_file_name(id: &str) -> String {
    let mut out = String::new();
    for c in id.to_lowercase().chars() {
        if c.is_ascii_digit() || c.is_ascii_lowercase() || matches!(c, '_' | '-') {
            out.push(c);
        } else if !out.ends_with('\0') {
            out.push('\0'); // one mark for each run of other characters
        }
    }
    let out = out.replace('\0', "-");
    let out: String = out.trim_matches('-').chars().take(80).collect();
    if out.is_empty() { "item".into() } else { out }
}

/// A pin file to write: its path, content, and the revision it replaces.
type Change = (String, Value, Option<String>);

/// Change the pins of an item: { item, add: [paths], remove: [paths], check: true or [paths] }.
/// Works out the new file; the caller writes it. Returns the item's id, the file and
/// its new content, and the revision it is based on.
pub fn change(ws: &Workspace, body: &Value, actor: &str) -> Result<(String, Option<Change>)> {
    let item = ws.find_item(text(body, "item"))?;
    if !is_item(item.kind_of_file) {
        return Err(invalid(format!("\"{}\" is not a document, board or ERD.", item.path)));
    }
    let id = item.key();
    let add = list(body, "add").iter().map(|p| pinnable(ws, &plain(p))).collect::<Result<Vec<_>>>()?;
    let files = pin_files(ws);
    let entry = files.get(&id);
    let mut data = entry.map_or_else(|| json!({ "formatVersion": FORMAT_VERSION, "item": id, "files": [] }), |(_, d)| d.clone());
    let now = iso_now();
    let same = |given: &Value, path: &str| {
        let given = plain(given).replace('\\', "/");
        given.strip_prefix("./").unwrap_or(&given) == path
    };
    let fit = |pin: &mut Value, e: &Entry| {
        pin["path"] = json!(e.path);
        pin["fingerprint"] = json!(print_of(e));
        pin["checked"] = json!(now);
        pin["by"] = json!(actor);
    };
    let not_pinned = |p: &Value| err("NOT_FOUND", format!("\"{}\" is not pinned to \"{}\".", plain(p), item.title));
    let (remove, check) = (list(body, "remove"), list(body, "check"));
    let pins = data["files"].as_array_mut().expect("checked when it was read");
    for p in remove {
        let at = pins.iter().position(|f| same(p, text(f, "path"))).ok_or_else(|| not_pinned(p))?;
        pins.remove(at);
    }
    if let Some(p) = check.iter().find(|p| !pins.iter().any(|f| same(p, text(f, "path")))) {
        return Err(not_pinned(p));
    }
    for pin in pins.iter_mut() {
        if body["check"] != true && !check.iter().any(|p| same(p, text(pin, "path"))) {
            continue;
        }
        let place = match state(ws, pin) {
            ("missing", _) => continue,
            (_, now) => now.unwrap_or_else(|| text(pin, "path").into()),
        };
        if let Some(e) = ws.entry(&place) {
            fit(pin, e);
        }
    }
    for e in &add {
        if let Some(pin) = pins.iter_mut().find(|f| text(f, "path") == e.path) {
            fit(pin, e);
        } else {
            let mut pin = json!({ "id": new_id("pin") });
            fit(&mut pin, e);
            pins.push(pin);
        }
    }
    if add.is_empty() && remove.is_empty() && body["check"] != true && !body["check"].is_array() {
        return Err(invalid("Pass add, remove or check.".into()));
    }
    if entry.is_none() && pins.is_empty() {
        return Ok((id, None));
    }
    let rel = entry.map_or_else(|| ws.unique_path(&format!("{}pins", ws.home()), &pin_file_name(&id), ".json"), |(e, _)| e.path.clone());
    Ok((id, Some((rel, data, entry.map(|(e, _)| e.rev.clone())))))
}
