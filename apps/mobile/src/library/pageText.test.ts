import { describe, expect, it } from 'vitest';
import { albumFooter, blockedArtistBody, discHeading, stationSubtitle } from './pageText';

describe('stationSubtitle', () => {
  it('says a station is starting, or that it could not start', () => {
    expect(stationSubtitle({ starting: 's', failures: new Set() }, 's')).toBe('Starting…');
    expect(stationSubtitle({ starting: null, failures: new Set(['s']) }, 's')).toBe('Couldn’t start');
    expect(stationSubtitle({ starting: 'other', failures: new Set() }, 's')).toBe('Station');
  });
});

describe('discHeading', () => {
  it('names the disc, with its title when it has one', () => {
    expect(discHeading({ disc: 2, title: null })).toBe('Disc 2');
    expect(discHeading({ disc: 2, title: 'Live' })).toBe('Disc 2 · Live');
  });
});

describe('albumFooter', () => {
  it('falls back to the release date’s year for the label line', () => {
    expect(albumFooter({ releaseDate: '1997-05-21', year: null, label: 'Parlophone' }).label).toBe('℗ 1997 Parlophone');
    expect(albumFooter({ releaseDate: null, year: 2001, label: 'Virgin' }).label).toBe('℗ 2001 Virgin');
    expect(albumFooter({ releaseDate: null, year: null, label: null })).toEqual({ date: null, label: null });
  });
});

it('names the blocked artist in the banner', () => {
  expect(blockedArtistBody('Ann')).toBe('Songs by Ann won’t play and will be skipped in queues, mixes, and autoplay.');
});
