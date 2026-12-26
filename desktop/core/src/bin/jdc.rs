//! `jdc`: command-line access to a running J-D-C app, for people and coding
//! agents. Every command prints JSON; errors print {"error": {code, message}}
//! and exit with code 1, or 2 when the app is not running. `jdc help` lists
//! the commands.
//!
//! It finds the app through the runtime file (see `util::runtime_dir`) and
//! sends requests to 127.0.0.1 with the agent token from that file.

use jdc_core::sql::erd_to_mysql;
use jdc_core::util::{absolute, encode, plain, runtime_dir, some_text, strip_bom, text};
use serde_json::{Map, Value, json};
use std::cell::OnceCell;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::process::ExitCode;
use std::thread::sleep;
use std::time::{Duration, Instant};

/// Why a command stopped: the JSON to print and the exit code.
struct Stop(Value, u8);
type Result<T> = std::result::Result<T, Stop>;

fn error(code: &str, message: impl Into<String>) -> Stop {
    Stop(json!({ "error": { "code": code, "message": message.into() } }), 1)
}

fn invalid(message: impl Into<String>) -> Stop {
    error("INVALID_INPUT", message)
}

fn closed(message: String) -> Stop {
    Stop(error("APP_UNAVAILABLE", message).0, 2)
}

/// `--name value` options; None when an option has no value.
struct Opts(HashMap<String, Option<String>>);

impl Opts {
    fn has(&self, name: &str) -> bool {
        self.0.contains_key(name)
    }

    fn get(&self, name: &str) -> Option<&str> {
        self.0.get(name)?.as_deref()
    }

    /// Text given as `--name text` or in the file named by `--name-file`.
    fn text(&self, name: &str) -> Result<Option<String>> {
        match (self.get(name), self.get(&format!("{name}-file"))) {
            (Some(t), _) => Ok(Some(t.into())),
            (_, Some(file)) => read_input(file).map(Some),
            _ => Ok(None),
        }
    }

    fn json(&self, name: &str) -> Result<Option<Value>> {
        let parse = |t: String| serde_json::from_str(&t).map_err(|e| invalid(format!("--{name} is not valid JSON: {e}")));
        self.text(name)?.map(parse).transpose()
    }

    /// What an agent says about its work, for the review and the timeline.
    /// Claude Code sets CLAUDECODE for every command it runs.
    fn reasons(&self) -> Result<Value> {
        let known = std::env::var_os("CLAUDECODE").filter(|v| !v.is_empty()).map(|_| "Claude Code");
        let mut out = json!({ "title": self.get("title"), "agent": self.get("agent").or(known) });
        for key in ["message", "why", "decisions", "risks"] {
            out[key] = json!(self.text(key)?);
        }
        Ok(out)
    }

    fn list(&self, name: &str) -> Option<Vec<&str>> {
        self.get(name).map(|t| t.split(',').map(str::trim).filter(|t| !t.is_empty()).collect())
    }
}

/// Read a text file, or standard input for "-". PowerShell writes UTF-16 or adds a byte-order mark.
fn read_input(file: &str) -> Result<String> {
    let mut bytes = Vec::new();
    let read = if file == "-" { std::io::stdin().read_to_end(&mut bytes) } else { std::fs::File::open(file).and_then(|mut f| f.read_to_end(&mut bytes)) };
    read.map_err(|e| error("IO_ERROR", format!("{file}: {e}")))?;
    let text = if bytes.starts_with(&[0xff, 0xfe]) {
        let units: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|c| u16::from_le_bytes(*c)).collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(&bytes).into_owned()
    };
    Ok(strip_bom(&text).to_string())
}

#[derive(Default)]
struct App(OnceCell<Value>);

impl App {
    fn runtime(&self) -> Result<&Value> {
        if self.0.get().is_none() {
            let file = runtime_dir().join("runtime.json");
            let info = std::fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).ok_or_else(|| {
                let mut stop = closed("J-D-C is not running. Start the desktop app, or start.sh / start.bat. While it is closed you may edit the workspace files directly.".into());
                stop.0["error"]["runtimeFile"] = json!(file.to_string_lossy());
                stop
            })?;
            let _ = self.0.set(info);
        }
        Ok(self.0.get().expect("set above"))
    }

    /// Send a request and return the answer's text.
    fn raw(&self, method: &str, route: &str, body: Option<&Value>) -> Result<String> {
        let runtime = self.runtime()?;
        let url = text(runtime, "url");
        // No proxy: the app is on this computer even when the system uses one.
        let agent = ureq::Agent::new_with_config(ureq::config::Config::builder().proxy(None).http_status_as_error(false).build());
        let request = ureq::http::Request::builder().method(method).uri(format!("{url}{route}")).header("X-JDC-Token", text(runtime, "agentToken"));
        let sent = match body {
            Some(b) => agent.run(request.header("Content-Type", "application/json").body(b.to_string()).map_err(|e| error("IO_ERROR", e.to_string()))?),
            None => agent.run(request.body(()).map_err(|e| error("IO_ERROR", e.to_string()))?),
        };
        let mut answer = sent.map_err(|_| closed(format!("J-D-C is not answering at {url}. It may have been closed; start it again.")))?;
        let status = answer.status();
        let mut bytes = Vec::new();
        answer.body_mut().as_reader().read_to_end(&mut bytes).map_err(|e| error("IO_ERROR", e.to_string()))?;
        let answer = String::from_utf8_lossy(&bytes).into_owned();
        if status.is_success() {
            return Ok(answer);
        }
        Err(Stop(serde_json::from_str(&answer).unwrap_or_else(|_| error("IO_ERROR", format!("HTTP {status}")).0), 1))
    }

    fn call(&self, method: &str, route: &str, body: Option<&Value>) -> Result<Value> {
        serde_json::from_str(&self.raw(method, route, body)?).map_err(|e| error("IO_ERROR", format!("The app gave an answer that is not JSON: {e}")))
    }

    fn get(&self, route: &str) -> Result<Value> {
        self.call("GET", route, None)
    }

    fn post(&self, route: &str, body: &Value) -> Result<Value> {
        self.call("POST", route, Some(body))
    }
}

/// `?a=1&b=2` from the options that have a value.
fn query(pairs: &[(&str, Option<&str>)]) -> String {
    let given: Vec<String> = pairs.iter().filter_map(|(k, v)| v.map(|v| format!("{k}={}", encode(v)))).collect();
    if given.is_empty() { String::new() } else { format!("?{}", given.join("&")) }
}

/// What a command prints.
enum Output {
    Json(Value),
    Text(String),
}

fn run(args: Vec<String>) -> Result<Output> {
    let (mut words, mut opts) = (Vec::new(), Opts(HashMap::new()));
    let mut args = args.into_iter().peekable();
    while let Some(a) = args.next() {
        match a.strip_prefix("--") {
            // A document that starts with "---" (frontmatter) is a value, not an option.
            Some(name) => drop(opts.0.insert(name.into(), args.next_if(|n| !n.starts_with("--") || n.starts_with("---")))),
            None => words.push(a),
        }
    }
    let word = |i: usize| words.get(i).map(String::as_str);
    let app = App::default();
    if matches!(word(0), None | Some("help")) || opts.has("help") {
        return Ok(Output::Text(include_str!("../jdc-help.txt").replace("\r\n", "\n")));
    }
    let need = |i: usize, usage: &str| word(i).filter(|w| !w.is_empty()).ok_or_else(|| invalid(format!("Usage: jdc {usage}")));
    let (command, sub) = (word(0).unwrap_or(""), word(1).unwrap_or(""));
    let answer = match (command, sub) {
        ("status" | "tree" | "problems" | "activity", _) => app.get(&format!("/api/{command}"))?,
        ("open", folder) => {
            let init = opts.has("init");
            let folder = absolute(Path::new(if folder.is_empty() { "." } else { folder }));
            app.post("/api/workspace/open", &json!({ "path": folder.to_string_lossy(), "init": init, "create": init, "name": opts.get("name") }))?
        }
        ("schema", "get") => app.get(&format!("/api/schemas/{}", encode(word(2).unwrap_or(""))))?,
        ("schema", _) => app.get("/api/schemas")?,
        ("search", _) => {
            need(1, "search <query>")?;
            let q = words[1..].join(" ");
            app.get(&format!("/api/search{}", query(&[("q", Some(&q)), ("type", opts.get("type")), ("limit", opts.get("limit"))])))?
        }
        ("item", _) => return item(&app, sub, &words, &opts),
        ("link", "add") => {
            let (from, kind, to) = (word(2), word(3), need(4, "link add <from> <type> <to>")?);
            app.post("/api/links", &json!({ "from": from, "type": kind, "to": to, "note": opts.get("note") }))?
        }
        ("link", "remove") => app.call("DELETE", &format!("/api/links/{}", encode(need(2, "link remove <link-id>")?)), None)?,
        ("link", _) => app.get("/api/links")?,
        ("graph", _) => app.get(&format!("/api/graph{}", query(&[("focus", opts.get("focus")), ("depth", opts.get("depth")), ("implicit", opts.has("no-implicit").then_some("0"))])))?,
        ("trace", _) => match opts.get("format") {
            None | Some("json") => app.get("/api/traceability")?,
            format => return app.raw("GET", &format!("/api/traceability{}", query(&[("format", format)])), None).map(Output::Text),
        },
        ("pack", _) => {
            need(1, "pack <id|path|title>")?;
            let mut pack = app.get(&format!("/api/pack{}", query(&[("item", Some(&words[1..].join(" "))), ("mode", opts.get("mode")), ("budget", opts.get("budget"))])))?;
            let Some(file) = opts.get("out") else { return Ok(Output::Text(text(&pack, "text").into())) };
            let file = absolute(Path::new(file));
            std::fs::write(&file, text(&pack, "text")).map_err(|e| error("IO_ERROR", format!("{}: {e}", file.display())))?;
            pack["file"] = json!(file.to_string_lossy());
            pack.as_object_mut().map(|p| p.shift_remove("text"));
            pack
        }
        ("impact", _) => {
            need(1, "impact <id|path>")?;
            app.get(&format!("/api/impact{}", query(&[("item", Some(&words[1..].join(" ")))])))?
        }
        ("pin", "" | "list") => {
            let mut all = app.get(&format!("/api/pins{}", query(&[("item", word(2))])))?;
            if let Some(all) = all.as_array_mut().filter(|_| opts.has("stale")) {
                all.retain(|p| p["stale"] == true);
            }
            all
        }
        ("pin", "add" | "remove" | "check") => {
            let files = words.get(3..).unwrap_or_default();
            let item = need(2, &format!("pin {sub} <item> <file or 'file @ part'>..."))?;
            if files.is_empty() && sub != "check" {
                need(3, &format!("pin {sub} <item> <file or 'file @ part'>..."))?;
            }
            let mut body = json!({ "item": item });
            body[sub] = if files.is_empty() { json!(true) } else { json!(files) };
            app.post("/api/pins", &body)?
        }
        ("pin", "parts") => {
            app.get(&format!("/api/parts{}", query(&[("path", Some(need(2, "pin parts <file>")?))])))?
        }
        ("pin", "move") => {
            let usage = "pin move <item> <from> <to>";
            let body = json!({ "item": need(2, usage)?, "move": { "from": need(3, usage)?, "to": need(4, usage)? } });
            app.post("/api/pins", &body)?
        }
        ("pin", _) => return Err(invalid(format!("Unknown pin command \"{sub}\". Run jdc help."))),
        ("review", "" | "submit") => {
            let mut answer = if sub.is_empty() { app.get("/api/review")? } else { app.post("/api/review/submit", &opts.reasons()?)? };
            let seconds = if opts.has("wait") { opts.get("wait").map_or(110.0, |w| w.parse().unwrap_or(0.0)) } else { 0.0 };
            let start = Instant::now();
            while answer["proposal"]["status"] == "ready" && start.elapsed().as_secs_f64() < seconds {
                sleep(Duration::from_secs(1));
                answer = app.get("/api/review")?;
            }
            answer
        }
        ("review", _) => return Err(invalid(format!("Unknown review command \"{sub}\". Only the person can decide, in the app."))),
        ("timeline", "") => app.get(&format!("/api/timeline{}", query(&[("limit", Some(opts.get("limit").unwrap_or("10"))), ("item", opts.get("item"))])))?,
        ("timeline", "add") => {
            let mut body = opts.reasons()?;
            body["items"] = json!(opts.list("items"));
            app.post("/api/timeline", &body)?
        }
        ("timeline", _) => return Err(invalid(format!("Unknown timeline command \"{sub}\". Use: jdc timeline [--item ID] [--limit N], or jdc timeline add --title T."))),
        ("file", "read") => return app.raw("GET", &format!("/api/file{}", query(&[("path", Some(need(2, "file read <path>")?))])), None).map(Output::Text),
        ("file", "write") => {
            let usage = "file write <path> --content TEXT | --content-file F";
            let content = opts.text("content")?.ok_or_else(|| invalid(format!("Usage: jdc {usage}")))?;
            app.call("PUT", "/api/file", Some(&json!({ "path": need(2, usage)?, "content": content, "ifRevision": opts.get("if-revision") })))?
        }
        ("file", "move") => app.post("/api/file/move", &json!({ "from": word(2), "to": need(3, "file move <from> <to>")? }))?,
        ("file", "mkdir") => app.post("/api/file/mkdir", &json!({ "path": need(2, "file mkdir <path>")? }))?,
        ("file", _) => return Err(invalid(format!("Unknown file command \"{sub}\"."))),
        ("trash", "restore") => app.post("/api/trash/restore", &json!({ "name": need(2, "trash restore <name>")? }))?,
        ("trash", _) => app.get("/api/trash")?,
        _ => return Err(invalid(format!("Unknown command \"{command}\". Run jdc help."))),
    };
    Ok(Output::Json(answer))
}

fn item(app: &App, sub: &str, words: &[String], opts: &Opts) -> Result<Output> {
    if sub == "list" {
        let filters = ["type", "status", "tag", "kind"].map(|k| (k, opts.get(k)));
        return app.get(&format!("/api/items{}", query(&filters))).map(Output::Json);
    }
    let revision = opts.get("if-revision");
    if sub == "create" {
        let kind = opts.get("type").ok_or_else(|| invalid("--type doc|board|erd is required."))?;
        let mut body = Map::new();
        for (key, value) in [
            ("type", json!(kind)), ("title", json!(opts.get("title"))), ("path", json!(opts.get("path"))), ("kind", json!(opts.get("kind"))), ("status", json!(opts.get("status"))),
            ("tags", json!(opts.list("tags"))), ("content", json!(opts.text("content")?)), ("data", json!(opts.json("data")?)), ("id", json!(opts.get("id"))),
        ] {
            if !value.is_null() {
                body.insert(key.into(), value);
            }
        }
        return app.post("/api/items", &Value::Object(body)).map(Output::Json);
    }
    if !matches!(sub, "get" | "update" | "meta" | "patch" | "delete" | "sql" | "history" | "restore") {
        return Err(invalid(format!("Unknown item command \"{sub}\". Run jdc help.")));
    }
    let id = words.get(2).filter(|w| !w.is_empty()).ok_or_else(|| invalid(format!("Usage: jdc item {sub} <id>")))?;
    let route = format!("/api/items/{}", encode(id));
    let version = words.get(3).map(String::as_str);
    let answer = match sub {
        "get" => app.get(&route)?,
        "update" => {
            if !opts.has("if-revision") && !opts.has("force") {
                return Err(invalid("Pass --if-revision <rev> from `jdc item get` (or --force to overwrite whatever is there)."));
            }
            let mut body = json!({ "ifRevision": revision, "content": opts.text("content")? });
            if let Some(data) = opts.json("data")? {
                body["data"] = data;
            }
            app.call("PUT", &route, Some(&body))?
        }
        "meta" => {
            let mut meta = Map::new();
            for (option, key) in [("title", "title"), ("status", "status"), ("kind", "type")] {
                if let Some(v) = opts.get(option) {
                    meta.insert(key.into(), json!(v));
                }
            }
            if opts.has("tags") {
                meta.insert("tags".into(), json!(opts.list("tags").unwrap_or_default()));
            }
            if meta.is_empty() {
                return Err(invalid("Nothing to change: pass --title, --status, --kind or --tags."));
            }
            app.call("PUT", &route, Some(&json!({ "ifRevision": revision, "meta": meta })))?
        }
        "patch" => {
            let ops = opts.json("ops")?.ok_or_else(|| invalid("--ops '[...]' or --ops-file F is required."))?;
            let ops = if ops.is_array() { ops } else { json!([ops]) };
            app.post(&format!("{route}/patch"), &json!({ "ifRevision": revision, "ops": ops }))?
        }
        "delete" => app.call("DELETE", &format!("{route}{}", query(&[("ifRevision", revision), ("force", opts.has("force").then_some("1"))])), None)?,
        "sql" => {
            let erd = app.get(&route)?;
            if text(&erd, "type") != "erd" {
                return Err(invalid(format!("\"{id}\" is a {}, not an ERD.", plain(&erd["type"]))));
            }
            return Ok(Output::Text(erd_to_mysql(&erd["data"], some_text(&erd, "path").unwrap_or(id))));
        }
        "history" => app.get(&format!("{route}/history{}", query(&[("version", version)])))?,
        _ => {
            let version = version.ok_or_else(|| invalid("Usage: jdc item restore <id> <version>"))?;
            app.post(&format!("{route}/restore"), &json!({ "version": version }))?
        }
    };
    Ok(Output::Json(answer))
}

fn main() -> ExitCode {
    let args = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
    let (output, code) = match run(args) {
        Ok(output) => (output, 0),
        Err(Stop(answer, code)) => (Output::Json(answer), code),
    };
    let text = match output {
        Output::Json(v) => format!("{v:#}\n"),
        Output::Text(t) => t,
    };
    // Fails when the reader stopped early, as `jdc tree | head` does. That is fine.
    let _ = std::io::stdout().write_all(text.as_bytes());
    ExitCode::from(code)
}
