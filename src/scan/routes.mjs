/**
 * Finds the API routes that code answers.
 *
 * The services already find the plain ones, such as app.get("/users")
 * (desktop/core/src/code-rules.json, used by packs too). This file adds what one line
 * cannot show:
 *   - the address in front: app.use("/api", users), APIRouter(prefix=…),
 *     @Controller("users"), [Route("api/[controller]")], Laravel's api.php
 *   - routes given by a file's place, as in Next.js and SvelteKit
 *   - lines that only look like routes, such as api.get("/users") in a web
 *     page, which asks for a route instead of answering it
 *
 * Result: { method, path, file, sure, why? }. `sure: false` means the full
 * address could not be worked out; `why` says so to the person.
 */
import { baseOf, dirOf, extOf, inside, literal, splitTop } from "./text.mjs";

const JS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".tsx", ".jsx"]);
/** Packages that answer requests. In a file without one, `api.get(…)` is a call to a server. */
const SERVER = /["'](?:express|express-promise-router|fastify|koa|@koa\/router|koa-router|hono|hono\/[\w-]+|@hono\/[\w-]+|elysia|restify|itty-router|polka|h3|@hapi\/hapi|find-my-way)["']/;
const METHODS = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS";

/** One address from two parts, with exactly one slash between them. */
export const join = (a, b) => `/${[a, b].map((s) => (s ?? "").replace(/^\/+|\/+$/g, "")).filter(Boolean).join("/")}`;
/** The same address in any framework's spelling: /users/:id, /users/{id}, /users/<int:id> and /users/[id] are one. */
export const plainPath = (p) => (p.split(/[?#]/)[0].replace(/\/+$/, "") || "/").replace(/:\w+(\([^)]*\))?\??|\{[^}]*\}|<[^>]*>|\[[^\]]*\]|\$\{[^}]*\}/g, "{}").toLowerCase();
export const routeKey = (r) => `${r.method} ${plainPath(r.path)}`;

const REST = [["GET", ""], ["POST", ""], ["GET", "/{id}"], ["PUT", "/{id}"], ["DELETE", "/{id}"]];

/**
 * @param {{ path: string, text: string, code: string, routes: string[], imports: string[] }[]} files
 * @returns {{ routes: object[], calls: { file: string, path: string }[], notes: string[] }}
 */
export function readRoutes(files) {
  const out = [], notes = [];
  const mounts = mountedAt(files);
  const add = (f, method, path, sure = true, why) => out.push({ method: method.toUpperCase(), path: path || "/", file: f.path, sure, ...(why ? { why } : {}) });

  for (const f of files) {
    const ext = extOf(f.path), code = f.code;
    const byPlace = fromPlace(f);
    if (byPlace) { for (const m of byPlace.methods) add(f, m, byPlace.path); continue; }

    if (JS.has(ext) && /@Controller\s*\(/.test(code)) { decorated(f, /@Controller\s*\(/, /@(Get|Post|Put|Patch|Delete|All)\s*\(/g, add); continue; }
    if (ext === ".java" || ext === ".kt") { if (/@(Rest)?Controller\b/.test(code)) spring(f, add); continue; }
    if (ext === ".cs" && /\[(Route|ApiController|Http(Get|Post|Put|Patch|Delete))\b/.test(code)) aspNet(f, add);
    if (ext === ".php" && /\bRoute::/.test(code)) { laravel(f, add); continue; }
    if (ext === ".rb" && /routes(\/\w+)?\.rb$/.test(f.path)) { rails(f, add); continue; }
    if (ext === ".py" && /\burlpatterns\b/.test(code)) { django(f, mounts, add); continue; }

    // Everything the services found, with the address in front of it.
    const router = /\b(?:express\.)?Router\s*\(|\bAPIRouter\s*\(|\bBlueprint\s*\(|new\s+(?:Hono|Elysia|Router)\b/.test(code);
    const own = /\bAPIRouter\s*\([^)]*?\bprefix\s*=\s*["']([^"']*)/.exec(code)?.[1] ?? /\bBlueprint\s*\([^)]*?\burl_prefix\s*=\s*["']([^"']*)/.exec(code)?.[1] ?? /new\s+Elysia\s*\(\s*\{[^}]*prefix:\s*["']([^"']*)/.exec(code)?.[1] ?? "";
    const at = mounts.get(f.path) ?? (router && !own && !/\b(?:express|FastAPI|Flask)\s*\(\s*\)/.test(code) ? null : [""]);
    for (const r of f.routes) {
      let [method, path] = [r.slice(0, r.indexOf(" ")), r.slice(r.indexOf(" ") + 1)];
      const line = lineOf(code, path, method, ext);
      if (line === null) continue; // only in a comment
      if (JS.has(ext) && /\b\w*api\w*\.(get|post|put|patch|delete|all)\b/i.test(line) && !SERVER.test(f.text)) continue;
      if (method === "ANY") {
        const list = /methods\s*=\s*[[({]([^\])}]*)/.exec(line)?.[1];
        const found = list ? [...list.matchAll(/["'](\w+)["']/g)].map((m) => m[1]) : ext === ".rs" ? [...line.matchAll(/\b(get|post|put|patch|delete)\s*\(/g)].map((m) => m[1]) : [];
        // Flask answers GET when nothing else is said.
        if (!found.length && ext === ".py" && /\.route\s*\(/.test(line)) found.push("GET");
        for (const m of found.length ? found : ["ANY"]) for (const p of at ?? [""]) add(f, m, join(join(p, own), path), !!at, at ? undefined : NO_PREFIX);
        continue;
      }
      for (const p of at ?? [""]) add(f, method, join(join(p, own), path), !!at, at ? undefined : NO_PREFIX);
    }
    if (JS.has(ext)) for (const [method, path] of ownNames(code)) if (!f.routes.includes(`${method} ${path}`)) for (const p of at ?? [""]) add(f, method, join(p, path), !!at, at ? undefined : NO_PREFIX);
    if (ext === ".py" && /\b(?:flask|fastapi|starlette|quart|sanic|bottle)\b/i.test(code)) for (const [method, path] of decorators(code)) if (!f.routes.includes(`${method} ${path}`)) for (const p of at ?? [""]) add(f, method, join(join(p, own), path), !!at, at ? undefined : NO_PREFIX);
    byHand(f, add);
  }

  // The same route in several files: a sure one wins, then the file with the most routes, which is the server and not a client of it.
  const seen = new Map(), size = new Map();
  for (const r of out) size.set(r.file, (size.get(r.file) ?? 0) + 1);
  const better = (a, b) => (a.sure !== b.sure ? a.sure : size.get(a.file) > size.get(b.file));
  for (const r of out) { const k = routeKey(r); if (!seen.has(k) || better(r, seen.get(k))) seen.set(k, r); }
  // "Any method" often means that the line did not say. Another line that does say it is better.
  const said = new Set([...seen.values()].filter((r) => r.method !== "ANY").map((r) => plainPath(r.path)));
  const routes = [...seen.values()].filter((r) => r.method !== "ANY" || !said.has(plainPath(r.path))).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.method < b.method ? -1 : 1));
  const unsure = routes.filter((r) => !r.sure).length;
  if (unsure) notes.push(`${unsure} of ${routes.length} routes may have a longer address than listed. They are marked in the list.`);
  for (const [what, ext, re] of UNREAD) { const n = files.filter((f) => ext.includes(extOf(f.path)) && re.test(f.text)).length; if (n) notes.push(`${what} was found in ${n} file${n === 1 ? "" : "s"}. The scan does not list what it offers.`); }
  return { routes, calls: files.flatMap((f) => callsOf(f, routes.length > 0 && !routes.some((r) => r.file === f.path))), notes };
}

const NO_PREFIX = "The file is a router, and the scan did not see where it is attached, so something may come before this address.";
const UNREAD = [["A GraphQL schema", [".graphql", ".js", ".ts"], /\btype\s+(Query|Mutation)\b/], ["gRPC", [".proto"], /^service\s+\w+/m], ["tRPC", [".ts", ".tsx"], /["']@trpc\/server["']/], ["Socket.IO", [".js", ".ts", ".mjs"], /["']socket\.io["']/]];

/** Routes on a router or app with a name of its own: `const users = Router(); users.get("/")`, and `users.route("/x").get(…).post(…)`. */
function ownNames(code) {
  const out = [], names = [...code.matchAll(/\b(?:const|let|var)\s+(\w+)\s*(?::[^=\n]+)?=\s*(?:await\s+)?(?:new\s+)?(?:express\.)?(?:Router|express|fastify|Fastify|Hono|Elysia|Koa|PromiseRouter|polka|restify\.createServer)\s*(?:<[^()]*>)?\(/g)].map((m) => m[1]);
  if (!names.length) return out;
  const name = `\\b(?:${[...new Set(names)].join("|")})`;
  for (const m of code.matchAll(new RegExp(`${name}\\s*\\.(get|post|put|patch|delete|all)\\s*(?:<[^()]*>)?\\(\\s*(["'\`])(/[^"'\`]*)\\2\\s*,`, "g"))) out.push([m[1] === "all" ? "ANY" : m[1].toUpperCase(), m[3]]);
  for (const m of code.matchAll(new RegExp(`${name}\\s*\\.route\\(\\s*["'\`](/[^"'\`]*)["'\`]\\s*\\)`, "g"))) {
    // The chain of calls that follows, up to the first thing that is not a method.
    for (let i = m.index + m[0].length; ;) {
      const next = /^\s*\.(get|post|put|patch|delete|all)\s*(?=\()/.exec(code.slice(i, i + 200)), args = next && inside(code, i);
      if (!args) break;
      out.push([next[1] === "all" ? "ANY" : next[1].toUpperCase(), m[1]]);
      i = args.end + 1;
    }
  }
  return out;
}

/** Flask and FastAPI on an app or router with a name of its own: `@users.get("/")`, `@bp.route('/x', methods=['POST'])`. */
function decorators(code) {
  return [...code.matchAll(/^[ \t]*@\w+\.(get|post|put|patch|delete|route|api_route)\s*\(\s*["'](\/[^"']*)["']([^\n]*)/gm)].flatMap((m) => {
    if (!/route/.test(m[1])) return [[m[1].toUpperCase(), m[2]]];
    const said = /methods\s*=\s*[[({]([^\])}]*)/.exec(m[3])?.[1], list = said ? [...said.matchAll(/["'](\w+)["']/g)].map((x) => x[1].toUpperCase()) : ["GET"];
    return list.map((method) => [method, m[2]]);
  });
}

/** The line that holds a route, or null when it is only in a comment. */
function lineOf(code, path, method, ext) {
  for (let i = code.indexOf(path); i >= 0; i = code.indexOf(path, i + 1)) {
    if (!/["'`]/.test(code[i - 1] ?? "")) continue;
    const line = code.slice(code.lastIndexOf("\n", i) + 1, code.indexOf("\n", i) < 0 ? undefined : code.indexOf("\n", i));
    if (method === "ANY" ? (ext === ".py" ? /route\w*\s*\(/ : /route|url|path|handle|all|any|use|map|match|mount/i).test(line) : new RegExp(method, "i").test(line)) return line;
  }
  return null;
}

/** Next.js, SvelteKit and Nuxt: the folder is the address. */
function fromPlace(f) {
  const p = f.path, verbs = () => [...f.code.matchAll(new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let)\\s+(${METHODS})\\b|export\\s*\\{[^}]*\\b(${METHODS})\\b`, "g"))].map((m) => m[1] ?? m[2]);
  const clean = (s) => `/${s.split("/").filter((x) => x && !/^\(.*\)$/.test(x) && x !== "index").join("/")}`;
  let m = /(?:^|\/)app\/(.*\/)?route\.[jt]sx?$/.exec(p);
  if (m) return { path: clean(m[1] ?? ""), methods: verbs() };
  m = /(?:^|\/)pages\/(api\/.+)\.[jt]sx?$/.exec(p);
  if (m) { const said = [...f.code.matchAll(new RegExp(`method\\s*[!=]==?\\s*["'](${METHODS})["']|case\\s+["'](${METHODS})["']`, "g"))].map((x) => x[1] ?? x[2]); return { path: clean(m[1]), methods: said.length ? [...new Set(said)] : ["ANY"] }; }
  m = /(?:^|\/)routes\/(.*\/)?\+server\.[jt]s$/.exec(p);
  if (m) return { path: clean(m[1] ?? ""), methods: verbs() };
  m = /(?:^|\/)server\/(api|routes)\/(.+?)(?:\.(get|post|put|patch|delete))?\.[jt]s$/.exec(p);
  if (m && /defineEventHandler|eventHandler/.test(f.code)) return { path: clean(`${m[1] === "api" ? "api/" : ""}${m[2]}`), methods: [m[3] ?? "ANY"] };
  return null;
}

/** NestJS: a class with an address, and methods with the rest of it. */
function decorated(f, owner, verb, add) {
  const arg = (at) => { const s = inside(f.code, at)?.text ?? ""; return literal(splitTop(s)[0]) ?? /path:\s*["'`]([^"'`]*)/.exec(s)?.[1] ?? (s.trim() ? null : ""); };
  const parts = [...f.code.matchAll(new RegExp(owner, "g"))];
  parts.forEach((c, i) => {
    const base = arg(c.index), end = parts[i + 1]?.index ?? f.code.length;
    for (const m of f.code.slice(c.index, end).matchAll(verb)) { const path = arg(c.index + m.index), known = base !== null && path !== null; add(f, m[1] === "All" ? "ANY" : m[1], join(base ?? "", path ?? ""), known, known ? undefined : "Part of the address is worked out at run time."); }
  });
}

function spring(f, add) {
  const path = (s) => /(?:^|[(,{]|value\s*=|path\s*=)\s*\{?\s*"([^"]*)"/.exec(s)?.[1] ?? "";
  const cls = /\b(?:class|interface)\s+\w+/.exec(f.code)?.index ?? 0;
  const base = path(/@RequestMapping\s*\(([^)]*)\)/.exec(f.code.slice(0, cls))?.[1] ?? "");
  for (const m of f.code.slice(cls).matchAll(/@(Get|Post|Put|Patch|Delete|Request)Mapping\b\s*(?:\(([^)]*)\))?/g)) add(f, m[1] === "Request" ? /RequestMethod\.(\w+)/.exec(m[2] ?? "")?.[1] ?? "ANY" : m[1], join(base, path(m[2] ?? "")));
}

function aspNet(f, add) {
  for (const c of f.code.matchAll(/((?:\[[^\]]*(?:\[\w+\][^\]]*)*\]\s*)*)(?:public\s+|sealed\s+|partial\s+|abstract\s+|internal\s+)*class\s+(\w+)[^{]*\{/g)) {
    const body = inside(f.code, c.index + c[0].length - 1, "{")?.text ?? "", name = c[2].replace(/Controller$/, "");
    const base = /\bRoute\("([^"]*)"/.exec(c[1])?.[1] ?? "";
    for (const m of body.matchAll(/\[Http(Get|Post|Put|Patch|Delete)(?:\(\s*(?:"([^"]*)")?[^)]*\))?[^\]]*\]([\s\S]{0,400}?)\(/g)) {
      const own = m[2] ?? /\bRoute\("([^"]*)"/.exec(m[3])?.[1] ?? "", action = /(\w+)\s*(?:<[^>]*>)?\s*$/.exec(m[3])?.[1] ?? "";
      const whole = (/^[~/]/.test(own) ? own.replace(/^~/, "") : join(base, own)).replace(/\[controller\]/gi, name).replace(/\[action\]/gi, action);
      add(f, m[1], join("", whole), !!(base || own), base || own ? undefined : "The address comes from a general rule elsewhere in the app.");
    }
  }
}

function laravel(f, add) {
  const api = /(^|\/)routes\/api\.php$/.test(f.path) ? "api" : "";
  // Groups can put more in front. `at` holds the groups around a position.
  const groups = [...f.code.matchAll(/\bRoute::[^;]*?->\s*group\s*\(/g)].map((m) => { const b = inside(f.code, m.index + m[0].length - 1); return { start: b?.start ?? 0, end: b?.end ?? 0, prefix: /prefix\(\s*["']([^"']*)/.exec(m[0])?.[1] ?? "", nested: m[0].slice(7).includes("Route::") }; });
  for (const m of f.code.matchAll(/\bRoute::(?:[^;{]*?->\s*)?(get|post|put|patch|delete|any|match|apiResource|resource|view|redirect)\s*\(/g)) {
    if (/group\s*\(/.test(m[0]) || m[1] === "redirect") continue;
    const args = splitTop(inside(f.code, m.index + m[0].length - 1)?.text ?? ""), path = literal(args[m[1] === "match" ? 1 : 0]);
    if (path === undefined) continue;
    const front = [api, ...groups.filter((g) => m.index > g.start && m.index < g.end).map((g) => g.prefix), /prefix\(\s*["']([^"']*)/.exec(m[0])?.[1] ?? ""].reduce(join, "");
    if (/resource/i.test(m[1])) for (const [verb, rest] of REST) add(f, verb, join(join(front, path), rest));
    else for (const verb of m[1] === "match" ? [...args[0].matchAll(/["'](\w+)["']/g)].map((x) => x[1]) : [m[1] === "view" ? "GET" : m[1] === "any" ? "ANY" : m[1]]) add(f, verb, join(front, path));
  }
}

/** Rails: one pass over the lines, with a stack for namespaces and scopes. */
function rails(f, add) {
  const stack = [];
  for (const line of f.code.split("\n")) {
    const opens = /\bdo\b\s*(\|[^|]*\|)?\s*$/.test(line), front = stack.reduce((a, s) => join(a, s), "");
    const verb = /^\s*(get|post|put|patch|delete)\s+["':]([\w/:.()*-]+)/.exec(line), res = /^\s*(resources?)\s+(:\w+(?:\s*,\s*:\w+)*)/.exec(line);
    const space = /^\s*(?:namespace\s+[:"'](\w+)|scope\s+(?:path:\s*)?["'](\/?[\w/:-]+))/.exec(line);
    if (verb) add(f, verb[1], join(front, verb[2].replace(/\(.*\)/, "")));
    let own = "";
    if (res) for (const name of res[2].match(/\w+/g)) {
      const one = res[1] === "resource", only = /(only|except):\s*(?:%i)?\[?([^\])]*)/.exec(line);
      own = one ? name : join(name, `:${name.replace(/s$/, "")}_id`);
      for (const [method, rest, action] of [["GET", "", "index"], ["POST", "", "create"], ["GET", "/:id", "show"], ["PATCH", "/:id", "update"], ["DELETE", "/:id", "destroy"]]) {
        if (one && action === "index") continue;
        if (only && new RegExp(`\\b${action}\\b`).test(only[2]) !== (only[1] === "only")) continue;
        add(f, method, join(join(front, name), one ? "" : rest));
      }
    }
    if (opens) stack.push(space ? space[1] ?? space[2] : own);
    else if (/^\s*end\b/.test(line)) stack.pop();
  }
}

function django(f, mounts, add) {
  const at = mounts.get(f.path);
  for (const m of f.code.matchAll(/\b(path|re_path|url)\s*\(\s*r?["']([^"']*)["']\s*,\s*([\w.]+)/g)) {
    if (m[3] === "include" || /^admin\.site/.test(m[3])) continue;
    const path = m[1] === "path" ? m[2] : m[2].replace(/^\^|\$$/g, "").replace(/\(\?P<(\w+)>(?:[^()[\]]|\[[^\]]*\]|\([^()]*\))*\)/g, "<$1>").replace(/\((?:\?:)?(?:[^()[\]]|\[[^\]]*\])*\)|\[[^\]]*\][*+]?|\.[*+]/g, "<part>").replace(/\\([./-])/g, "$1");
    for (const p of at ?? [""]) add(f, "ANY", join(p, path), !!at || /(^|\/)urls\.py$/.test(f.path) && mounts.root === f.path, at || mounts.root === f.path ? undefined : NO_PREFIX);
  }
}

/** Addresses compared or matched by hand: `path === "/api/x" && method === "GET"`, ("GET", "/x"), #[get("/x")], r.GET("/x"). */
function byHand(f, add) {
  const code = f.code, ext = extOf(f.path);
  for (const m of code.matchAll(new RegExp(`\\(\\s*"(${METHODS})"\\s*,\\s*"(/[^"\\s]*)"\\s*\\)\\s*(?:=>|if\\b|\\|)`, "g"))) add(f, m[1], m[2]);
  if (ext === ".rs") for (const m of code.matchAll(/#\[(?:\w+::)?(get|post|put|patch|delete)\(\s*"([^"]*)"/g)) add(f, m[1], m[2]);
  if (ext === ".go") for (const m of code.matchAll(/\.(?:(GET|POST|PUT|PATCH|DELETE|Get|Post|Put|Patch|Delete)\(\s*"|Handle(?:Func)?\(\s*"(GET|POST|PUT|PATCH|DELETE)\s+)(\/[^"]*)"/g)) add(f, m[1] ?? m[2], m[3]);
  if (JS.has(ext) && /["'](?:node:)?http["']/.test(f.text)) for (const line of code.split("\n")) {
    for (const m of line.matchAll(/={2,3}\s*["'`](\/[\w/{}:.-]+)["'`]/g)) add(f, /method\s*={2,3}\s*["'](\w+)["']/.exec(line)?.[1] ?? "ANY", m[1]);
    const both = new RegExp(`={2,3}\\s*["'](${METHODS})\\s+(/[^"'\\s]*)["']`).exec(line);
    if (both) add(f, both[1], both[2]);
  }
}

/**
 * Where router files are attached: file -> addresses in front of it. Follows
 * app.use("/api", users) in JavaScript, include_router(users.router, prefix="/api")
 * and register_blueprint in Python, and include("shop.urls") in Django, also
 * through several files.
 */
function mountedAt(files) {
  const edges = []; // { from, to, prefix }
  let root = null;
  for (const f of files) {
    const ext = extOf(f.path);
    const target = (name) => f.imports.find((p) => { const stem = baseOf(p).replace(/\.\w+$/, ""); return (stem === "index" || stem === "__init__" || stem === "mod" ? baseOf(dirOf(p)) : stem) === name; });
    if (JS.has(ext) && /\.(use|route|register)\s*\(/.test(f.code)) {
      const from = new Map();
      for (const m of f.code.matchAll(/import\s+(?:(\w+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*["']([^"']+)["']|(?:const|let|var)\s+(?:(\w+)|\{([^}]*)\})\s*=\s*(?:await\s+)?require\(\s*["']([^"']+)["']\s*\)/g)) {
        const file = target(baseOf((m[3] ?? m[6]).replace(/\/index(\.\w+)?$/, "")).replace(/\.[cm]?[jt]sx?$/, ""));
        if (file) for (const n of [m[1] ?? m[4], ...(m[2] ?? m[5] ?? "").split(",").map((x) => x.split(/\sas\s|:/).pop().trim())]) if (n) from.set(n, file);
      }
      for (const m of f.code.matchAll(/\.(?:use|route|register)\s*\(/g)) {
        const args = splitTop(inside(f.code, m.index)?.text ?? ""), path = literal(args[0]);
        const prefix = path ?? /prefix:\s*["'`]([^"'`]*)/.exec(args.at(-1) ?? "")?.[1] ?? "";
        for (const a of args) {
          const spec = /require\(\s*["']([^"']+)["']/.exec(a)?.[1], to = spec ? target(baseOf(spec.replace(/\/index$/, "")).replace(/\.[cm]?js$/, "")) : from.get(/^\w+/.exec(a)?.[0]);
          if (to) edges.push({ from: f.path, to, prefix });
        }
      }
    }
    if (ext === ".py") {
      for (const m of f.code.matchAll(/\.(?:include_router|register_blueprint)\s*\(/g)) {
        const text = inside(f.code, m.index)?.text ?? "", args = splitTop(text), name = args[0]?.split(".") ?? [];
        const alias = new RegExp(`from\\s+([\\w.]+)\\s+import\\s+[^\\n]*?\\b(\\w+)(?:\\s+as\\s+${name[0]})?\\b`).exec(f.code);
        const to = target(name[0]) ?? (name.length > 1 ? target(name.at(-2)) : undefined) ?? [...f.code.matchAll(/from\s+([\w.]+)\s+import\s+([^\n]+)/g)].filter((x) => new RegExp(`\\b${name[0]}\\b`).test(x[2])).map((x) => target(x[1].split(".").pop())).find(Boolean) ?? (alias && target(alias[2]));
        if (to) edges.push({ from: f.path, to, prefix: /\b(?:url_)?prefix\s*=\s*["']([^"']*)/.exec(text)?.[1] ?? "" });
      }
      if (/\burlpatterns\b/.test(f.code)) {
        const includes = [...f.code.matchAll(/\b(?:path|re_path|url)\s*\(\s*r?["']\^?([^"']*)["']\s*,\s*include\s*\(\s*["']([\w.]+)["']/g)];
        for (const m of includes) { const tail = `${m[2].replaceAll(".", "/")}.py`, to = files.find((x) => x.path === tail || x.path.endsWith(`/${tail}`)); if (to) edges.push({ from: f.path, to: to.path, prefix: m[1] }); }
        if (/\badmin\.site\b/.test(f.code) || includes.length) root ??= f.path;
      }
    }
  }
  const into = new Map();
  for (const e of edges) into.set(e.to, [...(into.get(e.to) ?? []), e]);
  const known = new Map();
  const at = (file, open) => {
    if (known.has(file)) return known.get(file);
    if (open.has(file)) return [];
    const list = (into.get(file) ?? []).flatMap((e) => (into.has(e.from) ? at(e.from, new Set([...open, file])) : [""]).map((p) => (p || e.prefix ? join(p, e.prefix) : "")));
    known.set(file, [...new Set(list)]);
    return known.get(file);
  };
  const out = new Map([...into.keys()].map((file) => [file, at(file, new Set())]).filter(([, list]) => list.length));
  out.root = root;
  return out;
}

/** Addresses a file asks for: fetch("/api/users"), axios.get(`/api/users/${id}`), api.get("/users"). */
function callsOf(f, look) {
  if (!look || !(JS.has(extOf(f.path)) || [".vue", ".svelte", ".dart", ".html"].includes(extOf(f.path)))) return [];
  const out = new Set();
  for (const m of f.code.matchAll(/["'`]((?:https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)?\/[\w-][\w\-/.:[\]]*(?:\$\{[^}`]*\}[\w\-/.]*)*)(?:[?"'`]|\$\{)/g)) out.add(m[1].replace(/^https?:\/\/[^/]+/, ""));
  return [...out].map((path) => ({ file: f.path, path }));
}
