/**
 * Runs the real service for the tests, each on its own scratch folder, port and
 * settings, and talks to it the way the app and `jdc` do.
 *
 *   const ws = await openWorkspace({ files: { "docs/a.md": "# A" } });
 *   await ws.createItem({ type: "doc", title: "One" }, "agent");
 *   await ws.done();
 *
 * Every method sends one request, as "ui" (the person, the default) or "agent".
 * A refused request throws an error with the service's `code`. Agent review is
 * off unless `review: true`.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { programs } from "../desktop/service.mjs";

const enc = encodeURIComponent;
const query = (o) => { const q = Object.entries(o).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => `${k}=${enc(v)}`).join("&"); return q && `?${q}`; };

export async function openWorkspace({ files = {}, init = true, review = false } = {}) {
  const ws = new Service();
  ws.base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "jdc-test-")));
  ws.root = path.join(ws.base, "ws");
  await fs.mkdir(ws.root);
  for (const [rel, body] of Object.entries(files)) await ws.write(rel, body);
  ws.env = { ...process.env, CLAUDECODE: "", JDC_RUNTIME_DIR: path.join(ws.base, "run"), JDC_STATE_DIR: path.join(ws.base, "state") };
  await fs.mkdir(ws.env.JDC_STATE_DIR);
  await fs.writeFile(path.join(ws.env.JDC_STATE_DIR, "state.json"), JSON.stringify({ agentReview: review }));
  await ws.start(init ? ["--init", "--name", "Test"] : []);
  return ws;
}

class Service {
  // ---- the program
  async start(options = []) {
    const { service, jdc } = await programs();
    this.program = jdc;
    this.child = spawn(service, [this.root, "--no-open", "--port", "0", ...options], { env: this.env, stdio: ["ignore", "pipe", "pipe"] });
    await new Promise((resolve, reject) => {
      let log = "";
      for (const s of [this.child.stdout, this.child.stderr]) s.on("data", (d) => { log += d; if (log.includes("Press Ctrl+C")) resolve(); });
      this.child.once("exit", () => reject(new Error(`The service stopped: ${log}`)));
    });
    const run = JSON.parse(await fs.readFile(path.join(this.env.JDC_RUNTIME_DIR, "runtime.json"), "utf8"));
    this.url = run.url;
    this.tokens = { agent: run.agentToken, ui: (await (await fetch(`${run.url}/api/session`)).json()).token };
  }
  /** `signal` "SIGKILL" stops it like a crash. */
  stop(signal) { return new Promise((r) => { if (this.child.exitCode !== null || this.child.signalCode) return r(); this.child.once("exit", r); this.child.kill(signal); }); }
  async done() { await this.stop(); await fs.rm(this.base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  jdc(...args) { const r = spawnSync(this.program, args, { env: this.env, encoding: "utf8" }); return { code: r.status, out: r.stdout }; }

  // ---- files, as another program sees them
  file(rel) { return path.join(this.root, rel); }
  read(rel) { return fs.readFile(this.file(rel), "utf8"); }
  async write(rel, body) { await fs.mkdir(path.dirname(this.file(rel)), { recursive: true }); await fs.writeFile(this.file(rel), body); }
  /** Read the whole folder again, instead of waiting until the service notices what `write` did. */
  scan() { return this.send("POST", "/api/workspace/open", { path: this.root }); }

  // ---- requests
  async send(method, route, body, actor = "ui") {
    const res = await fetch(this.url + route, { method, headers: { "X-JDC-Token": this.tokens[actor] }, body: body && JSON.stringify(body) });
    const text = await res.text();
    const value = res.headers.get("content-type")?.startsWith("application/json") ? JSON.parse(text) : text;
    if (!res.ok) throw Object.assign(new Error(value.error?.message ?? text), value.error);
    return value;
  }
  get(route, options = {}, actor) { return this.send("GET", route + query(options), undefined, actor); }
  /** Live events from now on, in a list that keeps growing. */
  async listen() {
    const events = [], res = await fetch(`${this.url}/api/events?token=${this.tokens.ui}`);
    const parts = res.body.pipeThrough(new TextDecoderStream())[Symbol.asyncIterator]();
    let buf = (await parts.next()).value; // the hello: from here on nothing is missed
    (async () => { for (;;) { const lines = buf.split("\n\n"); buf = lines.pop(); for (const l of lines) if (l.startsWith("data:")) events.push(JSON.parse(l.slice(5))); const { value, done } = await parts.next(); if (done) return; buf += value; } })().catch(() => {});
    return events;
  }

  createItem(body, actor) { return this.send("POST", "/api/items", body, actor); }
  readItem(id, actor) { return this.get(`/api/items/${enc(id)}`, {}, actor); }
  updateItem(id, body, actor) { return this.send("PUT", `/api/items/${enc(id)}`, body, actor); }
  patchItem(id, body, actor) { return this.send("POST", `/api/items/${enc(id)}/patch`, body, actor); }
  deleteItem(id, { force, ifRevision } = {}, actor) { return this.send("DELETE", `/api/items/${enc(id)}${query({ force: force && 1, ifRevision })}`, undefined, actor); }
  listItems() { return this.get("/api/items"); }
  history(id, actor) { return this.get(`/api/items/${enc(id)}/history`, {}, actor); }
  restoreHistory(id, version, actor) { return this.send("POST", `/api/items/${enc(id)}/restore`, { version }, actor); }
  listTrash() { return this.get("/api/trash"); }
  restoreTrash(name, actor) { return this.send("POST", "/api/trash/restore", { name }, actor); }
  writeRaw(rel, bytes, { actor, ifRevision } = {}) { return this.send("PUT", "/api/file", { path: rel, base64: Buffer.from(bytes).toString("base64"), ifRevision }, actor); }
  move(from, to, actor) { return this.send("POST", "/api/file/move", { from, to }, actor); }
  mkdir(rel) { return this.send("POST", "/api/file/mkdir", { path: rel }); }
  addLink(link, actor) { return this.send("POST", "/api/links", link, actor); }
  search(q, options) { return this.get("/api/search", { q, ...options }); }
  tree() { return this.get("/api/tree"); }
  problems() { return this.get("/api/problems"); }
  graph({ implicit = true, ...options } = {}) { return this.get("/api/graph", { ...options, implicit: implicit ? undefined : 0 }); }
  traceability(format) { return this.get("/api/traceability", { format }); }
  timeline(options) { return this.get("/api/timeline", options); }
  codeForScan() { return this.get("/api/code"); }
  pins(item) { return this.get("/api/pins", { item }); }
  changePins(body, actor) { return this.send("POST", "/api/pins", body, actor); }
  impact(item) { return this.get("/api/impact", { item }); }
  pack(options) { return this.get("/api/pack", options); }

  /** What the service finds wrong with the content of an ERD or board: what the schema refuses, and the rest. */
  async check(type, data) {
    const rel = `check/${++this.checks}.${type}.json`;
    await this.writeRaw(rel, JSON.stringify({ ...data, id: `check-${this.checks}` }));
    const { errors, problems } = await this.readItem(rel);
    await this.deleteItem(rel, { force: true });
    return { errors, problems };
  }
  checks = 0;
}

/** Run `check` until it gives something truthy, for what the service notices by itself. */
export async function until(check, what, ms = 8000) {
  for (const end = Date.now() + ms; ;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** The code of the error that a request ends with, or "OK". */
export const codeOf = (request) => request.then(() => "OK", (e) => e.code);
