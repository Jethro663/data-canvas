//! Traceability report: for every requirement, what implements it, what tests
//! it and what is still missing. Used by GET /api/traceability, `jdc trace` and
//! the Traceability tab. Everything here is pure: it reads the workspace graph
//! (`Workspace::graph`) and returns data or text; it never writes a file.
//!
//! Rules:
//!   - A requirement is a document whose frontmatter has `type: requirement`.
//!   - Only typed links in links.json count, and direction matters:
//!     X implements REQ, X tests REQ, X documents REQ, REQ decided_by X,
//!     REQ requires X, REQ depends_on X.
//!     A plain mention ([[id]], a Markdown link, a board card) says two items
//!     are related, not that one fulfils the other. Those and all other links
//!     are listed under `other` and never count as coverage.
//!   - Archived items are left out: an archived requirement needs no coverage
//!     and an archived test or implementation gives none.
//!   - The report shows recorded links. It does not prove that code or tests
//!     exist or pass.

use crate::util::{is_true, iso_now, list, one_line, plain, text};
use indexmap::IndexSet;
use regex::Regex;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::sync::LazyLock;

/// Report column, the link types that fill it, and whether the requirement is
/// the link's `to` end.
const RELATIONS: [(&str, &[&str], bool); 5] = [
    ("implementedBy", &["implements"], true),
    ("testedBy", &["tests"], true),
    ("documentedBy", &["documents"], true),
    ("decisions", &["decided_by"], false),
    ("dependsOn", &["requires", "depends_on"], false),
];

/// Link a document of this kind is expected to have.
fn expected_link(kind: &str) -> Option<&'static str> {
    match kind {
        "test-plan" => Some("tests"),
        "api" | "ui-plan" => Some("implements"),
        _ => None,
    }
}

/// Count checked and all checkboxes of a requirement. Uses the "Acceptance
/// criteria" section when there is one, otherwise the whole document. Code
/// blocks and empty checkboxes are ignored.
pub fn count_criteria(body: &str) -> (usize, usize) {
    static HEAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(#{1,6})[ \t]+.*acceptance criteria").unwrap());
    static BOX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[ \t]*(?:[-*+]|[0-9]+[.)])[ \t]+\[([ xX])\][ \t]+\S").unwrap());
    let lines: Vec<&str> = body.split('\n').collect();
    let fence = |l: &str| ["```", "~~~"].into_iter().find(|f| l.trim_start_matches([' ', '\t']).starts_with(f));
    let mut kept = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        // A fence that is never closed does not hide the rest of the document.
        let end = fence(lines[i]).and_then(|f| (i + 1..lines.len()).find(|j| fence(lines[*j]) == Some(f)));
        match end {
            Some(end) => i = end,
            None => kept.push(lines[i]),
        }
        i += 1;
    }
    let mut section = &kept[..];
    if let Some((at, level)) = kept.iter().enumerate().find_map(|(i, l)| HEAD.captures(l).map(|m| (i, m[1].len()))) {
        let rest = &kept[at + 1..];
        let is_end = |l: &&str| {
            let hashes = l.bytes().take_while(|b| *b == b'#').count();
            (1..=level).contains(&hashes) && l[hashes..].starts_with([' ', '\t'])
        };
        section = &rest[..rest.iter().position(is_end).unwrap_or(rest.len())];
    }
    let boxes: Vec<bool> = section.iter().filter_map(|l| BOX.captures(l).map(|m| &m[1] != " ")).collect();
    (boxes.iter().filter(|done| **done).count(), boxes.len())
}

/// Build the report from the whole graph. `criteria_of` gives (done, total) for a node key.
pub fn build(graph: &Value, name: &str, criteria_of: impl Fn(&str) -> (usize, usize)) -> Value {
    let (all, edges) = (list(graph, "nodes"), list(graph, "edges"));
    let nodes: HashMap<&str, &Value> = all.iter().map(|n| (text(n, "key"), n)).collect();
    let live = |key: &str| text(nodes[key], "status") != "archived";
    let missing = |key: &str| is_true(nodes[key], "missing");
    let brief = |key: &str| {
        let n = nodes[key];
        let mut out = Map::new();
        out.insert("id".into(), if n["id"].is_null() { json!(key) } else { n["id"].clone() });
        for k in ["title", "path", "type", "kind", "status"] {
            out.insert(k.into(), n[k].clone());
        }
        if missing(key) {
            out.insert("missing".into(), json!(true));
        }
        out
    };
    let mut touching: HashMap<&str, Vec<&Value>> = HashMap::new();
    for e in edges.iter().filter(|e| live(text(e, "from")) && live(text(e, "to"))) {
        touching.entry(text(e, "from")).or_default().push(e);
        if text(e, "from") != text(e, "to") {
            touching.entry(text(e, "to")).or_default().push(e);
        }
    }
    let mut gaps = Vec::new();
    let mut gap = |code: &str, key: &str, message: String| gaps.push(json!({ "code": code, "item": brief(key), "message": message }));
    let mut requirements = Vec::new();
    let mut archived = 0;
    let (mut implemented, mut tested, mut covered, mut all_done, mut all_total) = (0, 0, 0, 0, 0);

    for n in all.iter().filter(|n| text(n, "type") == "doc" && text(n, "kind") == "requirement") {
        let key = text(n, "key");
        if !live(key) {
            archived += 1;
            continue;
        }
        let links = touching.get(key).map_or(&[][..], Vec::as_slice);
        let (done, total) = criteria_of(key);
        let mut row = brief(key);
        row.insert("tags".into(), n["tags"].clone());
        row.insert("criteria".into(), json!({ "done": done, "total": total }));
        let mut listed: IndexSet<&str> = IndexSet::new();
        let mut has = HashMap::new();
        for (column, types, requirement_is_to) in RELATIONS {
            let (own, other) = if requirement_is_to { ("to", "from") } else { ("from", "to") };
            let keys: IndexSet<&str> = links.iter().filter(|e| is_true(e, "explicit") && types.contains(&text(e, "type")) && text(e, own) == key && text(e, other) != key).map(|e| text(e, other)).collect();
            has.insert(column, keys.iter().any(|k| !missing(k)));
            row.insert(column.into(), keys.iter().map(|k| Value::Object(brief(k))).collect());
            listed.extend(keys);
        }
        // Everything else once per item, so a mention that deserves a typed link is easy to spot.
        let mut other = Vec::new();
        for e in links {
            let out = text(e, "from") == key;
            let k = text(e, if out { "to" } else { "from" });
            if k == key || !listed.insert(k) {
                continue;
            }
            let mut item = brief(k);
            item.insert("link".into(), e["type"].clone());
            item.insert("direction".into(), json!(if out { "to" } else { "from" }));
            item.insert("typed".into(), json!(is_true(e, "explicit")));
            other.push(Value::Object(item));
        }
        row.insert("other".into(), Value::Array(other));
        let (is_implemented, is_tested) = (has["implementedBy"], has["testedBy"]);
        row.insert("implemented".into(), json!(is_implemented));
        row.insert("tested".into(), json!(is_tested));
        if !is_implemented {
            gap("not_implemented", key, "Nothing implements this requirement.".into());
        }
        if !is_tested {
            gap("not_tested", key, "Nothing tests this requirement.".into());
        }
        if text(n, "status") == "implemented" && done < total {
            gap("criteria_open", key, format!("Marked implemented, but {} of {total} acceptance criteria are unchecked.", total - done));
        }
        implemented += usize::from(is_implemented);
        tested += usize::from(is_tested);
        covered += usize::from(is_implemented && is_tested);
        all_done += done;
        all_total += total;
        requirements.push(Value::Object(row));
    }

    for n in all.iter().filter(|n| text(n, "type") == "doc") {
        let (key, kind) = (text(n, "key"), text(n, "kind"));
        let Some(link) = expected_link(kind).filter(|_| live(key)) else { continue };
        if !edges.iter().any(|e| is_true(e, "explicit") && text(e, "type") == link && text(e, "from") == key && !missing(text(e, "to"))) {
            gap("unlinked", key, format!("This {kind} document has no \"{link}\" link to another item."));
        }
    }
    for e in edges.iter().filter(|e| is_true(e, "explicit")) {
        let (from, to) = (text(e, "from"), text(e, "to"));
        if missing(from) || missing(to) {
            gap("broken_link", if missing(from) { to } else { from }, format!("Link \"{from} {} {to}\" points to an item that does not exist.", plain(&e["type"])));
        }
    }

    json!({
        "workspace": name,
        "generatedAt": iso_now(),
        "summary": {
            "requirements": requirements.len(), "implemented": implemented, "tested": tested, "covered": covered,
            "criteriaDone": all_done, "criteriaTotal": all_total, "archivedSkipped": archived, "gaps": gaps.len(),
        },
        "requirements": requirements,
        "gaps": gaps,
    })
}

fn item_name(x: &Value) -> String {
    let title = one_line(&plain(&x["title"]));
    if is_true(x, "missing") { format!("{title} (missing)") } else { title }
}

/// The report as a Markdown document that also reads well outside J-D-C.
pub fn to_markdown(report: &Value) -> String {
    // Titles are user text: escape what would break a table cell or turn into markup.
    static MARKUP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\\|<>*_`\[\]]").unwrap());
    let cell = |s: &str| MARKUP.replace_all(&one_line(s), r"\$0").into_owned();
    let items = |r: &Value, key: &str, empty: &str| {
        let names: Vec<String> = list(r, key).iter().map(|x| cell(&item_name(x))).collect();
        if names.is_empty() { empty.to_string() } else { names.join("<br>") }
    };
    let s = &report["summary"];
    let mut lines = vec![
        format!("# Traceability report: {}", cell(text(report, "workspace"))),
        String::new(),
        format!("Generated {} UTC from the typed links in `links.json`. It shows recorded links, not proof that code or tests exist or pass.", text(report, "generatedAt")[..16].replace('T', " ")),
        String::new(),
        "## Summary".into(),
        String::new(),
        "| Measure | Count |".into(),
        "| --- | --- |".into(),
        format!("| Requirements | {} |", s["requirements"]),
        format!("| With an implementation | {} |", s["implemented"]),
        format!("| With a test | {} |", s["tested"]),
        format!("| With both | {} |", s["covered"]),
        format!("| Acceptance criteria checked | {} of {} |", s["criteriaDone"], s["criteriaTotal"]),
        format!("| Gaps | {} |", s["gaps"]),
    ];
    if s["archivedSkipped"] != 0 {
        lines.push(format!("| Archived requirements left out | {} |", s["archivedSkipped"]));
    }
    lines.extend(["", "## Requirements", ""].map(String::from));
    if list(report, "requirements").is_empty() {
        lines.push("No requirements. Give a document the type `requirement` to include it.".into());
    } else {
        lines.push("| Requirement | Status | Criteria | Implemented by | Tested by | Documented by | Decisions | Depends on |".into());
        lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |".into());
    }
    for r in list(report, "requirements") {
        let c = &r["criteria"];
        let criteria = if c["total"] == 0 { String::new() } else { format!("{}/{}", c["done"], c["total"]) };
        lines.push(format!(
            "| {} | {} | {criteria} | {} | {} | {} | {} | {} |",
            cell(text(r, "title")), cell(text(r, "status")), items(r, "implementedBy", "**none**"), items(r, "testedBy", "**none**"), items(r, "documentedBy", ""), items(r, "decisions", ""), items(r, "dependsOn", "")
        ));
    }
    lines.extend(["", "## Gaps", ""].map(String::from));
    if list(report, "gaps").is_empty() {
        lines.push("None found.".into());
    }
    for g in list(report, "gaps") {
        lines.push(format!("- **{}**: {}", cell(&item_name(&g["item"])), cell(text(g, "message"))));
    }
    lines.join("\n") + "\n"
}

/// One row per requirement for a spreadsheet; several items in a cell are joined with "; ".
pub fn to_csv(report: &Value) -> String {
    // A cell starting with = + - @ would run as a formula in a spreadsheet, so it gets a leading apostrophe.
    let cell = |v: &String| {
        let mut t = one_line(v);
        if t.starts_with(['=', '+', '-', '@']) {
            t.insert(0, '\'');
        }
        if t.contains(['"', ',']) { format!("\"{}\"", t.replace('"', "\"\"")) } else { t }
    };
    let header = "id,title,status,criteria_done,criteria_total,implemented,tested,implemented_by,tested_by,documented_by,decisions,depends_on,path";
    let mut out = format!("{header}\r\n");
    for r in list(report, "requirements") {
        let items = |key: &str| list(r, key).iter().map(item_name).collect::<Vec<_>>().join("; ");
        let yes = |key: &str| if is_true(r, key) { "yes" } else { "no" }.to_string();
        let row = [
            plain(&r["id"]), plain(&r["title"]), plain(&r["status"]), plain(&r["criteria"]["done"]), plain(&r["criteria"]["total"]), yes("implemented"), yes("tested"),
            items("implementedBy"), items("testedBy"), items("documentedBy"), items("decisions"), items("dependsOn"), plain(&r["path"]),
        ];
        out += &row.iter().map(cell).collect::<Vec<_>>().join(",");
        out += "\r\n";
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_only_real_checkboxes_of_the_right_section() {
        assert_eq!(count_criteria("- [x] a\n- [ ] b\n1. [X] c\n- [ ] \n"), (2, 3));
        assert_eq!(count_criteria("- [x] no\n## Acceptance criteria\n- [ ] yes\n### Sub\n- [x] yes\n## Next\n- [x] no\n"), (1, 2));
        assert_eq!(count_criteria("```\n- [x] code\n```\n- [ ] real\n~~~ open\n- [x] real\n"), (1, 2));
    }
}
