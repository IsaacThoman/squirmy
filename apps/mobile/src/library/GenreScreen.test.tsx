// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlbumSummary } from '@squirmy/contracts';
import { GenreScreen, PlaylistScreen, SongsScreen } from './Pages';

const harness = vi.hoisted(() => ({
  albums: {
    data: undefined as unknown,
    items: [] as AlbumSummary[],
    isPending: true,
    isError: false,
    isFetchingNextPage: false,
    loadMore: vi.fn(),
    refetch: vi.fn(),
  },
  recommended: {
    data: undefined as AlbumSummary[] | undefined,
    isPending: true,
    isError: false,
    fetchStatus: 'fetching' as 'fetching' | 'paused' | 'idle',
    refetch: vi.fn(),
  },
  gridProps: null as { loading?: boolean; sections: readonly { title?: string; items: readonly unknown[] }[] } | null,
}));

const sampleAlbum = (id: string): AlbumSummary => ({
  id, mbid: null, title: `Album ${id}`, artistCredit: 'Artist', artists: [], year: 2024, type: 'album',
  artwork: null, availability: 'full', trackCount: 10, ownedTrackCount: 10,
});

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', isTV: false },
  Share: { share: vi.fn() },
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
}));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn() }));
vi.mock('expo-image', () => ({ Image: () => null }));
vi.mock('expo-linking', () => ({ createURL: () => '' }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('expo-web-browser', () => ({ openBrowserAsync: vi.fn() }));
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({}),
  useQueryClient: () => ({ setQueryData: vi.fn(), setQueriesData: vi.fn() }),
}));
vi.mock('../data/albums', () => ({ awaitsTrackList: () => false }));
vi.mock('../data/artists', () => ({ isArtistSectionKey: () => false, releaseGroups: () => [] }));
vi.mock('./BrowseControls', () => ({ TitleMenu: () => null }));
vi.mock('./AlbumButtons', () => ({}));
vi.mock('./queued', () => ({ reportQueued: vi.fn() }));
vi.mock('./versions', () => ({ versionFailure: () => '', versionsButton: () => false }));
vi.mock('./SongListPage', () => ({ shortListSeparatorEnd: 0 }));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: 'signedIn', server: {}, user: { id: 'u1' } } }),
  useServerUrl: () => 'https://music.example.com',
  useSignedInApi: () => ({}),
  useWantlistEnabled: () => false,
}));
vi.mock('../data/library', () => ({
  useLibraryActions: () => ({}),
  useLiked: () => false,
  useLikeFailure: () => undefined,
  usePlaylistActions: () => ({}),
  usePlaylistFailure: () => undefined,
  useWanted: () => false,
  useWantFailure: () => undefined,
}));
vi.mock('../data/queries', () => ({
  useAlbum: () => ({}),
  useArtist: () => ({}),
  useArtistSongs: () => ({ data: { id: 'mix', name: 'my new artist · Top songs', artistSongs: { kind: 'top' }, tracks: [] } }),
  useArtistReleases: () => ({}),
  useGenreAlbums: () => harness.albums,
  useGenreCovers: () => [],
  useGenreRecommendations: () => harness.recommended,
  useGenres: () => ({ data: [{ name: 'Jazz', albumCount: 4 }] }),
  useHistory: () => ({}),
  useHome: () => ({}),
  useLikedTracks: () => ({}),
  useMix: () => ({}),
  usePagePrefetch: () => vi.fn(),
  usePlaylist: () => {
    const updated = new Date();
    updated.setDate(updated.getDate() - 4);
    return { data: {
      id: 'p1', name: 'Favorites', ownerId: 'u1', updatedAt: updated.toISOString(), artworks: [],
      items: ['one', 'two'].map(itemId => ({ itemId, track: { durationMs: 60000 } })),
    } };
  },
  useSimilarMix: () => ({}),
  useUpdateSettings: () => ({ mutate: vi.fn(), isPending: false }),
  useUserSettings: () => ({ data: undefined }),
}));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: false }) }));
vi.mock('../tabChrome', async () => ({ TabWindowInsets: (await import('react')).createContext({ bottom: 34 }) }));
vi.mock('./useOfflineView', () => ({ useOfflineView: () => ({}) }));
vi.mock('./shareLink', () => ({ useShareChoices: () => () => [], useShareItem: () => vi.fn() }));
vi.mock('../downloads/DownloadsProvider', () => ({
  useAnyPlayable: () => false,
  useAvailabilityFlags: () => ({ offline: false, viewer: null }),
  useDownloadActions: () => ({}),
  useDownloadedAlbum: () => undefined,
  useDownloadedLikes: () => undefined,
  useDownloadedPlaylist: () => undefined,
}));
vi.mock('../playback', () => ({ useCollectionPlayback: () => null, usePlaybackActions: () => ({}) }));
vi.mock('../player/engine', () => ({ supportedCodecs: () => new Set<string>() }));
vi.mock('./DownloadControl', () => ({ useDownloadControl: () => ({}) }));
vi.mock('./shared', () => ({
  albumCollection: (album: AlbumSummary) => ({ key: album.id, title: album.title }),
  albumTypeLabels: {},
  artistCollection: () => ({}),
  collectionBackdrop: () => null,
  CollectionRail: () => null,
  FailureLine: () => null,
  likedCollection: () => ({}),
  mixCollection: () => ({}),
  playlistCollection: () => ({}),
  QueryState: ({ query }: { query: { isPending: boolean } }) => (query.isPending ? <span role="progressbar" /> : null),
  recentCollection: () => ({}),
  tapFeedback: vi.fn(),
}));
vi.mock('../inlineFeedback', () => ({ announce: vi.fn(), useBriefFailures: () => ({ failures: new Map(), fail: vi.fn(), drop: vi.fn() }) }));
vi.mock('./collectionActions', () => ({ albumPlaylistSheet: vi.fn() }));
vi.mock('./pending', () => ({ useStartGuard: () => ({ run: vi.fn(), pending: () => false }) }));
vi.mock('./useAcquireFormats', () => ({ useAlbumFormats: () => ({}) }));
vi.mock('./useVersionPick', () => ({ useVersionPick: () => vi.fn() }));
vi.mock('./useOverdue', () => ({ useOverdue: () => false }));
vi.mock('./useMixCommands', () => ({ useMixCommands: () => ({}) }));
vi.mock('../MenuSheet', () => ({ useMenuSheet: () => ({ open: vi.fn(), sheet: null }) }));
vi.mock('./SongList', () => ({ SongList: () => null }));
vi.mock('./usePlayAll', () => ({ usePlayAll: () => ({}) }));
vi.mock('./SkeletonRows', () => ({ SkeletonRows: () => null, skeletonRowHeight: 56 }));
vi.mock('./useSettled', () => ({ useTransitionSettled: () => true }));
vi.mock('../dialog', () => ({ showAlert: vi.fn() }));
vi.mock('../watch/useWatchActions', () => ({ useWatchActions: () => [] }));
vi.mock('./PageChrome', () => ({
  AlbumFooter: () => null,
  AlbumTracksBox: () => null,
  BlockedArtistBanner: () => null,
  CollectionGridPage: ({ sections, loading, footer }: { sections: readonly { title?: string; items: readonly unknown[] }[]; loading?: boolean; footer?: ReactNode }) => {
    harness.gridProps = { loading, sections };
    const totalItems = sections.reduce((sum, section) => sum + section.items.length, 0);
    const showSkeleton = Boolean(loading && totalItems === 0);
    return (
      <div>
        {showSkeleton && <div data-testid="skeleton-grid" />}
        {sections.map((section, idx) => section.items.length > 0 ? <div key={idx} data-testid={`section-${section.title ?? 'main'}`}>{section.items.length}</div> : null)}
        {!showSkeleton && footer}
      </div>
    );
  },
  DetailPage: ({ title, info, bottomInset, nav }: {
    title: string; info: string; bottomInset: number; nav: { role?: string; onPress?: () => void; label: string }[];
  }) => {
    const reorder = nav.find(item => item?.role === 'reorder');
    return <main data-bottom={bottomInset}>
      <h1>{title}</h1><p>{info}</p>
      {reorder && <button type="button" onClick={reorder.onPress}>{reorder.label}</button>}
    </main>;
  },
  DiscHeading: () => null,
  ExpandableText: () => null,
  LookingUp: () => null,
  NextPageFooter: () => null,
  PageEmptyState: ({ title }: { title: string }) => <div data-testid="empty-state">{title}</div>,
  PageFallback: () => null,
  PageSection: () => null,
  PlaceholderRows: () => null,
  ReadMoreLink: () => null,
  SimilarSongs: () => null,
  TrackSection: () => null,
}));

const link = (page: string, id: string) => `/${page}/${id}` as never;

beforeEach(() => {
  harness.albums = { data: undefined, items: [], isPending: true, isError: false, isFetchingNextPage: false, loadMore: vi.fn(), refetch: vi.fn() };
  harness.recommended = { data: undefined, isPending: true, isError: false, fetchStatus: 'fetching', refetch: vi.fn() };
  harness.gridProps = null;
});

afterEach(cleanup);

describe('iOS collection pages', () => {
  it('keeps the artist’s spelling and attaches the separator to the name before the title-cased heading', () => {
    render(<SongsScreen id="top~a1" onBack={vi.fn()} onOpen={vi.fn()} onTrackMenu={vi.fn()} link={link} />);
    expect(screen.getByRole('heading').textContent).toBe('my new artist\u00a0· Top Songs');
  });

  it('keeps the relative date together and reserves just the safe area while reordering', () => {
    render(<PlaylistScreen id="p1" bottomInset={155} onBack={vi.fn()} onOpen={vi.fn()} onTrackMenu={vi.fn()} link={link} />);
    expect(screen.getByText(/Updated/).textContent).toContain('4\u00a0days\u00a0ago');
    const bottom = () => screen.getByRole('main').getAttribute('data-bottom');
    expect(bottom()).toBe('155');
    fireEvent.click(screen.getByText('Reorder songs'));
    expect(bottom()).toBe('34');
    fireEvent.click(screen.getByText('Finish reordering'));
    expect(bottom()).toBe('155');
  });
});

describe('GenreScreen loading and empty states', () => {
  it('does not flash "No albums yet" while recommendations are still loading', () => {
    harness.albums = { ...harness.albums, data: { pages: [] }, items: [], isPending: false };
    harness.recommended = { ...harness.recommended, data: undefined, isPending: true, fetchStatus: 'fetching' };

    render(<GenreScreen id="Jazz" onBack={vi.fn()} onOpen={vi.fn()} onTrackMenu={vi.fn()} link={link} />);
    expect(screen.queryByTestId('empty-state')).toBeNull();
    expect(harness.gridProps?.loading).toBe(true);
  });

  it('shows "No albums yet" once both library albums and recommendations have settled empty', () => {
    harness.albums = { ...harness.albums, data: { pages: [] }, items: [], isPending: false };
    harness.recommended = { ...harness.recommended, data: [], isPending: false, fetchStatus: 'idle' };

    render(<GenreScreen id="Jazz" onBack={vi.fn()} onOpen={vi.fn()} onTrackMenu={vi.fn()} link={link} />);
    expect(screen.getByTestId('empty-state').textContent).toBe('No albums yet');
  });

  it('does not render a full-page skeleton above already-loaded recommendations on iOS', () => {
    harness.albums = { ...harness.albums, data: undefined, items: [], isPending: true };
    harness.recommended = { ...harness.recommended, data: [sampleAlbum('r1'), sampleAlbum('r2')], isPending: false, fetchStatus: 'idle' };

    render(<GenreScreen id="Jazz" onBack={vi.fn()} onOpen={vi.fn()} onTrackMenu={vi.fn()} link={link} />);
    expect(harness.gridProps?.loading).toBe(false);
    expect(screen.queryByTestId('skeleton-grid')).toBeNull();
    expect(screen.getByTestId('section-Recommended').textContent).toBe('2');
  });
});
