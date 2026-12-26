/**
 * Does the service still answer exactly as it did?
 *
 * Starts the service on a copy of the sample workspace plus files that test the
 * readers, sends it about 400 requests and commands, and compares every status,
 * answer and live event, and at the end every file on disk, with the recording in
 * answers.json. That recording was made with the old Node service, on the day it
 * was removed (it and the Rust service gave the same answers), so it is an
 * independent second opinion. Values that differ from run to run (random ids,
 * times, revisions of files that hold them) are replaced by numbers in the order
 * they appear, so "the same id again" still has to match.
 *
 * When you change behaviour on purpose or add an endpoint, add a request here, run
 *     node tests/answers.test.mjs --update
 * and read the difference in answers.json before you commit it: every line that
 * changed is something people or agents will notice.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { programs } from "../desktop/service.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECORDING = path.join(REPO, "tests/answers.json");
const UPDATE = process.argv.includes("--update");
const { service: SERVICE, jdc: JDC } = await programs();
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "jdc-answers-")));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Files that test the readers more than the sample does. */
const EXTRA = {
  "docs/windows.md": "\uFEFF---\r\nid: doc-win\r\ntitle: \"Café: notes\"\r\nstatus: review\r\ntags:\r\n  - a b\r\n  - 'c'\r\nowner: dana # who\r\n---\r\n# Heading\r\n\r\nSee [[doc-heading]] and [plan](plan%20b.md#top), [gone](../nope.md), [web](https://x.org/a.md).\r\n",
  "docs/plan b.md": "#   Spaced heading  \n\nNo frontmatter, user_id and server-side -- a--b.\n\n```js\nconst zebra_1 = `x`;\n```\n",
  "docs/heading.md": "---\nid: doc-heading\n---\nplain\n\n# First\n",
  "docs/open.md": "---\nid: doc-open\ntitle: never closed\n",
  "docs/list.md": "---\ntitle: [x, y]\nid: doc-list\ntags: one\ntype: requirement\nstatus: implemented\n---\n\n## Acceptance Criteria\n\n- [x] a\n- [ ] b\n```\n- [ ] code\n```\n## Other\n- [ ] c\n",
  "docs/dup.md": "---\nid: doc-win\n---\n# Same id\n",
  "docs/deep/er/x.markdown": "[up](../../plan b.md) [ok](../../list.md) [[board-odd]]",
  "boards/odd.board.json": JSON.stringify({ formatVersion: 1, id: "board-odd", type: "board", title: "Odd", extra: { keep: [1.5, 1e21, -0.25] }, nodes: [{ id: "a", kind: "service", x: 0, y: 1.25, label: "Ünï" }, { id: "a", kind: "note", x: 1, y: 2, parent: "zz" }, { id: "r", kind: "doc", ref: "doc-list", x: 0, y: 0 }], edges: [{ id: "e", from: "a", to: "gone" }] }),
  "boards/bad.board.json": "{ \"formatVersion\": 1, \"id\": \"board-bad\", \"nodes\": 5, \"title\": \"Bad\" }",
  "boards/new.board.json": JSON.stringify({ formatVersion: 2, id: "board-new", type: "board", title: "Future", nodes: [], edges: [] }),
  "models/odd.erd.json": JSON.stringify({ formatVersion: 1, id: "erd-odd", type: "erd", title: "Odd", entities: [{ id: "u", name: "users", fields: [{ id: "u1", name: "id", type: "bigint", pk: true }, { id: "u2", name: "ID", type: "text", default: "'x'", unique: true }], indexes: [{ id: "i1", fields: ["u1"] }, { id: "i2", name: "primary", fields: ["u2", "u2", "no"] }, { id: "i3", fields: [], type: "fulltext", unique: true }, { id: "i4", fields: ["u2"] }, { id: "i5", fields: ["u2"] }] }, { id: "o", name: "Users", fields: [{ id: "o1", name: "user", type: "bigint", references: { entity: "u" } }, { id: "o2", name: "b", references: { entity: "u", field: "zz" } }, { id: "o3", name: "c", references: { entity: "q" } }, { id: "o4", name: "state", type: "enum('new','It''s','a\\'b',\"x\") binary" }] }], relationships: [{ id: "r1", name: "has", from: { entity: "u", cardinality: "many" }, to: { entity: "o", field: "none", cardinality: "many" } }, { id: "r2", from: { entity: "zz", cardinality: "one" }, to: { entity: "o", cardinality: "one" } }] }),
  "notes/data.csv": "a,b\n1,2\n", "notes/readme": "plain", "notes/raw.bin": Buffer.from([0, 255, 1]), "node_modules/x/readme.md": "# hidden\n",
};

/** Code in several languages, for pinned files, packs and the impact check. */
const CODE = {
  ".gitignore": "/dist/\n*.gen.ts\n!keep.gen.ts\nsecret[0-9]\n# note\nweb/**/tmp\n",
  ".env": "TOKEN=abc123def456ghi789\n", "web/.env.example": "TOKEN=\n", "dist/session.ts": "export const session = 1;\n",
  "web/src/session.ts": "import { users } from './store';\r\nimport x from \"@/util/clock\";\r\nexport function createSession(userId) {\r\n  return users.get(userId); // é\r\n}\r\nexport class SessionStore {}\r\n",
  "web/src/store.js": "const db = require('./util/index.js');\nexport const users = new Map();\nconst api_key = \"sk_" + "live_abcdefghij0123456789\";\nconst password = 'hunter2hunter2';\nconst fromEnv = process.env.API_KEY;\n",
  "web/src/util/index.js": "export * from './clock.ts';\nmodule.exports = {};\n", "web/src/util/clock.ts": "export const now = () => Date.now();\ninterface Clock { tick(): void }\n",
  "web/src/routes.ts": "import { createSession } from \"./session.js\";\nrouter.post('/api/session', signIn);\napp.get(\"/api/users/:id\", (req, res) => {});\nasync function signIn(req) {}\n",
  "web/src/a.gen.ts": "import './session';\n", "web/src/keep.gen.ts": "import './session';\n", "web/x/tmp/session.ts": "import '../../src/session';\n",
  "web/tests/session.test.ts": "import { createSession } from '../src/session';\ntest('signs in', () => {});\n", "web/src/style.css": "@import \"base.css\";\n", "web/src/base.css": "a{}\n",
  "web/src/big.ts": Array.from({ length: 3000 }, (_, i) => `export function sessionHelper${i}(user) { return user + ${i}; }`).join("\n") + "\n",
  "api/Cargo.toml": "[package]\nname = \"shop-api\"\n", "api/src/lib.rs": "pub mod auth;\npub mod db;\n", "api/src/auth/mod.rs": "use crate::{db::{self, Pool as P}, auth::token::*};\nmod token;\npub async fn sign_in(user: &str) -> bool { true }\n#[get(\"/api/session\")]\nfn x() {}\n",
  "api/src/auth/token.rs": "use super::sign_in;\npub struct Token<'a>(&'a str);\nimpl<'a> Token<'a> {}\n", "api/src/db.rs": "pub(crate) struct Pool;\n", "api/tests/sign_in.rs": "use shop_api::auth::sign_in;\n#[test]\nfn works() {}\n",
  "py/app/users.py": "from . import models\nfrom .models import User\nimport app.config\n\nclass UserService:\n    async def sign_in(self):\n        password = \"correct-horse\"\n        return `x`\n\n@app.post(\"/users\")\ndef create(): pass\n",
  "py/app/models.py": "class User: pass\n", "py/app/config.py": "KEY = '-----BEGIN PRIVATE KEY-----'\nabc\n'-----END PRIVATE KEY-----'\nafter = 1\n", "py/tests/test_users.py": "from app.users import UserService\n",
  "go/session/session.go": "package session\n\nfunc (s *Store) Create(id string) error { return nil }\ntype Store struct{}\n", "go/main.go": "package main\n\nimport (\n\t\"fmt\"\n\t\"example.org/shop/go/session\"\n)\n",
  "java/com/shop/SessionService.java": "package com.shop;\nimport com.shop.db.UserRepo;\npublic class SessionService {\n  public String create(String id) { return id; }\n}\n", "java/com/shop/db/UserRepo.java": "package com.shop.db;\npublic interface UserRepo {}\n",
  "net/Core/Session.cs": "\uFEFFusing System;\r\nnamespace Shop.Core;\r\npublic sealed record Session(int Id);\r\n", "net/Data/Session.cs": "namespace Shop.Data { class Session {} }\n", "net/Global.cs": "global using Shop.Core;\n",
  "net/App/Login.cs": "namespace Shop.App;\n// Session\npublic class Login {\n  /* Session */\n  Shop.Data.Session old; Session now;\n  string tokenBudget = \"unlimited\"; string apiToken = \"abcdef123456\";\n}\n", "net/Tests/LoginTests.cs": "using Shop.App;\nclass LoginTests { Login l; }\n",
  "java/com/shop/Basket.java": "package com.shop;\nclass Basket { SessionService s; UserRepo r; }\n",
  "db/schema.sql": "CREATE TABLE users (id INT);\n", "db/id_rsa": "x\n", "settings.yaml": "password: letmein123\nurl: postgres://root:hunter22@db/x\nsafe: ${PASSWORD}\n", "Makefile": "all:\n",
  "same/s.ts": "export const same = 1;\n", "same/two.ts": "export const same = 1;\n",
  "docs/code.md": "---\nid: doc-code\ntitle: Session flow\ntags: [auth]\n---\nPOST /api/session makes a `SessionStore` entry. See [code](../web/src/routes.ts) and [[doc-list]].\n\n````\n```\n````\napi_key = \"abcdefgh12345678\"\n" + "A long line about sessions, with an é.\n".repeat(400),
};
Object.assign(EXTRA, CODE);

class Service {
  constructor() {
    Object.assign(this, { dir: path.join(base, "one"), seen: new Map(), events: [], saved: {} });
    this.ws = path.join(this.dir, "ws");
    // The sample's files go in the top folder, as in projects from before jdc/: those must keep working. The new layout is in layout.test.mjs.
    fs.cpSync(path.join(REPO, "examples/sample-design/jdc"), this.ws, { recursive: true, filter: (p) => !/[\\/]\.jdc$|AGENTS\.md$/.test(p) });
    for (const [rel, body] of Object.entries(EXTRA)) { const f = path.join(this.ws, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); }
    this.env = { ...process.env, CLAUDECODE: "", JDC_RUNTIME_DIR: path.join(this.dir, "run"), JDC_STATE_DIR: path.join(this.dir, "state"), JDC_CLAUDE: path.join(this.dir, "none"), JDC_CODEX: path.join(this.dir, "none") };
    this.child = spawn(SERVICE, [this.ws, "--no-open", "--port", "5310"], { env: this.env, stdio: ["ignore", "pipe", "inherit"] });
    this.ready = new Promise((resolve, reject) => { let out = ""; this.child.stdout.on("data", (d) => { out += d; if (out.includes("Press Ctrl+C")) resolve(); }); this.child.on("exit", () => reject(new Error(`The service stopped: ${out}`))); });
  }
  async connect() {
    await this.ready;
    const run = JSON.parse(fs.readFileSync(path.join(this.dir, "run/runtime.json"), "utf8"));
    this.url = run.url;
    this.tokens = { agent: run.agentToken, ui: (await (await fetch(`${this.url}/api/session`)).json()).token };
    const stream = (await fetch(`${this.url}/api/events?token=${this.tokens.ui}`)).body.pipeThrough(new TextDecoderStream());
    (async () => { let buf = ""; for await (const s of stream) { buf += s; const parts = buf.split("\n\n"); buf = parts.pop(); for (const p of parts) if (p.startsWith("data:")) this.events.push(JSON.parse(p.slice(5))); } })().catch(() => {});
  }
  fill(v) { return typeof v === "string" && typeof this.saved[v.slice(1)] === "object" && v[0] === "$" ? this.saved[v.slice(1)] : typeof v === "string" ? v.replace(/\$(\w+)/g, (_, k) => this.saved[k]) : Array.isArray(v) ? v.map((x) => this.fill(x)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.fill(x)])) : v; }
  async send({ as = "agent", method = "GET", route, body, save, headers = {} }) {
    const res = await fetch(this.url + this.fill(route), { method, headers: { ...(as ? { "X-JDC-Token": this.tokens[as] } : {}), ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(this.fill(body)) });
    const text = await res.text();
    const type = res.headers.get("content-type");
    let value = text;
    if (type?.startsWith("application/json") && (res.status >= 400 || method !== "GET" || !route.includes("/api/file?"))) value = JSON.parse(text);
    if (save) for (const [k, get] of Object.entries(save)) this.saved[k] = get(value);
    return this.neutral({ status: res.status, type, value });
  }
  /** Replace what must differ between two runs; sort what has no fixed order. */
  neutral(v) {
    const sorted = (x) => Array.isArray(x) ? x.map(sorted) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).filter((k) => !["mtime", "pid", "desktop", "cli", "platform", "version"].includes(k)).sort().map((k) => [k, sorted(x[k])])) : x;
    return JSON.parse(this.neutralText(JSON.stringify(sorted(v))));
  }
  neutralText(s) {
    const roots = [this.dir, REPO].map((d) => JSON.stringify(d).slice(1, -1));
    for (const [i, r] of roots.entries()) s = s.replaceAll(r, `<dir${i}>`);
    s = s.replace(/<dir\d>[^"]*/g, (p) => p.replaceAll("\\\\", "/")); // Windows
    s = s.replaceAll(this.url, "<url>").replace(/Invalid JSON: [^"]*/g, "Invalid JSON");
    return s.replace(/(?<=^|\\[nr]|[^0-9A-Za-z])(?:(?:doc|board|erd|prop|tl|ws|lnk|ent|idx|rel|pin|[nefx])-(?=[a-z0-9]{8}\b)[a-z0-9]{8}|[0-9a-f]{16}(?![0-9A-Za-z])|m[0-9a-z]+-[0-9a-z]+(?=")|\d{4}-\d\d-\d\dT[\d:.-]+Z|\d{4}-\d\d-\d\d \d\d:\d\d(?= UTC)|\d{4}-\d\d-\d\d-\d{6}(?=-))/g, (m) => {
      const kind = /^\d{4}-/.test(m) ? "time" : /^[0-9a-f]{16}$/.test(m) ? "rev" : /^m[0-9a-z]+-/.test(m) ? "stat" : m.split("-")[0];
      if (kind === "time" || kind === "stat") return `<${kind}>`;
      if (!this.seen.has(m)) this.seen.set(m, `<${kind}${[...this.seen.values()].filter((x) => x.startsWith(`<${kind}`)).length}>`);
      return this.seen.get(m);
    });
  }
  files() {
    const out = {};
    const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) { const f = path.join(dir, e.name); if (e.isDirectory()) walk(f); else out[path.relative(this.ws, f).split(path.sep).join("/")] = fs.readFileSync(f).toString("latin1"); } };
    walk(this.ws);
    return out;
  }
}

const s = new Service();
/** A long text is recorded as its start, length and hash, and an answer seen before as the number of that check. That keeps the file readable. */
const LONG = 600;
const shorten = (v) => typeof v === "string" && v.length > LONG ? `${v.slice(0, 200)}... (${v.length} characters, SHA-256 ${createHash("sha256").update(v).digest("hex")})` : Array.isArray(v) ? v.map(shorten) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shorten(x)])) : v;
const recorded = UPDATE ? [] : JSON.parse(fs.readFileSync(RECORDING, "utf8"));
recorded.forEach((r, i) => { if (r[1]?.sameAs !== undefined) recorded[i] = [r[0], recorded[r[1].sameAs][1]]; });
const answers = [];
let failures = 0;
/** Compare a value with the recorded one. Checks come in a fixed order, and `what` says which one this is. */
function same(what, value) {
  const label = s.neutralText(what), now = shorten(JSON.parse(JSON.stringify(value))), was = recorded[answers.length];
  answers.push([label, now]);
  if (UPDATE) return;
  try { assert.deepEqual([label, now], was); } catch (e) { failures++; console.log(`DIFFERENT  ${label}\n${e.message.split("\n").slice(0, 30).map((l) => `    ${l.slice(0, 220)}`).join("\n")}`); }
}
const send = async (request, tidy = (x) => x) => {
  const a = await s.send(request);
  // History and trash are listed by time. Two changes in the same millisecond would be listed by name.
  if (request.method) await new Promise((r) => setTimeout(r, 2));
  same(`${request.as ?? "agent"} ${request.method ?? "GET"} ${request.route} ${request.body ? JSON.stringify(request.body).slice(0, 120) : ""}`, tidy(a));
  return a;
};
const post = (route, body, more) => send({ method: "POST", route, body, ...more });
const put = (route, body, more) => send({ method: "PUT", route, body, ...more });
const byText = (r) => { if (Array.isArray(r.value)) r.value = r.value.map((x) => JSON.stringify(x)).sort(); return r; };
const onDisk = (change) => change(s.ws);
const enc = encodeURIComponent;

/** Everything that can be read without changing anything. */
async function readAll() {
  const tree = await send({ route: "/api/tree" });
  for (const r of ["/api/workspace", "/api/links", "/api/schemas", "/api/items", "/api/items?type=doc&status=review", "/api/items?tag=a%20b", "/api/items?kind=requirement"]) await send({ route: r });
  await send({ route: "/api/problems" }, byText);
  for (const t of ["workspace", "doc", "board", "erd", "links", "nope"]) await send({ route: `/api/schemas/${t}` });
  for (const q of ["session", "sign in", "SERVER-side", "user_id", "zebra_1", "café", "ünï", "a b", "", "nothing-has-this", "e"]) await send({ route: `/api/search?limit=1000&q=${enc(q)}` }, byText);
  await send({ route: "/api/search?q=session&type=board" }, byText);
  const edgesByKey = (r) => { r.value.edges?.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)); return r; };
  for (const q of ["", "?implicit=0", "?focus=doc-list", "?focus=doc-list&depth=3", "?focus=doc-list&depth=99", "?focus=docs/heading.md&depth=0", "?focus=nope", "?depth=x"]) await send({ route: `/api/graph${q}` }, edgesByKey);
  const trace = (r) => { if (r.value.gaps) { r.value.gaps = r.value.gaps.map((g) => JSON.stringify(g)).sort(); r.value.requirements = r.value.requirements.map((x) => JSON.stringify({ ...x, other: x.other.map((o) => o.id).sort() })).sort(); } else if (typeof r.value === "string") r.value = r.value.split(/\r?\n/).sort(); return r; };
  for (const f of ["", "?format=md", "?format=csv", "?format=pdf"]) await send({ route: `/api/traceability${f}` }, trace);
  const linksAnyOrder = (r) => { for (const k of ["incoming", "outgoing"]) if (r.value.links) r.value.links[k] = r.value.links[k].map((l) => JSON.stringify(l)).sort(); return r; };
  for (const f of tree.value.files) {
    if (f.path.includes("<")) continue; // a timeline entry, whose real name holds the time; read by id below
    // Paths hold no random ids here except the ones a test made.
    await send({ route: `/api/items/${enc(f.path)}` }, linksAnyOrder);
    await send({ route: `/api/file?path=${enc(f.path)}` });
    await send({ route: `/api/items/${enc(f.path)}/history` });
  }
  await send({ route: "/api/trash" });
  await readCode();
}

/** Pins, packs and the impact check. */
async function readCode() {
  await send({ route: "/api/code" });
  await send({ as: "ui", route: "/api/code" });
  for (const q of ["", "?item=doc-code", "?item=session%20FLOW", "?item=doc-list", "?item=web/src/session.ts", "?item=nope"]) await send({ route: `/api/pins${q}` });
  for (const item of ["doc-code", "doc-list", "board-odd", "erd-odd", "doc-win", "sign-in-system", "web/src/session.ts", "web/src/util/clock.ts", "api/src/db.rs", "py/app/models.py", "go/session/session.go", "java/com/shop/db/UserRepo.java", "java/com/shop/SessionService.java", "net/Core/Session.cs", "net/Data/Session.cs", "net/App/Login.cs", "web/src/base.css", ".env", "links.json", "", "nope"]) await send({ route: `/api/impact?item=${enc(item)}` });
  for (const q of ["item=doc-code", "item=doc-code&budget=2000", "item=doc-code&budget=6k&mode=fix", "item=doc-code&budget=200K&mode=review", "item=doc-list&mode=review", "item=board-odd", "item=erd-odd&budget=9000", "item=board-bad", "item=doc-win&mode=fix", "item=doc-code&format=md", "item=doc-code&mode=zap", "item=doc-code&budget=12", "item=doc-code&budget=", "item=doc-code&budget=1e4", "item=web/src/session.ts", "item=nope", ""]) await send({ route: `/api/pack?${q}` });
  for (const e of fs.readdirSync(path.join(REPO, "examples/sample-design/jdc/docs"))) for (const mode of ["build", "review"]) await send({ route: `/api/pack?item=docs/${e}&mode=${mode}` });
}

try {
  await s.connect();
  s.saved.ws = enc(s.ws);
  await readAll();

  // Agent review holds back what an agent changes. It is on by default, so check that, then test the rest without it.
  await send({ route: "/api/review" });
  await post("/api/review/mode", { enabled: false });
  await post("/api/review/mode", { enabled: false }, { as: "ui" });

  // Who may do what.
  await send({ as: null, route: "/api/tree" });
  await send({ route: "/api/tree", headers: { "X-JDC-Token": "wrong" } });
  await send({ route: "/api/tree", headers: { Origin: "http://evil.example" } });
  await send({ as: null, route: "/api/session", headers: { "Sec-Fetch-Site": "cross-site" } });
  await post("/api/access", { enabled: false });
  await send({ route: `/api/fs/list?path=$ws` });
  await send({ as: "ui", route: `/api/fs/list?path=$ws` }, (r) => { delete r.value.home; delete r.value.roots; return r; });
  await post("/api/access", { enabled: false }, { as: "ui" });
  await send({ route: "/api/tree" });
  await post("/api/access", { enabled: true }, { as: "ui" });
  await send({ route: "/api/nothing" });
  await post("/api/items", "{ not json");

  // Documents.
  const docA = { a: (v) => v.id, aRev: (v) => v.rev };
  await post("/api/items", { type: "doc", title: " Login flow: Ünïcode & more! ", kind: "requirement", tags: ["auth", "a:b"], content: "# Login\n\n- [ ] one\n" }, { save: docA });
  await post("/api/items", { type: "doc", title: "Login flow: Ünïcode & more!" });
  await post("/api/items", { type: "doc", title: "CON" });
  await post("/api/items", { type: "doc", title: "設計" });
  await post("/api/items", { type: "doc", title: "no", path: "docs\\sub/given", content: "---\nx: 1\ntitle: old\n---\nbody" });
  await post("/api/items", { type: "doc", title: "again", path: "docs/sub/given.md" });
  await post("/api/items", { type: "doc", title: "In folder", path: "/docs/sub/" });
  await post("/api/items", { type: "doc", title: "bad", status: "done" });
  await post("/api/items", { type: "doc", title: "bad", kind: "story" });
  await post("/api/items", { type: "doc", title: "ui may", status: "done", kind: "story" }, { as: "ui" });
  await post("/api/items", { type: "doc", title: "yes", id: "doc-list" });
  await post("/api/items", { type: "nope", title: "x" });
  for (const p of ["../out", "docs/../../out", ".jdc/x", "docs/.JDC./x"]) await put("/api/file", { path: p, content: "no" });
  await put("/api/items/$a", { ifRevision: "$aRev", meta: { status: "approved", tags: ["x", "y z", "3d"], title: "true", owner: "null" } }, { save: { aRev2: (v) => v.rev } });
  await put("/api/items/$a", { ifRevision: "$aRev", meta: { status: "draft" } });
  await put("/api/items/$a", { meta: { status: "done" } });
  await put("/api/items/$a", { ifRevision: "$aRev2", meta: { tags: [], owner: null } });
  await put("/api/items/doc-win", { meta: { tags: ["n"], status: "", type: "note" } });
  await put("/api/items/docs%2Fplan%20b.md", { meta: { status: "draft" } });
  await put("/api/items/doc-heading", { content: "---\nid: doc-heading\n---\nreplaced [[doc-win]]\n" });
  // Agents often send the body only, or a frontmatter without the id.
  for (const content of ["\uFEFF# Body only\n", "---\ntitle: No id\n---\nx\n", "---\nid: doc-other\n---\nx\n", "---\nid: doc-win\nstatus: draft\n---\nwhole\n", ""]) await put("/api/items/doc-win", { content });
  await put("/api/items/doc-win", { content: "body", meta: { status: "review" } });
  await put("/api/items/notes%2Fdata.csv", { content: "a,b\n3,4\n" });
  await put("/api/items/nope", { content: "x" });
  await send({ route: "/api/items/%2E%2Fdocs%5Clist.md" });

  // Boards and models.
  await post("/api/items", { type: "board", title: "System", data: { nodes: [{ kind: "service", label: "API", x: 1.5, y: 2 }], extra: true } }, { save: { b: (v) => v.id, bRev: (v) => v.rev, n1: (v) => v.data.nodes[0].id } });
  await post("/api/items", { type: "board", title: "Bad", data: { nodes: [{ kind: "zeppelin", x: "a" }] } });
  await post("/api/items/$b/patch", { ifRevision: "$bRev", ops: [{ op: "add", collection: "nodes", value: { id: "db", label: "DB", kind: "database" } }, { op: "add", collection: "nodes" }, { op: "add", collection: "edges", value: { from: "$n1", to: "db", label: "reads" } }, { op: "set", key: "description", value: "d" }, { op: "update", collection: "nodes", id: "db", set: { x: 10, label: null, id: "no", color: "#fff" } }] }, { save: { bRev2: (v) => v.item.rev } });
  for (const ops of [[], [{ op: "zap" }], [{ op: "set", key: "id", value: "x" }], [{ op: "add", collection: "zoo", value: {} }], [{ op: "add", collection: "nodes", value: { id: "db" } }], [{ op: "update", collection: "nodes", id: "zz", set: {} }], [{ op: "add", collection: "edges", value: { from: "db", to: "zz" } }], [{ op: "add", collection: "entities/x/fields", value: {} }], [{ op: "add", collection: "nodes", value: { kind: 5 } }]]) await post("/api/items/$b/patch", { ops });
  await post("/api/items/$b/patch", { ifRevision: "$bRev", ops: [{ op: "set", key: "title", value: "late" }] });
  await post("/api/items/$b/patch", { ops: [{ op: "remove", collection: "nodes", id: "db" }, { op: "set", key: "description", value: null }] });
  await post("/api/items/board-odd/patch", { ops: [{ op: "set", key: "title", value: "Still odd" }] });
  await post("/api/items/board-bad/patch", { ops: [{ op: "set", key: "title", value: "x" }] });
  await post("/api/items/doc-win/patch", { ops: [{ op: "set", key: "title", value: "x" }] });
  await put("/api/items/board-new", { data: { title: "x" } });
  await put("/api/items/$b", { data: { title: "Whole", nodes: [{ id: "q", kind: "queue", x: 0, y: 0 }], edges: [{ from: "q", to: "zz" }] } });
  await put("/api/items/$b", { data: { title: "Whole", nodes: [{ id: "q", kind: "queue", x: 0, y: 0 }], edges: [{ from: "q", to: "zz" }] } }, { as: "ui" });
  await put("/api/items/$b", { data: [1] });
  await put("/api/items/$b", {});
  await post("/api/items", { type: "erd", title: "Shop", data: { entities: [{ name: "users", fields: [{ id: "f1", name: "id", type: "int", pk: true }, { id: "f2", name: "mail", type: "text" }], indexes: [{ fields: ["f2"] }] }, { name: "orders" }] } }, { save: { m: (v) => v.id } });
  await post("/api/items/$m/patch", { ops: [{ op: "add", collection: "entities/orders/fields", value: { id: "f3", name: "user", references: { entity: "zz" } } }] });
  await post("/api/items/$m/patch", { ops: [{ op: "add", collection: "entities/orders/fields", value: { name: "note" } }, { op: "add", collection: "entities/orders/indexes", value: { fields: [] } }, { op: "remove", collection: "entities/users/fields", id: "mail" }, { op: "add", collection: "entities", value: { name: "carts", fields: [{ name: "id" }] } }, { op: "add", collection: "relationships", value: { from: { entity: "nope", cardinality: "one" }, to: { entity: "nope", cardinality: "one" } } }] });
  await post("/api/items/$m/patch", { ops: [{ op: "remove", collection: "entities/users/fields", id: "mail" }, { op: "add", collection: "entities", value: { name: "carts", fields: [{ name: "id" }] } }] });

  // Links, moving, deleting, history, trash.
  await post("/api/links", { from: "$a", type: "implements", to: "doc-list", note: "why" }, { save: { l: (v) => v.id } });
  await post("/api/links", { from: "$a", type: "implements", to: "docs/list.md" });
  await post("/api/links", { from: "$a", type: "likes", to: "doc-list" });
  await post("/api/links", { from: "$a", type: "tests", to: "$a" });
  await post("/api/links", { from: "$a", type: "tests", to: "zz" });
  await send({ route: "/api/items/doc-list/links" });
  await send({ method: "DELETE", route: "/api/items/doc-list" });
  await send({ method: "DELETE", route: "/api/items/doc-list?ifRevision=0&force=1" });
  await send({ method: "DELETE", route: "/api/items/jdc.json" });
  await send({ method: "DELETE", route: "/api/items/doc-list?force=1" });
  await post("/api/items", { type: "doc", title: "Takes the place", path: "docs/list.md" });
  await post("/api/trash/restore", { name: "nope" });
  s.saved.trash = (await (await fetch(`${s.url}/api/trash`, { headers: { "X-JDC-Token": s.tokens.ui } })).json())[0].name;
  await post("/api/trash/restore", { name: "$trash" });
  await post("/api/file/move", { from: "docs/sub", to: "docs/moved" });
  await post("/api/file/move", { from: "docs/heading.md", to: "docs/moved/heading.md" });
  await post("/api/file/move", { from: "docs/heading.md", to: "docs/x.md" });
  await post("/api/file/move", { from: "docs/moved/heading.md", to: "docs/list.md" });
  await post("/api/file/mkdir", { path: "docs/empty/one" });
  await put("/api/file", { path: "assets/dot.png", base64: "iVBORw0KGgo=" });
  await send({ route: "/api/file?path=assets%2Fdot.png" });
  await send({ route: "/api/file?path=..%2F..%2Fetc" });
  s.saved.version = (await (await fetch(`${s.url}/api/items/doc-heading/history`, { headers: { "X-JDC-Token": s.tokens.ui } })).json())[0].version;
  await send({ route: "/api/items/doc-heading/history?version=$version" });
  await send({ route: "/api/items/doc-heading/history?version=..%2F..%2Fx" });
  await post("/api/items/doc-heading/restore", { version: "$version" });
  await send({ method: "DELETE", route: "/api/links/$l" });
  await send({ method: "DELETE", route: "/api/links/$l" });

  // Pinned code.
  const pin = (body, more) => post("/api/pins", body, more);
  await pin({ item: "doc-code", add: ["web/src/session.ts", "./web/tests/session.test.ts", "web\\src\\big.ts", "web/src/session.ts"] });
  await pin({ item: "models/odd.erd.json", add: ["same/s.ts", "py/app/config.py", "db/schema.sql"] }, { as: "ui" });
  await pin({ item: "docs/plan b.md", add: ["Makefile"] }); // an item without an id
  for (const body of [{ item: "doc-code", add: [".env"] }, { item: "doc-code", add: ["db/id_rsa"] }, { item: "doc-code", add: ["docs/code.md"] }, { item: "doc-code", add: ["notes/raw.bin"] }, { item: "doc-code", add: ["nope.ts"] }, { item: "doc-code", add: ["../x.ts"] }, { item: "nope", add: [] }, { item: "web/src/session.ts", add: ["web/src/store.js"] }, { item: "doc-code" }, { item: "doc-code", remove: ["Makefile"] }, { item: "doc-code", check: ["Makefile"] }, { item: "doc-code", add: "web/src/store.js" }, {}]) await pin(body);
  await pin({ item: "doc-code", remove: ["web/src/big.ts"], add: ["web/src/store.js", "web/src/big.ts"] });
  await pin({ item: "doc-heading", check: true });
  await pin({ item: "board-odd", add: ["Makefile"] });
  await pin({ item: "board-odd", remove: ["Makefile"] });
  await readCode();
  // Stale: changed, moved, missing, and a file whose content exists twice. New line endings are no change.
  await put("/api/file", { path: "web/src/session.ts", content: CODE["web/src/session.ts"].replaceAll("\r\n", "\n") });
  await put("/api/file", { path: "web/src/store.js", content: "import './routes';\nexport const users = {};\n" });
  await post("/api/file/move", { from: "web/tests/session.test.ts", to: "web/tests/deep/session.test.ts" });
  await send({ method: "DELETE", route: "/api/items/db%2Fschema.sql?force=1" });
  await send({ method: "DELETE", route: "/api/items/same%2Fs.ts?force=1" });
  await put("/api/file", { path: "same/three.ts", content: CODE["same/two.ts"] });
  await put("/api/file", { path: "pins/zz.json", content: JSON.stringify({ formatVersion: 1, item: "doc-code", files: [] }) });
  await put("/api/file", { path: "pins/ns.json", content: JSON.stringify({ formatVersion: 1, item: "doc-none", files: [{ id: "a", path: "gs.ts", fingerprint: "0" }] }) });
  await put("/api/file", { path: "pins/broken.json", content: "{\"files\": 5}" });
  await readAll();
  await pin({ item: "doc-code", check: ["web/src/store.js"] });
  await pin({ item: "doc-code", check: true });
  await pin({ item: "erd-odd", check: true });
  await pin({ item: "erd-odd", remove: ["same/s.ts", "db/schema.sql"] });

  // Other programs change files.
  const waitFor = async (route, test) => { for (const end = Date.now() + 10000; ; await sleep(50)) { const v = await (await fetch(s.url + route, { headers: { "X-JDC-Token": s.tokens.agent } })).json(); if (test(v)) break; if (Date.now() > end) { failures++; console.log(`The service did not notice: ${route}`); break; } } };
  const announced = () => s.neutral([...new Set(s.events.filter((e) => ["changed", "moved"].includes(e.type)).map(({ type, path: p, actor, from, to }) => JSON.stringify({ type, p, actor, from, to })))].sort());
  same("announced changes made through the API", announced());
  onDisk((ws) => { fs.mkdirSync(path.join(ws, "docs/out/side"), { recursive: true }); fs.writeFileSync(path.join(ws, "docs/out/side/new.md"), "# Quokka\n"); });
  await waitFor("/api/search?q=quokka", (v) => v.length === 1);
  await sleep(700); // changes in quick succession may be recorded as one
  onDisk((ws) => fs.appendFileSync(path.join(ws, "docs/out/side/new.md"), "\nwombat\n"));
  await waitFor("/api/search?q=wombat", (v) => v.length === 1);
  await send({ route: `/api/items/${enc("docs/out/side/new.md")}/history` });
  onDisk((ws) => fs.rmSync(path.join(ws, "docs/out"), { recursive: true }));
  await waitFor("/api/search?q=wombat", (v) => v.length === 0);
  onDisk((ws) => fs.renameSync(path.join(ws, "docs/open.md"), path.join(ws, "docs/opened.md")));
  await waitFor("/api/tree", (v) => v.files.some((f) => f.path === "docs/opened.md") && !v.files.some((f) => f.path === "docs/open.md"));
  await sleep(500);
  await readAll();

  // Nothing may get lost: folders, odd names and encodings, ids used twice, files other programs delete.
  onDisk((ws) => {
    const files = { "docs/del/a.md": "---\nid: doc-del\n---\n# A", "docs/del/b/c.md": "# C", "docs/del-link.md": "[[doc-del]]", "docs/latin.md": Buffer.from("# Caf\xe9", "latin1"), "docs/same1.md": "---\nid: doc-same\n---\n1", "docs/gs.md": "# Gone outside" };
    for (const [rel, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(ws, rel)), { recursive: true }); fs.writeFileSync(path.join(ws, rel), body); }
  });
  await waitFor("/api/tree", (v) => ["docs/del/b/c.md", "docs/latin.md", "docs/same1.md", "docs/gs.md"].every((p) => v.files.some((f) => f.path === p)));
  onDisk((ws) => fs.writeFileSync(path.join(ws, "docs/same2.md"), "---\nid: doc-same\n---\n2")); // later, because the first of the two gets the id
  await waitFor("/api/tree", (v) => v.files.some((f) => f.path === "docs/same2.md"));
  await sleep(700);
  await send({ method: "DELETE", route: "/api/file?path=docs%2Fdel" });
  await send({ method: "DELETE", route: "/api/file?path=docs%2Fdel&force=1" });
  s.saved.folder = (await (await fetch(`${s.url}/api/trash`, { headers: { "X-JDC-Token": s.tokens.ui } })).json())[0].name;
  await post("/api/trash/restore", { name: "$folder" });
  await send({ route: "/api/items/doc-del" });
  await send({ route: "/api/items/docs%2Flatin.md" });
  await put("/api/items/docs%2Flatin.md", { meta: { status: "draft" } });
  await send({ method: "DELETE", route: "/api/items/docs%2Fsame1.md?force=1" });
  await send({ route: "/api/items/docs%2Fsame2.md" });
  await post("/api/items", { type: "doc", title: "Hidden", path: "build/" });
  await post("/api/file/mkdir", { path: "docs/vendor/x" });
  await post("/api/file/move", { from: "docs/del", to: "docs/target" });
  await post("/api/file/move", { from: "links.json", to: "docs/l.json" });
  await put("/api/file", { path: "docs", content: "a folder is there" });
  onDisk((ws) => fs.rmSync(path.join(ws, "docs/gs.md")));
  await waitFor("/api/trash", (v) => v.some((t) => t.originalPath === "docs/gs.md"));
  await send({ route: "/api/trash" }, (r) => { r.value = r.value.map((t) => `${t.originalPath} ${t.actor}`).sort(); return r; });
  await send({ route: "/api/tree" });

  // Agent review: changes go to a draft, and the person decides.
  await post("/api/review/mode", { enabled: true }, { as: "ui" });
  const wait = (id) => (v) => v.proposal.changes.filter((c) => !id || c.path === id).map((c) => ({ path: c.path, draftRev: c.draftRev, liveRev: c.liveRev, take: c.draftRev ? "draft" : "delete", move: !!c.from }));
  await post("/api/review/submit", { title: "Too early" });
  // The app's own draft from a code scan: all of it or nothing, and only from the app.
  const board = (title) => JSON.stringify({ formatVersion: 1, id: "board-scan", type: "board", title, nodes: [], edges: [] });
  const propose = (body, as = "ui") => post("/api/review/propose", body, { as });
  await propose({ files: [{ path: "boards/scan.board.json", content: board("Scan") }] }, "agent");
  for (const files of [[], [{ path: "web/src/x.ts", content: "x" }], [{ path: "docs/list.md", content: "x" }], [{ path: "docs/list.md", content: "x", ifRevision: "0" }], [{ path: "docs/new.md", content: "# New" }, { path: "docs/../../out.md", content: "x" }]]) await propose({ title: "Refused", files });
  await propose({ title: "Refused", files: [{ path: "boards/scan.board.json", content: board("Scan") }], pins: [{ item: "board-scan", add: ["nope.ts"] }] });
  await send({ route: "/api/review" });
  await propose({ title: "Draft from the code", message: "By the scan", files: [{ path: "boards/scan.board.json", content: board("Scan") }], pins: [{ item: "board-scan", add: ["web/src/session.ts"] }] });
  await propose({ title: "Twice", files: [{ path: "docs/new.md", content: "# New" }] });
  s.saved.scan = (await s.send({ as: "ui", route: "/api/review", save: { scan: wait() } }), s.saved.scan);
  await send({ as: "ui", route: "/api/review?full=1" });
  await post("/api/review/decide", { files: "$scan", kept: ["all"], rejected: [] }, { as: "ui" });
  await post("/api/review/decide", { files: [] });
  await post("/api/items", { type: "doc", title: "Held", id: "doc-held", content: "# Held\n" });
  await put("/api/items/doc-heading", { content: "---\nid: doc-heading\n---\nheld [[doc-held]]\n" });
  await post("/api/items/erd-odd/patch", { ops: [{ op: "add", collection: "entities", value: { id: "h", name: "held" } }] });
  await post("/api/items/erd-odd/patch", { ops: [{ op: "zap" }] });
  await post("/api/links", { from: "doc-held", type: "tests", to: "doc-win" });
  await post("/api/file/move", { from: "docs/windows.md", to: "docs/w/windows.md" });
  await post("/api/file/move", { from: "notes/raw.bin", to: "notes/moved.bin" });
  await send({ method: "DELETE", route: "/api/items/notes%2Fdata.csv?force=1" });
  await put("/api/file", { path: "assets/dot.png", base64: "AAEC" });
  await post("/api/file/mkdir", { path: "docs/held-dir" });
  await pin({ item: "doc-win", add: ["Makefile"] });
  await pin({ item: "doc-code", remove: ["web/src/big.ts"] });
  await post("/api/items/doc-heading/restore", { version: "$version" });
  await readAll();
  await send({ as: "ui", route: "/api/tree" });
  await send({ route: "/api/review" });
  // The person works on: one file the agent has too, one it has not, one new, one gone.
  await put("/api/items/doc-heading", { content: "---\nid: doc-heading\n---\nperson\n" }, { as: "ui" });
  await put("/api/items/doc-list", { meta: { status: "draft" } }, { as: "ui" });
  await post("/api/items", { type: "doc", title: "Mine", id: "doc-mine" }, { as: "ui" });
  await send({ as: "ui", method: "DELETE", route: "/api/items/docs%2Fplan%20b.md?force=1" });
  await send({ route: "/api/tree" });
  await send({ as: "ui", route: "/api/review?full=1" });
  await post("/api/review/submit", { title: "First try", message: "why", why: "# Big\r\n\r\nreason", decisions: "one\n\ntwo", risks: "1. first\n2. second", agent: " Test_ agent " });
  await post("/api/review/send-back", { note: "no" });
  await post("/api/review/send-back", { note: "no", kept: ["a"], rejected: [{ label: "b", note: "c" }] }, { as: "ui" });
  await post("/api/items/erd-odd/patch", { ops: [{ op: "set", key: "description", value: "again" }] });
  await send({ route: "/api/review" });
  { const v = await (await fetch(`${s.url}/api/review`, { headers: { "X-JDC-Token": s.tokens.ui } })).json(); s.saved.all = wait()(v); s.saved.erd = wait("models/odd.erd.json")(v); s.saved.late = [{ ...s.saved.erd[0], draftRev: "0" }]; s.saved.bad = [{ ...s.saved.erd[0], take: "zap" }]; s.saved.text = [{ ...s.saved.erd[0], take: "content", content: "{}", kept: ["New table:\n held", 5, ...Array.from({ length: 30 }, (_, i) => `row ${i}`)] }]; }
  await post("/api/review/decide", { files: "$all" });
  for (const files of ["$late", "$bad", [{ path: "nope", take: "none" }], [], "$text"]) await post("/api/review/decide", { files, kept: ["x"], note: "partly" }, { as: "ui" });
  await send({ route: "/api/review/zap" });
  s.saved.all = s.saved.all.filter((f) => !f.path.endsWith("odd.erd.json"));
  await sleep(1100); // entries are ordered by the second in their name
  await post("/api/review/submit", { why: "second reason" });
  await post("/api/review/decide", { files: "$all", rejected: [{ label: "New  table: x", note: "no\nneed" }, { label: "Moved y" }, null] }, { as: "ui" });

  // The timeline: two entries from the review above, then what the person and the agent may add.
  await send({ route: "/api/timeline" });
  await post("/api/timeline", { title: "Agent while review is on" });
  await post("/api/timeline/zap", {}, { as: "ui" });
  await sleep(1100);
  await post("/api/timeline", { title: ' Say "why" \\ it: [x] ', message: "By hand.\n\n## Not a section", items: ["doc-list", "docs/moved/heading.md", "links.json", "doc-list"] }, { as: "ui", save: { t: (v) => v.id, tPath: (v) => v.path } });
  await post("/api/timeline", { title: "  " }, { as: "ui" });
  await post("/api/timeline", { title: "x", items: ["nope"] }, { as: "ui" });
  await post("/api/timeline/$t/notes", { text: "agent" });
  await post("/api/timeline/$t/notes", { text: "It broke.\n\nFixed later." }, { as: "ui" });
  await post("/api/timeline/$t/notes", { text: "Again." }, { as: "ui" });
  await post("/api/timeline/$t/notes", { text: " " }, { as: "ui" });
  await send({ route: "/api/pack?item=doc-list&mode=review" });
  await post("/api/timeline/doc-list/notes", { text: "x" }, { as: "ui" });
  // Entries do not change, and other files in that folder are ordinary.
  await put("/api/file", { path: "$tPath", content: "x" });
  await put("/api/file", { path: "$tPath", content: "x" }, { as: "ui" });
  await put("/api/file", { path: "Timeline/2026-01-01-000000-x.md", content: "x" }, { as: "ui" });
  await put("/api/items/$t", { meta: { title: "x" } }, { as: "ui" });
  await send({ as: "ui", method: "DELETE", route: "/api/items/$t?force=1" });
  await post("/api/file/move", { from: "timeline", to: "docs/old" }, { as: "ui" });
  await post("/api/file/move", { from: "docs/list.md", to: "timeline/2026-01-01-000000-x.md" }, { as: "ui" });
  await put("/api/file", { path: "timeline/plan.md", content: "# Plan\n" }, { as: "ui" });
  await sleep(1100);
  await post("/api/review/mode", { enabled: false }, { as: "ui" });
  await post("/api/timeline", { title: "Agent alone", agent: "Codex", risks: "some", items: ["doc-win"] });
  await post("/api/review/mode", { enabled: true }, { as: "ui" });
  onDisk((ws) => fs.writeFileSync(path.join(ws, "timeline/2020-01-02-030405-by-hand.md"), "# By hand\r\n\r\n_when_\r\n\r\nText\r\n"));
  await waitFor("/api/search?q=hand&type=timeline", (v) => v.length >= 1 && v.some((x) => x.path.includes("2020")));
  await send({ route: "/api/items/$t" });
  for (const q of ["", "?limit=2", "?limit=0", "?limit=x", "?item=doc-list", "?item=docs/list.md", "?item=gone"]) await send({ as: "ui", route: `/api/timeline${q}` });
  await send({ route: "/api/search?q=reason&type=timeline" }, byText);
  await send({ route: "/api/graph" }, (r) => { r.value = r.value.nodes.filter((n) => n.path?.startsWith("timeline")); return r; });
  await send({ as: "ui", route: "/api/tree" });
  await send({ route: "/api/items/doc-heading/history" });
  // One more stays open, so the draft's own files are compared at the end.
  await post("/api/items", { type: "board", title: "Left waiting", id: "board-left" });

  // Parts of a file: by name, by text, twice, and what cannot be found.
  for (const file of ["web/src/session.ts", "api/src/db.rs", "py/app/models.py", "go/session/session.go", "java/com/shop/db/UserRepo.java", "net/Data/Session.cs", "db/schema.sql", "Makefile", ".env", "docs/code.md", "nope", ""]) await send({ route: `/api/parts?path=${enc(file)}` });
  const inPart = "py/app/models.py", first = CODE[inPart].split(/\r?\n/).find((l) => /^class /.test(l));
  await pin({ item: "doc-list", add: [`${inPart} @ ${first.match(/^class (\w+)/)[1]}`, `${inPart}@${first.slice(0, 9)}`] });
  for (const part of ["zap", "e", "x".repeat(300)]) await pin({ item: "doc-list", add: [`${inPart} @ ${part}`] });
  await pin({ item: "doc-list", remove: [inPart] });
  await pin({ item: "doc-list", check: [inPart] });
  await pin({ item: "doc-list", move: { from: `${inPart} @ zap`, to: inPart } });
  await pin({ item: "doc-list", move: { from: `${inPart} @ ${first.slice(0, 9)}`, to: inPart } });
  await send({ route: "/api/pack?item=doc-list" });
  await pin({ item: "doc-list", remove: [inPart, `${inPart} @ ${first.match(/^class (\w+)/)[1]}`] });

  // Pins on one box, and "Build this" (tests/build.test.mjs starts builds).
  for (const body of [{ item: "board-odd", box: "r", add: ["Makefile"] }, { item: "board-odd", add: ["Makefile"] }, { item: "board-odd", box: "nope", add: ["Makefile"] }, { item: "doc-list", box: "r", add: ["Makefile"] }, { item: "board-odd", box: "r", remove: ["Makefile"] }]) await pin(body);
  for (const as of ["ui", "agent"]) {
    await send({ as, route: "/api/build" });
    await send({ as, method: "POST", route: "/api/build/plan", body: { board: "board-odd", box: "r" } }, (r) => { if (r.value.agents) { r.value.tokens = typeof r.value.tokens; r.value.prompt = typeof r.value.prompt; r.value.plan = typeof r.value.plan; } return r; });
    await post("/api/build/plan", { board: "board-odd", box: "nope" }, { as });
    await post("/api/build/plan", { board: "doc-list", box: "r" }, { as });
    await post("/api/build/start", { plan: "nope", agent: "claude" }, { as });
    await post("/api/build/stop", {}, { as });
  }

  // A new workspace, with the AGENTS.md the service writes.
  s.saved.fresh = path.join(s.dir, "Fresh one");
  const cliFree = (r) => { r.value.manifest && delete r.value.manifest.created; return r; };
  await post("/api/workspace/open", { path: "$fresh", create: true, name: "Fresh" }, {}, cliFree);
  await post("/api/workspace/open", { path: "$fresh/none" });
  await send({ route: "/api/tree" }, (r) => { for (const f of r.value.files) if (f.path === "AGENTS.md") { delete f.rev; delete f.size; } return r; });
  const command = JSON.parse(spawnSync(JDC, ["status"], { env: s.env }).stdout).cli;
  same("AGENTS.md", fs.readFileSync(path.join(s.dir, "Fresh one/AGENTS.md"), "utf8").replaceAll(command, "<jdc>").replace(/\nOn Windows: [\s\S]*?instead of `--ops` or `--data`\.\n/, ""));

  // The command line.
  const cli = (args, input) => { const r = spawnSync(JDC, args, { env: s.env, input }); return { code: r.status, out: r.stdout.toString() }; };
  cli(["open", s.ws]);
  const utf16 = path.join(base, "utf16.json");
  fs.writeFileSync(utf16, Buffer.from('\uFEFF{"op":"set","key":"description","value":"é"}', "utf16le"));
  const submit = ["review", "submit", "--title", "From the command line", "--why", "w", "--risks-file", utf16, "--agent", "Codex"];
  cli(submit);
  for (const args of [[], ["help"], ["tree"], ["status"], ["schema", "list"], ["schema", "get", "erd"], ["search", "sign", "in", "--limit", "2", "--type", "doc"], ["search"], ["item", "list", "--type", "erd"], ["item", "get", "docs/moved/heading.md"], ["item", "get"], ["item", "get", "zz"], ["item", "sql", "erd-odd"], ["item", "sql", "doc-win"], ["item", "zap"], ["item", "update", "doc-win", "--content", "x"], ["item", "meta", "doc-win"], ["item", "patch", "erd-odd", "--ops", "{bad"], ["item", "create", "--title", "x"], ["link", "add", "x"], ["graph", "--focus", "doc-win", "--no-implicit"], ["trace", "--format", "zip"], ["file", "read", "notes/data.csv"], ["file", "zap"], ["zap"], ["trash"], ["item", "history", "doc-win"], ["pack", "session", "flow", "--budget", "8k"], ["pack", "doc-code", "--mode", "zap"], ["pack"], ["impact", "doc-code"], ["impact"], ["pin"], ["pin", "list", "--stale"], ["pin", "list", "doc-code"], ["pin", "check"], ["pin", "add", "doc-code"], ["pin", "add", "doc-code", ".env"], ["pin", "zap"], ["review"], ["review", "zap"], ["timeline"], ["timeline", "--item", "doc-list", "--limit", "1"], ["timeline", "zap"], ["timeline", "add", "--title", "x"], [...submit, "--wait", "1"]]) {
    const r = cli(args);
    let v = r.out; // text, or JSON
    try { v = JSON.parse(r.out); if (v.proposal) delete v.proposal.updatedAt; if (v.error?.message) v.error.message = v.error.message.replace(/(is not valid JSON).*/, "$1"); } catch { /* text */ }
    same(`jdc ${args.join(" ").replace(utf16, "utf16.json")}`, s.neutral({ code: r.code, v }));
  }
  const file = path.join(s.dir, "pack.md"), packed = cli(["pack", "doc-code", "--out", file]);
  same("jdc pack --out", s.neutral({ answer: JSON.parse(packed.out), text: fs.readFileSync(file, "utf8") }));
  same("jdc pin", cli(["pin", "check", "doc-code"]).code);
  same("jdc pin parts", cli(["pin", "parts", "web/src/session.ts"]));
  same("jdc pin move", cli(["pin", "move", "doc-code"]));
  same("jdc patch from a UTF-16 file", cli(["item", "patch", "board-odd", "--ops-file", utf16]).code);
  same("jdc content from standard input", cli(["item", "create", "--type", "doc", "--title", "Piped", "--tags", "a, b", "--content-file", "-"], "# From a pipe é\n").code);

  // Moving the old layout into jdc/: only the person may, and not while something waits for review. The move itself is in layout.test.mjs.
  await send({ route: "/api/workspace/layout" });
  await send({ as: "ui", route: "/api/workspace/layout" });
  await send({ as: "ui", method: "POST", route: "/api/workspace/layout" });

  // Every file, byte by byte. History and trash names hold times, so compare those by content.
  const plain = {}, kept = [];
  for (const [f, body] of Object.entries(s.files())) if (f === ".jdc/review/state.json") { const { base, ...rest } = JSON.parse(body); kept.push(s.neutralText(JSON.stringify([rest, Object.keys(base).sort()]))); } else if (f.startsWith(".jdc/")) kept.push(s.neutralText(`${f.replace(/^(\.jdc\/history\/[^/]+)\/.*__(\w+)(\.\w+)$/, "$1 $2$3")}\n${body}`)); else plain[s.neutralText(`/${f}`).slice(1)] = s.neutralText(body);
  same("list of files", Object.keys(plain).sort());
  for (const f of Object.keys(plain).sort()) same(`file ${f}`, plain[f]);
  same("history and trash", kept.sort());
} finally {
  s.child.kill();
}
if (UPDATE) {
  const first = new Map();
  const lines = answers.map(([label, value], i) => { const text = JSON.stringify(value); if (text.length > 100 && first.has(text)) return JSON.stringify([label, { sameAs: first.get(text) }]); first.set(text, i); return JSON.stringify([label, value]); });
  fs.writeFileSync(RECORDING, `[\n${lines.join(",\n")}\n]\n`);
}
if (!UPDATE && answers.length !== recorded.length) { failures++; console.log(`${answers.length} checks ran, but ${recorded.length} are recorded.`); }
console.log(UPDATE ? `Recorded ${answers.length} answers.` : `${answers.length - failures} of ${answers.length} answers are as recorded.`);
fs.rmSync(base, { recursive: true, force: true, maxRetries: 10 });
process.exit(failures ? 1 : 0);
