// MySQL import tests: dumps, pasted SHOW CREATE TABLE output, ALTER TABLE keys,
// what is reported as left out, and the way back out through the SQL export.
// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { mysqlToErd } from "../src/editors/erdImport.mjs";
import { layoutErd } from "../src/editors/erdLayout.mjs";
import { erdToMysql } from "../src/editors/erdSql.mjs";
import { openWorkspace } from "./service.mjs";

const imported = []; // everything `read` made, for the last test

const read = (sql, opts) => {
  let n = 0;
  const erd = mysqlToErd(sql, { newId: (p) => `${p}-${++n}`, ...opts });
  const { entities, relationships } = structuredClone(erd);
  imported.push({ data: { formatVersion: 1, type: "erd", title: "x", entities, relationships }, whole: !opts?.existing });
  return erd;
};
const table = (erd, name) => erd.entities.find((e) => e.name === name) ?? assert.fail(`no table ${name}`);
const field = (erd, t, name) => table(erd, t).fields.find((f) => f.name === name) ?? assert.fail(`no field ${t}.${name}`);
/** Relationships as "child.field many? -> one parent.field", where ? means optional. */
const lines = (erd, more = []) => {
  const all = [...erd.entities, ...more];
  const end = (x) => { const e = all.find((v) => v.id === x.entity); return `${e.name}.${e.fields.find((f) => f.id === x.field).name}`; };
  return erd.relationships.map((r) => `${end(r.from)} ${r.from.cardinality}${r.from.optional ? "?" : ""} -> ${r.to.cardinality}${r.to.optional ? "?" : ""} ${end(r.to)}`);
};

const DUMP = `/*M!999999\\- enable the sandbox mode */ 
-- MySQL dump 10.13  Distrib 8.0.36; it's a comment
/*!40101 SET NAMES utf8mb4 */;
DROP TABLE IF EXISTS \`users\`;
/*!50503 SET character_set_client = utf8mb4 */;
CREATE TABLE \`users\` (
  \`id\` bigint unsigned NOT NULL AUTO_INCREMENT,
  \`email\` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'Lower case; it''s checked, always',
  \`role\` enum('Admin','it''s, ok','x;y') CHARACTER SET utf8mb4 NOT NULL DEFAULT 'Admin',
  \`price\` decimal(10, 2) DEFAULT '-1.50',
  \`offset\` int DEFAULT -1,
  \`flags\` bit(1) NOT NULL DEFAULT b'0',
  \`key\` char(36) DEFAULT (uuid()),
  \`updated_at\` timestamp(3) NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  \`full\` varchar(50) GENERATED ALWAYS AS (concat(\`email\`,_utf8mb4', ')) VIRTUAL /*!80023 INVISIBLE */,
  \`bio\` text,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`users_email_unique\` (\`email\`),
  KEY \`by_role\` (\`role\`,\`price\` DESC) USING BTREE,
  KEY \`by_bio\` (\`bio\`(20)),
  KEY \`by_lower\` ((lower(\`email\`))),
  FULLTEXT KEY \`ft\` (\`bio\`),
  CONSTRAINT \`positive\` CHECK ((\`price\` > 0))
) ENGINE=InnoDB AUTO_INCREMENT=5 DEFAULT CHARSET=utf8mb4 COMMENT='People; all of them'
/*!50100 PARTITION BY RANGE (id) (PARTITION p0 VALUES LESS THAN (10) COMMENT = 'no' ENGINE = InnoDB) */;
LOCK TABLES \`users\` WRITE;
INSERT INTO \`users\` VALUES (1,'); CREATE TABLE \`evil\` (id int);\\'',NULL),(2,"a\\"b;",'\\\\');
UNLOCK TABLES;
CREATE TABLE \`posts\` (
  \`id\` int NOT NULL, \`author_id\` bigint unsigned DEFAULT NULL, \`owner_id\` bigint unsigned NOT NULL,
  PRIMARY KEY (\`id\`),
  CONSTRAINT \`fk1\` FOREIGN KEY (\`author_id\`) REFERENCES \`users\` (\`id\`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT \`fk2\` FOREIGN KEY (\`owner_id\`) REFERENCES \`users\` (\`id\`) ON DELETE RESTRICT
) ENGINE=InnoDB;
DELIMITER ;;
/*!50003 CREATE*/ /*!50017 DEFINER=\`root\`@\`localhost\`*/ /*!50003 TRIGGER \`t\` BEFORE INSERT ON \`posts\` FOR EACH ROW BEGIN
  CREATE TABLE nope (id int); SET NEW.id = 1; END */;;
DELIMITER ;
/*!50001 CREATE VIEW \`v\` AS SELECT 1 AS \`id\`*/;
`;

test("reads a mysqldump file", () => {
  const erd = read(DUMP);
  assert.deepEqual(erd.entities.map((e) => e.name), ["users", "posts"]);
  const pick = (name) => { const { id, ...rest } = field(erd, "users", name); assert.ok(id); return rest; };
  assert.deepEqual(pick("id"), { name: "id", type: "bigint unsigned", nullable: false, note: "Auto increment", pk: true });
  assert.deepEqual(pick("email"), { name: "email", type: "varchar(255)", nullable: false, note: "Lower case; it's checked, always", unique: true });
  assert.deepEqual(pick("role"), { name: "role", type: "enum('Admin','it''s, ok','x;y')", nullable: false, default: "'Admin'" });
  assert.deepEqual(pick("price"), { name: "price", type: "decimal(10,2)", nullable: true, default: "'-1.50'" });
  assert.equal(pick("offset").default, "-1");
  assert.equal(pick("flags").default, "b'0'");
  assert.equal(pick("key").default, "(uuid())");
  assert.equal(pick("updated_at").default, "CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)");
  assert.match(pick("full").note, /^Generated as \(concat/);
  const users = table(erd, "users");
  assert.equal(users.description, "People; all of them");
  assert.deepEqual(users.indexes.map((x) => [x.name, x.fields.length, x.type, x.note]), [
    ["by_role", 2, undefined, undefined], ["by_bio", 1, undefined, "Only the start of the column: bio(20)"], ["ft", 1, "fulltext", undefined]]);
  assert.deepEqual(lines(erd), ["posts.author_id many? -> one? users.id", "posts.owner_id many? -> one users.id"]);
  assert.equal(field(erd, "posts", "author_id").note, "On delete set null, on update cascade");
  assert.deepEqual(erd.messages, ["Index by_lower on users uses an expression and was left out.", "1 CHECK rule was left out. ERDs have no place for them."]);
});

test("the SQL export of an import reads back the same", () => {
  const first = read(DUMP);
  const again = read(erdToMysql(first));
  const shape = (erd) => erd.entities.map((e) => e.fields.map(({ name, type, nullable, pk, unique, default: d }) => ({ name, type, nullable, pk, unique, d })));
  assert.deepEqual(shape(again), shape(first));
  assert.deepEqual(lines(again), lines(first));
  assert.match(erdToMysql(first), /ENUM\('Admin','it''s, ok','x;y'\)/);
});

test("reads keys that phpMyAdmin adds with ALTER TABLE, and later changes", () => {
  const erd = read(`
    CREATE TABLE a (id int(11) NOT NULL, b_id int(11) DEFAULT NULL, old varchar(5)) ENGINE=InnoDB;
    CREATE TABLE b (id int(11) NOT NULL);
    ALTER TABLE a ADD PRIMARY KEY (id), ADD KEY b_id (b_id), ADD UNIQUE KEY pair (b_id, old);
    ALTER TABLE \`b\` ADD PRIMARY KEY (\`id\`);
    ALTER TABLE a MODIFY id int(11) NOT NULL AUTO_INCREMENT, AUTO_INCREMENT=7;
    ALTER TABLE a ADD CONSTRAINT x FOREIGN KEY (b_id) REFERENCES b (id);
    ALTER TABLE a CHANGE COLUMN old fresh varchar(9) NOT NULL FIRST, ADD COLUMN note text AFTER id, ADD (p int, q int), DROP COLUMN zip;
    CREATE UNIQUE INDEX fresh_uq ON a (fresh);
    ALTER TABLE gone ADD x int;`);
  assert.deepEqual(table(erd, "a").fields.map((f) => f.name), ["fresh", "id", "note", "b_id", "p", "q"]);
  assert.equal(field(erd, "a", "id").pk, true);
  assert.equal(field(erd, "a", "id").note, "Auto increment");
  assert.equal(field(erd, "a", "fresh").unique, true);
  assert.deepEqual(table(erd, "a").indexes.map((x) => [x.name, x.fields.length, x.unique]), [["b_id", 1, undefined], ["pair", 2, true]]);
  assert.deepEqual(lines(erd), ["a.b_id many? -> one? b.id"]);
  assert.deepEqual(erd.messages, ["ALTER TABLE a DROP COLUMN zip was not applied.", "Changes to gone were skipped, because the code does not create that table."]);
});

test("reads SHOW CREATE TABLE output, with and without \\G", () => {
  const body = (n) => `CREATE TABLE \`${n}\` (\n  \`id\` int NOT NULL,\n  PRIMARY KEY (\`id\`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;
  assert.deepEqual(read(`${body("a")}\n\n${body("b")}`).entities.map((e) => e.name), ["a", "b"]);
  const row = (n) => `*************************** 1. row ***************************\n       Table: ${n}\nCreate Table: ${body(n)}\n1 row in set (0.00 sec)\n\n`;
  assert.deepEqual(read(row("a") + row("b")).entities.map((e) => e.name), ["a", "b"]);
});

test("reads hand-written SQL: inline keys, database names, any case", () => {
  const erd = read(`create table if not exists shop.Users (id serial primary key, boss int references shop.users(id), "size" double precision unsigned);
    create temporary table tmp (id int); create table copy like Users; create table made as select 1;
    create table profile (user_id bigint unsigned primary key, constraint foreign key (user_id) references users on delete cascade) comment 'One each'`);
  assert.deepEqual(erd.entities.map((e) => e.name), ["Users", "profile"]);
  assert.equal(field(erd, "Users", "id").type, "bigint unsigned");
  assert.equal(field(erd, "Users", "size").type, "double precision unsigned");
  assert.deepEqual(lines(erd), ["Users.boss many? -> one? Users.id", "profile.user_id one? -> one Users.id"]);
  assert.equal(erd.messages.length, 2);
});

test("composite foreign keys, missing targets and tables that point at each other", () => {
  const erd = read(`CREATE TABLE a (x int, y int, z int, PRIMARY KEY (x, y), FOREIGN KEY (z) REFERENCES b (z));
    CREATE TABLE b (z int PRIMARY KEY, ax int, ay int, FOREIGN KEY (ax, ay) REFERENCES a (x, y), FOREIGN KEY (z) REFERENCES lost (id));`);
  assert.deepEqual(lines(erd), ["a.z many? -> one? b.z", "b.ax many? -> one? a.x"]);
  assert.ok(field(erd, "b", "ay").references);
  assert.equal(erd.messages.length, 2);
});

test("a broken line does not lose the rest", () => {
  const erd = read("CREATE TABLE a (id int, KEY broken, FOREIGN KEY (id) oops, b int); CREATE TABLE c (id int; CREATE TABLE d (id int);");
  assert.deepEqual(table(erd, "a").fields.map((f) => f.name), ["id", "b"]);
  assert.deepEqual(erd.entities.map((e) => e.name), ["a", "d"]);
  assert.equal(erd.messages.length, 3);
  for (const junk of ["", "hello", "SELECT 1;", "CREATE", "CREATE TABLE", "CREATE TABLE a", "CREATE TABLE `", "ALTER TABLE a ADD", "/*! ", "'", "CREATE TABLE a (id int DEFAULT"]) assert.deepEqual(read(junk).entities, []);
});

test("adds to tables that are already in the ERD without changing them", () => {
  const existing = [{ id: "u", name: "users", x: 100, y: 50, fields: [{ id: "u1", name: "id", pk: true }] }];
  const erd = read("CREATE TABLE users (id int, extra int); CREATE TABLE posts (user_id int, FOREIGN KEY (user_id) REFERENCES users (id)); ALTER TABLE users ADD PRIMARY KEY (id);", { existing });
  assert.deepEqual(erd.entities.map((e) => e.name), ["posts"]);
  assert.ok(erd.entities[0].y > 72);
  assert.deepEqual(lines(erd, existing), ["posts.user_id many? -> one? users.id"]);
  assert.deepEqual(erd.messages, ["Table users is already in this ERD and was not changed."]);
});

test("the layout never puts two tables on top of each other", () => {
  const entities = Array.from({ length: 90 }, (_, i) => ({ id: `t${i}`, fields: Array(1 + (i % 30)).fill({}) }));
  const rels = entities.slice(40).map((e, i) => ({ from: { entity: e.id }, to: { entity: `t${i}`, cardinality: "one" } }));
  const pos = layoutErd(entities, rels);
  const boxes = entities.map((e) => ({ ...pos.get(e.id), h: e.fields.length * 22 + 40 }));
  for (const a of boxes) for (const b of boxes) assert.ok(a === b || a.x !== b.x || a.y + a.h < b.y || b.y + b.h < a.y);
  for (const r of rels) assert.ok(pos.get(r.from.entity).x > pos.get(r.to.entity).x);
});

test("applies DROP and RENAME, and reads the spelling of other databases", () => {
  const erd = read(`
    CREATE TABLE "a" ("id" int PRIMARY KEY, gone int, old text[], CONSTRAINT c UNIQUE (gone, old));
    CREATE TABLE [dbo].[b] ([Id] int NOT NULL PRIMARY KEY, a_old text REFERENCES a (old));
    ALTER TABLE a RENAME COLUMN old TO fresh;
    ALTER TABLE ONLY a DROP COLUMN IF EXISTS gone, DROP COLUMN IF EXISTS never;
    ALTER TABLE a RENAME TO c;`);
  assert.deepEqual(table(erd, "c").fields.map((f) => `${f.name} ${f.type}`), ["id int", "fresh text[]"]);
  assert.equal(table(erd, "c").indexes, undefined);
  assert.deepEqual(lines(erd), ["b.a_old many? -> one? c.fresh"]);
  assert.deepEqual(erd.messages, []);
});

test("the service accepts every ERD the tests above imported", async () => {
  const ws = await openWorkspace();
  try {
    assert.ok(imported.length > 5);
    for (const { data, whole } of imported) {
      const { errors, problems } = await ws.check("erd", data);
      assert.deepEqual(errors, []);
      if (whole) assert.deepEqual(problems.filter((p) => p.severity === "error"), []);
    }
  } finally { await ws.done(); }
});
