/**
 * Pure, DOM-free diff and timeline helpers for Folio version history.
 */

export interface DiffLine {
  type: 'equal' | 'add' | 'remove';
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface WordSpan {
  type: 'equal' | 'add' | 'remove';
  text: string;
}

export interface DiffResult {
  lines: DiffLine[];
  added: number;
  removed: number;
  truncated: boolean;
}

/**
 * Computes a line-by-line diff between oldText and newText.
 * Trims common prefix/suffix lines in O(N) before running DP LCS on the middle slice.
 */
export function computeLineDiff(
  oldText: string,
  newText: string,
  maxMatrixLines = 900
): DiffResult {
  const normOld = oldText.replace(/\r\n/g, '\n');
  const normNew = newText.replace(/\r\n/g, '\n');

  if (normOld === '' && normNew === '') {
    return { lines: [], added: 0, removed: 0, truncated: false };
  }

  const oldLines = normOld === '' ? [] : normOld.split('\n');
  const newLines = normNew === '' ? [] : normNew.split('\n');

  // 1. Trim common prefix
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++;
  }

  // 2. Trim common suffix
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const resultLines: DiffLine[] = [];
  let added = 0;
  let removed = 0;

  // Add common prefix lines
  for (let i = 0; i < prefix; i++) {
    resultLines.push({
      type: 'equal',
      text: oldLines[i],
      oldLine: i + 1,
      newLine: i + 1,
    });
  }

  // 3. Middle slice
  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);

  let truncated = false;
  if (
    midOld.length + midNew.length > maxMatrixLines ||
    midOld.length * midNew.length > 250_000
  ) {
    truncated = true;
    for (let i = 0; i < midOld.length; i++) {
      resultLines.push({
        type: 'remove',
        text: midOld[i],
        oldLine: prefix + i + 1,
      });
      removed++;
    }
    for (let j = 0; j < midNew.length; j++) {
      resultLines.push({
        type: 'add',
        text: midNew[j],
        newLine: prefix + j + 1,
      });
      added++;
    }
  } else if (midOld.length > 0 || midNew.length > 0) {
    const n = midOld.length;
    const m = midNew.length;
    const stride = m + 1;
    const dp = new Int32Array((n + 1) * stride);

    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= m; j++) {
        if (midOld[i - 1] === midNew[j - 1]) {
          dp[i * stride + j] = dp[(i - 1) * stride + (j - 1)] + 1;
        } else {
          const up = dp[(i - 1) * stride + j];
          const left = dp[i * stride + (j - 1)];
          dp[i * stride + j] = up > left ? up : left;
        }
      }
    }

    // Backtrack to build middle diff lines
    let i = n;
    let j = m;
    const midDiff: DiffLine[] = [];

    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && midOld[i - 1] === midNew[j - 1]) {
        midDiff.push({
          type: 'equal',
          text: midOld[i - 1],
          oldLine: prefix + i,
          newLine: prefix + j,
        });
        i--;
        j--;
      } else if (
        j > 0 &&
        (i === 0 || dp[i * stride + (j - 1)] >= dp[(i - 1) * stride + j])
      ) {
        midDiff.push({
          type: 'add',
          text: midNew[j - 1],
          newLine: prefix + j,
        });
        added++;
        j--;
      } else if (i > 0) {
        midDiff.push({
          type: 'remove',
          text: midOld[i - 1],
          oldLine: prefix + i,
        });
        removed++;
        i--;
      }
    }

    midDiff.reverse();
    for (let k = 0; k < midDiff.length; k++) {
      resultLines.push(midDiff[k]);
    }
  }

  // Add common suffix lines
  for (let k = 0; k < suffix; k++) {
    const oldIdx = oldLines.length - suffix + k;
    const newIdx = newLines.length - suffix + k;
    resultLines.push({
      type: 'equal',
      text: oldLines[oldIdx],
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
    });
  }

  return { lines: resultLines, added, removed, truncated };
}

/**
 * Computes a word-level token diff between two lines, preserving whitespace & punctuation.
 */
export function computeWordDiff(oldLine: string, newLine: string): WordSpan[] {
  if (oldLine === newLine) {
    return oldLine ? [{ type: 'equal', text: oldLine }] : [];
  }
  if (!oldLine) {
    return newLine ? [{ type: 'add', text: newLine }] : [];
  }
  if (!newLine) {
    return [{ type: 'remove', text: oldLine }];
  }

  const tokenPattern = /(\s+|[^\s\w]+)/;
  const rawTokensA = oldLine.split(tokenPattern).filter((t) => t.length > 0);
  const rawTokensB = newLine.split(tokenPattern).filter((t) => t.length > 0);

  if (rawTokensA.length * rawTokensB.length > 40_000) {
    return [
      { type: 'remove', text: oldLine },
      { type: 'add', text: newLine },
    ];
  }

  const n = rawTokensA.length;
  const m = rawTokensB.length;
  const stride = m + 1;
  const dp = new Int32Array((n + 1) * stride);

  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      if (rawTokensA[i - 1] === rawTokensB[j - 1]) {
        dp[i * stride + j] = dp[(i - 1) * stride + (j - 1)] + 1;
      } else {
        const up = dp[(i - 1) * stride + j];
        const left = dp[i * stride + (j - 1)];
        dp[i * stride + j] = up > left ? up : left;
      }
    }
  }

  let i = n;
  let j = m;
  const rawSpans: WordSpan[] = [];

  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && rawTokensA[i - 1] === rawTokensB[j - 1]) {
      rawSpans.push({ type: 'equal', text: rawTokensA[i - 1] });
      i--;
      j--;
    } else if (
      j > 0 &&
      (i === 0 || dp[i * stride + (j - 1)] >= dp[(i - 1) * stride + j])
    ) {
      rawSpans.push({ type: 'add', text: rawTokensB[j - 1] });
      j--;
    } else if (i > 0) {
      rawSpans.push({ type: 'remove', text: rawTokensA[i - 1] });
      i--;
    }
  }

  rawSpans.reverse();

  // Coalesce contiguous spans of identical type
  const coalesced: WordSpan[] = [];
  for (let k = 0; k < rawSpans.length; k++) {
    const span = rawSpans[k];
    const prev = coalesced[coalesced.length - 1];
    if (prev && prev.type === span.type) {
      prev.text += span.text;
    } else {
      coalesced.push({ type: span.type, text: span.text });
    }
  }

  return coalesced;
}

export interface SideBySideRow {
  left: DiffLine | null;
  right: DiffLine | null;
  wordOld?: WordSpan[];
  wordNew?: WordSpan[];
}

/**
 * Pairs contiguous remove + add hunks row-by-row for side-by-side rendering.
 * Computes wordOld/wordNew when a row has both left (remove) and right (add).
 */
export function pairDiffLinesForSideBySide(lines: DiffLine[]): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const line = lines[idx];

    if (line.type === 'equal') {
      rows.push({ left: line, right: line });
      idx++;
      continue;
    }

    // Collect contiguous hunk of remove and add lines
    const removes: DiffLine[] = [];
    const adds: DiffLine[] = [];

    while (idx < lines.length && lines[idx].type !== 'equal') {
      if (lines[idx].type === 'remove') {
        removes.push(lines[idx]);
      } else if (lines[idx].type === 'add') {
        adds.push(lines[idx]);
      }
      idx++;
    }

    const maxLen = Math.max(removes.length, adds.length);
    for (let k = 0; k < maxLen; k++) {
      const left = removes[k] ?? null;
      const right = adds[k] ?? null;

      let wordOld: WordSpan[] | undefined;
      let wordNew: WordSpan[] | undefined;

      if (left && right) {
        const spans = computeWordDiff(left.text, right.text);
        wordOld = spans
          .filter((s) => s.type !== 'add')
          .map((s) => ({ type: s.type, text: s.text }));
        wordNew = spans
          .filter((s) => s.type !== 'remove')
          .map((s) => ({ type: s.type, text: s.text }));
      }

      rows.push({ left, right, wordOld, wordNew });
    }
  }

  return rows;
}

/**
 * Compares snapshot metadata and current note state to generate human-readable badges.
 */
export function summarizeMetadataChanges(
  snapshotMeta: Record<string, unknown> | null | undefined,
  currentNote: { type: string; tags: string[]; pinned: boolean; archived: boolean }
): string[] {
  if (!snapshotMeta || typeof snapshotMeta !== 'object') {
    return [];
  }

  const changes: string[] = [];

  // Type change
  if (
    typeof snapshotMeta.type === 'string' &&
    snapshotMeta.type &&
    snapshotMeta.type !== currentNote.type
  ) {
    changes.push(`Type: ${snapshotMeta.type} → ${currentNote.type}`);
  }

  // Tags change
  if (Array.isArray(snapshotMeta.tags)) {
    const snapTags = new Set(
      snapshotMeta.tags.filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean)
    );
    const currTags = new Set(
      (currentNote.tags || []).map((t) => t.trim()).filter(Boolean)
    );

    const addedTags: string[] = [];
    const removedTags: string[] = [];

    Array.from(currTags).forEach((t) => {
      if (!snapTags.has(t)) addedTags.push(t);
    });
    Array.from(snapTags).forEach((t) => {
      if (!currTags.has(t)) removedTags.push(t);
    });

    addedTags.sort().forEach((t) => changes.push(`+tag: ${t}`));
    removedTags.sort().forEach((t) => changes.push(`-tag: ${t}`));
  }

  // Pinned change
  if (
    typeof snapshotMeta.pinned === 'boolean' &&
    snapshotMeta.pinned !== currentNote.pinned
  ) {
    changes.push(`Pinned: ${snapshotMeta.pinned ? 'Yes' : 'No'} → ${currentNote.pinned ? 'Yes' : 'No'}`);
  }

  // Archived change
  if (
    typeof snapshotMeta.archived === 'boolean' &&
    snapshotMeta.archived !== currentNote.archived
  ) {
    changes.push(`Archived: ${snapshotMeta.archived ? 'Yes' : 'No'} → ${currentNote.archived ? 'Yes' : 'No'}`);
  }

  return changes;
}

/**
 * Groups snapshots by relative calendar bucket: Today, Yesterday, Earlier this week, Older.
 */
export function groupSnapshotsByDate<T extends { savedAt: number }>(
  snapshots: readonly T[],
  nowMs = Date.now()
): Array<{ label: string; items: T[] }> {
  const now = new Date(nowMs);
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
  const startOfWeek = startOfToday - 6 * 24 * 60 * 60 * 1000;

  const today: T[] = [];
  const yesterday: T[] = [];
  const earlierThisWeek: T[] = [];
  const older: T[] = [];

  for (let idx = 0; idx < snapshots.length; idx++) {
    const s = snapshots[idx];
    if (s.savedAt >= startOfToday) {
      today.push(s);
    } else if (s.savedAt >= startOfYesterday) {
      yesterday.push(s);
    } else if (s.savedAt >= startOfWeek) {
      earlierThisWeek.push(s);
    } else {
      older.push(s);
    }
  }

  const groups: Array<{ label: string; items: T[] }> = [];
  if (today.length > 0) groups.push({ label: 'Today', items: today });
  if (yesterday.length > 0) groups.push({ label: 'Yesterday', items: yesterday });
  if (earlierThisWeek.length > 0) groups.push({ label: 'Earlier this week', items: earlierThisWeek });
  if (older.length > 0) groups.push({ label: 'Older', items: older });

  return groups;
}
