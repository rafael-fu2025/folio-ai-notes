import { describe, expect, it } from 'vitest';
import {
  capsulePath,
  metaballBridgePath,
  organicPillPath,
  sampleLiquidTransition,
  type LiquidFrame,
  type PillRect,
} from '@/lib/liquidPillPath';

function hasBadNumber(path: string): boolean {
  return /NaN|Infinity|undefined/.test(path);
}

/** Extract all numeric tokens (both x and y) from a path's coordinate pairs. */
function pathNumbers(d: string): number[] {
  return (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
}

/** Every second number after the command letters is a y-coordinate in our emitted paths. */
function pathYValues(d: string): number[] {
  // Commands are M/C/L/A/Z; extract "x y" pairs after each command letter.
  const ys: number[] = [];
  const segments = d.split(/(?=[MCLAZ])/);
  for (const seg of segments) {
    const cmd = seg.trim()[0];
    if (cmd === 'M' || cmd === 'L') {
      const nums = pathNumbers(seg);
      if (nums.length >= 2) ys.push(nums[1]);
    } else if (cmd === 'C') {
      const nums = pathNumbers(seg);
      for (let i = 1; i < nums.length; i += 2) ys.push(nums[i]);
    }
  }
  return ys;
}

describe('capsulePath', () => {
  it('returns an empty string for degenerate or non-finite rects', () => {
    expect(capsulePath({ x: 0, y: 0, width: 0, height: 10 })).toBe('');
    expect(capsulePath({ x: 0, y: 0, width: 10, height: 0 })).toBe('');
    expect(capsulePath({ x: 0, y: 0, width: -10, height: 20 })).toBe('');
    expect(capsulePath({ x: NaN, y: 0, width: 10, height: 10 })).toBe('');
    expect(capsulePath({ x: 0, y: 0, width: Infinity, height: 10 })).toBe('');
  });

  it('emits a closed circle path for square rects', () => {
    const d = capsulePath({ x: 10, y: 20, width: 30, height: 30 });
    expect(d.startsWith('M ')).toBe(true);
    expect(d.endsWith(' Z')).toBe(true);
    expect(d).toContain('A 15.00 15.00 0 1 0');
    expect(hasBadNumber(d)).toBe(false);
  });

  it('emits a closed horizontal capsule path for wide rects', () => {
    const d = capsulePath({ x: 10, y: 20, width: 100, height: 30 });
    expect(d.startsWith('M ')).toBe(true);
    expect(d.endsWith(' Z')).toBe(true);
    expect(d).toContain('A 15.00 15.00 0 0 1');
    expect(hasBadNumber(d)).toBe(false);
  });
});

describe('metaballBridgePath', () => {
  const left: PillRect = { x: 0, y: 0, width: 90, height: 30 };
  const right: PillRect = { x: 120, y: 0, width: 90, height: 30 };

  it('returns one connected path when tension < 1 (left -> right and right -> left)', () => {
    const lr = metaballBridgePath(left, right, 0.4);
    expect(lr).toHaveLength(1);
    expect(hasBadNumber(lr[0])).toBe(false);

    const rl = metaballBridgePath(right, left, 0.4);
    expect(rl).toHaveLength(1);
    expect(hasBadNumber(rl[0])).toBe(false);
  });

  it('returns two separate capsule paths when tension >= 1', () => {
    const paths = metaballBridgePath(left, right, 1);
    expect(paths).toHaveLength(2);
    expect(paths[0]).toBe(capsulePath(left));
    expect(paths[1]).toBe(capsulePath(right));
  });

  it('merges overlapping same-row rects into a single capsule', () => {
    const overlapping: PillRect = { x: 50, y: 0, width: 90, height: 30 };
    const paths = metaballBridgePath(left, overlapping, 0.5);
    expect(paths).toHaveLength(1);
    expect(hasBadNumber(paths[0])).toBe(false);
  });

  it('handles 2-row flex-wrap rects without NaN/Infinity', () => {
    const lower: PillRect = { x: 0, y: 60, width: 90, height: 30 };
    const bridged = metaballBridgePath(lower, right, 0.4);
    expect(bridged).toHaveLength(1);
    expect(hasBadNumber(bridged[0])).toBe(false);

    const split = metaballBridgePath(lower, right, 0.75);
    expect(split).toHaveLength(2);
    for (const d of split) expect(hasBadNumber(d)).toBe(false);
  });
});

describe('sampleLiquidTransition', () => {
  const cases: Array<{ name: string; prev: PillRect; next: PillRect }> = [
    {
      name: 'adjacent step (left -> right)',
      prev: { x: 0, y: 0, width: 90, height: 30 },
      next: { x: 100, y: 0, width: 110, height: 30 },
    },
    {
      name: 'long wrap-around jump (Voice & Agent -> Audio Input)',
      prev: { x: 420, y: 0, width: 115, height: 30 },
      next: { x: 0, y: 0, width: 95, height: 30 },
    },
    {
      name: '2-row flex-wrap jump',
      prev: { x: 380, y: 0, width: 110, height: 30 },
      next: { x: 40, y: 38, width: 100, height: 30 },
    },
    {
      name: 'zero-distance (prev === next)',
      prev: { x: 50, y: 0, width: 100, height: 30 },
      next: { x: 50, y: 0, width: 100, height: 30 },
    },
  ];

  for (const { name, prev, next } of cases) {
    it(`stays numerically valid across dense samples: ${name}`, () => {
      const frames: Array<{ t: number; frame: LiquidFrame }> = [];
      for (let step = 0; step <= 50; step += 1) {
        const t = Math.round(step * 2) / 100;
        const frame = sampleLiquidTransition(prev, next, t);
        frames.push({ t, frame });
        for (const d of frame.paths) {
          expect(hasBadNumber(d)).toBe(false);
        }
        expect(Number.isFinite(frame.backdropOpacity)).toBe(true);
        expect(Number.isFinite(frame.headRect.x)).toBe(true);
        expect(Number.isFinite(frame.headRect.y)).toBe(true);
        expect(Number.isFinite(frame.headRect.width)).toBe(true);
        expect(Number.isFinite(frame.headRect.height)).toBe(true);
      }

      expect(frames[0].frame.paths).toEqual([capsulePath(prev)]);
      expect(frames[frames.length - 1].frame.paths).toEqual([capsulePath(next)]);
    });
  }

  it('hits stretch, detach, merge and settle phases for non-zero transitions', () => {
    const prev: PillRect = { x: 0, y: 0, width: 90, height: 30 };
    const next: PillRect = { x: 100, y: 0, width: 110, height: 30 };

    let sawStretch = false;
    let sawDetach = false;
    let sawMerge = false;
    let sawSettle = false;

    for (let step = 1; step < 50; step += 1) {
      const t = step / 50;
      const frame = sampleLiquidTransition(prev, next, t);
      if (frame.phase === 'stretch') {
        sawStretch = true;
        expect(frame.paths).toHaveLength(1);
      } else if (frame.phase === 'detach') {
        sawDetach = true;
        expect(frame.paths.length).toBeGreaterThanOrEqual(2);
      } else if (frame.phase === 'merge') {
        sawMerge = true;
        expect(frame.paths.length).toBeGreaterThanOrEqual(1);
      } else if (frame.phase === 'settle') {
        sawSettle = true;
        expect(frame.paths).toHaveLength(1);
      }
    }

    expect(sawStretch).toBe(true);
    expect(sawDetach).toBe(true);
    expect(sawMerge).toBe(true);
    expect(sawSettle).toBe(true);
  });

  it('fades the backdrop in after t = 0.70', () => {
    const prev: PillRect = { x: 0, y: 0, width: 90, height: 30 };
    const next: PillRect = { x: 100, y: 0, width: 110, height: 30 };
    expect(sampleLiquidTransition(prev, next, 0.5).backdropOpacity).toBe(0.35);
    expect(sampleLiquidTransition(prev, next, 0.99).backdropOpacity).toBeGreaterThan(0.9);
    expect(sampleLiquidTransition(prev, next, 1).backdropOpacity).toBe(1);
  });
});

describe('organicPillPath', () => {
  it('returns empty string for degenerate rects', () => {
    expect(organicPillPath({ x: 0, y: 0, width: 0, height: 24 })).toBe('');
    expect(organicPillPath({ x: 0, y: 0, width: 100, height: NaN })).toBe('');
  });

  it('returns a valid closed path and deforms visibly with bulges/skew/capStretch', () => {
    const rect: PillRect = { x: 10, y: 10, width: 100, height: 24 };
    const base = organicPillPath(rect);
    expect(base.startsWith('M ')).toBe(true);
    expect(base.endsWith(' Z')).toBe(true);
    expect(base).toContain('C ');
    expect(hasBadNumber(base)).toBe(false);

    const deformed = organicPillPath(rect, {
      leftBulge: 5,
      midBulge: 4,
      rightBulge: 6,
      skewX: 6,
      leftCapStretch: 1.4,
      rightCapStretch: 1.25,
    });
    expect(hasBadNumber(deformed)).toBe(false);
    expect(deformed).not.toBe(base);

    const baseYs = pathYValues(base);
    const deformedYs = pathYValues(deformed);
    const baseRange = Math.max(...baseYs) - Math.min(...baseYs);
    const deformedRange = Math.max(...deformedYs) - Math.min(...deformedYs);
    expect(deformedRange).toBeGreaterThan(baseRange + 4);
  });
});

describe('dramatic adjacent-pill transition', () => {
  const prev: PillRect = { x: 0, y: 0, width: 92, height: 24 };
  const next: PillRect = { x: 98, y: 0, width: 108, height: 24 };

  it('t = 0.36 (stretch) has a single cubic-bezier path with a pinched waist', () => {
    const frame = sampleLiquidTransition(prev, next, 0.36);
    expect(frame.phase).toBe('stretch');
    expect(frame.paths).toHaveLength(1);
    const d = frame.paths[0];
    expect(hasBadNumber(d)).toBe(false);
    expect(d).toContain('C ');
    // The top and bottom concave bridges pinch near midY = 12, so the waist
    // points (midX, 12 - waistHalf) and (midX, 12 + waistHalf) must be close.
    const ys = pathYValues(d);
    const nearMid = ys.filter((y) => Math.abs(y - 12) <= 6);
    expect(nearMid.length).toBeGreaterThanOrEqual(2);
    const waistSpread = Math.max(...nearMid) - Math.min(...nearMid);
    expect(waistSpread).toBeLessThan(6);
  });

  it('t = 0.48 (detach) splits into multiple detached liquid shapes', () => {
    const frame = sampleLiquidTransition(prev, next, 0.48);
    expect(frame.phase).toBe('detach');
    expect(frame.paths.length).toBeGreaterThanOrEqual(2);
    for (const d of frame.paths) expect(hasBadNumber(d)).toBe(false);
  });

  it('t = 0.78 (settle) deforms vertically outside the resting 0..24 bounds', () => {
    const frame = sampleLiquidTransition(prev, next, 0.78);
    expect(frame.phase).toBe('settle');
    expect(frame.paths).toHaveLength(1);
    const d = frame.paths[0];
    expect(hasBadNumber(d)).toBe(false);
    const ys = pathYValues(d);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const overflow = Math.max(0, 0 - minY) + Math.max(0, maxY - 24);
    expect(overflow).toBeGreaterThanOrEqual(2.5);
  });

  it('t = 1 exactly matches the resting capsule path', () => {
    expect(sampleLiquidTransition(prev, next, 1).paths).toEqual([capsulePath(next)]);
  });
});
