import { ApiError, LYRICS_FOLLOW_MS, SEARCH_WAIT_MS, searchPageItems, searchPendingRetryMs, type ArtistSongKind, type CallOptions, type Viewer } from '@squirmy/client-core';
import type {
  AlbumDetail, AlbumSummary, DetailQuery, ArtistSectionKey, ArtistSummary, LibraryItemsSort, LibrarySort, Lyrics, MixDetail, MixDiscoverResponse, MixSeed, MixSummary, Page, SearchResultKind, SearchResponse, SearchResults, TrackSummary, UpdateUserSettings, UserSettings,
} from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { keepPreviousData, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient, type Query, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSignedInApi, type Api } from '../account/AccountProvider';
import { albumPlaceholder, awaitsTrackList, findAlbumSummary, playlistPlaceholder, trackListWaitMs } from './albums';
import { artistPlaceholder, findArtistSummary, pendingArtistFollowMs } from './artists';
import { persistConfirmed } from './confirmed';
import { useFollowPending } from './followPending';
import { handedOff } from './handoff';
import { enqueuePrefetch } from './prefetchQueue';
import { albumMixAvailable } from '../library/albumActions';
import type { AlbumMembership } from '../library/librarySearch';
import type { LibraryStore } from '../library-store/store';
import { useLibraryStore, useStoredAlbum, useStoredArtist, useStoredLibraryItems, useStoredLiked, useStoredMix, useStoredMixes, useStoredPlaylist, useStoredPlaylists } from '../library-store/hooks';
import { useTrackStore } from './library';
import { useScreenQueries } from '../screenVisibility';

const pageSize = 60;
const searchDelayMs = 150;

/** A query against the signed-in server, refreshed by realtime changes while its screen is in front. Disabled while signed out. */
function useApiQuery<T>(queryKey: readonly unknown[], fetch: (api: Api) => Promise<T>, options: { enabled?: boolean; subscribed?: boolean } = {}) {
  const api = useSignedInApi();
  const active = Boolean(api) && options.enabled !== false;
  useScreenQueries(...active ? [queryKey] : []);
  return useQuery({ queryKey, queryFn: () => fetch(api!), enabled: active, subscribed: options.subscribed });
}

const noItems: never[] = [];

/**
 * A cursor-paginated list. `items` flattens the pages loaded so far. While its screen is
 * mounted, behind another or not, a reconnect keeps the pages the list shows.
 */
function usePagedQuery<T>(queryKey: readonly unknown[], fetch: (api: Api, cursor: string | undefined) => Promise<Page<T>>, enabled = true) {
  const api = useSignedInApi();
  const active = Boolean(api) && enabled;
  useScreenQueries(...active ? [queryKey] : []);
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => fetch(api!, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.nextCursor ?? undefined,
    enabled: active,
  });
  // Flattened once per answer, so a list built from `items` is not built again on every render.
  const pages = query.data?.pages;
  const items = useMemo(() => pages?.flatMap(page => page.items) ?? (noItems as T[]), [pages]);
  return { ...query, items, loadMore: () => { if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage(); } };
}

type PagedQuery<T> = ReturnType<typeof usePagedQuery<T>>;

/**
 * Songs a page shows from the library store, kept for queue rows and the lock screen as a
 * server answer's are (`usePrime`), once the page has drawn.
 */
function usePrimeStored(tracks: readonly TrackSummary[] | undefined) {
  const store = useTrackStore();
  useEffect(() => {
    if (tracks?.length) store.prime(tracks);
  }, [store, tracks]);
}

/**
 * A list the library store holds whole, in the shape of `usePagedQuery`'s answer: one page,
 * nothing more to load. Its query stays disabled meanwhile, so the server's invalidations
 * reach the list through the store's changes rather than a refetch of every page.
 */
function useStoredPages<T>(query: PagedQuery<T>, stored: readonly T[] | undefined, step?: number): StoredPages<T> {
  // A long list is drawn a part at a time, as the server's pages were: a list of thousands of
  // rows built at once holds the frame that opens it. Playing it takes it whole (`all`).
  const [shown, setShown] = useState(step ?? Infinity);
  // The page shows the rest once it has opened: a native list laid out whole once never grows
  // again, where a step added as it scrolls laid out every row again (UIKit's list layout).
  const showAll = useCallback(() => setShown(Infinity), []);
  const items = useMemo(() => (stored && stored.length > shown ? stored.slice(0, shown) : stored), [shown, stored]);
  const data = useMemo(() => items && { pages: [{ items: items as T[], nextCursor: null }], pageParams: [undefined] }, [items]);
  const more = Boolean(stored && items && items.length < stored.length);
  const loadMore = useCallback(() => {
    if (more && step && items) setShown(items.length + Math.max(step, items.length));
  }, [items, more, step]);
  const fetchNextPage = useCallback(async () => {
    loadMore();
    return { data, isError: false, isSuccess: true, error: null } as unknown as Awaited<ReturnType<PagedQuery<T>['fetchNextPage']>>;
  }, [data, loadMore]);
  return useMemo(() => {
    if (!stored || !items || !data) return query;
    return {
      ...query, data, items: items as T[], all: stored, status: 'success', isPending: false, isSuccess: true, isError: false, error: null,
      isLoading: false, isFetching: false, isRefetching: false, isPlaceholderData: false,
      hasNextPage: more, isFetchingNextPage: false, isFetchNextPageError: false,
      // Each step at least doubles what is shown: a native list lays all of a section's rows out
      // again for every step (UIKit's list layout), so ten thousand songs in steps of 300 cost the
      // square of their length; doubling makes that a handful of steps.
      loadMore,
      fetchNextPage,
      showAll,
    } as StoredPages<T>;
  }, [data, fetchNextPage, items, loadMore, more, query, showAll, stored]);
}

/** `usePagedQuery`'s answer for a list the library store may hold whole: `all` of it, and `showAll` to show it so. */
type StoredPages<T> = PagedQuery<T> & { all?: readonly T[]; showAll?: () => void };

/** Tracks a response carries are kept for queue rows and the lock screen, so they need no second request. */
function usePrime() {
  const tracks = useTrackStore();
  return useCallback(<T>(value: T, list: (value: T) => readonly TrackSummary[]) => {
    tracks.prime(list(value));
    return value;
  }, [tracks]);
}

/** The device's time zone, by which the server orders Home for the time of day. */
function timeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export function useHome(enabled = true, { subscribed = enabled }: { subscribed?: boolean } = {}) {
  const prime = usePrime();
  return useApiQuery(queryKeys.home(), async api => prime(await api.catalog.home({ tz: timeZone() }),
    home => home.sections.flatMap(section => section.kind === 'tracks' ? section.tracks : [])), { enabled, subscribed });
}

function mixPlaceholder(summary: MixSummary): MixDetail {
  return { ...summary, tracks: [] };
}

function patchDiscoverMix(queryClient: QueryClient, mix: MixDetail): void {
  const { tracks: _tracks, config: _config, ...summary } = mix;
  queryClient.setQueryData<MixDiscoverResponse>(queryKeys.mixDiscover(), current => {
    if (!current) return current;
    let changed = false;
    const sections = current.sections.map(section => {
      const items = section.items.map(item => {
        if (item.id !== mix.id && (!mix.presetSlug || item.presetSlug !== mix.presetSlug)) return item;
        changed = true;
        return { ...item, ...summary };
      });
      return { ...section, items };
    });
    return changed ? { ...current, sections } : current;
  });
}

/** A mix by its id, from Home's Made for you, Jump back in, or the Library. Saved mixes open from the library store. */
export function useMix(id: string, enabled = true) {
  const prime = usePrime();
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const store = useLibraryStore();
  const stored = useStoredMix(id);
  const placeholder = useMemo(() => {
    if (!id || stored || queryClient.getQueryData(queryKeys.mix(id)) !== undefined) return undefined;
    const summary = handedOff('mix', id);
    return summary && mixPlaceholder(summary);
    // Re-evaluate only when `id` or `queryClient` changes so `handedOff` isn't consumed again mid-render.
  }, [id, queryClient]);
  const active = Boolean(api) && enabled && id.length > 0;
  useScreenQueries(...active ? [queryKeys.mix(id)] : []);
  const query = useQuery({
    queryKey: queryKeys.mix(id),
    queryFn: async () => {
      const mix = await api!.radio.mix(id);
      store?.absorbMix(mix);
      if (mix.presetSlug) patchDiscoverMix(queryClient, mix);
      return prime(mix, value => value.tracks);
    },
    enabled: active,
    placeholderData: stored ? undefined : placeholder,
    initialData: stored,
    initialDataUpdatedAt: store?.freshAt(),
    refetchOnMount: query => (query.state.data?.artistSongs || query.state.data?.mostPlayedWindow) ? 'always' : true,
  });
  const tracks = query.data?.tracks;
  usePrimeStored(tracks && tracks === stored?.tracks ? tracks : undefined);
  return query;
}

/** The request behind a song's, album's or artist's Similar songs mix, shared by its page and by `usePagePrefetch`. */
export function similarMixQuery(api: Api, queryClient: QueryClient, { type, id }: MixSeed, prime?: ReturnType<typeof usePrime>) {
  return {
    queryKey: queryKeys.similarMix(type, id),
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const mix = await (type === 'track' ? api.radio.trackMix(id) : type === 'album' ? api.radio.albumMix(id) : api.radio.artistMix(id));
      if (!signal.aborted) {
        // A request from a closed page or account must not write to the active cache.
        queryClient.setQueryData(queryKeys.mix(mix.id), mix);
        prime?.(mix, value => value.tracks);
      }
      return mix;
    },
  };
}

/**
 * Opens a song or album's mix and keeps it available by its playback context id too. `quiet`:
 * its answer does not render the caller, which reads it when it renders for its own reasons.
 */
export function useSimilarMix(seed: MixSeed, { enabled = true, quiet = false }: { enabled?: boolean; quiet?: boolean } = {}) {
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const prime = usePrime();
  const active = enabled && Boolean(api);
  useScreenQueries(...active ? [queryKeys.similarMix(seed.type, seed.id)] : []);
  return useQuery({
    ...similarMixQuery(api!, queryClient, seed, prime), enabled: active,
    ...quiet ? { notifyOnChangeProps: [] } : {},
  });
}

// Cover touches, page opens and menu actions all materialize the same discovery preset.
export function presetMixQuery(api: Api, queryClient: QueryClient, slug: string, prime?: ReturnType<typeof usePrime>) {
  return {
    queryKey: queryKeys.presetMix(slug),
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const mix = await api.radio.presetMix(slug);
      if (!signal.aborted) {
        queryClient.setQueryData(queryKeys.mix(mix.id), mix);
        patchDiscoverMix(queryClient, mix);
        prime?.(mix, value => value.tracks);
      }
      return mix;
    },
  };
}

/** Opens a lazy preset mix by slug (`GET /mixes/preset/:slug`), generating it for today if needed. */
export function usePresetMix(slug: string, enabled = true) {
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const prime = usePrime();
  const placeholder = useMemo(() => {
    if (!slug || queryClient.getQueryData(queryKeys.presetMix(slug)) !== undefined) return undefined;
    const summary = handedOff('mix', `preset:${slug}`);
    return summary && mixPlaceholder(summary);
  }, [queryClient, slug]);
  const active = enabled && Boolean(api) && slug.length > 0;
  useScreenQueries(...active ? [queryKeys.presetMix(slug)] : []);
  return useQuery({
    ...presetMixQuery(api!, queryClient, slug, prime),
    enabled: active,
    placeholderData: placeholder,
  });
}

/** Categorized daily and preset mixes for Library → Mixes discovery (`GET /mixes/discover`). */
export function useDiscoverMixes(enabled = true) {
  return useApiQuery(queryKeys.mixDiscover(), api => api.radio.discoverMixes(), { enabled });
}

/** Albums, artists, playlists and Liked Songs in one list, in `sort`'s order: whole from the library store once it has synced. */
export function useLibraryItems(sort: LibraryItemsSort, enabled = true, { network = enabled }: { network?: boolean } = {}) {
  const stored = useStoredLibraryItems(sort, enabled && sort === 'played', enabled);
  const query = usePagedQuery([...queryKeys.libraryItems(), sort], (api, cursor) => api.catalog.items({ sort, cursor, limit: pageSize }),
    network && !stored);
  return useStoredPages(query, enabled ? stored : undefined);
}

/**
 * The server's albums (its collection), whatever is in the user's library: On this server,
 * Home's See all. Under `library()`, so what changes the library or the collection reads it again.
 */
export function useServerAlbums(sort: LibrarySort, enabled = true) {
  return usePagedQuery([...queryKeys.collectionAlbums(), sort], (api, cursor) => api.catalog.collectionAlbums({ sort, cursor, limit: pageSize }), enabled);
}

/** What each of the Library's own lists holds. */
type LibraryLists = { albums: AlbumSummary; artists: ArtistSummary; tracks: TrackSummary };

/**
 * One of the Library's lists of a kind (`GET /library/albums`, `/artists`, `/tracks`), a page
 * at a time, in `sort`'s order: the Apple TV Library's categories, as web's filters.
 */
export function useLibraryList<K extends keyof LibraryLists>(kind: K, sort: LibrarySort, enabled = true) {
  const prime = usePrime();
  const keys = { albums: queryKeys.libraryAlbums, artists: queryKeys.libraryArtists, tracks: queryKeys.libraryTracks };
  return usePagedQuery<LibraryLists[K]>([...keys[kind](), 'list', sort], async (api, cursor) => {
    const query = { sort, cursor, limit: pageSize };
    switch (kind) {
      case 'albums': return await api.catalog.albums(query) as Page<LibraryLists[K]>;
      case 'artists': return await api.catalog.artists(query) as Page<LibraryLists[K]>;
      default: return prime(await api.catalog.tracks(query), page => page.items) as Page<LibraryLists[K]>;
    }
  }, enabled);
}

/** Library albums read in pages of the server's largest size, up to this many, for `useLibraryAlbumIds`. */
const membershipPageSize = 200;
const membershipLimit = 2000;

/**
 * The ids of the albums in the library, which the library search keeps its album matches
 * to (`libraryAlbumMatches`). Up to `membershipLimit` are read; `complete` says whether that
 * was all of them. Kept under the album list's key, so what invalidates the list reads it again.
 */
export function useLibraryAlbumIds(enabled: boolean) {
  return useApiQuery([...queryKeys.libraryAlbums(), 'ids'], async (api): Promise<AlbumMembership> => {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await api.catalog.albums({ sort: 'recent', cursor, limit: membershipPageSize });
      ids.push(...page.items.map(album => album.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor && ids.length < membershipLimit);
    return { ids, complete: !cursor };
  }, { enabled });
}

/** Rows of Liked Songs drawn at once from the library store, and added each time the list nears its end. */
const likedStep = 300;

/** Liked Songs, newest first: from the library store once it has synced (`all` holds every song), else a page at a time. */
export function useLikedTracks(enabled = true, { network = enabled }: { network?: boolean } = {}) {
  const prime = usePrime();
  const stored = useStoredLiked(enabled);
  usePrimeStored(enabled ? stored : undefined);
  const query = usePagedQuery([...queryKeys.likes(), 'track'],
    async (api, cursor) => prime(await api.userdata.likes('track', { cursor, limit: pageSize }), page => page.items), network && !stored);
  return useStoredPages(query, enabled ? stored : undefined, likedStep);
}

/** Saved mixes, newest first: from the library store once it has synced, else a page at a time. */
export function useLikedMixes(enabled = true) {
  const stored = useStoredMixes(enabled);
  const query = usePagedQuery([...queryKeys.likes(), 'mix'],
    (api, cursor) => api.userdata.likes('mix', { cursor, limit: pageSize }), enabled && !stored);
  return useStoredPages(query, enabled ? stored : undefined);
}

/** Every saved mix, for filtering and finding one by name in the Library. */
export function useAllLikedMixes(enabled = true) {
  const list = useLikedMixes(enabled);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = list;
  useEffect(() => {
    if (enabled && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [enabled, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  return { ...list, complete: Boolean(list.data) && !hasNextPage };
}

export function useHistory() {
  const prime = usePrime();
  return usePagedQuery(queryKeys.history(),
    async (api, cursor) => prime(await api.userdata.history({ cursor, limit: pageSize }), page => page.items.map(item => item.track)));
}

/** Visible playlists, newest updated first: from the library store once it has synced, else a page at a time. */
export function usePlaylists(enabled = true) {
  const stored = useStoredPlaylists(enabled);
  const query = usePagedQuery([...queryKeys.playlists(), 'list'],
    (api, cursor) => api.userdata.playlists({ cursor, limit: pageSize }), enabled && !stored);
  return useStoredPages(query, enabled ? stored : undefined);
}

/**
 * Every one of the user's playlists, for finding one by name: the pages after the first are
 * asked for at once rather than as a list scrolls. A page that fails stops there; `complete`
 * says whether the list is whole.
 */
export function useAllPlaylists(enabled = true) {
  const list = usePlaylists(enabled);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = list;
  useEffect(() => {
    if (enabled && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [enabled, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  return { ...list, complete: Boolean(list.data) && !hasNextPage };
}

/**
 * `value`, unless its request was dropped (`signal`) while it was being read: a search typed
 * past is not kept (`prime`) for a query no one shows. TanStack Query drops a search's request
 * when nothing shows it any more, as typing moves to the next query.
 */
function unlessDropped<T>(value: T, signal: AbortSignal): T {
  if (signal.aborted) throw new ApiError(0, 'aborted', 'The search was dropped');
  return value;
}

/** The request behind each kind of page a tile opens, shared by the page and by `usePagePrefetch`. */
function pageQueries(api: Api, prime: ReturnType<typeof usePrime>, store: LibraryStore | null = null) {
  // A library album's or playlist's answer is kept in the library store too, which holds what
  // the page shows the next time it opens.
  return {
    album: (id: string) => ({
      queryKey: queryKeys.album(id),
      queryFn: async () => {
        const album = await api.catalog.album(id);
        store?.absorbAlbum(album);
        return prime(album, value => value.discs.flatMap(disc => disc.tracks));
      },
    }),
    artist: (id: string) => ({
      queryKey: queryKeys.artist(id),
      queryFn: async () => prime(await api.catalog.artist(id), artist => artist.topTracks),
    }),
    playlist: (id: string) => ({
      queryKey: queryKeys.playlist(id),
      queryFn: async () => {
        const playlist = await api.userdata.playlist(id);
        store?.absorbPlaylist(playlist);
        return prime(playlist, value => value.items.map(item => item.track));
      },
    }),
  };
}

/**
 * The summary a page draws its header from until it loads: the one the tile that opened it
 * handed over (`handOff`), found at once. Without one (a link from a song, a deep link), and
 * with nothing of the page cached, the lists already on the phone are looked through.
 */
function usePagePlaceholder<T>(queryKey: readonly unknown[], id: string, handed: () => T | undefined, find: (data: unknown[]) => T | undefined): { id: string; summary: T | undefined } {
  const queryClient = useQueryClient();
  return useMemo(() => ({
    id,
    summary: !id || queryClient.getQueryData(queryKey) !== undefined ? undefined
      : handed() ?? find(queryClient.getQueryCache().getAll().map(query => query.state.data)),
    // Re-evaluate only when `id` or `queryClient` changes so `handed()` is read once per route.
  }), [id, queryClient]);
}

/** `enabled: false` for a screen that may not need the album, such as a song's add-to-playlist sheet. */
export function useAlbum(id: string, { enabled = true, background = false, libraryOnly = false }: { enabled?: boolean; background?: boolean; libraryOnly?: boolean } = {}) {
  const prime = usePrime();
  const api = useSignedInApi();
  const store = useLibraryStore();
  // A library album opens from the device, whole: the server's answer then adds only its
  // other versions and More by, which the store does not keep (so it is asked for at once,
  // unless the caller only needs the tracks, as CarPlay does).
  const stored = useStoredAlbum(id);
  // Looked up once per page: the header draws from the tile that opened it.
  const initial = usePagePlaceholder(queryKeys.album(id), id, () => (stored ? undefined : handedOff('album', id)),
    data => (stored ? undefined : findAlbumSummary(data, id)));
  const placeholder = useMemo(() => initial.summary && albumPlaceholder(initial.summary), [initial.summary]);
  const active = Boolean(api) && enabled && id.length > 0;
  useScreenQueries(...active ? [queryKeys.album(id)] : []);
  const songs = (album: AlbumDetail) => album.discs.flatMap(disc => disc.tracks);
  const query = useQuery({
    ...pageQueries(api!, prime, store).album(id),
    enabled: active,
    initialData: stored,
    initialDataUpdatedAt: libraryOnly ? store?.freshAt() : 0,
    placeholderData: stored ? undefined : initial.id === id ? placeholder : undefined,
  });
  // An album the server has only heard of (from search or an artist's discography) comes
  // back without songs while the server looks them up: the page asks again with `wait`, and
  // the server answers when they are in, for `trackListWaitMs`; Check again starts over.
  const [round, setRound] = useState(0);
  useFollowPending({
    queryKey: queryKeys.album(id), pending: !query.isPlaceholderData && awaitsTrackList(query.data),
    enabled: Boolean(api) && enabled, background, forMs: trackListWaitMs, round,
    ask: async (wait, signal) => prime(await api!.catalog.album(id, { wait }, { signal }), songs),
    isPending: awaitsTrackList,
  });
  const { refetch } = query;
  const checkAgain = useCallback(() => {
    setRound(value => value + 1);
    return refetch();
  }, [refetch]);
  return { query, checkAgain };
}

/**
 * Every version of a song the server holds and the user's picks, for Track info. `albumId` is
 * the album the song plays from. Under the track's key, which the server invalidates after a pick.
 */
export function useTrackVersions(trackId: string | undefined, albumId: string | null | undefined, { enabled = true }: { enabled?: boolean } = {}) {
  return useApiQuery([...queryKeys.track(trackId ?? ''), 'versions', albumId ?? null],
    api => api.catalog.trackVersions(trackId!, albumId ? { albumId } : {}), { enabled: Boolean(trackId) && enabled });
}

/**
 * `enabled: false` until the page knows which artist. `poll: false` for a page that only
 * borrows the artist, such as an album page's rails: the invalidations are enough there, as on web.
 */
export function useArtist(id: string, { enabled = true, poll = true, background = false }: {
  enabled?: boolean; poll?: boolean; background?: boolean;
} = {}) {
  const prime = usePrime();
  const api = useSignedInApi();
  // A library artist's header is on the device; the rest of its page is the server's.
  const stored = useStoredArtist(id);
  // As for albums: the header draws at once from the tile or row that opened the page,
  // checking the O(1) library store before walking cached queries.
  const initial = usePagePlaceholder(queryKeys.artist(id), id, () => handedOff('artist', id) ?? stored, data => findArtistSummary(data, id));
  const placeholder = useMemo(() => initial.summary && artistPlaceholder(initial.summary), [initial.summary]);
  const active = Boolean(api) && enabled && id.length > 0;
  useScreenQueries(...active ? [queryKeys.artist(id)] : []);
  const query = useQuery({
    ...pageQueries(api!, prime).artist(id),
    enabled: active,
    placeholderData: initial.id === id ? placeholder : undefined,
  });
  // A page answered while the server still fetches the profile and discography is not
  // final: it asks again with `wait`, answered as each part lands, should an invalidation be missed.
  useFollowPending({
    queryKey: queryKeys.artist(id), pending: !query.isPlaceholderData && Boolean(query.data?.detailPending),
    enabled: Boolean(api) && enabled && poll, background, forMs: pendingArtistFollowMs,
    ask: async (wait, signal) => prime(await api!.catalog.artist(id, { wait }, { signal }), artist => artist.topTracks),
    isPending: artist => Boolean(artist.detailPending),
  });
  return query;
}

export function useArtistSongs(id: string, kind: ArtistSongKind, enabled = true) {
  const prime = usePrime();
  return useApiQuery(queryKeys.artistSongs(id, kind),
    async api => prime(await api.catalog.artistSongs(id, kind), result => result.tracks), { enabled });
}

export function usePlaylistFolders(enabled: boolean) {
  return useApiQuery(queryKeys.playlistFolders(), api => api.userdata.playlistFolders(), { enabled });
}

/**
 * A playlist's page. One the user can see opens from the library store, which the sync keeps
 * current: the server is asked again only when the store has not heard from it lately.
 * Another, opened from a tile, draws its header at once from the tile's summary, as an album's does.
 */
export function usePlaylist(id: string, enabled = true) {
  const prime = usePrime();
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const store = useLibraryStore();
  const stored = useStoredPlaylist(id);
  const placeholder = useMemo(() => {
    if (!id || stored || queryClient.getQueryData(queryKeys.playlist(id)) !== undefined) return undefined;
    const summary = handedOff('playlist', id);
    return summary && playlistPlaceholder(summary);
  }, [id, queryClient]);
  const active = Boolean(api) && enabled && id.length > 0;
  useScreenQueries(...active ? [queryKeys.playlist(id)] : []);
  const query = useQuery({
    ...pageQueries(api!, prime, store).playlist(id), enabled: active, placeholderData: stored ? undefined : placeholder,
    initialData: stored,
    initialDataUpdatedAt: store?.freshAt(),
  });
  const items = query.data?.items;
  usePrimeStored(useMemo(() => (items && items === stored?.items ? items.map(item => item.track) : undefined), [items, stored]));
  return query;
}

export type PageKind = 'album' | 'artist' | 'playlist' | 'mix';

/**
 * Starts loading a page before it is opened, so it is there when it draws: the page a tile is
 * about to open, as a finger lands on it, at once; with `later`, one likely to be opened next
 * (an artist's releases on screen), a few at a time behind whatever else is loading. A page
 * already loaded and fresh, or on its way, is not asked for again. What arrives is kept like
 * any page, whether or not it is opened.
 *
 * With `availability`, an album about to be opened has its Similar songs mix asked for too, as
 * its page would: the server makes it on the day's first request, which can take a while, and
 * the page shows it with its songs. Not for `later`: each would have the server make a mix.
 */
export function usePagePrefetch(availability?: { offline: boolean; viewer: Viewer | null }) {
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const prime = usePrime();
  const store = useLibraryStore();
  return useCallback((kind: PageKind, id: string, { later: background = false }: { later?: boolean } = {}) => {
    if (!api || !id) return;
    if (kind === 'mix') {
      const slug = id.startsWith('preset:') ? id.slice('preset:'.length) : null;
      if (slug === '' || (!slug && store?.index.mix(id))) return;
      const options = slug ? presetMixQuery(api, queryClient, slug, prime) : {
        queryKey: queryKeys.mix(id),
        queryFn: async () => {
          const mix = await api.radio.mix(id);
          store?.absorbMix(mix);
          if (mix.presetSlug) patchDiscoverMix(queryClient, mix);
          return prime(mix, value => value.tracks);
        },
      };
      const fetch = () => queryClient.getQueryState(options.queryKey)?.fetchStatus === 'fetching'
        ? Promise.resolve() : queryClient.prefetchQuery<MixDetail>(options);
      if (background) enqueuePrefetch(`mix:${id}`, fetch);
      else void fetch();
      return;
    }
    // A playlist the library store keeps opens from it with nothing to ask. A library album
    // is asked for its other versions and More by, with the stored page in the query meanwhile,
    // so the page never waits on the request for what the store already has.
    const stored = kind === 'album' ? store?.index.album(id) : kind === 'playlist' ? store?.index.playlist(id) : undefined;
    if (kind === 'playlist' && stored) return;
    const queries = pageQueries(api, prime, store);
    const options = {
      ...(kind === 'album' ? queries.album(id) : kind === 'artist' ? queries.artist(id) : queries.playlist(id)),
      ...stored ? { initialData: stored, initialDataUpdatedAt: 0 } : {},
    } as Parameters<typeof queryClient.prefetchQuery>[0];
    const fetch = () => queryClient.getQueryState(options.queryKey)?.fetchStatus === 'fetching' ? Promise.resolve() : queryClient.prefetchQuery(options);
    if (!background) {
      void fetch();
      if (kind === 'album' && availability && !availability.offline) {
        // As the page decides (`albumMixAvailable`) when the album is known; else the server
        // does, and a mix it refuses is only an error the page does not show.
        const album = (stored as AlbumDetail | undefined) ?? queryClient.getQueryData<AlbumDetail>(queryKeys.album(id));
        if (!album || albumMixAvailable(album, availability.viewer)) {
          void queryClient.prefetchQuery(similarMixQuery(api, queryClient, { type: 'album', id }, prime));
        }
      }
      return;
    }
    enqueuePrefetch(`${kind}:${id}`, fetch);
  }, [api, availability, prime, queryClient, store]);
}

type PagePrefetch = ReturnType<typeof usePagePrefetch>;
let shared: PagePrefetch | null = null;

/**
 * Makes this account's `usePagePrefetch` the one `prefetchPage` calls. Tiles call that as a finger
 * lands rather than each using the hook, which would draw every tile again whenever the account
 * changes.
 */
export function useSharedPagePrefetch(availability: { offline: boolean; viewer: Viewer | null }): void {
  const prefetch = usePagePrefetch(availability);
  useEffect(() => {
    shared = prefetch;
    return () => {
      if (shared === prefetch) shared = null;
    };
  }, [prefetch]);
}

/** Starts loading the page of `kind` and `id` now, as `usePagePrefetch` does (nothing while signed out). */
export function prefetchPage(kind: PageKind, id: string): void {
  shared?.(kind, id);
}

/** Genres with the most albums first. */
export function useGenres(enabled = true) {
  return useApiQuery([...queryKeys.library(), 'genres'], async api => {
    const { items } = await api.catalog.genres({ limit: 200 });
    return [...items].sort((a, b) => b.albumCount - a.albumCount || a.name.localeCompare(b.name));
  }, { enabled, subscribed: enabled });
}

/** One album of each genre, for its tile's cover and color. */
export function useGenreCovers(genres: readonly string[]) {
  const api = useSignedInApi();
  useScreenQueries(...api ? genres.map(genre => [...queryKeys.libraryAlbums(), 'genre', genre, 'cover']) : []);
  return useQueries({
    queries: genres.map(genre => ({
      queryKey: [...queryKeys.libraryAlbums(), 'genre', genre, 'cover'],
      queryFn: async () => (await api!.catalog.albums({ genre, limit: 1 })).items[0] ?? null,
      enabled: Boolean(api),
    })),
  }).map(result => result.data ?? undefined);
}

export function useGenreAlbums(genre: string) {
  return usePagedQuery([...queryKeys.libraryAlbums(), 'genre', genre],
    (api, cursor) => api.catalog.albums({ genre, cursor, limit: pageSize, sort: 'artist' }));
}

/** Albums of the genre picked for the user, none of them in their library: the genre page's Recommended. */
export function useGenreRecommendations(genre: string) {
  return useApiQuery([...queryKeys.library(), 'genres', genre, 'recommended'], async api => (await api.catalog.genreRecommendations({ genre })).albums);
}

/**
 * Every release of one section of an artist page, paged, for its "See all". `enabled` is
 * false for a server without sections, whose page already lists them all.
 */
export function useArtistReleases(artistId: string, section: ArtistSectionKey, enabled: boolean) {
  return usePagedQuery(queryKeys.artistReleases(artistId, section),
    (api, cursor) => api.catalog.artistReleases(artistId, { section, cursor, limit: pageSize }), enabled);
}

/**
 * Lyrics kept on the phone with a downloaded track (`DownloadManager.lyrics`): `lyrics` is
 * undefined when none are kept, and `keep` stores what the server answered.
 */
export type KeptLyrics = { lyrics: Lyrics | null | undefined; keep: (lyrics: Lyrics | null) => void; offline: boolean };

/**
 * Synced or plain lyrics, or null when the server has none for the track. Kept lyrics show
 * at once and answer offline, or when the server can't be reached; online the server is
 * asked too, and its answer is kept for next time. Asked unless the track's summary says there
 * are none: one whose lyrics were never looked up (`hasLyrics: null`) has the server look, and
 * while it still is (`pending`) the answer is not kept and the lookup is followed with `wait`.
 */
export function useLyrics(track: TrackSummary | undefined, kept?: KeptLyrics) {
  const api = useSignedInApi();
  const stored = kept?.lyrics;
  const ask = async (query?: DetailQuery, options?: CallOptions): Promise<Lyrics | null> => {
    try {
      const lyrics = await api!.catalog.lyrics(track!.id, query, options);
      if (!lyrics.pending) kept?.keep(lyrics);
      return lyrics;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        kept?.keep(null);
        return null;
      }
      throw error;
    }
  };
  const enabled = Boolean(api) && Boolean(track) && track?.hasLyrics !== false;
  const query = useQuery({
    queryKey: queryKeys.lyrics(track?.id ?? ''),
    queryFn: async (): Promise<Lyrics | null> => {
      if (kept?.offline && stored !== undefined) return stored;
      try {
        const lyrics = await ask();
        return lyrics?.pending ? stored ?? lyrics : lyrics;
      } catch (error) {
        if (stored !== undefined) return stored;
        throw error;
      }
    },
    enabled,
    initialData: stored,
  });
  useFollowPending({
    queryKey: queryKeys.lyrics(track?.id ?? ''), pending: Boolean(query.data?.pending), enabled, forMs: LYRICS_FOLLOW_MS,
    ask: (wait, signal) => ask({ wait }, { signal }),
    isPending: answer => Boolean(answer?.pending),
  });
  return query;
}

/** The value of `value` once it has stopped changing for `delayMs`. */
function useDebounced<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

/** Tracks from every search kind can be used to prime playback. */
const foundTracks = ({ tracks, lyrics, credits }: SearchResults) => [
  ...tracks, ...[...(lyrics ?? []), ...(credits ?? [])].map(({ track }) => track),
];

const searchTracks = ({ library, catalog }: SearchResponse) => [
  ...foundTracks(library), ...(catalog ? foundTracks(catalog) : []),
];

export function useSearch(text: string) {
  const q = useDebounced(text.trim(), searchDelayMs);
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const prime = usePrime();
  const queryKey = [...queryKeys.search(), 'combined', q];
  const active = Boolean(api && text.trim() && q);
  useScreenQueries(...active ? [queryKey] : []);
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const wait = queryClient.getQueryData<SearchResponse>(queryKey)?.catalogStatus === 'pending' ? SEARCH_WAIT_MS : undefined;
      return prime(unlessDropped(await api!.search.find({ q, limit: 20, scope: 'server', ...wait ? { wait } : {} }, { signal }), signal), searchTracks);
    },
    enabled: active,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    refetchInterval: ({ state }) => q === text.trim() && state.data?.catalogStatus === 'pending' && !state.error && searchPendingRetryMs,
  });
  return { term: q, query };
}

/** Rows per page of one kind of search result; the server answers at most 50. */
export const searchPageSize = 30;
/** The contract's largest offset. */
const lastSearchOffset = 450;

type SearchPage = SearchResponse & { offset: number };

export function useSearchPages(text: string, kind: SearchResultKind | null) {
  const q = useDebounced(text.trim(), searchDelayMs);
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const prime = usePrime();
  const queryKey = [...queryKeys.search(), 'combined-pages', kind, q];
  const active = Boolean(api && text.trim() && q && kind);
  useScreenQueries(...active ? [queryKey] : []);
  const query = useInfiniteQuery({
    queryKey,
    enabled: active,
    initialPageParam: 0,
    queryFn: async ({ pageParam: offset, signal }): Promise<SearchPage> => {
      const existing = queryClient.getQueryData<{ pages: SearchPage[] }>(queryKey)?.pages.find(page => page.offset === offset);
      const wait = existing?.catalogStatus === 'pending' ? SEARCH_WAIT_MS : undefined;
      const params = { q, limit: searchPageSize, type: kind!, offset, scope: 'server' as const, ...wait ? { wait } : {} };
      const response = prime(unlessDropped(await api!.search.find(params, { signal }), signal), searchTracks);
      return { ...response, offset };
    },
    getNextPageParam: (last) => {
      const full = [last.library, last.catalog].some(answer => searchPageItems(answer, kind!).length >= searchPageSize);
      const next = last.offset + searchPageSize;
      return last.catalogStatus !== 'pending' && full && next <= lastSearchOffset ? next : undefined;
    },
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    refetchInterval: ({ state }) => q === text.trim() && state.data?.pages.some(page => page.catalogStatus === 'pending') && !state.error && searchPendingRetryMs,
  });
  return { term: q, query };
}

/** The most matches the library filter shows of each kind; the server answers up to this many. */
export const libraryMatchLimit = 50;
/** The server's library search ignores queries shorter than this. */
export const libraryMatchMinLength = 2;

/**
 * Library and On this server ask for different sets of matches even for identical text.
 * Keep their cached answers separate too: filtering a Library answer can't recover songs
 * and albums the server didn't return.
 */
export function useLibraryMatches(text: string, scope: 'library' | 'server') {
  const q = useDebounced(text.trim(), searchDelayMs);
  const api = useSignedInApi();
  const prime = usePrime();
  const queryKey = [...queryKeys.search(), 'library', scope, q, libraryMatchLimit];
  const active = Boolean(api) && [...q].length >= libraryMatchMinLength;
  useScreenQueries(...active ? [queryKey] : []);
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => prime(unlessDropped(await api!.search.library({ q, scope, limit: libraryMatchLimit }, { signal }), signal), results => results.tracks),
    enabled: active,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
  return { ...query, pending: text.trim() !== q || query.isFetching };
}

export function useUserSettings() {
  return useApiQuery(queryKeys.settings(), api => api.userdata.settings());
}

/**
 * Whether the user shows star ratings (`showRatings`). Every song row reads it, so it selects
 * the one flag and a row redraws only when it changes.
 */
export function useRatingsEnabled(): boolean {
  const api = useSignedInApi();
  return useQuery({
    queryKey: queryKeys.settings(), queryFn: () => api!.userdata.settings(), enabled: Boolean(api),
    select: settings => settings.showRatings ?? false,
  }).data ?? false;
}

type SettingsEdits = {
  confirmed: UserSettings | undefined;
  pending: Set<{ change: UpdateUserSettings }>;
  release: () => void;
};

const settingsEdits = new WeakMap<Query<UserSettings>, SettingsEdits>();

// All settings screens share one query. A second edit can start while the first
// is still on screen, so only the first edit can take its baseline from the cache.
function editSettings(client: QueryClient, query: Query<UserSettings>, change: UpdateUserSettings) {
  let edits = settingsEdits.get(query);
  if (!edits) {
    edits = {
      confirmed: query.state.data,
      pending: new Set(),
      release: persistConfirmed(client, query.queryKey, () => edits?.confirmed),
    };
    settingsEdits.set(query, edits);
  }
  const edit = { change };
  edits.pending.add(edit);
  const previous = query.state.data;
  if (previous) client.setQueryData(query.queryKey, { ...previous, ...change });

  return (settings?: UserSettings) => {
    if (client.getQueryCache().get(query.queryHash) !== query || !edits.pending.delete(edit)) return false;
    if (settings) edits.confirmed = settings;
    if (!edits.pending.size) {
      edits.release();
      settingsEdits.delete(query);
      if (edits.confirmed) client.setQueryData(query.queryKey, edits.confirmed);
    } else if (!settings && edits.confirmed) {
      // A refusal rolls back its own fields while later edits remain visible.
      const remaining = [...edits.pending].map(item => item.change);
      client.setQueryData(query.queryKey, Object.assign({}, edits.confirmed, ...remaining));
    }
    return true;
  };
}

/** Saves settings, showing the change at once and rolling it back if the server refuses. */
export function useUpdateSettings() {
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['settings', 'update'],
    mutationFn: (change: UpdateUserSettings) => api!.userdata.updateSettings(change),
    onMutate: async change => {
      // Switching profiles clears the client, but pending mutations still finish. Keep the
      // original query's identity even when its first settings response hasn't arrived yet.
      const cache = queryClient.getQueryCache();
      const query = cache.build<UserSettings>(queryClient, { queryKey: queryKeys.settings() });
      await queryClient.cancelQueries({ queryKey: query.queryKey });
      if (cache.get(query.queryHash) === query) return editSettings(queryClient, query, change);
    },
    onError: (_error, _change, finish) => { finish?.(); },
    onSuccess: (settings, change, finish) => {
      if (!finish?.(settings)) return;
      const keys: (readonly unknown[])[] = [
        // Whether the server's music is in the library changes every list and page that says
        // what is in it. The server tells this phone too; the Library need not wait for that.
        ...change.libraryIncludesServerMusic !== undefined ? [queryKeys.library(), queryKeys.home()] : [],
        // The user says whether explicit songs play (`allowsExplicit`), which grays them everywhere.
        ...change.allowExplicit !== undefined
          ? [queryKeys.me(), queryKeys.home(), queryKeys.library(), queryKeys.likes(), queryKeys.playlists(), queryKeys.search(), ['album'], ['artist'], ['track']]
          : [],
        // Changing Most played's lookback refreshes Home, the live mix, and saved library views.
        ...change.mostPlayedWindow !== undefined
          ? [queryKeys.home(), ['mix'], queryKeys.library(), queryKeys.likes()]
          : [],
      ];
      if (keys.length) return Promise.all(keys.map(queryKey => queryClient.invalidateQueries({ queryKey })));
    },
  });
}

export function useScrobbling() {
  return useApiQuery(queryKeys.scrobbling(), api => api.scrobble.status());
}

/**
 * What the server's sonic analysis found of a song (its tempo and key, `analysisRows`), for
 * Track info on the phone and the TV. A song not analysed yet is not asked for again.
 */
/**
 * The file a song plays from (`GET /tracks/:id/playback`'s `source`), for Track info before the
 * song has played on any device: its format, rate, depth, bitrate, channels and size.
 */
export function useTrackFile(trackId: string | undefined, albumId: string | null | undefined, { enabled = true }: { enabled?: boolean } = {}) {
  const api = useSignedInApi();
  return useQuery({
    queryKey: [...queryKeys.track(trackId ?? ''), 'file', albumId ?? ''],
    // A metadata lookup must not replace a preloaded Jellyfin play session.
    queryFn: async () => (await api!.streaming.playback(trackId!, {
      ...albumId ? { albumId } : {}, ...api!.external ? { intent: 'cache' } : {},
    })).source,
    enabled: Boolean(api && trackId && enabled),
    retry: false,
    staleTime: Infinity,
  });
}

export function useTrackSonic(trackId: string | undefined) {
  const api = useSignedInApi();
  return useQuery({
    queryKey: [...queryKeys.track(trackId ?? ''), 'sonic'],
    queryFn: () => api!.catalog.sonic(trackId!),
    enabled: Boolean(api && trackId),
    retry: false,
  });
}
