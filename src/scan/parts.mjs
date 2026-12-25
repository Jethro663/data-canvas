/**
 * Cuts a codebase into the parts of a system diagram and finds what connects
 * them.
 *
 * A part is a folder (or, in a small project, a file). A file belongs to the
 * part with the longest matching path, so "src" can stand beside "src/api" and
 * hold only the rest. That one rule, `partOf`, is also what the drift check
 * uses to compare a board with the code later.
 *
 * Connections and how sure they are:
 *   imports   a file in one part imports a file in another: a solid line
 *   uses      a file imports a known package for a database, queue or outside
 *             service (LIBRARIES): a solid line to that thing
 *   HTTP      a page mentions an address that another part answers: a dashed
 *             line, because it is only matching text
 */
import rules from "../../server/code-rules.json" with { type: "json" };
import { baseOf, dirOf, extOf } from "./text.mjs";
import { plainPath } from "./routes.mjs";

const LANGUAGES = {
  ".js": "JavaScript", ".mjs": "JavaScript", ".cjs": "JavaScript", ".jsx": "JavaScript", ".ts": "TypeScript", ".mts": "TypeScript", ".cts": "TypeScript", ".tsx": "TypeScript",
  ".vue": "Vue", ".svelte": "Svelte", ".rs": "Rust", ".py": "Python", ".go": "Go", ".php": "PHP", ".rb": "Ruby", ".java": "Java", ".kt": "Kotlin", ".cs": "C#", ".swift": "Swift", ".scala": "Scala", ".dart": "Dart",
  ".c": "C", ".h": "C", ".cc": "C++", ".cpp": "C++", ".hpp": "C++",
};
export const isProgram = (path) => extOf(path) in LANGUAGES;

/** Aim for this many parts, and never draw more than the second number. */
const ENOUGH = 9, MAX_PARTS = 14;
/** A small project in one folder is drawn file by file, up to this many files. */
const FEW_FILES = 12;
/** More lines than this make a drawing unreadable; the weakest imports are left out first. */
const MAX_LINES = 32;

/** Packages that stand for something outside the code: [pattern on the imported name, kind on the board, label]. */
const LIBRARIES = [
  [/^(pg|postgres|pg-promise|psycopg2?|asyncpg|Npgsql.*|github\.com\/(lib\/pq|jackc\/pgx.*)|tokio_postgres|org\.postgresql.*)$/, "database", "PostgreSQL"],
  [/^(mysql2?(\/promise)?|mariadb|pymysql|MySQLdb|mysql\.connector|MySqlConnector|MySql\.Data.*|github\.com\/go-sql-driver\/mysql)$/, "database", "MySQL"],
  [/^(sqlite3?|better-sqlite3|node:sqlite|bun:sqlite|aiosqlite|Microsoft\.Data\.Sqlite|System\.Data\.SQLite|rusqlite.*|github\.com\/mattn\/go-sqlite3|modernc\.org\/sqlite)$/, "database", "SQLite"],
  [/^(mssql|pyodbc|Microsoft\.Data\.SqlClient|System\.Data\.SqlClient)$/, "database", "SQL Server"],
  [/^(mongodb|mongoose|pymongo|motor(\..*)?|MongoDB\.Driver.*|go\.mongodb\.org\/.*)$/, "database", "MongoDB"],
  [/^(@prisma\/client|typeorm|sequelize|drizzle-orm(\/.*)?|knex|kysely|sqlalchemy(\..*)?|sqlmodel|django\.db(\..*)?|flask_sqlalchemy|peewee|Microsoft\.EntityFrameworkCore.*|Illuminate\\(Database|Support\\Facades\\DB).*|gorm\.io\/.*|database\/sql|sqlx(::.*)?|diesel(::.*)?|(jakarta|javax)\.persistence.*|org\.springframework\.data.*|Dapper)$/, "database", null],
  [/^(redis|ioredis|@redis\/client|@upstash\/redis|StackExchange\.Redis|aioredis|github\.com\/(redis|go-redis)\/.*)$/, "storage", "Redis"],
  [/^(bull|bullmq|bee-queue|agenda|pg-boss|celery(\..*)?|rq|dramatiq|Hangfire.*)$/, "queue", "Job queue"],
  [/^(amqplib|pika|aio_pika|RabbitMQ\.Client.*|MassTransit.*)$/, "queue", "RabbitMQ"],
  [/^(kafkajs|kafka|confluent_kafka|Confluent\.Kafka.*|github\.com\/segmentio\/kafka-go)$/, "queue", "Kafka"],
  [/^(@aws-sdk\/client-s3|minio)$/, "storage", "S3 storage"],
  [/^(@aws-sdk\/.*|aws-sdk|boto3|botocore.*|Amazon\..*)$/, "external", "AWS"],
  [/^(@google-cloud\/.*|google\.cloud(\..*)?|googleapis)$/, "external", "Google Cloud"],
  [/^(@azure\/.*|azure(\..*)?|Azure\..*)$/, "external", "Azure"],
  [/^(firebase(\/.*)?|firebase-admin(\/.*)?|firebase_admin|package:firebase.*|package:cloud_firestore.*)$/, "external", "Firebase"],
  [/^(@supabase\/.*|supabase)$/, "external", "Supabase"],
  [/^(stripe|@stripe\/.*|Stripe(\..*)?|github\.com\/stripe\/.*)$/, "external", "Stripe"],
  [/^(openai|OpenAI(\..*)?)$/, "external", "OpenAI"],
  [/^(@anthropic-ai\/.*|anthropic|Anthropic(\..*)?)$/, "external", "Anthropic"],
  [/^(nodemailer|resend|@sendgrid\/.*|sendgrid(\..*)?|mailgun.*|postmark|smtplib|MailKit.*|System\.Net\.Mail|Illuminate\\Support\\Facades\\Mail)$/, "external", "Email"],
  [/^(twilio(\..*)?|Twilio(\..*)?)$/, "external", "Twilio"],
  [/^(@elastic\/elasticsearch|elasticsearch(\..*)?|meilisearch|algoliasearch.*)$/, "external", "Search service"],
];

const importRules = new Map(Object.entries(rules.imports).flatMap(([exts, list]) => exts.split(" ").map((e) => [e, list.map((r) => new RegExp(r.re, `gm${r.i ? "i" : ""}`))])));
importRules.set(".cs", [/^\s*(?:global\s+)?using\s+(?:static\s+)?([\w.]+)\s*;/gm]);
importRules.set(".svelte", importRules.get(".js"));

/** Names that a file imports, as written. */
function packagesOf(f) {
  const out = new Set();
  for (const re of importRules.get(extOf(f.path)) ?? []) for (const m of f.code.matchAll(re)) out.add(m[1].trim().replace(/::\{.*$/, "").replace(/;$/, ""));
  return [...out];
}

/** The part a file belongs to: the longest path that holds it. "" holds everything. */
export function partOf(paths, file) {
  let best = null;
  for (const p of paths) if ((p === "" || file === p || file.startsWith(`${p}/`)) && (best === null || p.length > best.length)) best = p;
  return best;
}

/** Choose the parts: split the biggest folder again and again, until there are enough to say something. */
function choose(files) {
  const total = files.reduce((n, f) => n + f.lines, 0);
  /** A folder that holds only one folder is that folder. */
  const narrow = (dir) => {
    for (;;) {
      const under = files.filter((f) => dir === "" || f.path.startsWith(`${dir}/`));
      const next = new Set(under.map((f) => { const rest = f.path.slice(dir ? dir.length + 1 : 0); return rest.includes("/") ? rest.slice(0, rest.indexOf("/")) : null; }));
      if (next.size !== 1 || next.has(null)) return dir;
      dir = dir ? `${dir}/${[...next][0]}` : [...next][0];
    }
  };
  let parts = [narrow("")];
  const done = new Set();
  for (;;) {
    const sizes = new Map(parts.map((p) => [p, 0]));
    for (const f of files) { const p = partOf(parts, f.path); if (p !== null) sizes.set(p, sizes.get(p) + f.lines); }
    parts = parts.filter((p) => sizes.get(p) > 0);
    const big = parts.filter((p) => !done.has(p)).sort((a, b) => sizes.get(b) - sizes.get(a))[0];
    if (big === undefined || parts.length >= ENOUGH || (parts.length > 3 && sizes.get(big) < total / 8)) return parts;
    done.add(big);
    const inner = new Map();
    for (const f of files) {
      if (partOf(parts, f.path) !== big) continue;
      const rest = f.path.slice(big ? big.length + 1 : 0);
      if (rest.includes("/")) { const d = `${big ? `${big}/` : ""}${rest.slice(0, rest.indexOf("/"))}`; inner.set(d, (inner.get(d) ?? 0) + f.lines); }
    }
    // Small folders stay in the parent, which goes on holding what is left.
    const room = MAX_PARTS - parts.length;
    const next = [...inner].filter(([, n]) => n >= total / 50).sort((a, b) => b[1] - a[1]).slice(0, room).map(([d]) => narrow(d));
    parts = [...new Set([...parts, ...next])];
  }
}

/** Which files a C# file uses: those that declare a namespace it names. The services do not follow C# imports. */
function csharp(files) {
  const spaces = new Map(), own = new Map();
  for (const f of files) if (extOf(f.path) === ".cs") { const n = /\bnamespace\s+([\w.]+)/.exec(f.code)?.[1]; if (n) { own.set(f.path, n); spaces.set(n, [...(spaces.get(n) ?? []), f.path]); } }
  return (f) => { const mine = own.get(f.path); return packagesOf(f).filter((n) => n !== mine).flatMap((n) => spaces.get(n) ?? []); };
}

/**
 * What connects the given parts. Used for a new board, and later with the
 * paths that are on a board to see whether they are still connected that way.
 * @returns {{ from: string, to: string, kind: "imports" | "uses" | "HTTP", n: number, evidence: string }[]}
 *   `to` is a path, or "lib:<label>" for something outside the code
 */
export function connections(files, paths, { routes, calls, engine }) {
  const out = new Map();
  const add = (from, to, kind, evidence) => {
    if (from === null || to === null || from === undefined || to === undefined || from === to) return;
    const key = `${from}\n${to}`, old = out.get(key);
    if (!old) out.set(key, { from, to, kind, n: 1, evidence });
    else { old.n++; if (old.kind === "HTTP" && kind === "imports") Object.assign(old, { kind, evidence }); }
  };
  const program = files.filter((f) => isProgram(f.path)), at = new Map(program.map((f) => [f.path, partOf(paths, f.path)])), uses = csharp(program);
  const engines = new Set();
  const plain = [];
  for (const f of program) {
    const from = at.get(f.path);
    for (const to of extOf(f.path) === ".cs" ? uses(f) : f.imports) if (at.has(to)) add(from, at.get(to), "imports", `${f.path} imports ${to}`);
    for (const name of packagesOf(f)) {
      const lib = LIBRARIES.find(([re]) => re.test(name));
      if (!lib) continue;
      if (lib[1] === "database" && lib[2]) engines.add(lib[2]);
      if (lib[2]) add(from, `lib:${lib[1]}:${lib[2]}`, "uses", `${f.path} imports ${name}`); else plain.push([from, `${f.path} imports ${name}`]);
    }
  }
  // An ORM does not say which database it talks to. With one known engine it is that one.
  const engineName = engine ?? (engines.size === 1 ? [...engines][0] : "Database");
  for (const [from, evidence] of plain) add(from, `lib:database:${engineName}`, "uses", evidence);

  const answers = new Map();
  for (const r of routes) { const k = plainPath(r.path); if (k !== "/") answers.set(k, [...(answers.get(k) ?? []), r.file]); }
  for (const c of calls) for (const to of answers.get(plainPath(c.path)) ?? []) add(at.get(c.file), at.get(to) ?? null, "HTTP", `${c.file} mentions ${c.path}`);
  return [...out.values()];
}

/** What a part is, from what its files hold. */
function describe(path, own, routes) {
  const lines = new Map();
  for (const f of own) { const l = LANGUAGES[extOf(f.path)]; lines.set(l, (lines.get(l) ?? 0) + f.lines); }
  const all = own.reduce((n, f) => n + f.lines, 0) || 1;
  const languages = [...lines].sort((a, b) => b[1] - a[1]).filter(([, n], i) => i === 0 || n > all / 5).slice(0, 2).map(([l]) => l);
  const react = own.some((f) => /["']react["']/.test(f.text));
  const screens = own.filter((f) => [".tsx", ".jsx", ".vue", ".svelte"].includes(extOf(f.path)) || (extOf(f.path) === ".dart" && /package:flutter/.test(f.text)) || /\b(System\.Windows|Avalonia|Microsoft\.Maui)\b/.test(f.text)).reduce((n, f) => n + f.lines, 0);
  const answers = routes.some((r) => own.some((f) => f.path === r.file));
  return {
    kind: answers ? "service" : screens > all / 3 ? "client" : "box",
    text: [languages.join(", ") + (react && screens ? ", React" : ""), answers ? "Answers requests" : screens > all / 3 ? "Screens" : ""].filter(Boolean).join(". "),
  };
}

/** Longest name that fits on a box. */
const MAX_NAME = 25;
/** A short name for a part; `inside` is the folder it leaves out, when the name alone would not say it. */
function nameOf(path, shared, all) {
  if (path === "") return { label: "Top folder" };
  const short = (p) => p.split("/").slice(shared).join("/"), label = short(path), last = baseOf(path);
  // Neighbours are named alike, so one long name shortens them all.
  const long = all.some((p) => dirOf(p) === dirOf(path) && short(p).length > MAX_NAME), twice = all.some((p) => p !== path && baseOf(p) === last);
  return !long || label === last || twice ? { label } : { label: last, inside: label.slice(0, -last.length - 1) };
}

/**
 * @returns {{ parts: object[], outside: object[], lines: object[], hidden: number, notes: string[] }}
 */
export function readParts(files, found) {
  const program = files.filter((f) => isProgram(f.path)), notes = [];
  if (!program.length) return { parts: [], outside: [], lines: [], hidden: [], notes };
  let paths = choose(program);
  if (paths.length < 3 && program.length <= FEW_FILES) paths = program.map((f) => f.path);
  // What every path starts with says nothing on a box.
  const dirs = paths.map((p) => p.split("/").slice(0, -1)), shared = paths.length > 1 ? dirs.reduce((a, d) => a.slice(0, a.findIndex((x, i) => x !== d[i]) < 0 ? a.length : a.findIndex((x, i) => x !== d[i]))).length : 0;
  const parts = paths.map((path) => {
    const own = program.filter((f) => partOf(paths, f.path) === path);
    const rest = paths.some((p) => p !== path && (path === "" || p.startsWith(`${path}/`)));
    return { path, ...nameOf(path, shared, paths), rest, files: own.length, ...describe(path, own, found.routes) };
  }).filter((p) => p.files);
  let lines = connections(files, parts.map((p) => p.path), found);
  // Too many lines say nothing. What is left out is counted, and the drift check knows about it.
  const weak = lines.filter((l) => l.kind === "imports").sort((a, b) => a.n - b.n).slice(0, Math.max(0, lines.length - MAX_LINES));
  lines = lines.filter((l) => !weak.includes(l));
  if (weak.length) notes.push(`${weak.length} weaker imports between parts are not drawn, because the board would be unreadable. The strongest are.`);
  const outside = [...new Set(lines.map((l) => l.to).filter((t) => t.startsWith("lib:")))].map((key) => { const [, kind, label] = key.split(":"); return { key, kind, label }; });
  return { parts, outside, lines, hidden: weak.map((l) => [l.from, l.to]), notes };
}
