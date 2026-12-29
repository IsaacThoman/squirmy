import { ApiError } from '@squirmy/client-core';
import { queryKeys, type AlbumDetail, type Lyrics, type MixDetail, type MixSeed, type TrackSummary } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { similarSongsId, similarSongsSeed } from '../library/similarSongs';
import { splitId } from '../library/pageIds';
import { restoreCache, saveCache } from './cache';
import { libraryMatchLimit, useGenres, useHome, useLibraryMatches, usePagePrefetch, useLyrics, useSimilarMix, useUpdateSettings, type KeptLyrics } from './queries';

const disk = vi.hoisted(() => new Map<string, string>());
vi.mock('expo-sqlite/kv-store', () => ({ default: {
  getItemAsync: async (key: string) => disk.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { disk.set(key, value); },
} }));
vi.mock('react-native', () => ({ AppState: { addEventListener: () => ({ remove: vi.fn() }) } }));

const fake = vi.hoisted(() => ({
  radio: { mix: vi.fn(), presetMix: vi.fn(), trackMix: vi.fn(), albumMix: vi.fn(), artistMix: vi.fn() },
  catalog: { lyrics: vi.fn(), album: vi.fn() },
  search: { library: vi.fn() },
  userdata: { updateSettings: vi.fn() },
  prime: vi.fn(),
}));
vi.mock('../account/AccountProvider', () => ({ useSignedInApi: () => ({ radio: fake.radio, catalog: fake.catalog, userdata: fake.userdata, search: fake.search }) }));
vi.mock('./library', () => ({ useTrackStore: () => ({ prime: fake.prime }) }));

const track: TrackSummary = {
  id: 't1', mbid: null, title: 'Slow Tide', artistCredit: 'Low Hum', artists: [],
  durationMs: 180_000, album: null, disc: null, position: null, availability: 'server',
  liked: false, explicit: false, hasLyrics: false, inLibrary: false, rating: null, blocked: false,
};
const detail: MixDetail = {
  id: 'm1', name: 'Similar to Slow Tide', description: 'Low Hum',
  artworks: [], trackCount: 1, durationMs: track.durationMs,
  generatedAt: '2026-11-29T15:00:00.000Z', seed: null, liked: false, custom: false, tracks: [track],
};

function renderMix(client: QueryClient, seed: MixSeed) {
  let refetch!: ReturnType<typeof useSimilarMix>['refetch'];
  function Probe() {
    refetch = useSimilarMix(seed).refetch;
    return null;
  }
  renderToString(createElement(QueryClientProvider, { client }, createElement(Probe)));
  return refetch;
}

describe('useLibraryMatches', () => {
  it('asks for the selected scope and caches both answers for the same term independently', async () => {
    const client = new QueryClient();
    fake.search.library.mockImplementation(async ({ scope }) => ({ albums: [{ id: scope }], artists: [], tracks: [] }));
    for (const scope of ['library', 'server'] as const) {
      let refetch!: ReturnType<typeof useLibraryMatches>['refetch'];
      function Probe() {
        refetch = useLibraryMatches('  tide ', scope).refetch;
        return null;
      }
      renderToString(createElement(QueryClientProvider, { client }, createElement(Probe)));
      await refetch();
      expect(fake.search.library).toHaveBeenLastCalledWith({ q: 'tide', scope, limit: libraryMatchLimit }, expect.anything());
    }
    expect(client.getQueriesData({ queryKey: queryKeys.search() }).map(([, data]) => data)).toMatchObject([
      { albums: [{ id: 'library' }] }, { albums: [{ id: 'server' }] },
    ]);
  });
});

describe('useSimilarMix', () => {
  beforeEach(() => vi.resetAllMocks());

  it.each([['track', 't1', 'trackMix'], ['album', 'a1', 'albumMix'], ['artist', 'ar1', 'artistMix']] as const)(
    'loads a %s seed and caches its mix by both seed and playback id',
    async (type, id, endpoint) => {
      const client = new QueryClient();
      const seed = similarSongsSeed(...splitId(similarSongsId(type, id)))!;
      const response = { ...detail, seed };
      fake.radio[endpoint].mockResolvedValue(response);

      await renderMix(client, seed)();

      expect(fake.radio[endpoint]).toHaveBeenCalledExactlyOnceWith(id);
      expect(client.getQueryData(queryKeys.similarMix(type, id))).toEqual(response);
      expect(client.getQueryData(queryKeys.mix(detail.id))).toEqual(response);
      expect(fake.prime).toHaveBeenCalledExactlyOnceWith(response.tracks);
    },
  );

  it('leaves a late response out of the cache after the account changes', async () => {
    const client = new QueryClient();
    const seed: MixSeed = { type: 'track', id: 't1' };
    const response = Promise.withResolvers<MixDetail>();
    fake.radio.trackMix.mockReturnValue(response.promise);

    const pending = renderMix(client, seed)();
    expect(fake.radio.trackMix).toHaveBeenCalledOnce();
    client.clear();
    response.resolve({ ...detail, seed });
    await pending;

    expect(client.getQueryCache().getAll()).toEqual([]);
    expect(fake.prime).not.toHaveBeenCalled();
  });
});

describe('usePagePrefetch', () => {
  beforeEach(() => vi.resetAllMocks());
  const albumOf = (availability: TrackSummary['availability']) => ({
    id: 'a1', title: 'Amber Fires', discs: [{ disc: 1, title: null, tracks: [{ ...track, availability }] }], versions: [], moreBy: null,
  }) as unknown as AlbumDetail;

  function renderPrefetch(client: QueryClient, availability?: Parameters<typeof usePagePrefetch>[0]) {
    let prefetch!: ReturnType<typeof usePagePrefetch>;
    function Probe() {
      prefetch = usePagePrefetch(availability);
      return null;
    }
    renderToString(createElement(QueryClientProvider, { client }, createElement(Probe)));
    return prefetch;
  }

  it('keeps an unfinished preset out of the next account’s playback cache', async () => {
    const client = new QueryClient();
    const response = Promise.withResolvers<MixDetail>();
    fake.radio.presetMix.mockReturnValue(response.promise);
    renderPrefetch(client)('mix', 'preset:chill');
    expect(fake.radio.presetMix).toHaveBeenCalledOnce();
    client.clear();
    response.resolve({ ...detail, presetSlug: 'chill' });
    await response.promise;
    expect(client.getQueryCache().getAll()).toEqual([]);
    expect(fake.prime).not.toHaveBeenCalled();
  });

  it('limits background work for materialized preset and saved mixes together', async () => {
    const client = new QueryClient();
    const prefetch = renderPrefetch(client);
    let release!: (data: MixDetail) => void;
    const pending = new Promise<MixDetail>(resolve => { release = resolve; });
    fake.radio.mix.mockReturnValue(pending);
    fake.radio.presetMix.mockReturnValue(pending);
    prefetch('mix', 'one', { later: true });
    prefetch('mix', 'preset:chill', { later: true });
    prefetch('mix', 'two', { later: true });
    prefetch('mix', 'preset:focus', { later: true });
    expect(fake.radio.mix).toHaveBeenCalledExactlyOnceWith('one');
    expect(fake.radio.presetMix).toHaveBeenCalledExactlyOnceWith('chill');
    release(detail);
    await vi.waitFor(() => expect(client.getQueryData(queryKeys.presetMix('focus'))).toEqual(detail));
    expect(client.getQueryData(queryKeys.mix('two'))).toEqual(detail);
    expect(client.getQueryData(queryKeys.mix(detail.id))).toEqual(detail);
  });

  it('asks for an album’s Similar songs mix with its page as a finger lands', async () => {
    const client = new QueryClient();
    fake.catalog.album.mockResolvedValue(albumOf('server'));
    fake.radio.albumMix.mockResolvedValue(detail);
    renderPrefetch(client, { offline: false, viewer: null })('album', 'a1');
    await vi.waitFor(() => expect(client.getQueryData(queryKeys.similarMix('album', 'a1'))).toEqual(detail));
    expect(fake.catalog.album).toHaveBeenCalledExactlyOnceWith('a1');
    expect(fake.radio.albumMix).toHaveBeenCalledExactlyOnceWith('a1');
  });

  it('does not ask for the mix of a page fetched ahead, offline, or of an album with nothing to play', async () => {
    fake.catalog.album.mockReturnValue(new Promise(() => undefined));
    renderPrefetch(new QueryClient(), { offline: false, viewer: null })('album', 'a1', { later: true });
    renderPrefetch(new QueryClient(), { offline: true, viewer: null })('album', 'a1');
    renderPrefetch(new QueryClient())('album', 'a1');
    const known = new QueryClient();
    known.setQueryData(queryKeys.album('a1'), albumOf('none'));
    renderPrefetch(known, { offline: false, viewer: null })('album', 'a1');
    await Promise.resolve();
    expect(fake.radio.albumMix).not.toHaveBeenCalled();
  });

  it('leaves a mix the server refuses as an error, with the page’s request unharmed', async () => {
    const client = new QueryClient();
    fake.catalog.album.mockResolvedValue(albumOf('server'));
    fake.radio.albumMix.mockRejectedValue(new ApiError(409, 'not_playable', 'Nothing to play'));
    renderPrefetch(client, { offline: false, viewer: null })('album', 'a1');
    await vi.waitFor(() => expect(client.getQueryState(queryKeys.similarMix('album', 'a1'))?.status).toBe('error'));
    await vi.waitFor(() => expect(client.getQueryData(queryKeys.album('a1'))).toEqual(albumOf('server')));
  });
});

describe('useLyrics', () => {
  beforeEach(() => vi.resetAllMocks());
  const answer = (parts: Partial<Lyrics> = {}): Lyrics => ({ trackId: track.id, synced: null, plain: 'Slow tide rolling', instrumental: false, source: 'lrclib', lines: [], ...parts });

  function renderLyrics(client: QueryClient, shown: TrackSummary, kept?: KeptLyrics) {
    let result!: ReturnType<typeof useLyrics>;
    function Probe() {
      result = useLyrics(shown, kept);
      return null;
    }
    renderToString(createElement(QueryClientProvider, { client }, createElement(Probe)));
    return result;
  }

  it('asks about a song whose lyrics were never looked up, and not about one the server has none for', async () => {
    fake.catalog.lyrics.mockResolvedValue(answer());
    expect(renderLyrics(new QueryClient(), { ...track, hasLyrics: false }).isEnabled).toBe(false);
    const lyrics = renderLyrics(new QueryClient(), { ...track, hasLyrics: null });
    expect(lyrics.isEnabled).toBe(true);
    expect((await lyrics.refetch()).data).toEqual(answer());
  });

  it('keeps no answer while the server is still looking, and keeps its later word that there are none', async () => {
    const client = new QueryClient();
    const keep = vi.fn();
    const pending = answer({ plain: null, pending: true });
    fake.catalog.lyrics.mockResolvedValue(pending);
    const lyrics = renderLyrics(client, { ...track, hasLyrics: null }, { lyrics: undefined, keep, offline: false });
    expect((await lyrics.refetch()).data).toEqual(pending);
    expect(keep).not.toHaveBeenCalled();

    fake.catalog.lyrics.mockRejectedValue(new ApiError(404, 'lyrics_not_found', 'No lyrics for this track'));
    expect((await lyrics.refetch()).data).toBeNull();
    expect(keep).toHaveBeenCalledExactlyOnceWith(null);
  });
});

describe('disabled queries', () => {
  it('leaves useHome(false) and useGenres(false) disabled without claiming screen ownership', () => {
    const client = new QueryClient();
    let homeEnabled: boolean | undefined;
    let genresEnabled: boolean | undefined;
    function Probe() {
      homeEnabled = useHome(false).isEnabled;
      genresEnabled = useGenres(false).isEnabled;
      return null;
    }
    renderToString(createElement(QueryClientProvider, { client }, createElement(Probe)));
    expect(homeEnabled).toBe(false);
    expect(genresEnabled).toBe(false);
  });
});

describe('useUpdateSettings', () => {
  beforeEach(() => vi.resetAllMocks());

  function renderUpdate(client: QueryClient) {
    let mutateAsync!: ReturnType<typeof useUpdateSettings>['mutateAsync'];
    function Probe() {
      mutateAsync = useUpdateSettings().mutateAsync;
      return null;
    }
    renderToString(createElement(QueryClientProvider, { client }, createElement(Probe)));
    return mutateAsync;
  }

  it.each(['success', 'failure'])('ignores a late %s after switching profiles', async outcome => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const response = Promise.withResolvers<unknown>();
    fake.userdata.updateSettings.mockReturnValue(response.promise);
    const first = { shareActivity: true, libraryIncludesServerMusic: false };
    const next = { shareActivity: false, libraryIncludesServerMusic: false };
    client.setQueryData(queryKeys.settings(), first);
    const pending = renderUpdate(client)({ libraryIncludesServerMusic: true });
    await vi.waitFor(() => expect(fake.userdata.updateSettings).toHaveBeenCalledOnce());
    const updated = { ...first, libraryIncludesServerMusic: true };
    expect(client.getQueryData(queryKeys.settings())).toEqual(updated);

    client.clear();
    client.setQueryData(queryKeys.settings(), next);
    if (outcome === 'success') {
      response.resolve(updated);
      await pending;
    } else {
      response.reject(new Error('refused'));
      await expect(pending).rejects.toThrow('refused');
    }
    expect(client.getQueryData(queryKeys.settings())).toEqual(next);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('restores confirmed sharing settings after switching away and back before the server refuses', async () => {
    const client = new QueryClient();
    const key = queryKeys.settings();
    const response = Promise.withResolvers<unknown>();
    fake.userdata.updateSettings.mockReturnValue(response.promise);
    client.setQueryData(key, { shareActivity: true });
    const pending = renderUpdate(client)({ shareActivity: false });
    await vi.waitFor(() => expect(fake.userdata.updateSettings).toHaveBeenCalledOnce());
    disk.clear();
    saveCache(client, 'first').flush();
    expect(client.getQueryData(key)).toEqual({ shareActivity: false });
    client.clear();
    client.setQueryData(key, { shareNowPlaying: false });
    await vi.waitFor(() => expect(disk.size).toBe(1));
    client.clear();
    await restoreCache(client, 'first');
    response.reject(new Error('refused'));
    await expect(pending).rejects.toThrow('refused');
    expect(client.getQueryData(key)).toEqual({ shareActivity: true });
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it('saves only confirmed changes while another settings request is pending', async () => {
    const client = new QueryClient();
    const key = queryKeys.settings();
    const first = Promise.withResolvers<unknown>();
    const second = Promise.withResolvers<unknown>();
    fake.userdata.updateSettings.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    client.setQueryData(key, { shareActivity: true, shareNowPlaying: true });
    const update = renderUpdate(client);
    const one = update({ shareActivity: false });
    await vi.waitFor(() => expect(fake.userdata.updateSettings).toHaveBeenCalledOnce());
    const two = update({ shareNowPlaying: false });
    await vi.waitFor(() => expect(fake.userdata.updateSettings).toHaveBeenCalledTimes(2));
    const confirmed = { shareActivity: false, shareNowPlaying: true };
    first.resolve(confirmed);
    await one;
    disk.clear();
    saveCache(client, 'pending').flush();
    await vi.waitFor(() => expect(disk.size).toBe(1));
    const restored = new QueryClient();
    await restoreCache(restored, 'pending');
    expect(restored.getQueryData(key)).toEqual(confirmed);
    const final = { ...confirmed, shareNowPlaying: false };
    expect(client.getQueryData(key)).toEqual(final);
    second.resolve(final);
    await two;
    saveCache(client, 'complete').flush();
    await vi.waitFor(() => expect(disk.size).toBe(2));
    restored.clear();
    await restoreCache(restored, 'complete');
    expect(restored.getQueryData(key)).toEqual(final);
    expect(restored.getQueryState(key)?.isInvalidated).toBe(false);
  });

  it('rolls back overlapping refusals without discarding a pending edit or restoring a refused one', async () => {
    const client = new QueryClient();
    const key = queryKeys.settings();
    const first = Promise.withResolvers<unknown>();
    const second = Promise.withResolvers<unknown>();
    fake.userdata.updateSettings.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const original = { shareActivity: true, shareNowPlaying: true };
    client.setQueryData(key, original);
    const update = renderUpdate(client);
    const one = update({ shareActivity: false });
    await vi.waitFor(() => expect(fake.userdata.updateSettings).toHaveBeenCalledOnce());
    const two = update({ shareNowPlaying: false });
    await vi.waitFor(() => expect(fake.userdata.updateSettings).toHaveBeenCalledTimes(2));
    first.reject(new Error('refused'));
    await expect(one).rejects.toThrow('refused');
    expect(client.getQueryData(key)).toEqual({ ...original, shareNowPlaying: false });
    second.reject(new Error('refused'));
    await expect(two).rejects.toThrow('refused');
    expect(client.getQueryData(key)).toEqual(original);
  });

  it('leaves an empty cache empty after signing out before the first settings response', async () => {
    const client = new QueryClient();
    const response = Promise.withResolvers<unknown>();
    fake.userdata.updateSettings.mockReturnValue(response.promise);
    const pending = renderUpdate(client)({ showRatings: true });
    await vi.waitFor(() => expect(fake.userdata.updateSettings).toHaveBeenCalledOnce());
    client.clear();
    response.resolve({ showRatings: true });
    await pending;
    expect(client.getQueryData(queryKeys.settings())).toBeUndefined();
  });

  it('skips the optimistic change if the profile switches during query cancellation', async () => {
    const client = new QueryClient();
    const response = Promise.withResolvers<unknown>();
    fake.userdata.updateSettings.mockReturnValue(response.promise);
    const pending = renderUpdate(client)({ shareActivity: true });
    client.clear();
    const next = { shareActivity: false };
    client.setQueryData(queryKeys.settings(), next);
    await vi.waitFor(() => expect(fake.userdata.updateSettings).toHaveBeenCalledOnce());
    expect(client.getQueryData(queryKeys.settings())).toEqual(next);
    response.resolve({ shareActivity: true });
    await pending;
    expect(client.getQueryData(queryKeys.settings())).toEqual(next);
  });

  it('invalidates all explicit-affected queries even when combined with libraryIncludesServerMusic', async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const updated = { allowExplicit: false, libraryIncludesServerMusic: true };
    fake.userdata.updateSettings.mockResolvedValue(updated);
    await renderUpdate(client)(updated);
    expect(client.getQueryData(queryKeys.settings())).toEqual(updated);

    const invalidated = invalidate.mock.calls.map(([arg]) => arg?.queryKey);
    expect(invalidated).toContainEqual(queryKeys.me());
    expect(invalidated).toContainEqual(queryKeys.home());
    expect(invalidated).toContainEqual(queryKeys.library());
    expect(invalidated).toContainEqual(queryKeys.likes());
    expect(invalidated).toContainEqual(queryKeys.playlists());
    expect(invalidated).toContainEqual(queryKeys.search());
    expect(invalidated).toContainEqual(['album']);
    expect(invalidated).toContainEqual(['artist']);
    expect(invalidated).toContainEqual(['track']);
  });
});
