//! Data Canvas desktop app.
//!
//! One program with the service (`jdc-core`) and the built UI inside. It shows
//! the UI in a window drawn by the browser engine the system already has:
//! WebView2 on Windows, WebKit on macOS and Linux. The page is loaded from the
//! service over 127.0.0.1, exactly as in a browser, so the UI has one way to
//! reach data and no access to Tauri's own commands.
//!
//! The UI draws the title bar too (src/shell/WindowBar.tsx), so the window has
//! none of its own. On macOS the system's round buttons stay, on top of the UI.
//!
//! Usage:  data-canvas [workspace-folder]
//!
//! App data (recent folders, window size, the `jdc` command) lives in the
//! user's config folder. JDC_DESKTOP_DATA moves it (used by smoke.mjs).

// Without this, Windows opens a console next to the window.
#![cfg_attr(windows, windows_subsystem = "windows")]

use jdc_core::server::{Options, Service, WindowRequest};
use serde_json::{Value, json};
use std::borrow::Cow;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::webview::{DownloadEvent, NewWindowResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WindowEvent};

type AnyResult<T> = Result<T, Box<dyn std::error::Error>>;

static APP: OnceLock<AppHandle> = OnceLock::new();
static SERVICE: OnceLock<Arc<Service>> = OnceLock::new();
/// When the UI was asked to close and has not answered yet.
static CLOSE_ASKED: Mutex<Option<Instant>> = Mutex::new(None);

fn main() {
    // WebKit's usual way to draw shows an empty window with NVIDIA's own Linux
    // driver. Without a graphics card it only costs memory and time (measured:
    // 180 MB, 0.2 s). WebKit has a simpler way for both.
    let simple_drawing = cfg!(target_os = "linux") && (Path::new("/proc/driver/nvidia").exists() || !Path::new("/dev/dri").exists());
    if simple_drawing && std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        // SAFETY: nothing else runs yet, so nobody reads the environment meanwhile.
        unsafe { std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1") };
    }
    let app = tauri::Builder::default()
        // First, so a second launch stops before it starts anything.
        .plugin(tauri_plugin_single_instance::init(|_, args, cwd| second_launch(&args, Path::new(&cwd))))
        .setup(|app| setup(app.handle()))
        .build(tauri::generate_context!());
    let app = match app {
        Ok(app) => app,
        Err(e) => {
            eprintln!("Data Canvas could not start: {e}");
            rfd::MessageDialog::new().set_level(rfd::MessageLevel::Error).set_title("Data Canvas could not start").set_description(e.to_string()).show();
            std::process::exit(1);
        }
    };
    app.run(|_, event| {
        if let (RunEvent::Exit, Some(service)) = (event, SERVICE.get()) {
            service.stop();
        }
    });
}

fn setup(app: &AppHandle) -> AnyResult<()> {
    let _ = APP.set(app.clone());
    let data = match std::env::var_os("JDC_DESKTOP_DATA") {
        Some(dir) => PathBuf::from(dir),
        None => app.path().config_dir()?.join("data-canvas"),
    };
    fs::create_dir_all(&data)?;
    // Only this window gets the key, so no other program can start a build through the service.
    let key = jdc_core::util::new_token();
    let options = Options { port: 4848, assets, cli: install_cli(&data)?, state_dir: data.clone(), window: Some(Box::new(window_request)), window_key: Some(key.clone()) };
    let service = tauri::async_runtime::block_on(Service::start(options))?;
    let _ = SERVICE.set(service.clone());

    let folder = folder_from(std::env::args().skip(1), &std::env::current_dir().unwrap_or_default());
    let folder = folder.or_else(|| service.last_workspace().map(PathBuf::from).filter(|f| f.is_dir()));
    if let Some(folder) = folder {
        service.open_in_background(folder); // the files are read while the window starts
    }
    create_window(app, &service.url(), data.join("window.json"), &key)?;
    #[cfg(target_os = "macos")]
    app.set_menu(mac_menu(app)?)?;
    #[cfg(unix)]
    {
        // Logging out or `kill` ends the app properly instead of leaving a stale runtime file.
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            use tokio::signal::unix::{SignalKind, signal};
            let (Ok(mut term), Ok(mut int)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else { return };
            tokio::select! { _ = term.recv() => {}, _ = int.recv() => {} }
            app.exit(0);
        });
    }
    Ok(())
}

/// The built UI, which `tauri build` puts inside this program.
fn assets(path: &str) -> Option<Cow<'static, [u8]>> {
    APP.get()?.asset_resolver().get(path.to_string()).map(|a| Cow::Owned(a.bytes))
}

/// Copy the `jdc` command to the app data folder and return its path there.
/// AGENTS.md files name this path, so it must stay the same after updates and
/// for an AppImage, which runs from a different folder each time.
fn install_cli(data: &Path) -> std::io::Result<PathBuf> {
    let name = format!("jdc{}", std::env::consts::EXE_SUFFIX);
    let bundled = fs::read(std::env::current_exe()?.with_file_name(&name))?;
    let target = data.join("bin").join(name);
    if fs::read(&target).ok().as_ref() != Some(&bundled) {
        fs::create_dir_all(data.join("bin"))?;
        let new = target.with_extension("new");
        fs::write(&new, bundled)?;
        #[cfg(unix)]
        fs::set_permissions(&new, std::os::unix::fs::PermissionsExt::from_mode(0o755))?;
        // Windows cannot replace a program that is running now. The next start will.
        if let Err(e) = fs::rename(&new, &target) {
            let _ = fs::remove_file(new);
            if !target.exists() {
                return Err(e);
            }
        }
    }
    Ok(target)
}

/// First argument that is an existing folder.
fn folder_from(args: impl Iterator<Item = String>, cwd: &Path) -> Option<PathBuf> {
    args.filter(|a| !a.starts_with('-')).map(|a| cwd.join(a)).find(|p| p.is_dir())
}

/// The app was started again: show this window. The UI asks before it changes folder.
fn second_launch(args: &[String], cwd: &Path) {
    let Some(window) = window() else { return };
    let _ = window.unminimize();
    let _ = window.set_focus();
    let (Some(service), Some(folder)) = (SERVICE.get(), folder_from(args.iter().skip(1).cloned(), cwd)) else { return };
    let folder = jdc_core::util::absolute(&folder);
    if service.current_root().as_ref() != Some(&folder) {
        service.emit(json!({ "type": "open-request", "path": folder.to_string_lossy() }));
    }
}

fn window() -> Option<WebviewWindow> {
    APP.get()?.get_webview_window("main")
}

fn create_window(app: &AppHandle, url: &str, state_file: PathBuf, key: &str) -> AnyResult<()> {
    let saved: Value = fs::read(&state_file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let size = |key: &str, least: f64, usual: f64| saved[key].as_f64().filter(|v| *v >= least).unwrap_or(usual);
    let home: Url = url.parse()?;
    let own_origin = home.origin();
    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(home))
        .title("Data Canvas")
        .inner_size(size("width", 640.0, 1280.0), size("height", 480.0, 800.0))
        .min_inner_size(640.0, 480.0)
        .maximized(saved["maximized"] == true)
        .background_color(tauri::window::Color(30, 30, 30, 255))
        // Tauri's own file-drop handling would swallow the UI's drag and drop.
        .disable_drag_drop_handler()
        // This window only shows J-D-C. Web links open in the normal browser.
        .on_navigation(move |url| {
            let own = url.origin() == own_origin || matches!(url.scheme(), "blob" | "data" | "about");
            if !own {
                open_outside(url);
            }
            own
        })
        .on_new_window(|url, _| {
            open_outside(&url);
            NewWindowResponse::Deny
        })
        .on_download(|_, event| {
            if let (DownloadEvent::Finished { path, success, .. }, Some(service)) = (&event, SERVICE.get()) {
                service.emit(json!({ "type": "download", "path": path.as_ref().map(|p| p.to_string_lossy()), "ok": success }));
            }
            true
        })
        // Tells the UI, before it starts, that it has to draw a title bar, and for which system, and the key for builds.
        .initialization_script(format!("window.jdcWindow = {:?}; window.jdcKey = {key:?}", jdc_core::util::PLATFORM));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    // The round buttons sit in the middle of the UI's bar, which is 42 high (.app in src/index.css).
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true).traffic_light_position(tauri::LogicalPosition::new(14.0, 21.0));
    let window = builder.build()?;
    let win = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::Resized(_) = event {
            tell_state(&win, false);
        }
        if let WindowEvent::CloseRequested { api, .. } = event {
            save_window(&win, &state_file);
            // The UI knows what is unsaved, so it decides. If it does not
            // answer for two seconds, closing again closes without it.
            let mut asked = CLOSE_ASKED.lock().unwrap();
            if asked.is_some_and(|at| at.elapsed() > Duration::from_secs(2)) {
                return;
            }
            api.prevent_close();
            asked.get_or_insert_with(Instant::now);
            SERVICE.get().unwrap().emit(json!({ "type": "close-request" }));
        }
    });
    Ok(())
}

/// The UI's side of closing and zooming, from POST /api/window.
fn window_request(request: WindowRequest) {
    let Some(window) = window() else { return };
    let _ = match request {
        WindowRequest::Close => window.destroy(),
        WindowRequest::Zoom(factor) => window.set_zoom(factor),
        WindowRequest::Asking => {
            *CLOSE_ASKED.lock().unwrap() = None;
            Ok(())
        }
        WindowRequest::AskClose => window.close(),
        WindowRequest::Minimize => window.minimize(),
        WindowRequest::Maximize => window.is_maximized().and_then(|m| if m { window.unmaximize() } else { window.maximize() }),
        WindowRequest::Drag => drag(window),
        WindowRequest::Tell => {
            tell_state(&window, true);
            Ok(())
        }
    };
}

/// Hand the window to the system, which moves it until the mouse button is up.
fn drag(window: WebviewWindow) -> tauri::Result<()> {
    // The request takes a moment. If the button is up by now, Linux would
    // glue the window to the mouse until the next click.
    #[cfg(target_os = "linux")]
    return window.clone().run_on_main_thread(move || {
        use gtk::prelude::*;
        let held = || {
            let inner = window.gtk_window().ok()?.window()?;
            let mouse = inner.display().default_seat()?.pointer()?;
            Some(inner.device_position(&mouse).3.contains(gtk::gdk::ModifierType::BUTTON1_MASK))
        };
        if held() == Some(true) {
            let _ = window.start_dragging();
        }
    });
    #[cfg(not(target_os = "linux"))]
    window.start_dragging()
}

/// Tell the UI whether the window is maximized or full screen, when that changed or with `always`.
fn tell_state(window: &WebviewWindow, always: bool) {
    static LAST: Mutex<Option<(bool, bool)>> = Mutex::new(None);
    let now = (window.is_maximized().unwrap_or(false), window.is_fullscreen().unwrap_or(false));
    let changed = LAST.lock().unwrap().replace(now) != Some(now);
    if let (true, Some(service)) = (changed || always, SERVICE.get()) {
        service.emit(json!({ "type": "window", "maximized": now.0, "fullscreen": now.1 }));
    }
}

/// Remember the size for the next start. The size of a maximized window is not worth keeping.
fn save_window(window: &WebviewWindow, file: &Path) {
    let mut saved: Value = fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(json!({}));
    let maximized = window.is_maximized().unwrap_or(false);
    saved["maximized"] = json!(maximized);
    if let (false, Ok(size), Ok(scale)) = (maximized, window.inner_size(), window.scale_factor()) {
        let size = size.to_logical::<f64>(scale);
        saved["width"] = json!(size.width);
        saved["height"] = json!(size.height);
    }
    let _ = fs::write(file, saved.to_string());
}

fn open_outside(url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = open::that_detached(url.as_str());
    }
}

/// macOS needs a menu for its editing keys to work. Quit goes through the
/// window's close button, so unsaved work is never dropped. There is no Close
/// item: Cmd+W closes a tab in the UI.
#[cfg(target_os = "macos")]
fn mac_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
    app.on_menu_event(|_, event| {
        if event.id() == "quit"
            && let Some(window) = window()
        {
            let _ = window.close();
        }
    });
    let quit = MenuItemBuilder::with_id("quit", "Quit Data Canvas").accelerator("Cmd+Q").build(app)?;
    let main = SubmenuBuilder::new(app, "Data Canvas").about(None).separator().hide().hide_others().show_all().separator().item(&quit).build()?;
    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().fullscreen().build()?;
    MenuBuilder::new(app).items(&[&main, &edit, &window]).build()
}
