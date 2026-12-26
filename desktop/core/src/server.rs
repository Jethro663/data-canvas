//! Local HTTP service: serves the UI and the JSON API used by the UI and `jdc`.
//!
//! Access model (one person's own computer, not a multi-user server):
//!   - It listens on 127.0.0.1 only and refuses other Host and Origin headers,
//!     so no website can reach it.
//!   - The UI gets a "ui" token from /api/session (same-origin only). Agents
//!     get an "agent" token from the runtime file, readable by this user only.
//!     Agent access can be switched off; agents then get ACCESS_DISABLED.
//!   - While review is on (the default), what an agent changes goes to a draft
//!     that the person keeps or rejects; see `review.rs`.
//!   - "Build this" starts a coding agent (`build.rs`). Only the page may ask for
//!     that, and in the desktop app only the app's own window: it has a key
//!     that is in no file and in no answer of this service.
//!   - Programs already running as this user can read the runtime file. The
//!     tokens keep out web pages, not local programs. One that may run any
//!     command could also start an agent by itself.

use crate::build::{self, Builds, Order, Tools};
use crate::code_changes::{code_revisions, in_git};
use crate::guide::agents_guide;
use crate::layout;
use crate::review::{HELD, Review};
use crate::schemas::{self, SCHEMAS};
use crate::timeline::{self, add_note, note_entry};
use crate::trace;
use crate::util::*;
use crate::workspace::{Outside, Workspace};
use axum::Router;
use axum::body::{Body, Bytes, to_bytes};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use futures_util::stream;
use parking_lot::{Condvar, Mutex};
use serde_json::{Value, json};
use std::borrow::Cow;
use std::collections::{HashMap, VecDeque};
use std::convert::Infallible;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};
use std::time::Duration;
use std::{env, fs, io};
use tokio::sync::broadcast;

const MAX_BODY: usize = 25 * 1024 * 1024;
/// How many recent changes the Agents panel shows.
const MAX_ACTIVITY: usize = 100;
const MAX_RECENT: usize = 12;

/// Finds a file of the built UI by its path, such as `index.html`.
pub type Assets = fn(&str) -> Option<Cow<'static, [u8]>>;

/// What the UI asks of the window it runs in.
pub enum WindowRequest {
    /// Close now; unsaved changes were dealt with.
    Close,
    /// Zoom the page; 1.0 is normal size.
    Zoom(f64),
    /// Do not close yet: the UI is asking the person about unsaved changes.
    Asking,
    /// The person pressed the UI's own close button; the same as closing the window from outside.
    AskClose,
    Minimize,
    /// Maximize, or go back to the size before.
    Maximize,
    /// The mouse went down on the title bar and moves: from here on the system moves the window.
    Drag,
    /// Send a "window" event with how the window is now. One also comes with every change.
    Tell,
}

pub struct Options {
    pub port: u16,
    pub assets: Assets,
    /// Folder for state.json: recent workspaces and the switches for agents.
    pub state_dir: PathBuf,
    /// The `jdc` program to tell agents about.
    pub cli: PathBuf,
    /// Set when the UI runs in the app's own window, not in a browser.
    pub window: Option<Box<dyn Fn(WindowRequest) + Send + Sync>>,
    /// The key that the app's own window sends to start a build. None in the browser version.
    pub window_key: Option<String>,
}

/// Remembered between runs.
struct Saved {
    file: PathBuf,
    recent: Vec<String>,
    last: Option<String>,
    agent_access: bool,
    agent_review: bool,
}

impl Saved {
    fn load(dir: &Path) -> Saved {
        let file = dir.join("state.json");
        let v: Value = fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        Saved { recent: list(&v, "recent").iter().filter_map(|r| r.as_str().map(String::from)).collect(), last: some_text(&v, "lastWorkspace").map(String::from), agent_access: v["agentAccess"] != false, agent_review: v["agentReview"] != false, file }
    }

    fn save(&self) {
        let v = json!({ "recent": self.recent, "lastWorkspace": self.last, "agentAccess": self.agent_access, "agentReview": self.agent_review });
        let _ = atomic_write(&self.file, &file_json(&v)); // losing this is not worth an error
    }
}

/// Live events and the list of recent changes.
struct Events {
    send: broadcast::Sender<Arc<str>>,
    activity: Mutex<VecDeque<Value>>,
}

impl Events {
    fn emit(&self, mut event: Value) {
        event["at"] = json!(iso_now());
        let line = event.to_string().into();
        if matches!(text(&event, "type"), "changed" | "removed" | "moved") {
            let mut activity = self.activity.lock();
            activity.push_front(event);
            activity.truncate(MAX_ACTIVITY);
        }
        let _ = self.send.send(line); // fails only when nobody listens
    }
}

struct Inner {
    ws: Option<Workspace>,
    /// Proposals of agents for `ws`; set whenever that is.
    review: Option<Review>,
    /// Counts opened workspaces, so a watcher of a closed one can tell.
    opened: u64,
    saved: Saved,
}

pub struct Service {
    port: u16,
    ui_token: String,
    agent_token: String,
    started: String,
    cli_command: String,
    options: Options,
    events: Arc<Events>,
    inner: Mutex<Inner>,
    /// Locked only for a moment, and never while waiting for `inner`.
    builds: Builds,
    /// True while a folder is being opened at start; requests wait for it.
    opening: Mutex<bool>,
    opened: Condvar,
}

impl Service {
    /// Listen on the wanted port or one of the 20 after it; 0 means any free port. Requests are
    /// answered on the current tokio runtime.
    pub async fn start(options: Options) -> io::Result<Arc<Service>> {
        let mut port = options.port;
        let listener = loop {
            match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
                Ok(l) => break l,
                // Permission denied: Windows reserves port ranges for Hyper-V and WSL.
                Err(e) if matches!(e.kind(), io::ErrorKind::AddrInUse | io::ErrorKind::PermissionDenied) && port < options.port.saturating_add(20) => port += 1,
                Err(e) => return Err(e),
            }
        };
        port = listener.local_addr()?.port();
        let service = Arc::new(Service {
            port,
            ui_token: new_token(),
            agent_token: new_token(),
            started: iso_now(),
            cli_command: cli_command(&options.cli),
            events: Arc::new(Events { send: broadcast::channel(1024).0, activity: Mutex::default() }),
            inner: Mutex::new(Inner { ws: None, review: None, opened: 0, saved: Saved::load(&options.state_dir) }),
            builds: Builds::default(),
            opening: Mutex::new(false),
            opened: Condvar::new(),
            options,
        });
        service.write_runtime(None)?;
        let app = Router::new().fallback(handle).with_state(service.clone());
        let listener = axum::serve::ListenerExt::tap_io(listener, |tcp| drop(tcp.set_nodelay(true)));
        tokio::spawn(async move { axum::serve(listener, app).await });
        Ok(service)
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/", self.port)
    }

    pub fn cli_command(&self) -> &str {
        &self.cli_command
    }

    /// Folder of the open workspace.
    pub fn current_root(&self) -> Option<PathBuf> {
        self.inner.lock().ws.as_ref().map(|w| w.root().to_path_buf())
    }

    /// The workspace that was open last time.
    pub fn last_workspace(&self) -> Option<String> {
        self.inner.lock().saved.last.clone()
    }

    /// Send an event to every open page.
    pub fn emit(&self, event: Value) {
        self.events.emit(event);
    }

    /// Tell `jdc` where this app is. Only this user may read the file: it holds the agent token.
    fn write_runtime(&self, workspace: Option<&Path>) -> io::Result<()> {
        let dir = runtime_dir();
        fs::create_dir_all(&dir)?;
        let file = dir.join("runtime.json");
        let info = json!({
            "pid": std::process::id(), "port": self.port, "url": format!("http://127.0.0.1:{}", self.port), "agentToken": self.agent_token,
            "workspace": workspace.map(Path::to_string_lossy), "version": env!("CARGO_PKG_VERSION"), "startedAt": self.started,
        });
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
            if !file.exists() {
                fs::write(&file, "{}")?;
            }
            fs::set_permissions(&file, fs::Permissions::from_mode(0o600))?;
        }
        fs::write(&file, file_json(&info))
    }

    /// Close the workspace and remove the runtime file, so `jdc` knows the app is gone.
    pub fn stop(&self) {
        self.builds.close();
        self.inner.lock().ws = None;
        let file = runtime_dir().join("runtime.json");
        let info: Value = fs::read(&file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        if info["pid"] == std::process::id() {
            let _ = fs::remove_file(file);
        }
    }

    /// Open a folder without waiting for it. API requests wait instead, so a
    /// page that loads meanwhile does not say that nothing is open.
    pub fn open_in_background(self: &Arc<Self>, folder: PathBuf) {
        *self.opening.lock() = true;
        let service = self.clone();
        std::thread::spawn(move || {
            if let Err(e) = service.open_workspace(&folder, false, None) {
                eprintln!("Could not open {}: {}", folder.display(), e.message);
            }
            *service.opening.lock() = false;
            service.opened.notify_all();
        });
    }

    /// Open a folder in place of the current one. `init` adds the standard files.
    pub fn open_workspace(self: &Arc<Self>, folder: &Path, init: bool, name: Option<&str>) -> Result<Value> {
        if self.builds.running() {
            return Err(err("NOT_NOW", "A build is running in the open project. Wait for it, or stop it first."));
        }
        let events = self.events.clone();
        let mut ws = Workspace::open(folder, Arc::new(move |e| events.emit(e)))?;
        if init {
            let folder_name = ws.root().file_name().map_or(String::new(), |n| n.to_string_lossy().into_owned());
            let guide = agents_guide(name.unwrap_or(&folder_name), &self.cli_command, ws.home());
            ws.init(name, &guide)?;
        }
        let events = self.events.clone();
        let review = Review::load(&ws, Arc::new(move |e| events.emit(e)))?;
        let root = ws.root().to_path_buf();
        let shown = root.to_string_lossy().into_owned();
        let mut inner = self.inner.lock();
        inner.opened += 1;
        let opened = inner.opened;
        let service: Weak<Service> = Arc::downgrade(self);
        ws.watch(move |change: Outside| {
            let Some(service) = service.upgrade() else { return false };
            let mut inner = service.inner.lock();
            if inner.opened != opened {
                return false;
            }
            inner.ws.as_mut().is_some_and(|ws| {
                ws.outside_change(change);
                true
            })
        });
        let summary = ws.summary();
        inner.ws = Some(ws);
        inner.review = Some(review);
        inner.saved.last = Some(shown.clone());
        inner.saved.recent.retain(|r| *r != shown);
        inner.saved.recent.insert(0, shown.clone());
        inner.saved.recent.truncate(MAX_RECENT);
        inner.saved.save();
        drop(inner);
        self.write_runtime(Some(&root))?;
        self.emit(json!({ "type": "workspace", "root": shown }));
        Ok(summary)
    }

    fn host_allowed(&self, headers: &HeaderMap) -> bool {
        let host = header_text(headers, "host").to_ascii_lowercase();
        ["127.0.0.1", "localhost", "[::1]"].iter().any(|h| host == format!("{h}:{}", self.port))
    }

    fn origin_allowed(&self, headers: &HeaderMap) -> bool {
        let origin = header_text(headers, "origin");
        !headers.contains_key("origin") || ["127.0.0.1", "localhost", "[::1]"].iter().any(|h| origin == format!("http://{h}:{}", self.port))
    }

    /// Which token a request carries: "ui", "agent" or none.
    fn actor(&self, call: &Call) -> Option<&'static str> {
        let bearer = header_text(&call.headers, "authorization").strip_prefix("Bearer ").unwrap_or("");
        let token = [header_text(&call.headers, "x-jdc-token"), call.query("token").unwrap_or(""), bearer].into_iter().find(|t| !t.is_empty())?;
        if token == self.ui_token {
            Some("ui")
        } else if token == self.agent_token {
            Some("agent")
        } else {
            None
        }
    }

    /// Check the token of an API request. Returns who is asking.
    fn authorize(&self, call: &Call) -> Result<&'static str> {
        let actor = self.actor(call).ok_or_else(|| err("PERMISSION_DENIED", "Missing or wrong token. The CLI reads it from the runtime file; the UI gets it from /api/session."))?;
        if actor == "agent" && !self.inner.lock().saved.agent_access {
            return Err(err("ACCESS_DISABLED", "Agent access is switched off in J-D-C."));
        }
        Ok(actor)
    }

    fn api(self: &Arc<Self>, call: &Call) -> Result<Response> {
        let (path, get, post) = (call.path.as_str(), call.method == Method::GET, call.method == Method::POST);
        if path == "/api/session" && get {
            // Only a page served by this app may fetch the UI token.
            let site = header_text(&call.headers, "sec-fetch-site");
            if !site.is_empty() && site != "same-origin" {
                return Err(err("PERMISSION_DENIED", "Cross-site request refused."));
            }
            return ok(&json!({ "token": self.ui_token }));
        }
        let actor = self.authorize(call)?;
        self.opened.wait_while(&mut self.opening.lock(), |opening| *opening);
        let ui_only = |what: &str| if actor == "ui" { Ok(()) } else { Err(err("PERMISSION_DENIED", what)) };

        match path {
            "/api/events" if get => return Ok(self.live_events()),
            "/api/status" => {
                let inner = self.inner.lock();
                return ok(&json!({
                    "app": "J-D-C", "version": env!("CARGO_PKG_VERSION"), "pid": std::process::id(), "url": format!("http://127.0.0.1:{}", self.port), "agentAccess": inner.saved.agent_access, "agentReview": inner.saved.agent_review,
                    "workspace": inner.ws.as_ref().map(Workspace::summary), "recent": inner.saved.recent, "cli": self.cli_command, "platform": PLATFORM, "desktop": self.options.window.is_some(),
                }));
            }
            "/api/schemas" => {
                let types: Vec<&String> = SCHEMAS.as_object().into_iter().flat_map(|o| o.keys()).collect();
                return ok(&json!({ "types": types, "enums": { "statuses": schemas::statuses(), "docKinds": schemas::doc_kinds(), "nodeKinds": schemas::node_kinds(), "linkTypes": schemas::link_types() } }));
            }
            "/api/access" if post => {
                ui_only("Only the app UI can change agent access.")?;
                let enabled = call.json()?["enabled"] == true;
                let mut inner = self.inner.lock();
                inner.saved.agent_access = enabled;
                inner.saved.save();
                self.emit(json!({ "type": "access", "enabled": enabled }));
                return ok(&json!({ "agentAccess": enabled }));
            }
            "/api/review/mode" if post => {
                ui_only("Only the app UI can turn review on or off.")?;
                let enabled = call.json()?["enabled"] == true;
                let mut inner = self.inner.lock();
                inner.saved.agent_review = enabled;
                inner.saved.save();
                self.emit(json!({ "type": "access", "enabled": inner.saved.agent_access }));
                return ok(&json!({ "agentReview": enabled }));
            }
            _ if path == "/api/build" || path.starts_with("/api/build/") => {
                ui_only("Only the person can build from the canvas, in the app.")?;
                return self.build_api(call);
            }
            "/api/activity" => return ok(&json!(*self.events.activity.lock())),
            "/api/window" if post => {
                ui_only("Only the app UI can control its window.")?;
                let window = self.options.window.as_ref().ok_or_else(|| err("INVALID_INPUT", "The UI runs in a browser, not in the app's window."))?;
                let body = call.json()?;
                window(match (body["close"].as_bool(), body["zoom"].as_f64(), body["do"].as_str()) {
                    (Some(true), ..) => WindowRequest::Close,
                    (Some(false), ..) => WindowRequest::Asking,
                    (_, Some(zoom), _) => WindowRequest::Zoom(zoom.clamp(0.5, 3.0)),
                    (.., Some("close")) => WindowRequest::AskClose,
                    (.., Some("minimize")) => WindowRequest::Minimize,
                    (.., Some("maximize")) => WindowRequest::Maximize,
                    (.., Some("drag")) => WindowRequest::Drag,
                    (.., Some("tell")) => WindowRequest::Tell,
                    _ => return Err(err("INVALID_INPUT", "Pass close, zoom or do (close, minimize, maximize, drag, tell).")),
                });
                return ok(&json!({}));
            }
            "/api/fs/list" if get => {
                ui_only("Folder browsing is only for the app UI.")?;
                return ok(&list_folder(call.query("path"))?);
            }
            "/api/workspace/open" if post => {
                let body = call.json()?;
                let folder = some_text(&body, "path").ok_or_else(|| err("INVALID_INPUT", "path is required."))?;
                let create = body["create"] == true;
                if create {
                    fs::create_dir_all(folder)?;
                }
                return ok(&self.open_workspace(Path::new(folder), create || body["init"] == true, some_text(&body, "name"))?);
            }
            _ => {}
        }
        if let Some(name) = path.strip_prefix("/api/schemas/") {
            return match SCHEMAS.get(name) {
                Some(s) => ok(s),
                None => Err(err("NOT_FOUND", format!("No schema \"{name}\". Types: {}.", SCHEMAS.as_object().map(|o| o.keys().cloned().collect::<Vec<_>>().join(", ")).unwrap_or_default()))),
            };
        }
        let mut inner = self.inner.lock();
        let inner = &mut *inner;
        let (Some(ws), Some(review)) = (&mut inner.ws, &mut inner.review) else { return Err(err("WORKSPACE_NOT_OPEN", "No workspace is open.")) };
        if actor == "agent" && inner.saved.agent_review {
            review.heard_agent(ws);
        }
        if path.starts_with("/api/review") {
            let decide = || ui_only("Only the person can decide about a proposal, in the app.");
            let mut answer = match (call.method.as_str(), path) {
                ("GET", "/api/review") => review.describe(ws, call.query("full") == Some("1"))?,
                ("POST", "/api/review/submit") => review.submit(ws, &call.json()?)?,
                ("POST", "/api/review/propose") => decide().and_then(|()| review.propose(ws, &call.json()?))?,
                ("POST", "/api/review/decide") => decide().and_then(|()| review.decide(ws, &call.json()?))?,
                ("POST", "/api/review/send-back") => decide().and_then(|()| review.send_back(ws, &call.json()?))?,
                _ => return Err(err("NOT_FOUND", format!("No route {} {path}", call.method))),
            };
            answer.insert("enabled".into(), json!(inner.saved.agent_review));
            return ok(&answer);
        }
        if path == "/api/workspace/init" && post {
            let body = call.json()?;
            let shown = plain(&ws.summary()["name"]);
            let guide = agents_guide(some_text(&body, "name").unwrap_or(&shown), &self.cli_command, ws.home());
            ws.init(some_text(&body, "name"), &guide)?;
            return ok(&ws.summary());
        }
        // Moving an older project's files into jdc/ (layout.rs).
        if path == "/api/workspace/layout" {
            ui_only("Only the person can move the project's files into jdc/, in the app.")?;
            if get {
                return ok(&layout::preview(ws)?);
            }
            if post {
                if !review.describe(ws, false)?["proposal"].is_null() {
                    return Err(err("INVALID_INPUT", "Changes are waiting for review, and they name the files by their old place. Keep or reject them first."));
                }
                return ok(&layout::move_over(ws)?);
            }
        }
        // New entries and notes go straight to the open workspace, never to a draft.
        if let Some(rest) = path.strip_prefix("/api/timeline").filter(|_| post) {
            let body = call.json()?;
            let written = if rest.is_empty() {
                if actor == "agent" && inner.saved.agent_review {
                    return Err(err("PERMISSION_DENIED", "Review is on, so the app writes the timeline entry when the person keeps your changes. Give your reasons with: jdc review submit --why, --decisions and --risks."));
                }
                note_entry(ws, &body, if actor == "agent" { "agent" } else { "note" })?
            } else {
                let id = rest.strip_prefix('/').and_then(|r| r.strip_suffix("/notes")).filter(|id| !id.is_empty() && !id.contains('/'));
                let id = id.ok_or_else(|| err("NOT_FOUND", format!("No route POST {path}")))?;
                ui_only("Only the person can add a note to an entry, in the app.")?;
                add_note(ws, &decode(id), &body)?
            };
            return Ok(json_response(201, &written));
        }
        if actor != "agent" || !inner.saved.agent_review {
            let summary = ws.summary();
            return workspace_api(ws, call, actor, summary, false);
        }
        // While review is on, an agent reads and changes its draft instead of the real files.
        let write = !get;
        let summary = ws.summary();
        let answer = workspace_api(review.workspace_for(ws, write)?, call, actor, summary, write)?;
        if write {
            review.touched()?;
        }
        Ok(answer)
    }

    fn build_tools(&self) -> Tools {
        Tools { jdc: absolute(&self.options.cli), config: absolute(&self.options.state_dir).join("build-tools.json") }
    }

    /// "Build this" (`build.rs`): what would run, starting it, how it goes, stopping it.
    fn build_api(self: &Arc<Self>, call: &Call) -> Result<Response> {
        match (call.method.as_str(), call.path.as_str()) {
            ("GET", "/api/build") => ok(&self.builds.view()),
            ("POST", "/api/build/stop") => ok(&self.builds.stop()),
            ("POST", "/api/build/plan") => {
                let body = call.json()?;
                let (plan, review_on, blocked) = {
                    let inner = self.inner.lock();
                    let (Some(ws), Some(review)) = (&inner.ws, &inner.review) else { return Err(err("WORKSPACE_NOT_OPEN", "No workspace is open.")) };
                    let plan = build::plan(ws, review, inner.opened, text(&body, "board"), text(&body, "box"))?;
                    (plan, inner.saved.agent_review, self.build_blocked(&inner))
                };
                let root = plan.root.clone();
                let mut out = self.builds.offer(plan);
                out["agents"] = json!(build::agents(&self.build_tools(), &root)); // asks the programs, so not under the lock
                out["review"] = json!(review_on);
                out["git"] = json!(in_git(&root));
                out["blocked"] = json!(blocked);
                ok(&out)
            }
            ("POST", "/api/build/start") => {
                if self.options.window_key.as_deref().is_some_and(|key| header_text(&call.headers, "x-jdc-window") != key) {
                    return Err(err("PERMISSION_DENIED", "Start builds in the Data Canvas window, not in a browser."));
                }
                let body = call.json()?;
                let plan = self.builds.take(text(&body, "plan"))?;
                // Read the folder itself, before and after: the watcher may be a moment behind.
                let before = code_revisions(&Workspace::open(&plan.root, Arc::new(|_| {}))?);
                {
                    let mut inner = self.inner.lock();
                    if inner.opened != plan.opened {
                        return Err(err("NOT_NOW", "Another folder is open now."));
                    }
                    if let Some(why) = self.build_blocked(&inner) {
                        return Err(err("NOT_NOW", why));
                    }
                    let inner = &mut *inner;
                    let (Some(ws), Some(review)) = (&mut inner.ws, &mut inner.review) else { return Err(err("WORKSPACE_NOT_OPEN", "No workspace is open.")) };
                    if inner.saved.agent_review {
                        review.begin(ws);
                    }
                }
                let (service, for_end, events) = (Arc::downgrade(self), plan.clone(), self.events.clone());
                let on_end = move |end: &build::End| {
                    let Some(service) = service.upgrade() else { return Value::Null };
                    let after = Workspace::open(&for_end.root, Arc::new(|_| {})).map_or_else(|_| before.clone(), |ws| code_revisions(&ws));
                    let mut inner = service.inner.lock();
                    if inner.opened != for_end.opened {
                        return Value::Null;
                    }
                    let inner = &mut *inner;
                    let (Some(ws), Some(review)) = (&mut inner.ws, &mut inner.review) else { return Value::Null };
                    build::settle(ws, review, inner.saved.agent_review, &for_end, (&before, &after), end)
                };
                let order = Order { agent: text(&body, "agent"), extra: text(&body, "extra"), project_settings: body["projectSettings"] == true };
                ok(&self.builds.start(&plan, &order, &self.build_tools(), Arc::new(move |e| events.emit(e)), on_end)?)
            }
            (method, path) => Err(err("NOT_FOUND", format!("No route {method} {path}"))),
        }
    }

    /// Why no build can start now.
    fn build_blocked(&self, inner: &Inner) -> Option<&'static str> {
        if self.builds.running() {
            Some("A build is running already. Wait for it, or stop it first.")
        } else if !inner.saved.agent_access {
            Some("Agent access is off, so the agent could not read this board. Turn it on in the Agents panel.")
        } else if inner.review.as_ref().is_some_and(|r| r.status() == Some("ready")) {
            Some("Changes are waiting in Review. Keep them, reject them or send them back first, so that the two do not mix.")
        } else {
            None
        }
    }

    /// Server-sent events: every change, as it happens.
    fn live_events(&self) -> Response {
        let events = stream::unfold((self.events.send.subscribe(), true), |(mut rx, first)| async move {
            if first {
                return Some((Ok::<_, Infallible>(Event::default().data(r#"{"type":"hello"}"#)), (rx, false)));
            }
            let line = match rx.recv().await {
                Ok(line) => line,
                // This page fell behind and missed events; make it load the list again.
                Err(broadcast::error::RecvError::Lagged(_)) => r#"{"type":"tree"}"#.into(),
                Err(broadcast::error::RecvError::Closed) => return None,
            };
            Some((Ok(Event::default().data(line)), (rx, false)))
        });
        let mut res = Sse::new(events).keep_alive(KeepAlive::new().interval(Duration::from_secs(25)).text("ping")).into_response();
        res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        res
    }

    /// A file of the built UI; unknown paths get the start page.
    fn page(&self, call: &Call) -> Response {
        let path = decode(call.path.trim_start_matches('/'));
        let found = (self.options.assets)(&path).filter(|_| !path.is_empty()).map(|b| (path.as_str(), b));
        let Some((name, bytes)) = found.or_else(|| (self.options.assets)("index.html").map(|b| ("index.html", b))) else {
            return respond(503, TEXT, "The J-D-C UI has not been built yet. Run `npm run build`.");
        };
        let mut res = respond(200, mime(name).unwrap_or("application/octet-stream"), bytes.into_owned());
        let headers = res.headers_mut();
        if name != "index.html" {
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"));
        }
        headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
        headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
        res
    }
}

/// Requests about the content of a workspace: the open one, or an agent's draft of it.
/// `summary` always describes the open one. `held`: this change goes to a draft.
fn workspace_api(ws: &mut Workspace, call: &Call, actor: &str, mut summary: Value, held: bool) -> Result<Response> {
    // The answer to a change. An agent learns from it that the change is held.
    let done = |status: u16, mut v: Value| {
        if held {
            v["review"] = json!(HELD);
        }
        Ok(json_response(status, &v))
    };
    let q = |name: &str| call.query(name);
    let if_revision = q("ifRevision");
    let force = q("force") == Some("1");
    match (call.method.as_str(), call.path.as_str()) {
        ("GET", "/api/workspace") => {
            summary["tree"] = json!(ws.tree());
            return ok(&summary);
        }
        (_, "/api/tree") => return ok(&ws.tree()),
        (_, "/api/problems") => return ok(&ws.problems()),
        (_, "/api/search") => return ok(&ws.search(q("q").unwrap_or(""), q("type"), q("limit").and_then(|l| l.parse().ok()).unwrap_or(50))),
        ("GET", "/api/items") => return ok(&ws.list_items(|k| q(k).map(String::from))),
        ("POST", "/api/items") => return done(201, ws.create_item(&call.json()?, actor)?),
        ("GET", "/api/file") => {
            let rel = q("path").unwrap_or("");
            return Ok(respond(200, mime(rel).unwrap_or("application/octet-stream"), ws.read_file_bytes(rel)?));
        }
        ("PUT", "/api/file") => {
            let body = call.json()?;
            let bytes = match body["base64"].as_str() {
                Some(b) => {
                    use base64::Engine;
                    base64::engine::general_purpose::STANDARD.decode(b).map_err(|_| err("INVALID_INPUT", "base64 is not valid."))?
                }
                None => plain(&body["content"]).into_bytes(),
            };
            return done(200, ws.write_file(text(&body, "path"), &bytes, actor, some_text(&body, "ifRevision"))?);
        }
        ("DELETE", "/api/file") => return done(200, ws.delete_item(q("path").unwrap_or(""), None, force, actor)?),
        ("POST", "/api/file/move") => {
            let body = call.json()?;
            return done(200, ws.move_path(text(&body, "from"), text(&body, "to"), actor)?);
        }
        ("POST", "/api/file/mkdir") => return done(200, ws.mkdir(text(&call.json()?, "path"))?),
        ("GET", "/api/graph") => {
            let depth = q("depth").and_then(|d| d.parse().ok()).filter(|d: &f64| d.is_finite()).unwrap_or(1.0);
            return ok(&ws.graph(q("focus"), depth, q("implicit") != Some("0"))?);
        }
        ("GET", "/api/traceability") => {
            let report = ws.traceability()?;
            return match q("format").unwrap_or("json") {
                "json" => ok(&report),
                "md" => Ok(respond(200, TEXT, trace::to_markdown(&report))),
                "csv" => Ok(respond(200, TEXT, trace::to_csv(&report))),
                other => Err(err("INVALID_INPUT", format!("format must be json, md or csv (got \"{other}\")."))),
            };
        }
        ("GET", "/api/code") if actor != "ui" => return Err(err("PERMISSION_DENIED", "Only the app's own scan reads all code at once. Use jdc pack.")),
        ("GET", "/api/code") => return ok(&ws.code_for_scan()),
        ("GET", "/api/pins") => return ok(&ws.pins(q("item"))?),
        ("POST", "/api/pins") => return done(200, ws.change_pins(&call.json()?, actor)?),
        ("GET", "/api/parts") => return ok(&ws.parts(q("path").unwrap_or(""))?),
        ("GET", "/api/impact") => return ok(&ws.impact(q("item").unwrap_or(""))?),
        ("GET", "/api/pack") => {
            let pack = ws.pack(q("item").unwrap_or(""), q("budget"), q("mode").unwrap_or("build"))?;
            return if q("format") == Some("md") { Ok(respond(200, TEXT, text(&pack, "text").to_string())) } else { ok(&pack) };
        }
        ("GET", "/api/timeline") => return ok(&ws.timeline(q("item"), q("limit").and_then(|l| l.parse().ok()).unwrap_or(timeline::DEFAULT_LIMIT))),
        ("GET", "/api/links") => return ok(&ws.all_links()),
        ("POST", "/api/links") => return done(201, ws.add_link(&call.json()?, actor)?),
        ("GET", "/api/trash") => return ok(&ws.list_trash()),
        ("POST", "/api/trash/restore") => return done(200, ws.restore_trash(text(&call.json()?, "name"), actor)?),
        _ => {}
    }
    if let ("DELETE", Some(id)) = (call.method.as_str(), call.path.strip_prefix("/api/links/")) {
        return done(200, ws.remove_link(&decode(id), actor)?);
    }
    if let Some(rest) = call.path.strip_prefix("/api/items/").filter(|r| !r.is_empty()) {
        // An id may hold "/" only in encoded form, so the last part is the action.
        let (id, action) = rest.rsplit_once('/').filter(|(id, a)| !id.is_empty() && matches!(*a, "patch" | "history" | "restore" | "links")).unwrap_or((rest, ""));
        let id = &decode(id);
        match (call.method.as_str(), action) {
            ("GET", "") => return ok(&ws.read_item(id)?),
            ("PUT", "") => return done(200, ws.update_item(id, &call.json()?, actor)?),
            ("DELETE", "") => return done(200, ws.delete_item(id, if_revision, force, actor)?),
            ("POST", "patch") => return done(200, ws.patch_item(id, &call.json()?, actor)?),
            ("GET", "links") => {
                let item = ws.read_item(id)?;
                return ok(&item["links"]);
            }
            ("GET", "history") => return ok(&match q("version") {
                Some(v) => ws.read_history(id, v)?,
                None => ws.history(id)?,
            }),
            ("POST", "restore") => return done(200, ws.restore_history(id, text(&call.json()?, "version"), actor)?),
            _ => {}
        }
    }
    Err(err("NOT_FOUND", format!("No route {} {}", call.method, call.path)))
}

// --------------------------------------------------------------- HTTP helpers

const TEXT: &str = "text/plain; charset=utf-8";

/// One request, read completely.
struct Call {
    method: Method,
    path: String,
    query: HashMap<String, String>,
    headers: HeaderMap,
    body: Bytes,
}

impl Call {
    /// A query parameter, None when missing or empty.
    fn query(&self, name: &str) -> Option<&str> {
        self.query.get(name).map(String::as_str).filter(|v| !v.is_empty())
    }

    fn json(&self) -> Result<Value> {
        if self.body.is_empty() {
            return Ok(json!({}));
        }
        serde_json::from_slice(&self.body).map_err(|_| err("INVALID_INPUT", "Request body must be JSON."))
    }
}

fn header_text<'a>(headers: &'a HeaderMap, name: &str) -> &'a str {
    headers.get(name).and_then(|v| v.to_str().ok()).unwrap_or("")
}

fn parse_query(query: &str) -> HashMap<String, String> {
    let part = |s: &str| decode(&s.replace('+', " "));
    query.split('&').filter(|p| !p.is_empty()).map(|p| p.split_once('=').unwrap_or((p, ""))).map(|(k, v)| (part(k), part(v))).collect()
}

fn respond(status: u16, content_type: &'static str, body: impl Into<Body>) -> Response {
    let mut res = Response::new(body.into());
    *res.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    res.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

fn json_response(status: u16, v: &impl serde::Serialize) -> Response {
    respond(status, "application/json; charset=utf-8", serde_json::to_string(v).expect("answers have only text keys"))
}

#[allow(clippy::unnecessary_wraps)] // so handlers can end with `ok(...)`
fn ok(v: &impl serde::Serialize) -> Result<Response> {
    Ok(json_response(200, v))
}

fn error_response(e: JdcError) -> Response {
    let fix = match e.code {
        "REVISION_CONFLICT" => Some("Read the item again (jdc item get), reapply your change, and pass the new rev."),
        "WORKSPACE_NOT_OPEN" => Some("Open a folder in the app, or run: jdc open <folder>."),
        "ACCESS_DISABLED" => Some("Ask the user to turn on agent access in the Agents panel of J-D-C."),
        "NOT_FOUND" => Some("List items with jdc item list or jdc search."),
        "BROKEN_REFERENCE" => Some("Remove the incoming links first, or pass --force."),
        "INVALID_INPUT" => Some("Check the schema with jdc schema get <type>."),
        _ => None,
    };
    let mut body = json!({ "code": e.code, "message": e.message });
    if let Some(fix) = fix {
        body["fix"] = json!(fix);
    }
    for (k, v) in e.extra {
        body[k] = v;
    }
    json_response(http_status(e.code), &json!({ "error": body }))
}

fn mime(name: &str) -> Option<&'static str> {
    Some(match ext_name(name).to_ascii_lowercase().as_str() {
        ".html" => "text/html; charset=utf-8",
        ".js" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".json" => "application/json; charset=utf-8",
        ".md" | ".txt" => TEXT,
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".ico" => "image/x-icon",
        ".woff2" => "font/woff2",
        ".pdf" => "application/pdf",
        _ => return None,
    })
}

/// Sub-folders of a folder, for the "open folder" dialog.
fn list_folder(path: Option<&str>) -> Result<Value> {
    let home = env::home_dir().unwrap_or_default();
    let dir = absolute(&path.map_or_else(|| home.clone(), PathBuf::from));
    let entries = fs::read_dir(&dir).map_err(|_| err("NOT_FOUND", format!("Cannot read {}", dir.display())))?;
    let mut dirs: Vec<String> = entries.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| !n.starts_with('.')).collect();
    dirs.sort_by(|a, b| compare(a, b));
    let roots: Vec<String> = if cfg!(windows) { ('C'..='J').map(|d| format!("{d}:\\")).collect() } else { vec!["/".into()] };
    Ok(json!({ "path": dir.to_string_lossy(), "parent": dir.parent().map(Path::to_string_lossy), "dirs": dirs, "isWorkspace": dir.join("jdc.json").exists() || dir.join("jdc").join("jdc.json").exists(), "home": home.to_string_lossy(), "roots": roots }))
}

async fn handle(State(service): State<Arc<Service>>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    if !service.host_allowed(&parts.headers) || !service.origin_allowed(&parts.headers) {
        return error_response(err("PERMISSION_DENIED", "Requests must come from this machine (127.0.0.1)."));
    }
    let Ok(body) = to_bytes(body, MAX_BODY).await else {
        return error_response(err("INVALID_INPUT", "Request body too large (25 MB max)."));
    };
    let call = Call { path: parts.uri.path().into(), query: parse_query(parts.uri.query().unwrap_or("")), method: parts.method, headers: parts.headers, body };
    // Files are read and written with ordinary blocking calls, off the network threads.
    let answer = tokio::task::spawn_blocking(move || {
        if call.path.starts_with("/api/") { service.api(&call).unwrap_or_else(error_response) } else { service.page(&call) }
    });
    answer.await.unwrap_or_else(|_| error_response(err("IO_ERROR", "Something went wrong inside J-D-C.")))
}
