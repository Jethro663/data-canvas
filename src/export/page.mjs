/**
 * Builds the one HTML file of a project export: a list of all items on the
 * left, one item on the right. Pure (data in, text out); exportProject.ts
 * collects the data and saves the result.
 *
 * Rules for the file:
 *   - It needs nothing else: no server, no internet, no other file. Styles,
 *     script and images are inside it.
 *   - It cannot call out. The policy in its <head> refuses every request and
 *     every script except its own, which carries a one-time code (nonce).
 *   - Everything that comes from a workspace file goes through esc(), except
 *     `html` of a document, which renderMarkdown has already made safe.
 */
import { boardDiagram, boardText, erdDiagram, erdText, esc, graphDiagram } from "./diagrams.mjs";
import { SCRIPT, STYLE } from "./style.mjs";

/** Groups of the item list, in order. A document type that is not named here goes to "Documents". */
const GROUPS = [
  ["requirement", "Requirements"], ["decision", "Decisions"], ["api", "API specs"], ["ui-plan", "UI plans"], ["test-plan", "Test plans"],
  ["board", "Boards"], ["erd", "ERDs"], ["doc", "Documents"], ["meeting", "Meetings"], ["note", "Notes"], ["glossary", "Glossaries"],
];
const groupOf = (item) => { const key = item.type === "doc" ? item.kind : item.type; return GROUPS.some(([k]) => k === key) ? key : "doc"; };

/**
 * Give every item an address inside the file: "docs/Sign in.md" becomes
 * "docs-sign-in". Readable, and stable between exports, so a link to one item keeps working.
 * @returns {Map<string, string>} path -> address (without #)
 */
export function addressesFor(paths) {
  const used = new Set(["overview", "traceability", "graph", "arrow", "arrow-typed"]);
  return new Map([...paths].sort().map((path) => {
    const base = path.replace(/\.(board\.json|erd\.json|md|markdown)$/i, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "item";
    let address = base;
    for (let n = 2; used.has(address); n++) address = `${base}-${n}`;
    used.add(address);
    return [path, address];
  }));
}

const chip = (status) => (status ? `<span class="chip st-${esc(String(status).replace(/\W/g, ""))}">${esc(status)}</span>` : "");
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const diagram = (html) => (html ? `<div class="zoom" role="group" aria-label="Zoom"><button type="button" data-zoom="0.8" aria-label="Zoom out">−</button><button type="button" data-zoom="1.25" aria-label="Zoom in">+</button><button type="button" data-zoom="fit">Fit</button></div>${html}` : '<p class="muted">Nothing drawn yet.</p>');

/**
 * @param {object} project
 * @param {string} project.name
 * @param {string} project.date      when it was exported, as shown to the reader
 * @param {string} project.nonce     random code that lets the file's own script run
 * @param {object[]} project.items   {address, id, path, type, kind, title, status, tags, errors} plus
 *                                   `html` (documents), `data` (boards, ERDs) or `raw` (a file that could not be read as either), and `sql` (ERDs)
 * @param {object} project.graph     Workspace.graph() output
 * @param {Map} project.positions    where layoutGraph put each graph node
 * @param {object | null} project.trace  traceability report, or null to leave it out
 */
export function buildPage({ name, date, nonce, items, graph, positions, trace }) {
  const byPath = new Map(items.map((i) => [i.path, i]));
  const byId = new Map(items.filter((i) => i.id).map((i) => [i.id, i]));
  const href = (path) => (byPath.has(path) ? `#${byPath.get(path).address}` : null);
  const linkTo = (x) => { const to = href(x.path); return to ? `<a href="${esc(to)}">${esc(x.title)}</a>` : x.path ? esc(x.title) : `<span class="bad">${esc(x.title)} (missing)</span>`; };
  const node = new Map(graph.nodes.map((n) => [n.key, n]));

  const groups = GROUPS.map(([key, label]) => [label, items.filter((i) => groupOf(i) === key).sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }))]).filter(([, list]) => list.length);
  const sorted = groups.flatMap(([, list]) => list);

  const linksOf = (item) => {
    const row = (e, other) => `<li><span class="muted">${esc(e.type.replace(/_/g, " "))}</span> ${linkTo(node.get(other))}${e.note ? ` <span class="muted">${esc(e.note)}</span>` : ""}</li>`;
    const own = graph.nodes.find((n) => n.path === item.path)?.key;
    const out = graph.edges.filter((e) => e.from === own).map((e) => row(e, e.to)), back = graph.edges.filter((e) => e.to === own).map((e) => row(e, e.from));
    return (out.length ? `<h2>Links to</h2><ul>${out.join("")}</ul>` : "") + (back.length ? `<h2>Linked from</h2><ul>${back.join("")}</ul>` : "");
  };

  const contentOf = (item) => {
    if (item.raw !== undefined) return `<p class="bad">This file has errors: ${esc(item.errors.join("; "))}</p><pre>${esc(item.raw)}</pre>`;
    if (item.type === "doc") return `<div class="body">${item.html}</div>`;
    const about = item.data.description ? `<p>${esc(item.data.description)}</p>` : "";
    if (item.type === "board") return `${about}${diagram(boardDiagram(item.data, (id) => { const t = byId.get(id); return t ? { title: t.title, href: `#${esc(t.address)}` } : null; }))}<details><summary>Board as text</summary>${boardText(item.data)}</details>`;
    return `${about}${diagram(erdDiagram(item.data))}<details><summary>Tables as text</summary>${erdText(item.data)}</details><details><summary>MySQL code</summary><pre>${esc(item.sql)}</pre></details>`;
  };
  const article = (address, title, meta, body) => `<article id="${esc(address)}"><h1>${esc(title)}</h1>${meta ? `<p class="meta">${meta}</p>` : ""}${body}</article>`;

  const overview = () => {
    const s = trace?.summary;
    const coverage = s ? `<p>${plural(s.requirements, "requirement")}: ${s.implemented} implemented, ${s.tested} tested. ${s.gaps ? `${plural(s.gaps, "gap")} left. ` : ""}<a href="#traceability">See the traceability report</a>.</p>` : "";
    const rows = groups.map(([label, list]) => `<h2>${label}</h2><ul>${list.map((i) => `<li>${linkTo(i)} ${chip(i.status)}</li>`).join("")}</ul>`).join("");
    return article("overview", name, `<span>Exported ${esc(date)}</span><span>${plural(items.length, "item")}</span>`, coverage + (rows || "<p>This project has no documents, boards or ERDs yet.</p>"));
  };
  const traceability = () => {
    const cell = (list, needed) => `<td>${list.length ? `<ul>${list.map((x) => `<li>${linkTo(x)}</li>`).join("")}</ul>` : needed ? '<span class="bad">None</span>' : ""}</td>`;
    const rows = trace.requirements.map((r) => `<tr><th scope="row">${linkTo(r)}</th><td>${chip(r.status)}</td><td>${r.criteria.total ? `${r.criteria.done} of ${r.criteria.total}` : ""}</td>${cell(r.implementedBy, true)}${cell(r.testedBy, true)}${cell(r.documentedBy)}${cell(r.decisions)}${cell(r.dependsOn)}</tr>`).join("");
    const gaps = trace.gaps.map((g) => `<li>${linkTo(g.item)}: ${esc(g.message)}</li>`).join("");
    return article("traceability", "Traceability", "", `<p>What implements and tests each requirement, from the links recorded in the project. It does not prove that code or tests exist or pass.</p><div class="wide"><table><thead><tr>${["Requirement", "Status", "Criteria met", "Implemented by", "Tested by", "Documented by", "Decisions", "Depends on"].map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div><h2>Gaps</h2>${gaps ? `<ul>${gaps}</ul>` : "<p>None found.</p>"}`);
  };
  const graphPage = () => article("graph", "Graph", "", `<p>Every item and how they link. Solid lines are typed links; dashed lines are mentions in the content.</p>${diagram(graphDiagram(graph, positions, (path) => { const to = href(path); return to && esc(to); }))}`);

  const showGraph = graph.edges.length > 0;
  const navItem = (address, label) => `<li><a href="#${esc(address)}">${esc(label)}</a></li>`;
  const nav = `<section><ul>${navItem("overview", "Overview")}${trace ? navItem("traceability", "Traceability") : ""}${showGraph ? navItem("graph", "Graph") : ""}</ul></section>`
    + groups.map(([label, list]) => `<section><h2>${label}</h2><ul>${list.map((i) => navItem(i.address, i.title)).join("")}</ul></section>`).join("");
  const pages = sorted.map((i) => article(i.address, i.title, `${chip(i.status)}<span>${esc(i.path)}</span>${i.tags.length ? `<span>${esc(i.tags.join(", "))}</span>` : ""}`, contentOf(i) + linksOf(i)));

  const marker = (id, cls) => `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path class="${cls}" d="M0,0L10,5L0,10z"/></marker>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Data Canvas">
<title>${esc(name)}</title>
<style>${STYLE}</style>
</head>
<body>
<svg class="defs" aria-hidden="true"><defs>${marker("arrow", "a")}${marker("arrow-typed", "b")}</defs></svg>
<div class="page">
<nav aria-label="Items"><div class="bar"><a class="name" href="#overview">${esc(name)}</a><button type="button" class="menu" aria-expanded="false">Contents</button></div>
<div class="list"><input class="needs-js" type="search" placeholder="Search" aria-label="Search all items"><p class="none muted" hidden>Nothing found.</p>${nav}</div></nav>
<main>
${[overview(), ...(trace ? [traceability()] : []), ...(showGraph ? [graphPage()] : []), ...pages].join("\n")}
</main>
</div>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`;
}
