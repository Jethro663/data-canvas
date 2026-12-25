/**
 * Traceability report: for every requirement, what implements it, what tests
 * it and what is still missing. Used by GET /api/traceability, `jdc trace` and
 * the Traceability tab. Everything here is pure: it reads the workspace graph
 * (Workspace.graph) and returns data or text; it never writes a file.
 *
 * Rules:
 *   - A requirement is a document whose frontmatter has `type: requirement`.
 *   - Only typed links in links.json count, and direction matters:
 *       X implements REQ, X tests REQ, X documents REQ,
 *       REQ decided_by X, REQ requires X, REQ depends_on X.
 *     A plain mention ([[id]], a Markdown link, a board card) says two items
 *     are related, not that one fulfils the other. Those and all other links
 *     are listed under `other` and never count as coverage.
 *   - Archived items are left out: an archived requirement needs no coverage
 *     and an archived test or implementation gives none.
 *   - The report shows recorded links. It does not prove that code or tests
 *     exist or pass.
 */

/** Columns of the report: which link type fills each one, and which end the requirement is on. */
const RELATIONS = [
  { key: "implementedBy", types: ["implements"], requirementIs: "to" },
  { key: "testedBy", types: ["tests"], requirementIs: "to" },
  { key: "documentedBy", types: ["documents"], requirementIs: "to" },
  { key: "decisions", types: ["decided_by"], requirementIs: "from" },
  { key: "dependsOn", types: ["requires", "depends_on"], requirementIs: "from" },
];

/** Document types expected to point at something, and the link type that does it. */
const EXPECTED_LINK = { "test-plan": "tests", api: "implements", "ui-plan": "implements" };

/**
 * Count the checkboxes of a requirement's Markdown body. Uses the "Acceptance
 * criteria" section when there is one, otherwise the whole document. Code
 * blocks and empty checkboxes (left over from the template) are ignored.
 */
export function countCriteria(body) {
  const text = body.replace(/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1[^\n]*$/gm, "");
  let section = text;
  const head = /^(#{1,6})[ \t]+[^\n]*acceptance criteria[^\n]*$/im.exec(text);
  if (head) {
    const rest = text.slice(head.index + head[0].length);
    const end = new RegExp(`^#{1,${head[1].length}}[ \\t]`, "m").exec(rest);
    section = end ? rest.slice(0, end.index) : rest;
  }
  const boxes = [...section.matchAll(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\][ \t]+\S/gm)];
  return { done: boxes.filter((m) => m[1] !== " ").length, total: boxes.length };
}

/**
 * @param {{nodes: object[], edges: object[]}} graph  Workspace.graph() output, unfocused
 * @param {{name: string, criteriaOf: (key: string) => {done: number, total: number}}} opts
 */
export function buildTraceability(graph, { name, criteriaOf }) {
  const nodes = new Map(graph.nodes.map((n) => [n.key, n]));
  const live = (key) => nodes.get(key)?.status !== "archived";
  const brief = (key) => { const n = nodes.get(key); return { id: n.id ?? key, title: n.title, path: n.path, type: n.type, kind: n.kind, status: n.status, ...(n.missing ? { missing: true } : {}) }; };
  const allRequirements = graph.nodes.filter((n) => n.type === "doc" && n.kind === "requirement");
  const gaps = [];
  const gap = (code, key, message) => gaps.push({ code, item: brief(key), message });

  const requirements = allRequirements.filter((n) => live(n.key)).map((n) => {
    const row = { ...brief(n.key), tags: n.tags, criteria: criteriaOf(n.key), other: [] };
    const listed = new Set();
    const touching = graph.edges.filter((e) => (e.from === n.key || e.to === n.key) && live(e.from) && live(e.to));
    for (const rel of RELATIONS) {
      const otherEnd = rel.requirementIs === "to" ? "from" : "to";
      const keys = new Set(touching.filter((e) => e.explicit && rel.types.includes(e.type) && e[rel.requirementIs] === n.key && e[otherEnd] !== n.key).map((e) => e[otherEnd]));
      for (const k of keys) listed.add(k);
      row[rel.key] = [...keys].map(brief);
    }
    // Everything else once per item, so a mention that deserves a typed link is easy to spot.
    for (const e of touching) {
      const out = e.from === n.key;
      const k = out ? e.to : e.from;
      if (k === n.key || listed.has(k)) continue;
      listed.add(k);
      row.other.push({ ...brief(k), link: e.type, direction: out ? "to" : "from", typed: !!e.explicit });
    }
    row.implemented = row.implementedBy.some((x) => !x.missing);
    row.tested = row.testedBy.some((x) => !x.missing);
    if (!row.implemented) gap("not_implemented", n.key, "Nothing implements this requirement.");
    if (!row.tested) gap("not_tested", n.key, "Nothing tests this requirement.");
    if (n.status === "implemented" && row.criteria.done < row.criteria.total) gap("criteria_open", n.key, `Marked implemented, but ${row.criteria.total - row.criteria.done} of ${row.criteria.total} acceptance criteria are unchecked.`);
    return row;
  });

  for (const n of graph.nodes) {
    const type = n.type === "doc" && live(n.key) ? EXPECTED_LINK[n.kind] : undefined;
    if (type && !graph.edges.some((e) => e.explicit && e.type === type && e.from === n.key && !nodes.get(e.to).missing)) gap("unlinked", n.key, `This ${n.kind} document has no "${type}" link to another item.`);
  }
  for (const e of graph.edges) {
    const from = nodes.get(e.from), to = nodes.get(e.to);
    if (!e.explicit || (!from.missing && !to.missing)) continue;
    gap("broken_link", from.missing ? e.to : e.from, `Link "${e.from} ${e.type} ${e.to}" points to an item that does not exist.`);
  }

  const count = (test) => requirements.filter(test).length;
  return {
    workspace: name,
    generatedAt: new Date().toISOString(),
    summary: {
      requirements: requirements.length,
      implemented: count((r) => r.implemented),
      tested: count((r) => r.tested),
      covered: count((r) => r.implemented && r.tested),
      criteriaDone: requirements.reduce((sum, r) => sum + r.criteria.done, 0),
      criteriaTotal: requirements.reduce((sum, r) => sum + r.criteria.total, 0),
      archivedSkipped: allRequirements.length - requirements.length,
      gaps: gaps.length,
    },
    requirements,
    gaps,
  };
}

const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const itemName = (x) => (x.missing ? `${oneLine(x.title)} (missing)` : oneLine(x.title));
const criteriaText = (c) => (c.total ? `${c.done}/${c.total}` : "");

/** The report as a Markdown document that reads well outside J-D-C too (names, no [[id]] links). */
export function traceabilityToMarkdown(report) {
  // Titles are user text: escape what would break a table cell or turn into markup.
  const cell = (s) => oneLine(s).replace(/[\\|<>*_`[\]]/g, "\\$&");
  const list = (items, empty = "") => items.map((x) => cell(itemName(x))).join("<br>") || empty;
  const s = report.summary;
  const lines = [
    `# Traceability report: ${cell(report.workspace)}`, "",
    `Generated ${report.generatedAt.slice(0, 16).replace("T", " ")} UTC from the typed links in \`links.json\`. It shows recorded links, not proof that code or tests exist or pass.`, "",
    "## Summary", "",
    "| Measure | Count |", "| --- | --- |",
    `| Requirements | ${s.requirements} |`,
    `| With an implementation | ${s.implemented} |`,
    `| With a test | ${s.tested} |`,
    `| With both | ${s.covered} |`,
    `| Acceptance criteria checked | ${s.criteriaDone} of ${s.criteriaTotal} |`,
    `| Gaps | ${s.gaps} |`,
    ...(s.archivedSkipped ? [`| Archived requirements left out | ${s.archivedSkipped} |`] : []),
    "", "## Requirements", "",
  ];
  if (report.requirements.length) {
    lines.push("| Requirement | Status | Criteria | Implemented by | Tested by | Documented by | Decisions | Depends on |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const r of report.requirements) lines.push(`| ${cell(r.title)} | ${cell(r.status)} | ${criteriaText(r.criteria)} | ${list(r.implementedBy, "**none**")} | ${list(r.testedBy, "**none**")} | ${list(r.documentedBy)} | ${list(r.decisions)} | ${list(r.dependsOn)} |`);
  } else lines.push("No requirements. Give a document the type `requirement` to include it.");
  lines.push("", "## Gaps", "");
  if (report.gaps.length) for (const g of report.gaps) lines.push(`- **${cell(itemName(g.item))}**: ${cell(g.message)}`);
  else lines.push("None found.");
  return lines.join("\n") + "\n";
}

/** One row per requirement for a spreadsheet (RFC 4180 quoting; several items in a cell are joined with "; "). */
export function traceabilityToCsv(report) {
  // A cell starting with = + - @ would run as a formula in a spreadsheet, so it gets a leading apostrophe.
  const cell = (v) => { let t = oneLine(v); if (/^[=+\-@]/.test(t)) t = `'${t}`; return /[",]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const list = (items) => items.map(itemName).join("; ");
  const rows = [["id", "title", "status", "criteria_done", "criteria_total", "implemented", "tested", "implemented_by", "tested_by", "documented_by", "decisions", "depends_on", "path"]];
  for (const r of report.requirements) rows.push([r.id, r.title, r.status, r.criteria.done, r.criteria.total, r.implemented ? "yes" : "no", r.tested ? "yes" : "no", list(r.implementedBy), list(r.testedBy), list(r.documentedBy), list(r.decisions), list(r.dependsOn), r.path]);
  return rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
