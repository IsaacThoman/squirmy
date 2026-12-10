import { describe, expect, it } from 'vitest';
import { loadFailureMessage } from '../data/errors';
import { lyricsEmptyState } from '../player/lyricsEmptyState';
import { emptyCustomMix, emptyHistory, emptyLiked, emptyMix, emptyPlaylist } from './listEmpty';
import { stateTitle } from './stateTitle';

describe('stateTitle', () => {
  it('puts the shared sentence-case titles in title case', () => {
    expect(stateTitle(emptyPlaylist('ios').title)).toBe('No Songs Yet');
    expect(stateTitle(emptyLiked('phone').title)).toBe('No Liked Songs Yet');
    expect(stateTitle(emptyMix.title)).toBe('Nothing in This Mix Plays Right Now');
    expect(stateTitle(emptyCustomMix.title)).toBe('No Songs Fit This Mix Right Now');
    expect(stateTitle(emptyHistory.title)).toBe('Nothing Played Yet');
    expect(stateTitle('Still looking for the songs')).toBe('Still Looking for the Songs');
    expect(stateTitle('Not available')).toBe('Not Available');
  });

  it('titles a failure, and lyrics none or failed', () => {
    expect(stateTitle(loadFailureMessage(null, 'your music').title)).toBe('Couldn’t Load Your Music');
    expect(stateTitle(loadFailureMessage(null, 'this server’s music').title)).toBe('Couldn’t Load This Server’s Music');
    const query = { error: null, isError: false, isPending: false, fetchStatus: 'idle' };
    expect(stateTitle(lyricsEmptyState({ ...query, data: null }, false)!.title)).toBe('No Lyrics Available');
    expect(stateTitle(lyricsEmptyState({ ...query, isError: true }, true)!.title)).toBe('Couldn’t Load Lyrics');
  });

  it('leaves names and titles already in title case as written', () => {
    expect(stateTitle('Couldn’t load bôa')).toBe('Couldn’t Load bôa');
    expect(stateTitle('Couldn’t load dream pop')).toBe('Couldn’t Load dream pop');
    expect(stateTitle('Something Went Wrong')).toBe('Something Went Wrong');
    expect(stateTitle('Nothing on this iPad matches')).toBe('Nothing on This iPad Matches');
  });
});
