import type { Flashcard } from './types';

export type StudyRating = 'again' | 'good' | 'easy';

const MIN_EASE = 1.3;
const MAX_EASE = 3.0;
const MAX_INTERVAL_DAYS = 3650;
const DAY_MS = 86_400_000;
const DUE_GRACE_MS = 3_600_000;

/**
 * Mirror of the server's flashcard rating algorithm so the UI can preview the
 * next interval before the user commits to a rating.
 */
export function previewNextInterval(
  card: Pick<Flashcard, 'easeFactor' | 'intervalDays'>,
  rating: StudyRating
): { easeFactor: number; intervalDays: number } {
  let ease = Number(card.easeFactor || 2.5);
  let interval = Number(card.intervalDays || 1);
  if (!Number.isFinite(ease)) ease = 2.5;
  if (!Number.isFinite(interval)) interval = 1;

  if (rating === 'again') {
    interval = 1;
    ease = Math.max(MIN_EASE, ease - 0.2);
  } else if (rating === 'good') {
    interval = Math.max(1, Math.round(interval * ease));
  } else {
    ease = Math.min(MAX_EASE, ease + 0.15);
    interval = Math.max(2, Math.round(interval * ease * 1.3));
  }

  ease = Math.min(MAX_EASE, Math.max(MIN_EASE, ease));
  interval = Math.min(MAX_INTERVAL_DAYS, Math.max(1, interval));
  return { easeFactor: ease, intervalDays: interval };
}

/** Compact interval label such as 1d, 12d, 2mo, 1y. */
export function formatIntervalDays(days: number): string {
  const d = Math.max(1, Math.round(Number.isFinite(days) ? days : 1));
  if (d === 1) return '1d';
  if (d < 30) return `${d}d`;
  if (d < 365) return `${Math.round(d / 30)}mo`;
  const years = d / 365;
  return `${Number.isInteger(years) ? years : years.toFixed(1)}y`;
}

export function isCardDue(card: Pick<Flashcard, 'nextReviewAt'>, now = Date.now()): boolean {
  return Number.isFinite(card.nextReviewAt) && card.nextReviewAt <= now + DUE_GRACE_MS;
}

export function dueCardCount(
  cards: readonly Pick<Flashcard, 'nextReviewAt'>[],
  now = Date.now()
): number {
  let count = 0;
  for (const card of cards) if (isCardDue(card, now)) count += 1;
  return count;
}

export interface ForecastDay {
  label: string;
  count: number;
  isToday: boolean;
}

/** Bucket upcoming reviews into today + the next `days - 1` calendar days. */
export function buildReviewForecast(
  cards: readonly Pick<Flashcard, 'nextReviewAt'>[],
  days = 7,
  now = Date.now()
): ForecastDay[] {
  const count = Math.max(1, Math.min(14, Math.round(days)));
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const buckets = Array.from({ length: count }, () => 0);
  for (const card of cards) {
    if (!Number.isFinite(card.nextReviewAt)) continue;
    const dayIdx = Math.floor((card.nextReviewAt - start.getTime()) / DAY_MS);
    if (dayIdx <= 0) buckets[0] += 1;
    else if (dayIdx < count) buckets[dayIdx] += 1;
  }
  return buckets.map((n, i) => {
    const date = new Date(start.getTime() + i * DAY_MS);
    return {
      label: i === 0 ? 'Today' : date.toLocaleDateString(undefined, { weekday: 'short' }),
      count: n,
      isToday: i === 0,
    };
  });
}

/** Rough time estimate for a review session (~18 seconds per card). */
export function estimateReviewMinutes(cardCount: number): number {
  if (cardCount <= 0) return 0;
  return Math.max(1, Math.round((cardCount * 18) / 60));
}

export interface ScriptSegment {
  text: string;
  /** Character offsets into the original script string. */
  start: number;
  end: number;
}

/** Split a narration script into sentence-ish segments for highlighting/seek. */
export function splitScriptSegments(script: string): ScriptSegment[] {
  const clean = String(script || '').trim();
  if (!clean) return [];
  const segments: ScriptSegment[] = [];
  const re = /[^.!?]+(?:[.!?]+(?:\s+|$)|$)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(clean)) !== null) {
    const raw = match[0];
    const text = raw.trim();
    if (!text) continue;
    const leading = raw.length - raw.trimStart().length;
    const start = match.index + leading;
    segments.push({ text, start, end: start + text.length });
  }
  return segments.length > 0
    ? segments
    : [{ text: clean, start: 0, end: clean.length }];
}

export function segmentIndexAtOffset(
  segments: readonly ScriptSegment[],
  offset: number
): number {
  if (segments.length === 0) return -1;
  const pos = Math.max(0, offset);
  for (let i = 0; i < segments.length; i += 1) {
    if (pos <= segments[i].end) return i;
  }
  return segments.length - 1;
}

export function formatDurationSeconds(totalSeconds: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
