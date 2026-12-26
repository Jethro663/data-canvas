/**
 * MySQL import for ERDs: reads the SQL that describes a database and returns
 * tables, relationships and a list of what could not be kept.
 *
 * It runs in the page, so the browser version and the desktop app share it and
 * neither service needs to know SQL. Nothing is executed and no database is
 * contacted. The opposite direction is src/editors/erdSql.mjs.
 *
 * What it understands, in MySQL and MariaDB spelling:
 *   - whole dumps (mysqldump, phpMyAdmin) and pasted SHOW CREATE TABLE output,
 *     also in the \G form and without semicolons between tables
 *   - CREATE TABLE, CREATE INDEX, DROP TABLE
 *   - ALTER TABLE with ADD, MODIFY, CHANGE, DROP and RENAME (phpMyAdmin adds its keys that way)
 * The code scan (src/scan/tables.mjs) also gives it PostgreSQL, SQLite and SQL
 * Server files, so the common spellings of those are understood too: [names],
 * text[], timestamp with time zone, IF NOT EXISTS and ONLY.
 * INSERTs, views, triggers and routines are stepped over.
 *
 * What the ERD format has no place for goes where a person still sees it:
 *   - comments, AUTO_INCREMENT, generated columns and ON DELETE/UPDATE rules
 *     become the field's note; a table comment becomes its description
 *   - ON UPDATE CURRENT_TIMESTAMP stays behind the default, so the SQL export
 *     writes it back
 *   - a unique key over one whole column becomes the field's Unique flag, which
 *     the diagram shows; its name is not kept
 *   - everything left out is named in `messages`
 */
import { layoutErd } from "./erdLayout.mjs";

// ---------------------------------------------------------------- reading text

const WORD = /[\w$\u0080-\uffff]+/y;
const ESCAPES = { n: "\n", t: "\t", r: "\r", 0: "\0" };

/** Index just after the quoted text that starts at `i`. A doubled quote or (not in backticks) a backslash does not end it. */
function quotedEnd(sql, i) {
  const q = sql[i];
  for (let j = i + 1; j < sql.length; j++) {
    if (sql[j] === "\\" && q !== "`") j++;
    else if (sql[j] === q) { if (sql[j + 1] === q) j++; else return j + 1; }
  }
  return sql.length;
}

/** The text inside quotes, with doubled quotes and escapes undone. */
function unquote(raw) {
  const q = raw[0], inner = raw.slice(1, -1).replaceAll(q + q, q);
  return q === "`" ? inner : inner.replace(/\\([\s\S])/g, (_, c) => ESCAPES[c] ?? c);
}

/**
 * Split SQL into statements, each a list of tokens { t, v, s, e }: t is "word",
 * "quoted" or a punctuation character, v the plain value, s and e its place in
 * the text. Comments vanish, but the content of MySQL's version comments,
 * which start with a ! and a number, is SQL and stays.
 */
function* statements(sql) {
  let tokens = [], end = ";", inVersion = false, i = 0, data = false;
  while (i < sql.length) {
    const c = sql[i], two = sql.slice(i, i + 2);
    if (/\s/.test(c)) { i++; continue; }
    if (c === "#" || (two === "--" && /^\s?$/.test(sql[i + 2] ?? ""))) { const n = sql.indexOf("\n", i); i = n < 0 ? sql.length : n; continue; }
    if (two === "/*") {
      const version = /^\/\*M?!\d*/.exec(sql.slice(i, i + 12));
      if (version) { inVersion = true; i += version[0].length; }
      else { const n = sql.indexOf("*/", i + 2); i = n < 0 ? sql.length : n + 2; }
      continue;
    }
    if (inVersion && two === "*/") { inVersion = false; i += 2; continue; }
    if (sql.startsWith(end, i)) { yield tokens; tokens = []; data = false; i += end.length; continue; }
    const s = i;
    let t, v;
    // SQL Server puts names in brackets. An empty pair or a number belongs to a PostgreSQL array.
    const bracket = c === "[" ? /^\[([A-Za-z_][^\]\n]*)\]/.exec(sql.slice(i, i + 130)) : null;
    if (bracket) { i += bracket[0].length; if (!data || !tokens.length) tokens.push({ t: "quoted", v: bracket[1], s, e: i }); continue; }
    WORD.lastIndex = i;
    const word = WORD.exec(sql)?.[0];
    if (c === "'" || c === '"' || c === "`") { i = quotedEnd(sql, i); t = "quoted"; v = data ? "" : unquote(sql.slice(s, i)); }
    else if (word) { i += word.length; t = "word"; v = word; }
    else { i++; t = c; v = c; }
    // The mysql client's own command, used around triggers and routines: the rest of the line is the new end mark.
    if (!tokens.length && t === "word" && v.toUpperCase() === "DELIMITER") {
      const n = sql.indexOf("\n", i);
      end = sql.slice(i, n < 0 ? sql.length : n).trim() || ";";
      i = n < 0 ? sql.length : n;
      continue;
    }
    // Rows can be most of a dump. Step over them without keeping their tokens.
    if (!tokens.length) data = t === "word" && /^(insert|replace)$/i.test(v);
    if (!data || !tokens.length) tokens.push({ t, v, s, e: i });
  }
  yield tokens;
}

/** Thrown for SQL this reader cannot follow; the statement or line is reported and skipped. */
class Unreadable extends Error {}

/** A position in a token list, with the few moves the grammar needs. */
class Reader {
  constructor(tokens, sql) { this.tokens = tokens; this.sql = sql; this.i = 0; }
  get cur() { return this.tokens[this.i]; }
  get done() { return this.i >= this.tokens.length; }
  /** Is the next token this unquoted keyword or punctuation? `ahead` looks further. */
  is(what, ahead = 0) { const k = this.tokens[this.i + ahead]; return !!k && k.t !== "quoted" && k.v.toUpperCase() === what; }
  /** Step over the given words if all of them come next. */
  take(...words) { if (!words.every((w, n) => this.is(w, n))) return false; this.i += words.length; return true; }
  takeAny(...words) { return words.find((w) => this.take(w)); }
  name() {
    const k = this.cur;
    if (!k || (k.t !== "word" && k.t !== "quoted")) throw new Unreadable("a name is missing");
    this.i++;
    return k.v;
  }
  /** `table` or `database`.`table`; only the last part counts. */
  tableName() { let n = this.name(); while (this.take(".")) n = this.name(); return n; }
  /** The source text between two token positions. */
  text(from, to = this.i) { return from < to ? this.sql.slice(this.tokens[from].s, this.tokens[to - 1].e) : ""; }
  /** Step over "( ... )" and return a reader for the inside. */
  parens() {
    if (!this.is("(")) throw new Unreadable("a ( is missing");
    const start = ++this.i;
    for (let depth = 1; !this.done; this.i++) {
      if (this.is("(")) depth++;
      else if (this.is(")") && --depth === 0) { this.i++; return new Reader(this.tokens.slice(start, this.i - 1), this.sql); }
    }
    throw new Unreadable("a ) is missing");
  }
  /** Step over "( ... )" and return it as text. */
  parensText() { const at = this.i; this.parens(); return this.text(at); }
  /** The parts between the commas that are not inside parentheses. */
  parts() {
    const out = [];
    let depth = 0, start = this.i;
    for (; !this.done; this.i++) {
      if (this.is("(")) depth++;
      else if (this.is(")")) depth--;
      else if (this.is(",") && !depth) { out.push(this.tokens.slice(start, this.i)); start = this.i + 1; }
    }
    out.push(this.tokens.slice(start));
    return out.filter((p) => p.length).map((p) => new Reader(p, this.sql));
  }
}

// ---------------------------------------------------------------- columns and keys

const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const sentence = (s) => s[0].toUpperCase() + s.slice(1).toLowerCase();

/** A data type as written, in lower case except for the values of ENUM and SET. */
function readType(r) {
  // SQLite allows a column without a type; what comes next is then not one.
  if (["REFERENCES", "AS", "GENERATED", "NOT", "DEFAULT", "PRIMARY", "UNIQUE", "CHECK", "COLLATE", "CONSTRAINT"].some((w) => r.is(w))) return "";
  if (r.cur?.t !== "word") return undefined;
  let type = r.name().toLowerCase();
  if (type === "national") type += ` ${r.name().toLowerCase()}`;
  const second = { double: ["PRECISION"], long: ["VARCHAR", "VARBINARY"], char: ["VARYING"], character: ["VARYING"], "national char": ["VARYING"], "national character": ["VARYING"] }[type];
  const more = second && r.takeAny(...second);
  if (more) type += ` ${more.toLowerCase()}`;
  if (r.is("(")) type += `(${r.parens().parts().map((p) => p.text(0, p.tokens.length)).join(",")})`;
  if (/^time/.test(type)) for (const w of ["WITH", "WITHOUT"]) if (r.take(w, "TIME", "ZONE")) type += ` ${w.toLowerCase()} time zone`;
  while (r.is("[")) { while (!r.done && !r.take("]")) r.i++; type += "[]"; }
  for (let w; (w = r.takeAny("UNSIGNED", "SIGNED", "ZEROFILL")); ) if (w !== "SIGNED") type += ` ${w.toLowerCase()}`;
  return type;
}

/** One value after DEFAULT or ON UPDATE: a literal, a function call or an expression in parentheses. */
function readValue(r) {
  const start = r.i;
  if (r.is("(")) r.parens();
  else {
    if (r.is("-") || r.is("+")) r.i++;
    r.i++;
    if (r.cur?.t === "quoted" && r.cur.s === r.tokens[r.i - 1].e) r.i++; // b'0', x'ff', _utf8mb4'text'
    while (r.is(".")) r.i += 2;
    if (r.is("(")) r.parens();
  }
  return r.text(start, Math.min(r.i, r.tokens.length));
}

/** What follows REFERENCES: target table, its columns and the rules. */
function readTarget(r) {
  const table = r.tableName();
  const columns = r.is("(") ? r.parens().parts().map((p) => p.name()) : [];
  const rules = [];
  while (!r.done) {
    if (r.take("MATCH")) r.i++;
    else if (r.is("ON") && (r.is("DELETE", 1) || r.is("UPDATE", 1))) {
      const on = r.is("DELETE", 1) ? "on delete" : "on update";
      r.i += 2;
      const rule = r.take("SET", "NULL") ? "set null" : r.take("SET", "DEFAULT") ? "set default" : r.take("NO", "ACTION") ? "" : r.name().toLowerCase();
      if (rule && rule !== "restrict") rules.push(`${on} ${rule}`); // restrict and no action are what MySQL does anyway
    } else break;
  }
  return { table, columns, rules };
}

/** Add a sentence to a field's or index's note. */
const addNote = (x, text) => { if (text && !x.note?.includes(text)) x.note = x.note ? `${x.note}. ${text}` : text; };

/** A column definition: name, type and attributes in any order. Keys it declares go to `table`. */
function readColumn(r, table, ctx) {
  const f = { id: ctx.newId("f"), name: r.name() };
  const type = readType(r);
  if (type) f.type = type;
  f.nullable = true;
  let comment = "", onUpdate = "";
  if (/^(small|big)?serial$/.test(type) && ctx.keepSerial) Object.assign(f, { nullable: false, note: "Auto increment" });
  else if (type === "serial") Object.assign(f, { type: "bigint unsigned", nullable: false, unique: true, note: "Auto increment" });
  while (!r.done) {
    if (r.take("NOT", "NULL")) f.nullable = false;
    else if (r.take("NULL")) f.nullable = true;
    else if (r.take("DEFAULT")) { const v = readValue(r); if (v.toUpperCase() !== "NULL") f.default = v; }
    else if (r.take("ON", "UPDATE")) onUpdate = `ON UPDATE ${readValue(r)}`;
    else if (r.take("AUTO_INCREMENT")) addNote(f, "Auto increment");
    else if (r.take("COMMENT")) { r.take("="); comment = r.name(); }
    else if (r.take("PRIMARY")) { r.take("KEY"); f.pk = true; }
    else if (r.take("UNIQUE")) { r.take("KEY"); f.unique = true; }
    else if (r.take("KEY")) f.pk = true;
    else if (r.take("REFERENCES")) table.foreignKeys.push({ from: [f.name], ...readTarget(r) });
    else if (r.take("AS") || r.take("GENERATED", "ALWAYS", "AS")) addNote(f, `Generated as ${r.parensText()}`);
    else if (r.take("CHECK")) countCheck(r, ctx);
    else if (r.takeAny("COLLATE", "CHARSET")) r.i++;
    else if (r.take("CHARACTER", "SET")) r.i++;
    else if (r.is("(")) r.parens();
    else r.i++; // STORED, VISIBLE, COLUMN_FORMAT and other things an ERD does not show
  }
  if (onUpdate) { if (f.default) f.default += ` ${onUpdate}`; else addNote(f, onUpdate); }
  addNote(f, comment);
  return f;
}

/** MariaDB writes CHECK (json_valid(...)) on every JSON column; that one is not worth a message. */
function countCheck(r, ctx) { if (!/^\(\s*json_valid\s*\(/i.test(r.parensText())) ctx.checks++; }

/** Does this line of a table define a key or a check instead of a column? */
const KEY_LINE = ["PRIMARY", "UNIQUE", "KEY", "INDEX", "FULLTEXT", "SPATIAL", "CONSTRAINT", "FOREIGN", "CHECK"];

/** SQLite and PostgreSQL allow a column named key: `key varchar(20)`, where an index would be `key name (column)`. */
const columnNamedKey = (r) => (r.is("KEY") || r.is("INDEX")) && /^(var|n?var|big|small|tiny|medium|long)?(char|text|int|integer|blob|uuid|json|jsonb|real|numeric)$/i.test(r.tokens[1]?.v ?? "") && (!r.is("(", 2) || /^\d+$/.test(r.tokens[3]?.v ?? ""));

function readKey(r, table, ctx) {
  let name = "";
  if (r.take("CONSTRAINT") && !["PRIMARY", "UNIQUE", "FOREIGN", "CHECK"].some((w) => r.is(w))) name = r.name();
  if (r.take("CHECK")) return countCheck(r, ctx);
  if (r.take("FOREIGN", "KEY")) {
    if (!r.is("(")) r.name();
    const from = r.parens().parts().map((p) => p.name());
    if (!r.take("REFERENCES")) throw new Unreadable("REFERENCES is missing");
    table.foreignKeys.push({ from, ...readTarget(r) });
    return;
  }
  const kind = r.takeAny("PRIMARY", "UNIQUE", "FULLTEXT", "SPATIAL");
  r.takeAny("KEY", "INDEX");
  if (kind !== "PRIMARY" && !r.is("(") && !r.is("USING")) name = r.name();
  if (r.take("USING")) r.i++;
  addKey(table, kind, name, r, ctx);
}

/** Read "(col, col(10) DESC, ...)" and store the key it belongs to. */
function addKey(table, kind, name, r, ctx) {
  const columns = [], prefixes = [];
  for (const p of r.parens().parts()) {
    if (p.is("(")) { ctx.messages.push(`Index ${name || "without a name"} on ${table.name} uses an expression and was left out.`); return; }
    const column = p.name();
    columns.push(column);
    if (p.is("(")) prefixes.push(`${column}${p.parensText()}`);
  }
  if (kind === "SPATIAL") { ctx.messages.push(`Spatial index ${name || "without a name"} on ${table.name} was left out.`); return; }
  table.keys.push({ kind, name, columns, prefixes });
}

// ---------------------------------------------------------------- statements

/** Does a table with this name exist? MySQL on Linux is case-sensitive, so an exact match wins. */
const findTable = (tables, name) => tables.find((t) => t.name === name) ?? tables.find((t) => same(t.name, name));

/** Report an unreadable line without losing the rest of its table. */
function guarded(ctx, where, run) {
  try { run(); } catch (e) {
    if (!(e instanceof Unreadable)) throw e;
    ctx.messages.push(`${where} could not be read (${e.message}).`);
  }
}

function readLine(p, table, ctx) {
  const line = p.text(0, p.tokens.length).replace(/\s+/g, " ").slice(0, 60);
  guarded(ctx, `In ${table.name}, "${line}"`, () => {
    if (KEY_LINE.some((w) => p.is(w)) && !columnNamedKey(p)) readKey(p, table, ctx);
    else table.fields.push(readColumn(p, table, ctx));
  });
}

function createTable(r, ctx) {
  r.take("IF", "NOT", "EXISTS");
  const table = { id: ctx.newId("ent"), name: r.tableName(), fields: [], keys: [], foreignKeys: [] };
  if (!r.is("(") || r.is("LIKE", 1)) { ctx.messages.push(`Table ${table.name} is made from another table or a query, so its columns are not in this code.`); return; }
  const said = ctx.messages.length;
  guarded(ctx, `Table ${table.name}`, () => { for (const p of r.parens().parts()) readLine(p, table, ctx); });
  // Table options. Only the comment says something about the design.
  while (!r.done && !r.is("CREATE")) {
    if (r.is("(")) r.parens(); // partitions, which can have comments of their own
    else if (r.take("COMMENT")) { r.take("="); table.description = r.name(); }
    else r.i++;
  }
  if (findTable(ctx.existing, table.name)) ctx.messages.push(`Table ${table.name} is already in this ERD and was not changed.`);
  else if (ctx.tables.some((t) => t.name === table.name)) ctx.messages.push(`Table ${table.name} appears twice. The first one was used.`);
  else if (!table.fields.length) { if (ctx.messages.length === said) ctx.messages.push(`Table ${table.name} has no columns and was left out.`); }
  else ctx.tables.push(table);
}

/** ALTER actions that change how a table is stored or filled, not its design. */
const ALTER_IGNORE = ["DISABLE", "ENABLE", "ENGINE", "AUTO_INCREMENT", "COMMENT", "ORDER", "CONVERT", "CHARACTER", "CHARSET", "DEFAULT", "COLLATE", "ROW_FORMAT", "FORCE", "LOCK", "ALGORITHM"];

/** DROP and RENAME inside ALTER TABLE. False when it is something else. */
function alterNames(p, table, ctx) {
  const drop = p.take("DROP");
  if (!drop && !p.take("RENAME")) return false;
  const what = p.takeAny("COLUMN", "CONSTRAINT", "INDEX", "KEY", "PRIMARY", "FOREIGN", "CHECK");
  const maybe = p.take("IF", "EXISTS");
  if (!drop && !what && p.takeAny("TO", "AS")) {
    const old = table.name;
    table.name = p.name();
    for (const t of ctx.tables) for (const k of t.foreignKeys) if (k.table === old) k.table = table.name;
    return true;
  }
  if (what === "PRIMARY" || what === "FOREIGN") p.take("KEY");
  if (what === "PRIMARY") { table.keys = table.keys.filter((k) => k.kind !== "PRIMARY"); for (const f of table.fields) delete f.pk; return true; }
  const name = p.name(), hit = (c) => same(c, name);
  if (what && what !== "COLUMN") { if (drop) table.keys = table.keys.filter((k) => !hit(k.name || "")); return true; }
  if (!maybe && !table.fields.some((f) => hit(f.name))) return false;
  if (drop) {
    table.fields = table.fields.filter((f) => !hit(f.name));
    table.keys = table.keys.filter((k) => !k.columns.some(hit));
    table.foreignKeys = table.foreignKeys.filter((k) => !k.from.some(hit));
    return true;
  }
  p.take("TO");
  renameColumn(table, name, p.name(), ctx);
  return true;
}

/** Give a column another name, also in the keys and references that mention it. */
function renameColumn(table, old, next, ctx) {
  const rename = (c) => (same(c, old) ? next : c);
  for (const f of table.fields) f.name = rename(f.name);
  for (const k of table.keys) k.columns = k.columns.map(rename);
  for (const k of table.foreignKeys) k.from = k.from.map(rename);
  for (const t of ctx.tables) for (const k of t.foreignKeys) if (findTable(ctx.tables, k.table) === table) k.columns = k.columns.map(rename);
}

function alterTable(r, ctx) {
  r.take("IF", "EXISTS");
  r.take("ONLY");
  const name = r.tableName();
  const table = findTable(ctx.tables, name);
  const actions = r.parts().filter((p) => !ALTER_IGNORE.some((w) => p.is(w)));
  if (!table) { if (actions.length) ctx.missingAlter.add(name); return; }
  for (const p of actions) {
    const add = p.take("ADD");
    if (add && KEY_LINE.some((w) => p.is(w))) { p.tokens = p.tokens.slice(p.i); p.i = 0; readLine(p, table, ctx); continue; }
    const change = !add && p.take("CHANGE");
    if (!add && !change && alterNames(p, table, ctx)) continue;
    if (!add && !change && !p.take("MODIFY")) { ctx.messages.push(`ALTER TABLE ${table.name} ${p.text(0, p.tokens.length).slice(0, 60)} was not applied.`); continue; }
    guarded(ctx, `A change to ${table.name}`, () => {
      p.take("COLUMN");
      if (add) p.take("IF", "NOT", "EXISTS"); else p.take("IF", "EXISTS");
      if (add && p.is("(")) { for (const c of p.parens().parts()) table.fields.push(readColumn(c, table, ctx)); return; }
      const old = change ? p.name() : p.cur?.v ?? "";
      // FIRST and AFTER only say where the column goes.
      const after = p.tokens.findIndex((k, n) => n > p.i && k.t === "word" && /^(after|first)$/i.test(k.v));
      const place = after < 0 ? null : p.tokens.splice(after);
      const field = readColumn(p, table, ctx);
      const at = table.fields.findIndex((f) => same(f.name, old));
      if (!add && at < 0) throw new Unreadable(`there is no column ${old}`);
      if (at >= 0) {
        // Keys are not part of MODIFY, so a column keeps the ones it had. References follow a rename.
        const before = table.fields[at];
        Object.assign(field, { id: before.id, ...(before.pk ? { pk: true } : {}), ...(before.unique ? { unique: true } : {}) });
        renameColumn(table, old, field.name, ctx);
        if (!place) { table.fields[at] = field; return; }
        table.fields.splice(at, 1);
      }
      const target = place?.[1] ? table.fields.findIndex((f) => same(f.name, place[1].v)) + 1 : 0;
      table.fields.splice(!place || (place[1] && !target) ? table.fields.length : target, 0, field);
    });
  }
}

function readStatement(r, ctx) {
  if (r.take("DROP", "TABLE")) {
    r.take("IF", "EXISTS");
    for (const p of r.parts()) guarded(ctx, "A DROP TABLE", () => { const n = p.tableName(); ctx.tables = ctx.tables.filter((t) => t.name !== n); });
    return;
  }
  if (r.take("ALTER", "TABLE") || r.take("ALTER", "IGNORE", "TABLE")) return guarded(ctx, "An ALTER TABLE", () => alterTable(r, ctx));
  // SHOW CREATE TABLE output has no semicolons, so one "statement" can hold several tables.
  for (; !r.done; r.i++) {
    if (!r.take("CREATE")) continue;
    r.take("OR", "REPLACE");
    if (r.take("TABLE")) guarded(ctx, "A CREATE TABLE", () => createTable(r, ctx));
    else {
      const kind = r.takeAny("UNIQUE", "FULLTEXT", "SPATIAL");
      // Views, triggers, routines and temporary tables: nothing in them belongs in the ERD.
      if (!r.take("INDEX")) return;
      guarded(ctx, "A CREATE INDEX", () => {
        r.takeAny("CONCURRENTLY");
        r.take("IF", "NOT", "EXISTS");
        const name = r.is("ON") ? "" : r.name();
        if (r.take("USING")) r.i++;
        if (!r.take("ON")) throw new Unreadable("ON is missing");
        r.take("ONLY");
        const on = r.tableName(), table = findTable(ctx.tables, on);
        if (r.take("USING")) r.i++;
        // With WHERE, only some rows are unique, so the columns are not.
        const some = r.tokens.slice(r.i).some((k) => k.t === "word" && k.v.toUpperCase() === "WHERE");
        if (table) addKey(table, some && kind === "UNIQUE" ? undefined : kind, name, r, ctx); else ctx.missingAlter.add(on);
      });
    }
    r.i--; // the loop steps forward again
  }
}

// ---------------------------------------------------------------- result

/** Turn a table's keys into field flags and indexes. */
function applyKeys(table, ctx) {
  const fieldOf = (name) => table.fields.find((f) => same(f.name, name));
  const indexes = [];
  for (const k of table.keys) {
    const fields = k.columns.map(fieldOf);
    if (fields.includes(undefined)) { ctx.messages.push(`${k.kind === "PRIMARY" ? "The primary key" : `Index ${k.name || "without a name"}`} on ${table.name} names a column that is not there and was left out.`); continue; }
    if (k.kind === "PRIMARY") for (const f of fields) f.pk = true;
    else if (k.kind === "UNIQUE" && fields.length === 1 && !k.prefixes.length) fields[0].unique = true;
    else indexes.push({
      id: ctx.newId("idx"), ...(k.name ? { name: k.name } : {}), fields: fields.map((f) => f.id),
      ...(k.kind === "UNIQUE" ? { unique: true } : k.kind === "FULLTEXT" ? { type: "fulltext" } : {}),
      ...(k.prefixes.length ? { note: `Only the start of the column: ${k.prefixes.join(", ")}` } : {}),
    });
  }
  for (const f of table.fields) if (f.pk) f.nullable = false;
  if (indexes.length) table.indexes = indexes;
}

/** Turn foreign keys into field references and relationship lines. */
function applyForeignKeys(table, all, ctx) {
  const out = [];
  for (const k of table.foreignKeys) {
    const fields = k.from.map((n) => table.fields.find((f) => same(f.name, n)));
    const where = `${table.name}.${k.from.join(", ")}`;
    if (fields.includes(undefined)) { ctx.messages.push(`A foreign key on ${where} names a column that is not there and was left out.`); continue; }
    const target = findTable(all, k.table);
    if (!target) { ctx.missing.push(...k.from.map((field, i) => ({ table: table.name, field, to: k.table, toField: k.columns[i] }))); ctx.messages.push(`${where} points at ${k.table}, which is not in this code, so it has no line.`); continue; }
    const pks = target.fields.filter((f) => f.pk);
    const targets = fields.map((_, i) => (k.columns.length ? target.fields.find((f) => same(f.name, k.columns[i] ?? "")) : pks[i]));
    if (targets.includes(undefined)) { ctx.messages.push(`${where} points at a column that ${target.name} does not have, so it has no line.`); continue; }
    fields.forEach((f, i) => {
      f.references ??= { entity: target.id, field: targets[i].id };
      if (k.rules.length) addNote(f, sentence(k.rules.join(", ")));
    });
    if (fields.length > 1) ctx.messages.push(`${where} is one foreign key over ${fields.length} columns. It is drawn as one line, and the SQL export writes a separate key per column.`);
    // One row at most on this side when the key columns are unique by themselves.
    const ids = fields.map((f) => f.id);
    const covers = (set) => set.length > 0 && set.every((id) => ids.includes(id));
    const one = fields.some((f) => f.unique) || covers(table.fields.filter((f) => f.pk).map((f) => f.id)) || (table.indexes ?? []).some((x) => x.unique && covers(x.fields));
    out.push({
      id: ctx.newId("rel"),
      from: { entity: table.id, field: ids[0], cardinality: one ? "one" : "many", optional: true }, // a database cannot demand that a parent has children
      to: { entity: target.id, field: targets[0].id, cardinality: "one", ...(fields.some((f) => f.nullable) ? { optional: true } : {}) },
    });
  }
  return out;
}

const randomId = (prefix) => `${prefix}-${Math.random().toString(36).slice(2, 10).padEnd(8, "0")}`;

/**
 * Read MySQL code into ERD parts.
 * @param {string} sql
 * @param {object} [opts]
 * @param {object[]} [opts.existing]  tables already in the ERD: never changed, but new foreign keys
 *                                    may point at them, and the new tables are placed below them
 * @param {boolean} [opts.keepSerial]  leave SERIAL as it is, for PostgreSQL, instead of MySQL's meaning of it
 * @param {(prefix: string) => string} [opts.newId]  id generator, replaced in tests
 * @returns {{entities: object[], relationships: object[], messages: string[], missing: object[]}}
 *   `missing` holds the foreign keys whose table is not in the code, as { table, field, to, toField }
 */
export function mysqlToErd(sql, { existing = [], newId = randomId, keepSerial = false } = {}) {
  // SHOW CREATE TABLE ... \G puts labels between the tables.
  if (/^\*+ \d+\. row \*+\s*$/m.test(sql)) sql = sql.replace(/^\*+ \d+\. row \*+\s*$/gm, ";").replace(/^ *Table: .*$/gm, "").replace(/^ *Create Table: /gm, "");
  const ctx = { tables: [], existing, messages: [], missingAlter: new Set(), missing: [], checks: 0, newId, keepSerial };
  for (const tokens of statements(sql)) if (tokens.length) readStatement(new Reader(tokens, sql), ctx);

  const { tables, messages } = ctx;
  for (const name of ctx.missingAlter) if (!findTable(existing, name)) messages.push(`Changes to ${name} were skipped, because the code does not create that table.`);
  for (const t of tables) applyKeys(t, ctx);
  const all = [...existing, ...tables];
  const relationships = tables.flatMap((t) => applyForeignKeys(t, all, ctx));
  if (ctx.checks) messages.push(`${ctx.checks} CHECK ${ctx.checks === 1 ? "rule was" : "rules were"} left out. ERDs have no place for them.`);

  const top = existing.length ? Math.max(...existing.map((e) => (e.y ?? 0) + e.fields.length * 22 + 120)) : 0;
  const left = existing.length ? Math.min(...existing.map((e) => e.x ?? 0)) : 0;
  const positions = layoutErd(tables, relationships);
  const entities = tables.map(({ id, name, description, fields, indexes }) => {
    const { x, y } = positions.get(id);
    return { id, name, ...(description ? { description } : {}), x: x + left, y: y + top, fields, ...(indexes ? { indexes } : {}) };
  });
  return { entities, relationships, messages: [...new Set(messages)], missing: ctx.missing };
}
