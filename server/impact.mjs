/**
 * Impact check: "if I change this, what do I read again, what may break, and
 * which tests do I run?" Works for a canvas item or for a code file.
 *
 * It follows what is written down: typed links, mentions, pinned code, and the
 * import lines of code files (see code.mjs). Each result says why it is listed.
 * It cannot see code that is loaded another way, so an empty list is no proof.
 * Archived items are left out.
 *
 *   reRead     what the item rests on: its pinned code, and the items it
 *              requires, implements, was decided by, and so on
 *   mayBreak   what rests on it: items that link to it, directly or through
 *              others, items that share its code, and code that imports it
 *   tests      test files that are pinned, import the code, or are named after
 *              it; and test plans linked to it
 */
import path from "node:path";
import { ImportFinder, isTest } from "./code.mjs";
import { describePins, pinFiles, staleIds } from "./pins.mjs";

/** How far to follow links between items, and imports between files. */
const ITEM_STEPS = 3, IMPORT_STEPS = 2, TEST_STEPS = 3;
/** Longest list in an answer; `more` counts the rest. */
const MAX_LIST = 60;
/** Links that pass a change on: when X depends on Y, a change of Y reaches X and whatever depends on X. */
const PASSES_ON = new Set(["requires", "depends_on", "implements", "uses"]);

/** A link type as a verb: "requires", "was decided by". */
export const verb = (type) => ({ decided_by: "was decided by", related_to: "is related to" })[type] ?? type.replaceAll("_", " ");

export function buildImpact(ws, idOrPath) {
  const target = ws.resolve(idOrPath);
  const isItem = ["doc", "board", "erd"].includes(target.type);
  const graph = ws.graph();
  // Links in the order of links.json, then mentions by name, so the answer does not depend on the order files were read in.
  const edges = [...graph.edges.filter((e) => e.explicit), ...graph.edges.filter((e) => !e.explicit).sort((a, b) => (a.key < b.key ? -1 : 1))];
  const nodes = new Map(graph.nodes.map((n) => [n.key, n]));
  const live = (k) => { const n = nodes.get(k); return n && !n.missing && n.status !== "archived"; };
  const stale = staleIds(ws);
  const pins = new Map([...pinFiles(ws)].filter(([id]) => live(id) || id === target.id).map(([id, e]) => [id, describePins(ws, id, e).files.filter((f) => f.state !== "missing").map((f) => f.now ?? f.path)]));
  const pinnedTo = (file) => [...pins].filter(([, files]) => files.includes(file)).map(([id]) => id);

  // Who imports whom, from every code file.
  const code = ws.codeFiles();
  const finder = new ImportFinder(code.map((f) => f.path));
  const imports = new Map(), importers = new Map();
  for (const f of code) {
    const own = finder.importsOf(f.path, f.text);
    imports.set(f.path, own);
    for (const to of own) importers.set(to, [...(importers.get(to) ?? []), f.path]);
  }

  const own = isItem ? target.id ?? `path:${target.path}` : null;
  const seedItems = isItem ? [own] : pinnedTo(target.path);
  const seedFiles = isItem ? pins.get(own) ?? [] : [target.path];
  const seen = new Set(seedItems), title = (k) => nodes.get(k).title;
  const found = () => ({ items: new Map(), code: new Map() });
  const reRead = found(), mayBreak = found(), tests = new Map(), plans = new Map();
  const put = (map, key, why) => { if (!map.has(key)) map.set(key, why); };

  // What it rests on.
  if (!isItem) for (const k of seedItems) put(reRead.items, k, "describes this file");
  for (const k of seedItems) for (const e of edges) {
    if (e.from !== k || !live(e.to) || e.to === own) continue;
    const why = e.explicit ? `${isItem ? "this" : `"${title(k)}"`} ${verb(e.type)} it` : `${isItem ? "this" : `"${title(k)}"`} mentions it`;
    if (isItem || e.explicit) put(reRead.items, e.to, why);
  }
  if (isItem) for (const f of seedFiles) put(reRead.code, f, "pinned to this");
  else for (const f of imports.get(target.path) ?? []) put(reRead.code, f, "this file imports it");

  // What rests on it, step by step through the links that pass a change on.
  let step = seedItems;
  for (let n = 1; n <= ITEM_STEPS && step.length; n++) {
    const next = [];
    for (const k of step) for (const e of edges) {
      if (e.to !== k || !live(e.from) || seen.has(e.from)) continue;
      if (n > 1 && !(e.explicit && PASSES_ON.has(e.type))) continue;
      const self = n === 1 && isItem ? "this" : `"${title(k)}"`;
      put(mayBreak.items, e.from, e.explicit ? `${verb(e.type)} ${self}` : e.via.includes("board card") ? `shows ${self} on a card` : `mentions ${self}`);
      if (e.explicit && PASSES_ON.has(e.type)) next.push(e.from);
      if (nodes.get(e.from).kind === "test-plan" || e.type === "tests") put(plans, e.from, mayBreak.items.get(e.from));
    }
    for (const k of next) seen.add(k);
    step = [...new Set(next)];
  }
  if (isItem) for (const f of seedFiles) for (const k of pinnedTo(f)) if (k !== own) put(mayBreak.items, k, `also describes ${f}`);

  // Code that imports the code, and tests along the way.
  const reached = new Map(seedFiles.map((f) => [f, null]));
  let files = seedFiles;
  for (let n = 1; n <= TEST_STEPS && files.length; n++) {
    const next = [];
    for (const f of files) for (const by of importers.get(f) ?? []) {
      if (reached.has(by)) continue;
      reached.set(by, f);
      next.push(by);
      if (isTest(by)) put(tests, by, `imports ${f}`);
      else if (n <= IMPORT_STEPS) put(mayBreak.code, by, `imports ${f}`);
    }
    files = next;
  }
  for (const [k, why] of mayBreak.items) for (const f of /^(mentions|shows)/.test(why) ? [] : pins.get(k) ?? []) {
    if (isTest(f)) put(tests, f, `pinned to "${title(k)}"`);
    else if (!reached.has(f)) put(mayBreak.code, f, `pinned to "${title(k)}"`);
  }
  for (const f of seedFiles) if (isTest(f)) put(tests, f, isItem ? "pinned to this" : "is this file");
  const stem = (f) => path.posix.basename(f).toLowerCase().replace(/\..*$/, "").replace(/^test[_-]|[_-]?(tests?|spec)$/g, "").replace(/[_-]/g, "");
  const stems = new Map(seedFiles.filter((f) => !isTest(f) && stem(f).length > 3).map((f) => [stem(f), f]));
  for (const { path: f } of code) if (isTest(f) && stems.has(stem(f))) put(tests, f, `named after ${stems.get(stem(f))}`);

  const more = {};
  const out = (map, name, show) => {
    const all = [...map].map(([k, why]) => ({ ...show(k), why }));
    if (all.length > MAX_LIST) more[name] = all.length - MAX_LIST;
    return all.slice(0, MAX_LIST);
  };
  const item = (k) => { const n = nodes.get(k); return { id: n.id, title: n.title, path: n.path, type: n.type, kind: n.kind, status: n.status, stale: stale.has(k) }; };
  const file = (f) => ({ path: f });
  return {
    target: isItem ? item(own) : { path: target.path, type: "file" },
    reRead: { items: out(reRead.items, "reReadItems", item), code: out(reRead.code, "reReadCode", file) },
    mayBreak: { items: out(mayBreak.items, "mayBreakItems", item), code: out(mayBreak.code, "mayBreakCode", file) },
    tests: { files: out(tests, "testFiles", file), plans: out(plans, "testPlans", item) },
    more,
  };
}
