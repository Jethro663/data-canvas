// ERD copy/paste tests. They check the rules in src/editors/erdClipboard.mjs:
// a copy gets its own ids and name, keeps its foreign keys, and a cut table that
// is pasted back is the same table again. Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyEntities, parseClipboard, pasteEntities } from "../src/editors/erdClipboard.mjs";

const erd = () => ({
  id: "erd-1",
  entities: [
    { id: "users", name: "users", x: 0, y: 0, fields: [{ id: "u-id", name: "id", pk: true }] },
    { id: "orders", name: "orders", x: 300, y: 10, team: "sales", fields: [{ id: "o-id", name: "id", pk: true }, { id: "o-user", name: "user_id", references: { entity: "users", field: "u-id" } }], indexes: [{ id: "i1", fields: ["o-user"] }] },
    { id: "lines", name: "lines", x: 600, y: 10, fields: [{ id: "l-order", name: "order_id", references: { entity: "orders", field: "o-id" } }] },
  ],
  relationships: [
    { id: "r1", from: { entity: "orders", field: "o-user", cardinality: "many" }, to: { entity: "users", field: "u-id", cardinality: "one" } },
    { id: "r2", from: { entity: "lines", field: "l-order", cardinality: "many" }, to: { entity: "orders", field: "o-id", cardinality: "one" } },
  ],
});
let n = 0;
const newId = (p) => `${p}-new${++n}`;
const copied = (ids) => parseClipboard(JSON.stringify(copyEntities(erd(), ids)));

test("a copy in the same ERD gets new ids and a free name, and keeps its foreign key", () => {
  const { entities: [o], relationships, dropped } = pasteEntities(copied(["orders"]), erd(), { offset: { x: 30, y: 30 }, newId });
  assert.equal(o.name, "orders_copy");
  assert.equal(o.team, "sales", "unknown fields are kept");
  assert.deepEqual([o.x, o.y], [330, 40]);
  const fk = o.fields[1];
  assert.notEqual(fk.id, "o-user");
  assert.deepEqual(fk.references, { entity: "users", field: "u-id" });
  assert.deepEqual(o.indexes[0].fields, [fk.id], "indexes follow the new field ids");
  assert.equal(relationships.length, 1, "what pointed at the original does not point at the copy");
  assert.deepEqual([relationships[0].from.entity, relationships[0].from.field, relationships[0].to.entity], [o.id, fk.id, "users"]);
  assert.notEqual(relationships[0].id, "r1");
  assert.equal(dropped, 0);
});

test("tables copied together point at each other", () => {
  const { entities: [u, o], relationships } = pasteEntities(copied(["users", "orders"]), erd(), { newId });
  assert.deepEqual(o.fields[1].references, { entity: u.id, field: u.fields[0].id });
  assert.equal(relationships.length, 1);
  assert.equal(relationships[0].to.entity, u.id);
});

test("a foreign key to a table that is not in the other ERD is left out once, and its column stays", () => {
  const { entities: [o], relationships, dropped } = pasteEntities(copied(["orders"]), { id: "erd-2", entities: [], relationships: [] }, { newId });
  assert.equal(o.name, "orders");
  assert.notEqual(o.id, "orders");
  assert.equal(o.fields[1].name, "user_id");
  assert.equal(o.fields[1].references, undefined);
  assert.equal(relationships.length, 0);
  assert.equal(dropped, 1);
});

test("cut and paste gives the same table back, with the keys that pointed at it", () => {
  const clip = copied(["orders"]), left = erd();
  left.entities = left.entities.filter((e) => e.id !== "orders");
  left.relationships = [];
  const back = pasteEntities(clip, left, { newId });
  assert.deepEqual(back.entities[0], erd().entities[1]);
  assert.deepEqual(back.relationships, erd().relationships);
  // Pasting once more makes a copy.
  left.entities.push(...back.entities); left.relationships.push(...back.relationships);
  const again = pasteEntities(clip, left, { newId });
  assert.equal(again.entities[0].name, "orders_copy");
  assert.equal(again.relationships.length, 1);
});

test("a second copy counts up, and other text is not a selection", () => {
  const into = erd();
  into.entities[0].name = "Orders_copy";
  assert.equal(pasteEntities(copied(["orders"]), into, { newId }).entities[0].name, "orders_copy2");
  assert.equal(copyEntities(erd(), []), null);
  for (const text of ["", "CREATE TABLE a (id int)", "{", '{"format":"jdc-board-selection","entities":[],"relationships":[]}']) assert.equal(parseClipboard(text), null);
});
