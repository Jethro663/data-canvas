//! `jdc mcp`: Data Canvas as tools for an agent, over MCP (Model Context Protocol).
//!
//! The agent's program (Claude Code, Codex, ...) starts `jdc mcp` itself and
//! talks to it over standard input and output, one JSON message per line. Every
//! tool is one or two requests to the running app, with the same agent token as
//! the `jdc` commands, so review, revisions, checks and the agent access switch
//! work the same and none of those rules are repeated here.
//!
//! MCP changed how a connection starts on 2026-07-28. Both ways work:
//! - from 2026-07-28 on, every request says in `_meta` which version it speaks;
//! - older clients start with `initialize`.
//!
//! To add a tool: describe it in `tools`, answer it in `call_tool`, and add it
//! to `tests/mcp.test.mjs`. Keep the list short, because every description
//! costs the agent attention, and keep descriptions and `INSTRUCTIONS` under
//! 2,048 characters, where Claude Code cuts them off.

use crate::client::{App, Result, Stop, error, invalid, query};
use crate::schemas::{doc_kinds, link_types, statuses, validate};
use crate::util::{absolute, encode, is_true, list, plain, some_text, text};
use serde_json::{Map, Value, json};
use std::collections::HashSet;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::thread::{sleep, spawn};
use std::time::{Duration, Instant};

/// Versions where each request carries its own version.
const MODERN: [&str; 1] = ["2026-07-28"];
/// Versions that start with `initialize`, newest first.
const LEGACY: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/// Many clients give up on a tool after 60 seconds, so a wait ends before that.
const MAX_WAIT: f64 = 50.0;
/// Tokens in a context pack when the agent names no number. Claude Code moves
/// answers above 25,000 tokens out of the conversation.
const PACK_BUDGET: u64 = 20_000;
/// How long a client may keep the tool list. It only changes with a new version of this program.
const LIST_TTL_MS: u64 = 3_600_000;

const INSTRUCTIONS: &str = "Data Canvas holds the design of a software project: documents, system diagrams (boards) and ERDs, the links between them, and which code files belong to which item. The person sees it in the app, which must be running.

How to work:
1. Start with project_status, then read_timeline: it says what changed lately, why, and what the person did not want.
2. Before building something, call get_context for its item. Before changing an item or a shared code file, call check_impact.
3. Read an item before you change it, and pass its \"rev\" as if_revision. On REVISION_CONFLICT, read it again and reapply your change.
4. Changes usually wait in Review: your own reads already show them, but the person's files stay as they are until the person keeps them. When everything that belongs together is ready, call submit_work once with your reasons, then review_status to learn the decision. Do not propose rejected changes again unless asked.
5. After writing code for an item, pin its main files with pin_code. When an item is stale, read it again, correct it, then confirm it with pin_code.

Do not edit the files in the jdc folder directly: that goes around the person's review. Edit code files as you always do. Use item ids, not paths.";

const HELD: &str = "Held for review: the person decides about this change. Your own reads already show it. When everything is ready, call submit_work.";

// ------------------------------------------------------------------ messages

struct Server {
    out: Mutex<Box<dyn Write + Send>>,
    /// Requests that the client no longer wants an answer to.
    cancelled: Mutex<HashSet<String>>,
    /// Name of the client from `initialize`; newer clients send it with every request.
    client: Mutex<Value>,
}

/// A failure of the protocol itself, not of a tool: code, message and data.
struct Refused(i32, String, Value);

fn refused(code: i32, message: impl Into<String>) -> Refused {
    Refused(code, message.into(), Value::Null)
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Answer messages until the client closes the input.
pub fn serve(mut input: impl BufRead, output: impl Write + Send + 'static) {
    let server = Arc::new(Server { out: Mutex::new(Box::new(output)), cancelled: Mutex::default(), client: Mutex::default() });
    let mut line = Vec::new();
    loop {
        line.clear();
        if !matches!(input.read_until(b'\n', &mut line), Ok(n) if n > 0) {
            return;
        }
        if line.trim_ascii().is_empty() {
            continue;
        }
        match serde_json::from_slice::<Value>(&line) {
            // One of the older versions allows several messages in a list.
            Ok(Value::Array(all)) if !all.is_empty() => {
                let answers: Vec<Value> = all.iter().filter_map(|m| server.answer(m)).collect();
                if !answers.is_empty() {
                    server.send(&json!(answers));
                }
            }
            // Waiting for the person must not hold up other requests or a cancel. The rest stays in order.
            Ok(m) if m["params"]["name"] == "review_status" => {
                let server = Arc::clone(&server);
                spawn(move || server.answer(&m).inspect(|a| server.send(a)));
            }
            Ok(m) => drop(server.answer(&m).inspect(|a| server.send(a))),
            Err(e) => server.send(&failure(&Value::Null, refused(-32700, format!("Not valid JSON: {e}")))),
        }
    }
}

fn failure(id: &Value, Refused(code, message, data): Refused) -> Value {
    let mut out = json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } });
    if !data.is_null() {
        out["error"]["data"] = data;
    }
    out
}

impl Server {
    /// JSON text has no line breaks of its own, so each message is one line.
    fn send(&self, message: &Value) {
        let mut out = lock(&self.out);
        // Fails when the client is gone; reading then ends too.
        let _ = writeln!(out, "{message}").and_then(|()| out.flush());
    }

    /// The answer to one message. None for notifications and cancelled requests.
    fn answer(&self, message: &Value) -> Option<Value> {
        let method = message["method"].as_str();
        let Some(id) = message.get("id").filter(|id| id.is_string() || id.is_number()) else {
            if method == Some("notifications/cancelled") {
                lock(&self.cancelled).insert(message["params"]["requestId"].to_string());
            } else if method.is_none() || message.get("id").is_some() {
                return Some(failure(&Value::Null, refused(-32600, "Not a JSON-RPC request.")));
            }
            return None;
        };
        let Some(method) = method else {
            // An answer, although this server never asks anything.
            let is_answer = message.get("result").is_some() || message.get("error").is_some();
            return (!is_answer).then(|| failure(id, refused(-32600, "The request has no method.")));
        };
        let result = self.request(method, &message["params"], &id.to_string());
        if lock(&self.cancelled).remove(&id.to_string()) {
            return None;
        }
        Some(match result {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err(why) => failure(id, why),
        })
    }

    fn request(&self, method: &str, params: &Value, id: &str) -> std::result::Result<Value, Refused> {
        let about = json!({ "name": "data-canvas", "title": "Data Canvas", "version": env!("CARGO_PKG_VERSION") });
        let meta = |key: &str| params["_meta"].get(format!("io.modelcontextprotocol/{key}"));
        let version = meta("protocolVersion").and_then(Value::as_str);
        if let Some(version) = version.filter(|v| !MODERN.contains(v)) {
            return Err(Refused(-32022, "Unsupported protocol version".into(), json!({ "supported": MODERN, "requested": version })));
        }
        let modern = version.is_some();
        if (modern || method == "server/discover") && !meta("clientCapabilities").is_some_and(|c| modern && c.is_object()) {
            return Err(refused(-32602, "_meta needs io.modelcontextprotocol/protocolVersion and io.modelcontextprotocol/clientCapabilities."));
        }
        let capabilities = json!({ "tools": {} });
        let (mut result, cacheable) = match method {
            "server/discover" => (json!({ "supportedVersions": MODERN, "capabilities": capabilities, "instructions": INSTRUCTIONS }), true),
            "tools/list" => (json!({ "tools": tools() }), true),
            "tools/call" => {
                let client = if modern { meta("clientInfo").cloned().unwrap_or_default() } else { lock(&self.client).clone() };
                (self.tool(params, &client, id)?, false)
            }
            "initialize" if !modern => {
                *lock(&self.client) = params["clientInfo"].clone();
                let wanted = text(params, "protocolVersion");
                let version = LEGACY.into_iter().find(|v| *v == wanted).unwrap_or(LEGACY[0]);
                (json!({ "protocolVersion": version, "capabilities": capabilities, "serverInfo": about, "instructions": INSTRUCTIONS }), false)
            }
            "ping" if !modern => (json!({}), false),
            _ => return Err(refused(-32601, format!("Unknown method \"{method}\"."))),
        };
        if modern {
            result["resultType"] = json!("complete");
            result["_meta"] = json!({ "io.modelcontextprotocol/serverInfo": about });
            if cacheable {
                result["ttlMs"] = json!(LIST_TTL_MS);
                result["cacheScope"] = json!("public");
            }
        }
        Ok(result)
    }

    /// Run a tool. What goes wrong inside it is a result with `isError`, which the agent reads and can act on.
    fn tool(&self, params: &Value, client: &Value, id: &str) -> std::result::Result<Value, Refused> {
        let name = text(params, "name");
        let tool = tools().into_iter().find(|t| t["name"] == name).ok_or_else(|| refused(-32602, format!("Unknown tool \"{name}\".")))?;
        let given = match &params["arguments"] {
            Value::Null => Map::new(),
            Value::Object(o) => o.clone(),
            _ => return Err(refused(-32602, "arguments must be an object.")),
        };
        // Some agents write null for "not given".
        let args = Value::Object(given.into_iter().filter(|(_, v)| !v.is_null()).collect());
        let gone = || lock(&self.cancelled).contains(id);
        let result = check_arguments(&tool["inputSchema"], &args).and_then(|()| call_tool(name, &args, client, &gone));
        let failed = result.is_err();
        let text = match result {
            Ok(Value::String(text)) => text,
            Ok(answer) => answer.to_string(),
            Err(Stop(why, _)) => with_tool_names(why).to_string(),
        };
        Ok(json!({ "content": [{ "type": "text", "text": text }], "isError": failed }))
    }
}

fn check_arguments(schema: &Value, args: &Value) -> Result<()> {
    let known = schema["properties"].as_object().expect("every tool has properties");
    let mut wrong = validate(schema, args);
    wrong.extend(args.as_object().into_iter().flat_map(Map::keys).filter(|k| !known.contains_key(*k)).map(|k| format!("$.{k}: is not an argument of this tool")));
    if wrong.is_empty() { Ok(()) } else { Err(invalid(format!("Wrong arguments. {}", wrong.join("; ")))) }
}

/// The app's advice names `jdc` commands; name the tools instead.
fn with_tool_names(mut why: Value) -> Value {
    let fix = match text(&why["error"], "code") {
        "REVISION_CONFLICT" => "Read the item again with read_item, reapply your change, and pass the new rev.",
        "WORKSPACE_NOT_OPEN" => "Ask the person to open the project in Data Canvas.",
        "NOT_FOUND" => "Find items with list_items or search.",
        "BROKEN_REFERENCE" => "Remove the links to it first, or pass force.",
        "INVALID_INPUT" => "Check the arguments. get_schema shows the format of items.",
        _ => return why,
    };
    why["error"]["fix"] = json!(fix);
    why
}

// --------------------------------------------------------------------- tools

/// The tools, always in the same order, so clients can keep the list.
fn tools() -> Vec<Value> {
    let words = |about: &str| json!({ "type": "string", "description": about });
    let texts = |about: &str| json!({ "type": "array", "items": { "type": "string" }, "description": about });
    let one_of = |values: &[Value], about: &str| json!({ "type": "string", "enum": values, "description": about });
    let item = || words("Id or path of the item. Prefer the id.");
    let rev = || words("The \"rev\" you got when you last read the item.");
    let item_type = || one_of(&[json!("doc"), json!("board"), json!("erd")], "doc: Markdown document. board: system diagram. erd: database tables.");
    let kind = || one_of(doc_kinds(), "What kind of document it is.");
    let status = || one_of(statuses(), "How far along it is.");
    // reads: changes nothing. The other tools can be undone from History or the trash, but deleting still counts as destructive.
    let tool = |name: &str, title: &str, reads: bool, about: &str, required: &[&str], properties: Value| {
        json!({
            "name": name, "title": title, "description": about,
            "inputSchema": { "type": "object", "properties": properties, "required": required, "additionalProperties": false },
            "annotations": { "title": title, "readOnlyHint": reads, "destructiveHint": name == "delete_item", "openWorldHint": false },
        })
    };
    vec![
        tool("project_status", "Project status", true, "Which project is open in Data Canvas, whether your changes wait for review, and what is held now. Call this first.", &[], json!({})),
        tool("list_items", "List items", true, "List the documents, boards and ERDs with id, title, type, status and rev, without their content.", &[], json!({
            "type": item_type(), "status": status(), "kind": kind(), "tag": words("Only items with this tag."),
        })),
        tool("search", "Search", true, "Find items and files that contain every word of the query, best match first, with the matching lines.", &["query"], json!({
            "query": words("Words to look for."), "type": item_type(), "limit": { "type": "integer", "description": "Most results to return. Default 20." },
        })),
        tool("read_item", "Read an item", true, "One item in full: its content (Markdown for a doc, data for a board or ERD), its rev, the links in and out, and its problems. Needed before you change it.", &["item"], json!({ "item": item() })),
        tool("get_context", "Get context for a task", true, "Everything you need to work on an item, as one Markdown text within a token budget: the item, what it links to and its code, without secrets. Use it before building, fixing or reviewing.", &["item"], json!({
            "item": words("Id, path or exact title of the item."),
            "mode": one_of(&[json!("build"), json!("fix"), json!("review")], "fix and review also include the code of the tests. Default build."),
            "budget": { "type": "integer", "description": format!("Most tokens to return, from 2000. Default {PACK_BUDGET}.") },
        })),
        tool("check_impact", "Check impact", true, "Before you change an item or a code file: what to read again, what may break and which tests to run.", &["item"], json!({ "item": words("Id of an item, or path of a code file.") })),
        tool("check_project", "Check the project", true, "What is wrong or unfinished: problems in the files, items whose pinned code changed since they were checked (stale), and requirements that nothing implements or tests.", &[], json!({})),
        tool("get_schema", "Get a format", true, "The JSON format of boards, ERDs and the other files. Read it before you create a board or ERD.", &["type"], json!({
            "type": one_of(&["board", "erd", "doc", "links", "workspace"].map(Value::from), "Which format."),
        })),
        tool("read_timeline", "Read the timeline", true, "What changed in the project, why, and what the person rejected, newest first.", &[], json!({
            "item": words("Only entries about this item (id or path)."), "limit": { "type": "integer", "description": "Default 5." },
        })),
        tool("create_item", "Create an item", false, "Create a document, board or ERD. It goes into the project's usual folder. Returns its id and rev, and for a board or ERD the data with the ids that were made.", &["type", "title"], json!({
            "type": item_type(), "title": words("Title."),
            "content": words("For a doc: the Markdown, without frontmatter."),
            "data": { "type": "object", "description": "For a board: { nodes, edges }. For an ERD: { entities, relationships }. See get_schema." },
            "kind": kind(), "status": status(), "tags": texts("Tags of a doc."),
        })),
        tool("update_item", "Update an item", false, "Replace the text of a document, or change its title, status, kind or tags. For boards and ERDs use edit_diagram.", &["item", "if_revision"], json!({
            "item": item(), "if_revision": rev(),
            "content": words("The complete new Markdown. Without frontmatter, the old frontmatter stays."),
            "title": words("New title."), "status": status(), "kind": kind(), "tags": texts("All tags; replaces the old ones."),
        })),
        tool("edit_diagram", "Edit a board or ERD", false, "Change parts of a board or ERD with small operations; all are applied or none. Returns the new rev and the ids that were made.\n\
            {\"op\":\"add\",\"collection\":\"nodes\",\"value\":{\"kind\":\"service\",\"label\":\"API\",\"x\":200,\"y\":80}}\n\
            {\"op\":\"add\",\"collection\":\"edges\",\"value\":{\"from\":\"<nodeId>\",\"to\":\"<nodeId>\",\"label\":\"calls\"}}\n\
            {\"op\":\"update\",\"collection\":\"nodes\",\"id\":\"<nodeId>\",\"set\":{\"label\":\"New\",\"color\":null}} (null removes a key)\n\
            {\"op\":\"remove\",\"collection\":\"edges\",\"id\":\"<edgeId>\"}\n\
            {\"op\":\"set\",\"key\":\"title\",\"value\":\"...\"} (also status and description)\n\
            Collections: nodes, edges; entities, relationships, entities/<entityId>/fields, entities/<entityId>/indexes. \
            Give new nodes your own id when an edge in the same call needs it. Leave out fromHandle and toHandle, the sides of a line, to let the app choose.", &["item", "if_revision", "ops"], json!({
            "item": item(), "if_revision": rev(), "ops": { "type": "array", "items": { "type": "object" }, "description": "The operations, in order." },
        })),
        tool("delete_item", "Delete an item", false, "Move an item to the trash. Refused while other items link to it, unless forced.", &["item", "if_revision"], json!({
            "item": item(), "if_revision": rev(), "force": { "type": "boolean", "description": "Delete it although other items link to it." },
        })),
        tool("link_items", "Link two items", false, "Say how one item relates to another, for example a board implements a requirement.", &["from", "type", "to"], json!({
            "from": words("Id of the item the link starts at."), "type": one_of(link_types(), "Read it as: from <type> to."), "to": words("Id of the other item."), "note": words("Why, if it is not clear."),
        })),
        tool("unlink_items", "Remove a link", false, "Remove a link between two items.", &["link"], json!({ "link": words("Id of the link, from the links in read_item.") })),
        tool("pin_code", "Pin code to an item", false, "Say which code belongs to an item, or that a stale item still fits its code. Pin the few files that explain it best.", &["item"], json!({
            "item": item(), "box": words("For a board: the id of the shape the code belongs to. Leave it out for the board as a whole."), "add": texts("Code to pin: the path of a file, or one function, class or block of it as \"src/auth.ts @ loginUser\", \"src/auth.ts @ Account.login\" or a piece of its first line. Prefer the part when the item is about only that part of a larger file."),
            "remove": texts("Pinned code to take off, written the same way."),
            "move": { "type": "object", "properties": { "from": words("The pinned code as it is written now."), "to": words("Where it is now.") }, "required": ["from", "to"], "description": "For a pin with the state lost, such as after a rename: say where its code went. Also narrows a pinned file to a part of it." },
            "still_fits": { "type": "boolean", "description": "true: you read the item and it is right for the code as it is now. Clears the stale mark. Never confirm it unread." },
        })),
        tool("submit_work", "Submit your work", false, "Tell the person that your changes are ready, with your reasons. Call it once, when everything that belongs together is done. While review is on this asks for their decision; while it is off this writes the timeline entry.", &["title", "why"], json!({
            "title": words("What this change is, in a few words."), "why": words("The reason for it, in plain sentences."),
            "message": words("A short summary of what you did."), "decisions": words("What you chose over what, one per line."), "risks": words("What could break or is still open, one per line."),
            "items": texts("Ids of the items it is about. Only used while review is off."),
        })),
        tool("review_status", "Check the review", true, "What is held for review and what the person decided last. After finished, the kept changes are in the project and the rejected ones are gone. After sent_back, read the notes, correct your changes and submit again. A rejected entry \"Code needs work: <path>\" is about a code file that is still as you left it: correct it there.", &[], json!({
            "wait_seconds": { "type": "number", "description": format!("Wait up to this long for the person's decision, at most {MAX_WAIT}. Call again to keep waiting.") },
        })),
    ]
}

/// Answer one tool with requests to the app. The arguments fit the tool's schema.
/// `gone` says whether the client has cancelled the request.
fn call_tool(name: &str, args: &Value, client: &Value, gone: &dyn Fn() -> bool) -> Result<Value> {
    // A new one each time: the app may have been closed and started again.
    let app = App::default();
    let arg = |key: &str| some_text(args, key);
    let number = |key: &str| args.get(key).map(plain);
    let route = |key: &str| format!("/api/items/{}", encode(text(args, key)));
    if name == "project_status" {
        return project_status(&app);
    }
    if let Some((mine, open)) = wrong_project(&app.get("/api/status")?) {
        return Err(error("WRONG_PROJECT", format!("You work in {mine}, but Data Canvas shows {open}. Nothing was read or changed. Ask the person to open {mine} in Data Canvas.")));
    }
    match name {
        "list_items" => app.get(&format!("/api/items{}", query(&["type", "status", "kind", "tag"].map(|k| (k, arg(k)))))),
        "search" => app.get(&format!("/api/search{}", query(&[("q", arg("query")), ("type", arg("type")), ("limit", Some(number("limit").as_deref().unwrap_or("20")))]))),
        "read_item" => app.get(&route("item")).map(once),
        "get_context" => {
            let budget = number("budget").unwrap_or_else(|| PACK_BUDGET.to_string());
            let pack = app.get(&format!("/api/pack{}", query(&[("item", arg("item")), ("mode", arg("mode")), ("budget", Some(&budget))])))?;
            Ok(pack["text"].clone())
        }
        "check_impact" => app.get(&format!("/api/impact{}", query(&[("item", arg("item"))]))),
        "check_project" => {
            let mut stale = app.get("/api/pins")?;
            if let Some(all) = stale.as_array_mut() {
                all.retain(|p| p["stale"] == true);
            }
            Ok(json!({ "problems": app.get("/api/problems")?, "stale": stale, "requirements": app.get("/api/traceability")? }))
        }
        "get_schema" => app.get(&format!("/api/schemas/{}", encode(text(args, "type")))),
        "read_timeline" => app.get(&format!("/api/timeline{}", query(&[("item", arg("item")), ("limit", Some(number("limit").as_deref().unwrap_or("5")))]))),
        "create_item" => {
            let diagram = text(args, "type") != "doc";
            let (extra, instead) = if diagram { ("content", "data") } else { ("data", "content") };
            if args.get(extra).is_some() {
                return Err(invalid(format!("A {} takes {instead}, not {extra}.", text(args, "type"))));
            }
            let mut made = app.post("/api/items", args)?;
            let data = made["data"].take();
            let mut out = short(&made);
            if diagram {
                out["data"] = data;
            }
            Ok(out)
        }
        "update_item" => {
            let mut meta = Map::new();
            for (key, name) in [("title", "title"), ("status", "status"), ("kind", "type"), ("tags", "tags")] {
                if let Some(v) = args.get(key) {
                    meta.insert(name.into(), v.clone());
                }
            }
            if meta.is_empty() && args.get("content").is_none() {
                return Err(invalid("Nothing to change: pass content, title, status, kind or tags."));
            }
            let kind = app.get(&route("item"))?;
            if matches!(text(&kind, "type"), "board" | "erd") {
                return Err(invalid("This is a board or ERD: change it with edit_diagram."));
            }
            let mut body = json!({ "ifRevision": arg("if_revision"), "content": args.get("content") });
            if !meta.is_empty() {
                body["meta"] = Value::Object(meta);
            }
            app.call("PUT", &route("item"), Some(&body)).map(|v| short(&v))
        }
        "edit_diagram" => {
            let mut answer = app.post(&format!("{}/patch", route("item")), &json!({ "ifRevision": arg("if_revision"), "ops": args["ops"] }))?;
            let held = answer["review"].take();
            answer["item"]["review"] = held;
            let mut out = short(&answer["item"]);
            out["created"] = answer["created"].take();
            Ok(out)
        }
        "delete_item" => app.call("DELETE", &format!("{}{}", route("item"), query(&[("ifRevision", arg("if_revision")), ("force", is_true(args, "force").then_some("1"))])), None).map(held),
        "link_items" => app.post("/api/links", args).map(held),
        "unlink_items" => app.call("DELETE", &format!("/api/links/{}", encode(text(args, "link"))), None).map(held),
        "pin_code" => {
            let mut body = json!({ "item": args["item"], "box": args["box"], "add": list(args, "add"), "remove": list(args, "remove") });
            if args["move"].is_object() {
                body["move"] = args["move"].clone();
            }
            if is_true(args, "still_fits") {
                body["check"] = json!(true);
            } else if !args["move"].is_object() && list(args, "add").is_empty() && list(args, "remove").is_empty() {
                return Err(invalid("Nothing to change: pass add, remove, move or still_fits."));
            }
            app.post("/api/pins", &body).map(held)
        }
        "submit_work" => {
            let mut body = args.clone();
            body["agent"] = json!(agent_name(client));
            let now = app.get("/api/review")?;
            if now["enabled"] == true || !now["proposal"].is_null() {
                let mut answer = app.post("/api/review/submit", &body)?;
                answer["next"] = json!("The person decides in the app. Call review_status with wait_seconds to wait for it.");
                return Ok(answer);
            }
            let entry = app.post("/api/timeline", &body)?;
            Ok(json!({ "timeline": entry, "note": "Review is off, so your changes already count. This is their entry on the timeline." }))
        }
        "review_status" => {
            let seconds = args["wait_seconds"].as_f64().unwrap_or(0.0).min(MAX_WAIT);
            let start = Instant::now();
            loop {
                let answer = app.get("/api/review")?;
                if answer["proposal"]["status"] != "ready" || start.elapsed().as_secs_f64() >= seconds || gone() {
                    return Ok(answer);
                }
                sleep(Duration::from_millis(500));
            }
        }
        _ => Err(error("NOT_FOUND", format!("The tool \"{name}\" is listed but not built."))),
    }
}

/// An item without the copies of its content: the app gives it as a whole and in parts.
fn once(mut item: Value) -> Value {
    if let Some(o) = item.as_object_mut() {
        for key in if o.contains_key("data") { &["content"][..] } else { &["body", "frontmatter"] } {
            o.shift_remove(*key);
        }
    }
    item
}

/// What an agent needs after a change. It knows the content, which it just sent.
fn short(item: &Value) -> Value {
    let keys = ["id", "type", "title", "path", "rev", "problems", "review"];
    held(Value::Object(keys.iter().filter_map(|k| Some((k.to_string(), item.get(*k).filter(|v| !v.is_null())?.clone()))).collect()))
}

/// The app's note on a held change names a `jdc` command; name the tool instead.
fn held(mut answer: Value) -> Value {
    if let Some(note) = answer.get_mut("review") {
        *note = json!(HELD);
    }
    answer
}

fn project_status(app: &App) -> Result<Value> {
    let status = app.get("/api/status")?;
    let open = &status["workspace"];
    if open.is_null() {
        return Err(error("WORKSPACE_NOT_OPEN", "Data Canvas is running, but no project is open in it."));
    }
    let mut out = json!({ "project": open["name"], "folder": open["root"], "review": if status["agentReview"] == true { "on: your changes wait until the person keeps them" } else { "off: your changes count at once" } });
    if let Some((mine, _)) = wrong_project(&status) {
        out["warning"] = json!(format!("You work in {mine}, which is another project. The other tools refuse until the person opens it in Data Canvas."));
        return Ok(out);
    }
    let review = app.get("/api/review")?;
    out["held"] = review["proposal"].clone();
    out["lastDecision"] = review["decision"].clone();
    Ok(out)
}

/// The app shows one project at a time, and the agent may have been started in
/// another. Its changes would then land in the wrong one. Returns both folders
/// when the agent's folder is, or is inside, a project other than the open one.
/// An agent in a folder that is no project at all may use any canvas.
fn wrong_project(status: &Value) -> Option<(String, String)> {
    let open = some_text(&status["workspace"], "root")?;
    // Claude Code names its project; other clients start this program in it.
    let started = std::env::var_os("CLAUDE_PROJECT_DIR").filter(|d| !d.is_empty()).map_or_else(|| PathBuf::from("."), PathBuf::from);
    let started = real(&absolute(&started));
    let mine = started.ancestors().find(|d| *d == real(Path::new(open)) || d.join("jdc/jdc.json").is_file() || d.join("jdc.json").is_file())?;
    (mine != real(Path::new(open))).then(|| (mine.to_string_lossy().into_owned(), open.into()))
}

/// The same folder can be written in several ways: links, or upper and lower case.
fn real(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.into())
}

/// Name for the review and the timeline.
fn agent_name(client: &Value) -> Option<String> {
    match some_text(client, "title").or_else(|| some_text(client, "name"))? {
        "claude-code" => Some("Claude Code".into()),
        "codex-mcp-client" => Some("Codex".into()),
        name => Some(name.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn texts_fit_where_claude_code_cuts_them_off() {
        assert!(INSTRUCTIONS.chars().count() <= 2048);
        for t in tools() {
            assert!(text(&t, "description").chars().count() <= 2048, "{}", t["name"]);
        }
    }
}
