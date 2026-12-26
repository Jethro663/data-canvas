/** Pinned code, stale marks, packs and the impact check (code, pins, pack and impact in desktop/core/src). Unit tests of the readers are in code.rs. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReview } from "../src/review/pieces.mjs";
import { openWorkspace } from "./service.mjs";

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
  const ws = await openWorkspace({ files: { ...FILES, ...more }, init: false });
  try { await run(ws); } finally { await ws.done(); }
}
const write = (ws, rel, text) => ws.writeRaw(rel, text);
const states = (pins) => Object.fromEntries(pins.files.map((f) => [f.path, f.state]));
const stale = async (ws) => (await ws.tree()).files.filter((f) => f.stale).map((f) => f.path);
const paths = (rows) => rows.map((r) => r.path);

test("an item is stale from the moment its pinned code changes until someone checks it", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/login.ts", "src/session.ts"] }, "agent");
  assert.deepEqual(await stale(ws), []);
  await write(ws, "src/login.ts", FILES["src/login.ts"].replaceAll("\n", "\r\n"));
  assert.deepEqual(await stale(ws), [], "new line endings are not a change");
  await write(ws, "src/login.ts", "export const login = 2;\n");
  assert.deepEqual(await stale(ws), ["docs/login.md"]);
  assert.deepEqual(states(await ws.pins("doc-login")), { "src/login.ts": "changed", "src/session.ts": "ok" });
  await ws.changePins({ item: "doc-login", check: true }, "ui");
  assert.deepEqual(await stale(ws), []);
}));

test("a moved file is followed, a deleted one is reported", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/login.ts", "src/session.ts"] }, "ui");
  await ws.move("src/login.ts", "src/auth/login.ts", "ui");
  assert.equal((await ws.pins("doc-login")).files[0].now, "src/auth/login.ts");
  assert.deepEqual(await stale(ws), []);
  await ws.deleteItem("src/session.ts", { actor: "ui", force: true });
  assert.deepEqual(await stale(ws), ["docs/login.md"]);
  assert.ok((await ws.problems()).some((p) => /src\/session\.ts/.test(p.message)));
  await ws.changePins({ item: "doc-login", check: true }, "ui");
  assert.deepEqual(states(await ws.pins("doc-login")), { "src/auth/login.ts": "ok", "src/session.ts": "missing" }, "checking does not hide a missing file");
}));

const AUTH = `import { db } from "./db";

/** Signs a person in. */
export function loginUser(name) {
  return db.find(name);
}

export class Session {
  close() {
    const save = () => {
      db.write();
    };
    save();
  }
}

export function other() {
  return "sk-ant-api03-a1B2c3D4a1B2c3D4a1B2c3D4a1B2c3D4";
}
`;
const auth = { "src/auth.js": AUTH };
const only = async (ws) => (await ws.pins("doc-login")).files[0];

test("a pinned function makes the item stale only when that function changes", () => workspace(async (ws) => {
  const made = await ws.changePins({ item: "doc-login", add: ["src/auth.js @ loginUser"] }, "agent");
  assert.deepEqual([made.files[0].path, made.files[0].part, made.files[0].lines], ["src/auth.js", "loginUser", [3, 6]]);
  await write(ws, "src/auth.js", `// A new first line.\n${AUTH.replace("sk-ant", "x")}`);
  assert.deepEqual([await stale(ws), (await only(ws)).lines], [[], [4, 7]], "a change elsewhere does not count");
  await write(ws, "src/auth.js", AUTH.replace("db.find(name)", "db.find(name, 1)"));
  assert.deepEqual([await stale(ws), (await only(ws)).state], [["docs/login.md"], "changed"]);
  await ws.changePins({ item: "doc-login", check: ["src/auth.js"] }, "ui");
  assert.deepEqual([await stale(ws), (await only(ws)).part], [[], "loginUser"], "still about the function");
}, auth));

test("a renamed function is asked about, and saying where it went does not hide a change", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/auth.js @ loginUser"] }, "agent");
  await write(ws, "src/auth.js", AUTH.replace("loginUser", "signIn"));
  let pin = await only(ws);
  assert.deepEqual([pin.state, pin.maybe, await stale(ws)], ["lost", ["signIn"], ["docs/login.md"]]);
  assert.ok((await ws.problems()).some((p) => /loginUser/.test(p.message)));
  await ws.changePins({ item: "doc-login", check: true }, "ui");
  assert.equal((await only(ws)).state, "lost", "checking does not hide it");
  const move = { from: "src/auth.js @ loginUser", to: "src/auth.js @ signIn" };
  await ws.changePins({ item: "doc-login", move }, "ui");
  assert.deepEqual([(await only(ws)).part, await stale(ws)], ["signIn", []], "only the name changed");
  await write(ws, "src/auth.js", AUTH.replace("loginUser", "enter").replace("db.find", "db.get"));
  pin = await only(ws);
  assert.deepEqual([pin.state, pin.maybe], ["lost", undefined]);
  await ws.changePins({ item: "doc-login", move: { from: move.to, to: "src/auth.js @ enter" } }, "ui");
  assert.deepEqual([(await only(ws)).state, await stale(ws)], ["changed", ["docs/login.md"]], "the code changed too");
}, auth));

test("a function that moved to another file or class is followed", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/auth.js @ close"] }, "agent");
  assert.equal((await only(ws)).part, "Session.close");
  const [before, body] = [AUTH.indexOf("export class"), AUTH.indexOf("export function other")];
  await write(ws, "src/auth.js", AUTH.slice(0, before) + AUTH.slice(body));
  assert.equal((await only(ws)).state, "lost");
  await write(ws, "src/session2.js", AUTH.slice(before, body).replace("Session", "Visit"));
  const pin = await only(ws);
  assert.deepEqual([pin.state, pin.now, pin.partNow, await stale(ws)], ["moved", "src/session2.js", "Visit.close", []]);
  await ws.changePins({ item: "doc-login", check: true }, "ui");
  assert.deepEqual([(await only(ws)).path, (await only(ws)).part, (await only(ws)).state], ["src/session2.js", "Visit.close", "ok"]);
}, auth));

test("a whole file can be narrowed to a part, found by its text when it has no name", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/auth.js"] }, "ui");
  await ws.changePins({ item: "doc-login", move: { from: "src/auth.js", to: "src/auth.js @ const save =" } }, "ui");
  const pin = await only(ws);
  assert.deepEqual([pin.part, pin.lines, pin.state], ["const save =", [10, 12], "ok"]);
  assert.equal(JSON.parse((await ws.readItem("pins/doc-login.json")).content).files[0].match, "text");
  await write(ws, "src/auth.js", AUTH.replace("db.find", "db.get"));
  assert.deepEqual(await stale(ws), []);
  await ws.changePins({ item: "doc-login", remove: ["src/auth.js @ const save ="] }, "ui");
  assert.deepEqual((await ws.pins("doc-login")).files, []);
  for (const part of ["nothing", "db.", "sk-ant-api03-a1B2c3D4a1B2c3D4a1B2c3D4a1B2c3D4"]) await assert.rejects(ws.changePins({ item: "doc-login", add: [`src/auth.js @ ${part}`] }, "ui"), part);
}, auth));

test("a pack holds only the pinned part, and not the rest of its file", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/auth.js @ loginUser", "src/auth.js @ other"] }, "ui");
  const pack = await ws.pack({ item: "doc-login" });
  assert.deepEqual(paths(pack.included).filter((p) => p.startsWith("src/auth.js")), ["src/auth.js @ loginUser", "src/auth.js @ other"]);
  assert.match(pack.text, /Lines 3 to 6 of 20/);
  assert.ok(pack.text.includes("Signs a person in") && !pack.text.includes("class Session") && !pack.text.includes("sk-ant"));
}, auth));

test("items about different functions of one file do not count as sharing code", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/auth.js @ loginUser"] }, "ui");
  await ws.changePins({ item: "doc-rule", add: ["src/auth.js @ other"] }, "ui");
  const also = async () => (await ws.impact("doc-login")).mayBreak.items.filter((i) => /also describes/.test(i.why)).map((i) => i.id);
  assert.deepEqual(await also(), []);
  await ws.changePins({ item: "doc-rule", add: ["src/auth.js"] }, "ui");
  assert.deepEqual(await also(), ["doc-rule"]);
}, auth));

test("files with secrets and canvas items cannot be pinned", () => workspace(async (ws) => {
  for (const add of [".env", "docs/rule.md", "../x.ts", "none.ts"]) await assert.rejects(ws.changePins({ item: "doc-login", add: [add] }, "agent"));
  assert.deepEqual(await ws.pins(), []);
}));

test("impact names what to read, what may break and which tests to run, with reasons", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/login.ts"] }, "ui");
  const item = await ws.impact("doc-login");
  assert.deepEqual(paths(item.reRead.items), ["docs/rule.md"]);
  assert.deepEqual(paths(item.mayBreak.code), ["src/routes.ts"]);
  assert.deepEqual([paths(item.tests.files), paths(item.tests.plans)], [["tests/login.test.ts"], ["docs/plan.md"]]);
  const deep = await ws.impact("src/session.ts");
  assert.deepEqual(paths(deep.mayBreak.code), ["src/login.ts", "src/routes.ts"], "through another file too");
  assert.ok(deep.mayBreak.code.every((r) => r.why.startsWith("imports ")));
}));

test("a pack holds the item, its links and code, and no secrets", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/login.ts"] }, "ui");
  const pack = await ws.pack({ item: "login" });
  assert.equal(pack.item.id, "doc-login");
  assert.deepEqual(pack.included.slice(0, 2).map((x) => [x.section, x.path]), [["The item", "docs/login.md"], ["Pinned code", "src/login.ts"]]);
  assert.ok(paths(pack.included).includes("docs/rule.md") && paths(pack.included).includes("src/routes.ts"));
  assert.ok(!pack.text.includes("hunter2") && !pack.text.includes("topsecret") && !pack.text.includes("made by a tool"));
  assert.equal(pack.secretsRemoved, 1);
  assert.match(pack.text, /## Tests to run\n\n- `tests\/login\.test\.ts`/);
  await ws.send("POST", "/api/timeline", { title: "Shorter sessions", message: "A tablet was shared.", items: ["doc-login"] });
  assert.ok((await ws.pack({ item: "doc-login" })).text.includes("A tablet was shared."));
  assert.ok((await ws.pack({ item: "doc-login", mode: "fix" })).included.some((x) => x.section === "Tests"));
}));

/** The estimate of tokens_of in code.rs. */
const tokensOf = (text) => Math.ceil((Buffer.byteLength(text) * 2) / 7);
test("a pack never goes over its budget", () => workspace(async (ws) => {
  await ws.changePins({ item: "doc-login", add: ["src/login.ts", "src/huge.ts"] }, "ui");
  for (const budget of ["2000", "2500", "4k", "9k", "64k"]) for (const mode of ["build", "fix", "review"]) {
    const pack = await ws.pack({ item: "doc-login", budget, mode });
    assert.ok(tokensOf(pack.text) <= pack.budget && pack.tokens === tokensOf(pack.text), `${budget}: ${pack.tokens}`);
    assert.equal(pack.included[0]?.path, "docs/login.md");
    if (budget === "9k") assert.equal(pack.included.find((x) => x.path === "src/huge.ts").how, "outline");
  }
}, { "docs/login.md": FILES["docs/login.md"] + "A line about the login, é.\n".repeat(3000), "src/huge.ts": Array.from({ length: 200 }, (_, i) => `export function login${i}() {\n${"  work();\n".repeat(60)}}`).join("\n") }));

test("budgets are checked", () => workspace(async (ws) => {
  for (const [given, budget] of [[undefined, 32000], ["32k", 32000], ["2000", 2000]]) assert.equal((await ws.pack({ item: "doc-login", budget: given })).budget, budget);
  for (const bad of ["0", "1e4", "-5", "12", "many"]) await assert.rejects(ws.pack({ item: "doc-login", budget: bad }), { code: "INVALID_INPUT" });
}));

test("a pack leaves out code that matches only what the whole project is called", () => workspace(async (ws) => {
  const found = await (await ws.pack({ item: "doc-cart" })).included.filter((x) => x.section === "Matching code").map((x) => x.path);
  assert.deepEqual(found, ["Shop.Core/Cart.cs"]);
}, { "docs/cart.md": "---\nid: doc-cart\ntitle: Shop core cart\n---\nAdds things.\n", "Shop.Core/Cart.cs": "class Cart {}\n", ...Object.fromEntries(["Mail", "Tax", "Stock", "Price", "Login", "Report", "Theme", "Clock", "Audit"].map((n) => [`Shop.Core/${n}.cs`, `class ${n} {}\n`])) }));

test(".gitignore rules decide which code is left out", () => workspace(async (ws) => {
  const seen = (await ws.codeForScan()).files.map((f) => f.path).filter((p) => p.startsWith("g/"));
  assert.deepEqual(seen.sort(), ["g/a/keep.gen.ts", "g/tmp/c.ts", "g/web/made/a.ts"]);
}, { "g/.gitignore": "/made\n*.gen.ts\n!keep.gen.ts\nlogs/\n", "g/web/.gitignore": "tmp\n", ...Object.fromEntries(["made/a.ts", "web/made/a.ts", "x.gen.ts", "a/keep.gen.ts", "a/logs/b.ts", "web/tmp/c.ts", "tmp/c.ts"].map((p) => [`g/${p}`, `export const x = "${p}";\n`])) }));

test("each pinned file is its own piece in a review", () => {
  const file = (...paths) => JSON.stringify({ formatVersion: 1, item: "doc-login", files: paths.map((p) => ({ id: `pin-${p}`, path: p, fingerprint: "0", checked: null, by: "agent" })) });
  const r = buildReview([{ path: "pins/doc-login.json", type: "pins", from: null, id: null, title: "Pinned code", change: "modified", draftRev: "d", liveRev: "l", binary: false, base: file("a.ts"), draft: file("a.ts", "b.ts", "c.ts"), live: file("a.ts") }]);
  assert.deepEqual(r.pieces.map((p) => p.label), ["b.ts", "c.ts"]);
  const part = (part, more) => file("a.ts").replace('"path":"a.ts"', `"path":"a.ts","part":"${part}"`).replace('"checked":null', more ?? '"checked":null');
  const [moved] = buildReview([{ path: "pins/doc-login.json", type: "pins", from: null, id: null, title: "Pinned code", change: "modified", draftRev: "d", liveRev: "l", binary: false, base: file("a.ts"), draft: part("login"), live: file("a.ts") }]).pieces;
  assert.deepEqual([moved.label, moved.details], ["a.ts @ login", [{ key: "place", before: "a.ts", after: "a.ts @ login" }]]);
});
