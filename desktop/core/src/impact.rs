//! Impact check: "if I change this, what do I read again, what may break, and
//! which tests do I run?" Works for a canvas item or for a code file.
//!
//! It follows what is written down: typed links, mentions, pinned code, and the
//! import lines of code files (see `code.rs`). Each result says why it is listed.
//! It cannot see code that is loaded another way, so an empty list is no proof.
//! Archived items are left out.
//!
//!   reRead     what the item rests on: its pinned code, and the items it
//!              requires, implements, was decided by, and so on
//!   mayBreak   what rests on it: items that link to it, directly or through
//!              others, items that share its code, and code that imports it
//!   tests      test files that are pinned, import the code, or are named after
//!              it; and test plans linked to it

use crate::code::{ImportFinder, is_test};
use crate::pins::{Pin, pin_files, pins_of, stale_ids};
use crate::util::*;
use crate::workspace::{Workspace, is_item};
use indexmap::{IndexMap, IndexSet};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};

/// How far to follow links between items, and imports between files.
const ITEM_STEPS: usize = 3;
const IMPORT_STEPS: usize = 2;
const TEST_STEPS: usize = 3;
/// Longest list in an answer; `more` counts the rest.
const MAX_LIST: usize = 60;

/// Links that pass a change on: when X depends on Y, a change of Y reaches X and whatever depends on X.
fn passes_on(e: &Value) -> bool {
    is_true(e, "explicit") && matches!(text(e, "type"), "requires" | "depends_on" | "implements" | "uses")
}

/// A link type as a verb: "requires", "was decided by".
pub fn verb(kind: &str) -> String {
    match kind {
        "decided_by" => "was decided by".into(),
        "related_to" => "is related to".into(),
        other => other.replace('_', " "),
    }
}

/// Links in the order of links.json, then mentions by name, so an answer does not depend on the order files were read in.
pub fn sorted_edges(graph: &Value) -> Vec<&Value> {
    let (mut out, mut mentions): (Vec<&Value>, Vec<&Value>) = list(graph, "edges").iter().partition(|e| is_true(e, "explicit"));
    mentions.sort_by_key(|e| text(e, "key"));
    out.extend(mentions);
    out
}

/// File name without folder, extensions and test marks, to pair login.ts with login.test.ts.
fn stem(rel: &str) -> String {
    let name = base_name(rel).to_lowercase();
    let mut s = name.split('.').next().unwrap_or("");
    s = s.strip_prefix("test_").or_else(|| s.strip_prefix("test-")).unwrap_or(s);
    for end in ["tests", "test", "spec"] {
        if let Some(short) = s.strip_suffix(end) {
            s = short.strip_suffix(['_', '-']).unwrap_or(short);
            break;
        }
    }
    s.replace(['_', '-'], "")
}

/// Things found and why, in the order they were found. The first reason stays.
type Found = IndexMap<String, String>;

fn put(map: &mut Found, key: &str, why: impl FnOnce() -> String) {
    if !map.contains_key(key) {
        map.insert(key.into(), why());
    }
}

pub fn build(ws: &Workspace, id_or_path: &str) -> Result<Value> {
    let target = ws.resolve(id_or_path)?;
    let target_is_item = is_item(target.kind_of_file);
    let own = target.key();
    let graph = ws.graph(None, 1.0, true)?;
    let edges = sorted_edges(&graph);
    let nodes: HashMap<&str, &Value> = list(&graph, "nodes").iter().map(|n| (text(n, "key"), n)).collect();
    let live = |k: &str| nodes.get(k).is_some_and(|n| !is_true(n, "missing") && text(n, "status") != "archived");
    let title = |k: &str| nodes.get(k).map_or("", |n| text(n, "title"));
    let stale = stale_ids(ws);
    let places: IndexMap<String, Vec<Pin>> = pin_files(ws).into_keys().filter(|id| live(id) || *id == own).map(|id| (id.clone(), pins_of(ws, &id))).collect();
    let files_of = |pins: &Vec<Pin>| pins.iter().filter_map(Pin::place).map(String::from).collect::<IndexSet<_>>().into_iter().collect();
    let pins: IndexMap<String, Vec<String>> = places.iter().map(|(id, pins)| (id.clone(), files_of(pins))).collect();
    let pinned_to = |file: &str| -> Vec<String> { pins.iter().filter(|(_, files)| files.iter().any(|f| f == file)).map(|(id, _)| id.clone()).collect() };

    // Who imports whom, from every code file.
    let code = ws.code_files();
    let finder = ImportFinder::new(&code);
    let mut imports: HashMap<&str, IndexSet<&str>> = HashMap::new();
    let mut importers: HashMap<&str, Vec<&str>> = HashMap::new();
    for (rel, text) in &code {
        let found = finder.imports_of(rel, text);
        for to in &found {
            importers.entry(to).or_default().push(rel);
        }
        imports.insert(rel, found);
    }

    let seed_items = if target_is_item { vec![own.clone()] } else { pinned_to(&target.path) };
    let seed_files = if target_is_item { pins.get(&own).cloned().unwrap_or_default() } else { vec![target.path.clone()] };
    let (mut read_items, mut read_code, mut break_items) = (Found::new(), Found::new(), Found::new());
    let (mut break_code, mut tests, mut plans) = (Found::new(), Found::new(), Found::new());

    // What it rests on.
    if !target_is_item {
        for k in &seed_items {
            put(&mut read_items, k, || "describes this file".into());
        }
    }
    for k in &seed_items {
        let who = if target_is_item { "this".to_string() } else { format!("\"{}\"", title(k)) };
        for e in edges.iter().filter(|e| text(e, "from") == k) {
            let (to, explicit) = (text(e, "to"), is_true(e, "explicit"));
            if live(to) && !(target_is_item && to == own) && (target_is_item || explicit) {
                put(&mut read_items, to, || if explicit { format!("{who} {} it", verb(text(e, "type"))) } else { format!("{who} mentions it") });
            }
        }
    }
    if target_is_item {
        for f in &seed_files {
            put(&mut read_code, f, || "pinned to this".into());
        }
    } else {
        for f in imports.get(target.path.as_str()).into_iter().flatten() {
            put(&mut read_code, f, || "this file imports it".into());
        }
    }

    // What rests on it, step by step through the links that pass a change on.
    let mut seen: HashSet<String> = seed_items.iter().cloned().collect();
    let mut step = seed_items;
    for n in 1..=ITEM_STEPS {
        let mut next: IndexSet<String> = IndexSet::new();
        for k in &step {
            let what = if n == 1 && target_is_item { "this".to_string() } else { format!("\"{}\"", title(k)) };
            for e in edges.iter().filter(|e| text(e, "to") == k) {
                let from = text(e, "from");
                if !live(from) || seen.contains(from) || (n > 1 && !passes_on(e)) {
                    continue;
                }
                let on_card = list(e, "via").iter().any(|v| v == "board card");
                put(&mut break_items, from, || if is_true(e, "explicit") { format!("{} {what}", verb(text(e, "type"))) } else if on_card { format!("shows {what} on a card") } else { format!("mentions {what}") });
                if passes_on(e) {
                    next.insert(from.into());
                }
                if text(nodes[from], "kind") == "test-plan" || text(e, "type") == "tests" {
                    put(&mut plans, from, || break_items[from].clone());
                }
            }
        }
        seen.extend(next.iter().cloned());
        step = next.into_iter().collect();
    }
    if target_is_item {
        for f in &seed_files {
            // Two items about different functions of one file do not describe the same code.
            let mine = |p: &&Pin| p.place() == Some(f);
            let shares = |k: &str| places[&own].iter().filter(mine).any(|a| places[k].iter().any(|b| a.shares(b)));
            for k in pinned_to(f).iter().filter(|k| **k != own && shares(k)) {
                put(&mut break_items, k, || format!("also describes {f}"));
            }
        }
    }

    // Code that imports the code, and tests along the way.
    let mut reached: HashSet<String> = seed_files.iter().cloned().collect();
    let mut files = seed_files.clone();
    for n in 1..=TEST_STEPS {
        let mut next = Vec::new();
        for f in &files {
            for by in importers.get(f.as_str()).into_iter().flatten() {
                if !reached.insert((*by).to_string()) {
                    continue;
                }
                next.push((*by).to_string());
                if is_test(by) {
                    put(&mut tests, by, || format!("imports {f}"));
                } else if n <= IMPORT_STEPS {
                    put(&mut break_code, by, || format!("imports {f}"));
                }
            }
        }
        files = next;
    }
    for (k, why) in &break_items {
        if why.starts_with("mentions") || why.starts_with("shows") {
            continue;
        }
        for f in pins.get(k).into_iter().flatten() {
            if is_test(f) {
                put(&mut tests, f, || format!("pinned to \"{}\"", title(k)));
            } else if !reached.contains(f) {
                put(&mut break_code, f, || format!("pinned to \"{}\"", title(k)));
            }
        }
    }
    let mut stems: IndexMap<String, &str> = IndexMap::new();
    for f in &seed_files {
        if is_test(f) {
            put(&mut tests, f, || if target_is_item { "pinned to this" } else { "is this file" }.into());
        } else if stem(f).len() > 3 {
            stems.insert(stem(f), f);
        }
    }
    for (rel, _) in code.iter().filter(|(rel, _)| is_test(rel)) {
        if let Some(f) = stems.get(&stem(rel)) {
            put(&mut tests, rel, || format!("named after {f}"));
        }
    }

    let mut more = Map::new();
    let item = |k: &str| {
        let n = nodes.get(k).copied().unwrap_or(&Value::Null);
        json!({ "id": n["id"], "title": n["title"], "path": n["path"], "type": n["type"], "kind": n["kind"], "status": n["status"], "stale": stale.contains(k) })
    };
    let file = |f: &str| json!({ "path": f });
    let mut show = |map: &Found, name: &str, describe: &dyn Fn(&str) -> Value| -> Value {
        if map.len() > MAX_LIST {
            more.insert(name.into(), json!(map.len() - MAX_LIST));
        }
        map.iter().take(MAX_LIST).map(|(k, why)| { let mut v = describe(k); v["why"] = json!(why); v }).collect()
    };
    let mut out = json!({
        "target": if target_is_item { item(&own) } else { json!({ "path": target.path, "type": "file" }) },
        "reRead": { "items": show(&read_items, "reReadItems", &item), "code": show(&read_code, "reReadCode", &file) },
        "mayBreak": { "items": show(&break_items, "mayBreakItems", &item), "code": show(&break_code, "mayBreakCode", &file) },
        "tests": { "files": show(&tests, "testFiles", &file), "plans": show(&plans, "testPlans", &item) },
    });
    out["more"] = Value::Object(more);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::stem;

    #[test]
    fn pairs_a_file_with_its_test() {
        for t in ["src/sign-in.test.ts", "tests/test_signin.py", "x/SignInTest.java", "signin_test.go"] {
            assert_eq!(stem(t), "signin", "{t}");
        }
    }
}
