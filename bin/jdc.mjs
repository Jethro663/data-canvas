#!/usr/bin/env node
/**
 * jdc — command-line access to a running J-D-C app, for people and coding
 * agents (Claude Code, Codex, scripts). Every command prints JSON to stdout;
 * errors print {"error": {code, message, fix}} and exit with code 1
 * (2 when the app is not running).
 *
 * It finds the app through the runtime file the service writes
 * (<temp>/jdc-<user>/runtime.json, or $JDC_RUNTIME_DIR/runtime.json) and
 * sends requests to 127.0.0.1 with the agent token from that file.
 *
 * Run `jdc help` for the command list.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { erdToMysql } from "../server/erd-sql.mjs";
import { stripBom } from "../server/util.mjs";

const RUNTIME_FILE = path.join(process.env.JDC_RUNTIME_DIR || path.join(os.tmpdir(), `jdc-${os.userInfo().username}`), "runtime.json");

const HELP = `jdc — work with the running J-D-C app (all output is JSON)

  jdc status                                   app, workspace, agent access
  jdc open <folder> [--init] [--name N]        switch the app to a folder (--init creates jdc.json, folders, AGENTS.md)
  jdc tree                                     every folder and file with type, id, rev
  jdc schema list | jdc schema get <type>      types: workspace, doc, board, erd, links

  jdc item list [--type doc|board|erd] [--status S] [--tag T] [--kind K]
  jdc item get <id|path>                       content/data, rev, links in and out
  jdc item create --type doc|board|erd --title T [--path P] [--kind K] [--status S] [--tags a,b]
                  [--content TEXT | --content-file F] [--data JSON | --data-file F]
  jdc item update <id> --if-revision R (--content TEXT | --content-file F | --data JSON | --data-file F)
  jdc item meta <id> [--if-revision R] [--title T] [--status S] [--kind K] [--tags a,b]
  jdc item patch <id> [--if-revision R] (--ops JSON | --ops-file F)
  jdc item delete <id> [--if-revision R] [--force]
  jdc item history <id> | jdc item restore <id> <version>
  jdc item sql <erd-id|path>                   MySQL DDL for an ERD (tables, keys, indexes); prints SQL, not JSON

  jdc search <query> [--type T] [--limit N]
  jdc link list | jdc link add <from> <type> <to> [--note N] | jdc link remove <link-id>
  jdc graph [--focus <id|path>] [--depth N] [--no-implicit]
                                               items as nodes, links as edges (--focus: only items within N links)
  jdc trace [--format json|md|csv]             traceability report: what implements and tests each requirement, and gaps
                                               (md and csv print text, not JSON)
  jdc pack <id|path|title> [--mode build|fix|review] [--budget 32k] [--out F]
                                               one Markdown file with the item, its links and its code, within a token
                                               budget and without secrets; prints Markdown, or saves it with --out
  jdc impact <id|path>                         before changing an item or code file: what to read again, what may break,
                                               which tests to run
  jdc pin list [--stale]                       code pinned to items, and which items are stale because it changed
  jdc pin add <item> <file>... | jdc pin remove <item> <file>...
  jdc pin check <item> [<file>...]             the item still fits its code as it is now (clears the stale mark)
  jdc problems
  jdc file read <path> | jdc file write <path> (--content TEXT | --content-file F) [--if-revision R]
  jdc file move <from> <to> | jdc file mkdir <path>
  jdc trash list | jdc trash restore <name>
  jdc activity                                 recent changes (app, agents, outside edits)
  jdc review                                   what is held for the person to review, and their last decision
  jdc review submit [--title T] [--message M]  tell the person the held changes are ready
                    [--why W] [--decisions D] [--risks R] [--agent NAME]
                                               your reasons, for the review and the timeline (or --why-file F, ...)
                                               (--wait [seconds] on both: return when they have decided; default 110)
  jdc timeline [--item <id|path>] [--limit N]  what changed and why, newest first (default 10 entries)
  jdc timeline add --title T [--message M] [--why W] [--decisions D] [--risks R] [--items a,b] [--agent NAME]
                                               write an entry yourself; only while review is off

Use "-" as a file name to read from stdin. Patch ops:
  {"op":"set","key":"title","value":"..."}
  {"op":"add","collection":"nodes","value":{"kind":"service","label":"API","x":100,"y":80}}
  {"op":"update","collection":"entities/<entityId>/fields","id":"<fieldId>","set":{"nullable":false}}
  {"op":"remove","collection":"edges","id":"<edgeId>"}
  {"op":"add","collection":"entities/<entityId>/indexes","value":{"name":"users_email_idx","fields":["<fieldId>"],"unique":true}}`;

function parseArgs(argv) {
  const pos = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      // A document that starts with "---" (frontmatter) is a value, not an option.
      if (next === undefined || /^--(?!-)/.test(next)) opts[key] = true;
      else { opts[key] = next; i++; }
    } else pos.push(a);
  }
  return { pos, opts };
}

const out = (value) => { process.stdout.write(JSON.stringify(value, null, 2) + "\n"); };
/**
 * Stop with an exit code by unwinding to the end of the program. Do not call
 * process.exit() here: it can cut off output that is still going into a pipe,
 * and on Windows it can crash Node while a finished fetch is closing.
 */
class Stop extends Error {}
const stop = (exit) => { process.exitCode = exit; throw new Stop(); };
const fail = (code, message, extra = {}, exit = 1) => { out({ error: { code, message, ...extra } }); stop(exit); };

/** Bytes to text. PowerShell's ">" and Out-File can write UTF-16 or add a byte-order mark. */
function decode(bytes) {
  return stripBom(bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? "utf16le" : "utf8"));
}

async function readInput(file) {
  if (file === "-") { const chunks = []; for await (const c of process.stdin) chunks.push(c); return decode(Buffer.concat(chunks)); }
  return decode(await fs.readFile(path.resolve(file)));
}
async function jsonOpt(opts, inline, fileKey) {
  if (opts[inline] !== undefined && opts[inline] !== true) { try { return JSON.parse(opts[inline]); } catch (e) { fail("INVALID_INPUT", `--${inline} is not valid JSON: ${e.message}`); } }
  if (opts[fileKey]) { const t = await readInput(opts[fileKey]); try { return JSON.parse(t); } catch (e) { fail("INVALID_INPUT", `--${fileKey} is not valid JSON: ${e.message}`); } }
  return undefined;
}
async function textOpt(opts, inline, fileKey) {
  if (opts[inline] !== undefined && opts[inline] !== true) return String(opts[inline]);
  if (opts[fileKey]) return readInput(opts[fileKey]);
  return undefined;
}
/** What an agent says about its work, for the review and the timeline. Claude Code sets CLAUDECODE for every command it runs. */
async function reasons(opts) {
  const out = { title: typeof opts.title === "string" ? opts.title : undefined, agent: typeof opts.agent === "string" ? opts.agent : process.env.CLAUDECODE ? "Claude Code" : undefined };
  for (const key of ["message", "why", "decisions", "risks"]) out[key] = await textOpt(opts, key, `${key}-file`);
  return out;
}
const tags = (v) => (v === undefined || v === true ? undefined : String(v).split(",").map((s) => s.trim()).filter(Boolean));

let runtime;
async function api(method, route, body, { raw = false } = {}) {
  if (!runtime) {
    try { runtime = JSON.parse(await fs.readFile(RUNTIME_FILE, "utf8")); } catch {
      fail("APP_UNAVAILABLE", "J-D-C is not running. Start the desktop app, or start.sh / start.bat. While it is closed you may edit the workspace files directly.", { runtimeFile: RUNTIME_FILE }, 2);
    }
  }
  let res;
  try {
    res = await fetch(`${runtime.url}${route}`, { method, headers: { "X-JDC-Token": runtime.agentToken, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    fail("APP_UNAVAILABLE", `J-D-C is not answering at ${runtime.url}. It may have been closed; start it again.`, {}, 2);
  }
  if (raw && res.ok) return Buffer.from(await res.arrayBuffer()).toString("utf8");
  const data = await res.json().catch(() => ({ error: { code: "IO_ERROR", message: `HTTP ${res.status}` } }));
  if (!res.ok) { out(data); stop(1); }
  return data;
}
const enc = encodeURIComponent;

async function main() {
  const { pos, opts } = parseArgs(process.argv.slice(2));
  const [cmd, sub, ...rest] = pos;
  if (!cmd || cmd === "help" || opts.help) { process.stdout.write(HELP + "\n"); return; }

  switch (cmd) {
    case "status": return out(await api("GET", "/api/status"));
    case "open": return out(await api("POST", "/api/workspace/open", { path: path.resolve(sub || "."), init: !!opts.init, create: !!opts.init, name: opts.name }));
    case "tree": return out(await api("GET", "/api/tree"));
    case "problems": return out(await api("GET", "/api/problems"));
    case "activity": return out(await api("GET", "/api/activity"));
    case "schema":
      if (sub === "get") return out(await api("GET", `/api/schemas/${enc(rest[0] || "")}`));
      return out(await api("GET", "/api/schemas"));
    case "search": {
      const q = [sub, ...rest].filter(Boolean).join(" ");
      if (!q) fail("INVALID_INPUT", "Usage: jdc search <query>");
      return out(await api("GET", `/api/search?q=${enc(q)}${opts.type ? `&type=${enc(opts.type)}` : ""}${opts.limit ? `&limit=${enc(opts.limit)}` : ""}`));
    }
    case "item": {
      const id = rest[0];
      const need = () => { if (!id) fail("INVALID_INPUT", `Usage: jdc item ${sub} <id>`); };
      if (sub === "list") {
        const qs = ["type", "status", "tag", "kind"].filter((k) => typeof opts[k] === "string").map((k) => `${k}=${enc(opts[k])}`).join("&");
        return out(await api("GET", `/api/items${qs ? "?" + qs : ""}`));
      }
      if (sub === "get") { need(); return out(await api("GET", `/api/items/${enc(id)}`)); }
      if (sub === "create") {
        if (!opts.type) fail("INVALID_INPUT", "--type doc|board|erd is required.");
        return out(await api("POST", "/api/items", { type: opts.type, title: opts.title, path: opts.path, kind: opts.kind, status: opts.status, tags: tags(opts.tags), content: await textOpt(opts, "content", "content-file"), data: await jsonOpt(opts, "data", "data-file"), id: opts.id }));
      }
      if (sub === "update") {
        need();
        if (!opts["if-revision"] && !opts.force) fail("INVALID_INPUT", "Pass --if-revision <rev> from `jdc item get` (or --force to overwrite whatever is there).");
        const body = { ifRevision: opts["if-revision"] === true ? undefined : opts["if-revision"], content: await textOpt(opts, "content", "content-file"), data: await jsonOpt(opts, "data", "data-file") };
        return out(await api("PUT", `/api/items/${enc(id)}`, body));
      }
      if (sub === "meta") {
        need();
        const meta = {};
        for (const k of ["title", "status"]) if (typeof opts[k] === "string") meta[k] = opts[k];
        if (typeof opts.kind === "string") meta.type = opts.kind;
        if (opts.tags !== undefined) meta.tags = tags(opts.tags) || [];
        if (!Object.keys(meta).length) fail("INVALID_INPUT", "Nothing to change: pass --title, --status, --kind or --tags.");
        return out(await api("PUT", `/api/items/${enc(id)}`, { ifRevision: typeof opts["if-revision"] === "string" ? opts["if-revision"] : undefined, meta }));
      }
      if (sub === "patch") {
        need();
        const ops = await jsonOpt(opts, "ops", "ops-file");
        if (!ops) fail("INVALID_INPUT", "--ops '[...]' or --ops-file F is required.");
        return out(await api("POST", `/api/items/${enc(id)}/patch`, { ifRevision: typeof opts["if-revision"] === "string" ? opts["if-revision"] : undefined, ops: Array.isArray(ops) ? ops : [ops] }));
      }
      if (sub === "delete") { need(); return out(await api("DELETE", `/api/items/${enc(id)}?${typeof opts["if-revision"] === "string" ? `ifRevision=${enc(opts["if-revision"])}&` : ""}${opts.force ? "force=1" : ""}`)); }
      if (sub === "sql") {
        need();
        const item = await api("GET", `/api/items/${enc(id)}`);
        if (item.type !== "erd") fail("INVALID_INPUT", `"${id}" is a ${item.type}, not an ERD.`);
        process.stdout.write(erdToMysql(item.data, item.path));
        return;
      }
      if (sub === "history") { need(); return out(await api("GET", `/api/items/${enc(id)}/history${rest[1] ? `?version=${enc(rest[1])}` : ""}`)); }
      if (sub === "restore") { need(); if (!rest[1]) fail("INVALID_INPUT", "Usage: jdc item restore <id> <version>"); return out(await api("POST", `/api/items/${enc(id)}/restore`, { version: rest[1] })); }
      return fail("INVALID_INPUT", `Unknown item command "${sub}". Run jdc help.`);
    }
    case "link":
      if (sub === "add") { const [from, type, to] = rest; if (!to) fail("INVALID_INPUT", "Usage: jdc link add <from> <type> <to>"); return out(await api("POST", "/api/links", { from, type, to, note: typeof opts.note === "string" ? opts.note : undefined })); }
      if (sub === "remove") return out(await api("DELETE", `/api/links/${enc(rest[0] || "")}`));
      return out(await api("GET", "/api/links"));
    case "graph": {
      const q = new URLSearchParams();
      if (typeof opts.focus === "string") q.set("focus", opts.focus);
      if (typeof opts.depth === "string") q.set("depth", opts.depth);
      if (opts["no-implicit"]) q.set("implicit", "0");
      return out(await api("GET", `/api/graph${q.size ? `?${q}` : ""}`));
    }
    case "trace": {
      const format = opts.format ?? "json";
      if (format === "json") return out(await api("GET", "/api/traceability"));
      process.stdout.write(await api("GET", `/api/traceability?format=${enc(format)}`, undefined, { raw: true }));
      return;
    }
    case "pack": {
      const q = new URLSearchParams({ item: [sub, ...rest].filter(Boolean).join(" ") });
      if (!q.get("item")) fail("INVALID_INPUT", "Usage: jdc pack <id|path|title>");
      for (const k of ["mode", "budget"]) if (typeof opts[k] === "string") q.set(k, opts[k]);
      const { text, ...about } = await api("GET", `/api/pack?${q}`);
      if (typeof opts.out !== "string") { process.stdout.write(text); return; }
      const file = path.resolve(opts.out);
      await fs.writeFile(file, text);
      return out({ file, ...about });
    }
    case "impact": {
      const item = [sub, ...rest].filter(Boolean).join(" ");
      if (!item) fail("INVALID_INPUT", "Usage: jdc impact <id|path>");
      return out(await api("GET", `/api/impact?item=${enc(item)}`));
    }
    case "pin": {
      const [item, ...files] = rest;
      if (!sub || sub === "list") { const all = await api("GET", `/api/pins${item ? `?item=${enc(item)}` : ""}`); return out(opts.stale && Array.isArray(all) ? all.filter((p) => p.stale) : all); }
      if (!["add", "remove", "check"].includes(sub)) fail("INVALID_INPUT", `Unknown pin command "${sub}". Run jdc help.`);
      if (!item || (sub !== "check" && !files.length)) fail("INVALID_INPUT", `Usage: jdc pin ${sub} <item> <file>...`);
      return out(await api("POST", "/api/pins", { item, [sub]: sub === "check" && !files.length ? true : files }));
    }
    case "review": {
      const optional = (k) => (typeof opts[k] === "string" ? opts[k] : undefined);
      if (sub && sub !== "submit") fail("INVALID_INPUT", `Unknown review command "${sub}". Only the person can decide, in the app.`);
      let answer = sub ? await api("POST", "/api/review/submit", await reasons(opts)) : await api("GET", "/api/review");
      const end = Date.now() + (opts.wait ? Number(optional("wait") ?? 110) * 1000 : 0);
      while (answer.proposal?.status === "ready" && Date.now() < end) {
        await new Promise((r) => setTimeout(r, 1000));
        answer = await api("GET", "/api/review");
      }
      return out(answer);
    }
    case "timeline": {
      if (sub === "add") return out(await api("POST", "/api/timeline", { ...(await reasons(opts)), items: tags(opts.items) }));
      if (sub) fail("INVALID_INPUT", `Unknown timeline command "${sub}". Use: jdc timeline [--item ID] [--limit N], or jdc timeline add --title T.`);
      return out(await api("GET", `/api/timeline?limit=${enc(typeof opts.limit === "string" ? opts.limit : 10)}${typeof opts.item === "string" ? `&item=${enc(opts.item)}` : ""}`));
    }
    case "file":
      if (sub === "read") { if (!rest[0]) fail("INVALID_INPUT", "Usage: jdc file read <path>"); process.stdout.write(await api("GET", `/api/file?path=${enc(rest[0])}`, undefined, { raw: true })); return; }
      if (sub === "write") {
        const content = await textOpt(opts, "content", "content-file");
        if (!rest[0] || content === undefined) fail("INVALID_INPUT", "Usage: jdc file write <path> --content TEXT | --content-file F");
        return out(await api("PUT", "/api/file", { path: rest[0], content, ifRevision: typeof opts["if-revision"] === "string" ? opts["if-revision"] : undefined }));
      }
      if (sub === "move") return out(await api("POST", "/api/file/move", { from: rest[0], to: rest[1] }));
      if (sub === "mkdir") return out(await api("POST", "/api/file/mkdir", { path: rest[0] }));
      return fail("INVALID_INPUT", `Unknown file command "${sub}".`);
    case "trash":
      if (sub === "restore") return out(await api("POST", "/api/trash/restore", { name: rest[0] }));
      return out(await api("GET", "/api/trash"));
    default:
      return fail("INVALID_INPUT", `Unknown command "${cmd}". Run jdc help.`);
  }
}

main().catch((e) => {
  if (e instanceof Stop) return;
  out({ error: { code: "IO_ERROR", message: e?.message || String(e) } });
  process.exitCode = 1;
});
