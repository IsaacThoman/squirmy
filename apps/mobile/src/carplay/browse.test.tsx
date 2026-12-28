// @vitest-environment jsdom
import type { AlbumDetail, MixDetail, PlaylistDetail, TrackSummary } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCarPlayBrowse } from './browse';
import type { BrowseRoute, CarPlayLimits } from './templates';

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
  presetMixCalls: vi.fn(),
  useLibraryItemsCalls: [] as unknown[],
  useLikedTracksCalls: [] as unknown[],
  useAlbumCalls: [] as unknown[],
}));

const fakeStore = {
  serves: () => fake.storeLoaded,
  freshAt: () => Date.now(),
  subscribe: () => () => undefined,
  index: {
    get loaded() { return fake.storeLoaded; },
    album: (id: string) => (id === 'a1' ? storedAlbum : undefined),
    playlist: (id: string) => (id === 'p1' ? storedPlaylist : undefined),
    mix: (id: string) => (id === 'm1' ? storedMix : undefined),
    likedTracks: () => liked350,
  },
};

vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: 'signedIn', server: { url: 'https://music.example', wantlistEnabled: false } } }),
  useAccountKey: () => 'acc1',
  useServerUrl: () => 'https://music.example',
  useSignedInApi: () => ({ userdata: { likes: vi.fn() } }),
  useWantlistEnabled: () => false,
}));
vi.mock('../library-store/hooks', () => ({
  useLibraryStore: () => fakeStore,
}));
vi.mock('../library/capabilities', () => ({
  useCapabilities: () => ({ customMixes: true }),
}));
vi.mock('../downloads/DownloadsProvider', () => ({
  useAvailabilityNow: () => ({ offline: fake.offline, viewer: null, canPlay: () => true, downloaded: () => false }),
  useAvailability: () => ({ offline: fake.offline, viewer: null, canPlay: () => true, downloaded: () => false }),
  useDownloadManager: () => null,
}));
vi.mock('../streamingCache/context', () => ({
  useStreamingCache: () => null,
}));
vi.mock('../data/library', () => ({
  useTrackStore: () => ({ subscribe: () => () => undefined, get: () => undefined, peek: () => undefined }),
}));
vi.mock('../data/cache', () => ({
  peekSavedPage: (client: QueryClient, key: readonly unknown[]) => client.getQueryData(key),
}));
vi.mock('../data/queries', () => ({
  useHome: () => ({ data: { sections: [] }, error: null, refetch: vi.fn() }),
  useLibraryItems: (sort: string, enabled: boolean, opts?: unknown) => {
    fake.useLibraryItemsCalls.push([sort, enabled, opts]);
    return {
      data: { pages: [{ items: [{ kind: 'album', album: storedAlbum, playedAt: null, pinned: false }], nextCursor: null }] },
      items: [{ kind: 'album', album: storedAlbum, playedAt: null, pinned: false }],
      hasNextPage: false,
      fetchNextPage: vi.fn(),
      error: null,
      refetch: vi.fn(),
    };
  },
  useAlbum: (id: string, opts: unknown) => {
    fake.useAlbumCalls.push([id, opts]);
    return { query: { data: id === 'a1' ? storedAlbum : undefined, isPlaceholderData: false, error: null }, checkAgain: vi.fn() };
  },
  useArtist: () => ({ data: undefined, isPlaceholderData: false, error: null, refetch: vi.fn() }),
  usePlaylist: () => ({ data: undefined, isPlaceholderData: false, error: null, refetch: vi.fn() }),
  useMix: () => ({ data: undefined, isPlaceholderData: false, error: null, refetch: vi.fn() }),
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
    return {
      data: { pages: [{ items: liked350.slice(0, 300), nextCursor: null }] },
      items: liked350.slice(0, 300),
      all: liked350,
      hasNextPage: true,
      fetchNextPage: vi.fn(),
      error: null,
      refetch: vi.fn(),
    };
  },
  usePagePrefetch: () => vi.fn(),
}));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fake.offline = false;
  fake.storeLoaded = true;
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
