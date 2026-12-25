/**
 * Small helpers for reading source code as text, shared by the scan's readers.
 * Nothing here parses a language. It finds its way around strings, comments and
 * brackets, which is enough to read a table definition or a route.
 */

const PAIRS = { "(": ")", "{": "}", "[": "]" };

/** Which marks start a comment, by file extension. */
const HASH = new Set([".py", ".rb", ".php", ".prisma", ".sh", ".toml", ".yaml", ".yml"]);
const NO_SLASH = new Set([".py", ".rb", ".sql"]);

export const extOf = (path) => /\.[^./]+$/.exec(path)?.[0].toLowerCase() ?? "";
export const baseOf = (path) => path.slice(path.lastIndexOf("/") + 1);
export const dirOf = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
/** Line number of a position, from 1. */
export const lineAt = (text, at) => { let n = 1; for (let i = text.indexOf("\n"); i >= 0 && i < at; i = text.indexOf("\n", i + 1)) n++; return n; };

/** Index just after the string that starts at `i`. A string in ' or " ends at its line, so one stray quote cannot swallow a file. */
function stringEnd(text, i) {
  const q = text[i], triple = q !== "`" && text.startsWith(q.repeat(3), i);
  if (triple) { const n = text.indexOf(q.repeat(3), i + 3); return n < 0 ? text.length : n + 3; }
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === "\\") j++;
    else if (text[j] === q) return j + 1;
    else if (text[j] === "\n" && q !== "`") return j;
  }
  return text.length;
}

/** The text with its comments turned into spaces, so commented-out code does not count. Positions stay the same. */
export function withoutComments(path, text) {
  const ext = extOf(path), hash = HASH.has(ext), slash = !NO_SLASH.has(ext);
  let out = "", from = 0;
  const blank = (start, end) => { out += text.slice(from, start) + text.slice(start, end).replace(/[^\n]/g, " "); from = end; };
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") {
      // 'a in Rust is a lifetime, not a string.
      if (c === "'" && ext === ".rs") { i++; continue; }
      const end = stringEnd(text, i);
      // A long Python string that stands alone is a docstring, and the code in it is an example.
      if (ext === ".py" && c !== "`" && text.startsWith(c.repeat(3), i) && /(^|[^\s(,=+[{\\])\s*\n[ \t]*[rRuU]?$|^\s*[rRuU]?$/.test(text.slice(Math.max(0, i - 200), i))) blank(i, end);
      i = end;
    } else if ((hash && c === "#" && text[i + 1] !== "[") || (slash && c === "/" && text[i + 1] === "/")) {
      const n = text.indexOf("\n", i), end = n < 0 ? text.length : n;
      blank(i, end); i = end;
    } else if (slash && c === "/" && text[i + 1] === "*") {
      const n = text.indexOf("*/", i + 2), end = n < 0 ? text.length : n + 2;
      blank(i, end); i = end;
    } else i++;
  }
  return out + text.slice(from);
}

/** Index of the bracket that closes the one at `open`, or -1. */
export function closing(text, open) {
  const stack = [];
  for (let i = open; i < text.length; ) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") { i = stringEnd(text, i); continue; }
    if (PAIRS[c]) stack.push(PAIRS[c]);
    else if (c === ")" || c === "}" || c === "]") { if (stack.pop() !== c) return -1; if (!stack.length) return i; }
    i++;
  }
  return -1;
}

/** What is inside the brackets that open at or after `from`, as { text, start, end }, or null. */
export function inside(text, from, open = "(") {
  const start = text.indexOf(open, from), end = start < 0 ? -1 : closing(text, start);
  return end < 0 ? null : { text: text.slice(start + 1, end), start: start + 1, end };
}

/** Split at a character that is not inside brackets or a string. */
export function splitTop(text, at = ",") {
  const out = [];
  let from = 0, depth = 0;
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") { i = stringEnd(text, i); continue; }
    if (PAIRS[c]) depth++;
    else if (c === ")" || c === "}" || c === "]") depth--;
    else if (c === at && depth === 0) { out.push(text.slice(from, i)); from = i + 1; }
    i++;
  }
  out.push(text.slice(from));
  return out.map((s) => s.trim()).filter(Boolean);
}

/** `key: value` pairs of an object literal's inside, as a Map. */
export function pairs(text) {
  const out = new Map();
  for (const part of splitTop(text)) {
    const m = /^(?:["']([^"']+)["']|([\w$]+))\s*:\s*([\s\S]+)$/.exec(part);
    if (m) out.set(m[1] ?? m[2], m[3].trim());
  }
  return out;
}

/** The text of a string literal, or undefined for anything else. */
export const literal = (s) => /^\s*[ubrf@$]*(["'`])([^"'`]*)\1\s*$/i.exec(s ?? "")?.[2];

/** A chain of calls, `a('x').b(1, 2)` or `a('x')->b()`, as [{ name, args }]. */
export function calls(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const m = /^\s*(?:\??\.|->|::)?\s*([A-Za-z_]\w*)\s*(?:<[^()<>]*>)?\s*/.exec(text.slice(i, i + 200));
    if (!m) break;
    i += m[0].length;
    if (text[i] === "(") {
      const end = closing(text, i);
      if (end < 0) break;
      out.push({ name: m[1], args: splitTop(text.slice(i + 1, end)) });
      i = end + 1;
    } else out.push({ name: m[1], args: null });
  }
  return out;
}
