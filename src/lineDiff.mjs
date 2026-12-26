/** Line diff (longest common subsequence) for the conflict, history and review views. Very large changes become one block. */
export function lineDiff(a, b) {
  const x = a.split("\n"), y = b.split("\n");
  const out = [];
  let from = 0, endX = x.length, endY = y.length;
  while (from < endX && from < endY && x[from] === y[from]) out.push({ t: "same", s: x[from++] });
  while (endX > from && endY > from && x[endX - 1] === y[endY - 1]) { endX--; endY--; }
  const n = endX - from, m = endY - from;
  if (n * m > 4_000_000) {
    for (let i = from; i < endX; i++) out.push({ t: "del", s: x[i] });
    for (let j = from; j < endY; j++) out.push({ t: "add", s: y[j] });
  } else {
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = x[from + i] === y[from + j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && x[from + i] === y[from + j]) { out.push({ t: "same", s: x[from + i++] }); j++; }
      else if (i < n && (j === m || dp[i + 1][j] >= dp[i][j + 1])) out.push({ t: "del", s: x[from + i++] });
      else out.push({ t: "add", s: y[from + j++] });
    }
  }
  for (let i = endX; i < x.length; i++) out.push({ t: "same", s: x[i] });
  return out;
}

/**
 * A diff as code tools show it: runs of changed lines with a few unchanged ones
 * around them, and line numbers of the old (`a`) and new (`b`) text. A missing
 * text (null) is a file that did not exist. Line ends do not count, because Git
 * may change them. Returns { hunks: [[{ t, s, a, b }]], added, removed }.
 */
export function codeDiff(old, now, around = 3) {
  const text = (s) => (s ?? "").replaceAll("\r\n", "\n").replace(/\n$/, "");
  let a = 0, b = 0;
  // An empty text has one empty line for lineDiff, and that is not in the file.
  const all = (s, t) => text(s).split("\n").map((s) => ({ t, s }));
  const diff = !old && !now ? [] : !old ? all(now, "add") : !now ? all(old, "del") : lineDiff(text(old), text(now));
  const lines = diff.map((d) => ({ ...d, a: d.t === "add" ? null : ++a, b: d.t === "del" ? null : ++b }));
  const hunks = [];
  let last = -Infinity; // the last line shown
  lines.forEach((d, i) => {
    if (d.t === "same") return;
    const from = Math.max(0, i - around);
    if (from > last + 1) hunks.push([]);
    for (let j = Math.max(from, last + 1); j <= Math.min(lines.length - 1, i + around); j++) { hunks.at(-1).push(lines[j]); last = j; }
  });
  return { hunks, added: lines.filter((d) => d.t === "add").length, removed: lines.filter((d) => d.t === "del").length };
}
