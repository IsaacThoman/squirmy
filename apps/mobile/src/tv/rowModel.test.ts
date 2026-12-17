import { describe, expect, it } from 'vitest';
import { nowIndicatorMode, songRowA11yLabel, songRowSecondLine } from './rowModel';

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

  it('has none for a row by the album’s own artist or blank inputs', () => {
    expect(songRowSecondLine({ loading: 'none' })).toBeUndefined();
    expect(songRowSecondLine({ credit: '   ', addedBy: '  ', loading: 'none' })).toBeUndefined();
  });
});

describe('songRowA11yLabel', () => {
  it('joins non-empty song metadata cleanly without repeated whitespace', () => {
    expect(songRowA11yLabel({
      title: 'Kids',
      credit: 'MGMT',
      addedBy: 'Sam',
      explicit: true,
      unavailable: null,
    })).toBe('Kids, MGMT, Added by Sam, Explicit');
    expect(songRowA11yLabel({
      title: '  Blue  Hour ',
      credit: '',
      addedBy: '   ',
      explicit: false,
      unavailable: 'Unavailable offline',
    })).toBe('Blue Hour, Unavailable offline');
  });
});
