import { describe, expect, it } from 'vitest';
import { formatCell, ticks } from './format';

describe('formatCell', () => {
  it('leaves years and ids unseparated and writes NULL', () => {
    expect(formatCell(2012, { name: 'year', type: 'number' })).toBe('2012');
    expect(formatCell(23657, { name: 'raceId', type: 'number' })).toBe('23657');
    expect(formatCell(23657, { name: 'pit_stops', type: 'number' })).toBe('23,657');
    expect(formatCell(null)).toBe('NULL');
  });
});
describe('ticks', () => {
  it('covers zero and the largest value', () => {
    const t = ticks(0, 37);
    expect(t[0]).toBe(0);
    expect(t[t.length - 1]).toBeGreaterThanOrEqual(37);
  });
});
