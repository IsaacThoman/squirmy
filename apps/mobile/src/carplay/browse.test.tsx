// @vitest-environment jsdom
import { ApiError, type Viewer } from '@squirmy/client-core';
import type { AlbumDetail, AlbumSummary, ArtistDetail, HomeResponse, LibraryItem, MixDetail, PlaylistDetail, TrackSummary } from '@squirmy/contracts';
import { queryKeys, syncTrackKey } from '@squirmy/contracts/runtime';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canPlay, type CollectionRow } from '../downloads/model';
import { LibraryIndex } from '../library-store/model';
import { useCarPlayBrowse, useCarPlayQueue } from './browse';
import type { BrowsePage, BrowseRoute, CarPlayLimits } from './templates';

const limits: CarPlayLimits = { maximumItems: 24, maximumSections: 10, maximumTabCount: 4, maximumImageRowItems: 4 };

const makeTrack = (n: number, albumId = 'a1'): TrackSummary => ({
  id: `t-${n}`, mbid: null, title: `Song ${n}`, artistCredit: 'Artist', artists: [{ id: 'ar1', name: 'Artist' }], durationMs: 180_000,
  album: { id: albumId, title: 'Album One', artwork: null }, disc: 1, position: n, availability: 'server', liked: true,
  explicit: null, hasLyrics: false, inLibrary: true, rating: null, blocked: false,
});

const storedAlbum: AlbumDetail = {
  id: 'a1', mbid: null, title: 'Album One', artistCredit: 'Artist', artists: [{ id: 'ar1', name: 'Artist' }],
  year: 2026, type: 'album', artwork: null, availability: 'full', trackCount: 2, ownedTrackCount: 2,
  releaseDate: null, genres: [], description: null, label: null, durationMs: 360_000,
  discs: [{ disc: 1, title: null, tracks: [makeTrack(1), makeTrack(2)] }],
  liked: true, wanted: false, library: 'saved', versions: [], moreBy: null, ownedVersions: [], versionId: null,
};

const storedPlaylist: PlaylistDetail = {
  id: 'p1', name: 'Road Trip', description: null, ownerId: 'u1', ownerName: 'Isaac', isPublic: false,
  updatedAt: '2026-12-01T00:00:00Z', trackCount: 1, durationMs: 180_000, artworks: [], folderId: null,
  collaboratorRole: null, customCover: false, collaborative: false,
  items: [{ itemId: 'pi1', addedAt: '2026-12-01T00:00:00Z', addedByName: 'Isaac', track: makeTrack(1) }],
};

const storedMix: MixDetail = {
  id: 'm1', name: 'Late Night', description: 'Artist', artworks: [], trackCount: 1, durationMs: 180_000,
  generatedAt: '2026-12-01T00:00:00Z', seed: null, liked: true, custom: false,
  tracks: [makeTrack(1)],
};

const liked350 = Array.from({ length: 350 }, (_, index) => makeTrack(index + 1));

const fake = vi.hoisted(() => ({
  offline: false,
  storeLoaded: true,
  index: undefined as LibraryIndex | undefined,
  external: false,
  viewer: null as Viewer | null,
  api: { userdata: { likes: vi.fn() } },
  home: { sections: [] } as HomeResponse,
  prefetch: vi.fn(),
  library: [] as LibraryItem[],
  moreLibrary: false,
  loadLibrary: vi.fn(),
  error: null as unknown,
  album: undefined as AlbumDetail | undefined,
  artist: undefined as ArtistDetail | undefined,
  releases: [] as AlbumSummary[],
  useReleases: vi.fn(),
  liked: undefined as TrackSummary[] | undefined,
  next: null as string | null,
  version: 0,
  listeners: new Set<() => void>(),
  saved: new Map<string, TrackSummary>(),
  downloaded: [] as TrackSummary[],
  queued: [] as TrackSummary[],
  streamed: [] as TrackSummary[],
  collections: [] as CollectionRow[],
  art: null as string | null,
  artVersion: 0,
  artListeners: new Set<() => void>(),
  presetMixCalls: vi.fn(),
  useLibraryItemsCalls: [] as unknown[],
  useLikedTracksCalls: [] as unknown[],
  useAlbumCalls: [] as unknown[],
}));

const fakeStore = {
  serves: () => fake.storeLoaded,
  freshAt: () => Date.now(),
  subscribe: (listener: () => void) => {
    fake.listeners.add(listener);
    return () => fake.listeners.delete(listener);
  },
  getVersion: () => fake.version,
  index: {
    currentTrack: (track: TrackSummary) => fake.saved.get(track.id) ?? track,
    recording: (id: string) => fake.saved.get(id),
    tracks: new Map(),
    albums: new Map<string, AlbumSummary>(),
    get loaded() { return fake.storeLoaded; },
    album: (id: string) => (id === 'a1' ? fake.album ?? storedAlbum : undefined),
    playlist: (id: string) => (id === 'p1' ? storedPlaylist : undefined),
    mix: (id: string) => (id === 'm1' ? storedMix : undefined),
    likedTracks: () => fake.liked ?? liked350,
  },
};

const subscribeArt = (listener: () => void) => {
  fake.artListeners.add(listener);
  return () => fake.artListeners.delete(listener);
};
const fakeManager = {
  subscribe: subscribeArt,
  getArtVersion: () => fake.artVersion,
  artworkUri: () => fake.art,
  subscribeState: () => () => undefined,
  summary: () => ({ count: fake.downloaded.length, collections: fake.collections }),
  tracks: () => [...fake.downloaded, ...fake.queued],
  savedTrack: (id: string) => fakeManager.tracks().find(song => song.id === id),
  collectionRow: (id: string) => fake.collections.find(row => row.id === id),
  collectionTracks: (id: string) => fakeManager.collectionRow(id)?.trackIds.flatMap(key => fakeManager.savedTrack(key) ?? []) ?? [],
};
const fakeCache = {
  subscribe: subscribeArt,
  getArtVersion: () => fake.artVersion,
  artworkUri: () => null,
  tracks: () => fake.streamed,
  has: (id: string) => fake.streamed.some(song => song.id === id),
  savedTrack: (id: string) => fake.streamed.find(song => song.id === id),
};
const downloaded = (id: string) => fake.downloaded.some(song => song.id === id);
const fileAllowed = (id: string) => !fake.saved.get(id)?.blocked;
const playable = (track: TrackSummary) => canPlay(track, {
  offline: fake.offline, viewer: fake.viewer, onDevice: id => fileAllowed(id) && (downloaded(id) || fakeCache.has(id)),
});
vi.mock('../player/engine', () => ({ supportedCodecs: () => new Set(['aac']) }));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: 'signedIn', server: { url: 'https://music.example', wantlistEnabled: false } } }),
  useAccountKey: () => 'acc1',
  useServerUrl: () => 'https://music.example',
  useSignedInApi: () => fake.api,
  useWantlistEnabled: () => false,
}));
vi.mock('../library-store/hooks', () => ({
  useLibraryStore: () => fake.external ? null : fake.index ? { ...fakeStore, index: fake.index } : fakeStore,
}));
vi.mock('../library/capabilities', () => ({
  useCapabilities: () => ({ customMixes: !fake.external, external: fake.external }),
}));
vi.mock('../downloads/DownloadsProvider', () => ({
  useAvailability: () => ({ offline: fake.offline, viewer: fake.viewer, canPlay: playable, downloaded, fileAllowed }),
  useDownloadManager: () => fakeManager,
}));
vi.mock('../streamingCache/context', () => ({
  useStreamingCache: () => fakeCache,
}));
vi.mock('../data/library', () => ({
  useTrackStore: () => ({ subscribe: () => () => undefined, get: () => undefined, peek: () => undefined }),
}));
vi.mock('../data/cache', () => ({
  peekSavedPage: (client: QueryClient, key: readonly unknown[]) => client.getQueryData(key),
}));
vi.mock('../data/queries', () => ({
  useUserSettings: () => ({ data: undefined }),
  useHome: () => ({ data: fake.home, error: null, refetch: vi.fn() }),
  useLibraryItems: (sort: string, enabled: boolean, opts?: unknown) => {
    fake.useLibraryItemsCalls.push([sort, enabled, opts]);
    return {
      data: { pages: [{ items: [{ kind: 'album', album: storedAlbum, playedAt: null, pinned: false }], nextCursor: null }] },
      items: fake.library,
      hasNextPage: fake.moreLibrary,
      fetchNextPage: fake.loadLibrary,
      error: null,
      refetch: vi.fn(),
    };
  },
  useAlbum: (id: string, opts: unknown) => {
    fake.useAlbumCalls.push([id, opts]);
    return { query: { data: id === 'a1' ? fake.album ?? storedAlbum : undefined, isPlaceholderData: false, error: fake.error }, checkAgain: vi.fn() };
  },
  useArtistReleases: (id: string, section: string, enabled: boolean) => {
    fake.useReleases(id, section, enabled);
    return { items: fake.releases, data: enabled ? { pages: [] } : undefined, hasNextPage: false };
  },
  useArtist: () => ({ data: fake.artist, isPlaceholderData: false, error: null, refetch: vi.fn() }),
  usePlaylist: () => ({ data: undefined, isPlaceholderData: false, error: null, refetch: vi.fn() }),
  useMix: () => ({ data: undefined, isPlaceholderData: false, error: fake.error, refetch: vi.fn() }),
  usePresetMix: (slug: string, enabled: boolean) => {
    fake.presetMixCalls(slug, enabled);
    return {
      data: enabled && slug === 'chill' ? { ...storedMix, id: 'preset-id', name: 'Chill', presetSlug: 'chill' } : undefined,
      isPlaceholderData: false, error: null, refetch: vi.fn(),
    };
  },
  useSimilarMix: () => ({ data: undefined, isPlaceholderData: false, error: null, refetch: vi.fn() }),
  useLikedTracks: (enabled: boolean, opts?: unknown) => {
    fake.useLikedTracksCalls.push([enabled, opts]);
    if (fake.external || !fake.storeLoaded) return {
      data: fake.liked ? { pages: [{ items: fake.liked, nextCursor: fake.next }] } : undefined,
      items: fake.liked ?? [], hasNextPage: Boolean(fake.next), fetchNextPage: vi.fn(), error: null, refetch: vi.fn(),
    };
    return {
      data: { pages: [{ items: liked350.slice(0, 300), nextCursor: null }] },
      items: liked350.slice(0, 300),
      all: fake.liked ?? liked350,
      hasNextPage: true,
      fetchNextPage: vi.fn(),
      error: null,
      refetch: vi.fn(),
    };
  },
  usePagePrefetch: () => fake.prefetch,
}));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fake.offline = false;
  fake.storeLoaded = true;
  fake.index = undefined;
  fake.external = false;
  fake.viewer = null;
  fake.home = { sections: [] };
  fake.library = [{ kind: 'album', album: storedAlbum, playedAt: null, pinned: false }];
  fake.moreLibrary = false;
  fake.error = null;
  fake.album = undefined;
  fake.artist = undefined;
  fake.releases = [];
  fake.liked = undefined;
  fake.next = null;
  fake.saved.clear();
  fake.downloaded = [];
  fake.queued = [];
  fake.streamed = [];
  fake.collections = [];
  fake.art = null;
  fake.loadLibrary.mockReset();
  fake.api.userdata.likes.mockReset();
  fake.useLibraryItemsCalls.length = 0;
  fake.useLikedTracksCalls.length = 0;
  fake.useAlbumCalls.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useCarPlayBrowse', () => {
  it('builds instant populated pages from LibraryStore and QueryClient without pushing Loading…', async () => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.mix('cached-mix'), { ...storedMix, id: 'cached-mix', name: 'Cached Mix' });
    let captured!: ReturnType<typeof useCarPlayBrowse>;
    function Harness({ route }: { route: BrowseRoute | null }) {
      captured = useCarPlayBrowse({ enabled: true, limits, route });
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(
        <QueryClientProvider client={client}><Harness route={null} /></QueryClientProvider>,
      ));

      const albumPage = captured.buildInitialPage({ type: 'album', id: 'a1', title: 'Album One' });
      expect(albumPage.list.loading).toBeUndefined();
      expect(albumPage.list.sections[0]?.items.map(item => item.title)).toContain('Song 1');

      const playlistPage = captured.buildInitialPage({ type: 'playlist', id: 'p1', title: 'Road Trip' });
      expect(playlistPage.list.loading).toBeUndefined();
      expect(playlistPage.list.sections[0]?.items.map(item => item.title)).toContain('Song 1');

      const mixPage = captured.buildInitialPage({ type: 'mix', id: 'cached-mix', title: 'Cached Mix' });
      expect(mixPage.list.loading).toBeUndefined();
      expect(mixPage.list.title).toBe('Cached Mix');

      const likedPage = captured.buildInitialPage({ type: 'liked', title: 'Liked Songs' });
      expect(likedPage.list.loading).toBeUndefined();
      expect(likedPage.list.header?.icon).toBe('heart.fill');
      expect(fake.useAlbumCalls.at(-1)).toEqual(['', expect.objectContaining({ libraryOnly: true })]);
    } finally {
      act(() => root.unmount());
    }
  });

  it('keeps LibraryStore enabled offline while disabling network fetches', async () => {
    fake.offline = true;
    const client = new QueryClient();
    let captured!: ReturnType<typeof useCarPlayBrowse>;
    function Harness() {
      captured = useCarPlayBrowse({ enabled: true, limits, route: { type: 'liked', title: 'Liked Songs' } });
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(
        <QueryClientProvider client={client}><Harness /></QueryClientProvider>,
      ));
      expect(fake.useLibraryItemsCalls.at(-1)).toEqual(['played', true, { network: false }]);
      expect(fake.useLikedTracksCalls.at(-1)).toEqual([true, { network: false }]);
      // Library tab still renders items offline instead of an Offline error page.
      expect(captured.tabs[1]?.list.sections[0]?.items[0]?.title).toBe('Album One');
    } finally {
      act(() => root.unmount());
    }
  });

  it('exposes all >300 Liked Songs from LibraryStore without truncating playback', async () => {
    const client = new QueryClient();
    let captured!: ReturnType<typeof useCarPlayBrowse>;
    function Harness() {
      captured = useCarPlayBrowse({ enabled: true, limits, route: { type: 'liked', title: 'Liked Songs' } });
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(
        <QueryClientProvider client={client}><Harness /></QueryClientProvider>,
      ));
      const playAction = captured.page?.actions.play;
      expect(playAction?.type).toBe('play');
      if (playAction?.type === 'play') {
        expect(playAction.tracks).toHaveLength(350);
        expect(playAction.loadTracks).toBeUndefined();
      }
    } finally {
      act(() => root.unmount());
    }
  });

  it('routes lazy preset mixes through usePresetMix', async () => {
    const client = new QueryClient();
    let captured!: ReturnType<typeof useCarPlayBrowse>;
    function Harness() {
      captured = useCarPlayBrowse({ enabled: true, limits, route: { type: 'mix', id: 'm-preset', title: 'Chill', presetSlug: 'chill' } });
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(
        <QueryClientProvider client={client}><Harness /></QueryClientProvider>,
      ));
      expect(fake.presetMixCalls).toHaveBeenCalledWith('chill', true);
      expect(captured.page?.list.title).toBe('Chill');
    } finally {
      act(() => root.unmount());
    }
  });
});

const albumRoute = { type: 'album', id: 'a1', title: 'Album One' } as const;
const likedRoute = { type: 'liked', title: 'Liked Songs' } as const;
const rows = (page: BrowsePage) => page.list.sections.flatMap(section => section.items);
const collection = (kind: 'album' | 'playlist' | 'liked', songs: TrackSummary[]): CollectionRow => ({
  id: kind === 'album' ? 'album:a1' : kind === 'liked' ? 'liked' : 'playlist:p1', kind, title: 'Kept', subtitle: '', artworks: [],
  album: kind === 'album' ? storedAlbum : null, playlist: kind === 'playlist' ? storedPlaylist : null,
  trackIds: songs.map(song => song.id), art: [], gone: false, addedAt: 0, syncedAt: null,
});
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
});

function browse() {
  const root = createRoot(document.createElement('div'));
  const client = new QueryClient();
  let result!: ReturnType<typeof useCarPlayBrowse>;
  function Harness({ route, options }: { route: BrowseRoute | null; options: Partial<CarPlayLimits> }) {
    result = useCarPlayBrowse({ enabled: true, route, limits: { ...limits, ...options } });
    return null;
  }
  cleanups.push(() => act(() => root.unmount()));
  return {
    client,
    show(route: BrowseRoute | null, options: Partial<CarPlayLimits> = {}) {
      act(() => root.render(<QueryClientProvider client={client}><Harness route={route} options={options} /></QueryClientProvider>));
    },
    get page() { return result.page!; },
    get tabs() { return result.tabs; },
    initial: (route: BrowseRoute) => result.buildInitialPage(route),
  };
}

async function run(page: BrowsePage, id: string) {
  const action = page.actions[id];
  if (action?.type !== 'run') throw new Error(`No action for ${id}`);
  await act(async () => { await action.run(); });
}

describe('CarPlay cached and live pages', () => {
  it('enables stored Home mixes and playlists when SQLite finishes opening offline', () => {
    fake.offline = true;
    fake.storeLoaded = false;
    fake.streamed = [makeTrack(1)];
    fake.home = { sections: [{ kind: 'items', id: 'jump-back-in', title: '', items: [
      { kind: 'mix', mix: storedMix }, { kind: 'playlist', playlist: storedPlaylist },
    ] }] };
    const view = browse();
    view.show(null);
    expect(view.tabs[0]!.actions).toEqual({});
    act(() => {
      fake.storeLoaded = true;
      fake.version++;
      fake.listeners.forEach(listener => listener());
    });
    expect(Object.keys(view.tabs[0]!.actions)).toEqual(['home:jump-back-in:mix:m1', 'home:jump-back-in:playlist:p1']);
    view.client.setQueryData(queryKeys.album('a1'), { ...storedAlbum, title: 'Old cached title', discs: [] });
    view.show(albumRoute);
    expect(view.initial(albumRoute).list).toEqual(view.page.list);
    expect(view.page.list.title).toBe('Album One');
  });

  it.each(['preset', 'similar', 'id', 'section'])('resolves the same offline %s mix for Home, push and refresh', source => {
    fake.offline = true;
    fake.storeLoaded = false;
    fake.streamed = [makeTrack(1)];
    const view = browse();
    const mix: MixDetail = { ...storedMix, id: 'm2', presetSlug: 'evening' };
    if (source === 'similar') Object.assign(mix, { presetSlug: undefined, trackCount: 0, seed: { type: 'artist', id: 'ar1' } });
    fake.home = { sections: [{ kind: 'items', id: 'jump-back-in', title: '', items: [{ kind: 'mix', mix }] }] };
    if (source === 'section') fake.home.sections.push({ kind: 'tracks', id: 'rediscover', title: 'Rediscover', mix, tracks: mix.tracks });
    else view.client.setQueryData(source === 'preset' ? queryKeys.presetMix('evening')
      : source === 'similar' ? queryKeys.similarMix('artist', 'ar1') : queryKeys.mix(mix.id), mix);
    view.show(null);
    const open = view.tabs[0]!.actions['home:jump-back-in:mix:m2'];
    if (open?.type !== 'open') throw new Error('Missing mix');
    const initial = view.initial(open.route);
    view.show(open.route);
    expect(view.page.list).toEqual(initial.list);
    expect(view.page.actions.play?.type).toBe('play');
  });

  it('warms materialized Home presets in the background and skips lazy generation', () => {
    fake.home = { sections: [{ kind: 'items', id: 'made-for-you', title: 'Made for you', items: [
      { kind: 'mix', mix: { ...storedMix, id: 'evening', presetSlug: 'evening' } },
      { kind: 'mix', mix: { ...storedMix, id: 'lazy', trackCount: 0, presetSlug: 'lazy' } },
    ] }] };
    const view = browse();
    view.show(null);
    expect(fake.prefetch).toHaveBeenCalledExactlyOnceWith('mix', 'preset:evening', { later: true });
  });

  it('opens a downloaded album in collection order even when its recordings were last seen on other albums', () => {
    fake.offline = true;
    fake.downloaded = [{ ...makeTrack(1, 'other'), position: 8 }, makeTrack(2, 'single')];
    fake.collections = [collection('album', fake.downloaded)];
    const view = browse();
    view.show(null);
    const open = view.tabs[2]!.actions['downloaded:album:a1'];
    expect(open).toMatchObject({ type: 'open', route: { id: 'a1', downloaded: true } });
    if (open?.type !== 'open') throw new Error('Missing album');
    view.show(open.route);
    expect(view.page.actions.play).toMatchObject({ tracks: [{ id: 't-1' }, { id: 't-2' }] });
  });

  it('recognizes an offline library album by its tracks even if the cache names another release', () => {
    fake.offline = true;
    fake.streamed = [makeTrack(1, 'other')];
    const view = browse();
    view.show(null);
    expect(view.tabs[1]!.actions['album:a1']).toMatchObject({ type: 'open' });
    expect(view.initial(albumRoute).actions['song:t-1:0']).toMatchObject({ type: 'play' });
  });

  it('keeps Library and Downloads availability separate when their playlist contents differ', () => {
    fake.offline = true;
    fake.downloaded = [makeTrack(2)];
    fake.collections = [collection('playlist', fake.downloaded)];
    fake.library.push({ kind: 'playlist', playlist: storedPlaylist, playedAt: null, pinned: false });
    const view = browse();
    view.show(null);
    expect(view.tabs[1]!.actions['playlist:p1']).toBeUndefined();
    const open = view.tabs[2]!.actions['downloaded:playlist:p1'];
    if (open?.type !== 'open') throw new Error('Missing playlist');
    expect(view.initial(open.route).actions.play).toMatchObject({ tracks: [{ id: 't-2' }] });
  });

  it('keeps a cache-only song in Library likes without enabling a blocked Downloads list', () => {
    fake.offline = true;
    fake.library = [{ kind: 'liked', pinned: false, playedAt: null }];
    fake.downloaded = [{ ...makeTrack(1), blocked: true }];
    fake.queued = [makeTrack(2)];
    fake.streamed = fake.queued;
    fake.liked = [...fake.downloaded, ...fake.queued];
    fake.collections = [collection('liked', fake.liked)];
    const view = browse();
    view.show(likedRoute);
    expect(view.tabs[1]!.actions.liked?.type).toBe('open');
    expect(view.page.actions['song:t-2:0']?.type).toBe('play');
    expect(view.initial({ ...likedRoute, downloaded: true }).actions).toEqual({});
    expect(view.tabs[2]!.actions['downloaded:liked']).toBeUndefined();
    fake.downloaded = fake.liked;
    fake.queued = [];
    view.show(null);
    expect(view.tabs[2]!.actions['downloaded:liked']?.type).toBe('open');
  });

  it.each(['album', 'playlist'] as const)('opens the %s with no saved page when a queued recording is cached on another release', kind => {
    fake.offline = true;
    fake.storeLoaded = false;
    fake.library.push({ kind: 'playlist', playlist: storedPlaylist, playedAt: null, pinned: false });
    fake.queued = [makeTrack(1, 'other')];
    fake.streamed = fake.queued;
    fake.collections = [collection(kind, fake.queued)];
    const view = browse();
    const route = kind === 'album' ? albumRoute : { type: 'playlist', id: 'p1', title: 'Road Trip' } as const;
    view.show(route);
    expect(view.tabs).toHaveLength(2);
    expect(view.page.actions.play).toMatchObject({ tracks: [{ id: 't-1' }] });
    expect(view.tabs[1]!.actions[`${kind}:${route.id}`]?.type).toBe('open');
  });

  it('keeps other cached album songs available when a shared recording is queued', () => {
    fake.offline = true;
    fake.storeLoaded = false;
    fake.queued = [makeTrack(1, 'other')];
    fake.streamed = [makeTrack(2)];
    fake.collections = [collection('album', fake.queued)];
    const view = browse();
    view.show(albumRoute);
    expect(view.tabs[1]!.actions['album:a1']?.type).toBe('open');
    expect(view.initial(albumRoute).actions['song:t-2:1']?.type).toBe('play');
    expect(view.page.actions['song:t-1:0']).toBeUndefined();
    fake.streamed.push(makeTrack(1));
    view.show(albumRoute);
    expect(view.page.actions.play).toMatchObject({ tracks: [{ id: 't-1' }, { id: 't-2' }] });
  });

  it('keeps repeated entries in a local album and appends each extra cached song once', () => {
    fake.offline = true;
    fake.storeLoaded = false;
    const shared = makeTrack(3, 'other');
    const local = makeTrack(2);
    fake.downloaded = [shared, local];
    fake.collections = [collection('album', [shared, local, shared])];
    fake.streamed = [local, makeTrack(1)];
    const view = browse();
    view.show(albumRoute);
    expect(view.page.actions.play).toMatchObject({ tracks: [{ id: 't-3' }, { id: 't-2' }, { id: 't-3' }, { id: 't-1' }] });
    expect(view.initial({ ...albumRoute, downloaded: true }).actions.play).toMatchObject({
      tracks: [{ id: 't-3' }, { id: 't-2' }, { id: 't-3' }],
    });
  });

  it.each([true, false])('applies album artist blocks in Downloads while keeping a guest song playable (offline %s)', offline => {
    fake.offline = offline;
    fake.viewer = { role: 'member', canAcquire: false, blockedArtistIds: ['ar1'] };
    fake.downloaded = [{ ...makeTrack(1), artists: [{ id: 'guest', name: 'Guest' }] }];
    fake.collections = [collection('album', fake.downloaded)];
    const view = browse();
    view.show({ type: 'downloaded-songs', title: 'Songs' });
    expect(view.page.actions['song:t-1:0']?.type).toBe('play');
    expect(view.tabs[1]!.actions['album:a1']).toBeUndefined();
    expect(view.tabs[2]!.actions['downloaded:album:a1']).toBeUndefined();
    expect(rows(view.tabs[2]!).find(row => row.id === 'downloaded:album:a1')?.detail).toBe('Artist blocked');
  });

  it('applies saved album credits to a release found through a cached guest song', () => {
    fake.offline = true;
    fake.storeLoaded = false;
    fake.viewer = { role: 'member', canAcquire: false, blockedArtistIds: ['ar1'] };
    fake.streamed = [{ ...makeTrack(1), artists: [{ id: 'guest', name: 'Guest' }] }];
    const view = browse();
    view.client.setQueryData(queryKeys.album('a1'), storedAlbum);
    view.show({ type: 'artist', id: 'guest', title: 'Guest' });
    expect(rows(view.page).find(row => row.id === 'album:a1')?.detail).toBe('Artist blocked');
    expect(view.page.actions['album:a1']).toBeUndefined();
  });

  it.each(['streamed', 'downloaded'] as const)('uses indexed album credits before all tracks sync for a %s guest song', source => {
    fake.offline = true;
    fake.viewer = { role: 'member', canAcquire: false, blockedArtistIds: ['ar1'] };
    const guest = { ...makeTrack(1), artists: [{ id: 'guest', name: 'Guest' }] };
    fake[source] = [guest];
    const index = new LibraryIndex();
    index.loaded = true;
    index.snapshotCursor = 'next-page';
    index.tracks.set(syncTrackKey(guest), guest);
    index.albums.set('a1', {
      ...storedAlbum,
      discs: [{ disc: 1, title: null, tracks: [guest, makeTrack(2)].map(track => ({ key: syncTrackKey(track), position: track.position })) }],
    });
    expect(index.album('a1')).toBeUndefined();
    fake.index = index;
    if (source === 'downloaded') {
      fake.collections = [{ ...collection('album', [guest]), album: { ...storedAlbum, artists: guest.artists } }];
    }
    const view = browse();
    view.show({ type: 'artist', id: 'guest', title: 'Guest' });
    expect(rows(view.page).find(row => row.id === 'album:a1')?.detail).toBe('Artist blocked');
    expect(view.page.actions['album:a1']).toBeUndefined();
    if (source === 'downloaded') expect(view.tabs[2]!.actions['downloaded:album:a1']).toBeUndefined();
  });

  it('reconciles downloaded metadata before checking blocks, explicit restrictions and collection playability', () => {
    fake.downloaded = [makeTrack(1), makeTrack(2)];
    fake.saved.set('t-1', { ...makeTrack(1), blocked: true });
    fake.saved.set('t-2', { ...makeTrack(2), explicit: true });
    fake.viewer = { role: 'member', canAcquire: false, allowsExplicit: false };
    fake.collections = [collection('album', fake.downloaded), collection('playlist', fake.downloaded)];
    fake.library.push({ kind: 'playlist', playlist: storedPlaylist, playedAt: null, pinned: false });
    const view = browse();
    const songs = { type: 'downloaded-songs', title: 'Songs' } as const;
    view.show(songs);
    expect(view.page.actions).toEqual({});
    fake.offline = true;
    view.show(songs);
    expect(rows(view.page).map(row => row.detail)).toEqual(['Song blocked', 'Explicit content is off']);
    expect(view.tabs[1]!.actions).toEqual({});
    expect(Object.keys(view.tabs[2]!.actions)).toEqual(['downloaded-songs']);
  });

  it.each(['album', 'playlist'] as const)('settles a deleted downloaded %s and sorts unknown positions last', kind => {
    fake.downloaded = [{ ...makeTrack(4), disc: null }, { ...makeTrack(3), position: null }, makeTrack(2), makeTrack(1)];
    fake.collections = [collection(kind, fake.downloaded)];
    const view = browse();
    const route = { type: kind, id: kind === 'album' ? 'a1' : 'p1', title: 'Saved', downloaded: true };
    view.show(route);
    if (kind === 'album') expect(rows(view.page).slice(2).map(row => row.title)).toEqual(['Song 1', 'Song 2', 'Song 3', 'Song 4']);
    fake.collections = [];
    view.show(route);
    expect(view.page.list.emptyTitle).toBe('Download removed');
    expect(view.page.list.loading).toBeFalsy();
    expect(view.page.actions).toEqual({});
  });

  it('prepares the selected album format for all online actions only', () => {
    fake.album = { ...storedAlbum, versionId: 'missing', canAcquireFormats: true };
    fake.viewer = { role: 'admin', canAcquire: true };
    const view = browse();
    view.show(albumRoute);
    for (const page of [view.initial(albumRoute), view.page]) {
      for (const id of ['play', 'shuffle', 'song:t-1:0']) expect(page.actions[id]).toMatchObject({ options: { prepare: true } });
    }
    fake.offline = true;
    fake.downloaded = [makeTrack(1)];
    view.show(albumRoute);
    expect(view.page.actions.play).toMatchObject({ options: { prepare: false } });
  });

  it('shows terminal not-found messages over stale album and mix answers', () => {
    fake.error = new ApiError(404, 'not_found', 'Gone');
    const view = browse();
    for (const route of [albumRoute, { type: 'mix', id: 'm1', title: 'Mix' } as const]) {
      view.show(route);
      expect(view.page.list.emptyDetail).toContain('isn’t on the server');
      expect(view.page.actions).toEqual({});
    }
  });

  it('opens the entire artist song list and every page beyond the twelve-release preview', async () => {
    fake.releases = Array.from({ length: 30 }, (_, i) => ({ ...storedAlbum, id: String(i) }));
    fake.artist = {
      id: 'ar1', name: 'Artist', topTracks: liked350, sections: [{ key: 'album', title: 'Albums', items: fake.releases.slice(0, 12), total: 30 }],
    } as ArtistDetail;
    const view = browse();
    view.show({ type: 'artist', id: 'ar1', title: 'Artist' });
    const allSongs = view.page.actions['all:songs'];
    const allAlbums = view.page.actions['all:album'];
    if (allSongs?.type !== 'open' || allAlbums?.type !== 'open') throw new Error('Missing artist rows');
    view.show(allSongs.route);
    expect(view.page.actions['song:t-6:5']).toMatchObject({ options: { start: 5, context: { type: 'artist', id: 'ar1' } } });
    view.show(allAlbums.route);
    expect(fake.useReleases).toHaveBeenLastCalledWith('ar1', 'album', true);
    await run(view.page, 'next-page');
    expect(view.page.actions['album:29']).toMatchObject({ type: 'open' });
  });

  it('includes locally kept albums on an uncached artist page', () => {
    fake.offline = true;
    fake.downloaded = [makeTrack(1), makeTrack(2), makeTrack(3, 'a2')];
    const view = browse();
    const route = { type: 'artist', id: 'ar1', title: 'Artist' } as const;
    view.show(route);
    expect(view.initial(route).list).toEqual(view.page.list);
    expect(view.page.actions).toMatchObject({ 'album:a1': { type: 'open' }, 'album:a2': { type: 'open' } });
    expect(rows(view.page).filter(row => row.id === 'album:a1')).toHaveLength(1);
  });
});

describe('CarPlay pagination and external servers', () => {
  it.each([0, 1])('keeps Library reachable online with a tab count of %i', maximumTabCount => {
    fake.downloaded = [makeTrack(1)];
    const view = browse();
    view.show(null, { maximumTabCount });
    expect(view.tabs.map(tab => tab.list.id)).toEqual(['library']);
    fake.offline = true;
    view.show(null, { maximumTabCount });
    expect(view.tabs.map(tab => tab.list.id)).toEqual(['downloads']);
  });

  it('deduplicates external Library row IDs, lifts pins and remembers a short page in both directions', async () => {
    fake.external = true;
    const item = (id: string, pinned = false): LibraryItem => ({ kind: 'album', album: { ...storedAlbum, id }, pinned, playedAt: null });
    fake.library = [item('A'), item('B'), item('C'), item('A'), item('D', true)];
    fake.moreLibrary = true;
    fake.loadLibrary.mockImplementation(() => {
      fake.library = [...fake.library, item('E'), item('F'), item('G'), item('H')];
      fake.moreLibrary = false;
    });
    const view = browse();
    const library = () => view.tabs[1]!;
    const ids = () => rows(library()).map(row => row.id);
    view.show(null, { maximumItems: 5 });
    expect(ids()).toEqual(['album:D', 'album:A', 'album:B', 'next-page']);
    await run(library(), 'next-page');
    expect(ids()).toEqual(['previous-page', 'album:C', 'next-page']);
    await run(library(), 'next-page');
    expect(ids()).toEqual(['previous-page', 'album:E', 'album:F', 'album:G', 'next-page']);
    await run(library(), 'previous-page');
    expect(ids()).toEqual(['previous-page', 'album:C', 'next-page']);
    await run(library(), 'next-page');
    expect(ids()[1]).toBe('album:E');
    expect(fake.loadLibrary).toHaveBeenCalledTimes(1);
    view.show(null, { maximumItems: 5, generation: 2 });
    expect(ids()[0]).toBe('album:D');
  });

  it('keeps the parent offset while a child pages, then resets on shrink and after returning to a tab', async () => {
    fake.album = { ...storedAlbum, discs: [{ disc: 1, title: null, tracks: liked350 }] };
    const view = browse();
    view.show(likedRoute);
    await run(view.page, 'next-page');
    view.show(albumRoute);
    await run(view.page, 'next-page');
    await run(view.page, 'next-page');
    expect(view.page.offset).toBe(40);
    view.show(likedRoute);
    expect(view.page.offset).toBe(20);
    fake.liked = [makeTrack(1)];
    view.show(likedRoute);
    expect(view.page.offset).toBe(0);
    fake.liked = liked350;
    view.show(likedRoute);
    expect(view.page.offset).toBe(0);
    await run(view.page, 'next-page');
    view.show(null);
    view.show(likedRoute);
    expect(view.page.offset).toBe(0);
  });

  it('reads cached external likes, shows playable ones first offline, and disables an empty destination', () => {
    fake.external = fake.offline = true;
    fake.library = [{ kind: 'liked', pinned: false, playedAt: null }];
    const view = browse();
    view.client.setQueryData([...queryKeys.likes(), 'track'], { pages: [{ items: liked350, nextCursor: null }] });
    view.show(null);
    expect(view.tabs[1]!.actions.liked).toBeUndefined();
    fake.streamed = [makeTrack(350)];
    view.show(likedRoute);
    expect(view.tabs[1]!.actions.liked?.type).toBe('open');
    expect(view.initial(likedRoute).list).toEqual(view.page.list);
    expect(rows(view.page)[2]).toMatchObject({ title: 'Song 350', enabled: true });
    expect(rows(view.page)[3]).toMatchObject({ title: 'Song 1', enabled: false });
  });

  it('passes the deadline signal to external likes, aborts pagination and falls back only on a non-abort failure', async () => {
    fake.external = true;
    fake.liked = [makeTrack(1), makeTrack(2)];
    fake.next = 'next';
    fake.downloaded = [makeTrack(2)];
    const view = browse();
    view.show(likedRoute);
    const play = view.page.actions.play;
    if (play?.type !== 'play' || !play.loadTracks) throw new Error('Missing paged playback');
    const controller = new AbortController();
    fake.api.userdata.likes.mockImplementationOnce(async () => {
      controller.abort();
      return { items: [makeTrack(3)], nextCursor: 'more' };
    });
    await expect(play.loadTracks(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fake.api.userdata.likes).toHaveBeenCalledExactlyOnceWith('track', { cursor: 'next', limit: 200 }, { signal: controller.signal });
    fake.api.userdata.likes.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'));
    await expect(play.loadTracks()).rejects.toMatchObject({ name: 'AbortError' });
    fake.api.userdata.likes.mockRejectedValue(new Error('Connection lost'));
    await expect(play.loadTracks()).resolves.toEqual([makeTrack(2)]);
    fake.downloaded = [];
    await expect(play.loadTracks()).rejects.toThrow('Connection lost');
  });
});

describe('CarPlay Up Next subscriptions', () => {
  it('uses SQLite metadata offline and refreshes file availability and cover URIs without changing the queue', () => {
    fake.offline = true;
    const track = makeTrack(1);
    track.album!.artwork = { id: 'art', color: null, thumbhash: null };
    fake.saved.set(track.id, track);
    const entries = [{ id: 'q1', trackId: track.id, albumId: 'a1', state: 'ready' as const, durationMs: 1 }];
    let page!: BrowsePage;
    function Queue() {
      page = useCarPlayQueue({ enabled: true, entries, limits, current: null, offset: 0, onPage: vi.fn() })!;
      return null;
    }
    const root = createRoot(document.createElement('div'));
    cleanups.push(() => act(() => root.unmount()));
    act(() => root.render(<Queue />));
    expect(rows(page)[0]).toMatchObject({ title: 'Song 1', enabled: false, detail: 'Not downloaded' });
    fake.downloaded = [track];
    act(() => root.render(<Queue />));
    expect(rows(page)[0]).toMatchObject({ title: 'Song 1', enabled: true });
    for (const uri of ['file:///new.webp', null]) {
      act(() => {
        fake.art = uri;
        fake.artVersion++;
        fake.artListeners.forEach(listener => listener());
      });
      expect(rows(page)[0]!.imageUrl).toBe(uri ?? undefined);
    }
  });
});
