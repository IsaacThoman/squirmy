import { describe, expect, it } from 'vitest';
import { firstSongs } from './firstSongs';

const disc = (number: number, count: number) => ({ disc: number, tracks: Array.from({ length: count }, (_, index) => ({ id: `${number}-${index}` })) });

describe('firstSongs', () => {
  it('keeps every disc without a limit', () => {
    const discs = [disc(1, 3), disc(2, 4)];
    expect(firstSongs(discs, undefined)).toBe(discs);
  });

  it('cuts the album at the limit, across discs, leaving the discs past it out', () => {
    const discs = [disc(1, 3), disc(2, 4), disc(3, 2)];
    const kept = firstSongs(discs, 5);
    expect(kept.map(item => item.tracks.length)).toEqual([3, 2]);
    expect(kept[0]).toBe(discs[0]);
  });
});
