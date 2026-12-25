/**
 * The code scan and the drift check (src/scan/): routes, parts, and the way
 * from code to a draft and back to "no difference".
 *
 * Each project is written to a scratch folder and read by the service, because
 * the scan builds on the service's imports and routes.
 */
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { SCHEMAS, checkSemantics, validate } from "../server/schemas.mjs";
import { Workspace } from "../server/workspace.mjs";
import { asText, buildDraft, compare, scanCode } from "../src/scan/scan.mjs";

const base = await fs.mkdtemp(path.join(os.tmpdir(), "jdc-scan-"));
after(() => fs.rm(base, { recursive: true, force: true, maxRetries: 5 }));

let n = 0;
/** Scan a project given as { path: text }. */
async function scan(files) {
  const root = path.join(base, String(n++));
  for (const [rel, text] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), text); }
  const ws = new Workspace(root);
  await ws.scan();
  return scanCode(ws.codeForScan());
}
const routesOf = async (files) => (await scan(files)).routes.map((r) => `${r.method} ${r.path}${r.sure ? "" : " ?"}`);

const EMPTY = { erds: [], docs: [], boards: [] };
const NOTHING_TAKEN = { ids: new Set(), paths: new Set() };
const TODAY = { today: "2026-12-25" };
/** What the canvas is after the person kept a whole draft. */
function kept(canvas, draft) {
  const out = structuredClone(canvas);
  for (const f of draft.files) {
    const type = f.path.endsWith(".erd.json") ? "erd" : f.path.endsWith(".board.json") ? "board" : "doc", list = out[`${type}s`];
    const data = type === "doc" ? undefined : JSON.parse(f.content), id = data?.id ?? /^id: (.+)$/m.exec(f.content)[1];
    const item = { id, path: f.path, title: data?.title ?? id, rev: "2", kind: /^type: (.+)$/m.exec(f.content)?.[1], data, content: data ? undefined : f.content };
    const at = list.findIndex((x) => x.id === id);
    if (at < 0) list.push(item); else list[at] = item;
  }
  return out;
}

const SHOP = {
  "package.json": "{}",
  "src/server.ts": 'import express from "express";\nimport { users } from "./routes/users";\nimport { orders } from "./routes/orders";\nconst app = express();\napp.use("/api/users", users);\napp.use("/api/orders", orders);\n// app.get("/old", x);\napp.get("/health", (_q, r) => r.send("ok"));\n',
  "src/routes/users.ts": 'import { Router } from "express";\nimport { db } from "../db/client";\nexport const users = Router();\nusers.get("/", async (_q, r) => r.json(await db.query("x")));\nusers.route("/:id").get((q, r) => r.json(q)).put((q, r) => r.json(q));\n',
  "src/routes/orders.ts": 'import { Router } from "express";\nimport Stripe from "stripe";\nimport { db } from "../db/client";\nexport const orders = Router();\norders.post("/:id/pay", async (_q, r) => r.json([db, Stripe]));\n',
  "src/db/client.ts": 'import { Pool } from "pg";\nexport const db = new Pool();\n',
  "src/db/schema.sql": "CREATE TABLE users (id serial PRIMARY KEY, email text NOT NULL UNIQUE);\nCREATE TABLE orders (id serial PRIMARY KEY, user_id integer NOT NULL REFERENCES users(id), total numeric(10,2));\n",
  "web/pages/Orders.tsx": "export const pay = (id: string) => fetch(`/api/orders/${id}/pay`, { method: 'POST' });\n",
};

test("a small project: routes with their full address, parts and what they use", async () => {
  const found = await scan(SHOP);
  assert.deepEqual(found.routes.map((r) => `${r.method} ${r.path} ${r.file}`), [
    "POST /api/orders/:id/pay src/routes/orders.ts", "GET /api/users src/routes/users.ts", "GET /api/users/:id src/routes/users.ts", "PUT /api/users/:id src/routes/users.ts", "GET /health src/server.ts",
  ]);
  assert.ok(found.routes.every((r) => r.sure));
  assert.deepEqual(found.outside.map((o) => `${o.kind} ${o.label}`).sort(), ["database PostgreSQL", "external Stripe"]);
  const kinds = Object.fromEntries(found.parts.map((p) => [p.path, p.kind]));
  assert.equal(kinds["web/pages"], "client");
  assert.equal(kinds["src/routes"], "service");
  // An address that one side mentions and the other answers is a guess, and says so by its kind.
  assert.ok(found.lines.some((l) => l.from === "web/pages" && l.to === "src/routes" && l.kind === "HTTP"));
});

test("routes in other frameworks", async () => {
  assert.deepEqual(await routesOf({ "app/api/users/[id]/route.ts": "export async function GET() {}\nexport async function DELETE() {}\n" }), ["DELETE /api/users/[id]", "GET /api/users/[id]"]);
  assert.deepEqual(await routesOf({ "main.py": "from fastapi import FastAPI\nimport items\napp = FastAPI()\napp.include_router(items.router, prefix='/v1')\n", "items.py": "from fastapi import APIRouter\nrouter = APIRouter(prefix='/items')\n@router.get('/{id}')\ndef one(id): ...\n" }), ["GET /v1/items/{id}"]);
  assert.deepEqual(await routesOf({ "app.py": "from flask import Flask\nshop = Flask(__name__)\n@shop.route('/cart', methods=['GET', 'POST'])\ndef cart(): ...\n\ndef example():\n    \"\"\"Use it so:\n\n    @shop.route('/not-real')\n    \"\"\"\n" }), ["GET /cart", "POST /cart"]);
  assert.deepEqual(await routesOf({ "UsersController.cs": '[ApiController]\n[Route("api/[controller]")]\npublic class UsersController : ControllerBase {\n  [HttpGet("{id}")]\n  public User One(int id) => null;\n  [HttpPost]\n  public User Add(User u) => u;\n}\n' }), ["POST /api/Users", "GET /api/Users/{id}"]);
  assert.deepEqual(await routesOf({ "src/users.controller.ts": 'import { Controller, Get } from "@nestjs/common";\n@Controller("users")\nexport class Users {\n  @Get(":id")\n  one() {}\n}\n' }), ["GET /users/:id"]);
  assert.deepEqual(await routesOf({ "routes/api.php": "<?php\nRoute::prefix('v1')->group(function () {\n  Route::get('/posts', [PostController::class, 'index']);\n});\n" }), ["GET /api/v1/posts"]);
  assert.deepEqual(await routesOf({ "config/routes.rb": "Rails.application.routes.draw do\n  namespace :api do\n    resources :posts, only: [:index, :show]\n  end\nend\n" }), ["GET /api/posts", "GET /api/posts/:id"]);
});

test("what is not sure says so, and a page that asks for a route does not answer it", async () => {
  const found = await scan({ "src/users.js": 'const express = require("express");\nconst users = express.Router();\nusers.get("/me", (q, r) => r.end());\nmodule.exports = users;\n', "web/client.js": 'import api from "./api.js";\nexport const all = () => api.get("/things");\n', "web/api.js": "export default {};\n" });
  assert.deepEqual(found.routes.map((r) => [r.method, r.path, r.sure]), [["GET", "/me", false]]);
  assert.match(found.notes.routes.join(), /longer address/);
});

test("a draft of a whole project is valid, points at itself, and leaves no difference", async () => {
  const found = await scan(SHOP), { rows, areas } = compare(found, EMPTY);
  assert.deepEqual(rows.map((r) => [r.id, r.on]), [["erd/new", true], ["api/new", true], ["board/new", true]]);
  assert.deepEqual(Object.values(areas).map((a) => a.state), ["new", "new", "new"]);
  const draft = buildDraft(rows, found, NOTHING_TAKEN, TODAY);
  assert.deepEqual(draft.files.map((f) => f.path).sort(), ["boards/code.board.json", "docs/code-routes.md", "docs/code-scan.md", "models/code.erd.json"]);
  for (const f of draft.files.filter((x) => x.path.endsWith(".json"))) {
    const data = JSON.parse(f.content);
    assert.deepEqual(validate(SCHEMAS[data.type], data), []);
    assert.deepEqual(checkSemantics(data.type, data).filter((p) => p.severity === "error"), []);
  }
  const canvas = kept(EMPTY, draft), erd = canvas.erds[0].data;
  assert.deepEqual(erd.relationships.map((r) => [r.from.cardinality, r.to.cardinality]), [["many", "one"]]);
  assert.equal(canvas.boards[0].data.nodes.find((x) => x.kind === "database").ref, "erd-code");
  assert.ok(canvas.boards[0].data.edges.some((e) => e.label === "HTTP" && e.style === "dashed"));
  assert.deepEqual(draft.pins.find((p) => p.item === "erd-code").add, ["src/db/schema.sql"]);
  assert.match(draft.files.find((f) => f.path === "docs/code-scan.md").content, /What no scan can know/);
  const again = compare(found, canvas);
  assert.deepEqual(again.rows, []);
  assert.deepEqual(Object.values(again.areas).map((a) => a.state), ["compared", "compared", "compared"]);
});

test("drift: each change in the code is one row, and taking the rows over leaves none", async () => {
  const before = await scan(SHOP), canvas = kept(EMPTY, buildDraft(compare(before, EMPTY).rows, before, NOTHING_TAKEN, TODAY));
  // Something the person planned and drew by hand.
  canvas.erds[0].data.entities.push({ id: "ent-plan", name: "coupons", x: 0, y: 900, fields: [{ id: "f-plan", name: "id" }] });
  canvas.erds[0].data.entities[0].custom = "stays";
  const after = await scan({
    ...SHOP,
    "src/db/schema.sql": SHOP["src/db/schema.sql"].replace("email text NOT NULL UNIQUE", "email varchar(200) NOT NULL UNIQUE, name text").replace(", total numeric(10,2)", "") + "CREATE TABLE lines (id serial PRIMARY KEY, order_id integer REFERENCES orders(id));\n",
    "src/routes/users.ts": SHOP["src/routes/users.ts"].replace('users.get("/"', 'users.delete("/"'),
    "jobs/mail.ts": 'import nodemailer from "nodemailer";\nimport { db } from "../src/db/client";\nexport const mail = () => nodemailer.createTransport(db);\n',
  });
  const { rows } = compare(after, canvas), short = rows.map((r) => `${r.change} ${r.label}${r.on ? "" : " (not ticked)"}`);
  assert.deepEqual(short.sort(), [
    "add DELETE /api/users", "add jobs", "add jobs → Email", "add jobs → src/db", "add lines", "add users.name", "change users.email",
    "remove GET /api/users", "remove coupons (not ticked)", "remove orders.total (not ticked)",
  ].sort());

  const next = kept(canvas, buildDraft(rows.filter((r) => r.on), after, NOTHING_TAKEN, TODAY)), erd = next.erds[0].data;
  assert.deepEqual(validate(SCHEMAS.erd, erd), []);
  assert.equal(erd.entities[0].custom, "stays");
  assert.ok(erd.entities.some((e) => e.name === "coupons"), "what only the canvas has stays");
  assert.equal(erd.relationships.length, 2);
  assert.deepEqual(compare(after, next).rows.map((r) => r.label).sort(), ["coupons", "orders.total"]);
  // The rows that were not ticked can be taken over too.
  const rest = kept(next, buildDraft(compare(after, next).rows, after, NOTHING_TAKEN, TODAY));
  assert.deepEqual(compare(after, rest).rows, []);
  assert.match(asText(rows, after), /On the canvas, not in the code: `coupons`/);
});

test("an ERD and an API document written by hand are compared by meaning", async () => {
  const found = await scan(SHOP);
  const erd = { id: "e", path: "models/shop.erd.json", title: "Shop", rev: "1", data: { formatVersion: 1, id: "e", type: "erd", title: "Shop", entities: [
    { id: "a", name: "User", x: 0, y: 0, fields: [{ id: "a1", name: "id", type: "int", pk: true }, { id: "a2", name: "Email", type: "varchar(255)" }] },
    { id: "b", name: "Order", x: 300, y: 0, fields: [{ id: "b1", name: "id", type: "int", pk: true }, { id: "b2", name: "userId", type: "int" }, { id: "b3", name: "total", type: "text" }] },
  ], relationships: [] } };
  const doc = { id: "d", path: "docs/api.md", title: "API", rev: "1", kind: "api", content: "---\nid: d\ntype: api\n---\n# API\n\n`GET /health`, `GET /api/users/{id}`, `PUT /api/users/{id}`, `GET /api/users`, `POST /api/orders/{id}/pay`, `DELETE /api/users/{id}`\n" };
  const { rows } = compare(found, { erds: [erd], docs: [doc], boards: [] });
  assert.deepEqual(rows.filter((r) => r.area !== "board").map((r) => [r.change, r.label, r.on, r.fix]), [["change", "Order.total", true, true], ["remove", "DELETE /api/users/{id}", false, false]]);
});

test("nothing found is not the same as nothing there", async () => {
  const none = compare(await scan({ "main.go": "package main\n\nfunc main() {}\n" }), { ...EMPTY, erds: [{ id: "e", path: "e.erd.json", title: "E", rev: "1", data: { entities: [] } }] });
  assert.equal(none.areas.erd.state, "unknown");
  assert.equal(none.areas.api.state, "none");
  assert.deepEqual(none.rows.map((r) => r.id), ["board/new"]);
  // The code talks to a database, but in a way that no reader knows.
  const hidden = compare(await scan({ "db.js": 'import pg from "pg";\nexport const db = new pg.Pool();\n', "a.js": 'import { db } from "./db.js";\ndb.query("select 1");\n' }), EMPTY);
  assert.match(hidden.areas.erd.why, /PostgreSQL.*could not read how its tables are defined/);
  const nothing = compare(await scan({ "notes.txt": "hello" }), EMPTY);
  assert.deepEqual(nothing.rows, []);
  assert.deepEqual(buildDraft([], await scan({}), NOTHING_TAKEN, TODAY), { files: [], pins: [] });
});

test("names that are taken get a number", async () => {
  const found = await scan(SHOP);
  const draft = buildDraft(compare(found, EMPTY).rows, found, { ids: new Set(["board-code"]), paths: new Set(["models/code.erd.json"]) }, TODAY);
  assert.ok(draft.files.some((f) => f.path === "models/code-2.erd.json"));
  assert.equal(JSON.parse(draft.files.find((f) => f.path === "boards/code.board.json").content).id, "board-code-2");
});
