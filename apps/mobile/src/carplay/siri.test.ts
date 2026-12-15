import type { ApiClient } from '@squirmy/client-core';
import type { SearchResponse, TrackSummary } from '@squirmy/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { PlaybackActions } from '../playback';
import { playMedia, resolveMedia } from './siri';

const track: TrackSummary = {
  id: 'track-id', mbid: null, title: 'Night Drive', artistCredit: 'The Band', artists: [], durationMs: 180_000,
  album: null, disc: 1, position: 1, availability: 'server', liked: false, explicit: null, hasLyrics: false, inLibrary: false, rating: null, blocked: false,
};

function setup() {
  const library = {
    artists: [], albums: [], tracks: [track], provider: null, top: { type: 'track', id: track.id, score: 3 }, ranked: [{ type: 'track', id: track.id, score: 1 }],
  } satisfies SearchResponse['library'];
  const find = vi.fn(async (): Promise<SearchResponse> => ({ library, catalog: null, catalogStatus: 'ready' }));
  const playHere = vi.fn(() => true);
  const resumeHere = vi.fn(() => true);
  return {
    context: {
      api: { search: { find } } as unknown as ApiClient,
      actions: { playHere, resumeHere } as unknown as PlaybackActions,
      offline: false, viewer: null, canPlay: () => true, isCurrent: () => true, signal: new AbortController().signal,
    },
    find, playHere, resumeHere,
  };
}

const request = { id: 'request', resolve: false, expiresAt: Number.MAX_SAFE_INTEGER };

describe('Siri media playback', () => {
  it('requests server-wide results for external accounts', async () => {
    const { context, find } = setup();
    Object.assign(context.api, { external: {} });
    await resolveMedia({ ...request, query: track.title, mediaType: 'track' }, context);
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ scope: 'server' }), { signal: context.signal });
  });

  it('uses the existing search and starts a playable match on the phone', async () => {
    const { context, find, playHere } = setup();
    await expect(playMedia({ ...request, query: 'Night Drive', mediaType: 'track' }, context)).resolves.toBe(true);
    expect(find).toHaveBeenCalledWith({ q: 'Night Drive', type: 'track', limit: 12 }, { signal: context.signal });
    expect(playHere).toHaveBeenCalledWith([track], expect.objectContaining({
      start: 0, context: { type: 'search', id: null, title: 'Night Drive' },
    }));
  });

  it('resolves a playable item for Siri without starting it', async () => {
    const { context, playHere } = setup();
    const requestForTrack = { ...request, query: track.title, mediaType: 'track', resolve: true };
    await expect(resolveMedia(requestForTrack, context)).resolves.toEqual({ id: track.id, type: 'track', title: track.title });
    await expect(resolveMedia(requestForTrack, { ...context, canPlay: () => false })).resolves.toBeUndefined();
    expect(playHere).not.toHaveBeenCalled();
  });

  it('plays the item Siri resolved by its identifier', async () => {
    const { context, find, playHere } = setup();
    const lookup = vi.fn(async () => track);
    const api = { ...context.api, catalog: { track: lookup } } as unknown as ApiClient;
    await expect(playMedia({ ...request, mediaId: track.id, mediaType: 'track' }, { ...context, api })).resolves.toBe(true);
    expect(lookup).toHaveBeenCalledWith(track.id);
    expect(find).not.toHaveBeenCalled();
    expect(playHere).toHaveBeenCalled();
  });

  it('resumes a saved session offline without searching', async () => {
    const { context, find, resumeHere } = setup();
    await expect(playMedia({ ...request, resume: true }, { ...context, offline: true })).resolves.toBe(true);
    expect(resumeHere).toHaveBeenCalledOnce();
    expect(find).not.toHaveBeenCalled();
  });

  it('drops a result resolved after the account or request changes', async () => {
    const { context, find, playHere } = setup();
    let current = true;
    find.mockImplementationOnce(async () => {
      current = false;
      return { library: { artists: [], albums: [], tracks: [track], provider: null, top: null, ranked: [] }, catalog: null, catalogStatus: 'ready' };
    });
    await expect(playMedia({ ...request, query: track.title }, { ...context, isCurrent: () => current })).resolves.toBe(false);
    expect(playHere).not.toHaveBeenCalled();
  });
});
