// Clean line-level diff algorithm (Myers / LCS) for Diff Preview modal

export interface DiffLine {
  type: "context" | "add" | "remove";
  text: string;
  oldLineNo?: number;
  newLineNo?: number;
}

export function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  const m = a.length;
  const n = b.length;

  // Trim common prefix & suffix for speed on large files
  let prefix = 0;
  while (prefix < m && prefix < n && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < m - prefix &&
    suffix < n - prefix &&
    a[m - 1 - suffix] === b[n - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, m - suffix);
  const midB = b.slice(prefix, n - suffix);
  const ma = midA.length;
  const mb = midB.length;

  const result: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) {
    result.push({
      type: "context",
      text: a[i],
      oldLineNo: i + 1,
      newLineNo: i + 1,
    });
  }

  // Guard for very large mid sections
  if (ma * mb > 2_000_000) {
    for (let i = 0; i < ma; i++) {
      result.push({ type: "remove", text: midA[i], oldLineNo: prefix + i + 1 });
    }
    for (let j = 0; j < mb; j++) {
      result.push({ type: "add", text: midB[j], newLineNo: prefix + j + 1 });
    }
  } else {
    // Standard DP LCS table
    const dp: Int32Array[] = Array.from(
      { length: ma + 1 },
      () => new Int32Array(mb + 1)
    );
    for (let i = ma - 1; i >= 0; i--) {
      for (let j = mb - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < ma && j < mb) {
      if (midA[i] === midB[j]) {
        result.push({
          type: "context",
          text: midA[i],
          oldLineNo: prefix + i + 1,
          newLineNo: prefix + j + 1,
        });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        result.push({
          type: "remove",
          text: midA[i],
          oldLineNo: prefix + i + 1,
        });
        i++;
      } else {
        result.push({
          type: "add",
          text: midB[j],
          newLineNo: prefix + j + 1,
        });
        j++;
      }
    }
    while (i < ma) {
      result.push({ type: "remove", text: midA[i], oldLineNo: prefix + i + 1 });
      i++;
    }
    while (j < mb) {
      result.push({ type: "add", text: midB[j], newLineNo: prefix + j + 1 });
      j++;
    }
  }

  for (let k = 0; k < suffix; k++) {
    const oldIdx = m - suffix + k;
    const newIdx = n - suffix + k;
    result.push({
      type: "context",
      text: a[oldIdx],
      oldLineNo: oldIdx + 1,
      newLineNo: newIdx + 1,
    });
  }

  return result;
}
