/** Pinned code, stale marks, packs and the impact check (server/code, pins, pack and impact). */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Workspace } from "../server/workspace.mjs";
import { ImportFinder, gitignore, isSecretFile, redact, symbolsOf, tokensOf } from "../server/code.mjs";
import { addEntry } from "../server/timeline.mjs";
import { parseBudget } from "../server/pack.mjs";
import { buildReview } from "../src/review/pieces.mjs";

const FILES = {
  "docs/login.md": "---\nid: doc-login\ntitle: Login\n---\n# Login\n\nPOST /api/login starts a session.\n",
  "docs/rule.md": "---\nid: doc-rule\ntitle: Cookie rule\n---\nCookies only.\n",
  "docs/plan.md": "---\nid: doc-plan\ntitle: Login checks\n---\nTry it.\n",
  "links.json": JSON.stringify({ formatVersion: 1, links: [{ id: "l1", from: "doc-login", type: "decided_by", to: "doc-rule" }, { id: "l2", from: "doc-plan", type: "tests", to: "doc-login" }] }),
  "src/login.ts": "import { start } from './session';\nconst password = \"hunter2hunter2\";\nexport function login() { return start(); }\n",
  "src/session.ts": "export function start() { return 1; }\n",
  "src/routes.ts": "import { login } from './login';\napp.post('/api/login', login);\n",
  "tests/login.test.ts": "import { login } from '../src/login';\n",
  "build/login.ts": "export const login = 'made by a tool';\n",
  ".gitignore": "build/\n", ".env": "TOKEN=topsecretvalue1\n",
};

async function workspace(run, more = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "jdc-code-"));
  for (const [rel, text] of Object.entries({ ...FILES, ...more })) { await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), text); }
  const ws = new Workspace(root);
  await ws.open();
  try { await run(ws, root); } finally { ws.close(); await fs.rm(root, { recursive: true, force: true }); }
}
const write = (ws, rel, text) => ws.writeRaw(rel, Buffer.from(text), { actor: "ui" });
const states = (pins) => Object.fromEntries(pins.files.map((f) => [f.path, f.state]));
const stale = (ws) => ws.tree().files.filter((f) => f.stale).map((f) => f.path);
const paths = (rows) => rows.map((r) => r.path);

test("an item is stale from the moment its pinned code changes until someone checks it", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/login.ts", "src/session.ts"] }, "agent");
  assert.deepEqual(stale(ws), []);
  await write(ws, "src/login.ts", FILES["src/login.ts"].replaceAll("\n", "\r\n"));
  assert.deepEqual(stale(ws), [], "new line endings are not a change");
  await write(ws, "src/login.ts", "export const login = 2;\n");
  assert.deepEqual(stale(ws), ["docs/login.md"]);
  assert.deepEqual(states(ws.pins("doc-login")), { "src/login.ts": "changed", "src/session.ts": "ok" });
  await ws.changePins({ item: "doc-login", check: true }, "ui");
  assert.deepEqual(stale(ws), []);
}));

test("a moved file is followed, a deleted one is reported", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/login.ts", "src/session.ts"] }, "ui");
  await ws.move("src/login.ts", "src/auth/login.ts", "ui");
  assert.equal(ws.pins("doc-login").files[0].now, "src/auth/login.ts");
  assert.deepEqual(stale(ws), []);
  await ws.deleteItem("src/session.ts", { actor: "ui", force: true });
  assert.deepEqual(stale(ws), ["docs/login.md"]);
  assert.ok(ws.problems().some((p) => /src\/session\.ts/.test(p.message)));
  await ws.changePins({ item: "doc-login", check: true }, "ui");
  assert.deepEqual(states(ws.pins("doc-login")), { "src/auth/login.ts": "ok", "src/session.ts": "missing" }, "checking does not hide a missing file");
}));

test("files with secrets and canvas items cannot be pinned", () => workspace(async (ws) => {
  for (const add of [".env", "docs/rule.md", "../x.ts", "none.ts"]) await assert.rejects(ws.changePins({ item: "doc-login", add: [add] }, "agent"));
  assert.deepEqual(ws.pins(), []);
}));

test("impact names what to read, what may break and which tests to run, with reasons", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/login.ts"] }, "ui");
  const item = ws.impact("doc-login");
  assert.deepEqual(paths(item.reRead.items), ["docs/rule.md"]);
  assert.deepEqual(paths(item.mayBreak.code), ["src/routes.ts"]);
  assert.deepEqual([paths(item.tests.files), paths(item.tests.plans)], [["tests/login.test.ts"], ["docs/plan.md"]]);
  const deep = ws.impact("src/session.ts");
  assert.deepEqual(paths(deep.mayBreak.code), ["src/login.ts", "src/routes.ts"], "through another file too");
  assert.ok(deep.mayBreak.code.every((r) => r.why.startsWith("imports ")));
}));

test("a pack holds the item, its links and code, and no secrets", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/login.ts"] }, "ui");
  const pack = ws.pack({ item: "login" });
  assert.equal(pack.item.id, "doc-login");
  assert.deepEqual(pack.included.slice(0, 2).map((x) => [x.section, x.path]), [["The item", "docs/login.md"], ["Pinned code", "src/login.ts"]]);
  assert.ok(paths(pack.included).includes("docs/rule.md") && paths(pack.included).includes("src/routes.ts"));
  assert.ok(!pack.text.includes("hunter2") && !pack.text.includes("topsecret") && !pack.text.includes("made by a tool"));
  assert.equal(pack.secretsRemoved, 1);
  assert.match(pack.text, /## Tests to run\n\n- `tests\/login\.test\.ts`/);
  await addEntry(ws, { title: "Shorter sessions", why: "A tablet was shared.", source: "note", by: null, changes: [{ type: "doc", id: "doc-login", title: "Login", path: "docs/login.md" }] });
  assert.ok(ws.pack({ item: "doc-login" }).text.includes("A tablet was shared."));
  assert.ok(ws.pack({ item: "doc-login", mode: "fix" }).included.some((x) => x.section === "Tests"));
}));

test("a pack never goes over its budget", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/login.ts", "src/huge.ts"] }, "ui");
  for (const budget of ["2000", "2500", "4k", "9k", "64k"]) for (const mode of ["build", "fix", "review"]) {
    const pack = ws.pack({ item: "doc-login", budget, mode });
    assert.ok(tokensOf(pack.text) <= pack.budget && pack.tokens === tokensOf(pack.text), `${budget}: ${pack.tokens}`);
    assert.equal(pack.included[0]?.path, "docs/login.md");
    if (budget === "9k") assert.equal(pack.included.find((x) => x.path === "src/huge.ts").how, "outline");
  }
}, { "docs/login.md": FILES["docs/login.md"] + "A line about the login, é.\n".repeat(3000), "src/huge.ts": Array.from({ length: 200 }, (_, i) => `export function login${i}() {\n${"  work();\n".repeat(60)}}`).join("\n") }));

test("budgets are checked", () => {
  assert.deepEqual([undefined, "32k", "2000"].map(parseBudget), [32000, 32000, 2000]);
  for (const bad of ["0", "1e4", "-5", "12", "many"]) assert.throws(() => parseBudget(bad), { code: "INVALID_INPUT" });
});

test("secrets are replaced; references to them stay", () => {
  const hidden = (s, rel = "a.ts") => redact(rel, s).text;
  // A budget of tokens is a number, not a token.
  for (const plain of ['TokenBudget = "unlimited"', 'token_count: "three hundred"']) assert.equal(hidden(plain), plain);
  assert.equal(hidden('tokenLimitKey = "abcdef123"'), 'tokenLimitKey = "[removed]"');
  // Put together here, so that scanners of this repository do not take the samples for real keys.
  for (const key of ["AKIA" + "IOSFODNN7EXAMPLE", "ghp_" + "a1B2".repeat(9), "sk-" + "ant-api03-" + "a1B2c3D4".repeat(5)]) assert.equal(hidden(`use(${key})`), "use([removed])");
  assert.equal(hidden("url: postgres://me:pass1234@host/db", "a.yaml").includes("pass1234"), false);
  assert.equal(hidden("a\n-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\nb"), "a\n[removed]\nb");
  for (const fine of ["token: process.env.TOKEN", "password: ${DB_PASSWORD}", "const tokens = countTokens(text);"]) assert.equal(hidden(fine), fine);
  assert.equal(hidden("password: ${DB_PASSWORD}", "a.yaml"), "password: ${DB_PASSWORD}");
  assert.deepEqual([".env", "a/.env.local", "id_rsa", "server.pem", ".env.example", "src/env.ts"].map(isSecretFile), [true, true, true, true, false, false]);
});

test("names and imports are found in several languages", () => {
  const names = (rel, text) => symbolsOf(rel, text).map((s) => s.name);
  assert.deepEqual(names("a.rs", "pub(crate) async fn read_all() {}"), ["read_all"]);
  assert.deepEqual(names("a.py", "class A:\n    def go(self):"), ["A", "go"]);
  const files = new ImportFinder(["src/lib.rs", "src/db/mod.rs", "app/a.py", "app/b.py", "web/src/x.ts", "web/src/y/index.ts"].map((path) => ({ path, text: "" })));
  assert.deepEqual(files.importsOf("src/lib.rs", "use crate::db::{Pool, self};"), ["src/db/mod.rs"]);
  assert.deepEqual(files.importsOf("app/a.py", "from .b import c"), ["app/b.py"]);
  assert.deepEqual(files.importsOf("web/src/x.ts", "import z from './y'\nimport react from 'react'"), ["web/src/y/index.ts"]);
});

test("C#, Java and Kotlin files use the files whose types they name", () => {
  const code = Object.entries({
    "Core/User.cs": "\uFEFFnamespace Shop.Core;\npublic sealed record User(int Id);\n",
    "Core/Data/Store.cs": "namespace Shop.Core.Data;\npublic partial class Store { public User Find() => null; }\n",
    "Other/User.cs": "namespace Other;\nclass User {}\n",
    "App/Global.cs": "global using Shop.Core.Data;\n",
    "App/Main.cs": "namespace App;\n// asks the User\nclass Main { Store s; }\n",
    "App/Full.cs": "namespace App;\nclass Full { Shop.Core.User u; }\n",
    "j/a/Order.java": "package a;\npublic class Order {}\n", "j/a/Cart.java": "package a;\nclass Cart { Order o; }\n", "j/b/Order.kt": "package b\ndata class Order(val id: Int)\n",
  }).map(([path, text]) => ({ path, text }));
  const files = new ImportFinder(code), of = (rel) => files.importsOf(rel, code.find((f) => f.path === rel).text);
  assert.deepEqual(of("Core/Data/Store.cs"), ["Core/User.cs"], "a namespace around its own, and not the User of another project");
  assert.deepEqual(of("App/Main.cs"), ["Core/Data/Store.cs"], "through a global using; a comment does not count");
  assert.deepEqual(of("App/Full.cs"), ["Core/User.cs"]);
  assert.deepEqual(of("j/a/Cart.java"), ["j/a/Order.java"]);
});

test("a pack leaves out code that matches only what the whole project is called", () => workspace(async (ws) => {
  const found = ws.pack({ item: "doc-cart" }).included.filter((x) => x.section === "Matching code").map((x) => x.path);
  assert.deepEqual(found, ["Shop.Core/Cart.cs"]);
}, { "docs/cart.md": "---\nid: doc-cart\ntitle: Shop core cart\n---\nAdds things.\n", "Shop.Core/Cart.cs": "class Cart {}\n", ...Object.fromEntries(["Mail", "Tax", "Stock", "Price", "Login", "Report", "Theme", "Clock", "Audit"].map((n) => [`Shop.Core/${n}.cs`, `class ${n} {}\n`])) }));

test(".gitignore rules decide which code is left out", () => {
  const ignored = gitignore([[".gitignore", "/dist\n*.gen.ts\n!keep.gen.ts\nlogs/\n"], ["web/.gitignore", "tmp\n"]]);
  assert.deepEqual(["dist/a.ts", "web/dist/a.ts", "x.gen.ts", "a/keep.gen.ts", "a/logs/b.ts", "web/tmp/c.ts", "tmp/c.ts"].map(ignored), [true, false, true, false, true, true, false]);
});

test("each pinned file is its own piece in a review", () => {
  const file = (...paths) => JSON.stringify({ formatVersion: 1, item: "doc-login", files: paths.map((p) => ({ id: `pin-${p}`, path: p, fingerprint: "0", checked: null, by: "agent" })) });
  const r = buildReview([{ path: "pins/doc-login.json", type: "pins", from: null, id: null, title: "Pinned code", change: "modified", draftRev: "d", liveRev: "l", binary: false, base: file("a.ts"), draft: file("a.ts", "b.ts", "c.ts"), live: file("a.ts") }]);
  assert.deepEqual(r.pieces.map((p) => p.label), ["b.ts", "c.ts"]);
});
