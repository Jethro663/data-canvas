/**
 * Finds the database tables that code defines.
 *
 * One reader per way of writing them. Each takes the files and returns tables:
 *   { name, file, how, fields: [{ name, type, pk, unique, nullable, note, ref: { table, field } }],
 *     indexes: [{ name, fields: [names], unique }], also: [other names for it] }
 * The order in READERS is the order of trust: when two readers find the same
 * table, the first one counts, because a schema file says more than a query.
 *
 * It reads definitions, not the rows of a database. What a reader leaves out goes to
 * `notes`, in words for the person: a gap that is named is fine, a guess that
 * looks like a fact is not.
 */
import { mysqlToErd } from "../editors/erdImport.mjs";
import { calls, closing, extOf, inside, literal, pairs, splitTop } from "./text.mjs";

const JS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx", ".jsx"]);
const plural = (n, what) => `${n} ${what}${n === 1 ? "" : "s"}`;
const first = (s, n = 60) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Compare names across styles: `OrderItem`, `order_items` and `orderitem` are one table. */
export function loose(name) {
  const s = String(name).toLowerCase().replace(/[^a-z0-9\u0080-\uffff]/g, "");
  return s.length < 4 ? s : s.replace(/ies$/, "y").replace(/(ss|x|ch|sh)es$/, "$1").replace(/([^s])s$/, "$1");
}

// ------------------------------------------------------------------ SQL

/** Tables from the MySQL reader, which also follows the common PostgreSQL, SQLite and SQL Server spellings. */
function fromSql(sql, how, fileOf) {
  let n = 0;
  const { entities, messages, missing } = mysqlToErd(sql, { newId: (p) => `${p}${n++}`, keepSerial: true });
  const byId = new Map(entities.map((e) => [e.id, e]));
  const nameOf = (e, id) => e?.fields.find((f) => f.id === id)?.name;
  const tables = entities.map((e) => ({
    name: e.name, file: fileOf(e.name), how, description: e.description,
    fields: e.fields.map(({ id: _id, references, default: _value, ...f }) => ({ ...f, ...(references ? { ref: { table: byId.get(references.entity)?.name, field: nameOf(byId.get(references.entity), references.field) } } : {}) })),
    indexes: (e.indexes ?? []).map((x) => ({ ...x, fields: x.fields.map((id) => nameOf(e, id)) })),
  }));
  // The table may be defined in another way than SQL, so these are settled in readTables, with all tables at hand.
  for (const m of missing) { const f = tables.find((t) => t.name === m.table)?.fields.find((x) => x.name.toLowerCase() === m.field.toLowerCase()); if (f) f.ref ??= { table: m.to, field: m.toField }; }
  return { tables, messages: messages.filter((m) => !/which is not in this code, so it has no line/.test(m)) };
}

const creates = (name) => new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:[\\w"\`\\[\\]]+\\.)?["\`\\[]?${name.replace(/[^\w]/g, "\\$&")}["\`\\]]?[\\s(]`, "i");

function sqlFiles(files, notes) {
  // A "down" migration undoes the one before it, so reading it would remove tables again.
  const sql = files.filter((f) => extOf(f.path) === ".sql" && !/(^|[._/-])(down|rollback|undo|revert)([._/-]|$)/i.test(f.path));
  if (!sql.length) return [];
  const up = (text) => text.split(/^--\s*(?:\+goose\s+Down|migrate:down|\+migrate\s+Down|rollback\b).*$/im)[0];
  const { tables, messages } = fromSql(sql.map((f) => up(f.text)).join("\n;\n"), "SQL", (name) => { const re = creates(name); return (sql.find((f) => re.test(f.text)) ?? sql[0]).path; });
  notes.push(...messages.slice(0, 12), ...(messages.length > 12 ? [`${messages.length - 12} more remarks about the SQL files are not listed.`] : []));
  return tables;
}

/** CREATE TABLE inside a string of another language, as small apps with SQLite do. */
function sqlInCode(files, notes) {
  const parts = [];
  let skipped = 0;
  for (const f of files) {
    if (extOf(f.path) === ".sql" || !/create\s+table/i.test(f.text)) continue;
    // Undo what the host language adds: "a" + "b", \" and, in C#, "".
    for (const m of f.text.matchAll(/\b(create\s+table|alter\s+table)\s/gi)) {
      const line = f.text.slice(f.text.lastIndexOf("\n", m.index) + 1, m.index);
      if (/^\s*(\/\/|\/?\*|#|--)/.test(line)) continue;
      let code = f.text.slice(m.index, m.index + 20000).replace(/\\n/g, "\n").replace(/["'`]\s*\+?\s*\n\s*(?:\+\s*)?[fr]?["'`](?!["'`])/g, "\n").replace(/\\(["'`])/g, "$1");
      if (/^alter/i.test(m[1])) {
        code = /^alter\s+table\s+[\w.]+\s+add\s+(?:column\s+)?\w+\s+[\w() ]+/i.exec(code)?.[0];
        if (code) parts.push({ f, code });
        continue;
      }
      const head = /^create\s+table\s+(?:if\s+not\s+exists\s+)?["'`[\]\w.]+\s*\(/i.exec(code);
      const end = head ? closing(code, head[0].length - 1) : -1;
      if (end < 0) { skipped++; continue; }
      parts.push({ f, code: code.slice(0, end + 1).replace(/""/g, '"') });
    }
  }
  if (!parts.length) return [];
  const { tables, messages } = fromSql(parts.map((p) => p.code).join(";\n"), "SQL inside code", (name) => { const re = creates(name); return (parts.find((p) => re.test(p.code)) ?? parts[0]).f.path; });
  if (skipped) notes.push(`${plural(skipped, "CREATE TABLE")} inside code could not be read, for example because the name or columns are put together at run time.`);
  notes.push(...messages.filter((m) => /could not be read|has no columns/.test(m)).slice(0, 5));
  return tables;
}

// ------------------------------------------------------------------ schema files

function prisma(files) {
  const own = files.filter((f) => extOf(f.path) === ".prisma"), out = [];
  const blocks = own.flatMap((f) => [...f.code.matchAll(/^\s*(model|enum)\s+(\w+)\s*\{/gm)].map((m) => ({ f, kind: m[1], name: m[2], body: inside(f.code, m.index, "{")?.text ?? "" })));
  const models = new Set(blocks.filter((b) => b.kind === "model").map((b) => b.name));
  const enums = new Map(blocks.filter((b) => b.kind === "enum").map((b) => [b.name, b.body.split("\n").map((l) => l.trim().split(/\s/)[0]).filter((v) => v && !v.startsWith("@"))]));
  const names = (s) => /\[([^\]]*)\]/.exec(s)?.[1].split(",").map((x) => x.trim().replace(/\(.*/, "")).filter(Boolean) ?? [];
  for (const b of blocks.filter((x) => x.kind === "model")) {
    const t = { name: b.name, file: b.f.path, how: "Prisma schema", fields: [], indexes: [], also: [] };
    const refs = [];
    for (const line of b.body.split("\n").map((l) => l.trim()).filter(Boolean)) {
      const block = /^@@(\w+)\s*\((.*)\)/.exec(line);
      if (block) {
        const cols = names(block[2]);
        if (block[1] === "map") t.also.push(literal(block[2]) ?? "");
        if (block[1] === "id") for (const c of cols) { const x = t.fields.find((y) => y.name === c); if (x) x.pk = true; }
        if (block[1] === "unique" || block[1] === "index") t.indexes.push({ fields: cols, ...(block[1] === "unique" ? { unique: true } : {}) });
        continue;
      }
      const m = /^(\w+)\s+(\w+)(\[\])?(\?)?(.*)$/.exec(line);
      if (!m) continue;
      const [, name, type, many, optional, rest] = m;
      if (models.has(type)) {
        const rel = /@relation\s*\(/.exec(rest) && inside(rest, rest.indexOf("@relation"))?.text;
        const from = rel && names(/fields:\s*(\[[^\]]*\])/.exec(rel)?.[1] ?? ""), to = rel && names(/references:\s*(\[[^\]]*\])/.exec(rel)?.[1] ?? "");
        (from || []).forEach((c, i) => refs.push([c, { table: type, field: to[i] }]));
        continue;
      }
      const values = enums.get(type);
      t.fields.push({ name, type: (values ? `enum(${first(values.join(", "), 80)})` : type) + (many ?? ""), nullable: !!optional, ...(/@id\b/.test(rest) ? { pk: true } : {}), ...(/@unique\b/.test(rest) ? { unique: true } : {}) });
    }
    for (const [c, ref] of refs) { const x = t.fields.find((y) => y.name === c); if (x) x.ref = ref; }
    out.push(t);
  }
  return out;
}

function rails(files, notes) {
  const out = [];
  for (const f of files.filter((x) => /(^|\/)db\/(\w+_)?schema\.rb$/.test(x.path))) {
    for (const m of f.code.matchAll(/^\s*create_table\s+["':]([\w.]+)["']?(.*)\bdo\s*\|(\w+)\|([\s\S]*?)^\s*end\b/gm)) {
      const t = { name: m[1], file: f.path, how: "Rails schema", fields: [], indexes: [] };
      if (!/id:\s*false/.test(m[2])) t.fields.push({ name: "id", type: /id:\s*:(\w+)/.exec(m[2])?.[1] ?? "bigint", pk: true, nullable: false });
      for (const c of m[4].matchAll(/^\s*\w+\.(\w+)\s+(.+)$/gm)) {
        const cols = [...c[2].matchAll(/["']([\w]+)["']/g)].map((x) => x[1]);
        if (c[1] === "index") { const list = /^\[([^\]]*)\]/.exec(c[2]); t.indexes.push({ fields: list ? [...list[1].matchAll(/["'](\w+)["']/g)].map((x) => x[1]) : cols.slice(0, 1), ...(/unique:\s*true/.test(c[2]) && !/where:/.test(c[2]) ? { unique: true } : {}) }); continue; }
        if (!cols.length || c[1] === "check_constraint") continue;
        const limit = /limit:\s*(\d+)/.exec(c[2])?.[1];
        t.fields.push({ name: /^(references|belongs_to)$/.test(c[1]) ? `${cols[0]}_id` : cols[0], type: c[1] + (limit ? `(${limit})` : ""), nullable: !/null:\s*false/.test(c[2]) });
      }
      out.push(t);
    }
    for (const m of f.code.matchAll(/^\s*add_foreign_key\s+["'](\w+)["'],\s*["'](\w+)["'](.*)$/gm)) {
      const column = /column:\s*["':](\w+)/.exec(m[3])?.[1];
      const x = out.find((t) => t.name === m[1])?.fields.find((y) => (column ? y.name === column : loose(y.name) === loose(m[2].replace(/s$/, "")) + "id" || loose(y.name) === loose(m[2]) + "id"));
      if (x) x.ref = { table: m[2] };
    }
  }
  if (!out.length && files.some((f) => /(^|\/)db\/migrate\/.*\.rb$/.test(f.path))) notes.push("Rails migrations were found but no db/schema.rb. The scan reads only that file, so those tables are missing.");
  return out;
}

/** Diesel's generated schema.rs. */
function diesel(files) {
  return files.filter((f) => extOf(f.path) === ".rs" && f.code.includes("table!")).flatMap((f) => [...f.code.matchAll(/\btable!\s*\{/g)].flatMap((m) => {
    const body = inside(f.code, m.index, "{")?.text ?? "", head = /(?:\w+\.)?(\w+)\s*\(([^)]*)\)\s*\{/.exec(body);
    if (!head) return [];
    const keys = head[2].split(",").map((s) => s.trim());
    const fields = [...(inside(body, head.index, "{")?.text ?? "").matchAll(/^\s*(\w+)\s*->\s*(Nullable<)?([\w<>]+?)>?\s*,/gm)].map((c) => ({ name: c[1], type: c[3], nullable: !!c[2], ...(keys.includes(c[1]) ? { pk: true } : {}) }));
    return [{ name: head[1], file: f.path, how: "Diesel schema", fields, indexes: [] }];
  }));
}

// ------------------------------------------------------------------ migrations written as chains of calls

/** Column methods of Laravel's Blueprint and of Knex that do not name one plain column. */
const NOT_COLUMNS = new Set(["comment", "engine", "charset", "collation", "collate", "dropforeign", "dropindex", "dropunique", "dropprimary", "queryContext", "check", "timestamps", "softdeletes", "remembertoken", "primary", "unique", "index", "foreign", "fulltext", "dropcolumn", "dropcolumns", "renamecolumn", "droptimestamps", "dropsoftdeletes", "temporary"]);
const listOf = (s) => (s?.startsWith("[") ? splitTop(s.slice(1, -1)).map((x) => literal(x) ?? x) : s !== undefined && literal(s) !== undefined ? [literal(s)] : []);

/** One statement such as `$table->string('email', 100)->nullable()` applied to a table. */
function chainColumn(t, chain) {
  const [head, ...rest] = chain, kind = head.name.toLowerCase(), args = head.args ?? [];
  const has = (n) => rest.find((c) => c.name.toLowerCase() === n);
  const add = (name, type, more = {}) => { const old = t.fields.findIndex((f) => f.name === name), field = { name, type, nullable: !!has("nullable") && !/false/.test(has("nullable").args?.[0] ?? ""), ...(has("primary") ? { pk: true, nullable: false } : {}), ...(has("unique") ? { unique: true } : {}), ...more }; if (old >= 0) t.fields[old] = { ...field, ref: field.ref ?? t.fields[old].ref }; else t.fields.push(field); return field; };
  const target = () => { const on = has("on") ?? has("intable"), refs = has("references"), at = literal(refs?.args?.[0]); return on ? { table: literal(on.args[0]), field: at } : at?.includes(".") ? { table: at.split(".")[0], field: at.split(".")[1] } : null; };
  const name = literal(args[0]);
  if (kind === "timestamps") { for (const n of ["created_at", "updated_at"]) add(n, "timestamp", { nullable: true }); return; }
  if (kind === "softdeletes") { add(name ?? "deleted_at", "timestamp", { nullable: true }); return; }
  if (kind === "remembertoken") { add("remember_token", "string(100)", { nullable: true }); return; }
  if (kind === "dropcolumn" || kind === "dropcolumns") { const gone = args.flatMap(listOf); t.fields = t.fields.filter((f) => !gone.includes(f.name)); return; }
  if (kind === "renamecolumn") { const f = t.fields.find((x) => x.name === name); if (f) f.name = literal(args[1]) ?? f.name; return; }
  if (kind === "primary") { for (const c of listOf(args[0])) { const f = t.fields.find((x) => x.name === c); if (f) f.pk = true; } return; }
  if (kind === "unique" || kind === "index") { const cols = listOf(args[0]); if (cols.length === 1 && kind === "unique") { const f = t.fields.find((x) => x.name === cols[0]); if (f) f.unique = true; } else if (cols.length) t.indexes.push({ fields: cols, ...(kind === "unique" ? { unique: true } : {}) }); return; }
  if (kind === "foreign") { const f = t.fields.find((x) => x.name === listOf(args[0])[0]), ref = target(); if (f && ref) f.ref = ref; return; }
  if (NOT_COLUMNS.has(kind) || NOT_COLUMNS.has(head.name)) return;
  if (kind === "id" || (/^(big|small|medium|tiny)?increments$/.test(kind))) { add(name ?? "id", kind === "id" ? "bigint" : head.name, { pk: true, nullable: false }); return; }
  if (/morphs$/.test(kind) && name) { add(`${name}_type`, "string"); add(`${name}_id`, "bigint", { note: "Points at a row of the table that the type column names" }); return; }
  if (!name) return;
  const size = /^\d+$/.test(args[1] ?? "") ? `(${args.slice(1).filter((a) => /^\d+$/.test(a)).join(",")})` : kind.startsWith("enum") && args[1]?.startsWith("[") ? `(${first(listOf(args[1]).join(", "), 80)})` : "";
  const constrained = has("constrained");
  const guess = name.replace(/_(id|uuid|ulid)$/, "");
  const ref = constrained ? { table: literal(constrained.args?.[0]) ?? guess, field: literal(constrained.args?.[1]) } : target();
  add(name, kind === "specifictype" ? literal(args[1]) ?? "?" : kind === "foreignid" ? "bigint" : /^foreignu[ul]id$/.test(kind) ? kind.slice(7) : head.name + size, ref ? { ref } : {});
}

/** `create` and `table` blocks of Laravel's Schema and of Knex, in the order of the files. */
function migrations(files, how, filter, opener, statement) {
  const tables = new Map();
  for (const f of files.filter(filter)) {
    // What undoes the migration comes after what does it.
    const code = f.code.split(/function\s+down\s*\(|exports\.down\b|(?:const|let)\s+down\s*=/)[0];
    for (const m of code.matchAll(opener)) {
      const [, action, name] = m, args = inside(code, m.index);
      if (/^(drop|dropIfExists|dropTable|dropTableIfExists)$/.test(action)) { tables.delete(name); continue; }
      if (/^rename/.test(action)) { const t = tables.get(name), to = literal(splitTop(args?.text ?? "")[1]); if (t && to) { tables.delete(name); t.name = to; tables.set(to, t); } continue; }
      const body = args && inside(code, code.indexOf("{", args.start - 1) < args.end ? args.start : args.end, "{");
      if (!body || body.end > args.end) continue;
      let t = tables.get(name);
      if (!t) { if (!/^create/.test(action)) continue; tables.set(name, t = { name, file: f.path, how, fields: [], indexes: [] }); }
      for (const s of splitStatements(body.text)) { const at = statement.exec(s); if (at) { const chain = calls(s.slice(at[0].length)); if (chain[0]?.args) chainColumn(t, chain); } }
    }
  }
  return [...tables.values()];
}
/** Statements end with ; or, in JavaScript without semicolons, where a new line starts with a name. */
const splitStatements = (text) => splitTop(text, ";").flatMap((s) => s.split(/\n(?=\s*(?:\$?\w+)(?:\.|->)\w)/)).map((s) => s.trim());

const laravel = (files) => migrations(files, "Laravel migrations", (f) => extOf(f.path) === ".php" && f.code.includes("Schema::"), /\bSchema::(?:connection\([^)]*\)->)?(create|table|drop|dropIfExists|rename)\s*\(\s*["'](\w+)["']/g, /^\$\w+(?=->)/);
const knex = (files) => migrations(files, "Knex migrations", (f) => JS.has(extOf(f.path)) && /\.(createTable|createTableIfNotExists)\s*\(/.test(f.code) && !/sequelize|queryInterface/i.test(f.code), /\.(createTable|createTableIfNotExists|alterTable|table|dropTable|dropTableIfExists|renameTable)\s*\(\s*["'`](\w+)["'`]/g, /^\w+(?=\.)/);

// ------------------------------------------------------------------ classes

/** Python classes with their indented body: { f, name, bases, body }. */
function pyClasses(files) {
  const out = [];
  for (const f of files.filter((x) => extOf(x.path) === ".py")) {
    for (const m of f.code.matchAll(/^class\s+(\w+)\s*(?:\(([^)]*)\))?\s*:/gm)) {
      const from = m.index + m[0].length, rest = f.code.slice(from), end = /\n(?=[^\s)#\]}])/.exec(rest);
      out.push({ f, name: m[1], bases: splitTop(m[2] ?? ""), body: rest.slice(0, end ? end.index : undefined) });
    }
  }
  return out;
}
/** `name = Call(args)` lines directly in a class, not in its methods. */
function pyFields(body) {
  const indent = /\n([ \t]+)\S/.exec(body)?.[1];
  if (!indent) return [];
  const out = [];
  for (const m of body.matchAll(new RegExp(`\\n${indent}(\\w+)[ \\t]*(?::[ \\t]*([^=\\n]+?))?[ \\t]*(?:=[ \\t]*([\\w.]+)[ \\t]*(?:\\[[^\\]]*\\])?(\\()?|(?=\\n|$))`, "g"))) {
    const args = m[4] ? inside(body, m.index + m[0].length - 1)?.text : undefined;
    if (m[2] || m[3]) out.push({ name: m[1], hint: m[2]?.trim(), call: m[3], args: args === undefined ? null : splitTop(args) });
  }
  return out;
}
const kwarg = (args, name) => { const a = args?.find((x) => new RegExp(`^${name}\\s*=[^=]`).test(x)); return a?.slice(a.indexOf("=") + 1).trim(); };

function django(files, notes) {
  if (!files.some((f) => f.text.includes("django"))) return [];
  const classes = pyClasses(files.filter((f) => !/(^|\/)migrations\//.test(f.path))), byName = new Map(classes.map((c) => [c.name, c]));
  const isModel = (c, seen = new Set()) => !!c && !seen.has(c.name) && c.bases.some((b) => /^(models\.Model|AbstractUser|AbstractBaseUser|TimeStampedModel|MPTTModel)$/.test(b) || isModel(byName.get(b.split(".").pop()), seen.add(c.name)));
  const abstract = (c) => /\babstract\s*=\s*True/.test(c.body), proxy = (c) => /\bproxy\s*=\s*True/.test(c.body);
  const out = [];
  let many = 0;
  const own = (c, seen = new Set()) => {
    if (!c || seen.has(c.name)) return [];
    seen.add(c.name);
    const inherited = c.bases.map((b) => byName.get(b.split(".").pop())).filter((b) => b && abstract(b)).flatMap((b) => own(b, seen));
    return [...inherited, ...pyFields(c.body).filter((x) => x.args && /(^|\.)(\w+Field|ForeignKey|\w*Key)$/.test(x.call))];
  };
  for (const c of classes) {
    if (!isModel(c) || abstract(c) || proxy(c)) continue;
    const t = { name: c.name, file: c.f.path, how: "Django models", fields: [], indexes: [], also: [/\bdb_table\s*=\s*["']([^"']+)/.exec(c.body)?.[1] ?? ""] };
    for (const x of own(c)) {
      const kind = x.call.split(".").pop(), to = x.args[0]?.replace(/^to\s*=\s*/, "");
      if (kind === "ManyToManyField") { many++; continue; }
      const f = { name: x.name, type: kind.replace(/Field$/, ""), nullable: kwarg(x.args, "null") === "True" };
      const max = kwarg(x.args, "max_length"), digits = kwarg(x.args, "max_digits");
      if (/^\d+$/.test(max ?? "")) f.type += `(${max})`;
      if (digits) f.type += `(${digits},${kwarg(x.args, "decimal_places") ?? 0})`;
      if (kwarg(x.args, "primary_key") === "True") f.pk = true;
      if (kwarg(x.args, "unique") === "True" || kind === "OneToOneField") f.unique = true;
      if (/^(ForeignKey|OneToOneField|ParentalKey|TreeForeignKey)$/.test(kind) && to) {
        f.type = kind.replace(/Field$/, "");
        const name = literal(to) ?? to;
        f.ref = { table: name === "self" ? c.name : /AUTH_USER_MODEL|get_user_model/.test(name) ? "User" : name.split(".").pop() };
      }
      t.fields = t.fields.filter((y) => y.name !== f.name);
      t.fields.push(f);
    }
    if (!t.fields.some((f) => f.pk)) t.fields.unshift({ name: "id", type: "Auto", pk: true, nullable: false, note: "Django adds this column by itself" });
    const outside = c.bases.filter((b) => !byName.has(b.split(".").pop()) && b !== "models.Model");
    if (outside.length) t.description = `Also has the columns of ${outside.join(", ")}, which are not in this code.`;
    out.push(t);
  }
  if (many) notes.push(`${plural(many, "ManyToManyField")} in Django models: Django makes a separate table for each, and those are not drawn.`);
  return out;
}

const pyType = (hint) => { let s = hint, nullable = false; const strip = () => { const m = /^(?:Mapped|Optional|WriteOnlyMapped)\[([\s\S]*)\]$/.exec(s); if (m) { if (s.startsWith("Optional")) nullable = true; s = m[1].trim(); return true; } if (/\|\s*None\b/.test(s)) { nullable = true; s = s.replace(/\s*\|\s*None\b/, ""); return true; } return false; }; while (strip()); return { type: s.replace(/["']/g, ""), nullable }; };

function sqlalchemy(files) {
  const out = [];
  /** Column(...) arguments: an optional name, a type, constraints and options. */
  const column = (name, args, hint) => {
    const plain = args.filter((a) => !/^\w+\s*=[^=]/.test(a)), named = literal(plain[0]);
    const fk = args.map((a) => /ForeignKey\(\s*["']([\w.]+)["']/.exec(a)?.[1]).find(Boolean)?.split(".");
    const type = plain.slice(named === undefined ? 0 : 1).find((a) => !/^(ForeignKey|Sequence|Identity|Computed|CheckConstraint)\b/.test(a));
    const h = hint ? pyType(hint) : null, pk = kwarg(args, "primary_key") === "True";
    const nullable = kwarg(args, "nullable");
    return { name: named ?? name, type: (type ?? h?.type ?? "?").replace(/^(sa|db|sqlalchemy|types)\./, "").replace(/\(\)$/, "").replace(/(\w+)\(length=(\d+)\)/, "$1($2)"), nullable: !pk && (nullable ? nullable === "True" : h ? h.nullable : true), ...(pk ? { pk } : {}), ...(kwarg(args, "unique") === "True" ? { unique: true } : {}), ...(fk ? { ref: { table: fk.at(-2) ?? fk[0], field: fk.length > 1 ? fk.at(-1) : undefined } } : {}) };
  };
  const relevant = files.filter((f) => extOf(f.path) === ".py" && /sqlalchemy|sqlmodel|\bdb\.Model\b/i.test(f.text) && !/(^|\/)(alembic|migrations)\//.test(f.path));
  const classes = pyClasses(relevant), byName = new Map(classes.map((c) => [c.name, c]));
  const fieldsOf = (c, seen = new Set()) => (!c || seen.has(c.name) ? [] : [...c.bases.flatMap((b) => fieldsOf(byName.get(b.split(".").pop()), seen.add(c.name))), ...pyFields(c.body)]);
  for (const c of classes) {
    const flask = c.bases.some((b) => /(^|\.)db\.Model$/.test(b)), model = c.bases.some((b) => /^table\s*=\s*True$/.test(b));
    const name = /\n\s+__tablename__\s*(?::[^=]+)?=\s*["']([^"']+)/.exec(c.body)?.[1];
    if (!name && !flask && !model) continue;
    const fields = fieldsOf(c).flatMap((x) => {
      if (/(^|\.)(Column|mapped_column)$/.test(x.call ?? "")) return [column(x.name, x.args ?? [], x.hint)];
      if (x.hint && !x.call && /^Mapped\[/.test(x.hint) && !/^Mapped\[["']?(List|list|Set|set|\w+["']?\]$)/.test(x.hint)) return [column(x.name, [], x.hint)];
      if (x.hint && /^Mapped\[(Optional\[)?(int|str|float|bool|bytes|date|datetime|Decimal|UUID|uuid\.UUID)\b/.test(x.hint) && !x.call) return [column(x.name, [], x.hint)];
      if (model && x.hint && x.name !== "model_config" && !/Relationship$/.test(x.call ?? "")) { const h = pyType(x.hint), fk = literal(kwarg(x.args, "foreign_key"))?.split("."); const pk = kwarg(x.args, "primary_key") === "True"; return [{ name: x.name, type: h.type, nullable: h.nullable && !pk, ...(pk ? { pk } : {}), ...(kwarg(x.args, "unique") === "True" ? { unique: true } : {}), ...(fk ? { ref: { table: fk[0], field: fk[1] } } : {}) }]; }
      return [];
    });
    if (fields.length) out.push({ name: name ?? c.name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase(), file: c.f.path, how: model ? "SQLModel classes" : "SQLAlchemy models", fields: [...new Map(fields.map((f) => [f.name, f])).values()], indexes: [], also: [c.name] });
  }
  for (const f of relevant) for (const m of f.code.matchAll(/(?:^|[=\s.(])Table\s*\(\s*["'](\w+)["']/g)) {
    const args = splitTop(inside(f.code, m.index)?.text ?? "").slice(2);
    const fields = args.filter((a) => /^(\w+\.)?Column\s*\(/.test(a)).map((a) => column("?", splitTop(inside(a, 0)?.text ?? "")));
    if (fields.length) out.push({ name: m[1], file: f.path, how: "SQLAlchemy tables", fields, indexes: [] });
  }
  return out;
}

/** Bodies of `class X` in C#, Java, Kotlin and TypeScript, with the annotations before them. */
function braceClasses(files, exts) {
  return files.filter((f) => exts.includes(extOf(f.path))).flatMap((f) => [...f.code.matchAll(/\b(?:class|record)\s+(\w+)(?:<[^>{]*>)?([^{;()]*)\{/g)].map((m) => {
    const before = f.code.slice(Math.max(0, m.index - 600), m.index);
    return { f, name: m[1], bases: m[2], head: before.slice(Math.max(before.lastIndexOf("}"), before.lastIndexOf(";")) + 1), body: inside(f.code, m.index + m[0].length - 1, "{")?.text ?? "" };
  }));
}

function efCore(files, notes) {
  const sets = new Map();
  for (const f of files) if (extOf(f.path) === ".cs") for (const m of f.code.matchAll(/\bDbSet<\s*([\w.]+)\s*>\s+(\w+)/g)) sets.set(m[1].split(".").pop(), m[2]);
  if (!sets.size) return [];
  const classes = braceClasses(files, [".cs"]), byName = new Map(classes.map((c) => [c.name, c])), out = [];
  for (const [entity, set] of sets) {
    const c = byName.get(entity);
    if (!c) { notes.push(`DbSet ${set}: the class ${entity} is not in this code, so the table is missing.`); continue; }
    const props = [];
    const collect = (k, seen = new Set()) => { if (!k || seen.has(k.name)) return; seen.add(k.name); for (const b of k.bases.replace(/^\s*:/, "").split(",")) collect(byName.get(b.trim().replace(/<.*/, "")), seen); for (const m of k.body.matchAll(/((?:\[[^\]]*\]\s*)*)public\s+(?:required\s+|virtual\s+|override\s+)*([\w.<>[\],]+)(\?)?\s+(\w+)\s*\{\s*get\b/g)) props.push({ marks: m[1], type: m[2], optional: !!m[3], name: m[4] }); };
    collect(c);
    const navs = new Map(props.filter((p) => sets.has(p.type) || byName.get(p.type)?.body.includes("get;")).map((p) => [p.name, p]));
    const t = { name: /\[Table\("([^"]+)"/.exec(c.head)?.[1] ?? set, file: c.f.path, how: "EF Core classes", fields: [], indexes: [], also: [entity] };
    for (const p of props) {
      if (navs.has(p.name) || /NotMapped/.test(p.marks) || /^(ICollection|IList|List|IEnumerable|HashSet|ISet|IReadOnlyCollection|Collection)</.test(p.type)) continue;
      const nav = [...navs.values()].find((n) => p.name === `${n.name}Id` || new RegExp(`\\[ForeignKey\\((?:"${n.name}"|nameof\\(${n.name}\\))`).test(p.marks));
      const target = nav?.type ?? (p.name.endsWith("Id") && sets.has(p.name.slice(0, -2)) ? p.name.slice(0, -2) : null);
      const max = /(?:MaxLength|StringLength)\((\d+)/.exec(p.marks)?.[1];
      const pk = /\[Key\]/.test(p.marks) || p.name === "Id" || p.name === `${entity}Id`;
      t.fields.push({ name: p.name, type: p.type + (max ? `(${max})` : ""), nullable: p.optional && !pk, ...(pk ? { pk } : {}), ...(target ? { ref: { table: target } } : {}) });
    }
    if (t.fields.length) out.push(t);
  }
  if (files.some((f) => extOf(f.path) === ".cs" && /\bmodelBuilder\b|IEntityTypeConfiguration/i.test(f.text))) notes.push("EF Core tables come from the classes. Settings made in OnModelCreating, such as other names, keys and indexes, were not read.");
  return out;
}

function typeorm(files) {
  const out = [];
  for (const c of braceClasses(files.filter((f) => /@Entity\b/.test(f.text) && JS.has(extOf(f.path))), [...JS])) {
    const entity = /@Entity\s*\(([^)]*)\)/.exec(c.head);
    if (!entity) continue;
    const named = (s) => literal(s) ?? literal(pairs((s ?? "").trim().replace(/^\{|\}$/g, "")).get("name"));
    const t = { name: named(entity[1]) ?? c.name, file: c.f.path, how: "TypeORM entities", fields: [], indexes: [], also: [c.name] };
    let marks = [];
    for (let i = 0; i < c.body.length; ) {
      const rest = c.body.slice(i), at = /^\s*@(\w+)\s*(\()?/.exec(rest);
      if (at) { const args = at[2] ? inside(c.body, i + at[0].length - 1) : null; marks.push({ name: at[1], args: args ? splitTop(args.text) : [] }); i = args ? args.end + 1 : i + at[0].length; continue; }
      const prop = /^\s*(?:(?:public|private|protected|readonly|declare)\s+)*(\w+)\s*([?!])?\s*:\s*([^;=\n]+)/.exec(rest);
      if (prop && marks.length) {
        const mark = (re) => marks.find((m) => re.test(m.name)), col = mark(/^(?!Join).*Column$/), rel = mark(/^(ManyToOne|OneToOne)$/), join = mark(/^JoinColumn$/);
        const opts = pairs((col ?? rel)?.args.find((a) => a.startsWith("{"))?.slice(1, -1) ?? "");
        const type = literal(col?.args[0]) ?? literal(opts.get("type")) ?? prop[3].replace(/\s*\|\s*(null|undefined)/g, "").trim();
        const common = { nullable: opts.get("nullable") === "true", ...(opts.get("unique") === "true" ? { unique: true } : {}) };
        if (/^Primary/.test(col?.name ?? "")) t.fields.push({ name: literal(opts.get("name")) ?? prop[1], type, pk: true, nullable: false });
        else if (col) t.fields.push({ name: literal(opts.get("name")) ?? prop[1], type: type + (/^\d+$/.test(opts.get("length") ?? "") ? `(${opts.get("length")})` : ""), ...common });
        else if (rel && (rel.name === "ManyToOne" || join)) {
          const name = named(join?.args[0]) ?? `${prop[1]}Id`, target = /=>\s*(\w+)/.exec(rel.args[0])?.[1] ?? literal(rel.args[0]), have = t.fields.find((f) => f.name === name);
          if (have) have.ref = { table: target }; else t.fields.push({ name, type: "", ...common, nullable: opts.get("nullable") !== "false", ...(rel.name === "OneToOne" ? { unique: true } : {}), ref: { table: target } });
        }
      }
      if (prop) marks = [];
      // Step over a method or an initial value as a whole.
      const next = /[;{\n]/.exec(rest.slice(prop?.[0].length ?? 0));
      if (!next) break;
      i += (prop?.[0].length ?? 0) + next.index;
      if (c.body[i] === "{") { const end = closing(c.body, i); marks = []; i = end < 0 ? c.body.length : end; }
      i++;
    }
    if (t.fields.length) out.push(t);
  }
  return out;
}

function drizzle(files) {
  const out = [];
  for (const f of files.filter((x) => JS.has(extOf(x.path)) && /drizzle-orm/.test(x.text))) {
    for (const m of f.code.matchAll(/\b(\w+)\s*=\s*(?:\w+\.)?(?:pgTable|mysqlTable|sqliteTable|table|createTable)\s*\(\s*["'`](\w+)["'`]/g)) {
      const args = splitTop(inside(f.code, m.index + m[1].length)?.text ?? ""), body = args[1]?.startsWith("{") ? args[1].slice(1, -1) : "";
      const t = { name: m[2], file: f.path, how: "Drizzle schema", fields: [], indexes: [], also: [m[1]] };
      for (const [key, value] of pairs(body)) {
        const chain = calls(value), head = chain[0];
        if (!head?.args) continue;
        const has = (n) => chain.find((c) => c.name === n), ref = /=>\s*(\w+)\.(\w+)/.exec(has("references")?.args?.[0] ?? "");
        const size = /(?:length|precision):\s*(\d+)/.exec(head.args.join(","))?.[1];
        t.fields.push({ name: literal(head.args[0]) ?? key, key, type: head.name + (size ? `(${size})` : ""), nullable: !has("notNull") && !has("primaryKey"), ...(has("primaryKey") ? { pk: true } : {}), ...(has("unique") ? { unique: true } : {}), ...(ref ? { ref: { table: ref[1], key: ref[2] } } : {}) });
      }
      if (t.fields.length) out.push(t);
    }
  }
  return out;
}

/** Mongoose schemas and Sequelize models: an object with one key per field. */
function objectModels(files) {
  const out = [];
  const add = (f, name, how, body, also = []) => {
    const mongo = how.startsWith("Mongoose");
    const fields = [...pairs(body)].map(([key, v]) => {
      const list = v.startsWith("["), o = v.startsWith("{") || (list && v[1] === "{") ? pairs(v.replace(/^\[?\s*\{|\}\s*\]?$/g, "")) : null;
      const raw = o ? o.get("type") ?? "object" : v.replace(/^\[|\]$/g, ""), ref = literal(o?.get("ref")) ?? /model:\s*["']?(\w+)/.exec(o?.get("references") ?? "")?.[1];
      const pk = o?.get("primaryKey") === "true";
      const type = first(raw.replace(/^(?:mongoose\.)?(?:Schema\.)?(?:Types\.)?|^(?:DataTypes|Sequelize|DataType)\./g, "").replace(/^(DataTypes|Sequelize)\./, ""), 40);
      return { name: key, type: type + (list ? "[]" : ""), nullable: !pk && (mongo ? !/^(true|\[\s*true)/.test(o?.get("required") ?? "") : o?.get("allowNull") !== "false"), ...(pk ? { pk } : {}), ...(o?.get("unique") === "true" ? { unique: true } : {}), ...(ref ? { ref: { table: ref } } : {}) };
    });
    if (!fields.length) return;
    if (!fields.some((x) => x.pk)) fields.unshift(mongo ? { name: "_id", type: "ObjectId", pk: true, nullable: false, note: "MongoDB adds this by itself" } : { name: "id", type: "INTEGER", pk: true, nullable: false, note: "Sequelize adds this by itself" });
    out.push({ name, file: f.path, how, fields, indexes: [], also });
  };
  for (const f of files.filter((x) => JS.has(extOf(x.path)))) {
    if (/mongoose/.test(f.text)) for (const m of f.code.matchAll(/\b(\w+)\s*(?::[^=\n]+)?=\s*new\s+(?:mongoose\.)?Schema\s*(?:<[^(]*>)?\s*\(\s*\{/g)) {
      const model = new RegExp(`\\bmodel\\s*(?:<[^(]*>)?\\(\\s*["'\`](\\w+)["'\`]\\s*,\\s*${m[1]}\\b`).exec(f.code)?.[1];
      if (model) add(f, model, "Mongoose schemas", inside(f.code, m.index, "{")?.text ?? "", [m[1]]);
    }
    if (/sequelize/i.test(f.text)) for (const m of f.code.matchAll(/\b\w*equelize\.define\s*(?:<[^(]*>)?\(\s*["'`](\w+)["'`]\s*,\s*\{|\b(\w+)\.init\s*\(\s*\{/g)) add(f, m[1] ?? m[2], "Sequelize models", inside(f.code, m.index + m[0].length - 1, "{")?.text ?? "");
  }
  return out;
}

function jpa(files) {
  const out = [];
  for (const c of braceClasses(files.filter((f) => /@Entity\b/.test(f.text)), [".java"])) {
    if (!/@Entity\b/.test(c.head)) continue;
    const t = { name: /@Table\s*\([^)]*name\s*=\s*"([^"]+)"/.exec(c.head)?.[1] ?? c.name, file: c.f.path, how: "JPA entities", fields: [], indexes: [], also: [c.name] };
    for (const m of c.body.matchAll(/((?:@\w+(?:\((?:[^()]|\([^()]*\))*\))?\s*)*)(?:private|protected|public)\s+(?!static)(?:final\s+)?([\w.<>[\], ]+?)\s+(\w+)\s*(?:=[^;]*)?;/g)) {
      if (/@(Transient|OneToMany|ManyToMany|ElementCollection)\b/.test(m[1])) continue;
      const rel = /@(ManyToOne|OneToOne)\b/.exec(m[1]), pk = /@(Id|EmbeddedId)\b/.test(m[1]), name = /@(?:Join)?Column\s*\([^)]*name\s*=\s*"([^"]+)"/.exec(m[1])?.[1];
      if (rel && /mappedBy/.test(m[1])) continue;
      const len = /length\s*=\s*(\d+)/.exec(m[1])?.[1];
      t.fields.push({ name: name ?? (rel ? `${m[3]}_id` : m[3]), type: rel ? "" : m[2] + (len ? `(${len})` : ""), nullable: !pk && !/nullable\s*=\s*false|@NotNull|optional\s*=\s*false/.test(m[1]), ...(pk ? { pk } : {}), ...(/unique\s*=\s*true/.test(m[1]) ? { unique: true } : {}), ...(rel ? { ref: { table: m[2] } } : {}) });
    }
    if (t.fields.length) out.push(t);
  }
  return out;
}

/** Tables in which tools keep track of their own work. They are not part of a design. */
const BOOKKEEPING = new Set(["migrations", "django_migrations", "_prisma_migrations", "knex_migrations", "knex_migrations_lock", "schema_migrations", "ar_internal_metadata", "alembic_version", "__efmigrationshistory", "__efmigrationslock", "__drizzle_migrations", "flyway_schema_history", "sequelizemeta", "_sqlx_migrations", "__diesel_schema_migrations", "goose_db_version"]);
export const SQLITE = "SQLite database";

/** Tables of one SQLite file, from the definitions the service read out of it. */
function sqliteTables(db) {
  // A virtual table (full-text search) comes with helper tables that nobody designed.
  const virtual = db.sql.map((s) => /^\s*create\s+virtual\s+table\s+(?:if\s+not\s+exists\s+)?["`[]?(\w+)/i.exec(s)?.[1]).filter(Boolean);
  return fromSql(db.sql.join("\n;\n"), SQLITE, () => db.path).tables.filter((t) => !BOOKKEEPING.has(t.name.toLowerCase()) && !virtual.some((v) => t.name === v || t.name.startsWith(`${v}_`)));
}

const READERS = [prisma, rails, diesel, drizzle, sqlFiles, laravel, knex, django, sqlalchemy, efCore, typeorm, jpa, objectModels, sqlInCode];

/** Ways to define tables that no reader above understands. Finding one is worth saying. */
const UNREAD = [
  ["GORM models (Go)", ".go", /gorm:"/], ["Exposed tables (Kotlin)", ".kt", /org\.jetbrains\.exposed/], ["Ecto schemas (Elixir)", ".ex", /use Ecto\.Schema/], ["Room entities (Kotlin)", ".kt", /androidx\.room/],
  ["JPA entities in Kotlin", ".kt", /@Entity\b/], ["Doctrine entities (PHP)", ".php", /Doctrine\\ORM\\Mapping/], ["SeaORM entities (Rust)", ".rs", /DeriveEntityModel/], ["Drift tables (Dart)", ".dart", /package:drift\//],
];

/**
 * All tables of the code, with their references settled.
 *
 * A SQLite file comes last. The code says how a table should be, and a database
 * on one computer can be older than that or hold leftovers. So when the code
 * defines most of its tables, the others are only named in the notes. When it
 * does not, the database is the better source and its tables are drawn. A
 * database that shares no table with the code is something else, such as a file
 * with reference data, and is only named.
 * @param {{ path: string, text: string, code: string }[]} files  text as written, and `code` without comments
 * @param {{ path: string, sql: string[] | null, behind: boolean }[]} databases  SQLite files
 * @returns `databases` has, for each file that was read completely, its path and all its table names
 */
export function readTables(files, databases = []) {
  const notes = [], tables = [], byLoose = new Map();
  let twice = 0;
  for (const read of READERS) {
    const batch = new Map();
    for (const t of read(files, notes)) {
      if (!t.name || !t.fields.length) continue;
      const key = loose(t.name), own = [t.name, ...(t.also ?? [])].filter(Boolean).map(loose);
      if (own.some((k) => byLoose.has(k)) || batch.has(t.name)) { twice++; continue; }
      batch.set(t.name, [t, key, own]);
    }
    // Names within one reader are taken as they are: "user" and "users" may both exist there.
    for (const [t, , own] of batch.values()) { tables.push(t); for (const k of own) if (!byLoose.has(k)) byLoose.set(k, t); }
  }
  const complete = [], fromCode = tables.length;
  for (const db of databases) {
    if (!db.sql) { notes.push(`${db.path} could not be read as a SQLite database.`); continue; }
    if (db.behind) notes.push(`${db.path} has changes that SQLite has not written into the file yet. Its newest tables can be missing. Close the program that uses it and scan again.`);
    const own = sqliteTables(db), extra = own.filter((t) => !byLoose.has(loose(t.name)));
    if (!db.behind) complete.push({ path: db.path, tables: own.map((t) => t.name) });
    if (fromCode && extra.length && extra.length === own.length) { notes.push(`${db.path} has no table in common with the code, so it looks like a separate database. Not drawn: ${extra.slice(0, 8).map((t) => t.name).join(", ")}${extra.length > 8 ? " and more" : ""}.`); continue; }
    if (extra.length && extra.length < own.length / 2) { notes.push(`${db.path} also has ${plural(extra.length, "table")} that the code does not define: ${extra.slice(0, 8).map((t) => t.name).join(", ")}${extra.length > 8 ? " and more" : ""}. Not drawn, because they may be left over.`); continue; }
    for (const t of extra) { tables.push(t); byLoose.set(loose(t.name), t); }
  }
  if (twice) notes.push(`${plural(twice, "table")} ${twice === 1 ? "is" : "are"} defined in more than one place. The schema that says most was used.`);
  for (const [what, ext, re] of UNREAD) { const n = files.filter((f) => extOf(f.path) === ext && re.test(f.text)).length; if (n) notes.push(`${what} were found in ${plural(n, "file")}, and the scan cannot read those.`); }

  const exact = new Map(tables.flatMap((t) => [t.name, ...(t.also ?? [])].filter(Boolean).map((n) => [n, t])));
  let lost = 0;
  for (const t of tables) {
    for (const f of t.fields) {
      if (f.ref) {
        const target = exact.get(f.ref.table) ?? byLoose.get(loose(f.ref.table ?? ""));
        const field = target && (target.fields.find((x) => (f.ref.key ? x.key === f.ref.key : x.name === f.ref.field)) ?? target.fields.find((x) => x.pk));
        if (!target) { f.note = [f.note, `Points at ${f.ref.table}, which the scan did not find`].filter(Boolean).join(". "); lost++; delete f.ref; }
        else { f.ref = { table: target.name, field: field?.name }; if (!f.type && field) f.type = field.type; }
      }
      if (!f.type) delete f.type;
    }
    for (const f of t.fields) delete f.key;
    t.indexes = t.indexes.filter((x) => x.fields.length && x.fields.every((n) => t.fields.some((f) => f.name === n)));
    delete t.also;
  }
  // Several tools can build one database. A change to a table that another reader found is not lost for want of the table.
  const changed = (n) => { const name = /^Changes to (.+) were skipped, because/.exec(n)?.[1]; return name && byLoose.has(loose(name)) ? name : null; };
  const mixed = notes.map(changed).filter(Boolean);
  if (mixed.length) notes.splice(0, notes.length, ...notes.filter((n) => !changed(n)), `${mixed.join(", ")}: built in more than one way, and the scan did not put all changes together. Columns can be missing or old.`);
  if (lost) notes.push(`${plural(lost, "column")} ${lost === 1 ? "points" : "point"} at a table that the scan did not find. The column's note says which.`);
  return { tables, notes, databases: complete, engine: engineOf(files) ?? (tables.some((t) => t.how === SQLITE) ? "SQLite" : null) };
}

/** The kind of database, when a schema file says it. */
function engineOf(files) {
  for (const f of files) if (extOf(f.path) === ".prisma") { const p = /provider\s*=\s*"(postgresql|mysql|sqlite|sqlserver|mongodb|cockroachdb)"/.exec(f.code)?.[1]; if (p) return { postgresql: "PostgreSQL", mysql: "MySQL", sqlite: "SQLite", sqlserver: "SQL Server", mongodb: "MongoDB", cockroachdb: "CockroachDB" }[p]; }
  return null;
}


