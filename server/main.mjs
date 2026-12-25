#!/usr/bin/env node
/**
 * J-D-C local service.
 *
 * Starts an HTTP server on 127.0.0.1 only, serves the built React UI from
 * dist/, and exposes the JSON API used by both the UI and the `jdc` CLI.
 *
 * Usage:  node server/main.mjs [workspace-folder] [--port 4848] [--no-open]
 *
 * Access model (for one person's own machine, not a multi-user server):
 *   - The UI gets a "ui" token from GET /api/session (same-origin only).
 *   - Agents get an "agent" token from the runtime file this service writes to
 *     <temp>/jdc-<user>/runtime.json (port, tokens, workspace). The `jdc` CLI
 *     reads that file. Agent access can be switched off from the status bar;
 *     agent requests then fail with ACCESS_DISABLED.
 *   - Requests must use Host 127.0.0.1/localhost (blocks DNS-rebinding pages),
 *     and browsers from other origins are refused.
 *   - While review is on (the default), what an agent changes goes to a draft
 *     that the person keeps or rejects; see review.mjs.
 *   Any program running as your user can read the runtime file, so the token
 *   keeps out web pages, not local programs.
 *
 * App state (recent workspaces, last workspace, agent access, agent review) is kept in
 * .jdc-local/state.json next to the app, so a copied app folder stays portable.
 * JDC_STATE_DIR moves it. The desktop app does not use this file: its service is
 * the Rust version in desktop/core, which must behave the same.
 */
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Workspace } from "./workspace.mjs";
import { Review, HELD } from "./review.mjs";
import { DEFAULT_LIMIT, addNote, noteEntry } from "./timeline.mjs";
import { traceabilityToCsv, traceabilityToMarkdown } from "./traceability.mjs";
import { agentsGuide } from "./agents-guide.mjs";
import { SCHEMAS, STATUSES, DOC_KINDS, NODE_KINDS, LINK_TYPES } from "./schemas.mjs";
import { JdcError, STATUS_HTTP, exists, atomicWrite, cliCommandFor } from "./util.mjs";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(APP_DIR, "dist");
const STATE_FILE = path.join(process.env.JDC_STATE_DIR || path.join(APP_DIR, ".jdc-local"), "state.json");
const VERSION = JSON.parse(await fs.readFile(path.join(APP_DIR, "package.json"), "utf8")).version;
export const RUNTIME_DIR = process.env.JDC_RUNTIME_DIR || path.join(os.tmpdir(), `jdc-${os.userInfo().username}`);
const RUNTIME_FILE = path.join(RUNTIME_DIR, "runtime.json");

// ------------------------------------------------------------------ arguments
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : def; };
const positional = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && ["--port"].includes(args[i - 1])));
const PREFERRED_PORT = Number(opt("--port", process.env.JDC_PORT || 4848));

// ------------------------------------------------------------------ state
const tokens = { ui: randomBytes(24).toString("hex"), agent: randomBytes(24).toString("hex") };
let state = { recent: [], lastWorkspace: null, agentAccess: true, agentReview: true };
try { state = { ...state, ...JSON.parse(await fs.readFile(STATE_FILE, "utf8")) }; } catch { /* first run */ }
const saveState = () => atomicWrite(STATE_FILE, JSON.stringify(state, null, 2)).catch(() => {});

/** Command an agent should run to reach this install's CLI (written into AGENTS.md). */
const cliCommand = cliCommandFor(APP_DIR);

let ws = null;
let review = null; // proposals of agents for the open workspace
const clients = new Set(); // SSE responses
const activity = []; // recent writes, newest first, for the Agents panel

function broadcast(event) {
  const payload = { ...event, at: new Date().toISOString() };
  if (["changed", "removed", "moved"].includes(event.type)) {
    activity.unshift(payload);
    activity.length = Math.min(activity.length, 100);
  }
  const line = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) res.write(line);
}

async function openWorkspace(folder, { init = false, name } = {}) {
  const root = path.resolve(folder);
  const next = new Workspace(root, broadcast);
  await next.open();
  if (init) await next.init({ name, agentsGuide: agentsGuide({ name: name || path.basename(root), cliCommand }) });
  const nextReview = new Review(next, broadcast);
  await nextReview.load();
  ws?.close();
  ws = next;
  review = nextReview;
  state.lastWorkspace = root;
  state.recent = [root, ...state.recent.filter((r) => r !== root)].slice(0, 12);
  await saveState();
  await writeRuntime();
  broadcast({ type: "workspace", root });
  return ws;
}

let port = PREFERRED_PORT;
async function writeRuntime() {
  await fs.mkdir(RUNTIME_DIR, { recursive: true, mode: 0o700 });
  const info = { pid: process.pid, port, url: `http://127.0.0.1:${port}`, agentToken: tokens.agent, workspace: ws?.root ?? null, appDir: APP_DIR, version: VERSION, startedAt: new Date().toISOString() };
  await fs.writeFile(RUNTIME_FILE, JSON.stringify(info, null, 2), { mode: 0o600 });
}

// ------------------------------------------------------------------ http helpers
function send(res, status, body, headers = {}) {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body, null, 2);
  res.writeHead(status, { "Content-Type": typeof body === "object" && !Buffer.isBuffer(body) ? "application/json; charset=utf-8" : "text/plain; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(data);
}

const FIXES = {
  REVISION_CONFLICT: "Read the item again (jdc item get), reapply your change, and pass the new rev.",
  WORKSPACE_NOT_OPEN: "Open a folder in the app, or run: jdc open <folder>.",
  ACCESS_DISABLED: "Ask the user to turn on agent access in the Agents panel of J-D-C.",
  NOT_FOUND: "List items with jdc item list or jdc search.",
  BROKEN_REFERENCE: "Remove the incoming links first, or pass --force.",
  INVALID_INPUT: "Check the schema with jdc schema get <type>.",
};

function sendError(res, err) {
  if (err instanceof JdcError) {
    return send(res, STATUS_HTTP[err.code] || 400, { error: { code: err.code, message: err.message, fix: FIXES[err.code], ...err.extra } });
  }
  console.error(err);
  return send(res, 500, { error: { code: "IO_ERROR", message: String(err?.message || err) } });
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 25 * 1024 * 1024) throw new JdcError("INVALID_INPUT", "Request body too large (25 MB max)."); chunks.push(c); }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  try { return JSON.parse(text); } catch { throw new JdcError("INVALID_INPUT", "Request body must be JSON."); }
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".json": "application/json; charset=utf-8", ".woff2": "font/woff2", ".ico": "image/x-icon", ".md": "text/plain; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".pdf": "application/pdf" };

function hostAllowed(req) {
  const host = (req.headers.host || "").toLowerCase();
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
}
function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { const u = new URL(origin); return ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) && (Number(u.port) === port || process.env.JDC_DEV_ORIGIN === origin); } catch { return false; }
}

/** Which token a request carries: "ui", "agent" or null. */
function actorOf(req, url) {
  const t = req.headers["x-jdc-token"] || url.searchParams.get("token") || (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (t === tokens.ui) return "ui";
  if (t === tokens.agent) return "agent";
  return null;
}

// ------------------------------------------------------------------ routes
async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  if (p === "/api/session" && method === "GET") {
    // Only a page served by this app (same origin) may fetch the UI token.
    const site = req.headers["sec-fetch-site"];
    if (site && site !== "same-origin" && !(process.env.JDC_DEV_ORIGIN && site === "same-site")) throw new JdcError("PERMISSION_DENIED", "Cross-site request refused.");
    return send(res, 200, { token: tokens.ui });
  }

  const actor = actorOf(req, url);
  if (!actor) throw new JdcError("PERMISSION_DENIED", "Missing or wrong token. The CLI reads it from the runtime file; the UI gets it from /api/session.");
  if (actor === "agent" && !state.agentAccess) throw new JdcError("ACCESS_DISABLED", "Agent access is switched off in J-D-C.");

  if (p === "/api/events" && method === "GET") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    res.write(`data: ${JSON.stringify({ type: "hello" })}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 25000);
    req.on("close", () => { clearInterval(ping); clients.delete(res); });
    return;
  }

  if (p === "/api/status") {
    return send(res, 200, { app: "J-D-C", version: VERSION, pid: process.pid, url: `http://127.0.0.1:${port}`, agentAccess: state.agentAccess, agentReview: state.agentReview, workspace: ws ? ws.summary() : null, recent: state.recent, cli: cliCommand, platform: process.platform });
  }

  if (p === "/api/schemas") return send(res, 200, { types: Object.keys(SCHEMAS), enums: { statuses: STATUSES, docKinds: DOC_KINDS, nodeKinds: NODE_KINDS, linkTypes: LINK_TYPES } });
  const schemaMatch = /^\/api\/schemas\/([\w-]+)$/.exec(p);
  if (schemaMatch) {
    const s = SCHEMAS[schemaMatch[1]];
    if (!s) throw new JdcError("NOT_FOUND", `No schema "${schemaMatch[1]}". Types: ${Object.keys(SCHEMAS).join(", ")}.`);
    return send(res, 200, s);
  }

  if (p === "/api/access" && method === "POST") {
    if (actor !== "ui") throw new JdcError("PERMISSION_DENIED", "Only the app UI can change agent access.");
    const body = await readBody(req);
    state.agentAccess = !!body.enabled;
    await saveState();
    broadcast({ type: "access", enabled: state.agentAccess });
    return send(res, 200, { agentAccess: state.agentAccess });
  }
  if (p === "/api/review/mode" && method === "POST") {
    if (actor !== "ui") throw new JdcError("PERMISSION_DENIED", "Only the app UI can turn review on or off.");
    state.agentReview = !!(await readBody(req)).enabled;
    await saveState();
    broadcast({ type: "access", enabled: state.agentAccess });
    return send(res, 200, { agentReview: state.agentReview });
  }

  if (p === "/api/activity") return send(res, 200, activity);

  // Workspace open/create. Browsing folders is UI-only.
  if (p === "/api/fs/list" && method === "GET") {
    if (actor !== "ui") throw new JdcError("PERMISSION_DENIED", "Folder browsing is only for the app UI.");
    const dir = path.resolve(url.searchParams.get("path") || os.homedir());
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => { throw new JdcError("NOT_FOUND", `Cannot read ${dir}`); });
    const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort((a, b) => a.localeCompare(b));
    const roots = process.platform === "win32" ? "CDEFGHIJ".split("").map((d) => `${d}:\\`) : ["/"];
    return send(res, 200, { path: dir, parent: path.dirname(dir) !== dir ? path.dirname(dir) : null, dirs, isWorkspace: await exists(path.join(dir, "jdc.json")), home: os.homedir(), roots });
  }
  if (p === "/api/workspace/open" && method === "POST") {
    const body = await readBody(req);
    if (!body.path) throw new JdcError("INVALID_INPUT", "path is required.");
    if (body.create) await fs.mkdir(path.resolve(body.path), { recursive: true });
    await openWorkspace(body.path, { init: !!body.init || !!body.create, name: body.name });
    return send(res, 200, ws.summary());
  }

  if (!ws) throw new JdcError("WORKSPACE_NOT_OPEN", "No workspace is open.");

  if (p.startsWith("/api/review")) return send(res, 200, await handleReview(p, method, url, actor, ["POST"].includes(method) ? await readBody(req) : {}));
  // Changes to the open workspace wait for each other (`held.run`). Two that read
  // the same version of a file at once would otherwise both save, and one be lost.
  const held = review;
  if (p === "/api/workspace/init" && method === "POST") {
    const body = await readBody(req);
    await held.run(() => ws.init({ name: body.name, agentsGuide: agentsGuide({ name: body.name || ws.summary().name, cliCommand }) }));
    return send(res, 200, ws.summary());
  }

  // While review is on, an agent reads and changes its draft instead of the real files.
  const body = ["POST", "PUT"].includes(method) ? await readBody(req) : {};
  if (p.startsWith("/api/timeline") && method === "POST") return send(res, 201, await held.run(() => handleTimeline(p, actor, body)));
  const live = ws; // the person may open another folder while this waits its turn
  if (actor !== "agent" || !state.agentReview) {
    const handle = () => handleWorkspace(live, { p, method, url, actor, body, answer: (status, value, headers) => send(res, status, value, headers) });
    return method === "GET" ? handle() : held.run(handle);
  }
  await held.run(async () => {
    const write = method !== "GET";
    const target = await held.workspaceFor(write);
    let reply;
    await handleWorkspace(target, { p, method, url, actor, body, summary: () => live.summary(), answer: (...parts) => { reply = parts; } });
    if (write) {
      await held.touched();
      reply[1] = { ...reply[1], review: HELD };
    }
    send(res, ...reply);
  });
}

/** New entries and notes go straight to the open workspace, never to a draft. */
async function handleTimeline(p, actor, body) {
  if (p === "/api/timeline") {
    if (actor === "agent" && state.agentReview) throw new JdcError("PERMISSION_DENIED", "Review is on, so the app writes the timeline entry when the person keeps your changes. Give your reasons with: jdc review submit --why, --decisions and --risks.");
    return noteEntry(ws, body, actor === "agent" ? "agent" : "note");
  }
  const note = /^\/api\/timeline\/([^/]+)\/notes$/.exec(p);
  if (!note) throw new JdcError("NOT_FOUND", `No route POST ${p}`);
  if (actor !== "ui") throw new JdcError("PERMISSION_DENIED", "Only the person can add a note to an entry, in the app.");
  return addNote(ws, decodeURIComponent(note[1]), body.text);
}

/** Proposals: anyone may look, the agent submits, and only the person decides. */
async function handleReview(p, method, url, actor, body) {
  const held = review;
  const uiOnly = () => { if (actor !== "ui") throw new JdcError("PERMISSION_DENIED", "Only the person can decide about a proposal, in the app."); };
  const route = `${method} ${p}`;
  const answer = await held.run(() => {
    if (route === "GET /api/review") return held.describe({ full: url.searchParams.get("full") === "1" });
    if (route === "POST /api/review/submit") return held.submit(body);
    if (route === "POST /api/review/propose") { uiOnly(); return held.propose(body); }
    if (route === "POST /api/review/decide") { uiOnly(); return held.decide(body); }
    if (route === "POST /api/review/send-back") { uiOnly(); return held.sendBack(body); }
    throw new JdcError("NOT_FOUND", `No route ${route}`);
  });
  return { enabled: state.agentReview, ...answer };
}

/**
 * Routes about the content of a workspace: the open one, or an agent's draft of
 * it. `answer(status, value, headers)` sends the reply.
 */
async function handleWorkspace(ws, { p, method, url, actor, body, answer, summary = () => ws.summary() }) {
  if (p === "/api/workspace" && method === "GET") return answer(200, { ...summary(), tree: ws.tree() });
  if (p === "/api/tree") return answer(200, ws.tree());
  if (p === "/api/problems") return answer(200, ws.problems());
  if (p === "/api/search") {
    return answer(200, ws.search(url.searchParams.get("q"), { type: url.searchParams.get("type") || undefined, limit: Number(url.searchParams.get("limit") || 50) }));
  }

  // Items
  if (p === "/api/items" && method === "GET") {
    const q = Object.fromEntries(["type", "status", "tag", "kind"].map((k) => [k, url.searchParams.get(k) || undefined]));
    return answer(200, ws.listItems(q));
  }
  if (p === "/api/items" && method === "POST") return answer(201, await ws.createItem(body, actor));
  const itemMatch = /^\/api\/items\/(.+?)(\/(patch|history|restore|links))?$/.exec(p);
  if (itemMatch) {
    const id = decodeURIComponent(itemMatch[1]);
    const sub = itemMatch[3];
    if (!sub && method === "GET") return answer(200, await ws.readItem(id));
    if (!sub && method === "PUT") return answer(200, await ws.updateItem(id, body, actor));
    if (!sub && method === "DELETE") return answer(200, await ws.deleteItem(id, { ifRevision: url.searchParams.get("ifRevision") || undefined, force: url.searchParams.get("force") === "1" }, actor));
    if (sub === "patch" && method === "POST") return answer(200, await ws.patchItem(id, body, actor));
    if (sub === "links" && method === "GET") return answer(200, ws.linksFor(ws.resolve(id).id));
    if (sub === "history" && method === "GET") {
      const v = url.searchParams.get("version");
      return answer(200, v ? await ws.readHistory(id, v) : await ws.history(id));
    }
    if (sub === "restore" && method === "POST") return answer(200, await ws.restoreHistory(id, body.version, actor));
  }

  // Raw files (any text file, and assets)
  if (p === "/api/file" && method === "GET") {
    const rel = url.searchParams.get("path");
    const bytes = await ws.readFileBytes(rel);
    return answer(200, bytes, { "Content-Type": MIME[path.extname(rel).toLowerCase()] || "application/octet-stream" });
  }
  if (p === "/api/file" && method === "PUT") {
    const bytes = body.base64 != null ? Buffer.from(body.base64, "base64") : Buffer.from(String(body.content ?? ""));
    const entry = await ws.writeRaw(body.path, bytes, { actor, ifRevision: body.ifRevision });
    return answer(200, entry ? ws.publicEntry(entry) : { path: body.path });
  }
  if (p === "/api/file/move" && method === "POST") return answer(200, await ws.move(body.from, body.to, actor));
  if (p === "/api/file/mkdir" && method === "POST") return answer(200, await ws.mkdir(body.path));
  if (p === "/api/file" && method === "DELETE") return answer(200, await ws.deleteItem(url.searchParams.get("path"), { force: url.searchParams.get("force") === "1" }, actor));

  // Workspace graph: items as nodes, explicit and implicit links as edges.
  if (p === "/api/graph" && method === "GET") {
    return answer(200, ws.graph({ focus: url.searchParams.get("focus") || undefined, depth: url.searchParams.has("depth") ? Number(url.searchParams.get("depth")) : 1, implicit: url.searchParams.get("implicit") !== "0" }));
  }

  // Traceability report: JSON by default, or ?format=md / ?format=csv as text.
  if (p === "/api/traceability" && method === "GET") {
    const format = url.searchParams.get("format") || "json";
    if (!["json", "md", "csv"].includes(format)) throw new JdcError("INVALID_INPUT", `format must be json, md or csv (got "${format}").`);
    const report = ws.traceability();
    return answer(200, format === "md" ? traceabilityToMarkdown(report) : format === "csv" ? traceabilityToCsv(report) : report);
  }

  // Pinned code, packs, the impact check, and all code for the scan in the page.
  if (p === "/api/code" && method === "GET") {
    if (actor !== "ui") throw new JdcError("PERMISSION_DENIED", "Only the app's own scan reads all code at once. Use jdc pack.");
    return answer(200, ws.codeForScan());
  }
  if (p === "/api/pins" && method === "GET") return answer(200, ws.pins(url.searchParams.get("item") || undefined));
  if (p === "/api/pins" && method === "POST") return answer(200, await ws.changePins(body, actor));
  if (p === "/api/impact" && method === "GET") return answer(200, ws.impact(url.searchParams.get("item")));
  if (p === "/api/pack" && method === "GET") {
    const pack = ws.pack({ item: url.searchParams.get("item"), budget: url.searchParams.get("budget"), mode: url.searchParams.get("mode") || undefined });
    return answer(200, url.searchParams.get("format") === "md" ? pack.text : pack);
  }

  if (p === "/api/timeline" && method === "GET") {
    const limit = Number(url.searchParams.get("limit") || DEFAULT_LIMIT);
    return answer(200, ws.timeline({ item: url.searchParams.get("item") || undefined, limit: Number.isInteger(limit) && limit >= 0 ? limit : DEFAULT_LIMIT }));
  }

  // Links
  if (p === "/api/links" && method === "GET") return answer(200, ws.links);
  if (p === "/api/links" && method === "POST") return answer(201, await ws.addLink(body, actor));
  const linkMatch = /^\/api\/links\/([\w-]+)$/.exec(p);
  if (linkMatch && method === "DELETE") return answer(200, await ws.removeLink(linkMatch[1], actor));

  // Trash
  if (p === "/api/trash" && method === "GET") return answer(200, await ws.listTrash());
  if (p === "/api/trash/restore" && method === "POST") return answer(200, await ws.restoreTrash(body.name, actor));

  throw new JdcError("NOT_FOUND", `No route ${method} ${p}`);
}

async function serveStatic(req, res, url) {
  if (!(await exists(path.join(DIST, "index.html")))) {
    return send(res, 503, "The J-D-C UI has not been built yet. Run `npm run build` (start.sh/start.bat do this for you).");
  }
  let rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
  let file = path.join(DIST, rel);
  if (!file.startsWith(DIST) || !rel || !(await fs.stat(file).then((s) => s.isFile()).catch(() => false))) file = path.join(DIST, "index.html");
  const bytes = await fs.readFile(file);
  res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": file.endsWith("index.html") ? "no-store" : "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY" });
  res.end(bytes);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  try {
    if (!hostAllowed(req) || !originAllowed(req)) return send(res, 403, { error: { code: "PERMISSION_DENIED", message: "Requests must come from this machine (127.0.0.1)." } });
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    return await serveStatic(req, res, url);
  } catch (err) {
    return sendError(res, err);
  }
});

function listen(p) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(p, "127.0.0.1", () => { server.off("error", reject); resolve(); });
  });
}

for (let attempt = 0; ; attempt++) {
  try { await listen(port); break; } catch (err) {
    // EACCES: Windows reserves port ranges for Hyper-V and WSL; the next port may be free.
    if (!["EADDRINUSE", "EACCES"].includes(err.code) || attempt > 20) { console.error(`Could not start on port ${port}: ${err.message}`); process.exit(1); }
    port++;
  }
}

const initial = positional[0] || process.env.JDC_WORKSPACE || state.lastWorkspace;
if (initial) {
  try { await openWorkspace(initial, { init: flag("--init"), name: opt("--name") }); } catch (err) { console.error(`Could not open workspace ${initial}: ${err.message}`); }
}
await writeRuntime();

const appUrl = `http://127.0.0.1:${port}/`;
console.log(`J-D-C ${VERSION} running at ${appUrl}`);
console.log(ws ? `Workspace: ${ws.root}` : "No workspace open yet; choose one in the app.");
console.log(`Agent CLI: ${cliCommand} status    (runtime file: ${RUNTIME_FILE})`);
console.log("Press Ctrl+C to stop.");

if (!flag("--no-open") && !process.env.JDC_NO_OPEN) {
  const opener = process.platform === "win32" ? ["cmd", ["/c", "start", "", appUrl]] : process.platform === "darwin" ? ["open", [appUrl]] : ["xdg-open", [appUrl]];
  try { spawn(opener[0], opener[1], { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => {}).unref(); } catch { /* user opens the URL */ }
}

async function shutdown() {
  ws?.close();
  try {
    const info = JSON.parse(await fs.readFile(RUNTIME_FILE, "utf8"));
    if (info.pid === process.pid) await fs.rm(RUNTIME_FILE, { force: true });
  } catch { /* already gone */ }
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGHUP", shutdown); // the terminal window was closed (on Windows too)
