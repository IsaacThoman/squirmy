import { ApiError } from '@squirmy/client-core';
import { describe, expect, it } from 'vitest';
import { lyricsEmptyState } from './lyricsEmptyState';

const query = (parts: Partial<Parameters<typeof lyricsEmptyState>[0]> = {}) => ({
  data: undefined, error: null, isError: false, isPending: false, isLoading: false, fetchStatus: 'idle', ...parts,
});

describe('lyricsEmptyState', () => {
  it('waits while the lyrics load', () => {
    expect(lyricsEmptyState(query({ isPending: true, isLoading: true, fetchStatus: 'fetching' }))).toBeNull();
  });

  it('tells an instrumental from a song without lyrics', () => {
    expect(lyricsEmptyState(query({ data: { instrumental: true } }))?.title).toBe('Instrumental');
    expect(lyricsEmptyState(query({ data: { instrumental: false } }))?.title).toBe('No lyrics available');
  });

  it('says the request failed, with Try again when it can help, also while it waits for the connection', () => {
    expect(lyricsEmptyState(query({ isError: true, error: new ApiError(0, 'network_error', 'offline') }))).toMatchObject({ title: 'Couldn’t load lyrics', retry: true });
    expect(lyricsEmptyState(query({ isPending: true, fetchStatus: 'paused' }))).toMatchObject({ title: 'Couldn’t load lyrics', icon: 'wifi.exclamationmark' });
    expect(lyricsEmptyState(query({ isError: true, error: new ApiError(404, 'not_found', 'gone') }))).toMatchObject({ retry: false });
  });
});
