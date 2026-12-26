// Where the tables of an ERD go, how big they are, and how the lines find their way (src/editors/erdLayout.mjs, erdRoute.mjs).
// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bottomOf, footText, HEAD_H, layoutErd, placesOf, ROW_H, tableSize } from "../src/editors/erdLayout.mjs";
import { routeErd } from "../src/editors/erdRoute.mjs";

const field = (name, type = "bigint") => ({ id: name, name, type });
/** "posts: id user_id>users" as a table and its relationships. */
function erd(...lines) {
  const entities = [], relationships = [];
  for (const line of lines) {
    const [id, rest] = line.split(": ");
    const fields = rest.split(" ").map((f) => f.split(">"));
    entities.push({ id, name: id, fields: fields.map(([f]) => field(f)) });
    for (const [f, to] of fields) if (to) relationships.push({ id: `${id}.${f}`, from: { entity: id, field: f, cardinality: "many" }, to: { entity: to, field: "id", cardinality: "one" } });
  }
  return { entities, relationships };
}
const boxesOf = (entities, at) => new Map(entities.map((e) => [e.id, { ...at.get(e.id), ...tableSize(e) }]));
const overlaps = (boxes) => [...boxes].flatMap(([i, a]) => [...boxes].filter(([j, b]) => i < j && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).map(([j]) => `${i} and ${j}`));
const shop = erd("logs: id text", "users: id name team_id>teams", "teams: id name", "posts: id user_id>users title", "tags: id label", "post_tags: post_id>posts tag_id>tags", "likes: user_id>users post_id>posts", "cache: key value");

test("long names, types and descriptions do not push a table into its neighbour", () => {
  const long = "x".repeat(200);
  const big = { name: "a", description: long, fields: [{ name: long, type: long }] };
  assert.deepEqual([tableSize(big).w, tableSize(big).lines], [340, 3]);
  assert.equal(tableSize({ fields: [] }).foot, 0);
  // A hundred tables of every size, some of them related.
  const entities = Array.from({ length: 100 }, (_, i) => ({ id: `t${i}`, name: `t${"_name".repeat(i % 9)}`, description: "Read from a/b/c.php ".repeat(i % 7), fields: Array.from({ length: i % 31 }, (_x, k) => field(`f${k}`, "varchar(255)")) }));
  const relationships = entities.slice(30, 80).map((e, i) => ({ id: `r${i}`, from: { entity: e.id, cardinality: "many" }, to: { entity: `t${(i * 7) % 40}`, cardinality: "one" } }));
  assert.deepEqual(overlaps(boxesOf(entities, layoutErd(entities, relationships))), []);
});

test("an ERD saved by the first layout is readable without arranging it again", () => {
  // That one put columns 400 apart and gave a table 22 per field and 90 more, so no table may need more than that.
  for (const n of [0, 1, 8, 40]) {
    const { w, h } = tableSize({ name: "n".repeat(90), description: "d".repeat(900), fields: Array.from({ length: n }, () => field("f".repeat(90))) });
    assert.ok(w < 400 && h <= n * 22 + 90, `${n} fields: ${w} x ${h}`);
  }
});

test("the styles have the heights that the layout counts with", () => {
  const css = (file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  assert.match(css("index.css"), new RegExp(`\\.ent \\.ehead \\{ height: ${HEAD_H}px`));
  assert.match(css("index.css"), new RegExp(`\\.ent \\.frow \\{[^}]*[; ]height: ${ROW_H}px`));
  assert.match(css("export/style.mjs"), new RegExp(`\\.ehead\\{height:${HEAD_H}px`));
  assert.match(css("export/style.mjs"), new RegExp(`\\.frow\\{height:${ROW_H}px`));
});

test("under a scanned table stands the file, without its folders", () => {
  const e = { code: "app/db/create_users.php", description: "People. Read from app/db/create_users.php (Laravel migrations)" };
  assert.equal(footText(e), "People. create_users.php");
  assert.equal(footText({ ...e, description: "Mine" }), "Mine");
  assert.equal(footText({}), "");
});

test("tables stand right of what they point at, and unrelated ones below", () => {
  const at = layoutErd(shop.entities, shop.relationships), boxes = boxesOf(shop.entities, at);
  for (const r of shop.relationships) assert.ok(at.get(r.from.entity).x > at.get(r.to.entity).x, r.id);
  // "tags" is needed only on the far right, so it does not start on the far left.
  assert.ok(at.get("tags").x > at.get("teams").x);
  const below = Math.max(...shop.relationships.flatMap((r) => [r.from, r.to]).map((e) => boxes.get(e.entity).y + boxes.get(e.entity).h));
  for (const id of ["logs", "cache"]) assert.ok(at.get(id).y > below, id);
  const circle = erd("a: id b_id>b", "b: id a_id>a", "c: id c_id>c");
  assert.deepEqual(overlaps(boxesOf(circle.entities, layoutErd(circle.entities, circle.relationships))), []);
  assert.equal(layoutErd([], []).size, 0);
});

test("tables without a place go below the others, which stay where they are", () => {
  const [a, b, c] = shop.entities, at = placesOf([{ ...a, x: 50, y: 70 }, b, { ...c, x: "left", y: 3 }], shop.relationships);
  assert.deepEqual(at.get(a.id), { x: 50, y: 70 });
  for (const e of [b, c]) assert.ok(at.get(e.id).y >= bottomOf([{ ...a, y: 70 }]) && at.get(e.id).x >= 50);
});

test("lines go around tables, start at their rows, and take as few turns as they can", () => {
  const at = layoutErd(shop.entities, shop.relationships), boxes = boxesOf(shop.entities, at), routes = routeErd(shop.entities, shop.relationships, boxes);
  assert.equal(routes.size, shop.relationships.length);
  const through = (points) => points.slice(1).flatMap(([x, y], i) => { const [u, v] = points[i]; return [...boxes].filter(([, b]) => Math.max(x, u) > b.x + 1 && Math.min(x, u) < b.x + b.w - 1 && Math.max(y, v) > b.y + 1 && Math.min(y, v) < b.y + b.h - 1).map(([id]) => id); });
  for (const [id, r] of routes) {
    assert.deepEqual(through(r.points), [], id);
    for (let i = 1; i < r.points.length; i++) assert.ok(r.points[i][0] === r.points[i - 1][0] || r.points[i][1] === r.points[i - 1][1], "only level and upright parts");
  }
  assert.equal(routes.get("posts.user_id").from.y, at.get("posts").y + HEAD_H + 1.5 * ROW_H + 1);
  // One table straight in the way.
  const three = [{ id: "a", fields: [field("id")] }, { id: "wall", fields: Array(9).fill(field("f")) }, { id: "b", fields: [field("id")] }];
  const row = new Map([["a", { x: 0, y: 100, w: 210, h: 53 }], ["wall", { x: 400, y: 0, w: 210, h: 229 }], ["b", { x: 800, y: 100, w: 210, h: 53 }]]);
  const rel = { id: "r", from: { entity: "a", field: "id" }, to: { entity: "b", field: "id" } };
  assert.ok(Math.max(...routeErd(three, [rel], row).get("r").points.map((p) => p[1])) > 229);
  row.delete("wall");
  assert.equal(routeErd(three, [rel], row).get("r").points.length, 2);
  // A table that points at itself, a field that is gone, a table that is gone.
  const odd = routeErd(three, [{ id: "self", from: { entity: "a", field: "id" }, to: { entity: "a" } }, { id: "gone", from: { entity: "a", field: "nope" }, to: { entity: "never" } }], row);
  assert.deepEqual([...odd.keys()], ["self"]);
  assert.equal(odd.get("self").from.side, odd.get("self").to.side);
});
