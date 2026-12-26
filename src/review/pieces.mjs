/**
 * Splits an agent's proposal into pieces the person can keep or reject one by
 * one, and builds the files that result. Pure: text in, text out, so tests run it.
 *
 * Every changed file comes with three versions (desktop/core/src/review.rs):
 *   base   what the agent started from
 *   draft  what the agent made of it
 *   live   what the real file holds now; the person may have edited it too
 * A piece is one difference between base and draft: a table, a field, a board
 * shape, a connection, a link, or a run of lines in a document. Keeping it
 * applies that difference to *live*, so the person's own edits stay. Where a
 * shape or table stands, and how big it is, is a piece apart from what it says.
 *
 * Rules:
 *   - If the person changed the same thing, the piece has a `conflict` text and
 *     starts as rejected: their version wins unless they say otherwise.
 *   - `needs` lists the pieces that a piece cannot do without, such as the new
 *     shape a new connection ends at. `decide` keeps the choice consistent.
 *   - `blocked` pieces can never be kept, because the person deleted what they point at.
 *   - JSON that is broken or has no usable ids is one piece: the whole file.
 *   - A mix of choices can put one shape on top of another. `overlaps` finds those.
 */

import { boxesOf, CONTAINERS } from "../export/diagrams.mjs";
import { placesOf, tableSize } from "../editors/erdLayout.mjs";
import { lineDiff } from "../lineDiff.mjs";

/** Order-independent comparison of JSON values. */
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const same = (a, b) => a === b || JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const list = (v) => (Array.isArray(v) ? v : []);

// ------------------------------------------------------------------ text

/** Changed blocks: base lines [start, end) become `add`. Blocks with only one blank line between them are one. */
function hunks(base, next) {
  const out = [];
  let at = 0, open = null;
  for (const d of lineDiff(base, next)) {
    if (d.t === "same") { at++; open = null; continue; }
    if (!open) out.push(open = { start: at, end: at, del: [], add: [] });
    open[d.t].push(d.s);
    if (d.t === "del") open.end = ++at;
  }
  const lines = base.split("\n");
  return out.reduce((all, h) => {
    const last = all.at(-1);
    if (last && h.start - last.end === 1 && !lines[last.end].trim()) {
      last.del.push(lines[last.end], ...h.del); last.add.push(lines[last.end], ...h.add); last.end = h.end;
    } else all.push(h);
    return all;
  }, []);
}

/** Do two blocks change the same lines? Two insertions, or neighbours that only touch, do not. */
const overlap = (a, b) => a.start < b.end && b.start < a.end;

const equal = (a, b) => a.start === b.start && a.end === b.end && same(a.add, b.add);

/** Base with the person's blocks and the chosen agent blocks applied. Where both change the same lines, the agent's block was chosen on purpose. */
function mergeText(base, mine, chosen) {
  const lines = base.split("\n"), out = [];
  const all = [...mine.filter((h) => !chosen.some((c) => overlap(h, c) || equal(h, c))), ...chosen].sort((a, b) => a.start - b.start || a.end - b.end);
  let at = 0;
  for (const h of all) { out.push(...lines.slice(at, h.start), ...h.add); at = h.end; }
  return [...out, ...lines.slice(at)].join("\n");
}

// ------------------------------------------------------------------ boards, models and links

/** The lists inside each kind of JSON file. `of` names the list a nested list hangs in. */
const COLLECTIONS = {
  board: [{ key: "nodes", what: "shape" }, { key: "edges", what: "connection" }],
  erd: [{ key: "entities", what: "table" }, { key: "fields", of: "entities", what: "field" }, { key: "indexes", of: "entities", what: "index" }, { key: "relationships", what: "relationship" }],
  links: [{ key: "links", what: "link" }],
  pins: [{ key: "files", what: "pinned code" }],
};
/** Lists whose elements stand somewhere in the drawing. */
const PLACED = new Set(["nodes", "entities"]);
/** Keys that say where an element stands. They only mean something together: x and y count from the parent. */
const SPOT = ["x", "y", "parent"], SIZE = ["width", "height"];
/** The side of a shape where a line is attached, in the reader's words. */
const SIDES = { t: "top", r: "right", b: "bottom", l: "left" }, KEY_NAMES = { fromHandle: "leaves from", toHandle: "arrives at", parent: "group" };
/** Keys that are not a change of their own. */
const FIXED = new Set(["id", "type", "formatVersion"]);

/** Pinned code as `path @ part`, or only the path. */
const pinned = (f) => (f.part ? `${f.path} @ ${f.part}` : f.path);

const parse = (text) => { try { const v = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; } };
const usable = (els) => els === undefined || (Array.isArray(els) && els.every((e) => e && typeof e === "object" && typeof e.id === "string" && e.id) && new Set(els.map((e) => e.id)).size === els.length);
function wellFormed(type, data) {
  return !!data && COLLECTIONS[type].every((c) => (c.of ? list(data[c.of]).every((o) => usable(o[c.key])) : usable(data[c.key])));
}

/** Every list as { key, owner, items }, for example the fields of one table. */
function lists(type, data) {
  return COLLECTIONS[type].flatMap((c) => (c.of ? list(data[c.of]).map((o) => ({ ...c, owner: o.id, ownerName: o.name, items: list(o[c.key]) })) : [{ ...c, owner: null, items: list(data[c.key]) }]));
}
const listAt = (data, key, owner) => (owner === null ? data[key] : list(data.entities).find((e) => e.id === owner)?.[key]);
const slot = (key, owner, id) => (owner === null ? `${key}/${id}` : `${key}/${owner}/${id}`);

/** Slots an element cannot do without, and `item/<id>` for a workspace item it points at. */
function refsOf(key, owner, el) {
  const end = (e) => (e?.entity ? [`entities/${e.entity}`, ...(e.field ? [`fields/${e.entity}/${e.field}`] : [])] : []);
  switch (key) {
    case "nodes": return [...(el.parent ? [`nodes/${el.parent}`] : []), ...(el.ref ? [`item/${el.ref}`] : [])];
    case "edges": return [`nodes/${el.from}`, `nodes/${el.to}`];
    case "entities": return list(el.fields).flatMap((f) => end(f.references)).filter((r) => r !== `entities/${el.id}` && !r.startsWith(`fields/${el.id}/`));
    case "fields": return end(el.references);
    case "indexes": return list(el.fields).map((f) => `fields/${owner}/${f}`);
    case "relationships": return [...end(el.from), ...end(el.to)];
    case "links": return [`item/${el.from}`, `item/${el.to}`];
    default: return [];
  }
}

/** Changed keys of two versions of an element, without its nested lists (those have pieces of their own). */
function changedKeys(type, key, a, b) {
  const nested = new Set(COLLECTIONS[type].filter((c) => c.of === key).map((c) => c.key));
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !nested.has(k) && k !== "id" && !same(a[k], b[k]));
}

/** Names for elements, from whichever version knows them. */
function namer(versions, itemTitle) {
  const find = (key, id) => { for (const v of versions) { const e = list(v?.[key]).find((x) => x.id === id); if (e) return e; } return null; };
  const node = (id) => { const n = find("nodes", id); return n ? n.label || (n.ref && itemTitle(n.ref)) || n.text || `unnamed ${n.kind ?? "shape"}` : id; };
  const table = (id) => find("entities", id)?.name ?? id;
  const field = (t, id) => { for (const v of versions) { const f = list(list(v?.entities).find((x) => x.id === t)?.fields).find((x) => x.id === id); if (f) return f.name; } return id; };
  const end = (e) => `${table(e?.entity)}${e?.field ? `.${field(e.entity, e.field)}` : ""}`;
  const label = (key, owner, el) => {
    switch (key) {
      case "nodes": return node(el.id);
      case "edges": return `${node(el.from)} → ${node(el.to)}${el.label ? `: ${el.label}` : ""}`;
      case "entities": return el.name;
      case "fields": return `${table(owner)}.${el.name}`;
      case "indexes": return `${el.name || "index"} on ${table(owner)} (${list(el.fields).map((f) => field(owner, f)).join(", ")})`;
      case "relationships": return `${end(el.from)} → ${end(el.to)}${el.name ? `: ${el.name}` : ""}`;
      case "files": return pinned(el);
      default: return `${itemTitle(el.from) ?? el.from} ${String(el.type).replaceAll("_", " ")} ${itemTitle(el.to) ?? el.to}`;
    }
  };
  const show = (k, v) => {
    if (v === undefined || v === null || v === "") return "(none)";
    if (k === "parent") return node(v);
    if (k === "ref") return itemTitle(v) ?? v;
    if (k === "from" || k === "to") return typeof v === "string" ? node(v) : `${end(v)} (${v.optional ? "optional " : ""}${v.cardinality ?? "?"})`;
    if (k === "references") return end(v);
    if (k === "fromHandle" || k === "toHandle") return SIDES[v] ?? String(v);
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  };
  return { label, show, table };
}

/** What happened to a pin: it points somewhere else, the item was checked against the code, or both. */
function pinDetails(from, el, keys) {
  const moved = ["path", "part", "match"].some((k) => keys.includes(k)), checked = keys.includes("checked") || keys.includes("by") || !moved;
  return [...(moved ? [{ key: "place", before: pinned(from), after: pinned(el) }] : []), ...(checked ? [{ key: "checked", after: "still fits the code as it is now" }] : [])];
}

/** Ids of the elements both versions have, in each version's order. */
const commonOrder = (a, b) => { const inA = new Set(a.map((e) => e.id)), inB = new Set(b.map((e) => e.id)); return [a.filter((e) => inB.has(e.id)).map((e) => e.id), b.filter((e) => inA.has(e.id)).map((e) => e.id)]; };
/** Did the person change one of these keys too, and differently? */
const clashes = (keys, base, draft, live) => keys.some((k) => !same(live[k], base[k])) && keys.some((k) => !same(live[k], draft[k]));
const YOURS = "You changed this too. Keeping it replaces your version.";

function jsonPieces(file, base, draft, live, itemTitle) {
  const pieces = [];
  const { label, show, table } = namer([draft, base, live], itemTitle);
  const add = (piece) => pieces.push({ path: file.path, needs: [], details: [], ...piece, id: `${file.path}#${piece.slot}` });
  const type = file.type;

  // Settings of the file itself, such as its title.
  const own = new Set(COLLECTIONS[type].filter((c) => !c.of).map((c) => c.key));
  for (const k of new Set([...Object.keys(base), ...Object.keys(draft)])) {
    if (own.has(k) || FIXED.has(k) || same(base[k], draft[k])) continue;
    add({ slot: `key/${k}`, change: "changed", what: "setting", label: k, details: [{ key: k, before: show(k, base[k]), after: show(k, draft[k]) }], edit: { key: k }, conflict: same(live[k], base[k]) || same(live[k], draft[k]) ? null : YOURS });
  }

  const before = lists(type, base), now = lists(type, draft);
  const listOf = (all, key, owner) => all.find((l) => l.key === key && l.owner === owner);
  for (const l of now) {
    const was = listOf(before, l.key, l.owner);
    if (l.owner !== null && !was) continue; // a new table brings its fields along
    const liveItems = list(listAt(live, l.key, l.owner));
    const old = new Map(was.items.map((e) => [e.id, e])), mine = new Map(liveItems.map((e) => [e.id, e]));
    for (const el of l.items) {
      const from = old.get(el.id), at = { key: l.key, owner: l.owner, id: el.id };
      const s = slot(l.key, l.owner, el.id);
      if (!from) {
        const details = l.key === "entities" ? list(el.fields).map((f) => ({ key: f.name, after: [f.type, f.pk && "primary key", f.references && `references ${show("references", f.references)}`].filter(Boolean).join(", ") })) : l.key === "nodes" && el.text ? [{ key: "text", after: el.text }] : l.key === "fields" ? [{ key: "type", after: show("type", el.type) }] : [];
        add({ slot: s, change: "added", what: l.what, label: label(l.key, l.owner, el), details, edit: at, conflict: null, refs: refsOf(l.key, l.owner, el) });
        continue;
      }
      const keys = changedKeys(type, l.key, from, el);
      if (!keys.length) continue;
      const own = mine.get(el.id);
      const moved = PLACED.has(l.key) && keys.some((k) => SPOT.includes(k)), sized = PLACED.has(l.key) && keys.some((k) => SIZE.includes(k));
      const place = [...(moved ? SPOT : []), ...(sized ? SIZE : [])], says = keys.filter((k) => !place.includes(k));
      const detail = (k) => ({ key: KEY_NAMES[k] ?? k, before: show(k, from[k]), after: show(k, el[k]) });
      const details = l.key === "files" ? pinDetails(from, el, keys) : says.map(detail);
      const placing = [...(keys.includes("parent") ? [detail("parent")] : []), ...(moved ? [{ key: "position", after: "moved" }] : []), ...(sized ? [{ key: "size", after: "resized" }] : [])];
      const changed = { change: "changed", what: l.what, label: label(l.key, l.owner, el), refs: refsOf(l.key, l.owner, el), oldRefs: refsOf(l.key, l.owner, from) };
      // The person deleted it: the only question is whether it comes back, so that is one piece.
      if (!own) { add({ ...changed, slot: s, details: [...details, ...placing], edit: { ...at, keys }, conflict: "You deleted this. Keeping the change brings it back." }); continue; }
      const isGroup = (r) => r.startsWith("nodes/"), ofPlace = (refs) => (l.key === "nodes" ? refs.filter(isGroup) : []), ofText = (refs) => (l.key === "nodes" ? refs.filter((r) => !isGroup(r)) : refs);
      if (says.length) add({ ...changed, slot: s, details, edit: { ...at, keys: says }, conflict: says.some((k) => clashes([k], from, el, own)) ? YOURS : null, refs: ofText(changed.refs), oldRefs: ofText(changed.oldRefs) });
      if (place.length) add({ ...changed, slot: `place/${s}`, drawnAs: `${file.path}#${says.length ? s : `place/${s}`}`, change: moved ? "moved" : "changed", details: placing, edit: { ...at, keys: place }, conflict: (moved && clashes(SPOT, from, el, own)) || (sized && SIZE.some((k) => clashes([k], from, el, own))) ? YOURS : null, refs: ofPlace(changed.refs), oldRefs: ofPlace(changed.oldRefs) });
    }
    for (const el of was.items) {
      if (l.items.some((e) => e.id === el.id)) continue;
      const own = mine.get(el.id);
      if (!own) continue; // the person deleted it too
      add({ slot: slot(l.key, l.owner, el.id), change: "removed", what: l.what, label: label(l.key, l.owner, el), edit: { key: l.key, owner: l.owner, id: el.id }, conflict: same(own, el) ? null : "You changed this after the agent started. Keeping the removal deletes your version.", oldRefs: refsOf(l.key, l.owner, el) });
    }
    const [a, b] = commonOrder(was.items, l.items);
    // The order of shapes or links on file means nothing to the reader; the order of fields does.
    if (!same(a, b)) add({ slot: `order/${l.key}/${l.owner ?? ""}`, change: "changed", what: "order", label: l.owner === null ? `Order of ${l.key}` : `Order of ${l.key} in ${table(l.owner)}`, edit: { key: l.key, owner: l.owner, order: l.items.map((e) => e.id) }, conflict: null });
  }
  return pieces;
}

/** Live JSON with the chosen pieces applied. */
function mergeJson(live, draft, chosen) {
  const out = structuredClone(live);
  const removed = new Set();
  for (const { change, edit } of chosen) {
    if (edit.order) continue; // after everything is in place
    if (edit.id === undefined) { if (draft[edit.key] === undefined) delete out[edit.key]; else out[edit.key] = structuredClone(draft[edit.key]); continue; }
    const owner = edit.owner === null ? out : list(out.entities).find((e) => e.id === edit.owner);
    if (!owner) continue; // its table is gone
    owner[edit.key] ??= [];
    const items = owner[edit.key], at = items.findIndex((e) => e.id === edit.id);
    if (change === "removed") {
      if (at >= 0) items.splice(at, 1);
      removed.add(slot(edit.key, edit.owner, edit.id));
      continue;
    }
    const source = listAt(draft, edit.key, edit.owner), el = source.find((e) => e.id === edit.id);
    if (change !== "added" && at >= 0) {
      for (const k of edit.keys) if (el[k] === undefined) delete items[at][k]; else items[at][k] = structuredClone(el[k]);
    } else if (at >= 0) items[at] = structuredClone(el);
    else {
      // Next to the same neighbour as in the draft.
      let before = -1;
      for (let i = source.indexOf(el) - 1; i >= 0 && before < 0; i--) before = items.findIndex((e) => e.id === source[i].id);
      items.splice(before < 0 && source.indexOf(el) > 0 ? items.length : before + 1, 0, structuredClone(el));
    }
  }
  for (const { edit } of chosen) {
    const items = edit.order && listAt(out, edit.key, edit.owner);
    if (!items) continue;
    const rank = new Map(edit.order.map((id, i) => [id, i])), sorted = items.filter((e) => rank.has(e.id)).sort((a, b) => rank.get(a.id) - rank.get(b.id));
    items.forEach((e, i) => { if (rank.has(e.id)) items[i] = sorted.shift(); });
  }
  // What the person connected to a removed element goes with it, as it does in the editors.
  if (removed.size) {
    const hit = (key, el) => refsOf(key, null, el).some((r) => removed.has(r));
    for (const key of ["edges", "relationships"]) if (Array.isArray(out[key])) out[key] = out[key].filter((e) => !hit(key, e));
    for (const n of list(out.nodes)) if (n.parent && removed.has(`nodes/${n.parent}`)) delete n.parent;
    for (const en of list(out.entities)) if (Array.isArray(en.indexes)) en.indexes = en.indexes.map((ix) => ({ ...ix, fields: list(ix.fields).filter((f) => !removed.has(`fields/${en.id}/${f}`)) })).filter((ix) => ix.fields.length);
  }
  return out;
}

// ------------------------------------------------------------------ the whole proposal

/** Ids of items mentioned in a file, to warn when a kept piece points at a rejected one. */
const mentions = (text) => [...new Set([...String(text ?? "").matchAll(/\[\[([\w:.-]+)\]\]|"ref":\s*"([^"]+)"/g)].map((m) => m[1] ?? m[2]))];

/**
 * @param {object[]} changes  `proposal.changes` from GET /api/review?full=1
 * @param {(id: string) => string | null} titleOf  title of an item in the open workspace
 * @returns {{ files: object[], pieces: object[] }}  each file has its own `pieces` too
 */
export function buildReview(changes, titleOf = () => null) {
  const titles = new Map(changes.filter((c) => c.id).map((c) => [c.id, c.title]));
  const itemTitle = (id) => titles.get(id) ?? titleOf(id);
  const files = changes.map((c) => {
    const file = { ...c, mode: "whole", pieces: [] };
    const piece = (p) => { const whole = { path: c.path, needs: [], details: [], conflict: null, what: { board: "board", erd: "ERD", doc: "document", pins: "pinned code" }[c.type] ?? "file", label: c.title, ...p }; file.pieces.push({ ...whole, id: `${c.path}#${p.slot}` }); };
    if (c.change === "moved") piece({ slot: "move", change: "moved", what: "path", label: `${c.from} → ${c.path}` });
    if (c.change === "added") {
      const pins = c.type === "pins" ? list(parse(c.draft)?.files).map((f) => ({ key: "pins", after: pinned(f) })) : [];
      piece({ slot: "file", change: "added", item: c.id, details: pins, conflict: c.liveRev === null ? null : "You made a file with this name too. Keeping this one replaces yours.", mentions: mentions(c.draft) });
      return file;
    }
    if (c.change === "deleted") {
      piece({ slot: "file", change: "removed", conflict: c.binary || c.live === c.base ? null : "You changed this file after the agent started. Keeping the removal moves your version to the trash." });
      return file;
    }
    if (c.draft === c.base && !c.binary) return file; // moved, not edited
    if (c.change === "moved" && c.binary) return file;
    const whole = () => piece({ slot: "file", change: "changed", conflict: c.live === c.base ? null : c.live === null && !c.binary ? "You deleted this file. Keeping the change brings it back." : c.binary ? null : "You changed this file too. Keeping this replaces your version." });
    if (c.binary || c.live === null || c.base === null) { whole(); return file; }
    if (!COLLECTIONS[c.type] && /\.json$/i.test(c.path)) { whole(); return file; } // half a change could break it
    if (COLLECTIONS[c.type]) {
      const [base, draft, live] = [c.base, c.draft, c.live].map(parse);
      if (![base, draft, live].every((d) => wellFormed(c.type, d))) { whole(); return file; }
      Object.assign(file, { mode: "json", itemTitle, data: { base, draft, live }, pieces: [...file.pieces, ...jsonPieces(c, base, draft, live, itemTitle)] });
      // Only the spelling of the file changed, such as its spaces or the order of keys.
      if (!file.pieces.length) { whole(); file.mode = "whole"; }
      return file;
    }
    const mine = hunks(c.base, c.live);
    file.mode = "text";
    file.mine = mine;
    const seen = new Map();
    for (const h of hunks(c.base, c.draft)) {
      const text = h.del.join("\n") + "\0" + h.add.join("\n");
      const n = seen.get(text) ?? 0; // the same edit in two places
      seen.set(text, n + 1);
      const clash = mine.some((m) => overlap(m, h) && !equal(m, h));
      piece({ slot: `text/${hash(text)}-${n}`, change: !h.del.length ? "added" : !h.add.length ? "removed" : "changed", what: "text", label: whereIs(c, h.start), hunk: h, conflict: clash ? YOURS.replace("this", "these lines").replace("it", "them") : null, mentions: mentions(h.add.join("\n")) });
    }
    return file;
  });

  // Which pieces need which. A slot belongs to one file; items are known everywhere.
  const pieces = files.flatMap((f) => f.pieces);
  const adds = new Map(), removes = new Map();
  const place = (path, ref) => (ref.startsWith("item/") ? ref : `${path}#${ref}`);
  for (const f of files) for (const p of f.pieces) {
    if (p.slot === "file" && f.id) (p.change === "added" ? adds : p.change === "removed" ? removes : new Map()).set(`item/${f.id}`, p);
    if (p.edit?.id === undefined) continue;
    if (p.change === "removed") removes.set(p.id, p);
    if (p.change === "added") {
      adds.set(p.id, p);
      if (p.edit.key === "entities") for (const x of list(listAt(f.data.draft, "entities", null).find((e) => e.id === p.edit.id).fields)) adds.set(`${f.path}#${slot("fields", p.edit.id, x.id)}`, p);
    }
  }
  const present = (f, ref) => {
    const [key, a, b] = ref.split("/");
    if (key === "item") return true;
    return key === "fields" ? list(listAt(f.data.live, "fields", a)).some((x) => x.id === b) : list(f.data.live[key]).some((x) => x.id === a);
  };
  for (const f of files) for (const p of f.pieces) {
    const need = new Set();
    for (const ref of p.refs ?? []) {
      const add = adds.get(place(f.path, ref));
      if (add) { if (add !== p) need.add(add.id); }
      else if (p.change === "added" && !present(f, ref)) p.blocked = "It points at something you deleted, so it cannot be kept.";
    }
    if (p.edit?.owner && !present(f, `entities/${p.edit.owner}`)) p.blocked = "You deleted this table, so its parts cannot be kept.";
    p.needs = [...new Set([...p.needs, ...need])];
    // Removing a thing needs everything that pointed at it to stop doing so.
    for (const ref of p.oldRefs ?? []) {
      const gone = removes.get(place(f.path, ref));
      if (gone && gone !== p && !(p.refs ?? []).includes(ref)) gone.needs.push(p.id);
    }
  }
  return { files, pieces };
}

/** Which part of a text file a line is in, in the reader's words. */
function whereIs(c, line) {
  const lines = c.base.split("\n").map((l) => l.trimEnd());
  if (c.type === "doc") {
    if (lines[0].replace("\uFEFF", "") === "---" && line <= lines.indexOf("---", 1)) return "Properties";
    for (let i = Math.min(line, lines.length - 1); i >= 0; i--) { const h = /^#{1,6}\s+(.+)/.exec(lines[i]); if (h) return `In “${h[1]}”`; }
  }
  return `Line ${line + 1}`;
}

/** Short, stable name for a run of text, so a decision survives when the agent edits elsewhere. */
function hash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** What is kept before the person has said anything. */
export function defaults(pieces) {
  let rejected = new Set();
  for (const p of pieces) if (p.conflict || p.blocked) rejected = decide(pieces, rejected, p.id, false);
  return rejected;
}

/**
 * Keep or reject one piece. Rejecting takes along what needs it; keeping brings
 * back what it needs. Returns the new set of rejected ids.
 */
export function decide(pieces, rejected, id, keep) {
  const byId = new Map(pieces.map((p) => [p.id, p]));
  const next = new Set(rejected), todo = [id], seen = new Set();
  while (todo.length) {
    const p = byId.get(todo.pop());
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    if (keep) { if (p.blocked) return rejected; next.delete(p.id); todo.push(...p.needs); }
    else { next.add(p.id); todo.push(...pieces.filter((q) => q.needs.includes(p.id)).map((q) => q.id)); }
  }
  return next;
}

/** One entry for POST /api/review/decide: what to write to this file, given the rejected pieces. */
export function outcome(file, rejected) {
  const kept = file.pieces.filter((p) => !rejected.has(p.id));
  const answer = { path: file.path, draftRev: file.draftRev, liveRev: file.liveRev, take: "none" };
  if (file.change === "moved") answer.move = kept.some((p) => p.slot === "move");
  const edits = kept.filter((p) => p.slot !== "move");
  if (!edits.length) return answer;
  if (file.mode === "whole") return { ...answer, take: file.change === "deleted" ? "delete" : "draft" };
  return { ...answer, take: "content", content: merged(file, edits) };
}

function merged(file, edits) {
  if (file.mode === "text") return mergeText(file.base, file.mine, edits.map((p) => p.hunk));
  // Everything kept and nothing of the person's own to merge: exactly what the agent wrote.
  if (file.live === file.base && edits.length === file.pieces.filter((p) => p.slot !== "move").length) return file.draft;
  return JSON.stringify(mergeJson(file.data.live, file.data.draft, edits), null, 2) + "\n";
}

/** Place and size of the shapes or tables that must not cover each other, by id. Groups are left out: they are there to lie under others. */
function solidBoxes(type, data) {
  if (type === "board") return new Map([...boxesOf(list(data.nodes))].filter(([, b]) => !CONTAINERS.has(b.kind)));
  const entities = list(data.entities), places = placesOf(entities, list(data.relationships));
  return new Map(entities.map((e) => [e.id, { ...places.get(e.id), ...tableSize(e) }]));
}

/**
 * Shapes or tables that would cover each other if the person applied these
 * choices. Pairs that already do in the real file are left out: that is no news.
 * @returns {{ ids: string[], names: string[], pieces: string[] }[]}  `pieces`: the choices about where the two stand
 */
export function overlaps(file, rejected) {
  if (file.mode !== "json" || (file.type !== "board" && file.type !== "erd")) return [];
  const { live, draft } = file.data, kept = file.pieces.filter((p) => p.edit && !rejected.has(p.id));
  if (!kept.length) return [];
  const data = mergeJson(live, draft, kept), now = solidBoxes(file.type, live), next = [...solidBoxes(file.type, data)];
  const cover = (a, b) => !!a && !!b && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const { label } = namer([data], file.itemTitle), key = file.type === "board" ? "nodes" : "entities", out = [];
  const name = (id) => label(key, null, data[key].find((e) => e.id === id));
  next.forEach(([a, boxA], i) => {
    for (const [b, boxB] of next.slice(i + 1)) {
      if (!cover(boxA, boxB) || cover(now.get(a), now.get(b))) continue;
      const about = file.pieces.filter((p) => p.edit?.key === key && [a, b].includes(p.edit.id) && (p.change === "added" || p.slot.startsWith("place/")));
      out.push({ ids: [a, b], names: [name(a), name(b)], pieces: about.map((p) => p.id) });
    }
  });
  return out;
}

/**
 * A board or ERD to draw: the real file with the changes of the agent in it and
 * removed things still there. A shape whose move is rejected stands where it
 * would stay. `marks` tells which piece each element belongs to.
 */
export function overlay(file, rejected = new Set()) {
  const marks = new Map();
  if (file.mode === "whole") {
    const data = parse(file.draft ?? file.base ?? "");
    return data && wellFormed(file.type, data) ? { data, marks } : null;
  }
  if (file.mode !== "json") return null;
  const { live, draft } = file.data;
  const edits = file.pieces.filter((p) => p.edit && p.change !== "removed" && !p.blocked && !(p.slot.startsWith("place/") && rejected.has(p.id)));
  const data = mergeJson(live, draft, edits);
  for (const p of file.pieces) if (p.edit?.id !== undefined && (p.drawnAs ?? p.id) === p.id) marks.set(slot(p.edit.key, p.edit.owner, p.edit.id), p);
  return { data, marks };
}
