/**
 * Small shared helpers for the J-D-C service and CLI.
 *
 * Nothing here touches the network. File writes are "atomic per file": the new
 * bytes go to a temporary file in the same folder, which is then renamed over
 * the target, so a crash leaves either the old file or the new one, never half.
 */
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

/** Content revision: first 16 hex chars of SHA-256 of the exact file bytes. */
export function revisionOf(bytes) {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 16);
}

/** Random id with a readable prefix, e.g. newId("n") -> "n-k3x9q2ab". */
export function newId(prefix) {
  const raw = randomBytes(6).toString("base64url").toLowerCase().replace(/[^a-z0-9]/g, "");
  return `${prefix}-${(raw + "00000000").slice(0, 8)}`;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Rename, with patience on Windows. There a rename fails with EPERM, EACCES or
 * EBUSY while a virus scanner, indexer or editor has the file open, usually for
 * a few milliseconds. Try again for about 2 seconds, then give up with the
 * original error. Other systems allow the rename, so they never wait.
 */
export async function renameFile(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { return await fs.rename(from, to); } catch (err) {
      if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(err.code) || attempt >= 20) throw err;
      await sleep(10 * (attempt + 1));
    }
  }
}

export function atomicWrite(file, data) {
  return replaceFile(file, async (tmp) => {
    const handle = await fs.open(tmp, "w");
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
  });
}

/** Let `make` create a temporary file next to `file`, then rename it into place. */
export async function replaceFile(file, make) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  // Only the start of the name: the added part must not make a long name too long.
  const tmp = path.join(path.dirname(file), `.${[...path.basename(file)].slice(0, 40).join("")}.jdc-tmp-${randomBytes(4).toString("hex")}`);
  try {
    await make(tmp);
    await renameFile(tmp, file);
  } finally {
    // Still there after an error, or when both names already meant the same file (a hard link).
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

export async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

/**
 * A file name of at most `max` bytes. A longer one is cut and gets a
 * fingerprint of the whole name, so two long names stay different.
 */
export function shortName(name, max) {
  const bytes = Buffer.from(name);
  if (bytes.length <= max) return name;
  let end = max - 17;
  while ((bytes[end] & 0xc0) === 0x80) end--; // not in the middle of a character
  return `${bytes.subarray(0, end).toString("utf8")}-${revisionOf(bytes)}`;
}

/** Remove a leading byte-order mark. Some Windows editors and PowerShell add one; JSON.parse refuses it. */
export function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Device names Windows reserves in every folder, with any extension (con.md, aux.board.json). */
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;

/**
 * Turn a title into a safe file name stem. A name reserved on Windows gets a
 * "-1" on every system, because workspaces are copied between computers.
 */
export function slugify(text) {
  const stem = String(text || "untitled").toLowerCase().normalize("NFKD")
    .replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 60) || "untitled";
  return RESERVED_NAME.test(stem) ? `${stem}-1` : stem;
}

/**
 * Error with a stable code for API and CLI callers.
 * Codes: APP_UNAVAILABLE, WORKSPACE_NOT_OPEN, ACCESS_DISABLED, INVALID_INPUT,
 * NOT_FOUND, REVISION_CONFLICT, BROKEN_REFERENCE, PERMISSION_DENIED, IO_ERROR,
 * UNSUPPORTED_VERSION, ALREADY_EXISTS, INVALID_FILE.
 */
export class JdcError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}

export const STATUS_HTTP = {
  INVALID_INPUT: 400, INVALID_FILE: 422, PERMISSION_DENIED: 403, ACCESS_DISABLED: 403,
  NOT_FOUND: 404, REVISION_CONFLICT: 409, ALREADY_EXISTS: 409, BROKEN_REFERENCE: 409,
  WORKSPACE_NOT_OPEN: 412, UNSUPPORTED_VERSION: 422, IO_ERROR: 500,
};

/** Is `abs` the folder `root` or something in it? A drive root ("C:\\", "/") already ends in a separator. */
function isInside(root, abs) {
  return abs === root || abs.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/**
 * The command an agent types to reach the CLI of the install in `appDir`.
 * Windows has three common shells. Forward slashes work in cmd, PowerShell and
 * Git Bash, and a path without quotes needs no "&" in PowerShell, so quotes are
 * used only when the path has a space or another special character.
 */
export function cliCommandFor(appDir) {
  if (process.platform !== "win32") return `"${path.join(appDir, "jdc")}"`;
  const file = path.join(appDir, "jdc.cmd").replace(/\\/g, "/");
  return /^[\w:./-]+$/.test(file) ? file : `"${file}"`;
}

/**
 * Resolve a workspace-relative path and refuse anything that escapes the root
 * (../, absolute paths, symlinks pointing outside). Returns the absolute path.
 */
export async function safeResolve(root, rel) {
  if (typeof rel !== "string" || !rel || rel.includes("\0")) throw new JdcError("INVALID_INPUT", "A relative path is required.");
  const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  // Windows drops trailing dots and spaces, and Windows and macOS ignore case,
  // so ".JDC" and ".jdc." can both mean J-D-C's private folder.
  const parts = clean.split("/");
  if (parts.some((p) => p.replace(/[. ]+$/, "").toLowerCase() === ".jdc")) throw new JdcError("PERMISSION_DENIED", "J-D-C's own .jdc folder cannot be used through the API.");
  if (process.platform === "win32") {
    const bad = parts.find((p) => p !== "." && p !== ".." && (/[<>:"|?*\x00-\x1f]|[. ]$/.test(p) || RESERVED_NAME.test(p)));
    // A drive letter is an attempt to leave the workspace; the check below reports it.
    if (bad && !path.win32.parse(clean).root) throw new JdcError("INVALID_INPUT", `Windows cannot store the name "${bad}". Avoid < > : " | ? *, a dot or space at the end, and device names such as con or nul.`);
  }
  const abs = path.resolve(root, clean);
  const rootAbs = path.resolve(root);
  if (!isInside(rootAbs, abs)) {
    throw new JdcError("PERMISSION_DENIED", `Path "${rel}" is outside the workspace.`);
  }
  // Follow symlinks of the nearest existing ancestor and check it stays inside.
  let probe = abs;
  while (!(await exists(probe)) && probe !== rootAbs) probe = path.dirname(probe);
  const real = await fs.realpath(probe);
  const realRoot = await fs.realpath(rootAbs);
  if (!isInside(realRoot, real)) {
    throw new JdcError("PERMISSION_DENIED", `Path "${rel}" resolves outside the workspace.`);
  }
  return abs;
}

export function toRel(root, abs) {
  return path.relative(root, abs).split(path.sep).join("/");
}
