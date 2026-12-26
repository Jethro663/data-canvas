//! Requests to the running app, for the two ways an agent reaches it: the `jdc`
//! commands (`bin/jdc.rs`) and the MCP server (`mcp.rs`).

use crate::util::{encode, runtime_dir, text};
use serde_json::{Value, json};
use std::cell::OnceCell;
use std::io::Read;

/// Why a command stopped: the JSON to print and the exit code.
pub struct Stop(pub Value, pub u8);
pub type Result<T> = std::result::Result<T, Stop>;

pub fn error(code: &str, message: impl Into<String>) -> Stop {
    Stop(json!({ "error": { "code": code, "message": message.into() } }), 1)
}

pub fn invalid(message: impl Into<String>) -> Stop {
    error("INVALID_INPUT", message)
}

fn closed(message: String) -> Stop {
    Stop(error("APP_UNAVAILABLE", message).0, 2)
}

/// The running app. Where it is gets read once, at the first request.
#[derive(Default)]
pub struct App(OnceCell<Value>);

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
    pub fn raw(&self, method: &str, route: &str, body: Option<&Value>) -> Result<String> {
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

    pub fn call(&self, method: &str, route: &str, body: Option<&Value>) -> Result<Value> {
        serde_json::from_str(&self.raw(method, route, body)?).map_err(|e| error("IO_ERROR", format!("The app gave an answer that is not JSON: {e}")))
    }

    pub fn get(&self, route: &str) -> Result<Value> {
        self.call("GET", route, None)
    }

    pub fn post(&self, route: &str, body: &Value) -> Result<Value> {
        self.call("POST", route, Some(body))
    }
}

/// `?a=1&b=2` from the options that have a value.
pub fn query(pairs: &[(&str, Option<&str>)]) -> String {
    let given: Vec<String> = pairs.iter().filter_map(|(k, v)| v.map(|v| format!("{k}={}", encode(v)))).collect();
    if given.is_empty() { String::new() } else { format!("?{}", given.join("&")) }
}
