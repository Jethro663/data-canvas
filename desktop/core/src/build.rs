//! "Build this": run the person's own coding agent on one box of a board.
//!
//! The person right-clicks a box, reads what will run and in which folder, and
//! presses Start. The app then starts Claude Code or Codex in the project's
//! folder, as the person, on the person's own account. When the agent is done,
//! the new files are pinned to the box and everything waits in Review.
//!
//! This is the only place where the app starts a program that writes code, so:
//!   - Only the app's page can ask for it (`server.rs`), never an agent token. It
//!     takes two steps: `plan` shows everything, and `start` only takes a plan
//!     that was shown, once.
//!   - A request picks an agent from `AGENTS`. It can never name a program, an
//!     option or a folder. Do not add such a setting to the API.
//!   - The agent keeps its own permission checks. It may write files in the
//!     project; for anything else the person's own settings decide, and what
//!     would need a question is refused, because nobody is there to answer.
//!   - A project's own agent settings can start programs, so they are left out
//!     unless the person ticks them.
//!   - One build at a time, and it ends with the app.
//!
//! How to run them from another program:
//!   https://code.claude.com/docs/en/headless
//!   https://learn.chatgpt.com/docs/non-interactive-mode

use crate::code::{is_code, is_secret_file, is_test, redact, tokens_of};
use crate::code_changes::in_git;
use crate::pack;
use crate::pins::{label, pin_files, pins_of};
use crate::review::Review;
use crate::util::*;
use crate::workspace::{Outside, Workspace, is_item};
use parking_lot::Mutex;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};
use std::{env, fs, thread};

// Settings a developer may want to change.

/// Size of the pack in the prompt. The agent reads further files by itself.
const PACK_BUDGET: &str = "24k";
/// New files pinned to the box after a build. The rest is only named.
const MAX_PINS: usize = 20;
/// Steps that the page can show. The oldest go first.
const MAX_LOG: usize = 400;
/// Longest text of one step.
const MAX_STEP: usize = 2000;
/// A plan that was shown this long ago has to be shown again.
const PLAN_LIFE: Duration = Duration::from_secs(30 * 60);
/// Time an agent gets to end by itself after Stop.
const GRACE: Duration = Duration::from_secs(8);
/// Time for a question such as "are you signed in?".
const PROBE: Duration = Duration::from_secs(20);
/// Notes this close to the box, in canvas units, belong to it.
const NEAR: f64 = 60.0;

struct Agent {
    id: &'static str,
    name: &'static str,
    /// Name of the program, without .exe or .cmd.
    program: &'static str,
    /// Names a file to use in place of the one that is found, for a strange install and for the tests.
    setting: &'static str,
    /// Oldest version that takes the options used here.
    oldest: [u32; 3],
    /// Ends with code 0 when someone is signed in.
    signed_in: [&'static str; 2],
    install: &'static str,
    sign_in: &'static str,
    /// Files of a project with settings that can start programs.
    settings: &'static [&'static str],
}

const AGENTS: [Agent; 2] = [
    Agent {
        id: "claude",
        name: "Claude Code",
        program: "claude",
        setting: "JDC_CLAUDE",
        oldest: [2, 1, 221], // from here on it waits for its tools before it begins
        signed_in: ["auth", "status"],
        install: "https://code.claude.com/docs/en/setup",
        sign_in: "claude auth login",
        settings: &[".claude/settings.json", ".claude/settings.local.json", ".mcp.json"],
    },
    Agent {
        id: "codex",
        name: "Codex",
        program: "codex",
        setting: "JDC_CODEX",
        oldest: [0, 100, 0], // tried with 0.180; much older ones have other options
        signed_in: ["login", "status"],
        install: "https://learn.chatgpt.com/docs/codex/cli",
        sign_in: "codex login",
        settings: &[], // Codex itself leaves out the settings of a project that is not trusted
    },
];

// ------------------------------------------------------------ finding agents

/// Folders where these programs are often installed. An app started from an icon
/// does not get the PATH that a terminal has.
fn usual_places() -> Vec<PathBuf> {
    let home = env::home_dir().unwrap_or_default();
    let mut out: Vec<PathBuf> = [".local/bin", ".claude/local", ".npm-global/bin", ".volta/bin", ".bun/bin", ".local/share/pnpm", "Library/pnpm"].iter().map(|d| home.join(d)).collect();
    if cfg!(windows) {
        out.extend(env::var_os("APPDATA").map(|d| Path::new(&d).join("npm")));
    } else {
        out.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
        // Node installed with nvm: one folder for each version, the newest first.
        let versions = fs::read_dir(home.join(".nvm/versions/node")).into_iter().flatten().flatten();
        let mut versions: Vec<PathBuf> = versions.map(|d| d.path().join("bin")).collect();
        versions.sort_by_key(|p| std::cmp::Reverse(version_in(&p.to_string_lossy())));
        out.extend(versions);
    }
    out
}

/// Every folder to look in: PATH first. Never one inside the project, or the project could bring its own "claude".
fn search_path(root: &Path) -> Vec<PathBuf> {
    let path = env::var_os("PATH").unwrap_or_default();
    let mut seen = HashSet::new();
    env::split_paths(&path).chain(usual_places()).filter(|d| d.is_absolute() && !inside(root, d) && seen.insert(d.clone())).collect()
}

fn inside(root: &Path, path: &Path) -> bool {
    let real = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.into());
    real(path).starts_with(real(root))
}

fn is_program(file: &Path) -> bool {
    let Ok(meta) = fs::metadata(file) else { return false };
    #[cfg(unix)]
    let runs = std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o111 != 0;
    #[cfg(not(unix))]
    let runs = true;
    meta.is_file() && runs
}

fn find(agent: &Agent, root: &Path) -> Option<PathBuf> {
    if let Some(file) = env::var_os(agent.setting).filter(|f| !f.is_empty()) {
        return Some(PathBuf::from(file)).filter(|f| f.is_absolute() && is_program(f));
    }
    let endings: &[&str] = if cfg!(windows) { &[".exe", ".cmd"] } else { &[""] };
    let files = search_path(root).into_iter().flat_map(|dir| endings.iter().map(move |end| dir.join(format!("{}{end}", agent.program))));
    files.into_iter().find(|f| is_program(f) && !inside(root, f))
}

/// The first version number in a text, such as "2.1.358 (Claude Code)".
fn version_in(text: &str) -> Option<[u32; 3]> {
    text.split(|c: char| !c.is_ascii_digit() && c != '.').find_map(|word| {
        let mut parts = word.split('.').map(str::parse);
        Some([parts.next()?.ok()?, parts.next()?.ok()?, parts.next()?.ok()?])
    })
}

/// A command for a found program, with the surroundings that it needs.
fn command(program: &Path, root: &Path) -> Command {
    let mut cmd = Command::new(program);
    // Its own folder first: programs installed with npm look for the `node` beside them.
    let path = program.parent().map(Path::to_path_buf).into_iter().chain(search_path(root));
    if let Ok(path) = env::join_paths(path) {
        cmd.env("PATH", path);
    }
    // Set when this app was itself started by an agent. The new one would take them as its own.
    for name in ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_PROJECT_DIR"] {
        cmd.env_remove(name);
    }
    #[cfg(windows)]
    {
        cmd.env("NoDefaultCurrentDirectoryInExePath", "1"); // a .cmd file must not take a `node` from the project
        std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000); // no console window
    }
    // A group of its own, so that Stop also reaches what the agent started.
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut cmd, 0);
    cmd
}

/// Run a short question. Returns whether it ended well, and what it printed; None when it did not end in time.
fn probe(program: &Path, root: &Path, args: &[&str]) -> Option<(bool, String)> {
    let mut cmd = command(program, root);
    // Not in the project: its settings have no say in this.
    let mut child = cmd.args(args).current_dir(env::home_dir().filter(|h| h.is_dir()).unwrap_or_else(env::temp_dir)).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let end = Instant::now() + PROBE;
    let status = loop {
        match child.try_wait().ok()? {
            Some(status) => break status,
            None if Instant::now() > end => {
                end_group(&mut child, true);
                let _ = child.wait();
                return None;
            }
            None => thread::sleep(Duration::from_millis(30)),
        }
    };
    let mut out = Vec::new();
    child.stdout.take()?.take(64 * 1024).read_to_end(&mut out).ok()?;
    Some((status.success(), String::from_utf8_lossy(&out).into_owned()))
}

/// What the page shows about one agent. `problem` says why it cannot be used now.
fn describe(agent: &Agent, tools: &Tools, root: &Path) -> Value {
    let mut out = json!({ "id": agent.id, "name": agent.name, "found": false, "install": agent.install });
    let Some(program) = find(agent, root) else {
        out["problem"] = json!(format!("{} is not installed on this computer, or not where the app looks.", agent.name));
        return out;
    };
    out["found"] = json!(true);
    out["program"] = json!(program.to_string_lossy());
    let own: Vec<&str> = agent.settings.iter().copied().filter(|f| root.join(f).exists()).collect();
    out["projectSettings"] = json!(own);
    out["command"] = json!(shown(&program, &arguments(agent, tools, false)));
    if !own.is_empty() {
        out["commandWithSettings"] = json!(shown(&program, &arguments(agent, tools, true)));
    }
    let version = probe(&program, root, &["--version"]).and_then(|(ok, text)| version_in(&text).filter(|_| ok));
    let Some(version) = version else {
        out["problem"] = json!(format!("{} is installed, but it does not start. Run \"{} --version\" in a terminal to see why.", agent.name, agent.program));
        return out;
    };
    let dots = |v: [u32; 3]| v.map(|n| n.to_string()).join(".");
    out["version"] = json!(dots(version));
    if version < agent.oldest {
        out["problem"] = json!(format!("{} {} is too old for this. Update it to {} or newer.", agent.name, dots(version), dots(agent.oldest)));
    } else if !probe(&program, root, &agent.signed_in).is_some_and(|(ok, _)| ok) {
        out["problem"] = json!(format!("{} is not signed in. Run \"{}\" in a terminal, then check again.", agent.name, agent.sign_in));
    } else if agent.id == "codex" && !in_git(root) {
        out["problem"] = json!("Codex only works in a Git project, and this folder is none.");
    }
    out
}

pub fn agents(tools: &Tools, root: &Path) -> Vec<Value> {
    thread::scope(|s| AGENTS.iter().map(|a| s.spawn(move || describe(a, tools, root))).collect::<Vec<_>>().into_iter().map(|t| t.join().unwrap_or_default()).collect())
}

// ------------------------------------------------------------- what it runs

/// What the agent gets to work with the canvas: `jdc mcp`.
pub struct Tools {
    pub jdc: PathBuf,
    /// A file outside the project that names it, for Claude Code.
    pub config: PathBuf,
}

impl Tools {
    fn write(&self) -> Result<()> {
        let server = json!({ "command": self.jdc.to_string_lossy(), "args": ["mcp"], "env": { "JDC_RUNTIME_DIR": runtime_dir().to_string_lossy() } });
        Ok(atomic_write(&self.config, &file_json(&json!({ "mcpServers": { "data-canvas": server } })))?)
    }
}

/// The options for a build. The task itself goes in over standard input.
fn arguments(agent: &Agent, tools: &Tools, project_settings: bool) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |args: &[&str]| out.extend(args.iter().map(|a| a.to_string()));
    if agent.id == "claude" {
        add(&["-p", "--output-format", "stream-json", "--verbose"]);
        // It may write files in the folder. Anything else that asks first is refused.
        add(&["--permission-mode", "acceptEdits"]);
        if !project_settings {
            add(&["--setting-sources", "user", "--strict-mcp-config"]);
        }
        add(&["--mcp-config", &tools.config.to_string_lossy(), "--allowedTools", "mcp__data-canvas"]);
        // The canvas changes through its tools, so that it waits for review.
        add(&["--disallowedTools", "Edit(jdc/**)", "Edit(.jdc/**)"]);
        return out;
    }
    let quoted = |s: &str| if s.contains('\'') { json!(s).to_string() } else { format!("'{s}'") };
    add(&["exec", "--json", "--sandbox", "workspace-write"]);
    add(&["-c", &format!("mcp_servers.data-canvas.command={}", quoted(&tools.jdc.to_string_lossy()))]);
    add(&["-c", "mcp_servers.data-canvas.args=['mcp']"]);
    add(&["-c", &format!("mcp_servers.data-canvas.env.JDC_RUNTIME_DIR={}", quoted(&runtime_dir().to_string_lossy()))]);
    add(&["-c", "mcp_servers.data-canvas.default_tools_approval_mode='approve'", "-"]);
    out
}

/// A command as a person would type it. Only to read.
fn shown(program: &Path, args: &[String]) -> String {
    let plain = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_alphanumeric() || "_-./:\\=,@".contains(c));
    let quote = |s: &str| if plain(s) { s.to_string() } else { format!("\"{}\"", s.replace('"', "\\\"")) };
    std::iter::once(quote(&program.to_string_lossy())).chain(args.iter().map(|a| quote(a))).collect::<Vec<_>>().join(" ")
}

// ---------------------------------------------------------------- the task

/// A build that the person was shown and may start.
#[derive(Clone)]
pub struct Plan {
    pub id: String,
    made: Instant,
    /// Which opened workspace it is for (`Inner::opened`).
    pub opened: u64,
    pub root: PathBuf,
    board: String,
    pub board_title: String,
    node: String,
    pub label: String,
    /// Item that gets the pins: the board, or what the box stands for.
    item: String,
    /// Shape in the pins, None when the box stands for an item.
    shape: Option<String>,
    pub prompt: String,
    pub secrets: u64,
}

const RULES: &str = "You were started by the person from Data Canvas, with \"Build this\" on one box of a system diagram. Write the code for that box in this folder. Nobody can answer questions while you work: where something is open, take the simplest choice that fits the design, and say so at the end.

- Follow AGENTS.md and CLAUDE.md in this folder when they exist, and the style of the code that is there.
- Keep to this box. Change other code only where the box has to connect to it.
- To read or change the design, use the data-canvas tools. Never edit files in the jdc folder yourself. Correct the design only where it is wrong about what you built.
- The app pins the new files to the box when you are done. Pin code yourself only when it is one part of a file that was there already.
- Do not call submit_work: the app does that when you end. Do not commit or push.
- Some commands may be refused. Do not look for a way around that; name what you could not run.
- End with a short message in plain sentences: what you built, what you chose, and what is not done or not tested.";

/// Work out the task for one box.
pub fn plan(ws: &Workspace, review: &Review, opened: u64, board: &str, node: &str) -> Result<Plan> {
    let e = ws.find_item(board)?;
    let data = e.data().filter(|_| e.kind_of_file == "board" && e.errors.is_empty()).ok_or_else(|| err("INVALID_INPUT", format!("\"{}\" is not a board that can be read.", e.path)))?;
    let nodes = list(&data, "nodes");
    let by_id = |id: &str| nodes.iter().find(|n| text(n, "id") == id);
    let this = by_id(node).ok_or_else(|| err("NOT_FOUND", format!("\"{}\" has no shape \"{node}\". It may not be saved yet.", e.title)))?;
    let stands_for = |n: &Value| some_text(n, "ref").and_then(|r| ws.by_id(r)).filter(|e| is_item(e.kind_of_file));
    let name = |n: &Value| {
        let title = one_line(text(n, "label"));
        if !title.is_empty() { title } else { stands_for(n).map_or_else(|| text(n, "kind").to_string(), |e| e.title.clone()) }
    };
    let code_of = |n: &Value| -> Vec<String> {
        let own = pins_of(ws, &e.key()).into_iter().filter(|p| p.box_id.as_deref() == Some(text(n, "id")));
        let of_item = stands_for(n).map(|i| pins_of(ws, &i.key())).unwrap_or_default();
        own.chain(of_item).filter_map(|p| Some(label(p.place()?, p.part_now()))).collect()
    };
    // One shape in full, for a list.
    let about = |n: &Value| {
        let mut out = format!("{} ({})", name(n), text(n, "kind"));
        if let Some(t) = some_text(n, "text") {
            out += &format!(": {}", one_line(t));
        }
        if let Some(i) = stands_for(n) {
            out += &format!(". Stands for \"{}\" (id {})", one_line(&i.title), i.key());
        }
        let code = code_of(n);
        if !code.is_empty() {
            out += &format!(". Its code: {}", code.join(", "));
        }
        out
    };

    let mut lines = vec![format!("# Build: {}", name(this)), String::new(), RULES.into(), String::new(), "## The box".into(), String::new()];
    lines.push(format!("On the board \"{}\" (id {}), shape id {node}, kind {}.", one_line(&e.title), e.key(), text(this, "kind")));
    for (what, key) in [("Label", "label"), ("Details", "text")] {
        if let Some(t) = some_text(this, key) {
            lines.push(format!("{what}: {t}"));
        }
    }
    if let Some(i) = stands_for(this) {
        lines.push(format!("It stands for \"{}\" (id {}), which is below in full.", one_line(&i.title), i.key()));
    }
    let mut section = |title: &str, rows: Vec<String>| {
        if !rows.is_empty() {
            lines.extend([String::new(), format!("## {title}"), String::new()]);
            lines.extend(rows.into_iter().map(|r| format!("- {r}")));
        }
    };
    // The groups around it, from the inside out.
    let mut around: Vec<&Value> = Vec::new();
    while let Some(up) = some_text(around.last().copied().unwrap_or(this), "parent").and_then(by_id).filter(|up| !around.contains(up) && text(up, "id") != node) {
        around.push(up);
    }
    section("It is inside", around.iter().map(|n| about(n)).collect());
    let within = |n: &Value| {
        let (mut at, mut steps) = (some_text(n, "parent"), 0);
        while let Some(id) = at.filter(|_| steps < nodes.len()) {
            if id == node {
                return true;
            }
            (at, steps) = (by_id(id).and_then(|n| some_text(n, "parent")), steps + 1);
        }
        false
    };
    section("Inside it", nodes.iter().filter(|n| within(n)).map(about).collect());
    let mut joined: HashSet<&str> = HashSet::new();
    let mut links = Vec::new();
    for edge in list(&data, "edges") {
        let (from, to) = (text(edge, "from"), text(edge, "to"));
        let ours = |id: &str| id == node || by_id(id).is_some_and(within);
        let (Some(a), Some(b)) = (by_id(from), by_id(to)) else { continue };
        if !ours(from) && !ours(to) {
            continue;
        }
        joined.extend([from, to]);
        let arrow = match text(edge, "arrow") {
            "both" => "<->",
            "none" => "--",
            _ => "->",
        };
        let says = some_text(edge, "label").map_or(String::new(), |l| format!(" [{}]", one_line(l)));
        let optional = if text(edge, "style") == "dashed" { " (async or optional)" } else { "" };
        let other = match (ours(from), ours(to)) {
            (true, false) => format!(" Other end: {}", about(b)),
            (false, true) => format!(" Other end: {}", about(a)),
            _ => String::new(),
        };
        links.push(format!("{} {arrow} {}{says}{optional}.{other}", name(a), name(b)));
    }
    section("Connections", links);
    let place = |n: &Value| {
        let size = |key: &str, usual: f64| n[key].as_f64().unwrap_or(usual);
        let (mut x, mut y, mut up, mut steps) = (size("x", 0.0), size("y", 0.0), some_text(n, "parent"), 0);
        while let Some(p) = up.and_then(by_id).filter(|_| steps < nodes.len()) {
            (x, y) = (x + p["x"].as_f64().unwrap_or(0.0), y + p["y"].as_f64().unwrap_or(0.0));
            (up, steps) = (some_text(p, "parent"), steps + 1);
        }
        (x, y, x + size("width", 160.0), y + size("height", 80.0))
    };
    let mine = place(this);
    let near = |n: &Value| {
        let o = place(n);
        o.0 - NEAR < mine.2 && mine.0 - NEAR < o.2 && o.1 - NEAR < mine.3 && mine.1 - NEAR < o.3
    };
    let notes = nodes.iter().filter(|n| matches!(text(n, "kind"), "note" | "text") && text(n, "id") != node && !within(n) && !joined.contains(text(n, "id")) && near(n));
    section("Notes beside it", notes.map(|n| [text(n, "label"), text(n, "text")].iter().filter(|t| !t.is_empty()).map(|t| one_line(t)).collect::<Vec<_>>().join(": ")).collect());
    if let Some(note) = review.sent_back_note() {
        lines.extend([String::new(), "## The person sent the last changes back".into(), String::new(), "They are still held. Correct what is said here:".into(), String::new(), note]);
    }
    let (brief, hidden) = redact(&e.path, &lines.join("\n"));

    let item = stands_for(this).unwrap_or(e);
    let shape = (item.path == e.path).then(|| node.to_string());
    let pack = pack::build(ws, &item.path, Some(PACK_BUDGET), "build", shape.as_ref().map(|_| this))?;
    Ok(Plan {
        id: new_token(), made: Instant::now(), opened, root: ws.root().into(), board: e.path.clone(), board_title: e.title.clone(), node: node.into(), label: name(this),
        item: item.key(), shape, prompt: format!("{brief}\n\n{}", text(&pack, "text")), secrets: hidden as u64 + pack["secretsRemoved"].as_u64().unwrap_or(0),
    })
}

// ----------------------------------------------------------------- running

type Emit = Arc<dyn Fn(Value) + Send + Sync>;

/// What the person chose in the dialog.
pub struct Order<'a> {
    /// Id of one of `AGENTS`.
    pub agent: &'a str,
    /// A note to add to the task.
    pub extra: &'a str,
    /// Also use the project's own settings for the agent.
    pub project_settings: bool,
}

/// How the agent ended.
pub struct End {
    pub agent: &'static str,
    /// "done", "failed" or "stopped".
    pub state: &'static str,
    /// The last thing the agent said, or why it failed.
    pub message: String,
    pub refused: Vec<String>,
}

pub struct Run {
    stop: AtomicBool,
    over: AtomicBool,
    pid: u32,
    /// What the page shows.
    view: Mutex<Value>,
    emit: Emit,
}

/// The plan that was shown last, and the build that runs or ran last.
#[derive(Default)]
pub struct Builds {
    plan: Mutex<Option<Plan>>,
    run: Mutex<Option<Arc<Run>>>,
}

impl Run {
    fn change(&self, f: impl FnOnce(&mut Value)) {
        f(&mut self.view.lock());
        (self.emit)(json!({ "type": "build" }));
    }

    /// `kind`: "say" (the agent's words), "do" (a step), "no" (something refused) or "error".
    fn log(&self, kind: &str, line: &str) {
        let line = line.trim();
        if line.is_empty() {
            return;
        }
        self.change(|v| {
            let log = v["log"].as_array_mut().expect("made in start");
            if log.len() >= MAX_LOG {
                log.remove(0);
            }
            log.push(json!({ "at": iso_now(), "kind": kind, "text": cut(line, MAX_STEP) }));
        });
    }
}

impl Builds {
    pub fn running(&self) -> bool {
        self.run.lock().as_ref().is_some_and(|r| !r.over.load(Ordering::SeqCst))
    }

    pub fn view(&self) -> Value {
        self.run.lock().as_ref().map_or(Value::Null, |r| r.view.lock().clone())
    }

    /// Keep a plan until it is started, and return it as the page shows it.
    pub fn offer(&self, plan: Plan) -> Value {
        let shown = json!({ "plan": plan.id, "label": plan.label, "board": plan.board, "boardTitle": plan.board_title, "box": plan.node, "folder": plan.root.to_string_lossy(), "prompt": plan.prompt, "tokens": tokens_of(&plan.prompt), "secretsRemoved": plan.secrets });
        *self.plan.lock() = Some(plan);
        shown
    }

    /// The plan with this id, once.
    pub fn take(&self, id: &str) -> Result<Plan> {
        let mut kept = self.plan.lock();
        if kept.as_ref().is_some_and(|p| p.id == id && p.made.elapsed() < PLAN_LIFE) {
            return Ok(kept.take().expect("checked above"));
        }
        Err(err("NOT_NOW", "Look at what will run first: open \"Build this\" on the box again."))
    }

    /// Start the agent. `on_end` runs on another thread when it has ended, and returns what became of its work.
    pub fn start(&self, plan: &Plan, order: &Order, tools: &Tools, emit: Emit, on_end: impl FnOnce(&End) -> Value + Send + 'static) -> Result<Value> {
        let agent = AGENTS.iter().find(|a| a.id == order.agent).ok_or_else(|| err("INVALID_INPUT", "agent must be claude or codex."))?;
        let program = find(agent, &plan.root).ok_or_else(|| err("NOT_FOUND", format!("{} is not installed on this computer.", agent.name)))?;
        // Held until the new one is in its place, so that two requests cannot start two.
        let mut current = self.run.lock();
        if current.as_ref().is_some_and(|r| !r.over.load(Ordering::SeqCst)) {
            return Err(err("NOT_NOW", "A build is running already. Wait for it, or stop it first."));
        }
        tools.write()?;
        let mut cmd = command(&program, &plan.root);
        cmd.args(arguments(agent, tools, order.project_settings)).current_dir(&plan.root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| err("IO_ERROR", format!("{} did not start: {e}", agent.name)))?;
        let view = json!({
            "id": new_id("build"), "state": "running", "agent": agent.name, "board": plan.board, "boardTitle": plan.board_title, "box": plan.node, "label": plan.label,
            "folder": plan.root.to_string_lossy(), "startedAt": iso_now(), "endedAt": null, "resume": null, "log": [], "result": null,
        });
        let run = Arc::new(Run { stop: AtomicBool::new(false), over: AtomicBool::new(false), pid: child.id(), view: Mutex::new(view.clone()), emit });
        *current = Some(run.clone());
        drop(current);

        let mut task = plan.prompt.clone();
        if !order.extra.trim().is_empty() {
            task += &format!("\n\n## The person adds for this build\n\n{}\n", order.extra.trim());
        }
        let mut stdin = child.stdin.take().expect("piped");
        thread::spawn(move || drop(stdin.write_all(task.as_bytes())));
        let root = plan.root.clone();
        thread::spawn(move || {
            let end = watch(&run, agent, &root, child);
            run.change(|v| v["state"] = json!("finishing"));
            let result = on_end(&end);
            // Before the news, so that whoever hears it can start the next one.
            run.over.store(true, Ordering::SeqCst);
            run.change(|v| {
                v["state"] = json!(end.state);
                v["endedAt"] = json!(iso_now());
                v["result"] = result;
            });
            (run.emit)(json!({ "type": "build", "status": end.state }));
        });
        (self.run.lock().as_ref().expect("set above").emit)(json!({ "type": "build" }));
        Ok(view)
    }

    pub fn stop(&self) -> Value {
        if let Some(run) = self.run.lock().as_ref() {
            run.stop.store(true, Ordering::SeqCst);
        }
        self.view()
    }

    /// The app closes: end the agent now. Nothing would show its work or could stop it afterwards.
    pub fn close(&self) {
        let Some(run) = self.run.lock().clone().filter(|r| !r.over.load(Ordering::SeqCst)) else { return };
        run.stop.store(true, Ordering::SeqCst);
        signal_group(run.pid, false);
        let end = Instant::now() + Duration::from_secs(2);
        while Instant::now() < end && !run.over.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(50));
        }
        if !run.over.load(Ordering::SeqCst) {
            signal_group(run.pid, true);
        }
    }
}

/// Ask an agent and everything in its group to end, or make them.
fn signal_group(pid: u32, hard: bool) {
    let mut cmd = if cfg!(windows) {
        // Programs without a window cannot be asked, so there it always ends at once.
        let system = env::var_os("SystemRoot").unwrap_or_else(|| OsString::from("C:\\Windows"));
        let mut c = Command::new(Path::new(&system).join("System32").join("taskkill.exe"));
        c.args(["/T", "/F", "/PID", &pid.to_string()]);
        c
    } else {
        let mut c = Command::new("/bin/sh");
        c.args(["-c", "kill -s \"$1\" -- \"-$2\"", "sh", if hard { "KILL" } else { "TERM" }, &pid.to_string()]);
        c
    };
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut cmd, 0x0800_0000);
    let _ = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

fn end_group(child: &mut Child, hard: bool) {
    signal_group(child.id(), hard);
    if hard {
        let _ = child.kill();
    }
}

/// Follow the agent until it has ended.
fn watch(run: &Run, agent: &Agent, root: &Path, mut child: Child) -> End {
    let (send, lines) = mpsc::channel();
    let stdout = child.stdout.take().expect("piped");
    thread::spawn(move || {
        for line in BufReader::new(stdout).split(b'\n').map_while(std::result::Result::ok) {
            if send.send(line).is_err() {
                return;
            }
        }
    });
    let errors = Arc::new(Mutex::new(Vec::new()));
    let (stderr, keep) = (child.stderr.take().expect("piped"), errors.clone());
    thread::spawn(move || {
        for line in BufReader::new(stderr).split(b'\n').map_while(std::result::Result::ok) {
            let mut kept = keep.lock();
            kept.push(String::from_utf8_lossy(&line).into_owned());
            if kept.len() > 20 {
                kept.remove(0);
            }
        }
    });

    let mut heard = Heard::default();
    let mut asked: Option<Instant> = None;
    let mut forced = false;
    let status: Option<ExitStatus> = loop {
        match lines.recv_timeout(Duration::from_millis(100)) {
            Ok(line) => heard.line(run, agent, root, &line),
            Err(mpsc::RecvTimeoutError::Disconnected) => thread::sleep(Duration::from_millis(50)),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if run.stop.load(Ordering::SeqCst) {
            match asked {
                None => {
                    end_group(&mut child, false);
                    asked = Some(Instant::now());
                }
                Some(at) if !forced && at.elapsed() > GRACE => {
                    end_group(&mut child, true);
                    forced = true;
                }
                Some(_) => {}
            }
        }
        match child.try_wait() {
            Ok(None) => {}
            Ok(Some(status)) => break Some(status),
            Err(_) => break None,
        }
    };
    // Something it left running, such as a test server, must not live on unseen, and would hold the output open.
    #[cfg(unix)]
    signal_group(run.pid, true);
    let last = Instant::now() + Duration::from_secs(2);
    while let Ok(line) = lines.recv_timeout(last.saturating_duration_since(Instant::now())) {
        heard.line(run, agent, root, &line);
    }
    let stopped = run.stop.load(Ordering::SeqCst);
    let well = status.is_some_and(|s| s.success()) && heard.failed.is_none();
    let state = if stopped { "stopped" } else if well { "done" } else { "failed" };
    let message = match state {
        "failed" => heard.failed.or_else(|| Some(errors.lock().join("\n").trim().to_string()).filter(|t| !t.is_empty())).unwrap_or_else(|| format!("{} ended without saying why.", agent.name)),
        _ => heard.said,
    };
    if state == "failed" {
        run.log("error", &message);
    }
    End { agent: agent.name, state, message, refused: heard.refused }
}

/// What the agent's messages said so far.
#[derive(Default)]
struct Heard {
    said: String,
    failed: Option<String>,
    refused: Vec<String>,
    /// What each of Claude Code's steps was, by its id: a refusal names only that.
    steps: HashMap<String, String>,
}

impl Heard {
    fn line(&mut self, run: &Run, agent: &Agent, root: &Path, line: &[u8]) {
        // Other lines are warnings and the like.
        let Ok(m) = serde_json::from_slice::<Value>(line) else { return };
        if agent.id == "claude" { self.claude(run, root, &m) } else { self.codex(run, root, &m) }
    }

    /// Messages of `claude -p --output-format stream-json`.
    fn claude(&mut self, run: &Run, root: &Path, m: &Value) {
        match (text(m, "type"), text(m, "subtype")) {
            ("system", "init") => run.change(|v| v["resume"] = json!(some_text(m, "session_id").map(|id| format!("claude --resume {id}")))),
            ("system", "permission_denied") => {
                let what = self.steps.get(text(m, "tool_use_id")).cloned();
                self.refuse(run, &what.unwrap_or_else(|| step(root, text(m, "tool_name"), &m["tool_input"])));
            }
            ("assistant", _) => {
                let helper = !m["parent_tool_use_id"].is_null();
                for part in list(&m["message"], "content") {
                    match text(part, "type") {
                        "text" if !helper => {
                            self.said = text(part, "text").into();
                            run.log("say", &self.said);
                        }
                        "tool_use" => {
                            let what = step(root, text(part, "name"), &part["input"]);
                            run.log("do", &what);
                            self.steps.insert(text(part, "id").into(), what);
                        }
                        _ => {}
                    }
                }
            }
            ("result", _) => {
                for d in list(m, "permission_denials") {
                    self.refuse(run, &step(root, text(d, "tool_name"), &d["tool_input"]));
                }
                let said = some_text(m, "result").map(String::from);
                let bad = m["is_error"] == true || text(m, "subtype") != "success";
                self.failed = bad.then(|| said.clone().unwrap_or_else(|| list(m, "errors").iter().map(plain).chain([text(m, "subtype").replace('_', " ")]).next().unwrap_or_default()));
                if let Some(said) = said.filter(|_| !bad) {
                    self.said = said;
                }
            }
            _ => {}
        }
    }

    /// Events of `codex exec --json`.
    fn codex(&mut self, run: &Run, root: &Path, m: &Value) {
        let item = &m["item"];
        match (text(m, "type"), text(item, "type")) {
            ("thread.started", _) => run.change(|v| v["resume"] = json!(some_text(m, "thread_id").map(|id| format!("codex resume {id}")))),
            ("item.completed", "agent_message") => {
                self.said = text(item, "text").into();
                run.log("say", &self.said);
            }
            ("item.started", "command_execution") => run.log("do", &format!("Run {}", one_line(text(item, "command")))),
            ("item.completed", "command_execution") if text(item, "status") == "declined" => self.refuse(run, &format!("Run {}", one_line(text(item, "command")))),
            ("item.completed", "file_change") => {
                for c in list(item, "changes") {
                    let word = match text(c, "kind") {
                        "add" => "Write",
                        "delete" => "Delete",
                        _ => "Edit",
                    };
                    run.log("do", &format!("{word} {}", local(root, text(c, "path"))));
                }
            }
            ("item.started", "mcp_tool_call") => run.log("do", &format!("Canvas: {}", text(item, "tool").replace('_', " "))),
            ("turn.failed", _) => self.failed = Some(text(&m["error"], "message").into()),
            // It reports tries that it repeats this way too; only a turn that fails is the end.
            ("error", _) => run.log("error", text(m, "message")),
            _ => {}
        }
    }

    fn refuse(&mut self, run: &Run, what: &str) {
        if !self.refused.iter().any(|r| r == what) {
            self.refused.push(what.into());
            run.log("no", what);
        }
    }
}

/// A path as the project names it.
fn local(root: &Path, path: &str) -> String {
    Path::new(path).strip_prefix(root).map_or_else(|_| path.to_string(), |p| p.to_string_lossy().replace('\\', "/"))
}

/// One tool call of Claude Code in a few words.
fn step(root: &Path, tool: &str, input: &Value) -> String {
    let file = || local(root, some_text(input, "file_path").or_else(|| some_text(input, "notebook_path")).unwrap_or(""));
    match tool {
        "Read" | "Write" | "Edit" | "NotebookEdit" => format!("{} {}", tool.trim_start_matches("Notebook"), file()),
        "Bash" | "PowerShell" => format!("Run {}", one_line(text(input, "command"))),
        "Grep" | "Glob" => format!("Search {}", one_line(text(input, "pattern"))),
        _ => match tool.strip_prefix("mcp__data-canvas__") {
            Some(own) => format!("Canvas: {}", own.replace('_', " ")),
            None => tool.into(),
        },
    }
}

// ------------------------------------------------------------- after a build

/// Code files with their revisions (`code_revisions`).
pub type Files = BTreeMap<String, String>;

/// Pin the agent's files to the box and hand everything to Review. The code
/// before and after says what is new. What anyone else changed in
/// the folder meanwhile counts too: files do not say who wrote them.
pub fn settle(ws: &mut Workspace, review: &mut Review, review_on: bool, plan: &Plan, (before, after): (&Files, &Files), end: &End) -> Value {
    let new: Vec<&String> = after.keys().filter(|f| !before.contains_key(*f)).collect();
    let changed: Vec<&String> = after.iter().filter(|(f, rev)| before.get(*f).is_some_and(|r| r != *rev)).map(|(f, _)| f).collect();
    let gone: Vec<&String> = before.keys().filter(|f| !after.contains_key(*f)).collect();
    // The service may not have noticed the last ones yet.
    ws.outside_change(Outside::Changed([&new, &changed, &gone].into_iter().flatten().map(|f| f.to_string()).collect()));

    let mut result = json!({ "message": end.message, "refused": end.refused, "new": new, "changed": changed, "deleted": gone, "pinned": [], "review": false });
    // Without review, half a build must not count as this box's code.
    if !review_on && end.state != "done" {
        return result;
    }
    let mut settle = || -> Result<Vec<String>> {
        let kept: HashSet<String> = {
            let seen = if review_on { review.workspace_for(ws, false)? } else { &mut *ws };
            let pins = pin_files(seen);
            let pins = pins.get(&plan.item).map(|(_, data)| data.clone()).unwrap_or_default();
            list(&pins, "files").iter().filter(|p| some_text(p, "box") == plan.shape.as_deref()).map(|p| text(p, "path").to_string()).collect()
        };
        let fits = |f: &&&String| !kept.contains(**f) && !is_secret_file(f) && ws.text(f).is_some_and(|t| !t.trim().is_empty());
        let choose = |files: &[&String]| -> Vec<String> {
            let all: Vec<&String> = files.iter().filter(fits).copied().collect();
            let code: Vec<&String> = all.iter().filter(|f| is_code(f)).copied().collect();
            let mut best = if code.is_empty() { all } else { code };
            best.sort_by_key(|f| is_test(f));
            best.into_iter().take(MAX_PINS).cloned().collect()
        };
        // Files that were there already belong to someone; they only stand in when nothing is new.
        let add = if new.is_empty() { choose(&changed) } else { choose(&new) };
        let check: Vec<&String> = changed.iter().filter(|f| kept.contains(**f)).copied().collect();
        if add.is_empty() && check.is_empty() {
            return Ok(add);
        }
        let mut body = json!({ "item": plan.item, "box": plan.shape, "add": add });
        if !check.is_empty() {
            body["check"] = json!(check);
        }
        if review_on {
            review.workspace_for(ws, true)?.change_pins(&body, "agent")?;
            review.touched()?;
        } else {
            ws.change_pins(&body, "agent")?;
        }
        Ok(add)
    };
    match settle() {
        Ok(pinned) => result["pinned"] = json!(pinned),
        Err(e) => result["problem"] = json!(format!("The new files could not be pinned to the box: {}", e.message)),
    }
    if review.status().is_some() {
        let ended = match end.state {
            "stopped" => "You stopped this build before it was finished.\n",
            "failed" => "This build ended with an error, so it may be half done.\n",
            _ => "",
        };
        let refused: Vec<String> = end.refused.iter().map(|r| format!("Not allowed, so not done: {r}")).collect();
        let body = json!({
            "title": format!("Build: {}", plan.label), "message": format!("{ended}{}", end.message), "why": format!("You pressed \"Build this\" on \"{}\" on the board \"{}\".", plan.label, plan.board_title),
            "risks": refused.join("\n"), "agent": end.agent,
        });
        // Fails when the agent changed nothing on the canvas and there was nothing to pin.
        result["review"] = json!(review.submit(ws, &body).is_ok());
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_version_numbers() {
        assert_eq!(version_in("2.1.358 (Claude Code)\n"), Some([2, 1, 358]));
        assert_eq!(version_in("codex-cli 0.180.0"), Some([0, 180, 0]));
        assert_eq!(version_in("/home/j/.nvm/versions/node/v22.4.1/bin"), Some([22, 4, 1]));
        assert_eq!(version_in("no number"), None);
    }

    #[test]
    fn never_switches_off_an_agents_own_checks() {
        let tools = Tools { jdc: "/x/it's/jdc".into(), config: "/x/mcp.json".into() };
        for agent in &AGENTS {
            for own in [false, true] {
                let args = arguments(agent, &tools, own).join(" ").to_lowercase();
                assert!(!args.contains("danger") && !args.contains("bypass") && !args.contains("skip"), "{args}");
            }
        }
    }
}
