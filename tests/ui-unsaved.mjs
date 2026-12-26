/**
 * Does the window ever lose what someone typed or drew? Run by CI after ui-smoke.mjs.
 *
 * Each step makes unsaved changes, then does something that used to lose them:
 * a slow save, a failed save, a split view, a moved file, another folder, a
 * restarted service. It starts the service directly, so build first.
 * The steps from "drawing:" on use the keys and right-click menus of the board
 * and the ERD (src/editors/canvasInput.tsx) and check the files on disk.
 *
 * Usage:  node tests/ui-unsaved.mjs [part of a step's name]
 * Not part of `npm test`, because it needs Playwright and a browser. It reads
 * JDC_PLAYWRIGHT and JDC_BROWSERS as described in ui-smoke.mjs.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { programs } from "../desktop/service.mjs";

const REPO = path.resolve(process.env.JDC_REPO || path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const MOD = process.platform === "darwin" ? "Meta" : "Control";
const only = process.argv[2] ?? "";
const load = createRequire(path.resolve(process.env.JDC_PLAYWRIGHT || REPO, "x.js"));
let playwright;
try { playwright = load("playwright-core"); } catch { playwright = load("playwright"); }

const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "jdc-unsaved-")));
const PORT = 5010;
const URL = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, JDC_RUNTIME_DIR: path.join(base, "runtime"), JDC_STATE_DIR: path.join(base, "state") };

const { service: program } = await programs();
let service;
async function start(folder) {
  service = spawn(program, [folder, "--no-open", "--port", String(PORT), "--dist", path.join(REPO, "dist")], { env });
  let log = "";
  await new Promise((resolve, reject) => {
    for (const s of [service.stdout, service.stderr]) s.on("data", (d) => { log += d; if (log.includes("Press Ctrl+C")) resolve(); });
    service.once("exit", () => reject(new Error(`The service stopped:\n${log}`)));
  });
}
const stop = () => new Promise((resolve) => { service.once("exit", resolve); service.kill(); });
/** Call the API the way the CLI does. */
async function agent(method, route, body) {
  const { agentToken } = JSON.parse(await fs.readFile(path.join(base, "runtime", "runtime.json"), "utf8"));
  const res = await fetch(URL + route, { method, headers: { "X-JDC-Token": agentToken }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${route}: ${await res.text()}`);
  return res.json();
}
async function until(check, what, ms = 8000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
const expect = (ok, what) => { if (!ok) throw new Error(`Expected ${what}`); };

let failures = 0, count = 0;
for (const name of (process.env.JDC_BROWSERS || "chromium").split(",")) {
  const installed = name === "chrome" || name === "msedge";
  const browser = await playwright[installed ? "chromium" : name].launch(installed ? { channel: name } : {});

  /** Run one step with its own folder, service and window. */
  async function step(title, run) {
    if (!title.includes(only)) return;
    const ws = path.join(base, `ws-${++count}`), other = path.join(base, `other-${count}`);
    await fs.mkdir(path.join(base, "state"), { recursive: true });
    await fs.writeFile(path.join(base, "state", "state.json"), JSON.stringify({ agentReview: false }));
    for (const dir of [ws, other]) await fs.cp(path.join(REPO, "examples", "sample-design"), dir, { recursive: true });
    await fs.writeFile(path.join(ws, "jdc", "docs", "a.md"), "# First\n\nold\n");
    await fs.writeFile(path.join(ws, "jdc", "docs", "b.md"), "# Second\n\nold\n");
    await fs.writeFile(path.join(ws, "notes.txt"), "old\n");
    await start(ws);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addInitScript(() => { if (!localStorage.getItem("jdc:docMode")) localStorage.setItem("jdc:docMode", "source"); });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const t = {
      page, ws, other,
      read: (rel) => fs.readFile(path.join(ws, rel), "utf8").catch(() => ""),
      open: async (file) => {
        await page.keyboard.press(`${MOD}+p`);
        await page.keyboard.type(file);
        await page.keyboard.press("Enter");
      },
      text: (group = 0) => page.locator(".group").nth(group).locator(".pane:not(.hidden) .cm-content"),
      type: async (words, group = 0) => {
        await t.text(group).click();
        await page.keyboard.press(`${MOD}+a`);
        await page.keyboard.press("ArrowRight");
        await page.keyboard.type(words);
      },
      save: () => page.keyboard.press(`${MOD}+s`),
      dialog: (title) => page.getByRole("dialog", { name: title }),
      closeTab: (group = 0) => page.locator(".group").nth(group).locator(".tab.active .x").click(),
      dirty: (n) => until(async () => (await page.locator(".tab.dirty").count()) === n, `${n} tab(s) with unsaved changes`),
    };
    try {
      await page.goto(URL);
      await page.getByText("Sign-in requirement").first().waitFor();
      await run(t);
      expect(!errors.length, `no script errors, got ${errors[0]}`);
      console.log(`ok      [${name}] ${title}`);
    } catch (err) {
      failures++;
      console.log(`FAILED  [${name}] ${title}\n        ${String(err?.message || err).split("\n").slice(0, 6).join("\n        ")}`);
      if (process.env.JDC_SHOTS) await page.screenshot({ path: path.join(process.env.JDC_SHOTS, `unsaved-${name}-${count}.png`) }).catch(() => {});
    }
    await context.close();
    await stop();
  }

  await step("keeps words typed while a save is on its way", async ({ page, open, type, save, dirty, read }) => {
    await open("a.md");
    await page.route("**/api/items/**", async (r) => { if (r.request().method() === "PUT") await new Promise((d) => setTimeout(d, 700)); await r.continue(); });
    await type("one");
    await save();
    await page.waitForTimeout(200);
    await page.keyboard.type(" two");
    await page.waitForTimeout(1200);
    await dirty(1);
    await save();
    await until(async () => (await read("jdc/docs/a.md")).includes("one two"), "both words on disk");
    await dirty(0);
    expect(!(await page.getByText("changed outside the editor").count()), "no conflict with its own save");
  });

  await step("saves twice in a row without a conflict", async ({ page, open, type, save, dirty, read }) => {
    await open("notes.txt");
    await page.route("**/api/file", async (r) => { await new Promise((d) => setTimeout(d, 400)); await r.continue(); });
    await type("one");
    await save();
    await page.keyboard.type(" two");
    await save();
    await until(async () => (await read("notes.txt")).includes("one two"), "both words on disk");
    await dirty(0);
    expect(!(await page.getByText("changed outside the editor").count()), "no conflict with its own save");
  });

  await step("keeps the tab open when saving on close fails", async ({ page, open, type, closeTab, dialog, text, dirty }) => {
    await open("a.md");
    await type("precious");
    await page.route("**/api/items/**", (r) => (r.request().method() === "PUT" ? r.fulfill({ status: 500, contentType: "application/json", body: '{"error":{"code":"IO_ERROR","message":"disk full"}}' }) : r.continue()));
    await closeTab();
    await dialog("Save changes to a.md?").getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("disk full").waitFor();
    await dirty(1);
    expect((await text().innerText()).includes("precious"), "the text still in the editor");
  });

  await step("asks before closing the edited one of two copies", async ({ page, open, type, closeTab, dialog, text, read }) => {
    await open("a.md");
    await text().waitFor();
    await page.keyboard.press(`${MOD}+\\`);
    await text(1).waitFor();
    await type("in the left copy", 0);
    await closeTab(0);
    await dialog("Save changes to a.md?").getByRole("button", { name: "Save", exact: true }).click();
    await until(async () => (await read("jdc/docs/a.md")).includes("in the left copy"), "the text on disk");
  });

  await step("saves the copy that was edited, in a split view", async ({ page, open, type, text, save, read, dirty }) => {
    await open("a.md");
    await text().waitFor();
    await page.keyboard.press(`${MOD}+\\`);
    await text(1).waitFor();
    await type("left", 0);
    await save();
    await until(async () => (await read("jdc/docs/a.md")).includes("left"), "the left copy on disk");
    await until(async () => (await text(1).innerText()).includes("left"), "the right copy to follow");
    await dirty(0);
  });

  await step("asks before closing a group with unsaved text", async ({ page, open, type, text, dialog }) => {
    await open("a.md");
    await text().waitFor();
    await page.keyboard.press(`${MOD}+\\`);
    await type("right", 1);
    await page.getByTitle("Close group").click();
    await dialog("Save changes to a.md?").getByRole("button", { name: "Cancel" }).click();
    expect((await text(1).innerText()).includes("right"), "the text still there");
  });

  await step("closing the left group leaves the right one alone", async ({ page, open, type, text, closeTab }) => {
    await open("a.md");
    await text().waitFor();
    await page.keyboard.press(`${MOD}+\\`);
    await type("right", 1);
    await closeTab(0);
    await until(async () => (await page.locator(".group").count()) === 1, "one group");
    expect((await text().innerText()).includes("right"), "the unsaved text still there");
  });

  await step("keeps unsaved text when its file is moved", async ({ page, open, type, text, save, read, dirty }) => {
    await open("a.md");
    await type("typed before the move");
    await agent("POST", "/api/file/move", { from: "jdc/docs/a.md", to: "jdc/docs/moved.md" });
    await until(async () => (await page.locator(".tab.active").getAttribute("title")) === "jdc/docs/moved.md", "the tab to follow");
    await page.waitForTimeout(500);
    expect((await text().innerText()).includes("typed before the move"), "the text still there");
    await dirty(1);
    await save();
    await until(async () => (await read("jdc/docs/moved.md")).includes("typed before the move"), "the text in the moved file");
  });

  await step("goes back when an agent opens another folder", async ({ page, open, type, dialog, ws, other, read }) => {
    await open("Sign-in system");
    await page.locator(".react-flow__node").first().waitFor();
    await open("a.md");
    await type("not saved yet");
    await agent("POST", "/api/workspace/open", { path: other });
    await dialog("Another folder was opened").getByRole("button", { name: "Go back and save" }).click();
    await until(async () => (await read("jdc/docs/a.md")).includes("not saved yet"), "the text on disk");
    expect((await agent("GET", "/api/status")).workspace.root === ws, "the first folder to be open");
  });

  await step("asks before opening another folder", async ({ page, open, type, dialog, ws, other, read, dirty }) => {
    await open("a.md");
    await type("not saved yet");
    await page.locator(".menu").getByRole("button", { name: "File" }).click();
    await page.getByRole("menuitem", { name: "Open or create folder…" }).click();
    await until(async () => (await page.getByLabel("Folder path").inputValue()) === ws, "the current folder in the box");
    await page.getByLabel("Folder path").fill(other);
    await page.getByRole("button", { name: "Open folder only" }).click();
    await dialog(/^Open .*\?$/).getByRole("button", { name: "Save and open" }).click();
    await until(async () => (await read("jdc/docs/a.md")).includes("not saved yet"), "the text on disk");
    await until(async () => (await agent("GET", "/api/status")).workspace.root === other, "the other folder");
    await dirty(0);
  });

  await step("saves after the service was restarted", async ({ page, open, type, save, read, ws }) => {
    await open("a.md");
    await type("before");
    await stop();
    await fs.writeFile(path.join(ws, "jdc", "docs", "b.md"), "# Second\n\nnew\n");
    await start(ws);
    await save();
    await until(async () => (await read("jdc/docs/a.md")).includes("before"), "the text on disk");
    await until(async () => !(await page.getByText("Reconnecting").count()), "live changes to work again", 15000);
    await agent("PUT", "/api/file", { path: "jdc/docs/a.md", content: "# First\n\nfrom an agent\n" });
    await page.getByText("from an agent").first().waitFor();
  });

  await step("never shows a file it cannot read as an empty document", async ({ page, open, ws }) => {
    await fs.writeFile(path.join(ws, "jdc", "docs", "latin.md"), Buffer.from([0x23, 0x20, 0x63, 0x61, 0x66, 0xe9, 0x0a]));
    await page.getByRole("treeitem").or(page.locator(".tree-row")).filter({ hasText: /latin|caf/ }).first().waitFor();
    await open("latin.md");
    await page.getByText("not UTF-8 text or is too large").waitFor();
  });

  await step("shows a broken board as text and lets the person repair it", async ({ page, open, ws, text, save, read }) => {
    const file = path.join(ws, "jdc", "boards", "sign-in-system.board.json");
    const good = await fs.readFile(file, "utf8");
    await fs.writeFile(file, good.replace('"nodes"', 'oops "nodes"'));
    await page.waitForTimeout(1000);
    await open("sign-in-system.board.json");
    await text().waitFor();
    expect((await text().innerText()).includes("oops"), "the broken text");
    // Copy the good text from a box of our own, then paste it like a person does.
    await page.evaluate((s) => { const box = document.body.appendChild(document.createElement("textarea")); box.id = "copy-me"; box.value = s; box.select(); }, good);
    await page.keyboard.press(`${MOD}+c`);
    await page.evaluate(() => document.getElementById("copy-me").remove());
    await text().click();
    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.press(`${MOD}+v`);
    await save();
    await until(async () => (await read("jdc/boards/sign-in-system.board.json")) === good, "the repaired file");
    await page.locator(".react-flow__node").first().waitFor();
  });

  await step("keeps the line ends of a file from Windows", async ({ page, open, ws, type, save, read, dirty }) => {
    await fs.writeFile(path.join(ws, "jdc", "docs", "win.md"), "# From Windows\r\n\r\nold\r\n");
    await fs.writeFile(path.join(ws, "win.txt"), "one\r\ntwo\r\n");
    for (const [file, start] of [["jdc/docs/win.md", "# From Windows\r\n\r\nold\r\n"], ["win.txt", "one\r\ntwo\r\n"]]) {
      await until(() => agent("GET", `/api/items/${encodeURIComponent(file)}`).then(() => true, () => false), "the new file");
      await page.waitForTimeout(500);
      await open(file);
      await type("new");
      await save();
      await until(async () => (await read(file)) === `${start}new`, `only the new words in ${file}, got ${JSON.stringify(await read(file))}`);
      await dirty(0);
    }
  });

  await step("keeps connections to shapes that are missing", async ({ page, open, ws, read }) => {
    const rel = "jdc/boards/sign-in-system.board.json", file = path.join(ws, rel);
    const board = JSON.parse(await fs.readFile(file, "utf8"));
    board.edges.push({ id: "e-loose", from: board.nodes[0].id, to: "n-not-there" });
    await fs.writeFile(file, JSON.stringify(board, null, 2));
    await page.waitForTimeout(1000);
    await open("Sign-in system");
    await page.locator(".react-flow__node").first().waitFor();
    await page.getByLabel("Inspector").getByRole("button", { name: "Database" }).click();
    await until(async () => JSON.parse(await read(rel)).nodes.length > board.nodes.length, "the new shape on disk");
    expect((await read(rel)).includes("e-loose"), "the loose connection still in the file");
  });

  await step("saves a field of the side panel with the keyboard", async ({ page, open, save, read }) => {
    await open("Sign-in system");
    await page.locator(".react-flow__node").first().waitFor();
    await page.getByLabel("Inspector").locator("textarea").first().fill("Written and saved at once");
    await save();
    await until(async () => (await read("jdc/boards/sign-in-system.board.json")).includes("Written and saved at once"), "the description on disk");
  });

  // An edit in the same instant as a redraw for another reason: the drawing was compared before the edit was in it.
  await step("saves every table added while the window is redrawing", async ({ page, open, read }) => {
    await open("Identity");
    await page.locator(".react-flow__node").first().waitFor();
    const before = JSON.parse(await read("jdc/models/identity.erd.json")).entities.length;
    await page.waitForTimeout(500);
    const lost = await page.evaluate(async () => {
      const bar = document.querySelector(".resizer"), add = document.querySelector('[title="Add entity"]');
      const saved = () => /Saved/.test(document.querySelector(".toolbar .grow + .muted").textContent);
      bar.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 300 }));
      let lost = 0;
      for (let i = 0; i < 40; i++) {
        window.dispatchEvent(new MouseEvent("mousemove", { clientX: 300 + (i % 2 ? 0 : 5) }));
        // Click as soon as the redraw is on the page, before its effects have run.
        await new Promise((r) => { const o = new MutationObserver(() => { o.disconnect(); add.click(); r(); }); o.observe(document.querySelector(".main"), { attributes: true }); });
        await new Promise((r) => setTimeout(r, 60));
        if (saved()) lost++;
      }
      window.dispatchEvent(new MouseEvent("mouseup"));
      return lost;
    });
    expect(!lost, `every added table to be marked as unsaved, ${lost} of 40 were not`);
    await until(async () => JSON.parse(await read("jdc/models/identity.erd.json")).entities.length === before + 40, "all 40 tables on disk");
  });

  await step("moving an older project into jdc/ saves open edits first, and the tab follows", async (t) => {
    // The other folder, with the layout from before jdc/.
    for (const f of await fs.readdir(path.join(t.other, "jdc"))) await fs.rename(path.join(t.other, "jdc", f), path.join(t.other, f));
    await fs.rmdir(path.join(t.other, "jdc"));
    await fs.writeFile(path.join(t.other, "docs", "own.md"), "# Not from the app\n\n[plan](sign-in-api.md)\n");
    await agent("POST", "/api/workspace/open", { path: t.other });
    const { page } = t, move = page.getByRole("button", { name: "Move them…" });
    await move.waitFor();
    await t.open("Sign-in API");
    await t.type("typed before the move ");
    await t.dirty(1);
    await move.click();
    const dialog = t.dialog("Move J-D-C's files into jdc");
    await dialog.getByText(/\d+ files will move/).waitFor();
    await dialog.getByText("Stays where it is (1)").click();
    await dialog.getByText("Not made by J-D-C.").waitFor();
    if (process.env.JDC_SHOTS) await page.screenshot({ path: path.join(process.env.JDC_SHOTS, "move.png") });
    await dialog.getByRole("button", { name: "Move", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await until(async () => (await page.locator(".tab.active").getAttribute("title")) === "jdc/docs/sign-in-api.md", "the tab to follow");
    const read = (rel) => fs.readFile(path.join(t.other, rel), "utf8");
    expect((await read("jdc/docs/sign-in-api.md")).includes("typed before the move"), "the edit in the moved file");
    expect((await read("docs/own.md")).includes("(../jdc/docs/sign-in-api.md)"), "the link in the file that stayed to be corrected");
    expect((await move.count()) === 0, "the offer to be gone");
    // The editor goes on in the new place.
    await t.type("and after ");
    await t.save();
    await until(async () => (await read("jdc/docs/sign-in-api.md")).includes("and after"), "the next edit in the new place");
    if (process.env.JDC_SHOTS) await page.screenshot({ path: path.join(process.env.JDC_SHOTS, "moved.png") });
  });

  // ---- drawing: keys and right-click menus
  const BOARD = "jdc/boards/sign-in-system.board.json", ERD = "jdc/models/identity.erd.json";
  const shape = (page, id) => page.locator(`.pane:not(.hidden) .react-flow__node[data-id="${id}"]`);
  /** An empty spot of the drawing in front: the top left corner, a little inwards. */
  const EMPTY = { x: 25, y: 25 };
  const ground = (page) => page.locator(".pane:not(.hidden) .react-flow__pane");
  const item = (page, name) => page.getByRole("menuitem", { name, exact: true });
  const drawing = (t, file) => async () => JSON.parse(await t.read(file));
  const picture = async (page, label) => { if (!process.env.JDC_SHOTS) return; await page.waitForTimeout(300); await page.screenshot({ path: path.join(process.env.JDC_SHOTS, `${name}-${label}.png`) }); };
  /** Open a drawing and wait until it has been framed. */
  const show = async (t, title, id) => { await t.open(title); await shape(t.page, id).waitFor(); await t.page.waitForTimeout(400); };

  await step("drawing: right click on empty board space adds a shape there, and undo works after a delete", async (t) => {
    const { page } = t, board = drawing(t, BOARD), before = await board();
    await show(t, "Sign-in system", "spa");
    await ground(page).click({ button: "right", position: { x: 60, y: 40 } });
    await item(page, "Add shape").hover();
    await item(page, "Queue").waitFor();
    await picture(page, "menu-board");
    await item(page, "Queue").click();
    await until(async () => (await board()).nodes.length === before.nodes.length + 1, "the new shape on disk");
    const added = (await board()).nodes.at(-1), box = await shape(page, added.id).boundingBox(), pane = await ground(page).boundingBox();
    expect(added.kind === "queue" && Math.abs(box.x + box.width / 2 - pane.x - 60) < 12 && Math.abs(box.y + box.height / 2 - pane.y - 40) < 12, "a queue where the mouse was");
    // The focused shape goes away with this, and so does the focus.
    await shape(page, added.id).click();
    await page.keyboard.press("Delete");
    await until(async () => (await board()).nodes.length === before.nodes.length, "the delete on disk");
    await page.keyboard.press(`${MOD}+z`);
    await until(async () => (await board()).nodes.length === before.nodes.length + 1, "undo on disk");
    await page.keyboard.press(`${MOD}+Shift+z`);
    await until(async () => (await board()).nodes.length === before.nodes.length, "redo on disk");
  });

  await step("drawing: a copied shape stays in its boundary, and the boundary can be taken apart", async (t) => {
    const { page } = t, board = drawing(t, BOARD), before = await board();
    await show(t, "Sign-in system", "db");
    await shape(page, "db").click();
    await page.keyboard.press(`${MOD}+c`);
    await page.keyboard.press(`${MOD}+v`);
    await until(async () => (await board()).nodes.length === before.nodes.length + 1, "the copy on disk");
    const copy = (await board()).nodes.at(-1);
    expect(copy.parent === "server" && copy.x === 290 && copy.y === 70, `the copy in the boundary, got ${JSON.stringify(copy)}`);
    await page.keyboard.press("ArrowRight");
    await until(async () => (await board()).nodes.at(-1).x === 300, "the arrow key on disk");
    await shape(page, "server").click({ position: { x: 12, y: 60 } });
    await page.keyboard.press(`${MOD}+Shift+g`);
    await until(async () => (await board()).nodes.every((n) => n.id !== "server"), "the boundary gone");
    const db = (await board()).nodes.find((n) => n.id === "db");
    expect(db.parent === undefined && db.x === 710 && db.y === 60, `the database where it was, got ${JSON.stringify(db)}`);
  });

  await step("drawing: the menu of a shape copies it, and the menu of empty space pastes it at the mouse", async (t) => {
    const { page } = t, board = drawing(t, BOARD), before = await board();
    await show(t, "Sign-in system", "google");
    await shape(page, "google").click({ button: "right" });
    await item(page, "Copy").click();
    await ground(page).click({ button: "right", position: EMPTY });
    await item(page, "Paste").click();
    await until(async () => (await board()).nodes.length === before.nodes.length + 1, "the pasted shape on disk");
    const id = (await board()).nodes.at(-1).id, box = await shape(page, id).boundingBox(), pane = await ground(page).boundingBox();
    expect(Math.abs(box.x - pane.x - EMPTY.x) < 12 && Math.abs(box.y - pane.y - EMPTY.y) < 12, "the copy at the mouse");
    // The same menu without a mouse: the menu key, then arrows.
    await page.keyboard.press("Escape");
    await page.locator(".pane:not(.hidden) .board-root").dispatchEvent("contextmenu");
    await item(page, "Add shape").waitFor();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await until(async () => (await board()).nodes.at(-1).kind === "service", "a service added with the keyboard");
  });

  await step("drawing: keys leave a drawing in a hidden tab alone", async (t) => {
    const { page } = t, board = drawing(t, BOARD), erd = drawing(t, ERD), before = await board();
    await show(t, "Sign-in system", "google");
    await shape(page, "google").click();
    await show(t, "Identity", "roles");
    await shape(page, "roles").locator(".ehead").click();
    await page.keyboard.press("Delete");
    await until(async () => (await erd()).entities.length === 3, "the table deleted on disk");
    await page.waitForTimeout(1200);
    expect((await board()).nodes.length === before.nodes.length, "the shape in the hidden tab to stay");
  });

  await step("drawing: an ERD table is copied, cut, pasted back with its keys, and undone", async (t) => {
    const { page } = t, erd = drawing(t, ERD), before = await erd();
    await show(t, "Identity", "roles");
    await shape(page, "user_roles").locator(".ehead").click();
    await page.keyboard.press(`${MOD}+c`);
    await page.keyboard.press(`${MOD}+v`);
    await until(async () => (await erd()).entities.length === 5, "the copy on disk");
    let now = await erd();
    expect(now.entities.at(-1).name === "user_roles_copy" && now.relationships.length === before.relationships.length + 2, "a copy with both foreign keys");
    await page.keyboard.press(`${MOD}+z`);
    await until(async () => (await erd()).entities.length === 4, "undo on disk");
    await shape(page, "roles").locator(".ehead").click();
    await page.keyboard.press(`${MOD}+x`);
    await until(async () => (await erd()).entities.length === 3, "the cut on disk");
    await page.keyboard.press(`${MOD}+v`);
    await until(async () => (await erd()).entities.length === 4, "the paste on disk");
    now = await erd();
    const sorted = (list) => JSON.stringify([...list].sort((a, b) => a.id.localeCompare(b.id)));
    expect(sorted(now.entities) === sorted(before.entities) && sorted(now.relationships) === sorted(before.relationships), "the same table and relationships as before the cut");
    await page.keyboard.press(`${MOD}+a`);
    await page.getByText("4 tables selected").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("heading", { name: "Model" }).waitFor();
  });

  await step("drawing: right click on empty ERD space adds a table there, and F2 names it", async (t) => {
    const { page } = t, erd = drawing(t, ERD);
    await show(t, "Identity", "roles");
    await ground(page).click({ button: "right", position: EMPTY });
    await picture(page, "menu-erd");
    await item(page, "Add table").click();
    await page.keyboard.press("F2");
    await page.locator(".inspector input:focus").waitFor();
    await page.keyboard.type("teams");
    await page.keyboard.press("Tab");
    await until(async () => (await erd()).entities.at(-1).name === "teams", "the named table on disk");
    const id = (await erd()).entities.at(-1).id;
    await shape(page, id).click({ button: "right" });
    await picture(page, "menu-table");
    await item(page, "Add field").click();
    await until(async () => (await erd()).entities.at(-1).fields.length === 2, "the new field on disk");
  });

  await browser.close();
}
await fs.rm(base, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
console.log(failures ? `${failures} step(s) failed` : "Nothing was lost.");
process.exit(failures ? 1 : 0);
