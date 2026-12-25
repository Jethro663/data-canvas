/**
 * J-D-C desktop shell (Electron).
 *
 * Opens the same app that start.sh serves, but in its own window and without
 * needing Node.js or a browser. It imports the normal service
 * (server/main.mjs) into this process and points one window at it. There is no
 * second code path for data: UI, API, tokens and files work as in the browser.
 *
 * Usage:  data-canvas [workspace-folder]
 *
 * What this file adds:
 *   - App state (recent folders, window size) lives in the user's app-data
 *     folder, because an installed app cannot write next to itself.
 *   - A `jdc` command for coding agents, written to <app data>/bin on every
 *     start. It runs the CLI with the runtime inside this app, so agents do not
 *     need Node.js either. The path stays the same across updates, which
 *     matters because it is written into each workspace's AGENTS.md.
 *   - One running copy: starting the app again shows the open window.
 *   - Web links open in the normal browser; the window only shows J-D-C.
 */
import { app, BrowserWindow, Menu, dialog, session, shell } from "electron";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cmdScript, shellScript } from "./cli-wrapper.mjs";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// JDC_DESKTOP_DATA moves all app data elsewhere (used by smoke.mjs).
const DATA_DIR = process.env.JDC_DESKTOP_DATA || path.join(app.getPath("appData"), "data-canvas");
const WINDOW_FILE = path.join(DATA_DIR, "window.json");
app.setPath("userData", DATA_DIR);

let win = null;
let service = null; // the server/main.mjs module once it is running

/** First argument that is an existing folder, as an absolute path. */
function folderFrom(args, cwd) {
  for (const a of args) {
    if (a.startsWith("-")) continue;
    const full = path.resolve(cwd, a);
    try { if (statSync(full).isDirectory()) return full; } catch { /* not a path */ }
  }
  return null;
}

/** Write the `jdc` command and return its folder. Windows also gets the plain one, for Git Bash. */
async function writeCli() {
  const dir = path.join(DATA_DIR, "bin");
  await mkdir(dir, { recursive: true });
  const app = { exe: process.execPath, script: path.join(APP_DIR, "bin", "jdc.mjs") };
  await writeFile(path.join(dir, "jdc"), shellScript(app));
  await chmod(path.join(dir, "jdc"), 0o755);
  if (process.platform === "win32") await writeFile(path.join(dir, "jdc.cmd"), cmdScript(app));
  return dir;
}

/** Start the service in this process. It reads its settings from argv and env. */
async function startService() {
  process.env.JDC_STATE_DIR = DATA_DIR;
  process.env.JDC_CLI_DIR = await writeCli();
  const folder = folderFrom(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd());
  process.argv = [process.execPath, "server/main.mjs", ...(folder ? [folder] : []), "--no-open"];
  return import("../server/main.mjs");
}

function openOutside(url) {
  if (/^(https?|mailto):/i.test(url) && !url.startsWith(service.appUrl)) shell.openExternal(url).catch(() => {});
}

function createWindow() {
  let saved = {};
  try { saved = JSON.parse(readFileSync(WINDOW_FILE, "utf8")); } catch { /* first run */ }
  win = new BrowserWindow({
    width: saved.width || 1280, height: saved.height || 800, minWidth: 640, minHeight: 480,
    title: "Data Canvas", backgroundColor: "#1e1e1e",
    webPreferences: { spellcheck: process.platform === "darwin" }, // see setSpellCheckerEnabled below
    ...(process.platform === "linux" ? { icon: path.join(APP_DIR, "desktop", "icon.png") } : {}),
  });
  if (saved.maximized) win.maximize();
  // The app has its own menu bar. Hiding this one keeps its zoom keys working.
  if (process.platform !== "darwin") win.setMenuBarVisibility(false);

  const wc = win.webContents;
  wc.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: "deny" }; });
  wc.on("will-navigate", (e) => { if (!e.url.startsWith(service.appUrl)) { e.preventDefault(); openOutside(e.url); } });
  // Browsers ask before closing a page with unsaved edits. Electron does not:
  // it silently refuses to close, so ask here.
  wc.on("will-prevent-unload", (e) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning", buttons: ["Keep editing", "Discard changes"], defaultId: 0, cancelId: 0,
      message: "Some documents have unsaved changes.", detail: "If you close now, those changes are lost.",
    });
    if (choice === 1) e.preventDefault(); // lets the window close
  });
  win.on("close", () => {
    try { writeFileSync(WINDOW_FILE, JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() })); } catch { /* not important */ }
  });
  win.on("closed", () => { win = null; });
  win.loadURL(service.appUrl);
}

function showWindow() {
  if (!service) return; // still starting; the window is on its way
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.focus();
}

/** Second launch with a folder: switch to it, but ask first, as unsaved edits would go. */
async function openFolder(folder) {
  if (!service || !folder || folder === service.currentRoot()) return;
  if (service.currentRoot()) {
    const { response } = await dialog.showMessageBox(win, {
      type: "question", buttons: ["Cancel", "Open folder"], defaultId: 1, cancelId: 0,
      message: `Open ${folder}?`, detail: "This replaces the workspace that is open now. Save your changes first.",
    });
    if (response !== 1) return;
  }
  await service.openWorkspace(folder).catch((err) => dialog.showErrorBox("Could not open the folder", err.message));
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
    { role: "editMenu" },
    { label: "View", submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }, { role: "toggleDevTools" }] },
  ]));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv, cwd) => { showWindow(); openFolder(folderFrom(argv.slice(1), cwd)); });
  app.on("activate", showWindow); // macOS: dock icon clicked
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
  app.on("will-quit", (e) => {
    if (!service) return;
    e.preventDefault();
    service.stop().finally(() => app.exit(0));
  });
  app.whenReady().then(async () => {
    if (!existsSync(path.join(APP_DIR, "dist", "index.html"))) throw new Error("The interface is not built. Run `npm run build` first.");
    // The UI needs to copy text and nothing else (no camera, location, ...).
    const allowed = new Set(["clipboard-sanitized-write", "clipboard-read", "fullscreen"]);
    session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(allowed.has(permission)));
    // Chromium's spellchecker downloads its dictionaries from Google. J-D-C makes
    // no network calls of its own, so it is off except on macOS (built into the system).
    // Emptying the language list first matters: the download starts with the session.
    if (process.platform !== "darwin") {
      session.defaultSession.setSpellCheckerLanguages([]);
      session.defaultSession.setSpellCheckerEnabled(false);
    }
    buildMenu();
    service = await startService();
    createWindow();
  }).catch((err) => { dialog.showErrorBox("Data Canvas could not start", String(err?.message || err)); app.exit(1); });
}
