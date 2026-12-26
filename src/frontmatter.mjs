/**
 * Minimal Markdown frontmatter reader and in-place editor.
 *
 * J-D-C only needs a few simple keys (id, title, type, status, tags). Instead
 * of re-serialising the whole YAML block, which would reorder keys and drop
 * comments, `setFrontmatterKeys` replaces or appends only the lines for the
 * keys it changes. Everything else in the file stays byte-for-byte the same.
 * The service does the same in desktop/core/src/frontmatter.rs, and
 * tests/workspace.test.mjs checks that both give the same result.
 */

// A byte-order mark may come first (Notepad and PowerShell on Windows add one).
const OPEN = /^\uFEFF?---\r?\n/;

/** Split text into { fm, body, start, end } where fm is the raw YAML text or null. */
export function splitFrontmatter(text) {
  if (!OPEN.test(text)) return { fm: null, body: text, end: 0 };
  const lines = text.split(/(?<=\n)/);
  let offset = lines[0].length;
  for (let i = 1; i < lines.length; i++) {
    if (/^(---|\.\.\.)\s*$/.test(lines[i])) {
      const fm = text.slice(lines[0].length, offset);
      const end = offset + lines[i].length;
      return { fm, body: text.slice(end), end };
    }
    offset += lines[i].length;
  }
  return { fm: null, body: text, end: 0 };
}

function unquote(v) {
  const s = v.trim();
  // Written by yamlScalar below, so \" and \\ inside must become " and \ again.
  if (s.length > 1 && s.startsWith('"') && s.endsWith('"')) { try { return JSON.parse(s); } catch { /* not escaped as JSON; take it as it is */ } }
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
  return s;
}

/** Parse the simple top-level keys of a frontmatter block. Nested YAML is ignored (but kept in the file). */
export function parseFrontmatter(fm) {
  const out = {};
  if (!fm) return out;
  const lines = fm.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const [, key, rest] = m;
    const val = rest.replace(/\s+#.*$/, "");
    if (val === "") {
      const list = [];
      while (i + 1 < lines.length && /^\s+-\s+/.test(lines[i + 1])) list.push(unquote(lines[++i].replace(/^\s+-\s+/, "")));
      out[key] = list.length ? list : "";
    } else if (val.trim().startsWith("[") && val.trim().endsWith("]")) {
      out[key] = val.trim().slice(1, -1).split(",").map(unquote).filter(Boolean);
    } else {
      out[key] = unquote(val);
    }
  }
  return out;
}

export function yamlScalar(v) {
  const s = String(v);
  return /^[\w][\w .\-/]*$/.test(s) && !/^(true|false|null|yes|no|~)$/i.test(s) && !/^\d/.test(s) ? s : JSON.stringify(s);
}

function yamlLine(key, value) {
  if (Array.isArray(value)) return `${key}: [${value.map(yamlScalar).join(", ")}]`;
  return `${key}: ${yamlScalar(value)}`;
}

/**
 * Return `text` with the given frontmatter keys set (or removed when the value
 * is null/undefined). Creates a frontmatter block when the file has none.
 */
export function setFrontmatterKeys(text, updates) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const { fm, body } = splitFrontmatter(text);
  const keys = Object.keys(updates);
  if (fm === null) {
    const lines = keys.filter((k) => updates[k] != null && updates[k] !== "").map((k) => yamlLine(k, updates[k]));
    if (!lines.length) return text;
    const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
    return `${bom}---${eol}${lines.join(eol)}${eol}---${eol}${text.slice(bom.length)}`;
  }
  let lines = fm.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  for (const key of keys) {
    const idx = lines.findIndex((l) => new RegExp(`^${key}:`).test(l));
    const value = updates[key];
    const remove = value == null || value === "" || (Array.isArray(value) && !value.length);
    if (idx >= 0) {
      let endIdx = idx + 1;
      while (endIdx < lines.length && /^\s+(-\s+|\S)/.test(lines[endIdx]) && !/^\S/.test(lines[endIdx])) endIdx++;
      lines.splice(idx, endIdx - idx, ...(remove ? [] : [yamlLine(key, value)]));
    } else if (!remove) {
      lines.push(yamlLine(key, value));
    }
  }
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  if (!lines.length) return bom + body;
  return `${bom}---${eol}${lines.join(eol)}${eol}---${eol}${body}`;
}
