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
