/**
 * Takes every picture on the front page (docs/site/index.html) and in the README
 * from the real app, so they can be taken again after the app changes.
 *
 * It copies examples/sample-design to a temporary folder, starts the app on it,
 * lets `jdc` propose a change the way an agent does, reviews that change in the
 * browser and photographs each step. Your own workspaces are not touched.
 *
 * Usage:  npm run build && node docs/site/shots.mjs
 * Needs Playwright with Chromium. JDC_PLAYWRIGHT names the folder that holds
 * node_modules/playwright, as in tests/ui-smoke.mjs.
 */
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { programs } from "../../desktop/service.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const OUT = path.join(HERE, "img");
const PORT = 4971;
const load = createRequire(path.resolve(process.env.JDC_PLAYWRIGHT || REPO, "x.js"));
const { chromium } = load("playwright");

const base = await fs.mkdtemp(path.join(os.tmpdir(), "jdc-shots-"));
const ws = path.join(base, "my-project");
await fs.cp(path.join(REPO, "examples", "sample-design"), ws, { recursive: true });
await fs.mkdir(OUT, { recursive: true });

// Its own state and runtime folders, so a copy of the app you have open is left alone.
const env = { ...process.env, JDC_RUNTIME_DIR: path.join(base, "runtime"), JDC_STATE_DIR: path.join(base, "state") };
const ready = await programs();
const app = spawn(ready.service, [ws, "--no-open", "--port", String(PORT), "--dist", path.join(REPO, "dist")], { env, stdio: "ignore" });
const jdc = (...args) => {
  const r = spawnSync(ready.jdc, args, { env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`jdc ${args[0]} ${args[1]}: ${r.stdout || r.stderr}`);
  return JSON.parse(r.stdout);
};

let browser;
try {
  for (let i = 0; ; i++) {
    try { jdc("status"); break; } catch (err) { if (i > 40) throw err; await new Promise((r) => setTimeout(r, 250)); }
  }
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
  page.setDefaultTimeout(10000);
  const shot = async (name, target = page) => {
    await target.mouse.move(640, 4); // away from anything that shows a tooltip
    await target.waitForTimeout(700); // let panels and diagrams settle
    await target.screenshot({ path: path.join(OUT, `${name}.jpg`), type: "jpeg", quality: 82 });
    console.log(`${name}.jpg`);
  };
  const open = async (title) => {
    await page.keyboard.press("Control+p");
    await page.keyboard.type(title);
    await page.keyboard.press("Enter");
  };
  /** A button at the top: a panel of the side bar or a view of the whole project. */
  const top = (name) => page.locator(".activitybar, .views").getByRole("button", { name, exact: true });

  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.getByText("Sign-in requirement").first().waitFor();
  // The tour pictures are a small window without the explorer, so the text in
  // them stays readable on a phone. The two big ones are the size of a laptop.
  const small = async () => { await page.setViewportSize({ width: 1020, height: 685 }); await fit(); };
  const large = async () => { await page.setViewportSize({ width: 1280, height: 860 }); await fit(); };
  const fit = async () => {
    await page.waitForTimeout(300);
    const button = page.getByRole("button", { name: /fit view/i }).and(page.locator(":visible")).first();
    if (await button.count()) await button.click();
  };
  await top("Explorer").click();
  await small();

  await open("Sign-in requirement");
  await page.getByRole("heading", { name: "Acceptance criteria" }).waitFor();
  await shot("document");

  await large(); // diagrams need the room
  await open("Sign-in system");
  await page.locator(".react-flow__node:visible").first().waitFor();
  await fit();
  await shot("board");

  await open("Identity");
  await page.getByText("last_activity").first().waitFor();
  await fit();
  await shot("erd");

  // ---- the agent's turn: the same commands Claude Code or Codex would run
  jdc("item", "patch", "board-signin01", "--ops", JSON.stringify([
    { op: "add", collection: "nodes", value: { id: "alerts", kind: "queue", label: "Alert queue", x: 450, y: 400, width: 170, height: 80 } },
    { op: "add", collection: "nodes", value: { id: "mail", kind: "external", label: "Email provider", x: 720, y: 405, width: 170, height: 70 } },
    { op: "add", collection: "edges", value: { from: "api", to: "alerts", label: "account locked" } },
    { op: "add", collection: "edges", value: { from: "alerts", to: "mail", label: "send" } },
  ]));
  jdc("item", "patch", "erd-identity01", "--ops", JSON.stringify([
    { op: "add", collection: "entities", value: { id: "login_attempts", name: "login_attempts", x: 360, y: 300, fields: [
      { id: "la_id", name: "id", type: "bigint unsigned", pk: true, nullable: false },
      { id: "la_email", name: "email", type: "varchar(255)", nullable: false },
      { id: "la_at", name: "attempted_at", type: "timestamp", nullable: false },
    ] } },
  ]));
  jdc("review", "submit", "--agent", "Claude Code", "--title", "Limit failed sign-ins",
    "--message", "Five wrong passwords in a minute now lock the account, and the owner gets an email.",
    "--why", "The requirement limits failed attempts, but nothing said what happens at the limit.",
    "--decisions", "Send the email through a queue, so sign-in never waits for it",
    "--risks", "Someone can lock another person out by guessing on purpose");

  await top(/Review agent changes/).click();
  await page.getByRole("heading", { name: "Limit failed sign-ins" }).waitFor();
  await top("Explorer").click();
  await shot("review");
  await top("Explorer").click();
  await small();
  const table = page.getByRole("group", { name: /login_attempts/ }).first();
  await table.getByRole("button", { name: "Reject" }).click();
  await page.getByLabel(/^Why reject login_attempts/).fill("The rate-limit store already counts these");
  await shot("review-reject");
  await page.getByRole("button", { name: /^Apply \d+ of \d+/ }).click();
  await page.getByRole("button", { name: /^Apply \d+ of \d+/ }).waitFor({ state: "hidden" });
  await page.reload(); // clears the "Applied 4 changes" message, which would cover the next pictures
  await top("Explorer").click();

  await top("Timeline").click();
  await page.getByRole("article", { name: "Limit failed sign-ins" }).waitFor();
  await shot("timeline");

  await top("Traceability report").click();
  await page.locator(".tr-track").first().waitFor();
  await shot("trace");

  // ---- the code arrives. It matches the design, until somebody changes it.
  const put = async (file, text) => { await fs.mkdir(path.dirname(path.join(ws, file)), { recursive: true }); await fs.writeFile(path.join(ws, file), text); };
  await put("db/schema.sql", `CREATE TABLE users (
  id bigint unsigned NOT NULL PRIMARY KEY,
  email varchar(255) NOT NULL UNIQUE,
  name varchar(255) NOT NULL,
  password varchar(255),
  invited_by bigint unsigned REFERENCES users (id)
);
CREATE TABLE roles (id bigint unsigned NOT NULL PRIMARY KEY, name varchar(50) NOT NULL UNIQUE);
CREATE TABLE user_roles (
  user_id bigint unsigned NOT NULL REFERENCES users (id),
  role_id bigint unsigned NOT NULL REFERENCES roles (id),
  PRIMARY KEY (user_id, role_id)
);
CREATE TABLE sessions (
  id varchar(255) NOT NULL PRIMARY KEY,
  user_id bigint unsigned REFERENCES users (id),
  last_activity int NOT NULL
);
`);
  await put("server/session.js", `export function startSession(user) {\n  return { id: crypto.randomUUID(), userId: user.id };\n}\n`);
  await put("server/auth.js", `import express from "express";
import { startSession } from "./session.js";

export const auth = express.Router();
auth.post("/api/login", (req, res) => res.json(startSession(req.body)));
auth.post("/api/logout", (req, res) => res.sendStatus(204));
`);
  await put("tests/auth.test.js", `import { auth } from "../server/auth.js";\n\ntest("signs in", () => expect(auth).toBeDefined());\n`);
  for (let i = 0; !JSON.stringify(jdc("tree")).includes("server/auth.js"); i++) { if (i > 40) throw new Error("The app did not see the code"); await page.waitForTimeout(250); }
  await open("Sign-in API");
  await top("Code").click();
  await page.getByLabel("Pin a file").fill("server/auth.js");
  await page.locator(".code-panel button", { hasText: "auth.js" }).first().click();
  await page.locator(".code-panel .chip", { hasText: "checked" }).waitFor();
  await fs.appendFile(path.join(ws, "server/auth.js"), `auth.post("/api/unlock", (req, res) => res.sendStatus(204));\n`);
  await fs.appendFile(path.join(ws, "db/schema.sql"), "ALTER TABLE users ADD COLUMN locked_until timestamp;\n");

  await page.locator(".banner:visible", { hasText: "auth.js changed" }).waitFor();
  await shot("stale");
  await page.locator(".scan-open").click();
  await page.getByText("users.locked_until", { exact: true }).waitFor();
  await top("Code").click();
  await shot("scan");

  await top("Library").click();
  await page.getByRole("button", { name: /Background jobs/ }).click();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await page.getByText(/^Step 2 of/).scrollIntoViewIfNeeded();
  await shot("library");

  await page.locator(".menu").getByRole("button", { name: "File" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Export as one HTML file" }).click()]);
  const file = path.join(base, "export.html");
  await download.saveAs(file);
  const reader = await browser.newPage({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2 });
  await reader.goto(pathToFileURL(file).href);
  await reader.getByRole("link", { name: "Sign-in system" }).first().click();
  await reader.locator("article.on .dia .jn").first().waitFor();
  await shot("export", reader);
} finally {
  await browser?.close();
  app.kill();
  await fs.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}
