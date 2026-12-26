//! The service without a window: the browser version, started by `start.sh`
//! and `start.bat`, and what the tests run.
//!
//!   jdc-server [workspace-folder] [--init] [--name N] [--port 4848] [--no-open]
//!              [--dist D] [--state-dir D]
//!
//! Without a folder it opens JDC_WORKSPACE, or the one that was open last time.
//! `--init` makes the folder a workspace. `--no-open` (or JDC_NO_OPEN) does not
//! open a browser. `--dist` is the folder with the built UI. `--state-dir` (or
//! JDC_STATE_DIR) keeps the recent folders and switches; default `.jdc-local`.
//! JDC_PORT sets the port too. Runs until it is stopped.

use jdc_core::server::{Options, Service};
use jdc_core::util::runtime_dir;
use std::borrow::Cow;
use std::env;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::sync::OnceLock;

static DIST: OnceLock<PathBuf> = OnceLock::new();

fn asset(path: &str) -> Option<Cow<'static, [u8]>> {
    let safe = !path.split(['/', '\\']).any(|p| p == "..");
    std::fs::read(DIST.get().filter(|_| safe)?.join(path)).ok().map(Cow::Owned)
}

/// An environment variable that is set and not empty.
fn setting(name: &str) -> Option<String> {
    env::var(name).ok().filter(|v| !v.is_empty())
}

#[tokio::main]
async fn main() -> ExitCode {
    if let Err(e) = run().await {
        eprintln!("{e}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let (mut folder, mut name, mut state_dir) = (None, None, None);
    let (mut init, mut browser) = (false, setting("JDC_NO_OPEN").is_none());
    let mut port: u16 = setting("JDC_PORT").map_or(Ok(4848), |p| p.parse()).map_err(|_| "JDC_PORT must be a port number")?;
    let mut args = env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned());
    while let Some(a) = args.next() {
        let mut value = || args.next().ok_or(format!("{a} needs a value"));
        match a.as_str() {
            "--init" => init = true,
            "--no-open" => browser = false,
            "--name" => name = Some(value()?),
            "--port" => port = value()?.parse().map_err(|_| "--port needs a port number")?,
            "--state-dir" => state_dir = Some(PathBuf::from(value()?)),
            "--dist" => drop(DIST.set(value()?.into())),
            "--rebuild" => {} // for the start scripts, which pass on everything they get
            _ if a.starts_with("--") => return Err(format!("There is no option {a}.").into()),
            _ => folder = Some(a),
        }
    }
    let state_dir = setting("JDC_STATE_DIR").map(PathBuf::from).or(state_dir).unwrap_or_else(|| ".jdc-local".into());
    let cli = env::current_exe()?.with_file_name(format!("jdc{}", env::consts::EXE_SUFFIX));
    let service = Service::start(Options { port, assets: asset, state_dir, cli, window: None, window_key: None }).await.map_err(|e| format!("Could not start on port {port}: {e}"))?;
    if let Some(f) = folder.or_else(|| setting("JDC_WORKSPACE")).or_else(|| service.last_workspace())
        && let Err(e) = service.open_workspace(Path::new(&f), init, name.as_deref())
    {
        eprintln!("Could not open workspace {f}: {}", e.message);
    }
    println!("J-D-C {} running at {}", env!("CARGO_PKG_VERSION"), service.url());
    match service.current_root() {
        Some(root) => println!("Workspace: {}", root.display()),
        None => println!("No workspace open yet; choose one in the app."),
    }
    println!("Agent CLI: {} status    (runtime file: {})", service.cli_command(), runtime_dir().join("runtime.json").display());
    println!("Press Ctrl+C to stop.");
    if browser {
        open_browser(&service.url());
    }
    stopped().await;
    service.stop();
    Ok(())
}

/// Show the app in the person's browser. When that fails, the address is on the screen.
fn open_browser(url: &str) {
    let mut command = if cfg!(windows) {
        let mut c = Command::new("cmd");
        c.args(["/c", "start", "", url]);
        c
    } else {
        let mut c = Command::new(if cfg!(target_os = "macos") { "open" } else { "xdg-open" });
        c.arg(url);
        c
    };
    let _ = command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
}

/// Wait for Ctrl+C, a request to stop, or the terminal window closing.
async fn stopped() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let (Ok(mut term), Ok(mut hup)) = (signal(SignalKind::terminate()), signal(SignalKind::hangup())) else { return std::future::pending().await };
        tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {}, _ = hup.recv() => {} }
    }
    #[cfg(windows)]
    {
        use tokio::signal::windows::{ctrl_break, ctrl_close};
        let (Ok(mut broke), Ok(mut closed)) = (ctrl_break(), ctrl_close()) else { return std::future::pending().await };
        tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = broke.recv() => {}, _ = closed.recv() => {} }
    }
}
