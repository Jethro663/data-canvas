/**
 * Builds the one HTML file of a project export: laid out like a code editor,
 * with a list of all items on the left and one item on the right. Pure (data
 * in, text out); exportProject.ts collects the data and saves the result.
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

/** A status always comes with its name: colour alone says nothing to some readers. */
const state = (status) => (status ? ` st-${esc(String(status).replace(/\W/g, ""))}` : "");
const chip = (status) => (status ? `<span class="chip${state(status)}"><i class="dot"></i>${esc(status)}</span>` : "");
const crumbs = (parts, status) => `<p class="crumbs">${parts.map((p) => `<span class="crumb">${esc(p)}</span>`).join(" ")}${chip(status)}</p>`;
/** Text of a document without its markup. What is left of a "<" can no longer start a tag. */
const plain = (html) => html.replace(/<[^>]*>/g, " ").replace(/</g, "&lt;").replace(/\s+/g, " ").trim();
/** "Shop design" becomes SD, for the badge before the project's name. */
const initials = (name) => (name.match(/[\p{L}\p{N}]+/gu) ?? ["?"]).slice(0, 3).map((w) => [...w][0].toUpperCase()).join("");
const sizeOf = (list) => (Array.isArray(list) ? list.length : 0);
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

  const edgesOf = (item) => {
    const own = graph.nodes.find((n) => n.path === item.path)?.key;
    return { out: graph.edges.filter((e) => e.from === own), back: graph.edges.filter((e) => e.to === own) };
  };
  const linksOf = (item) => {
    const { out, back } = edgesOf(item);
    if (!out.length && !back.length) return "";
    const box = (e, other) => {
      const x = node.get(other), to = href(x.path);
      const about = `<small>${esc(e.type.replace(/_/g, " "))}${e.note ? `: ${esc(e.note)}` : ""}</small>`;
      return `<li>${to ? `<a class="link-box" href="${esc(to)}">${esc(x.title)}${about}</a>` : `<span class="link-box">${x.path ? esc(x.title) : `<span class="bad">${esc(x.title)} (missing)</span>`}${about}</span>`}</li>`;
    };
    const side = (title, list, empty) => `<div><h3>${title}</h3>${list.length ? `<ul>${list.join("")}</ul>` : `<p>${empty}</p>`}</div>`;
    return `<h2>Links</h2><div class="links">${side("Linked from", back.map((e) => box(e, e.from)), "Nothing links here.")}<div class="here"><span aria-hidden="true">→</span><span class="link-box">${esc(item.title)}</span><span aria-hidden="true">→</span></div>${side("Links to", out.map((e) => box(e, e.to)), "It links to nothing.")}</div>`;
  };

  /** What an item is about, in one or two lines, for its folder on the overview. */
  const summaryOf = (item) => (item.raw !== undefined ? "This file has errors." : item.type === "doc" ? plain(/<p[ >][\s\S]*?<\/p>/.exec(item.html)?.[0] ?? "") : esc(item.data.description));
  const sizeText = (item) => {
    const d = item.data, n = edgesOf(item), links = n.out.length + n.back.length;
    return [d && item.type === "board" ? plural(sizeOf(d.nodes), "shape") : d && item.type === "erd" ? plural(sizeOf(d.entities), "table") : "", links ? plural(links, "link") : ""].filter(Boolean).join(" · ");
  };

  const contentOf = (item) => {
    if (item.raw !== undefined) return `<p class="notice err">This file has errors: ${esc(item.errors.join("; "))}</p><pre>${esc(item.raw)}</pre>`;
    if (item.type === "doc") return `<div class="body">${item.html}</div>`;
    if (item.type === "board") return `${diagram(boardDiagram(item.data, (id) => { const t = byId.get(id); return t ? { title: t.title, href: `#${esc(t.address)}` } : null; }))}<details><summary>Board as text</summary>${boardText(item.data)}</details>`;
    return `${diagram(erdDiagram(item.data))}<details><summary>Tables as text</summary>${erdText(item.data)}</details><details><summary>MySQL code</summary><pre>${esc(item.sql)}</pre></details>`;
  };
  const article = (address, head, body, about = "") => `<article id="${esc(address)}"${body.includes('class="dia"') || address === "traceability" ? ' class="full"' : ""}${about}>${head}${body}</article>`;
  /** One of the pages about the whole project. */
  const page = (address, title, lede, body) => article(address, `${crumbs([name, title])}<h1>${esc(address === "overview" ? name : title)}</h1><p class="lede">${lede}</p>`, body);
  const itemPage = (item) => {
    const words = item.type === "doc" && item.raw === undefined ? plain(item.html).split(" ").filter(Boolean).length : 0;
    const kind = item.type === "doc" ? (item.kind && item.kind !== "doc" ? item.kind : "document").replace(/-/g, " ") : item.type === "erd" ? "ERD" : item.type;
    const meta = [chip(item.status), `<span>${esc(kind[0].toUpperCase() + kind.slice(1))}</span>`, ...item.tags.map((t) => `<span>#${esc(t)}</span>`), words ? `<span>${Math.ceil(words / 220)} min read</span>` : ""].join("");
    const head = `<header class="doc-head"><div class="meta">${meta}</div><h1>${esc(item.title)}</h1>${item.data?.description ? `<p>${esc(item.data.description)}</p>` : ""}</header>`;
    return article(item.address, crumbs(item.path.split("/"), item.status) + head, contentOf(item) + linksOf(item), ` data-path="${esc(item.path)}"${words ? ` data-words="${words}"` : ""}`);
  };

  const overview = () => {
    const s = trace?.summary;
    const coverage = s ? `<div class="notice${s.gaps ? " warn" : ""}">${plural(s.requirements, "requirement")}: ${s.implemented} implemented, ${s.tested} tested. ${s.gaps ? `${plural(s.gaps, "gap")} left. ` : ""}<a href="#traceability">See the traceability report</a></div>` : "";
    const folder = (i) => `<a class="folder" href="#${esc(i.address)}"><span class="tag${state(i.status)}">${i.status ? '<i class="dot"></i>' : ""}${esc(i.status || i.kind || i.type)}</span><span class="in"><strong>${esc(i.title)}</strong>${summaryOf(i) ? `<span class="sum">${summaryOf(i)}</span>` : ""}<small>${sizeText(i)}</small></span></a>`;
    const tally = (list) => [...new Set(list.map((i) => i.status).filter(Boolean))].map((st) => `${list.filter((i) => i.status === st).length} ${esc(st)}`).join(", ");
    const drawers = groups.map(([label, list]) => `<details class="drawer" open><summary><h2>${label}</h2><b>${list.length}</b><span class="hint">${tally(list)}</span></summary><div class="folders">${list.map(folder).join("")}</div></details>`).join("");
    return page("overview", "Overview", drawers ? "Pick an item from a drawer to read it." : "This project has no documents, boards or ERDs yet.", coverage + (drawers && `<div class="cabinet">${drawers}</div>`));
  };
  const traceability = () => {
    const cell = (list, needed) => `<td>${list.length ? `<ul>${list.map((x) => `<li>${linkTo(x)}</li>`).join("")}</ul>` : needed ? '<span class="bad">None</span>' : ""}</td>`;
    const rows = trace.requirements.map((r) => `<tr><th scope="row">${linkTo(r)}</th><td>${chip(r.status)}</td><td>${r.criteria.total ? `${r.criteria.done} of ${r.criteria.total}` : ""}</td>${cell(r.implementedBy, true)}${cell(r.testedBy, true)}${cell(r.documentedBy)}${cell(r.decisions)}${cell(r.dependsOn)}</tr>`).join("");
    const gaps = trace.gaps.map((g) => `<li>${linkTo(g.item)}: ${esc(g.message)}</li>`).join("");
    return page("traceability", "Traceability", "What implements and tests each requirement, from the links recorded in the project. It does not prove that code or tests exist or pass.", `<div class="wide"><table><thead><tr>${["Requirement", "Status", "Criteria met", "Implemented by", "Tested by", "Documented by", "Decisions", "Depends on"].map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div><h2>Gaps</h2>${gaps ? `<div class="notice warn"><ul>${gaps}</ul></div>` : "<p>None found.</p>"}`);
  };
  const graphPage = () => page("graph", "Graph", "Every item and how they link. Solid lines are typed links; dashed lines are mentions in the content.", diagram(graphDiagram(graph, positions, (path) => { const to = href(path); return to && esc(to); })));

  const showGraph = graph.edges.length > 0;
  const views = [["overview", "Overview", "🏠"], ...(trace ? [["traceability", "Traceability", "✅"]] : []), ...(showGraph ? [["graph", "Graph", "🕸️"]] : [])];
  const EXT = { doc: "md", board: "board", erd: "erd" };
  const navItem = (i) => `<li><a href="#${esc(i.address)}" title="${esc(i.title)}${i.status ? ` (${esc(i.status)})` : ""}"><i class="dot${state(i.status)}"></i><span class="nm">${esc(i.title)}</span><span class="ext" aria-hidden="true">${EXT[i.type] ?? ""}</span></a></li>`;
  const nav = `<section class="top"><ul>${views.map(([address, label, icon]) => `<li><a href="#${address}"><span aria-hidden="true">${icon}</span><span class="nm">${label}</span></a></li>`).join("")}</ul></section>`
    + groups.map(([label, list]) => `<details open><summary>${label}<span class="count">${list.length}</span></summary><ul>${list.map(navItem).join("")}</ul></details>`).join("");
  const rail = `<button type="button" class="toggle" aria-expanded="true"><span aria-hidden="true">📁</span>Files</button>`
    + views.map(([address, label, icon]) => `<a href="#${address}" title="${label}"><span aria-hidden="true">${icon}</span>${{ overview: "Home", traceability: "Trace" }[address] ?? label}</a>`).join("");
  const pages = sorted.map(itemPage);

  const marker = (id, cls) => `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path class="${cls}" d="M0,0L10,5L0,10z"/></marker>`;
  return `<!doctype html>
<html lang="en" data-theme="dark">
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
<div class="app">
<header class="titlebar">
<button type="button" class="menu toggle only-small" aria-label="Contents" aria-expanded="false">☰</button>
<a class="brand" href="#overview" title="${esc(name)}"><span class="logo" aria-hidden="true">${esc(initials(name))}</span><span>${esc(name)}</span></a>
<div class="find"><input type="search" placeholder="Search all items" aria-label="Search all items"><kbd>/</kbd></div>
<div class="tools"><button type="button" class="size" data-by="-1" aria-label="Smaller text">A−</button><button type="button" class="size" data-by="1" aria-label="Larger text">A+</button>
<div class="themes" role="group" aria-label="Theme">${["Dark", "Light", "Book"].map((t) => `<button type="button" data-set="${t.toLowerCase()}">${t}</button>`).join("")}</div></div>
</header>
<div class="frame">
<div class="rail" role="group" aria-label="Views">${rail}</div>
<nav aria-label="Items"><h2 class="panel-title">Explorer</h2><p class="none muted" hidden>Nothing found.</p>${nav}</nav>
<div class="editor">
<div class="tabs" role="group" aria-label="Open items"></div>
<div class="bar-crumbs"></div>
<div class="view">
<main tabindex="-1">
${[overview(), ...(trace ? [traceability()] : []), ...(showGraph ? [graphPage()] : []), ...pages].join("\n")}
</main>
<aside class="outline" aria-label="Outline"><h2>Outline</h2><div></div></aside>
</div>
</div>
</div>
<footer class="statusbar"><span class="path"></span><span class="words"></span><span class="right"><span>Exported ${esc(date)}</span><span class="in-theme"></span><span>${plural(items.length, "item")}</span></span></footer>
</div>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`;
}
