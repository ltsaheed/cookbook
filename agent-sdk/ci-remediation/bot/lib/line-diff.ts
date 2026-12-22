export type LineDiff = { added: string[]; removed: string[] };

const MAX_LCS_CELLS = 250_000;

/**
 * Exact line diff between `before` and `after`.
 * Uses LCS after stripping common prefix/suffix lines so moved/reordered lines
 * are counted as changes (never cancelled out), with a conservative whole-hunk
 * fallback if the changed region exceeds `MAX_LCS_CELLS`.
 */
export function diffLines(before: string, after: string): LineDiff {
  if (before === after) {
    return { added: [], removed: [] };
  }

  const a = splitNormalizedLines(before);
  const b = splitNormalizedLines(after);

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }
  let aEnd = a.length;
  let bEnd = b.length;
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd -= 1;
    bEnd -= 1;
  }

  const midA = a.slice(start, aEnd);
  const midB = b.slice(start, bEnd);
  if (midA.length === 0 || midB.length === 0 || midA.length * midB.length > MAX_LCS_CELLS) {
    return { added: midB, removed: midA };
  }

  const m = midA.length;
  const n = midB.length;
  const dp = new Int32Array((m + 1) * (n + 1));
  const cols = n + 1;

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i * cols + j] =
        midA[i] === midB[j]
          ? (dp[(i + 1) * cols + (j + 1)] ?? 0) + 1
          : Math.max(dp[(i + 1) * cols + j] ?? 0, dp[i * cols + (j + 1)] ?? 0);
    }
  }

  const added: string[] = [];
  const removed: string[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (midA[i] === midB[j]) {
      i += 1;
      j += 1;
    } else if ((dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + (j + 1)] ?? 0)) {
      removed.push(midA[i] as string);
      i += 1;
    } else {
      added.push(midB[j] as string);
      j += 1;
    }
  }

  while (i < m) {
    removed.push(midA[i] as string);
    i += 1;
  }
  while (j < n) {
    added.push(midB[j] as string);
    j += 1;
  }

  return { added, removed };
}

function splitNormalizedLines(text: string): string[] {
  if (text === "") {
    return [];
  }
  return text.replace(/\r\n?/g, "\n").split("\n");
}
