//! The service without a window, for tests and benchmarks.
//!
//!   jdc-server [workspace-folder] [--init] [--port 4848] [--state-dir D] [--dist D]
//!
//! `--dist` is the folder with the built UI. Runs until it is stopped.

use jdc_core::server::{Options, Service};
use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

static DIST: OnceLock<PathBuf> = OnceLock::new();

fn asset(path: &str) -> Option<Cow<'static, [u8]>> {
    let safe = !path.split(['/', '\\']).any(|p| p == "..");
    std::fs::read(DIST.get().filter(|_| safe)?.join(path)).ok().map(Cow::Owned)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let (mut folder, mut init, mut port, mut state_dir) = (None, false, 4848, PathBuf::from(".jdc-local"));
    while let Some(a) = args.next() {
        let mut value = || args.next().ok_or(format!("{a} needs a value"));
        match a.as_str() {
            "--init" => init = true,
            "--port" => port = value()?.parse()?,
            "--state-dir" => state_dir = value()?.into(),
            "--dist" => drop(DIST.set(value()?.into())),
            _ => folder = Some(a),
        }
    }
    let cli = std::env::current_exe()?.with_file_name(format!("jdc{}", std::env::consts::EXE_SUFFIX));
    let service = Service::start(Options { port, assets: asset, state_dir, cli, window: None }).await?;
    if let Some(f) = folder {
        service.open_workspace(Path::new(&f), init, None).map_err(|e| e.message)?;
    }
    println!("J-D-C running at {}", service.url());
    println!("Press Ctrl+C to stop.");
    std::future::pending().await
}
