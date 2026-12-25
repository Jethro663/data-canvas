//! JSON Schemas for every structured J-D-C file, and the checks built on them.
//!
//! The schemas are in `schemas.json`.
//! The validator supports what those schemas use: type, required, properties,
//! items, enum and minLength. Unknown extra properties are allowed and kept.

use crate::sql::{TEXT_PREFIX, needs_prefix};
use crate::util::{is_true, list, some_text, text};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

pub const FORMAT_VERSION: i64 = 1;
pub static SCHEMAS: LazyLock<Value> = LazyLock::new(|| serde_json::from_str(include_str!("schemas.json")).expect("schemas.json is valid"));

/// An allowed-values list, read from the schemas by JSON pointer.
fn allowed(pointer: &str) -> &'static [Value] {
    SCHEMAS.pointer(pointer).and_then(Value::as_array).expect("the schema has this list")
}
pub fn statuses() -> &'static [Value] {
    allowed("/doc/properties/status/enum")
}
pub fn doc_kinds() -> &'static [Value] {
    allowed("/doc/properties/type/enum")
}
pub fn node_kinds() -> &'static [Value] {
    allowed("/board/properties/nodes/items/properties/kind/enum")
}
pub fn link_types() -> &'static [Value] {
    allowed("/links/properties/links/items/properties/type/enum")
}

/// The values of a list as readable text: `a, b, c`.
pub fn names(values: &[Value]) -> String {
    values.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")
}

/// Check a value against a schema. Returns "path: message" texts, empty when valid.
pub fn validate(schema: &Value, value: &Value) -> Vec<String> {
    let mut errors = Vec::new();
    check(schema, value, "$", &mut errors);
    errors
}

fn check(schema: &Value, value: &Value, at: &str, errors: &mut Vec<String>) {
    let expected = text(schema, "type");
    let ok = match expected {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "number" => value.is_number(),
        "integer" => value.as_f64().is_some_and(|f| f.fract() == 0.0),
        "boolean" => value.is_boolean(),
        _ => true,
    };
    if !ok {
        errors.push(format!("{at}: expected {expected}"));
        return;
    }
    if let Some(options) = schema.get("enum").and_then(Value::as_array)
        && !options.contains(value)
    {
        errors.push(format!("{at}: must be one of {}", names(options)));
    }
    if schema.get("minLength").is_some() && value == "" {
        errors.push(format!("{at}: must not be empty"));
    }
    if let Some(object) = value.as_object() {
        for key in list(schema, "required").iter().filter_map(Value::as_str) {
            if !object.contains_key(key) {
                errors.push(format!("{at}.{key}: is required"));
            }
        }
        for (key, sub) in schema.get("properties").and_then(Value::as_object).into_iter().flatten() {
            if let Some(v) = object.get(key) {
                check(sub, v, &format!("{at}.{key}"), errors);
            }
        }
    }
    if let (Some(items), Some(sub)) = (value.as_array(), schema.get("items")) {
        for (i, v) in items.iter().enumerate() {
            check(sub, v, &format!("{at}[{i}]"), errors);
        }
    }
}

struct Problems(Vec<Value>);

impl Problems {
    fn add(&mut self, severity: &str, target: &str, message: String) {
        self.0.push(json!({ "severity": severity, "message": message, "target": target }));
    }

    fn duplicate_ids<'a>(&mut self, items: &'a [Value], what: &str) -> HashSet<&'a str> {
        let mut seen = HashSet::new();
        for x in items {
            let id = text(x, "id");
            if !seen.insert(id) {
                self.0.push(json!({ "severity": "error", "message": format!("Duplicate {what} id \"{id}\".") }));
            }
        }
        seen
    }
}

/// Checks beyond the schema: duplicate ids, edges to missing nodes, foreign
/// keys to missing fields and so on, as problems with a severity. Expects data
/// that passed `validate`. The app shows them all; agents may not add errors.
pub fn check_semantics(kind: &str, data: &Value) -> Vec<Value> {
    let mut out = Problems(Vec::new());
    match kind {
        "board" => check_board(data, &mut out),
        "erd" => check_erd(data, &mut out),
        _ => {}
    }
    out.0
}

fn check_board(data: &Value, out: &mut Problems) {
    let ids = out.duplicate_ids(list(data, "nodes"), "node");
    out.duplicate_ids(list(data, "edges"), "edge");
    for e in list(data, "edges") {
        let (id, from, to) = (text(e, "id"), text(e, "from"), text(e, "to"));
        if !ids.contains(from) {
            out.add("error", id, format!("Edge \"{id}\" starts at missing node \"{from}\"."));
        }
        if !ids.contains(to) {
            out.add("error", id, format!("Edge \"{id}\" ends at missing node \"{to}\"."));
        }
    }
    for n in list(data, "nodes") {
        if let Some(parent) = some_text(n, "parent").filter(|p| !ids.contains(p)) {
            let id = text(n, "id");
            out.add("warning", id, format!("Node \"{}\" has missing parent \"{parent}\".", some_text(n, "label").unwrap_or(id)));
        }
    }
}

fn check_erd(data: &Value, out: &mut Problems) {
    let entities = list(data, "entities");
    out.duplicate_ids(entities, "entity");
    out.duplicate_ids(list(data, "relationships"), "relationship");
    let by_id: HashMap<&str, &Value> = entities.iter().map(|e| (text(e, "id"), e)).collect();
    let has_field = |entity: &Value, id: &str| list(entity, "fields").iter().any(|f| text(f, "id") == id);

    let mut names = HashSet::new();
    for en in entities {
        let (id, name) = (text(en, "id"), text(en, "name"));
        if !names.insert(name.to_lowercase()) {
            out.add("error", id, format!("Two entities are named \"{name}\"."));
        }
        let mut fields = HashSet::new();
        for f in list(en, "fields") {
            let field = text(f, "name");
            if !fields.insert(field.to_lowercase()) {
                out.add("error", id, format!("Entity \"{name}\" has two fields named \"{field}\"."));
            }
        }
        check_indexes(en, out);
        if !list(en, "fields").iter().any(|f| is_true(f, "pk")) {
            out.add("info", id, format!("Entity \"{name}\" has no primary key yet."));
        }
    }
    for en in entities {
        let (id, name) = (text(en, "id"), text(en, "name"));
        for f in list(en, "fields") {
            let Some(reference) = f.get("references") else { continue };
            let (field, entity) = (text(f, "name"), text(reference, "entity"));
            match by_id.get(entity) {
                None => out.add("error", id, format!("{name}.{field} references missing entity \"{entity}\".")),
                Some(t) if some_text(reference, "field").is_some_and(|x| !has_field(t, x)) => out.add("error", id, format!("{name}.{field} references missing field in {}.", text(t, "name"))),
                _ => {}
            }
        }
    }
    for r in list(data, "relationships") {
        let id = text(r, "id");
        let label = some_text(r, "name").unwrap_or(id);
        for end in ["from", "to"] {
            let entity = text(&r[end], "entity");
            match by_id.get(entity) {
                None => out.add("error", id, format!("Relationship \"{label}\" {end} missing entity \"{entity}\".")),
                Some(en) if some_text(&r[end], "field").is_some_and(|x| !has_field(en, x)) => out.add("error", id, format!("Relationship \"{label}\" {end} field not found in {}.", text(en, "name"))),
                _ => {}
            }
        }
        if text(&r["from"], "cardinality") == "many" && text(&r["to"], "cardinality") == "many" {
            out.add("warning", id, format!("Relationship \"{label}\" is many-to-many; consider an explicit join entity."));
        }
    }
}

/// Checks for one entity's indexes. Errors block agent edits; warnings and
/// info are advice shown in the editor and the Problems panel.
///   - error: an index lists a field the entity does not have
///   - error: two indexes share a name (MySQL names are unique per table), or one is named PRIMARY
///   - warning: an index has no fields, or lists the same field twice
///   - warning: a full-text index is also marked unique (MySQL has no unique full-text index)
///   - info: an index repeats the primary key or another index, or indexes a TEXT/BLOB
///     column (the DDL export then uses a prefix length)
fn check_indexes(en: &Value, out: &mut Problems) {
    let (id, entity) = (text(en, "id"), text(en, "name"));
    let fields: HashMap<&str, &Value> = list(en, "fields").iter().map(|f| (text(f, "id"), f)).collect();
    let primary: Vec<&str> = list(en, "fields").iter().filter(|f| is_true(f, "pk")).map(|f| text(f, "id")).collect();
    let mut names = HashSet::new();
    let mut seen: HashMap<(bool, Vec<&str>), String> = HashMap::new();
    for ix in list(en, "indexes") {
        let columns: Vec<&str> = list(ix, "fields").iter().filter_map(Value::as_str).collect();
        let fulltext = text(ix, "type") == "fulltext";
        let given = some_text(ix, "name");
        let label = given.map_or_else(|| format!("({})", columns.iter().map(|c| fields.get(c).map_or(*c, |f| text(f, "name"))).collect::<Vec<_>>().join(", ")), String::from);
        let at = format!("Index {label} on \"{entity}\"");
        if columns.is_empty() {
            out.add("warning", id, format!("{at} has no fields."));
        }
        for c in columns.iter().filter(|c| !fields.contains_key(*c)) {
            out.add("error", id, format!("{at} lists missing field \"{c}\"."));
        }
        if columns.iter().collect::<HashSet<_>>().len() != columns.len() {
            out.add("warning", id, format!("{at} lists the same field twice."));
        }
        if let Some(name) = given {
            let lower = name.trim().to_lowercase();
            if lower == "primary" {
                out.add("error", id, format!("{at}: \"PRIMARY\" is reserved for the primary key."));
            } else if names.contains(&lower) {
                out.add("error", id, format!("Entity \"{entity}\" has two indexes named \"{name}\"."));
            }
            names.insert(lower);
        }
        if fulltext && is_true(ix, "unique") {
            out.add("warning", id, format!("{at} is full-text and unique; MySQL has no unique full-text index."));
        }
        if !columns.is_empty() {
            let key = (fulltext, columns.clone());
            if !fulltext && columns == primary {
                out.add("info", id, format!("{at} repeats the primary key."));
            } else if let Some(other) = seen.get(&key) {
                out.add("info", id, format!("{at} repeats index {other}."));
            }
            seen.entry(key).or_insert(label);
        }
        if !fulltext && columns.iter().any(|c| fields.get(c).is_some_and(|f| needs_prefix(text(f, "type")))) {
            out.add("info", id, format!("{at} includes a TEXT/BLOB column; the MySQL export indexes its first {TEXT_PREFIX} characters."));
        }
    }
}
