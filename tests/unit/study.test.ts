import { describe, expect, it } from 'vitest';
import {
  buildReviewForecast,
  dueCardCount,
  estimateReviewMinutes,
  formatDurationSeconds,
  formatIntervalDays,
  isCardDue,
  previewNextInterval,
  segmentIndexAtOffset,
  splitScriptSegments,
} from '@/lib/study';

describe('study helpers', () => {
  it('previews the next interval with the same math as the rating API', () => {
    const fresh = { easeFactor: 2.5, intervalDays: 1 };
    expect(previewNextInterval(fresh, 'again')).toEqual({ easeFactor: 2.3, intervalDays: 1 });
    expect(previewNextInterval(fresh, 'good')).toEqual({ easeFactor: 2.5, intervalDays: 3 });
    expect(previewNextInterval(fresh, 'easy')).toEqual({ easeFactor: 2.65, intervalDays: 3 });

    const mature = { easeFactor: 2.5, intervalDays: 10 };
    expect(previewNextInterval(mature, 'good')).toEqual({ easeFactor: 2.5, intervalDays: 25 });
    expect(previewNextInterval(mature, 'easy')).toEqual({
      easeFactor: 2.65,
      intervalDays: 34,
    });
    // Ease stays clamped within the server bounds.
    expect(previewNextInterval({ easeFactor: 1.3, intervalDays: 1 }, 'again').easeFactor).toBe(1.3);
    expect(previewNextInterval({ easeFactor: 3, intervalDays: 1 }, 'easy').easeFactor).toBe(3);
  });

  it('formats intervals compactly', () => {
    expect(formatIntervalDays(1)).toBe('1d');
    expect(formatIntervalDays(12)).toBe('12d');
    expect(formatIntervalDays(30)).toBe('1mo');
    expect(formatIntervalDays(90)).toBe('3mo');
    expect(formatIntervalDays(365)).toBe('1y');
    expect(formatIntervalDays(540)).toBe('1.5y');
  });

  it('detects due cards with a one-hour grace window', () => {
    const now = new Date('2026-12-28T12:00:00Z').getTime();
    expect(isCardDue({ nextReviewAt: now - 1000 }, now)).toBe(true);
    expect(isCardDue({ nextReviewAt: now + 30 * 60_000 }, now)).toBe(true);
    expect(isCardDue({ nextReviewAt: now + 2 * 3600_000 }, now)).toBe(false);
    expect(
      dueCardCount(
        [
          { nextReviewAt: now - 1 },
          { nextReviewAt: now + 10 * 60_000 },
          { nextReviewAt: now + 5 * 3600_000 },
        ],
        now
      )
    ).toBe(2);
  });

  it('buckets upcoming reviews into a 7-day forecast', () => {
    const base = new Date();
    base.setHours(12, 0, 0, 0);
    const now = base.getTime();
    const day = 86_400_000;
    const forecast = buildReviewForecast(
      [
        { nextReviewAt: now - day }, // overdue -> today
        { nextReviewAt: now + 3600_000 }, // today
        { nextReviewAt: now + day }, // tomorrow
        { nextReviewAt: now + day * 2 }, // +2 days
        { nextReviewAt: now + day * 9 }, // beyond window
      ],
      7,
      now
    );
    expect(forecast).toHaveLength(7);
    expect(forecast[0]).toMatchObject({ label: 'Today', count: 2, isToday: true });
    expect(forecast[1].count).toBe(1);
    expect(forecast[2].count).toBe(1);
    expect(forecast.reduce((sum, d) => sum + d.count, 0)).toBe(4);
  });

  it('estimates review time', () => {
    expect(estimateReviewMinutes(0)).toBe(0);
    expect(estimateReviewMinutes(1)).toBe(1);
    expect(estimateReviewMinutes(10)).toBe(3);
  });

  it('splits narration into sentences with offsets and finds the active segment', () => {
    const script = 'First idea here. Second idea! Third question? Last bit';
    const segments = splitScriptSegments(script);
    expect(segments.map((s) => s.text)).toEqual([
      'First idea here.',
      'Second idea!',
      'Third question?',
      'Last bit',
    ]);
    for (const seg of segments) {
      expect(script.slice(seg.start, seg.end)).toBe(seg.text);
    }
    expect(segmentIndexAtOffset(segments, 0)).toBe(0);
    expect(segmentIndexAtOffset(segments, segments[1].start)).toBe(1);
    expect(segmentIndexAtOffset(segments, script.length + 10)).toBe(3);
    expect(segmentIndexAtOffset([], 5)).toBe(-1);
    expect(splitScriptSegments('   ')).toEqual([]);
  });

  it('formats durations', () => {
    expect(formatDurationSeconds(0)).toBe('0:00');
    expect(formatDurationSeconds(65)).toBe('1:05');
    expect(formatDurationSeconds(125)).toBe('2:05');
  });
});
