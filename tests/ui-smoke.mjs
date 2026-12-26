/**
 * First-start and browser check, run by CI on Windows, macOS and Linux.
 *
 * It does what a new user does: runs start.bat or start.sh with a relative
 * folder name, waits for install and build, opens the page in a real browser,
 * then edits a document, draws on a board and checks the files on disk.
 * Every step runs even when an earlier one failed, so one run shows all problems.
 *
 * Usage:  node tests/ui-smoke.mjs
 * It is not part of `npm test`, because it needs Playwright and a browser:
 *   JDC_PLAYWRIGHT  folder holding node_modules/playwright-core (or playwright)
 *   JDC_BROWSERS    comma list of chrome, msedge (installed browsers), chromium,
 *                   webkit, firefox (Playwright's own copies). Default: chromium
 *   JDC_SHOTS       folder for screenshots. Default: a temporary folder
 */
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WIN = process.platform === "win32";
const MOD = process.platform === "darwin" ? "Meta" : "Control";
const PORT = 4970;
const load = createRequire(path.resolve(process.env.JDC_PLAYWRIGHT || REPO, "x.js"));
let playwright;
try { playwright = load("playwright-core"); } catch { playwright = load("playwright"); }

const base = await fs.mkdtemp(path.join(os.tmpdir(), "jdc-ui-"));
const shots = path.resolve(process.env.JDC_SHOTS || path.join(base, "shots"));
await fs.mkdir(shots, { recursive: true });
await fs.cp(path.join(REPO, "examples", "sample-design"), path.join(base, "My Designs"), { recursive: true });

let failures = 0;
async function step(name, run) {
  try { await run(); console.log(`ok      ${name}`); } catch (err) { failures++; console.log(`FAILED  ${name}\n        ${String(err?.message || err).split("\n").slice(0, 6).join("\n        ")}`); }
}
async function until(check, what, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

// ---- start the app the way a person does, from another folder
let log = "";
const args = ["My Designs", "--no-open", "--port", String(PORT)];
const env = { ...process.env, JDC_RUNTIME_DIR: path.join(base, "runtime") };
const child = WIN
  ? spawn(`"${path.join(REPO, "start.bat")}" ${args.map((a) => `"${a}"`).join(" ")}`, { cwd: base, env, shell: true })
  : spawn(path.join(REPO, "start.sh"), args, { cwd: base, env });
for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { log += d; process.stdout.write(d); });
const stop = () => { if (WIN) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]); else child.kill(); };

const ws = path.join(base, "My Designs");
await step("the start script installs, builds and starts the app", () => until(() => { if (child.exitCode !== null) throw new Error(`it stopped with code ${child.exitCode}`); return log.includes("Press Ctrl+C"); }, "the app", 900000));
await step("a relative folder means the folder you are standing in", () => { if (!/^Workspace: .*My Designs\s*$/m.test(log)) throw new Error(log.match(/^(Workspace|No workspace|Could not).*$/m)?.[0]); });

for (const name of (process.env.JDC_BROWSERS || "chromium").split(",")) {
  let browser, page;
  const errors = [];
  await step(`[${name}] starts`, async () => {
    const installed = name === "chrome" || name === "msedge";
    browser = await playwright[installed ? "chromium" : name].launch(installed ? { channel: name } : {});
    page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
    page.setDefaultTimeout(10000);
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.getByText("Sign-in requirement").first().waitFor();
    console.log(`        ${name} ${browser.version()}`);
  });
  if (!page) { await browser?.close(); continue; }
  const shot = (label) => page.screenshot({ path: path.join(shots, `${process.platform}-${name}-${label}.png`) });
  const openFile = async (title) => {
    await page.keyboard.press(`${MOD}+p`);
    await page.keyboard.type(title);
    await page.keyboard.press("Enter");
  };
  // On a Mac, Option+letter types a symbol: the browser reports key "Dead" or
  // "ø" and only `code` still names the letter. Send exactly that event.
  const macOption = (code, key) => page.evaluate(([c, k]) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { altKey: true, code: c, key: k, bubbles: true, cancelable: true })), [code, key]);

  await step(`[${name}] edits a document in Source mode and saves with the keyboard`, async () => {
    await openFile("Sign-in API");
    await page.getByLabel("View mode").getByText("Source", { exact: true }).click();
    await page.locator(".cm-content").click();
    await page.keyboard.press(`${MOD}+${process.platform === "darwin" ? "ArrowDown" : "End"}`);
    await page.keyboard.type(`Typed in ${name}`);
    await page.keyboard.press(`${MOD}+s`);
    await until(async () => (await fs.readFile(path.join(ws, "jdc", "docs", "sign-in-api.md"), "utf8")).includes(`Typed in ${name}`), "the file on disk");
    // An outside edit before the save has come back is a conflict, which is another case.
    await page.getByText(/\d+ unsaved/).waitFor({ state: "hidden" });
    await shot("document");
  });
  await step(`[${name}] shows a change another program makes`, async () => {
    await page.getByLabel("View mode").getByText("Read", { exact: true }).click();
    await fs.appendFile(path.join(ws, "jdc", "docs", "sign-in-api.md"), `\n\nOutside edit ${name}\n`);
    await page.getByText(`Outside edit ${name}`).first().waitFor();
  });
  await step(`[${name}] copies and pastes a board shape with the keyboard`, async () => {
    const file = path.join(ws, "jdc", "boards", "sign-in-system.board.json");
    const count = async () => JSON.parse(await fs.readFile(file, "utf8")).nodes.length;
    const start = await count();
    await openFile("Sign-in system");
    await page.locator(".react-flow__node").first().waitFor();
    await shot("board");
    await page.locator(".react-flow__pane").click({ position: { x: 20, y: 20 } }); // not the corner itself: it is round, and Firefox does not count what is cut off
    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.press(`${MOD}+c`);
    await page.keyboard.press(`${MOD}+v`);
    await until(async () => (await count()) > start, "the pasted shapes on disk");
    await page.keyboard.press(`${MOD}+z`);
    await until(async () => (await count()) === start, "undo on disk");
  });
  await step(`[${name}] opens the object list with Option+O as a Mac sends it`, async () => {
    await macOption("KeyO", "ø");
    await page.getByRole("button", { name: "Objects" }).and(page.locator("[aria-pressed=true]")).waitFor({ timeout: 3000 });
  });
  await step(`[${name}] opens an ERD`, async () => {
    await openFile("Identity");
    await page.locator(".react-flow__node:visible").first().waitFor();
    await shot("erd");
  });
  await step(`[${name}] adds a table to the ERD from MySQL code`, async () => {
    const file = path.join(ws, "jdc", "models", "identity.erd.json");
    const has = async () => JSON.parse(await fs.readFile(file, "utf8")).entities.some((e) => e.name === `from_${name}`);
    await page.getByRole("button", { name: "Import MySQL" }).click();
    await page.getByLabel("MySQL code", { exact: true }).fill(`CREATE TABLE from_${name} (id int PRIMARY KEY, user_id bigint unsigned, FOREIGN KEY (user_id) REFERENCES users (id));`);
    await page.getByText("1 table, 1 relationship").waitFor();
    await shot("import");
    await page.getByRole("button", { name: "Add to this ERD" }).click();
    await until(has, "the new table on disk");
  });
  await step(`[${name}] pins code, marks the item stale when it changes, and makes a pack`, async () => {
    const code = path.join(ws, "src", `${name}.ts`);
    await fs.mkdir(path.dirname(code), { recursive: true });
    await fs.writeFile(code, "export const signIn = 1;\n");
    await openFile("Sign-in requirement");
    await page.locator(".activitybar").getByRole("button", { name: "Code", exact: true }).click();
    await page.getByLabel("Pin a file").fill(`${name}.ts`);
    await page.locator(".code-panel button", { hasText: `${name}.ts` }).click();
    await page.locator(".code-panel .chip", { hasText: "checked" }).waitFor();
    await fs.appendFile(code, "export const signOut = 2;\n");
    const banner = page.locator(".banner:visible", { hasText: `${name}.ts changed` });
    await banner.waitFor();
    await shot("stale");
    await page.getByRole("button", { name: "Make a pack" }).click();
    const dialog = page.getByRole("dialog", { name: "Make a pack" });
    await dialog.getByText(`src/${name}.ts`).waitFor();
    await shot("pack");
    const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Download" }).click()]);
    const file = path.join(base, `pack-${name}.md`);
    await download.saveAs(file);
    if (!(await fs.readFile(file, "utf8")).includes("export const signOut = 2;")) throw new Error("The pack does not hold the pinned code");
    await banner.getByRole("button", { name: "Still right" }).click();
    await banner.waitFor({ state: "detached" });
    await page.getByLabel("Pin a file").waitFor();
    // Only one function of the file: a change elsewhere does not count, and a new name is asked about.
    await fs.writeFile(code, "// Reads.\nexport function read() {\n  return 1;\n}\n\nexport function write() {\n  return 2;\n}\n");
    await banner.waitFor();
    await banner.getByRole("button", { name: "Still right" }).click();
    await banner.waitFor({ state: "detached" });
    await page.getByRole("button", { name: `Pin only a part of src/${name}.ts` }).click();
    await page.locator(".part-picker button", { hasText: "write" }).waitFor();
    await shot("parts");
    await page.locator(".part-picker button", { hasText: "write" }).click();
    await page.locator(".code-panel .tree-row", { hasText: "lines 6 to 8" }).waitFor();
    await fs.writeFile(code, (await fs.readFile(code, "utf8")).replace("return 1", "return 10").replace("write", "save"));
    await page.locator(".banner:visible", { hasText: `write in ${name}.ts is not there any more` }).waitFor();
    await page.getByText('"write" is now called "save", it seems.').waitFor();
    await shot("lost-part");
    await page.locator(".part-picker button", { hasText: "save" }).click();
    await page.locator(".code-panel .tree-row", { hasText: "save" }).locator(".chip", { hasText: "checked" }).waitFor();
    await page.locator(".code-panel .tree-row", { hasText: "lines 6 to 8" }).click();
    await page.locator(".cm-activeLineGutter:visible", { hasText: "6" }).first().waitFor(); // it opens at the function
    await openFile("Sign-in requirement");
    // Leave no pin behind for the next browser.
    await page.getByRole("button", { name: `Remove the pin of src/${name}.ts @ save` }).click();
    await page.getByText("Pinned code (0)").waitFor();
  });
  await step(`[${name}] holds an agent's changes until they are reviewed`, async () => {
    const board = () => fs.readFile(path.join(ws, "jdc", "boards", "sign-in-system.board.json"), "utf8");
    const jdc = (...args) => {
      const r = spawnSync(path.join(REPO, "bin", `jdc${WIN ? ".exe" : ""}`), args, { env, encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stdout || r.stderr);
      return JSON.parse(r.stdout);
    };
    const add = (label) => ({ op: "add", collection: "nodes", value: { kind: "queue", label, x: 300, y: 460 } });
    const sample = jdc("item", "get", "jdc/boards/sign-in-system.board.json");
    jdc("item", "patch", sample.id, "--ops", JSON.stringify([add(`Kept ${name}`), add(`Dropped ${name}`)]));
    jdc("review", "submit", "--title", `Queues ${name}`, "--why", `Because ${name}`);
    if ((await board()).includes(`Kept ${name}`)) throw new Error("The change was written before the review");
    await page.locator(".views").getByRole("button", { name: /Review agent changes/ }).click();
    await page.getByRole("heading", { name: `Queues ${name}` }).waitFor();
    await page.getByRole("group", { name: `Dropped ${name}` }).getByRole("button", { name: "Reject" }).click();
    await shot("review");
    await page.getByRole("button", { name: "Apply 1 of 2" }).click();
    await until(async () => (await board()).includes(`Kept ${name}`), "the kept shape on disk");
    if ((await board()).includes(`Dropped ${name}`)) throw new Error("A rejected shape was written");
  });
  await step(`[${name}] writes the kept change on the timeline, and a note of the person`, async () => {
    await page.locator(".views").getByRole("button", { name: "Timeline" }).click();
    const card = page.getByRole("article", { name: `Queues ${name}` });
    await card.getByText(`Because ${name}`).waitFor();
    await card.getByText("What changed: 1 item").click();
    await card.getByText(`Kept ${name}`).waitFor();
    await shot("timeline");
    await openFile("Sign-in requirement");
    await page.getByRole("button", { name: "Note this" }).click();
    await page.getByLabel("Title", { exact: true }).fill(`Noted ${name}`);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("article", { name: `Noted ${name}` }).getByRole("button", { name: "Sign-in requirement" }).waitFor();
    const files = await fs.readdir(path.join(ws, "jdc", "timeline"));
    if (!files.some((f) => f.endsWith(`-noted-${name}.md`))) throw new Error(`No file for the note: ${files}`);
  });
  await step(`[${name}] shows a gap in the traceability report until a link closes it`, async () => {
    const id = `doc-gap-${name}`;
    await fs.writeFile(path.join(ws, "jdc", "docs", `gap-${name}.md`), `---\nid: ${id}\ntitle: Gap ${name}\ntype: requirement\n---\n# Gap ${name}\n`);
    await page.locator(".views").getByRole("button", { name: "Traceability report" }).click();
    const card = page.getByRole("article", { name: `Gap ${name}` });
    await card.getByText("Nothing implements or tests it.").waitFor();
    await shot("traceability");
    const file = path.join(ws, "jdc", "links.json");
    const links = JSON.parse(await fs.readFile(file, "utf8"));
    links.links.push({ id: `lnk-gap-${name}`, from: "doc-api01", type: "implements", to: id });
    await fs.writeFile(file, JSON.stringify(links, null, 2) + "\n");
    await card.getByText("Nothing tests it.").waitFor();
    await card.getByRole("button", { name: "Sign-in API" }).waitFor();
  });
  await step(`[${name}] walks through a Library example and copies it into the project`, async () => {
    await page.locator(".views").getByRole("button", { name: "Library", exact: true }).click();
    await page.getByRole("button", { name: /Background jobs/ }).click();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByText("Step 2 of 6").waitFor();
    await page.locator(".library [data-piece=db].lib-on").waitFor();
    await shot("library");
    await page.getByRole("button", { name: "Use this" }).first().click();
    await page.getByRole("dialog").getByRole("textbox").fill(`Jobs ${name}`);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page.getByRole("heading", { name: "Make it yours" }).waitFor();
    const { links } = JSON.parse(await fs.readFile(path.join(ws, "jdc", "links.json"), "utf8"));
    const guide = (await fs.readFile(path.join(ws, "jdc", "docs", `jobs-${name}.md`), "utf8")).match(/^id: (\S+)/m)[1];
    if (links.filter((l) => l.to === guide).length !== 3) throw new Error("The board, flowchart and ERD should link to the guide");
    await fs.access(path.join(ws, "jdc", "boards", `jobs-${name}.board.json`));
  });
  await step(`[${name}] drafts an ERD from code, and tells when the code moves on`, async () => {
    const table = `parcels_${name}`, sql = path.join(ws, `code-${name}`, "schema.sql"), models = path.join(ws, "jdc", "models");
    await fs.mkdir(path.dirname(sql), { recursive: true });
    await fs.writeFile(sql, `CREATE TABLE ${table} (id serial PRIMARY KEY, weight integer NOT NULL);\n`);
    const open = page.locator(".scan-open");
    if (!(await open.isVisible())) await page.getByRole("button", { name: "Code", exact: true }).click();
    await open.click();
    // The scan may be on screen from before the new file; wait until it has read it.
    await page.getByRole("region", { name: "ERD", exact: true }).getByText(/tables?$/).or(page.getByRole("region", { name: "ERD", exact: true }).getByText(table)).first().waitFor();
    await page.screenshot({ path: path.join(shots, `${process.platform}-${name}-scan.png`) });
    await page.getByRole("button", { name: /^Review (the draft|\d+ changes?)$/ }).click();
    await page.getByRole("button", { name: /^Apply/ }).click();
    const drawn = async () => { for (const f of await fs.readdir(models)) if (f.endsWith(".erd.json") && (await fs.readFile(path.join(models, f), "utf8")).includes(table)) return true; return false; };
    await until(drawn, "the table in an ERD");
    await fs.appendFile(sql, `ALTER TABLE ${table} ADD COLUMN colour text;\n`);
    await page.getByRole("tab", { name: "Code scan" }).click();
    await page.getByText(`${table}.colour`, { exact: true }).waitFor();
    await page.getByRole("button", { name: "Ignore" }).first().waitFor();
  });
  await step(`[${name}] offers to draw a folder that has code and no canvas`, async () => {
    const shop = path.join(base, `shop-${name}`);
    await fs.mkdir(path.join(shop, "database"), { recursive: true });
    await fs.writeFile(path.join(shop, "database", "schema.sql"), "CREATE TABLE baskets (id int PRIMARY KEY);\n");
    const open = (folder) => page.evaluate(async (path) => {
      const { token } = await (await fetch("/api/session")).json();
      const res = await fetch("/api/workspace/open", { method: "POST", headers: { "X-JDC-Token": token }, body: JSON.stringify({ path }) });
      if (!res.ok) throw new Error(await res.text());
    }, folder);
    const offer = page.getByRole("region", { name: "Draft from the code" });
    if (await offer.count()) throw new Error("The sample has a board and an ERD, so there is nothing to offer");
    // The app keeps tabs by the folder's full name, and on a Mac the temporary folder has two (/var is a link).
    const before = await page.evaluate(async () => (await (await fetch("/api/status", { headers: { "X-JDC-Token": (await (await fetch("/api/session")).json()).token } })).json()).workspace.root);
    await open(shop);
    await offer.getByText(/found 1 table/).waitFor();
    await shot("offer");
    await offer.getByRole("button", { name: "Review the draft" }).click();
    await page.getByRole("button", { name: /^Apply/ }).click();
    await until(async () => (await fs.readFile(path.join(shop, "jdc", "models", "code.erd.json"), "utf8").catch(() => "")).includes("baskets"), "the ERD on disk");
    await offer.waitFor({ state: "detached" });
    await open(before);
    await page.getByText("Sign-in requirement").first().waitFor();
  });
  await step(`[${name}] makes a new document with Option+N as a Mac sends it`, async () => {
    await macOption("KeyN", "Dead");
    await page.getByRole("dialog", { name: "New document" }).waitFor({ timeout: 3000 });
    await page.keyboard.type(`From ${name}`);
    await page.keyboard.press("Enter");
    await until(() => fs.access(path.join(ws, "jdc", "docs", `from-${name}.md`)).then(() => true, () => false), "the new file");
  });
  await step(`[${name}] exports the project as one HTML file that works offline`, async () => {
    await page.locator(".menu").getByRole("button", { name: "File" }).click();
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Export as one HTML file" }).click()]);
    const file = path.join(base, `export-${name}.html`);
    await download.saveAs(file);
    const reader = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const requests = [];
    reader.on("pageerror", (e) => errors.push(`exported file: ${e}`));
    reader.on("request", (r) => { if (!/^(file|data):/.test(r.url())) requests.push(r.url()); });
    await reader.goto(pathToFileURL(file).href);
    await reader.getByRole("searchbox").fill("rate limited");
    await reader.locator("nav li a:visible", { hasText: "Sign-in requirement" }).click();
    await reader.getByRole("heading", { name: "Acceptance criteria" }).waitFor();
    await reader.getByRole("link", { name: "Sign-in system" }).first().click();
    await reader.locator("article.on .dia .jn").first().waitFor();
    await reader.screenshot({ path: path.join(shots, `${process.platform}-${name}-export.png`) });
    await reader.close();
    if (requests.length) throw new Error(`It asked for ${requests.join(", ")}`);
  });
  await step(`[${name}] ran without script errors`, () => { if (errors.length) throw new Error(errors.join("\n")); });
  await browser.close();
}

stop();
await fs.rm(path.join(base, "My Designs"), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
console.log(failures ? `${failures} step(s) failed` : "All steps passed");
process.exit(failures ? 1 : 0);
