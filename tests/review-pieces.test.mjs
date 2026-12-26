/** Splitting a proposal into pieces and merging the kept ones (src/review/pieces.mjs). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildReview, decide, defaults, outcome, overlaps, overlay } from "../src/review/pieces.mjs";
import { lineDiff } from "../src/lineDiff.mjs";

const text = (v) => (v === null || typeof v === "string" ? v : JSON.stringify(v, null, 2) + "\n");
const change = (path, type, base, draft, live = base, more = {}) => ({ path, type, from: null, id: `id-${path}`, title: path, change: base === null ? "added" : draft === null ? "deleted" : "modified", draftRev: draft === null ? null : "d", liveRev: live === null ? null : "l", binary: false, base: text(base), draft: text(draft), live: text(live), ...more });
const piece = (r, end) => { const p = r.pieces.find((x) => x.slot === end || x.id.endsWith(end)); assert.ok(p, `no piece ${end} in ${r.pieces.map((x) => x.id)}`); return p; };
/** The JSON written when everything is kept except the pieces named. */
const result = (r, ...without) => { let no = defaults(r.pieces); for (const w of without) no = decide(r.pieces, no, piece(r, w).id, false); const o = outcome(r.files[0], no); return o.content === undefined ? o : JSON.parse(o.content); };

const node = (id, more = {}) => ({ id, kind: "service", label: id.toUpperCase(), x: 0, y: 0, ...more });
const board = (nodes, edges = [], more = {}) => ({ formatVersion: 1, id: "b", type: "board", title: "B", nodes, edges, ...more });
const field = (id, more = {}) => ({ id, name: id, type: "int", ...more });
const erd = (entities, relationships = []) => ({ formatVersion: 1, id: "e", type: "erd", title: "E", entities, relationships });
const ids = (l) => l.map((x) => x.id);

test("line diff finds the smallest change", () => {
  assert.deepEqual(lineDiff("a\nb\nc", "a\nx\nc").filter((d) => d.t !== "same"), [{ t: "del", s: "b" }, { t: "add", s: "x" }]);
  for (const [a, b] of [["", ""], ["a", ""], ["a\nb\na\nc", "c\na\nb"], ["x\nx\nx", "x\nx"]]) {
    const d = lineDiff(a, b);
    assert.equal(d.filter((l) => l.t !== "add").map((l) => l.s).join("\n"), a);
    assert.equal(d.filter((l) => l.t !== "del").map((l) => l.s).join("\n"), b);
  }
});

test("each block of changed lines is a piece, applied on top of the person's edits", () => {
  const base = "---\nstatus: draft\n---\n# T\n\none\n\n## Rules\n\ntwo\n\nthree\n\nend\n";
  const draft = base.replace("draft", "approved").replace("two", "TWO").replace("end\n", "end\nmore\n");
  const r = buildReview([change("a.md", "doc", base, draft, base.replace("one", "my one"))]);
  assert.deepEqual(r.pieces.map((p) => [p.change, p.label, p.conflict]), [["changed", "Properties", null], ["changed", "In “Rules”", null], ["added", "In “Rules”", null]]);
  assert.equal(outcome(r.files[0], new Set([r.pieces[1].id])).content, base.replace("one", "my one").replace("draft", "approved").replace("end\n", "end\nmore\n"));
  assert.equal(outcome(r.files[0], new Set(r.pieces.map((p) => p.id))).take, "none");
});

test("when both changed the same lines the person's version wins unless the piece is kept", () => {
  const r = buildReview([change("a.md", "doc", "a\nb\nc\nd\ne", "a\nAGENT\nc\nd\nE", "a\nMINE\nc\nd\ne")]);
  const no = defaults(r.pieces);
  assert.equal(outcome(r.files[0], no).content, "a\nMINE\nc\nd\nE");
  assert.equal(outcome(r.files[0], decide(r.pieces, no, r.pieces[0].id, true)).content, "a\nAGENT\nc\nd\nE");
});

test("both adding at the end keeps both, and the same addition is not doubled", () => {
  const both = buildReview([change("a.md", "doc", "a\nb", "a\nX\nb", "a\nM\nb")]);
  assert.equal(outcome(both.files[0], defaults(both.pieces)).content, "a\nM\nX\nb");
  const equal = buildReview([change("a.md", "doc", "a\nb\nc\nd", "a\nX\nb\nc\nD", "a\nX\nb\nc\nd")]);
  assert.equal(outcome(equal.files[0], defaults(equal.pieces)).content, "a\nX\nb\nc\nD");
});

test("a rejected piece takes along what needs it, in both directions", () => {
  const r = buildReview([change("b.board.json", "board", board([node("a")]), board([node("a", { label: "New" }), node("g"), node("n", { parent: "g" })], [{ id: "e", from: "a", to: "n" }]))]);
  const no = decide(r.pieces, new Set(), piece(r, "nodes/g").id, false);
  assert.deepEqual([...no].map((id) => id.split("#")[1]).sort(), ["edges/e", "nodes/g", "nodes/n"]);
  const kept = JSON.parse(outcome(r.files[0], no).content);
  assert.deepEqual([ids(kept.nodes), kept.nodes[0].label, kept.edges], [["a"], "New", []]);
  assert.equal(decide(r.pieces, no, piece(r, "edges/e").id, true).size, 0);
});

test("removing a shape needs its connections removed too", () => {
  const r = buildReview([change("b.board.json", "board", board([node("a"), node("b")], [{ id: "e", from: "a", to: "b" }]), board([node("a")]))]);
  assert.deepEqual(piece(r, "nodes/b").needs, [piece(r, "edges/e").id]);
  assert.deepEqual(result(r, "edges/e"), { path: "b.board.json", draftRev: "d", liveRev: "l", take: "none" });
});

test("edits merge per property, and the person's own shapes survive", () => {
  const base = board([node("a"), node("b")]);
  const r = buildReview([change("b.board.json", "board", base, board([node("a", { label: "Agent" }), node("b", { x: 5 })]), board([node("a", { x: 99 }), node("b", { x: 7 }), node("mine")], [{ id: "m", from: "mine", to: "a" }]))]);
  const out = result(r);
  assert.deepEqual(out.nodes.map((n) => [n.id, n.label, n.x]), [["a", "Agent", 99], ["b", "B", 7], ["mine", "MINE", 0]]);
  assert.ok(piece(r, "nodes/b").conflict);
  assert.equal(JSON.parse(outcome(r.files[0], new Set()).content).nodes[1].x, 5);
});

test("the person's connection to a shape goes when they keep the shape's removal", () => {
  const r = buildReview([change("b.board.json", "board", board([node("a"), node("b")]), board([node("a")]), board([node("a"), node("b")], [{ id: "m", from: "a", to: "b" }]))]);
  assert.deepEqual([ids(result(r).nodes), result(r).edges], [["a"], []]);
});

test("an addition that points at something the person deleted cannot be kept", () => {
  const r = buildReview([change("b.board.json", "board", board([node("a"), node("b")]), board([node("a"), node("b")], [{ id: "e", from: "a", to: "b" }]), board([node("a")]))]);
  assert.match(piece(r, "edges/e").blocked, /deleted/);
  const no = defaults(r.pieces);
  assert.ok(no.has(piece(r, "edges/e").id));
  assert.equal(decide(r.pieces, no, piece(r, "edges/e").id, true), no);
});

test("fields, indexes and relationships are pieces of their own", () => {
  const users = (fields, more = {}) => ({ id: "u", name: "users", fields, ...more });
  const base = erd([users([field("id"), field("mail")])]);
  const draft = erd([users([field("id"), field("phone"), field("mail", { type: "text" })], { indexes: [{ id: "i", fields: ["phone"] }] }), { id: "r", name: "resets", fields: [field("uid", { references: { entity: "u", field: "phone" } })] }], [{ id: "rel", from: { entity: "u", field: "phone" }, to: { entity: "r", field: "uid" } }]);
  const r = buildReview([change("e.erd.json", "erd", base, draft)]);
  assert.deepEqual(r.pieces.map((p) => [p.change, p.what, p.label]), [
    ["added", "table", "resets"], ["added", "field", "users.phone"], ["changed", "field", "users.mail"], ["added", "index", "index on users (phone)"], ["added", "relationship", "users.phone → resets.uid"],
  ]);
  assert.deepEqual(piece(r, "fields/u/mail").details, [{ key: "type", before: "int", after: "text" }]);
  assert.deepEqual(ids(result(r).entities[0].fields), ["id", "phone", "mail"]);
  const without = result(r, "fields/u/phone");
  assert.deepEqual([ids(without.entities), ids(without.entities[0].fields), without.entities[0].indexes, without.relationships], [["u"], ["id", "mail"], undefined, []]);
  assert.equal(without.entities[0].fields[1].type, "text");
});

test("a link needs the new item it points at, across files", () => {
  const links = (l) => ({ formatVersion: 1, links: l });
  const r = buildReview([
    change("docs/n.md", "doc", null, "# N", null, { id: "doc-n", title: "New one" }),
    change("links.json", "links", links([]), links([{ id: "l", from: "doc-n", type: "decided_by", to: "doc-x" }])),
  ], (id) => (id === "doc-x" ? "Existing" : null));
  assert.equal(piece(r, "links/l").label, "New one decided by Existing");
  const no = decide(r.pieces, new Set(), piece(r, "docs/n.md#file").id, false);
  assert.deepEqual(r.files.map((f) => outcome(f, no).take), ["none", "none"]);
  assert.deepEqual(r.files.map((f) => outcome(f, new Set()).take), ["draft", "content"]);
});

test("deleting an item needs the removal of its links", () => {
  const link = { id: "l", from: "doc-n", type: "tests", to: "doc-x" };
  const r = buildReview([change("docs/n.md", "doc", "# N", null, "# N", { id: "doc-n" }), change("links.json", "links", { links: [link] }, { links: [] })]);
  assert.ok(decide(r.pieces, new Set(), piece(r, "links/l").id, false).has(piece(r, "docs/n.md#file").id));
});

test("a changed order of fields is a piece, and keeps fields the person added", () => {
  const t = (...f) => erd([{ id: "t", name: "t", fields: f.map((id) => field(id)) }]);
  const r = buildReview([change("e.erd.json", "erd", t("a", "b", "c"), t("c", "a", "b"), t("a", "b", "mine", "c"))]);
  assert.deepEqual(r.pieces.map((p) => p.label), ["Order of fields in t"]);
  assert.deepEqual(ids(result(r).entities[0].fields), ["c", "a", "mine", "b"]);
});

test("moves, whole files and broken JSON", () => {
  const moved = buildReview([change("new.md", "doc", "a\nb", "a\nB", "a\nb", { change: "moved", from: "old.md" })]);
  assert.deepEqual(outcome(moved.files[0], new Set([piece(moved, "move").id])), { path: "new.md", draftRev: "d", liveRev: "l", take: "content", move: false, content: "a\nB" });
  const broken = buildReview([change("b.board.json", "board", "{ no", board([node("a")]), "{ no")]);
  assert.deepEqual([broken.pieces.length, outcome(broken.files[0], new Set()).take], [1, "draft"]);
  const twice = buildReview([change("b.board.json", "board", board([node("a"), node("a")]), board([node("a")]))]);
  assert.equal(twice.files[0].mode, "whole");
  const gone = buildReview([change("a.md", "doc", "a", null, "a but edited")]);
  assert.deepEqual([outcome(gone.files[0], new Set()).take, defaults(gone.pieces).size], ["delete", 1]);
  const binary = buildReview([change("a.png", "file", null, null, null, { change: "modified", draftRev: "d", liveRev: "l", binary: true })]);
  assert.equal(outcome(binary.files[0], new Set()).take, "draft");
  const json = buildReview([change("jdc.json", "workspace", "{\n1", "{\n2")]);
  assert.equal(json.files[0].mode, "whole");
});

test("keeping everything writes exactly what the agent wrote", () => {
  const draft = '{"formatVersion":1,"id":"b","type":"board","title":"B","nodes":[{"id":"n","kind":"box","x":1.50,"y":0}],"edges":[]}';
  const r = buildReview([change("b.board.json", "board", board([]), draft)]);
  assert.equal(outcome(r.files[0], new Set()).content, draft);
});

test("the drawing shows added and removed things together", () => {
  const r = buildReview([change("b.board.json", "board", board([node("a"), node("old")]), board([node("a"), node("new")]))]);
  const { data, marks } = overlay(r.files[0]);
  assert.deepEqual(ids(data.nodes).sort(), ["a", "new", "old"]);
  assert.deepEqual([marks.get("nodes/new").change, marks.get("nodes/old").change, marks.get("nodes/a")], ["added", "removed", undefined]);
});

test("decisions survive an agent's edit elsewhere in the document", () => {
  const base = "a\n1\nb\n2\nc", first = buildReview([change("a.md", "doc", base, "a\n1\nb\nTWO\nc")]);
  const second = buildReview([change("a.md", "doc", base, "a\nONE\nand\nb\nTWO\nc")]);
  assert.equal(second.pieces[1].id, first.pieces[0].id);
});

test("what a shape says and where it stands are two pieces", () => {
  const base = board([node("ui", { label: "UI" }), node("api", { x: 300 })]);
  const draft = board([node("ui", { label: "3D client", x: 0, y: 300, width: 200 }), node("api", { x: 300, y: 5 })]);
  const r = buildReview([change("b.board.json", "board", base, draft)]);
  assert.deepEqual(r.pieces.map((p) => [p.slot, p.change, p.details.map((d) => d.key)]), [["nodes/ui", "changed", ["label"]], ["place/nodes/ui", "moved", ["position", "size"]], ["place/nodes/api", "moved", ["position"]]]);
  const text = result(r, "b.board.json#place/nodes/ui").nodes[0], place = result(r, "b.board.json#nodes/ui").nodes[0];
  assert.deepEqual([text.label, text.y, text.width], ["3D client", 0, undefined]);
  assert.deepEqual([place.label, place.y, place.width], ["UI", 300, 200]);
  // One shape in the drawing for both; a rejected move is drawn where the shape stays.
  const move = piece(r, "b.board.json#place/nodes/ui"), drawn = overlay(r.files[0], new Set([move.id]));
  assert.deepEqual([move.drawnAs, drawn.marks.get("nodes/ui").slot, drawn.data.nodes[0].y, overlay(r.files[0]).data.nodes[0].y], ["b.board.json#nodes/ui", "nodes/ui", 0, 300]);
});

test("a place is taken as a whole, and only a move needs the new group", () => {
  const r = buildReview([change("b.board.json", "board", board([node("a"), node("b")]), board([node("a", { label: "New", parent: "g", x: 5 }), node("b", { x: 9 }), node("g", { kind: "group" })]), board([node("a"), node("b", { y: 7 })]))]);
  const no = decide(r.pieces, new Set(), piece(r, "b.board.json#nodes/g").id, false);
  assert.deepEqual([...no].map((id) => id.split("#")[1]).sort(), ["nodes/g", "place/nodes/a"]);
  // The person moved b down, the agent moved it right: half of each is a place nobody chose.
  assert.ok(piece(r, "place/nodes/b").conflict);
  const kept = JSON.parse(outcome(r.files[0], new Set()).content).nodes[1];
  assert.deepEqual([kept.x, kept.y], [9, 0]);
});

test("a changed shape that the person deleted is one piece", () => {
  const r = buildReview([change("b.board.json", "board", board([node("a")]), board([node("a", { label: "New", x: 5 })]), board([]))]);
  assert.deepEqual(r.pieces.map((p) => p.slot), ["nodes/a"]);
  assert.equal(JSON.parse(outcome(r.files[0], new Set()).content).nodes[0].x, 5);
});

test("choices that put shapes on top of each other are pointed out", () => {
  // The agent moves "ui" away and puts "api" where it stood. "old" and "pile" already overlap.
  const old = [node("old", { x: 900 }), node("pile", { x: 910 }), node("g", { kind: "group", x: -50, y: -50 })];
  const r = buildReview([change("b.board.json", "board", board([node("ui"), node("api", { x: 300 }), ...old]), board([node("ui", { y: 300, label: "3D client" }), node("api", { x: 20 }), ...old]))]);
  assert.deepEqual(overlaps(r.files[0], new Set()), []);
  const move = piece(r, "place/nodes/ui").id;
  assert.deepEqual(overlaps(r.files[0], new Set([move])), [{ ids: ["ui", "api"], names: ["3D client", "API"], pieces: [move, piece(r, "place/nodes/api").id] }]);
  assert.deepEqual(overlaps(r.files[0], new Set(r.pieces.map((p) => p.id))), []);
});

test("shapes in groups and tables of an ERD are compared too", () => {
  const g = (x) => node("g", { kind: "group", x });
  const grouped = buildReview([change("b.board.json", "board", board([g(0), node("in", { parent: "g" }), node("out", { x: 600 })]), board([g(600), node("in", { parent: "g" }), node("out", { x: 1200 })]))]);
  assert.deepEqual(overlaps(grouped.files[0], new Set([piece(grouped, "place/nodes/out").id])).map((o) => o.ids), [["in", "out"]]);
  const t = (id, x, more = {}) => ({ id, name: id, x, y: 0, fields: [field("id")], ...more });
  const tables = buildReview([change("e.erd.json", "erd", erd([t("a", 0), t("b", 500)]), erd([t("a", 500, { name: "accounts" }), t("b", 1000)]))]);
  assert.deepEqual(tables.pieces.map((p) => p.slot), ["entities/a", "place/entities/a", "place/entities/b"]);
  assert.deepEqual(overlaps(tables.files[0], new Set([piece(tables, "place/entities/b").id])).map((o) => o.names), [["accounts", "b"]]);
});
