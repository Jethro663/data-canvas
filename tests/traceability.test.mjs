// Traceability report tests: what counts as coverage, what is reported as a
// gap, how acceptance criteria are counted, and the Markdown and CSV exports.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Workspace } from "../server/workspace.mjs";
import { countCriteria, traceabilityToCsv, traceabilityToMarkdown } from "../server/traceability.mjs";

async function withWorkspace(run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "jdc-trace-"));
  const ws = new Workspace(root);
  try {
    await ws.init({ name: "Test" });
    const doc = (title, kind, extra = {}) => ws.createItem({ type: "doc", title, kind, ...extra }, "ui");
    await run({ ws, root, doc, link: (from, type, to) => ws.addLink({ from: from.id, type, to: to.id }, "ui") });
  } finally { ws.close(); await fs.rm(root, { recursive: true, force: true }); }
}
const codes = (report, item) => report.gaps.filter((g) => g.item.id === item.id).map((g) => g.code).sort();

test("only typed links in the right direction count as coverage", () => withWorkspace(async ({ ws, doc, link }) => {
  const covered = await doc("Covered", "requirement");
  const mentioned = await doc("Mentioned", "requirement");
  const backwards = await doc("Backwards", "requirement");
  const api = await doc("API", "api", { content: `# API\n\nSee [[${mentioned.id}]].\n` });
  const plan = await doc("Plan", "test-plan");
  await link(api, "implements", covered);
  await link(plan, "tests", covered);
  await link(backwards, "tests", plan);

  const report = ws.traceability();
  const row = (x) => report.requirements.find((r) => r.id === x.id);
  assert.deepEqual([row(covered).implemented, row(covered).tested], [true, true]);
  assert.deepEqual(row(covered).implementedBy.map((x) => x.id), [api.id]);
  assert.deepEqual(codes(report, covered), []);
  assert.deepEqual(codes(report, mentioned), ["not_implemented", "not_tested"]);
  assert.deepEqual(row(mentioned).other.map((x) => [x.id, x.typed]), [[api.id, false]], "a mention is listed but does not count");
  assert.equal(row(backwards).tested, false);
  assert.deepEqual({ ...report.summary, gaps: 0 }, { requirements: 3, implemented: 1, tested: 1, covered: 1, criteriaDone: 0, criteriaTotal: 0, archivedSkipped: 0, gaps: 0 });
}));

test("archived items are left out on both sides", () => withWorkspace(async ({ ws, doc, link }) => {
  const req = await doc("Live", "requirement");
  await doc("Old", "requirement", { status: "archived" });
  const plan = await doc("Old plan", "test-plan", { status: "archived" });
  await link(plan, "tests", req);
  const report = ws.traceability();
  assert.deepEqual(report.requirements.map((r) => r.id), [req.id]);
  assert.equal(report.summary.archivedSkipped, 1);
  assert.equal(report.requirements[0].tested, false, "an archived test gives no coverage");
}));

test("reports unlinked documents, broken links and unfinished implemented requirements", () => withWorkspace(async ({ ws, doc, link }) => {
  const req = await doc("Req", "requirement", { status: "implemented", content: "# Req\n\n## Acceptance criteria\n\n- [x] one\n- [ ] two\n" });
  const loose = await doc("Loose plan", "test-plan");
  const gone = await doc("Gone", "api");
  await link(gone, "implements", req);
  await ws.deleteItem(gone.id, { force: true }, "ui");
  // A forced delete may tidy links.json, so write the dangling link back the way an outside editor could.
  await ws.writeRaw("links.json", Buffer.from(JSON.stringify({ formatVersion: 1, links: [{ id: "lnk-x", from: gone.id, type: "implements", to: req.id }] }, null, 2) + "\n"));
  const report = ws.traceability();
  assert.deepEqual(codes(report, req), ["broken_link", "criteria_open", "not_implemented", "not_tested"]);
  assert.deepEqual(codes(report, loose), ["unlinked"]);
  assert.ok(report.requirements[0].implementedBy[0].missing);
}));

test("counts checkboxes in the acceptance criteria section only", () => {
  assert.deepEqual(countCriteria("# R\n\n- [x] elsewhere\n\n## Acceptance criteria\n\n- [x] a\n- [ ] b\n- [ ] \n\n### Edge cases\n\n1. [X] c\n\n```md\n- [ ] sample\n```\n\n## Open\n\n- [ ] no\n"), { done: 2, total: 3 });
  assert.deepEqual(countCriteria("- [x] a\n* [ ] b\n"), { done: 1, total: 2 }, "falls back to the whole document");
  assert.deepEqual(countCriteria("nothing"), { done: 0, total: 0 });
});

test("exports escape user text", () => withWorkspace(async ({ ws, doc, link }) => {
  const req = await doc("Export me", "requirement");
  const api = await doc("First", "api"), other = await doc("Second", "api");
  await link(api, "implements", req);
  await link(other, "implements", req);
  const report = ws.traceability();
  report.requirements[0].title = '=SUM(1), a "b" | <i>c</i>';
  const csv = traceabilityToCsv(report).split("\r\n");
  assert.equal(csv.length, 3);
  assert.ok(csv[1].includes(`"'=SUM(1), a ""b"" | <i>c</i>"`), csv[1]);
  assert.ok(csv[1].includes("First; Second"));
  const row = traceabilityToMarkdown(report).split("\n").find((l) => l.includes("SUM"));
  assert.ok(row.includes("\\| \\<i\\>c"), row);
  assert.equal(row.match(/(?<!\\)\|/g).length, 9, "the pipe in the title does not add a column");
  assert.ok(row.includes("First<br>Second") && row.includes("**none**"));
}));
