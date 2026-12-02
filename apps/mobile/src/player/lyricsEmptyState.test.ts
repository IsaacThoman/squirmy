import { ApiError } from '@squirmy/client-core';
import type { Lyrics } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { lyricsEmptyState } from './lyricsEmptyState';

const query = (parts: Partial<Parameters<typeof lyricsEmptyState>[0]> = {}) => ({
  data: undefined, error: null, isError: false, isPending: false, fetchStatus: 'idle', ...parts,
});
const answer = (parts: Partial<Lyrics> = {}): Lyrics => ({ trackId: 't', synced: null, plain: null, instrumental: false, source: 'lrclib', lines: [], ...parts });

describe('lyricsEmptyState', () => {
  it('waits while the lyrics load', () => {
    expect(lyricsEmptyState(query({ isPending: true, fetchStatus: 'fetching' }), true)).toBeNull();
  });

  it('waits rather than saying none before anything said so', () => {
    // Never looked up: the server is about to look.
    expect(lyricsEmptyState(query({ isPending: true, fetchStatus: 'fetching' }), null)).toBeNull();
    // The server is still looking.
    expect(lyricsEmptyState(query({ data: answer({ pending: true }), fetchStatus: 'idle' }), null)).toBeNull();
    // The track's summary is not in yet, so its lyrics are not asked for.
    expect(lyricsEmptyState(query({ isPending: true }), undefined)).toBeNull();
  });

  it('says none once the server, the track or a kept copy did', () => {
    expect(lyricsEmptyState(query({ data: null }), null)?.title).toBe('No lyrics available');
    expect(lyricsEmptyState(query({ isPending: true }), false)?.title).toBe('No lyrics available');
  });

  it('tells an instrumental from a song without lyrics', () => {
    expect(lyricsEmptyState(query({ data: answer({ instrumental: true }) }), true)?.title).toBe('Instrumental');
    expect(lyricsEmptyState(query({ data: answer() }), true)?.title).toBe('No lyrics available');
  });

  it('says the request failed, with Try again when it can help, also while it waits for the connection', () => {
    expect(lyricsEmptyState(query({ isError: true, error: new ApiError(0, 'network_error', 'offline') }), true)).toMatchObject({ title: 'Couldn’t load lyrics', retry: true });
    expect(lyricsEmptyState(query({ isPending: true, fetchStatus: 'paused' }), true)).toMatchObject({ title: 'Couldn’t load lyrics', icon: 'wifi.exclamationmark' });
    expect(lyricsEmptyState(query({ isError: true, error: new ApiError(404, 'not_found', 'gone') }), true)).toMatchObject({ retry: false });
  });
});
