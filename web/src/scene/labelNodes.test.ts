import { describe, expect, it } from 'vitest';
import { labelRef, separate } from './labelNodes';

describe('labelRef', () => {
  it('gives the same callback for a label on every render, so that it is never re-attached', () => {
    expect(labelRef('table:races')).toBe(labelRef('table:races'));
    expect(labelRef('table:races')).not.toBe(labelRef('table:drivers'));
  });
});

describe('separate', () => {
  it('slides two names apart when they overlap, and leaves the others alone', () => {
    const plates = [{ x: 100, y: 50, w: 100, h: 40 }, { x: 170, y: 60, w: 100, h: 40 }, { x: 120, y: 200, w: 100, h: 40 }];
    separate(plates);
    expect(plates[1].x - plates[0].x).toBeGreaterThanOrEqual(100);
    expect(plates[2].x).toBe(120);
  });
  it('moves a name only a little, even if that is not enough', () => {
    const plates = [{ x: 100, y: 50, w: 200, h: 40 }, { x: 101, y: 50, w: 200, h: 40 }];
    separate(plates);
    expect(plates.map((p) => p.x)).toEqual([64, 137]);
  });
});
