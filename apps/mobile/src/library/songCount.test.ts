import { describe, expect, it } from 'vitest';
import { songCount } from './songCount';

const tracks = (count: number, durationMs = 180_000) => Array.from({ length: count }, () => ({ durationMs }));

describe('songCount', () => {
  // The phone's header shows the count as written, in the sentence case of the lines above it.
  it('counts the songs and their length in sentence case', () => {
    expect(songCount(tracks(14), 38 * 60_000)).toBe('14 songs · 38 min');
    expect(songCount(tracks(1, 200_000))).toBe('1 song · 3 min');
  });

  it('says a list still to load has more songs, without a length', () => {
    expect(songCount(tracks(60), undefined, false)).toBe('60+ songs');
  });
});
