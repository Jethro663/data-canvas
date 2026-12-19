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

export async function atomicWrite(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.jdc-tmp-${randomBytes(4).toString("hex")}`);
  const handle = await fs.open(tmp, "w");
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tmp, file);
}

export async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

/** Turn a title into a safe file name stem. */
export function slugify(text) {
  return String(text || "untitled").toLowerCase().normalize("NFKD")
    .replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 60) || "untitled";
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

/**
 * Resolve a workspace-relative path and refuse anything that escapes the root
 * (../, absolute paths, symlinks pointing outside). Returns the absolute path.
 */
export async function safeResolve(root, rel) {
  if (typeof rel !== "string" || !rel || rel.includes("\0")) throw new JdcError("INVALID_INPUT", "A relative path is required.");
  const clean = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  const abs = path.resolve(root, clean);
  const rootAbs = path.resolve(root);
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) {
    throw new JdcError("PERMISSION_DENIED", `Path "${rel}" is outside the workspace.`);
  }
  // Follow symlinks of the nearest existing ancestor and check it stays inside.
  let probe = abs;
  while (!(await exists(probe)) && probe !== rootAbs) probe = path.dirname(probe);
  const real = await fs.realpath(probe);
  const realRoot = await fs.realpath(rootAbs);
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
    throw new JdcError("PERMISSION_DENIED", `Path "${rel}" resolves outside the workspace.`);
  }
  return abs;
}

export function toRel(root, abs) {
  return path.relative(root, abs).split(path.sep).join("/");
}
