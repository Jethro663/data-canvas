//! Pinned code: which code belongs to a canvas item, and whether it changed
//! since someone last checked that the item still fits it.
//!
//! Each item with pins has one small file, jdc/pins/<item id>.json, so two people or
//! agents working on different items never edit the same file:
//!   { "formatVersion": 1, "item": "doc-login", "files": [
//!     { "id": "pin-…", "path": "src/login.ts", "fingerprint": "…", "checked": "<time>", "by": "ui" },
//!     { "id": "pin-…", "path": "src/auth.ts", "part": "loginUser", "fingerprint": … } ] }
//! `fingerprint` is the content at the last check (see `fingerprint` in `code.rs`).
//!
//! A pin without `part` is about the whole file. With `part` it is about one
//! function, class or block (`parts.rs`), and only a change there counts.
//! `"match": "text"` says that `part` is a piece of a line and not a name.
//! People and agents write such a pin as `src/auth.ts @ loginUser`.
//!
//! A pin of a board can also name one of its shapes (`"box": "<node id>"`): then the
//! code belongs to that box and not to the board as a whole.
//!
//! The state of a pin is worked out each time and never stored, so nobody can
//! forget to update it:
//!   ok       the code is as it was at the last check
//!   changed  its content differs: the item is stale until someone checks it
//!   moved    it is gone here, but the same content is in one other place: `now`
//!   missing  the path is gone: the item is stale
//!   lost     the file is there, but the part is not, such as after a rename: the
//!            item is stale until someone says where it went. `maybe` names
//!            parts that are the same but for their name.

use crate::code::{fingerprint, is_secret_file, redact};
use crate::parts::{self, Part, bare};
use crate::schemas::FORMAT_VERSION;
use crate::util::*;
use crate::workspace::{Entry, FoundParts, Workspace, is_item};
use indexmap::IndexMap;
use serde_json::{Value, json};
use std::collections::HashSet;

/// Shortest and longest text that a part can be found by.
const MIN_PART: usize = 3;
const MAX_PART: usize = 200;

pub struct Pin {
    pub path: String,
    /// Function or block this pin is about, None for the whole file.
    pub part: Option<String>,
    /// Shape of the board this pin belongs to.
    pub box_id: Option<String>,
    /// "ok", "changed", "moved", "missing" or "lost".
    pub state: &'static str,
    /// Where moved code is now.
    now: Option<Place>,
    /// Where the part is.
    pub lines: Option<(usize, usize)>,
    maybe: Vec<String>,
    checked: Value,
    by: Value,
}

struct Place {
    path: String,
    part: Option<String>,
}

impl Pin {
    /// The file, None when it is missing.
    pub fn place(&self) -> Option<&str> {
        if self.state == "missing" { None } else { Some(self.now.as_ref().map_or(&self.path, |n| &n.path)) }
    }

    /// The part by its name now.
    pub fn part_now(&self) -> Option<&str> {
        self.now.as_ref().and_then(|n| n.part.as_deref()).or(self.part.as_deref())
    }

    /// Whether two pins are about some of the same lines.
    pub fn shares(&self, other: &Pin) -> bool {
        let apart = |a: (usize, usize), b: (usize, usize)| a.1 < b.0 || b.1 < a.0;
        self.place().is_some() && self.place() == other.place() && !matches!((self.lines, other.lines), (Some(a), Some(b)) if apart(a, b))
    }
}

/// "src/auth.ts @ loginUser", or only the path.
pub fn label(path: &str, part: Option<&str>) -> String {
    part.map_or_else(|| path.to_string(), |p| format!("{path} @ {p}"))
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

/// The parts of a file with this name or text, with their fingerprints.
fn found(e: &Entry, part: &str, by_text: bool) -> FoundParts {
    let key = format!("{} {part}", if by_text { "text" } else { "name" });
    let mut known = e.parts.lock().unwrap_or_else(|broken| broken.into_inner());
    let find = || {
        let text = String::from_utf8_lossy(e.bytes.as_deref().unwrap_or_default());
        let parts = if by_text { parts::by_text(&e.path, &text, part) } else { parts::by_name(&e.path, &text, part) };
        parts.into_iter().map(|p| { let print = parts::print_of(&parts::text_of(&text, &p)); (p, print) }).collect()
    };
    known.entry(key).or_insert_with(find).clone()
}

struct State {
    state: &'static str,
    now: Option<Place>,
    lines: Option<(usize, usize)>,
}

fn state(ws: &Workspace, pin: &Value) -> State {
    let (path, print) = (text(pin, "path"), some_text(pin, "fingerprint"));
    let is = |state, now, lines| State { state, now, lines };
    let here = ws.entry(path);
    let alike = |e: &&Entry| e.kind_of_file == "file" && ext_name(&e.path) == ext_name(path) && e.bytes.is_some();
    let Some(part) = some_text(pin, "part") else {
        if let Some(e) = here {
            return is(if print_of(e) == print { "ok" } else { "changed" }, None, None);
        }
        let same: Vec<&Entry> = ws.entries().filter(alike).filter(|e| print_of(e) == print).collect();
        return if let [only] = same[..] { is("moved", Some(Place { path: only.path.clone(), part: None }), None) } else { is("missing", None, None) };
    };

    let by_text = text(pin, "match") == "text";
    if let Some(e) = here {
        let all = found(e, part, by_text);
        if let Some((p, _)) = all.iter().find(|(_, f)| Some(f.as_str()) == print) {
            return is("ok", None, Some((p.from, p.to)));
        }
        // Two lines with the text: which one was meant is no longer clear. Of two definitions the first counts.
        if let Some((p, _)) = all.first().filter(|_| !by_text || all.len() == 1) {
            return is("changed", None, Some((p.from, p.to)));
        }
    }
    // The same code in another file, or in another class.
    let short = if by_text { part } else { bare(part) };
    let mut same = Vec::new();
    for e in ws.entries().filter(alike).filter(|e| std::str::from_utf8(e.bytes.as_deref().unwrap_or_default()).is_ok_and(|t| t.contains(short))) {
        let names: Vec<String> = if by_text { vec![part.into()] } else { named_like(e, short) };
        for name in names {
            same.extend(found(e, &name, by_text).iter().filter(|(_, f)| Some(f.as_str()) == print).map(|(p, _)| (e, p.clone())));
        }
    }
    if let [(e, p)] = &same[..] {
        return is("moved", Some(Place { path: e.path.clone(), part: Some(p.name.clone()) }), Some((p.from, p.to)));
    }
    is(if here.is_some() { "lost" } else { "missing" }, None, None)
}

/// Full names of the parts with this short name, such as "Account.login" for "login".
fn named_like(e: &Entry, short: &str) -> Vec<String> {
    let text = String::from_utf8_lossy(e.bytes.as_deref().unwrap_or_default());
    let names: indexmap::IndexSet<String> = parts::parts_of(&e.path, &text).into_iter().map(|p| p.name).filter(|n| bare(n) == short).collect();
    names.into_iter().collect()
}

/// Parts that are the lost one with another name.
fn renamed(ws: &Workspace, pin: &Value) -> Vec<String> {
    let (Some(e), part) = (ws.entry(text(pin, "path")), text(pin, "part")) else { return Vec::new() };
    let content = String::from_utf8_lossy(e.bytes.as_deref().unwrap_or_default());
    let was = |p: &Part| parts::print_of(&parts::renamed(&parts::text_of(&content, p), bare(&p.name), bare(part)));
    parts::parts_of(&e.path, &content).into_iter().filter(|p| was(p) == text(pin, "fingerprint")).map(|p| p.name).collect()
}

/// The pins in a pin file, with their states.
fn read(ws: &Workspace, data: &Value) -> Vec<Pin> {
    let pin = |p: &Value| {
        let State { state, now, lines } = state(ws, p);
        let part = some_text(p, "part").map(String::from);
        Pin { path: text(p, "path").into(), part, box_id: some_text(p, "box").map(String::from), state, now, lines, maybe: Vec::new(), checked: p["checked"].clone(), by: p["by"].clone() }
    };
    list(data, "files").iter().map(pin).collect()
}

/// The same, and for lost parts what they may be called now. That takes longer, so lists do without.
fn read_fully(ws: &Workspace, data: &Value) -> Vec<Pin> {
    let mut pins = read(ws, data);
    for (pin, p) in pins.iter_mut().zip(list(data, "files")).filter(|(pin, _)| pin.state == "lost") {
        pin.maybe = renamed(ws, p);
    }
    pins
}

pub fn pins_of(ws: &Workspace, id: &str) -> Vec<Pin> {
    pin_files(ws).get(id).map(|(_, data)| read(ws, data)).unwrap_or_default()
}

fn is_stale(pins: &[Pin]) -> bool {
    pins.iter().any(|p| matches!(p.state, "changed" | "missing" | "lost"))
}

/// The pins of one item for the API.
fn describe(ws: &Workspace, id: &str, pins: &[Pin]) -> Value {
    let item = ws.by_id(id);
    let files: Vec<Value> = pins
        .iter()
        .map(|p| {
            let mut out = json!({ "path": p.path, "state": p.state, "checked": p.checked, "by": p.by });
            if let Some(part) = &p.part {
                out["part"] = json!(part);
            }
            if let Some(id) = &p.box_id {
                out["box"] = json!(id);
                out["boxLabel"] = json!(item.and_then(|e| box_label(e, id)));
            }
            if let Some((from, to)) = p.lines {
                out["lines"] = json!([from, to]);
            }
            if let Some(now) = &p.now {
                out["now"] = json!(now.path);
                if now.part != p.part {
                    out["partNow"] = json!(now.part);
                }
            }
            if !p.maybe.is_empty() {
                out["maybe"] = json!(p.maybe);
            }
            out
        })
        .collect();
    json!({ "item": id, "title": item.map(|e| &e.title), "path": item.map(|e| &e.path), "type": item.map(|e| e.kind_of_file), "stale": is_stale(pins), "files": files })
}

/// Name of a shape on a board, None when it is not there any more.
fn box_label(board: &Entry, id: &str) -> Option<String> {
    let data = board.data()?;
    let node = list(&data, "nodes").iter().find(|n| text(n, "id") == id)?;
    Some(some_text(node, "label").unwrap_or(text(node, "kind")).into())
}

pub fn describe_pins(ws: &Workspace, id: &str) -> Value {
    let pins = pin_files(ws).get(id).map(|(_, data)| read_fully(ws, data)).unwrap_or_default();
    describe(ws, id, &pins)
}

/// Every item with pins, by path.
pub fn all_pins(ws: &Workspace) -> Value {
    let mut out: Vec<Value> = pin_files(ws).iter().map(|(id, (_, data))| describe(ws, id, &read_fully(ws, data))).filter(|p| !list(p, "files").is_empty()).collect();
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
            for p in read(ws, &data) {
                match (p.state, p.part) {
                    ("missing", _) => add(format!("Pinned file \"{}\" does not exist.", p.path)),
                    ("lost", Some(part)) => add(format!("Pinned part \"{part}\" is not in \"{}\" any more. Say where it went, or remove the pin.", p.path)),
                    _ => {}
                }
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

/// Named parts of a code file, for a person or agent who wants to pin one.
pub fn list_parts(ws: &Workspace, given: &str) -> Result<Value> {
    let e = pinnable(ws, given)?;
    let content = String::from_utf8_lossy(e.bytes.as_deref().unwrap_or_default());
    let rows: Vec<Value> = parts::parts_of(&e.path, &content).iter().map(|p| json!({ "name": p.name, "lines": [p.from, p.to] })).collect();
    Ok(json!({ "path": e.path, "parts": rows }))
}

/// What a pin points at.
struct Aim<'a> {
    entry: &'a Entry,
    /// Name or text, whether it is text, and the fingerprint.
    part: Option<(String, bool, String)>,
}

/// Every way to read "path @ part": a path or a text may hold an @ of its own.
fn splits(given: &str) -> impl Iterator<Item = (&str, &str)> {
    given.match_indices('@').map(|(at, _)| (given[..at].trim(), given[at + 1..].trim())).filter(|(path, part)| !path.is_empty() && !part.is_empty())
}

/// Read "src/auth.ts" or "src/auth.ts @ loginUser".
fn aim<'a>(ws: &'a Workspace, given: &str) -> Result<Aim<'a>> {
    if ws.resolve(given).is_ok() {
        return Ok(Aim { entry: pinnable(ws, given)?, part: None });
    }
    let Some((path, part)) = splits(given).find(|(path, _)| ws.resolve(path).is_ok()) else {
        return Err(pinnable(ws, given.split(" @ ").next().unwrap_or(given)).err().unwrap_or_else(|| invalid(format!("\"{given}\" cannot be pinned."))));
    };
    let e = pinnable(ws, path)?;
    let content = String::from_utf8_lossy(e.bytes.as_deref().unwrap_or_default());
    let lines_of = |parts: &[(Part, String)]| parts.iter().take(8).map(|(p, _)| p.line.to_string()).collect::<Vec<_>>().join(", ");
    let aimed = |(p, print): &(Part, String), by_text| Aim { entry: e, part: Some((p.name.clone(), by_text, print.clone())) };

    // By name, also when it is written as `login()` or `Account::login`.
    let name = part.strip_suffix("()").unwrap_or(part).replace("::", ".");
    let names = if name.contains('.') { vec![name.clone()] } else { named_like(e, &name) };
    if names.len() > 1 {
        return Err(invalid(format!("\"{}\" has more than one \"{name}\". Name one: {}.", e.path, names.join(", "))));
    }
    let named = names.first().map(|n| found(e, n, false));
    match named.as_deref() {
        Some([one]) => return Ok(aimed(one, false)),
        Some(more @ [_, _, ..]) => return Err(invalid(format!("\"{}\" defines \"{name}\" more than once (lines {}). Use a piece of the line you mean, such as its first words.", e.path, lines_of(more)))),
        _ => {}
    }
    if !(MIN_PART..=MAX_PART).contains(&part.len()) || part.contains('\n') {
        return Err(invalid(format!("Use a name, or a piece of one line of {MIN_PART} to {MAX_PART} characters, to say which part.")));
    }
    // The text is kept in the pin and shown in packs.
    if redact(&e.path, part).1 > 0 {
        return Err(invalid("This text looks like it holds a secret. Use another piece of the line, or another line.".into()));
    }
    match &found(e, part, true)[..] {
        [one] => Ok(aimed(one, true)),
        [] => {
            let some: Vec<String> = parts::parts_of(&e.path, &content).into_iter().take(12).map(|p| p.name).collect();
            let hint = if some.is_empty() { String::new() } else { format!(" It has {}.", some.join(", ")) };
            Err(err("NOT_FOUND", format!("\"{}\" has no part \"{part}\".{hint}", e.path)))
        }
        more => Err(invalid(format!("\"{part}\" is in {} lines of \"{}\" ({}). Use a longer piece of the line you mean.", more.len(), e.path, lines_of(more)))),
    }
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

/// Change the pins of an item: { item, box?, add: [places], remove: [places], check: true or [places], move: { from, to } }.
/// A place is a path, or `path @ part`. In `check`, a path alone also means its parts.
/// With `box`, only the pins of that shape of a board count, and new ones get it.
/// `move` keeps the pin and only says where its code is now, so it does not hide a change.
/// Works out the new file; the caller writes it. Returns the item's id, the file and
/// its new content, and the revision it is based on.
pub fn change(ws: &Workspace, body: &Value, actor: &str) -> Result<(String, Option<Change>)> {
    let item = ws.find_item(text(body, "item"))?;
    if !is_item(item.kind_of_file) {
        return Err(invalid(format!("\"{}\" is not a document, board or ERD.", item.path)));
    }
    let id = item.key();
    let shape = some_text(body, "box");
    if let Some(shape) = shape.filter(|s| item.kind_of_file != "board" || box_label(item, s).is_none()) {
        return Err(err("NOT_FOUND", format!("\"{}\" has no shape \"{shape}\".", item.title)));
    }
    let add = list(body, "add").iter().map(|p| aim(ws, &plain(p))).collect::<Result<Vec<_>>>()?;
    let moving = &body["move"];
    let target = if moving.is_object() { Some(aim(ws, text(moving, "to"))?) } else { None };
    let files = pin_files(ws);
    let entry = files.get(&id);
    let mut data = entry.map_or_else(|| json!({ "formatVersion": FORMAT_VERSION, "item": id, "files": [] }), |(_, d)| d.clone());
    let now = iso_now();
    let same_path = |given: &str, pin: &Value| {
        let given = given.replace('\\', "/");
        given.strip_prefix("./").unwrap_or(&given) == text(pin, "path")
    };
    let in_box = |pin: &Value| shape.is_none() || some_text(pin, "box") == shape;
    let same = |given: &Value, pin: &Value| {
        if !in_box(pin) {
            return false;
        }
        let given = plain(given);
        some_text(pin, "part").map_or_else(|| same_path(&given, pin), |part| splits(&given).any(|(path, p)| p == part && same_path(path, pin)))
    };
    let point = |pin: &mut Value, to: &Aim| {
        pin["path"] = json!(to.entry.path);
        let keys = pin.as_object_mut().expect("made here or checked when it was read");
        for key in ["part", "match"] {
            keys.shift_remove(key);
        }
        if let Some((part, by_text, _)) = &to.part {
            keys.insert("part".into(), json!(part));
            if *by_text {
                keys.insert("match".into(), json!("text"));
            }
        }
    };
    let print = |to: &Aim| to.part.as_ref().map_or_else(|| json!(print_of(to.entry)), |(_, _, print)| json!(print));
    let fit = |pin: &mut Value, to: &Aim| {
        point(pin, to);
        pin["fingerprint"] = print(to);
        pin["checked"] = json!(now);
        pin["by"] = json!(actor);
    };
    let is_at = |pin: &Value, to: &Aim| text(pin, "path") == to.entry.path && some_text(pin, "part") == to.part.as_ref().map(|p| p.0.as_str());
    // Two boxes can share a file, and so can a box and the board as a whole.
    let same_box = |pin: &Value, other: Option<&str>| some_text(pin, "box") == other;
    let (remove, check) = (list(body, "remove"), list(body, "check"));
    let pins = data["files"].as_array_mut().expect("checked when it was read");
    let not_pinned = |given: &Value, pins: &[Value]| {
        let given = plain(given);
        let parts: Vec<String> = pins.iter().filter(|f| some_text(f, "part").is_some() && same_path(&given, f)).map(|f| label(text(f, "path"), some_text(f, "part"))).collect();
        let hint = if parts.is_empty() { String::new() } else { format!(" These parts are: {}.", parts.join(", ")) };
        err("NOT_FOUND", format!("\"{given}\" is not pinned to \"{}\".{hint}", item.title))
    };
    // The same code can be pinned to a box and to the board; without `box`, the board's own pin comes first.
    let find = |p: &Value, pins: &[Value]| pins.iter().position(|f| same(p, f) && same_box(f, shape)).or_else(|| pins.iter().position(|f| same(p, f)));
    for p in remove {
        let at = find(p, pins).ok_or_else(|| not_pinned(p, pins))?;
        pins.remove(at);
    }
    let checks = |p: &Value, pin: &Value| same(p, pin) || (in_box(pin) && same_path(&plain(p), pin));
    if let Some(p) = check.iter().find(|p| !pins.iter().any(|f| checks(p, f))) {
        return Err(not_pinned(p, pins));
    }
    for pin in pins.iter_mut() {
        if !in_box(pin) || body["check"] != true && !check.iter().any(|p| checks(p, pin)) {
            continue;
        }
        let place = state(ws, pin);
        if matches!(place.state, "missing" | "lost") {
            continue;
        }
        let now = place.now.unwrap_or_else(|| Place { path: text(pin, "path").into(), part: some_text(pin, "part").map(String::from) });
        let Some(entry) = ws.entry(&now.path) else { continue };
        let by_text = text(pin, "match") == "text";
        let part = now.part.and_then(|name| found(entry, &name, by_text).iter().find(|(p, _)| Some((p.from, p.to)) == place.lines).map(|(_, print)| (name.clone(), by_text, print.clone())));
        fit(pin, &Aim { entry, part });
    }
    if let Some(to) = &target {
        let from = &moving["from"];
        let at = find(from, pins).ok_or_else(|| not_pinned(from, pins))?;
        if pins.iter().enumerate().any(|(i, f)| i != at && is_at(f, to) && same_box(f, some_text(&pins[at], "box"))) {
            return Err(invalid(format!("\"{}\" is already pinned to \"{}\".", label(&to.entry.path, to.part.as_ref().map(|p| p.0.as_str())), item.title)));
        }
        // Code that is as it was at the last check needs no new check: a part of an
        // unchanged file, or a function with only a new name. Anything else keeps the
        // old fingerprint, and so stays marked until someone reads it.
        let was = state(ws, &pins[at]);
        let place = was.now.as_ref().map_or_else(|| text(&pins[at], "path").to_string(), |n| n.path.clone());
        let narrower = matches!(was.state, "ok" | "moved") && place == to.entry.path && some_text(&pins[at], "part").is_none();
        let only_renamed = was.state == "lost" && text(&pins[at], "path") == to.entry.path && to.part.as_ref().is_some_and(|p| renamed(ws, &pins[at]).contains(&p.0));
        point(&mut pins[at], to);
        if narrower || only_renamed {
            pins[at]["fingerprint"] = print(to);
        }
    }
    for to in &add {
        // The scan names whole files. Where someone pinned parts of one, keep it that way.
        let parts: Vec<usize> = if actor == "scan" && to.part.is_none() { (0..pins.len()).filter(|i| text(&pins[*i], "path") == to.entry.path).collect() } else { Vec::new() };
        if parts.iter().any(|i| some_text(&pins[*i], "part").is_some()) {
            continue;
        }
        if let Some(pin) = pins.iter_mut().find(|f| is_at(f, to) && same_box(f, shape)) {
            fit(pin, to);
        } else {
            let mut pin = json!({ "id": new_id("pin") });
            if let Some(shape) = shape {
                pin["box"] = json!(shape);
            }
            fit(&mut pin, to);
            pins.push(pin);
        }
    }
    if add.is_empty() && remove.is_empty() && target.is_none() && body["check"] != true && !body["check"].is_array() {
        return Err(invalid("Pass add, remove, check or move.".into()));
    }
    if entry.is_none() && pins.is_empty() {
        return Ok((id, None));
    }
    let rel = entry.map_or_else(|| ws.unique_path(&format!("{}pins", ws.home()), &pin_file_name(&id), ".json"), |(e, _)| e.path.clone());
    Ok((id, Some((rel, data, entry.map(|(e, _)| e.rev.clone())))))
}
