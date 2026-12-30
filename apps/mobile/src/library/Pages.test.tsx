// @vitest-environment jsdom
import type {
  AlbumDetail, Artwork, HomeResponse, LibraryItem, MixDetail, MixDiscoverResponse, MixSummary, Page, SearchResponse, TrackSummary,
} from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import { createContext, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '../../test/render';
import { showAlert } from '../dialog';
import { clearHandoffs, handedOff, handOff } from '../data/handoff';
import { track as makeTrack } from '../library-store/testRows';
import { AlbumScreen, PlaylistScreen, SongsScreen, syncMaterializedMix, type PageProps } from './Pages';

type DetailPropsCapture = {
  title: string;
  nav?: { menu?: { title: string; onPress: () => void }[] }[];
  info: string;
  buttons?: { label: string; disabled?: boolean; onPress: () => void }[];
  songs?: { sections: readonly unknown[]; footer?: unknown };
  children?: ReactNode;
};

const mocks = vi.hoisted(() => ({
  albumQuery: null as unknown,
  playlist: undefined as unknown,
  removePlaylist: vi.fn(),
  currentSession: vi.fn(),
  likedQuery: null as unknown,
  presetMixQuery: { data: undefined } as unknown,
  similarMixQuery: { data: undefined } as unknown,
  mixQuery: { data: undefined } as unknown,
  absorbMix: vi.fn(),
  downloadControlCalls: [] as Array<{ id: string; title: string; tracks: unknown; start: () => void }>,
  downloadLiked: vi.fn(),
  downloadAlbum: vi.fn(),
  detailProps: null as DetailPropsCapture | null,
  playback: null as 'playing' | 'paused' | null,
  playTracks: vi.fn(),
  pause: vi.fn(),
}));

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', isTV: false },
  Share: { share: vi.fn() },
  useWindowDimensions: () => ({ width: 393, height: 852, fontScale: 1 }),
}));
vi.mock('expo-web-browser', () => ({ openBrowserAsync: vi.fn() }));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: 'signedIn', user: { id: 'u1' } } }),
  useServerUrl: () => 'http://localhost',
  useSignedInApi: () => ({ radio: { mixRuns: vi.fn(async () => ({ items: [] })) } }),
  useWantlistEnabled: () => false,
}));
vi.mock('../data/library', () => ({
  useLibraryActions: () => ({ setLiked: vi.fn(), setWanted: vi.fn(), setArtistBlocked: vi.fn() }),
  useLiked: (_type: string, _id: string | undefined, fromServer?: boolean) => Boolean(fromServer),
  useLikeFailure: () => undefined,
  usePlaylistActions: () => ({ isCurrentSession: mocks.currentSession, remove: mocks.removePlaylist, move: vi.fn(), removeItem: vi.fn(), restoreOrder: vi.fn() }),
  usePlaylistFailure: () => undefined,
  useWanted: () => false,
  useWantFailure: () => undefined,
}));
vi.mock('../library-store/hooks', () => ({
  useLibraryStore: () => ({ absorbMix: mocks.absorbMix }),
}));
vi.mock('../data/queries', () => ({
  useAlbum: () => ({ query: mocks.albumQuery, checkAgain: vi.fn() }),
  useArtist: () => ({ data: undefined, isPending: false }),
  useArtistReleases: () => ({ items: [], loadMore: vi.fn(), isFetchingNextPage: false }),
  useArtistSongs: () => mocks.mixQuery,
  useGenreAlbums: () => ({ items: [], loadMore: vi.fn(), isFetchingNextPage: false }),
  useGenreCovers: () => [],
  useGenreRecommendations: () => ({ data: [], isPending: false, fetchStatus: 'idle' }),
  useGenres: () => ({ data: [] }),
  useHistory: () => ({ data: undefined, items: [], hasNextPage: false, loadMore: vi.fn(), isFetchingNextPage: false }),
  useHome: () => ({ data: undefined }),
  useLikedTracks: () => mocks.likedQuery,
  useMix: () => mocks.mixQuery,
  usePagePrefetch: () => vi.fn(),
  usePlaylist: () => ({ data: mocks.playlist, isPlaceholderData: false, error: null }),
  usePresetMix: () => mocks.presetMixQuery,
  useSimilarMix: () => mocks.similarMixQuery,
  useUpdateSettings: () => ({ mutate: vi.fn(), isPending: false }),
  useUserSettings: () => ({ data: undefined }),
}));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: false }) }));
vi.mock('../tabBarHidden', () => ({ useHideTabBarWhile: vi.fn(), useTabBarHidden: () => false }));
vi.mock('../tabChrome', () => ({ TabWindowInsets: createContext(null) }));
vi.mock('./shareLink', () => ({ useShareChoices: () => () => [], useShareItem: () => vi.fn() }));
vi.mock('../downloads/DownloadsProvider', () => ({
  useAnyPlayable: (tracks: readonly TrackSummary[]) => tracks.length > 0,
  useAvailabilityFlags: () => ({ offline: false, viewer: null }),
  useDownloadActions: () => ({ album: mocks.downloadAlbum, liked: mocks.downloadLiked, playlist: vi.fn() }),
  useDownloadedAlbum: () => undefined,
  useDownloadedLikes: () => undefined,
  useDownloadedPlaylist: () => undefined,
}));
vi.mock('../playback', () => ({
  useCollectionPlayback: () => mocks.playback,
  usePlaybackActions: () => ({ playTracks: mocks.playTracks, play: vi.fn(), pause: mocks.pause, continueFrom: vi.fn(), enqueue: vi.fn(() => true), countsForQueue: () => true }),
}));
vi.mock('../audioFormats', () => ({ atmosCapable: () => false }));
vi.mock('../player/engine', () => ({ supportedCodecs: () => [] }));
vi.mock('./DownloadControl', () => ({
  useDownloadControl: (id: string, title: string, tracks: unknown, start: () => void) => {
    mocks.downloadControlCalls.push({ id, title, tracks, start });
    return { nav: false, line: false };
  },
}));
vi.mock('./shared', async () => ({
  ...await import('./collections'),
  albumTypeLabels: { album: 'Album', ep: 'EP', single: 'Single', live: 'Live', compilation: 'Compilation', soundtrack: 'Soundtrack' },
  collectionBackdrop: () => null,
  CollectionRail: () => null,
  FailureLine: () => null,
  QueryState: () => null,
  tapFeedback: vi.fn(),
}));
vi.mock('../inlineFeedback', () => ({
  announce: vi.fn(),
  useBriefFailures: () => ({ failures: new Map(), fail: vi.fn(), drop: vi.fn() }),
}));
vi.mock('./collectionActions', () => ({ albumPlaylistSheet: () => '/sheet' }));
vi.mock('./useAcquireFormats', () => ({ useAlbumFormats: () => ({ data: undefined, isError: false, refetch: vi.fn() }) }));
vi.mock('./useVersionPick', () => ({ useVersionPick: () => vi.fn() }));
vi.mock('./versions', () => ({ versionFailure: () => '', versionsButton: () => false }));
vi.mock('./capabilities', () => ({
  useCapabilities: () => ({
    formatPicker: false, wantlist: false, similarAlbum: false, watch: false, sharing: false,
    playlists: true, playlistCollaborators: false, playlistReorderOwnerOnly: false, blocks: false,
    similarArtist: false, external: false, customMixes: true, saveMix: true, mixSnapshot: true, genreRecommendations: false,
  }),
}));
vi.mock('./queued', () => ({ reportQueued: vi.fn() }));
vi.mock('./useOfflineView', () => ({ useOfflineView: () => ({ only: undefined, summary: undefined, detail: null }) }));
vi.mock('./useOverdue', () => ({ useOverdue: () => false }));
vi.mock('./useMixCommands', () => ({
  useMixCommands: () => ({ busy: null, refresh: vi.fn(), snapshot: vi.fn(), restore: vi.fn(), remove: vi.fn() }),
}));
vi.mock('../MenuSheet', () => ({ useMenuSheet: () => ({ open: vi.fn(), sheet: null }) }));
vi.mock('./BrowseControls', () => ({ TitleMenu: () => null }));
vi.mock('./SongList', () => ({ SongList: () => null }));
vi.mock('./SongListPage', () => ({ shortListSeparatorEnd: 16 }));
vi.mock('./usePlayAll', () => ({ usePlayAll: () => ({ busy: false, failed: false, run: vi.fn(), enqueue: vi.fn() }) }));
vi.mock('./SkeletonRows', () => ({ SkeletonRows: () => <div data-testid="skeleton" />, skeletonRowHeight: 60 }));
vi.mock('./useSettled', () => ({ useTransitionSettled: () => false }));
vi.mock('./PageChrome', () => ({
  AlbumFooter: () => null,
  AlbumTracksBox: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  BlockedArtistBanner: () => null,
  CollectionGridPage: () => null,
  DetailPage: (props: DetailPropsCapture) => {
    mocks.detailProps = props;
    return <div data-testid="detail-page" data-info={props.info}>{props.children}</div>;
  },
  DiscHeading: () => null,
  ExpandableText: () => null,
  LookingUp: () => null,
  NextPageFooter: () => null,
  PageEmptyState: () => <div data-testid="empty" />,
  PageFallback: () => <div data-testid="fallback" />,
  PageSection: () => null,
  PlaceholderRows: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ReadMoreLink: () => null,
  SimilarSongs: () => null,
  TrackSection: () => null,
}));
vi.mock('../dialog', () => ({ showAlert: vi.fn() }));
vi.mock('../watch/useWatchActions', () => ({ useWatchActions: () => [] }));

const art = (id: string, color = '#112233'): Artwork => ({ id, color, thumbhash: null });

const baseProps = (id: string): PageProps => ({
  id,
  onBack: vi.fn(),
  onOpen: vi.fn(),
  onTrackMenu: vi.fn(),
  onOpenAccount: vi.fn(),
  onOpenDownloads: vi.fn(),
  link: (page, targetId) => `/${page}/${targetId}` as never,
});

const EPOCH_ISO = '1970-01-01T00:00:00.000Z';

describe('syncMaterializedMix', () => {
  afterEach(() => {
    clearHandoffs();
  });

  it('syncs materialized preset mix summary into discover, home, likes, library items, search, and handoff caches', () => {
    const client = new QueryClient();
    const unmaterialized: MixSummary = {
      id: 'mix-dreamy',
      name: 'Dreamy Mix',
      description: 'Hazy synths and reverb',
      artworks: [art('preview-1'), art('preview-2')],
      trackCount: 0,
      durationMs: 0,
      generatedAt: EPOCH_ISO,
      seed: null,
      liked: false,
      custom: false,
      presetSlug: 'mood:dreamy',
      presetCategory: 'mood',
    };
    const other: MixSummary = { ...unmaterialized, id: 'mix-calm', name: 'Calm Mix', presetSlug: 'mood:calm' };

    const discover: MixDiscoverResponse = {
      sections: [{ category: 'mood', title: 'Moods', items: [other, unmaterialized] }],
      totalCount: 2,
    };
    const home: HomeResponse = {
      sections: [{ kind: 'items', id: 'made-for-you', title: 'Made for you', items: [{ kind: 'mix', mix: unmaterialized }] }],
    };
    const likedMixes: InfiniteData<Page<MixSummary>> = {
      pages: [{ items: [unmaterialized], nextCursor: null }],
      pageParams: [undefined],
    };
    const libraryItems: InfiniteData<Page<LibraryItem>> = {
      pages: [{ items: [{ kind: 'mix', mix: unmaterialized, playedAt: null, pinned: false }], nextCursor: null }],
      pageParams: [undefined],
    };
    const searchResponse: SearchResponse = {
      library: { artists: [], albums: [], tracks: [], mixes: [unmaterialized], provider: null, top: null, ranked: [] },
      catalog: null,
      catalogStatus: 'ready',
    };

    client.setQueryData(queryKeys.mixDiscover(), discover);
    client.setQueryData(queryKeys.home(), home);
    client.setQueryData([...queryKeys.likes(), 'mix'], likedMixes);
    client.setQueryData([...queryKeys.libraryItems(), 'played'], libraryItems);
    client.setQueryData([...queryKeys.search(), 'combined', 'dreamy'], searchResponse);
    handOff({ kind: 'mix', summary: unmaterialized });

    const realTracks = [makeTrack('t1', 'a1'), makeTrack('t2', 'a2')];
    const materialized: MixDetail = {
      ...unmaterialized,
      description: 'Beach House, Cocteau Twins',
      artworks: [art('real-1', '#445566'), art('real-2', '#778899')],
      trackCount: 2,
      durationMs: 360_000,
      generatedAt: '2026-12-27T15:00:00.000Z',
      tracks: realTracks,
    };

    syncMaterializedMix(client, materialized);

    const updatedDiscover = client.getQueryData<MixDiscoverResponse>(queryKeys.mixDiscover())!;
    expect(updatedDiscover.sections[0]!.items[0]).toBe(other);
    expect(updatedDiscover.sections[0]!.items[1]).toEqual({
      ...unmaterialized,
      description: 'Beach House, Cocteau Twins',
      artworks: [art('real-1', '#445566'), art('real-2', '#778899')],
      trackCount: 2,
      durationMs: 360_000,
      generatedAt: '2026-12-27T15:00:00.000Z',
    });
    expect(client.getQueryData<HomeResponse>(queryKeys.home())?.sections[0]).toMatchObject({
      items: [{ kind: 'mix', mix: { artworks: [art('real-1', '#445566'), art('real-2', '#778899')], trackCount: 2 } }],
    });
    expect(client.getQueryData<InfiniteData<Page<MixSummary>>>([...queryKeys.likes(), 'mix'])?.pages[0]!.items[0]!.artworks)
      .toEqual([art('real-1', '#445566'), art('real-2', '#778899')]);
    expect(client.getQueryData<InfiniteData<Page<LibraryItem>>>([...queryKeys.libraryItems(), 'played'])?.pages[0]!.items[0])
      .toMatchObject({ kind: 'mix', mix: { generatedAt: '2026-12-27T15:00:00.000Z' } });
    expect(client.getQueryData<SearchResponse>([...queryKeys.search(), 'combined', 'dreamy'])?.library.mixes?.[0]!.artworks)
      .toEqual([art('real-1', '#445566'), art('real-2', '#778899')]);
    expect(handedOff('mix', 'preset:mood:dreamy')?.artworks).toEqual([art('real-1', '#445566'), art('real-2', '#778899')]);

    // Calling syncMaterializedMix again with identical data is a referential no-op.
    const discoverRef = client.getQueryData(queryKeys.mixDiscover());
    syncMaterializedMix(client, materialized);
    expect(client.getQueryData(queryKeys.mixDiscover())).toBe(discoverRef);
  });

  it('matches unmaterialized similar/artist mixes by seed even when id changes, and ignores epoch sentinels', () => {
    const client = new QueryClient();
    const syntheticArtistMix: MixSummary = {
      id: 'synthetic-artist-mix',
      name: 'Beach House Mix',
      description: 'Songs by Beach House and artists like them',
      artworks: [art('artist-fallback')],
      trackCount: 0,
      durationMs: 0,
      generatedAt: EPOCH_ISO,
      seed: { type: 'artist', id: 'artist-1' },
      liked: false,
      custom: false,
    };
    client.setQueryData<SearchResponse>([...queryKeys.search(), 'combined', 'beach'], {
      library: {
        artists: [], albums: [], tracks: [],
        mixes: [syntheticArtistMix],
        mixRank: [{ id: 'synthetic-artist-mix', score: 0.8 }],
        provider: null, top: null, ranked: [],
      },
      catalog: null,
      catalogStatus: 'ready',
    });

    // Epoch sentinel must never overwrite cached summaries.
    syncMaterializedMix(client, { ...syntheticArtistMix, artworks: [art('bad')], tracks: [] });
    expect(client.getQueryData<SearchResponse>([...queryKeys.search(), 'combined', 'beach'])?.library.mixes?.[0]!.artworks)
      .toEqual([art('artist-fallback')]);

    // Real materialized similar mix replaces id, artworks, trackCount, durationMs, generatedAt and updates mixRank.
    syncMaterializedMix(client, {
      ...syntheticArtistMix,
      id: 'real-similar-id',
      name: 'Similar to Beach House',
      description: 'Beach House, Alvvays',
      artworks: [art('real-cover')],
      trackCount: 25,
      durationMs: 5_000_000,
      generatedAt: '2026-12-27T16:00:00.000Z',
      tracks: [makeTrack('t1', 'a1')],
    });
    const updated = client.getQueryData<SearchResponse>([...queryKeys.search(), 'combined', 'beach'])!;
    expect(updated.library.mixes?.[0]).toMatchObject({
      id: 'real-similar-id',
      name: 'Beach House Mix',
      description: 'Beach House, Alvvays',
      artworks: [art('real-cover')],
      trackCount: 25,
      generatedAt: '2026-12-27T16:00:00.000Z',
    });
    expect(updated.library.mixRank).toEqual([{ id: 'real-similar-id', score: 0.8 }]);
  });
});

describe('MixScreen', () => {
  beforeEach(() => {
    mocks.detailProps = null;
    mocks.absorbMix.mockReset();
    clearHandoffs();
  });

  it('omits Updated Dec 31, 1969 on unmaterialized placeholders, keeps songs list mounted, and syncs Mixes catalog once settled', () => {
    const client = new QueryClient();
    const unmaterialized: MixSummary = {
      id: 'mix-acoustic',
      name: 'Acoustic Mix',
      description: 'Unplugged guitars',
      artworks: [art('preview-cover')],
      trackCount: 0,
      durationMs: 0,
      generatedAt: EPOCH_ISO,
      seed: null,
      liked: false,
      custom: false,
      presetSlug: 'mood:acoustic-vibe',
      presetCategory: 'mood',
    };
    client.setQueryData<MixDiscoverResponse>(queryKeys.mixDiscover(), {
      sections: [{ category: 'mood', title: 'Moods', items: [unmaterialized] }],
      totalCount: 1,
    });
    handOff({ kind: 'mix', summary: unmaterialized });

    // 1. Placeholder render while preset mix materializes.
    mocks.presetMixQuery = {
      data: { ...unmaterialized, tracks: [] } satisfies MixDetail,
      isPlaceholderData: true,
      isPending: false,
      isError: false,
    };

    const view = render(
      <QueryClientProvider client={client}>
        <SongsScreen {...baseProps('preset~mood:acoustic-vibe')} />
      </QueryClientProvider>,
    );

    expect(mocks.detailProps?.info).toBe('Mix');
    expect(mocks.detailProps?.info).not.toContain('1969');
    expect(mocks.detailProps?.info).not.toContain('1970');
    // Keeps SongListPage mounted with empty sections while placeholder loads (no ScrollView <-> NativeList swap).
    expect(mocks.detailProps?.songs).toBeDefined();
    expect(mocks.detailProps?.songs?.sections).toEqual([]);
    // Placeholder data must not sync into catalog cache or store.
    expect(client.getQueryData<MixDiscoverResponse>(queryKeys.mixDiscover())?.sections[0]!.items[0]!.artworks)
      .toEqual([art('preview-cover')]);
    expect(mocks.absorbMix).not.toHaveBeenCalled();

    // 2. Settled real data arrives from GET /mixes/preset/:slug.
    const settled: MixDetail = {
      ...unmaterialized,
      description: 'Nick Drake, Elliott Smith',
      artworks: [art('real-acoustic-1'), art('real-acoustic-2')],
      trackCount: 2,
      durationMs: 320_000,
      generatedAt: new Date().toISOString(),
      tracks: [makeTrack('t1', 'a1'), makeTrack('t2', 'a2')],
    };
    mocks.presetMixQuery = {
      data: settled,
      isPlaceholderData: false,
      isPending: false,
      isError: false,
    };

    act(() => {
      view.rerender(
        <QueryClientProvider client={client}>
          <SongsScreen {...baseProps('preset~mood:acoustic-vibe')} />
        </QueryClientProvider>,
      );
    });

    expect(mocks.detailProps?.info).toBe('Mix · Updated today');
    expect(mocks.detailProps?.songs?.sections).toHaveLength(1);
    expect(client.getQueryData<MixDiscoverResponse>(queryKeys.mixDiscover())?.sections[0]!.items[0]).toMatchObject({
      artworks: [art('real-acoustic-1'), art('real-acoustic-2')],
      trackCount: 2,
      durationMs: 320_000,
      description: 'Nick Drake, Elliott Smith',
    });
    expect(handedOff('mix', 'preset:mood:acoustic-vibe')?.artworks).toEqual([art('real-acoustic-1'), art('real-acoustic-2')]);
    expect(mocks.absorbMix).toHaveBeenCalledWith(settled);
  });
});

describe('AlbumScreen', () => {
  beforeEach(() => {
    mocks.downloadControlCalls = [];
  });

  it('has Play and Shuffle under its header, and Pause while it plays', () => {
    const album = {
      id: 'alb-1', title: 'Bloom', artistCredit: 'Beach House', artists: [], type: 'album', genres: [], artwork: null, trackCount: 1,
      availability: 'full', discs: [{ disc: 1, title: null, tracks: [makeTrack('t1', 'alb-1')] }], versions: [], moreBy: null,
    } as unknown as AlbumDetail;
    mocks.albumQuery = { data: album, isPlaceholderData: false };
    const show = () => {
      render(<QueryClientProvider client={new QueryClient()}><AlbumScreen {...baseProps('alb-1')} /></QueryClientProvider>);
      return mocks.detailProps!.buttons!;
    };
    mocks.playback = null;
    const idle = show();
    expect(idle.map(button => button.label)).toEqual(['Play', 'Shuffle']);
    idle[0]!.onPress();
    expect(mocks.playTracks).toHaveBeenLastCalledWith(album.discs[0]!.tracks, expect.objectContaining({ shuffle: false, context: { type: 'album', id: 'alb-1', title: 'Bloom' } }));

    mocks.playback = 'playing';
    const playing = show();
    expect(playing.map(button => button.label)).toEqual(['Pause', 'Shuffle']);
    playing[0]!.onPress();
    expect(mocks.pause).toHaveBeenCalledTimes(1);
    mocks.playback = null;

    // Opened from its tile, it knows no songs yet: the buttons keep their place.
    mocks.albumQuery = { data: { ...album, discs: [] }, isPlaceholderData: true };
    expect(show().map(button => button.disabled)).toEqual([true, true]);
  });

  it('memoizes flattened album tracks passed to useDownloadControl across re-renders', () => {
    const client = new QueryClient();
    const albumData = {
      id: 'alb-1',
      title: 'Bloom',
      artistCredit: 'Beach House',
      artists: [{ id: 'ar-1', name: 'Beach House' }],
      type: 'album',
      genres: ['Dream Pop'],
      year: 2012,
      artwork: art('alb-art'),
      trackCount: 2,
      durationMs: 400_000,
      liked: false,
      wanted: false,
      discs: [{ disc: 1, title: null, tracks: [makeTrack('t1', 'alb-1'), makeTrack('t2', 'alb-1')] }],
      versions: [],
      moreBy: null,
      releaseDate: null,
      label: null,
      description: null,
    } as unknown as AlbumDetail;
    mocks.albumQuery = { data: albumData, isPlaceholderData: false, isPending: false, isError: false };

    const view = render(
      <QueryClientProvider client={client}>
        <AlbumScreen {...baseProps('alb-1')} />
      </QueryClientProvider>,
    );
    act(() => {
      view.rerender(
        <QueryClientProvider client={client}>
          <AlbumScreen {...baseProps('alb-1')} bottomInset={160} />
        </QueryClientProvider>,
      );
    });

    expect(mocks.downloadControlCalls).toHaveLength(2);
    expect(mocks.downloadControlCalls[0]!.tracks).toBe(mocks.downloadControlCalls[1]!.tracks);
    expect(mocks.downloadControlCalls[0]!.tracks).toHaveLength(2);
  });
});

it.each([true, false])('navigates back after playlist deletion only for the current session (%s)', async current => {
  const props = baseProps('my-playlist');
  mocks.playlist = {
    id: props.id, name: 'Private', ownerId: 'u1', artworks: [], items: [], trackCount: 0,
    durationMs: 0, updatedAt: '2026-01-01T00:00:00Z',
  };
  const request = Promise.withResolvers<void>();
  mocks.removePlaylist.mockReturnValueOnce(request.promise);
  mocks.currentSession.mockReturnValue(true);
  render(<QueryClientProvider client={new QueryClient()}><PlaylistScreen {...props} /></QueryClientProvider>);
  const menu = mocks.detailProps?.nav?.flatMap(entry => entry?.menu ?? []);
  menu?.find(action => action.title === 'Delete Playlist')!.onPress();
  const confirm = vi.mocked(showAlert).mock.lastCall?.[2]?.find(button => button.style === 'destructive');
  act(() => confirm?.onPress?.());
  expect(mocks.removePlaylist).toHaveBeenCalledWith(props.id);
  mocks.currentSession.mockReturnValue(current);
  await act(async () => { request.resolve(); });
  expect(props.onBack).toHaveBeenCalledTimes(current ? 1 : 0);
  mocks.playlist = undefined;
});

describe('LikedScreen', () => {
  beforeEach(() => {
    mocks.downloadControlCalls = [];
    mocks.downloadLiked.mockReset();
  });

  it('passes all liked tracks (liked.all) rather than the 300-item slice to useDownloadControl and download.liked', () => {
    const client = new QueryClient();
    const allTracks = Array.from({ length: 350 }, (_, index) => makeTrack(`t-${index}`, 'alb-1'));
    const firstSlice = allTracks.slice(0, 300);
    mocks.likedQuery = {
      data: { pages: [{ items: firstSlice, nextCursor: null }], pageParams: [undefined] },
      items: firstSlice,
      all: allTracks,
      hasNextPage: true,
      isFetchingNextPage: false,
      isError: false,
      isPending: false,
      loadMore: vi.fn(),
      showAll: vi.fn(),
    };

    render(
      <QueryClientProvider client={client}>
        <PlaylistScreen {...baseProps('liked')} />
      </QueryClientProvider>,
    );

    expect(mocks.downloadControlCalls).toHaveLength(1);
    expect(mocks.downloadControlCalls[0]!.tracks).toBe(allTracks);
    mocks.downloadControlCalls[0]!.start();
    expect(mocks.downloadLiked).toHaveBeenCalledExactlyOnceWith(allTracks);
  });

  it('falls back to liked.items when liked.all is unavailable', () => {
    const client = new QueryClient();
    const items = [makeTrack('t-1', 'alb-1'), makeTrack('t-2', 'alb-1')];
    mocks.likedQuery = {
      data: { pages: [{ items, nextCursor: null }], pageParams: [undefined] },
      items,
      hasNextPage: false,
      isFetchingNextPage: false,
      isError: false,
      isPending: false,
      loadMore: vi.fn(),
    };

    render(
      <QueryClientProvider client={client}>
        <PlaylistScreen {...baseProps('liked')} />
      </QueryClientProvider>,
    );

    expect(mocks.downloadControlCalls).toHaveLength(1);
    expect(mocks.downloadControlCalls[0]!.tracks).toBe(items);
    mocks.downloadControlCalls[0]!.start();
    expect(mocks.downloadLiked).toHaveBeenCalledExactlyOnceWith(items);
  });
});
