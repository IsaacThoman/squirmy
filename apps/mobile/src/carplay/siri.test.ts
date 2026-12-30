import type { ApiClient } from '@squirmy/client-core';
import type { SearchResponse, TrackSummary } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { DownloadManager } from '../downloads/manager';
import { LibraryIndex } from '../library-store/model';
import type { LibraryStore } from '../library-store/store';
import { album, artist, library, mix, page, track as song } from '../library-store/testRows';
import type { StreamingCache } from '../streamingCache/manager';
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
  const setRepeat = vi.fn();
  const enqueue = vi.fn(() => 'command');
  return {
    context: {
      api: { search: { find } } as unknown as ApiClient,
      actions: { playHere, resumeHere, enqueue, setRepeat } as unknown as PlaybackActions,
      offline: false, viewer: null, canPlay: () => true, isCurrent: () => true, signal: new AbortController().signal,
    },
    find, playHere, resumeHere, enqueue, setRepeat,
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
    expect(lookup).toHaveBeenCalledWith(track.id, {}, { signal: context.signal });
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

  it('chooses the playable result instead of a blocked artist or unavailable album', async () => {
    const { context, find } = setup();
    const blocked = { ...artist('1'), blocked: true };
    const forbidden = artist('2');
    const unavailable = album('3', [], { availability: 'none' });
    const onDemand = album('4', [], { availability: 'on_demand' });
    find.mockResolvedValueOnce({
      library: {
        artists: [blocked, forbidden], albums: [unavailable, onDemand], tracks: [track], provider: null,
        top: { type: 'artist', id: blocked.id, score: 3 }, ranked: [
          { type: 'artist', id: blocked.id, score: 1 }, { type: 'artist', id: forbidden.id, score: 0.95 },
          { type: 'album', id: unavailable.id, score: 0.9 }, { type: 'album', id: onDemand.id, score: 0.8 },
          { type: 'track', id: track.id, score: 0.25 },
        ],
      }, catalogStatus: 'ready', catalog: null,
    });
    const viewer = { role: 'member' as const, canAcquire: false, blockedArtistIds: [forbidden.id] };
    await expect(resolveMedia({ ...request, query: 'Night' }, { ...context, viewer })).resolves.toMatchObject({ id: track.id });
  });

  it.each(['mix', 'presetMix', 'artistMix'] as const)('keeps the %s route across resolve and play', async method => {
    const { context, find, playHere } = setup();
    const summary = mix('1', [], {
      name: 'Morning', trackCount: method === 'mix' ? 1 : 0, presetSlug: method === 'presetMix' ? 'mood:morning' : undefined,
      seed: method === 'artistMix' ? { type: 'artist', id: 'seed' } : null,
    });
    const lookup = vi.fn(async () => ({ ...summary, id: 'real', tracks: [track] }));
    Object.assign(context.api, { radio: { [method]: lookup } });
    find.mockResolvedValueOnce({
      library: { artists: [], albums: [], tracks: [], mixes: [summary], provider: null, top: null, ranked: [] },
      catalogStatus: 'ready', catalog: null,
    });
    const match = await resolveMedia({ ...request, resolve: true, query: summary.name }, context);
    expect(match).toMatchObject({ type: 'mix', title: summary.name });
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ scope: 'server' }), { signal: context.signal });
    expect(lookup).not.toHaveBeenCalled();
    expect(await playMedia({ ...request, mediaId: match?.id, mediaType: match?.type }, context)).toBe(true);
    expect(lookup).toHaveBeenCalledWith(method === 'mix' ? summary.id : method === 'presetMix' ? 'mood:morning' : 'seed', { signal: context.signal });
    expect(playHere).toHaveBeenCalledWith([track], { context: { type: 'mix', id: 'real', title: summary.name }, shuffle: undefined });
  });

  it('distinguishes a song called Favorites from the Liked Songs playlist and respects library scope', async () => {
    const { context, find } = setup();
    await expect(resolveMedia({ ...request, query: 'Favorites', mediaType: 'track', libraryOnly: true }, context))
      .resolves.toMatchObject({ id: track.id, type: 'track' });
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ catalog: false }), { signal: context.signal });
    await expect(resolveMedia({ ...request, query: 'Favorites', mediaType: 'playlist' }, context)).resolves.toMatchObject({ id: 'liked' });
    expect(find).toHaveBeenCalledOnce();
  });

  it('uses a mix search for genre or mood requests instead of an unrelated song', async () => {
    const { context, find } = setup();
    const preset = mix('mood', [], { name: 'Night Drive', presetSlug: 'mood:night' });
    find.mockResolvedValueOnce({
      library: { artists: [], albums: [], tracks: [track], mixes: [preset], provider: null,
        top: { type: 'track', id: track.id, score: 3 }, ranked: [] },
      catalogStatus: 'ready', catalog: null,
    });
    await expect(resolveMedia({ ...request, query: 'Night Drive', mediaType: 'mix' }, context))
      .resolves.toMatchObject({ type: 'mix', id: 'preset:mood:night' });
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ type: 'mix' }), { signal: context.signal });
  });

  it('only changes repeat and shuffle when explicitly requested', async () => {
    const { context, playHere, setRepeat } = setup();
    await playMedia({ ...request, query: track.title }, context);
    expect(playHere).toHaveBeenCalledWith([track], expect.objectContaining({ shuffle: undefined }));
    expect(setRepeat).not.toHaveBeenCalled();
    await playMedia({ ...request, query: track.title, shuffle: false, repeatMode: 'one' }, context);
    expect(playHere).toHaveBeenLastCalledWith([track], expect.objectContaining({ shuffle: false }));
    expect(setRepeat).toHaveBeenCalledWith('one');
  });

  it.each(['next', 'last'] as const)('enqueues %s without playing or resuming', async placement => {
    const { context, enqueue, playHere, resumeHere } = setup();
    expect(await playMedia({ ...request, query: track.title, placement }, context)).toBe(true);
    expect(enqueue).toHaveBeenCalledWith([track], placement);
    expect(await playMedia({ ...request, resume: true, placement }, context)).toBe(false);
    expect(playHere).not.toHaveBeenCalled();
    expect(resumeHere).not.toHaveBeenCalled();
  });

  it('loads all Liked Songs pages with the request signal, including external accounts', async () => {
    const { context, playHere } = setup();
    const first = Array.from({ length: 200 }, (_, i) => ({ ...track, id: String(i) }));
    const likes = vi.fn().mockResolvedValueOnce({ items: first, nextCursor: 'second' }).mockResolvedValueOnce({ items: [track], nextCursor: null });
    Object.assign(context.api, { external: {}, userdata: { likes } });
    expect(await playMedia({ ...request, query: 'My liked songs' }, context)).toBe(true);
    const signal = likes.mock.calls[0]![2].signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(likes).toHaveBeenLastCalledWith('track', { limit: 200, cursor: 'second' }, { signal });
    expect(playHere).toHaveBeenCalledWith([...first, track], expect.any(Object));
  });

  it('cancels a stalled second page early enough to start the loaded Liked Songs', async () => {
    vi.useFakeTimers();
    try {
      const { context, playHere } = setup();
      const likes = vi.fn().mockResolvedValueOnce({ items: [track], nextCursor: 'second' })
        .mockImplementationOnce((_, __, { signal }) => new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('cancelled')));
        }));
      Object.assign(context.api, { userdata: { likes } });
      const playback = playMedia({ ...request, expiresAt: Date.now() + 3000, mediaId: 'liked' }, context);
      await vi.advanceTimersByTimeAsync(1500);
      await expect(playback).resolves.toBe(true);
      expect(playHere).toHaveBeenCalledWith([track], expect.any(Object));
      expect(context.signal.aborted).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops fetching and does not start the first page after cancellation', async () => {
    const { context, playHere } = setup();
    const abort = new AbortController();
    const likes = vi.fn(async () => {
      abort.abort();
      return { items: [track], nextCursor: 'second' };
    });
    Object.assign(context.api, { userdata: { likes } });
    expect(await playMedia({ ...request, mediaId: 'liked' }, { ...context, signal: abort.signal })).toBe(false);
    expect(likes).toHaveBeenCalledOnce();
    expect(playHere).not.toHaveBeenCalled();
  });
});

describe('Siri on-device media', () => {
  const fresh = song('one', 'al', { title: 'Café — Lights' });
  const stale = { ...fresh, title: 'Old name' };
  const streamed = song('streamed', 'other', { title: 'Après-midi' });

  function offline() {
    const { context, playHere, find } = setup();
    const queryClient = new QueryClient();
    const index = new LibraryIndex();
    const saved = mix('1', [streamed], { name: 'Easy mix' });
    index.addSnapshotPage(page({ library: library([saved.id]), tracks: [fresh, streamed], mixes: [saved] }));
    index.loaded = true;
    const libraryStore = { index, serves: () => true } as LibraryStore;
    const downloads = {
      tracks: () => [stale], savedTrack: (id: string) => id === fresh.id ? stale : undefined,
      isDownloaded: (id: string) => id === fresh.id, summary: () => ({ collections: [] }), collectionTracks: () => [],
    } as unknown as DownloadManager;
    const cache = {
      tracks: () => [streamed], savedTrack: (id: string) => id === streamed.id ? streamed : undefined,
      has: (id: string) => id === streamed.id, summary: () => ({ count: 1 }),
    } as StreamingCache;
    const canPlay = (track: TrackSummary) => !track.blocked && (cache.has(track.id) || downloads.isDownloaded(track.id));
    return { playHere, find, index, context: { ...context, offline: true, cache, downloads, libraryStore, queryClient, canPlay } };
  }

  it('uses newer library names and blocks for a stale download, including lookup by id', async () => {
    const { context, index, playHere } = offline();
    const intent = { ...request, query: 'Cafe Lights', mediaType: 'track' };
    await expect(resolveMedia(intent, context)).resolves.toMatchObject({ title: fresh.title });
    expect(await playMedia({ ...intent, mediaId: fresh.id }, context)).toBe(true);
    expect(playHere).toHaveBeenCalledWith([fresh], expect.any(Object));
    index.putTrack({ ...fresh, blocked: true });
    expect(await playMedia({ ...intent, mediaId: fresh.id }, context)).toBe(false);
    expect(playHere).toHaveBeenCalledOnce();
  });

  it('uses synced track metadata for a stream cached without a summary', async () => {
    const { context } = offline();
    context.cache.tracks = () => [];
    await expect(resolveMedia({ ...request, query: 'Apres midi', mediaType: 'track' }, context))
      .resolves.toMatchObject({ id: streamed.id });
  });

  it('searches cached streams and plays an album even with only a cached song', async () => {
    const { context, find, playHere } = offline();
    const intent = { ...request, query: 'Apres midi', mediaType: 'track' };
    await expect(resolveMedia(intent, context)).resolves.toMatchObject({ id: streamed.id });
    expect(await playMedia({ ...intent, mediaId: streamed.id }, { ...context, libraryStore: null })).toBe(true);
    expect(await playMedia({ ...request, query: 'album other', mediaType: 'album' }, context)).toBe(true);
    expect(playHere).toHaveBeenLastCalledWith([streamed], expect.objectContaining({ context: expect.objectContaining({ type: 'album' }) }));
    expect(find).not.toHaveBeenCalled();
  });

  it('falls through an unplayable artist top list and plays a saved mix without network access', async () => {
    const { context, playHere, find } = offline();
    const artist = fresh.artists[0]!;
    context.queryClient.setQueryData(queryKeys.artist(artist.id), { ...artist, topTracks: [track] });
    expect(await playMedia({ ...request, mediaType: 'artist', mediaId: artist.id }, context)).toBe(true);
    expect(playHere).toHaveBeenCalledWith([fresh, streamed], expect.any(Object));
    expect(await playMedia({ ...request, query: 'Easy mix' }, context)).toBe(true);
    expect(playHere).toHaveBeenLastCalledWith([streamed], expect.objectContaining({ context: expect.objectContaining({ type: 'mix' }) }));
    expect(find).not.toHaveBeenCalled();
  });
});
