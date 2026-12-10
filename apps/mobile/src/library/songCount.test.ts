import { describe, expect, it } from 'vitest';
import { songCount, songCountSentence } from './songCount';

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

describe('songCountSentence', () => {
  it('words the count and length as Apple Music does under a list', () => {
    expect(songCountSentence(8, 7 * 60_000)).toBe('8 songs, 7 minutes');
    expect(songCountSentence(1, 40_000)).toBe('1 song, 1 minute');
    expect(songCountSentence(14, 64 * 60_000)).toBe('14 songs, 1 hour 4 minutes');
    expect(songCountSentence(30, 120 * 60_000)).toBe('30 songs, 2 hours');
    expect(songCountSentence(1200, 0)).toBe('1,200 songs');
  });

  it('says a list still loading has more', () => {
    expect(songCountSentence(60, 200 * 60_000, false)).toBe('60+ songs');
  });
});
