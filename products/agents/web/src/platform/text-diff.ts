export type DiffToken = {
  text: string;
  changed: boolean;
};

export type DiffLine = {
  kind: "equal" | "removed" | "added";
  text: string;
  tokens?: DiffToken[];
  hunkIndex: number | null;
  isHunkStart: boolean;
};

export type DocumentDiff = {
  lines: DiffLine[];
  editCount: number;
  addedLines: number;
  removedLines: number;
};

function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").split("\n");
}

function lcsOps<T>(a: readonly T[], b: readonly T[], equals: (x: T, y: T) => boolean): Array<{ kind: "equal" | "removed" | "added"; value: T }> {
  const m = a.length;
  const n = b.length;
  if (m === 0 && n === 0) return [];
  if (m === 0) return b.map(value => ({ kind: "added", value }));
  if (n === 0) return a.map(value => ({ kind: "removed", value }));

  if (m * n > 200_000) {
    return [
      ...a.map(value => ({ kind: "removed" as const, value })),
      ...b.map(value => ({ kind: "added" as const, value })),
    ];
  }

  const dp = new Int32Array((m + 1) * (n + 1));
  const width = n + 1;
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (equals(a[i]!, b[j]!)) {
        dp[i * width + j] = dp[(i + 1) * width + (j + 1)]! + 1;
      } else {
        const down = dp[(i + 1) * width + j]!;
        const right = dp[i * width + (j + 1)]!;
        dp[i * width + j] = down >= right ? down : right;
      }
    }
  }

  const ops: Array<{ kind: "equal" | "removed" | "added"; value: T }> = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (equals(a[i]!, b[j]!)) {
      ops.push({ kind: "equal", value: a[i]! });
      i++;
      j++;
    } else if (dp[(i + 1) * width + j]! >= dp[i * width + (j + 1)]!) {
      ops.push({ kind: "removed", value: a[i]! });
      i++;
    } else {
      ops.push({ kind: "added", value: b[j]! });
      j++;
    }
  }
  while (i < m) ops.push({ kind: "removed", value: a[i++]! });
  while (j < n) ops.push({ kind: "added", value: b[j++]! });
  return ops;
}

function diffInlineTokens(oldLine: string, newLine: string): { oldTokens: DiffToken[]; newTokens: DiffToken[] } | null {
  if (!oldLine && !newLine) return null;
  const oldParts = oldLine.split(/(\s+)/).filter(Boolean);
  const newParts = newLine.split(/(\s+)/).filter(Boolean);
  if (oldParts.length * newParts.length > 25_000) return null;

  const ops = lcsOps(oldParts, newParts, (x, y) => x === y);
  const oldTokens: DiffToken[] = [];
  const newTokens: DiffToken[] = [];
  for (const op of ops) {
    if (op.kind === "equal") {
      oldTokens.push({ text: op.value, changed: false });
      newTokens.push({ text: op.value, changed: false });
    } else if (op.kind === "removed") {
      oldTokens.push({ text: op.value, changed: true });
    } else {
      newTokens.push({ text: op.value, changed: true });
    }
  }
  return { oldTokens, newTokens };
}

export function diffDocument(previousText: string, currentText: string): DocumentDiff {
  const prev = splitLines(previousText);
  const curr = splitLines(currentText);

  let prefix = 0;
  while (prefix < prev.length && prefix < curr.length && prev[prefix] === curr[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < prev.length - prefix &&
    suffix < curr.length - prefix &&
    prev[prev.length - 1 - suffix] === curr[curr.length - 1 - suffix]
  ) {
    suffix++;
  }

  const prevMid = prev.slice(prefix, prev.length - suffix);
  const currMid = curr.slice(prefix, curr.length - suffix);
  const midOps = lcsOps(prevMid, currMid, (x, y) => x === y);

  const rawOps: Array<{ kind: "equal" | "removed" | "added"; value: string }> = [
    ...prev.slice(0, prefix).map(value => ({ kind: "equal" as const, value })),
    ...midOps,
    ...prev.slice(prev.length - suffix).map(value => ({ kind: "equal" as const, value })),
  ];

  const lines: DiffLine[] = [];
  let editCount = 0;
  let addedLines = 0;
  let removedLines = 0;

  let idx = 0;
  while (idx < rawOps.length) {
    const op = rawOps[idx]!;
    if (op.kind === "equal") {
      lines.push({ kind: "equal", text: op.value, hunkIndex: null, isHunkStart: false });
      idx++;
      continue;
    }

    const hunkIndex = editCount++;
    const removedBlock: string[] = [];
    const addedBlock: string[] = [];
    while (idx < rawOps.length && rawOps[idx]!.kind !== "equal") {
      if (rawOps[idx]!.kind === "removed") removedBlock.push(rawOps[idx]!.value);
      else addedBlock.push(rawOps[idx]!.value);
      idx++;
    }

    removedLines += removedBlock.length;
    addedLines += addedBlock.length;

    const pairedCount = Math.min(removedBlock.length, addedBlock.length);
    const removedTokens: Array<DiffToken[] | undefined> = new Array(removedBlock.length);
    const addedTokens: Array<DiffToken[] | undefined> = new Array(addedBlock.length);
    for (let k = 0; k < pairedCount; k++) {
      const inline = diffInlineTokens(removedBlock[k]!, addedBlock[k]!);
      if (inline) {
        removedTokens[k] = inline.oldTokens;
        addedTokens[k] = inline.newTokens;
      }
    }

    let firstInHunk = true;
    for (let k = 0; k < removedBlock.length; k++) {
      lines.push({
        kind: "removed",
        text: removedBlock[k]!,
        tokens: removedTokens[k],
        hunkIndex,
        isHunkStart: firstInHunk,
      });
      firstInHunk = false;
    }
    for (let k = 0; k < addedBlock.length; k++) {
      lines.push({
        kind: "added",
        text: addedBlock[k]!,
        tokens: addedTokens[k],
        hunkIndex,
        isHunkStart: firstInHunk,
      });
      firstInHunk = false;
    }
  }

  return { lines, editCount, addedLines, removedLines };
}
