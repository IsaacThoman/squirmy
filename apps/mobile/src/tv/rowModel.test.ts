import { describe, expect, it } from 'vitest';
import { nowIndicatorMode, songRowSecondLine } from './rowModel';

describe('nowIndicatorMode', () => {
  it('spins while the song waits for its audio, playing or not', () => {
    expect(nowIndicatorMode({ playing: true, loading: true })).toBe('loading');
    expect(nowIndicatorMode({ playing: false, loading: true })).toBe('loading');
  });

  it('moves the bars while it plays and holds them still while it is paused', () => {
    expect(nowIndicatorMode({ playing: true, loading: false })).toBe('playing');
    expect(nowIndicatorMode({ playing: false, loading: false })).toBe('paused');
  });
});

describe('songRowSecondLine', () => {
  it('says the song is still loading in place of its credit, as the phone’s rows do', () => {
    expect(songRowSecondLine({ credit: 'MGMT', loading: 'slow' })).toBe('Still loading…');
    expect(songRowSecondLine({ credit: 'MGMT', loading: 'loading' })).toBe('MGMT');
  });

  it('names who added a song to a collaborative playlist after the credit', () => {
    expect(songRowSecondLine({ credit: 'MGMT', addedBy: 'Sam', loading: 'none' })).toBe('MGMT · Added by Sam');
    expect(songRowSecondLine({ addedBy: 'Sam', loading: 'none' })).toBe('Added by Sam');
  });

  it('has none for a row by the album’s own artist', () => {
    expect(songRowSecondLine({ loading: 'none' })).toBeUndefined();
  });
});
