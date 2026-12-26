//! Agent review: hold an agent's changes until the person keeps or rejects them.
//!
//! While review is on, everything an agent does goes to a draft: a second
//! `Workspace` in `.jdc/review/draft` that starts as a copy of the open one. The
//! agent's usual commands work on the draft and the real files do not move. The
//! proposal is how the draft differs from its base, so there is no list of edits
//! that could go out of step.
//!
//! In `.jdc/review`: `draft/` (what the agent sees), `base/` (text files as they
//! were when the draft got them), `state.json` and `decision.json` (the person's
//! last answer, for the agent). What the person keeps becomes one entry on the
//! timeline (`timeline.rs`). Files the agent has not touched follow the real
//! ones. A file both sides changed is merged by the app
//! (`src/review/pieces.mjs`), so the merge rules exist once.
//!
//! What it cannot do: stop a program that edits the real files directly. Agents
//! do that with code on purpose, so the review shows those edits beside the
//! canvas (`code_changes.rs`); `code/` holds what the person had changed before.

use crate::code_changes::{self, Cache, Start};
use crate::timeline::add_entry;
use crate::util::*;
use crate::workspace::{Emit, Workspace, is_item, item_type_of};
use indexmap::IndexSet;
use serde_json::{Map, Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// An agent that was silent for this long starts anew: what changed in the code before then is not its work.
const PAUSE: Duration = Duration::from_secs(4 * 3600);

/// Added to each answer to a held change, so an agent knows even if its AGENTS.md is older than this feature.
pub const HELD: &str = "Held for review: the person sees this change and decides. Your own jdc commands already show it. When everything is ready, run: jdc review submit --title \"...\" --why \"...\" --decisions \"...\" --risks \"...\" --wait";

pub struct Review {
    dir: PathBuf,
    emit: Emit,
    /// None while nothing is held. `state` is set exactly when this is.
    draft: Option<Workspace>,
    /// id, status, title, message, startedAt, updatedAt, from submit also why, decisions, risks and agent, and `base`: per file which version the draft started from.
    state: Value,
    decision: Value,
    /// How the code was when the agent started, None when that is not known.
    start: Option<Start>,
    /// Last request of an agent, None when it has not asked for anything since the last decision.
    heard: Option<Instant>,
    cache: Cache,
}

fn read_json(file: &Path) -> Value {
    fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn nothing_held(code: &'static str) -> JdcError {
    err(code, "Nothing is held for review.")
}

impl Review {
    /// Also picks up a proposal that was waiting when the app closed.
    pub fn load(live: &Workspace, emit: Emit) -> Result<Review> {
        let dir = live.root().join(".jdc").join("review");
        let mut review = Review { state: read_json(&dir.join("state.json")), decision: read_json(&dir.join("decision.json")), dir, emit, draft: None, start: None, heard: None, cache: Cache::default() };
        if review.state["base"].is_object() {
            review.open_draft(live)?;
            review.start = Start::load(&review.dir.join("code"), &review.state["code"]);
        } else {
            review.state = Value::Null;
        }
        Ok(review)
    }

    fn open_draft(&mut self, live: &Workspace) -> Result<()> {
        let root = live.own_folder(Path::new("review").join("draft"))?;
        // Nothing watches the draft: only this file and the agent's commands change it.
        let mut draft = Workspace::open(&root, Arc::new(|_| {}))?;
        draft.fallback_root = Some(live.root().to_path_buf());
        self.draft = Some(draft);
        Ok(())
    }

    fn save(&self) -> Result<()> {
        Ok(atomic_write(&self.dir.join("state.json"), &file_json(&self.state))?)
    }

    // ----------------------------------------------------------- the draft

    /// Call this for each request of an agent, before its answer. Agents look at the
    /// canvas first and change code after that, so the first look is the start.
    pub fn heard_agent(&mut self, live: &Workspace) {
        if self.heard.is_none_or(|at| at.elapsed() > PAUSE) {
            self.begin(live);
        }
        self.heard = Some(Instant::now());
    }

    /// An agent starts now: what is in the code already is not its work. While
    /// changes are held, the start stays where it was, because they are one proposal.
    pub fn begin(&mut self, live: &Workspace) {
        if self.draft.is_none() {
            self.start = Start::now(live, &mut self.cache);
            self.heard = Some(Instant::now());
        }
    }

    /// "working", "ready" or "sent_back", None while nothing is held.
    pub fn status(&self) -> Option<&str> {
        some_text(&self.state, "status")
    }

    /// What the person wrote when they sent the proposal back: the note, and what they did not want.
    pub fn sent_back_note(&self) -> Option<String> {
        if self.status() != Some("sent_back") {
            return None;
        }
        let rows = list(&self.decision, "rejected").iter().map(|r| format!("- {}{}", text(r, "label"), some_text(r, "note").map_or(String::new(), |n| format!(": {n}"))));
        let lines: Vec<String> = some_text(&self.decision, "note").map(String::from).into_iter().chain(rows).collect();
        Some(lines.join("\n")).filter(|t| !t.is_empty())
    }

    /// The workspace an agent's request works on.
    pub fn workspace_for<'a>(&'a mut self, live: &'a mut Workspace, write: bool) -> Result<&'a mut Workspace> {
        if self.draft.is_none() && write {
            if self.dir.exists() {
                fs::remove_dir_all(&self.dir)?;
            }
            self.state = json!({ "id": new_id("prop"), "status": "working", "title": null, "message": null, "startedAt": iso_now(), "updatedAt": iso_now(), "base": {} });
            self.open_draft(live)?;
            if let Some(start) = &self.start {
                self.state["code"] = start.save(&live.own_folder(Path::new("review").join("code"))?)?;
            }
            for rel in live.dirs() {
                self.draft.as_mut().expect("opened above").mkdir(rel)?;
            }
        }
        if self.draft.is_none() {
            return Ok(live);
        }
        self.sync(live)?;
        Ok(self.draft.as_mut().expect("checked above"))
    }

    /// Make the draft's copy of one file the same as the real one, or absent when that is gone.
    fn take(&mut self, live: &Workspace, rel: &str) -> Result<()> {
        let Some(draft) = &mut self.draft else { return Ok(()) };
        let base = self.state["base"].as_object_mut().expect("checked in load");
        let (target, base_file) = (join(draft.root(), rel), join(&self.dir.join("base"), rel));
        if !live.has(rel) {
            let _ = fs::remove_file(&target);
            let _ = fs::remove_file(&base_file);
            base.shift_remove(rel);
            draft.reload(rel);
            return Ok(());
        }
        // Each file is replaced in one step. A crash that left it missing or half
        // written would look as if the agent had deleted or changed it.
        if let Some(bytes) = live.bytes(rel) {
            replace_file(&target, |tmp| fs::write(tmp, bytes))?;
            replace_file(&base_file, |tmp| fs::write(tmp, bytes))?;
        } else {
            // Images and other large files: a link costs no space. Saves replace
            // files instead of writing into them, so the original stays as it is.
            let real = join(live.root(), rel);
            replace_file(&target, |tmp| fs::hard_link(&real, tmp).or_else(|_| fs::copy(&real, tmp).map(drop)))?;
        }
        draft.reload(rel);
        let (id, title) = live.id_and_title(rel);
        base.insert(rel.into(), json!({ "rev": live.rev(rel), "draft": draft.rev(rel), "id": id, "title": title }));
        Ok(())
    }

    /// Bring files that the agent has not touched up to date with the real ones.
    fn sync(&mut self, live: &Workspace) -> Result<()> {
        let Some(draft) = &self.draft else { return Ok(()) };
        let base = self.state["base"].as_object().expect("checked in load");
        let all: IndexSet<&str> = base.keys().map(String::as_str).chain(live.files()).collect();
        let mut stale: Vec<String> = Vec::new();
        for rel in all {
            let from = base.get(rel);
            let (now, mine) = (live.rev(rel), draft.rev(rel));
            if from.and_then(|f| some_text(f, "rev")) != now && (mine == from.and_then(|f| some_text(f, "draft")) || mine == now) {
                stale.push(rel.into());
            }
        }
        if stale.is_empty() {
            return Ok(());
        }
        // Gone files first: a moved file's id must be free before its new path is read.
        stale.sort_by_key(|rel| live.has(rel));
        for rel in &stale {
            self.take(live, rel)?;
        }
        self.save()
    }

    /// After an agent's write: remember it and tell the UI.
    pub fn touched(&mut self) -> Result<()> {
        self.state["updatedAt"] = json!(iso_now());
        if self.state["status"] == "sent_back" {
            self.state["status"] = json!("working");
        }
        self.save()?;
        (self.emit)(json!({ "type": "review" }));
        Ok(())
    }

    // -------------------------------------------------------- the proposal

    /// Files that differ from their base. `draftRev` and `liveRev` are null when there is no such file.
    fn changes(&self, live: &Workspace) -> Vec<Value> {
        let Some(draft) = &self.draft else { return Vec::new() };
        let base = self.state["base"].as_object().expect("checked in load");
        let row = |rel: &str, change: &str, from: Option<&str>| {
            let (id, title) = if draft.has(rel) { (draft.id_and_title(rel).0, draft.title_for_person(rel)) } else { (some_text(&base[rel], "id"), text(&base[rel], "title").to_string()) };
            json!({ "path": rel, "from": from, "change": change, "type": item_type_of(rel), "id": id, "title": title, "draftRev": draft.rev(rel), "liveRev": live.rev(from.unwrap_or(rel)) })
        };
        let mut gone: Vec<&String> = base.keys().filter(|rel| !draft.has(rel)).collect();
        let mut out = Vec::new();
        for rel in draft.files() {
            if let Some(from) = base.get(rel) {
                if some_text(from, "draft") != draft.rev(rel) {
                    out.push(row(rel, "modified", None));
                }
                continue;
            }
            // The same item under another path was moved. Items without an id of their own are recognised by content.
            let id = draft.id_and_title(rel).0.filter(|id| !id.starts_with("path:"));
            let same = |g: &&String| match id {
                Some(id) => base[*g]["id"] == id,
                None => some_text(&base[*g], "draft") == draft.rev(rel),
            };
            out.push(match gone.iter().position(same) {
                Some(at) => row(rel, "moved", Some(gone.remove(at))),
                None => row(rel, "added", None),
            });
        }
        out.extend(gone.into_iter().map(|rel| row(rel, "deleted", None)));
        out.sort_by(|a, b| compare(text(a, "path"), text(b, "path")));
        out
    }

    /// The proposal and the last decision. `full` adds the base, draft and live text of each file for the review screen, and the code that changed.
    pub fn describe(&mut self, live: &Workspace, full: bool) -> Result<Map<String, Value>> {
        self.sync(live)?;
        let mut changes = self.changes(live);
        if let Some(draft) = self.draft.as_ref().filter(|_| full) {
            let shown = |ws: &Workspace, rel: &str| ws.text(rel).map(String::from);
            for c in &mut changes {
                let path = text(c, "path").to_string();
                let old = some_text(c, "from").unwrap_or(&path).to_string();
                let base = self.state["base"].get(&old).and_then(|_| fs::read(join(&self.dir.join("base"), &old)).ok());
                let (mine, now) = (shown(draft, &path), shown(live, &old));
                c["binary"] = json!((!c["draftRev"].is_null() && mine.is_none()) || (!c["liveRev"].is_null() && now.is_none()));
                c["base"] = json!(base.map(|b| String::from_utf8_lossy(&b).into_owned()));
                c["draft"] = json!(mine);
                c["live"] = json!(now);
            }
        }
        // The app's own scan writes no code.
        let code = match &self.draft {
            Some(draft) if full && !changes.is_empty() && self.state["by"] != "scan" => code_changes::describe(live, draft, self.start.as_ref(), &mut self.cache),
            _ => Value::Null,
        };
        let proposal = if changes.is_empty() {
            Value::Null
        } else {
            let mut state = self.state.as_object().expect("a draft has a state").clone();
            state.shift_remove("base");
            state.shift_remove("code");
            state.insert("changes".into(), json!(changes));
            if full {
                state.insert("code".into(), code);
            }
            Value::Object(state)
        };
        Ok(Map::from_iter([("proposal".into(), proposal), ("decision".into(), self.decision.clone())]))
    }

    /// The agent says it is done, what the proposal is about and why. A second submit keeps what it does not repeat.
    pub fn submit(&mut self, live: &Workspace, body: &Value) -> Result<Map<String, Value>> {
        self.sync(live)?;
        if self.changes(live).is_empty() {
            return Err(nothing_held("INVALID_INPUT"));
        }
        self.state["status"] = json!("ready");
        for key in ["title", "message", "why", "decisions", "risks", "agent"] {
            if let Some(v) = some_text(body, key) {
                self.state[key] = json!(v);
            }
        }
        self.state["updatedAt"] = json!(iso_now());
        self.save()?;
        (self.emit)(json!({ "type": "review", "status": "ready" }));
        self.describe(live, false)
    }

    /// Put a draft that the app made itself (the code scan, src/scan/) into review:
    /// `{ title, message, files: [{ path, content, ifRevision? }], pins: [{ item, add?, check? }] }`.
    /// A file with `ifRevision` replaces that version; without it, the file must be
    /// new. It is all or nothing, and never mixes with changes already waiting.
    pub fn propose(&mut self, live: &mut Workspace, body: &Value) -> Result<Map<String, Value>> {
        self.sync(live)?;
        if !self.changes(live).is_empty() {
            return Err(err("ALREADY_EXISTS", "Other changes are waiting for review. Keep or reject those first."));
        }
        for f in list(body, "files") {
            let path = text(f, "path");
            if !is_item(item_type_of(path)) {
                return Err(err("INVALID_INPUT", format!("\"{path}\" is not a document, board or ERD.")));
            }
            if some_text(f, "ifRevision").is_none() && live.has(path) {
                return Err(err("ALREADY_EXISTS", format!("\"{path}\" already exists.")));
            }
        }
        let done = self.fill_proposal(live, body);
        if done.is_err() {
            self.draft = None;
            self.state = Value::Null;
            fs::remove_dir_all(&self.dir)?;
            if !self.decision.is_null() {
                atomic_write(&self.dir.join("decision.json"), &file_json(&self.decision))?;
            }
        }
        done
    }

    fn fill_proposal(&mut self, live: &mut Workspace, body: &Value) -> Result<Map<String, Value>> {
        let draft = self.workspace_for(live, true)?;
        for f in list(body, "files") {
            draft.write_raw(text(f, "path"), text(f, "content").as_bytes(), "scan", some_text(f, "ifRevision"))?;
        }
        for p in list(body, "pins") {
            draft.change_pins(p, "scan")?;
        }
        self.state["by"] = json!("scan");
        self.submit(live, body)
    }

    // -------------------------------------------------------- the decision

    fn record(&mut self, action: &str, title: &Value, body: &Value) -> Result<()> {
        self.decision = json!({ "action": action, "at": iso_now(), "title": title, "note": some_text(body, "note"), "kept": list(body, "kept"), "rejected": list(body, "rejected") });
        Ok(atomic_write(&self.dir.join("decision.json"), &file_json(&self.decision))?)
    }

    /// Return the whole proposal to the agent with a note. Nothing is written to the workspace.
    pub fn send_back(&mut self, live: &Workspace, body: &Value) -> Result<Map<String, Value>> {
        if self.changes(live).is_empty() {
            return Err(nothing_held("NOT_FOUND"));
        }
        self.state["status"] = json!("sent_back");
        self.record("sent_back", &self.state["title"].clone(), body)?;
        self.save()?;
        (self.emit)(json!({ "type": "review" }));
        self.describe(live, false)
    }

    /// Finish the listed files: write what the person kept, drop the rest.
    /// Each file: `{ path, draftRev, liveRev, move?, take, content?, kept? }`. The two
    /// revisions are what the person looked at; if either changed since, nothing
    /// at all is written. `take` is "content" (write `content`), "draft" (the
    /// agent's file as it is), "delete" or "none"; `move` moves the real file
    /// too. `kept` holds sentences about what was kept, for the timeline. Files
    /// not listed keep waiting.
    pub fn decide(&mut self, live: &mut Workspace, body: &Value) -> Result<Map<String, Value>> {
        self.sync(live)?;
        let changes = self.changes(live);
        let mut plan = Vec::new();
        for f in list(body, "files") {
            let path = text(f, "path");
            let c = changes.iter().find(|c| text(c, "path") == path && c["draftRev"] == f["draftRev"] && c["liveRev"] == f["liveRev"]);
            let c = c.ok_or_else(|| err("REVISION_CONFLICT", format!("\"{path}\" changed while you were reviewing it. Nothing was written; look at it again.")).with("path", path))?;
            let take = text(f, "take");
            if !matches!(take, "content" | "draft" | "delete" | "none") {
                return Err(err("INVALID_INPUT", format!("take must be content, draft, delete or none (got \"{}\").", plain(&f["take"]))));
            }
            if f["move"] == true && live.has(path) {
                return Err(err("ALREADY_EXISTS", format!("\"{path}\" already exists.")));
            }
            plan.push((path, c, some_text(c, "from"), some_text(c, "liveRev"), take, f));
        }
        if plan.is_empty() {
            return Err(err("INVALID_INPUT", "files must list at least one held file."));
        }
        let mut kept = Vec::new();
        for (path, c, from, live_rev, take, f) in plan {
            let mut target = from.unwrap_or(path);
            if f["move"] == true && from.is_some() {
                live.move_path(target, path, "review")?;
                target = path;
            }
            // Large and binary files have no content revision to check against.
            let if_revision = live_rev.filter(|_| live.bytes(target).is_some());
            match take {
                "content" => drop(live.write_raw(target, text(f, "content").as_bytes(), "review", if_revision)?),
                "draft" => {
                    if let Some(draft) = self.draft.as_ref().filter(|d| d.has(path)) {
                        live.write_raw(target, &fs::read(join(draft.root(), path))?, "review", if_revision)?;
                    }
                }
                "delete" if live.has(target) => drop(live.delete_item(target, None, true, "review")?),
                _ => {}
            }
            let moved = f["move"] == true && from.is_some();
            if take != "none" || moved {
                let change = if from.is_some() && !moved { "modified" } else { text(c, "change") };
                kept.push(json!({ "type": c["type"], "id": c["id"], "title": c["title"], "change": change, "path": target, "from": from, "kept": f["kept"] }));
            }
            if let Some(from) = from {
                self.take(live, from)?;
            }
            self.take(live, path)?;
        }
        let title = self.state["title"].clone();
        let entry = json!({ "title": title, "message": self.state["message"], "why": self.state["why"], "decisions": self.state["decisions"], "risks": self.state["risks"], "by": self.state["agent"], "changes": kept, "rejected": body["rejected"] });
        if self.changes(live).is_empty() {
            self.draft = None;
            self.state = Value::Null;
            fs::remove_dir_all(&self.dir)?;
            // The person has seen the code as it is now. What the agent does next counts from here.
            (self.start, self.heard) = (None, None);
            self.record("finished", &title, body)?;
        } else {
            self.record("finished", &title, body)?;
            self.save()?;
        }
        (self.emit)(json!({ "type": "review" }));
        let written = if list(&entry, "changes").is_empty() {
            Value::Null
        } else {
            add_entry(live, "review", &entry).map_err(|e| err("IO_ERROR", format!("The changes were applied, but not written to the timeline: {}", e.message)))?
        };
        let mut answer = self.describe(live, false)?;
        answer.insert("entry".into(), written);
        Ok(answer)
    }
}
