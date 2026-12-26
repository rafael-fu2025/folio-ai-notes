import { describe, expect, it } from 'vitest';
import {
  computeLineDiff,
  computeWordDiff,
  groupSnapshotsByDate,
  pairDiffLinesForSideBySide,
  summarizeMetadataChanges,
} from '@/lib/noteDiff';

describe('computeLineDiff', () => {
  it('returns empty result when both texts are empty', () => {
    const res = computeLineDiff('', '');
    expect(res).toEqual({ lines: [], added: 0, removed: 0, truncated: false });
  });

  it('detects completely identical multi-line text', () => {
    const text = 'Line 1\nLine 2\nLine 3';
    const res = computeLineDiff(text, text);
    expect(res.added).toBe(0);
    expect(res.removed).toBe(0);
    expect(res.lines).toHaveLength(3);
    expect(res.lines.every((l) => l.type === 'equal')).toBe(true);
    expect(res.lines[0]).toEqual({ type: 'equal', text: 'Line 1', oldLine: 1, newLine: 1 });
    expect(res.lines[2]).toEqual({ type: 'equal', text: 'Line 3', oldLine: 3, newLine: 3 });
  });

  it('normalizes CRLF line endings', () => {
    const textOld = 'Line 1\r\nLine 2';
    const textNew = 'Line 1\nLine 2';
    const res = computeLineDiff(textOld, textNew);
    expect(res.added).toBe(0);
    expect(res.removed).toBe(0);
    expect(res.lines).toHaveLength(2);
  });

  it('handles single-line additions and deletions', () => {
    const oldText = 'Line 1\nLine 2\nLine 3';
    const newText = 'Line 1\nLine 2 modified\nLine 3';
    const res = computeLineDiff(oldText, newText);
    expect(res.added).toBe(1);
    expect(res.removed).toBe(1);
    expect(res.lines).toEqual([
      { type: 'equal', text: 'Line 1', oldLine: 1, newLine: 1 },
      { type: 'remove', text: 'Line 2', oldLine: 2 },
      { type: 'add', text: 'Line 2 modified', newLine: 2 },
      { type: 'equal', text: 'Line 3', oldLine: 3, newLine: 3 },
    ]);
  });

  it('handles appending lines at the end', () => {
    const oldText = 'Header\nBody';
    const newText = 'Header\nBody\nFooter 1\nFooter 2';
    const res = computeLineDiff(oldText, newText);
    expect(res.added).toBe(2);
    expect(res.removed).toBe(0);
    expect(res.lines).toHaveLength(4);
    expect(res.lines[2]).toEqual({ type: 'add', text: 'Footer 1', newLine: 3 });
    expect(res.lines[3]).toEqual({ type: 'add', text: 'Footer 2', newLine: 4 });
  });

  it('handles prepending lines at the start', () => {
    const oldText = 'Body\nFooter';
    const newText = 'Header\nBody\nFooter';
    const res = computeLineDiff(oldText, newText);
    expect(res.added).toBe(1);
    expect(res.removed).toBe(0);
    expect(res.lines[0]).toEqual({ type: 'add', text: 'Header', newLine: 1 });
    expect(res.lines[1]).toEqual({ type: 'equal', text: 'Body', oldLine: 1, newLine: 2 });
  });

  it('falls back to truncated removal + addition when matrix limits are exceeded', () => {
    const oldLines = Array.from({ length: 500 }, (_, i) => `old line ${i}`).join('\n');
    const newLines = Array.from({ length: 500 }, (_, i) => `new line ${i}`).join('\n');
    // Common prefix 'Prefix\n' and common suffix '\nSuffix'
    const oldText = `Prefix\n${oldLines}\nSuffix`;
    const newText = `Prefix\n${newLines}\nSuffix`;

    const res = computeLineDiff(oldText, newText, 900);
    expect(res.truncated).toBe(true);
    expect(res.lines[0]).toEqual({ type: 'equal', text: 'Prefix', oldLine: 1, newLine: 1 });
    expect(res.lines[res.lines.length - 1]).toEqual({
      type: 'equal',
      text: 'Suffix',
      oldLine: 502,
      newLine: 502,
    });
    expect(res.removed).toBe(500);
    expect(res.added).toBe(500);
  });
});

describe('computeWordDiff', () => {
  it('returns equal span for identical lines', () => {
    const spans = computeWordDiff('Hello world', 'Hello world');
    expect(spans).toEqual([{ type: 'equal', text: 'Hello world' }]);
  });

  it('handles empty line cases', () => {
    expect(computeWordDiff('', '')).toEqual([]);
    expect(computeWordDiff('Hello', '')).toEqual([{ type: 'remove', text: 'Hello' }]);
    expect(computeWordDiff('', 'World')).toEqual([{ type: 'add', text: 'World' }]);
  });

  it('identifies word-level typo and punctuation changes', () => {
    const spans = computeWordDiff('Ship Friday!', 'Ship Friday?');
    expect(spans).toEqual([
      { type: 'equal', text: 'Ship Friday' },
      { type: 'remove', text: '!' },
      { type: 'add', text: '?' },
    ]);
  });

  it('coalesces adjacent token diffs cleanly', () => {
    const spans = computeWordDiff('The quick brown fox', 'The fast brown dog');
    expect(spans).toEqual([
      { type: 'equal', text: 'The ' },
      { type: 'remove', text: 'quick' },
      { type: 'add', text: 'fast' },
      { type: 'equal', text: ' brown ' },
      { type: 'remove', text: 'fox' },
      { type: 'add', text: 'dog' },
    ]);
  });
});

describe('pairDiffLinesForSideBySide', () => {
  it('pairs equal lines symmetrically', () => {
    const lines = computeLineDiff('A\nB', 'A\nB').lines;
    const rows = pairDiffLinesForSideBySide(lines);
    expect(rows).toHaveLength(2);
    expect(rows[0].left?.text).toBe('A');
    expect(rows[0].right?.text).toBe('A');
  });

  it('pairs contiguous remove and add lines with word-level highlights', () => {
    const lines = computeLineDiff('Alpha version 1', 'Alpha version 2').lines;
    const rows = pairDiffLinesForSideBySide(lines);
    expect(rows).toHaveLength(1);
    expect(rows[0].left?.type).toBe('remove');
    expect(rows[0].right?.type).toBe('add');
    expect(rows[0].wordOld).toBeDefined();
    expect(rows[0].wordNew).toBeDefined();
    expect(rows[0].wordOld).toEqual([
      { type: 'equal', text: 'Alpha version ' },
      { type: 'remove', text: '1' },
    ]);
    expect(rows[0].wordNew).toEqual([
      { type: 'equal', text: 'Alpha version ' },
      { type: 'add', text: '2' },
    ]);
  });

  it('handles asymmetric remove and add hunk lengths', () => {
    const lines = computeLineDiff('A\nB\nC', 'A\nNew B\nB2\nB3\nC').lines;
    const rows = pairDiffLinesForSideBySide(lines);
    expect(rows).toHaveLength(5);
    // Row 0: Equal A
    expect(rows[0].left?.text).toBe('A');
    expect(rows[0].right?.text).toBe('A');
    // Row 1: Remove B vs Add New B (with word diff)
    expect(rows[1].left?.text).toBe('B');
    expect(rows[1].right?.text).toBe('New B');
    // Row 2: null vs Add B2
    expect(rows[2].left).toBeNull();
    expect(rows[2].right?.text).toBe('B2');
    // Row 3: null vs Add B3
    expect(rows[3].left).toBeNull();
    expect(rows[3].right?.text).toBe('B3');
    // Row 4: Equal C
    expect(rows[4].left?.text).toBe('C');
    expect(rows[4].right?.text).toBe('C');
  });
});

describe('summarizeMetadataChanges', () => {
  it('returns empty array when metadata is missing or unchanged', () => {
    expect(
      summarizeMetadataChanges(null, {
        type: 'General',
        tags: ['work'],
        pinned: false,
        archived: false,
      })
    ).toEqual([]);

    expect(
      summarizeMetadataChanges(
        { type: 'General', tags: ['work'], pinned: false, archived: false },
        { type: 'General', tags: ['work'], pinned: false, archived: false }
      )
    ).toEqual([]);
  });

  it('summarizes note type changes', () => {
    const badges = summarizeMetadataChanges(
      { type: 'Meeting' },
      { type: 'Document', tags: [], pinned: false, archived: false }
    );
    expect(badges).toContain('Type: Meeting → Document');
  });

  it('summarizes added and removed tags sorted alphabetically', () => {
    const badges = summarizeMetadataChanges(
      { tags: ['draft', 'work'] },
      { type: 'General', tags: ['work', 'release', 'qa'], pinned: false, archived: false }
    );
    expect(badges).toContain('+tag: qa');
    expect(badges).toContain('+tag: release');
    expect(badges).toContain('-tag: draft');
  });

  it('summarizes pinned and archived boolean changes', () => {
    const badges = summarizeMetadataChanges(
      { pinned: true, archived: false },
      { type: 'General', tags: [], pinned: false, archived: true }
    );
    expect(badges).toContain('Pinned: Yes → No');
    expect(badges).toContain('Archived: No → Yes');
  });
});

describe('groupSnapshotsByDate', () => {
  it('groups snapshots into Today, Yesterday, Earlier this week, and Older buckets', () => {
    const now = new Date('2026-12-24T12:00:00Z').getTime();
    const oneHourAgo = now - 3600 * 1000;
    const yesterday = new Date('2026-12-23T10:00:00Z').getTime();
    const threeDaysAgo = new Date('2026-12-21T10:00:00Z').getTime();
    const lastMonth = new Date('2026-11-15T10:00:00Z').getTime();

    const snapshots = [
      { id: '1', reason: 'Recent', savedAt: oneHourAgo },
      { id: '2', reason: 'Yesterday snap', savedAt: yesterday },
      { id: '3', reason: 'Weekly snap', savedAt: threeDaysAgo },
      { id: '4', reason: 'Old snap', savedAt: lastMonth },
    ];

    const grouped = groupSnapshotsByDate(snapshots, now);
    expect(grouped.map((g) => g.label)).toEqual([
      'Today',
      'Yesterday',
      'Earlier this week',
      'Older',
    ]);
    expect(grouped[0].items[0].id).toBe('1');
    expect(grouped[1].items[0].id).toBe('2');
    expect(grouped[2].items[0].id).toBe('3');
    expect(grouped[3].items[0].id).toBe('4');
  });

  it('omits empty date buckets', () => {
    const now = new Date('2026-12-24T12:00:00Z').getTime();
    const snapshots = [{ id: '1', reason: 'Only today', savedAt: now - 1000 }];
    const grouped = groupSnapshotsByDate(snapshots, now);
    expect(grouped).toHaveLength(1);
    expect(grouped[0].label).toBe('Today');
  });
});
