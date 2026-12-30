import { ApiError, type ApiClient, type ArtistSongKind } from '@squirmy/client-core'
import { hasSearchFacets, queryKeys } from '@squirmy/contracts/runtime'
import type {
  AlbumSummary, ArtistSectionKey, ArtistSummary, CreateCustomMixRequest, HomeResponse, LibraryItem, LibraryItemsSort, LibraryListQuery, LibraryShow, MixDetail, MixDiscoverResponse, MixSeed,
  MixSnapshotRequest, MixSummary, Page, SearchFacets, SearchKind, TrackSummary, UpdateCustomMixRequest, UploaderFilter,
} from '@squirmy/contracts'
import { infiniteQueryOptions, keepPreviousData, queryOptions, useInfiniteQuery, useIsMutating, useMutation, useQuery, useQueryClient, type InfiniteData, type InfiniteQueryObserverResult, type QueryClient, type QueryFilters } from '@tanstack/react-query'
import { awaitsTrackList } from '@/lib/catalog'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useDebounced } from '@/lib/use-debounced'
import { useFollowPending } from './follow-pending'
import { useApi } from './services'

/**
 * The queries the pages share. Keys start with `queryKeys`, so the server's invalidations
 * (likes, playlists, scans, plays) refresh whatever is on screen. Pages show their own
 * loading and error states.
 */

export const isNotFound = (error: unknown) => error instanceof ApiError && error.status === 404

/**
 * A page id that cannot be one (a link cut short when pasted) names nothing, as an unknown id
 * does: it gets the same "Nothing here" without asking the server, which would refuse it as
 * an invalid request.
 */
const UUID_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i

function byId<T>(id: string, load: () => Promise<T>): Promise<T> {
  return UUID_RE.test(id) ? load() : Promise.reject(new ApiError(404, 'not_found', 'Nothing has this id.'))
}

/** Follows every cursor of a short list (playlists, wants) and returns all of it. */
async function everything<T>(load: (cursor: string | undefined) => Promise<Page<T>>): Promise<Page<T>> {
  const items: T[] = []
  let cursor: string | undefined
  do {
    const page = await load(cursor)
    items.push(...page.items)
    const next = page.nextCursor ?? undefined
    if (!next || next === cursor) break
    cursor = next
  } while (cursor)
  return { items, nextCursor: null }
}

export function isInfiniteData(data: unknown): data is InfiniteData<Page<unknown>, unknown> {
  return Boolean(
    data && typeof data === 'object'
    && 'pages' in data && Array.isArray((data as { pages: unknown }).pages)
    && 'pageParams' in data && Array.isArray((data as { pageParams: unknown }).pageParams),
  )
}

/**
 * Trims multi-page infinite queries down to `maxPages` before an invalidation refetch so
 * heart clicks and socket reconnects refresh only the head page instead of walking 50-100 cursors.
 */
export function trimInfiniteQueries(
  queryClient: QueryClient,
  filters?: QueryFilters,
  maxPages = 1,
): void {
  for (const query of queryClient.getQueryCache().findAll(filters)) {
    const data = query.state.data
    if (!isInfiniteData(data) || data.pages.length <= maxPages) continue
    if (query.state.fetchStatus === 'fetching') continue
    query.setState({
      data: {
        pages: data.pages.slice(0, maxPages),
        pageParams: data.pageParams.slice(0, maxPages),
      },
    })
  }
}

const guardedClients = new WeakSet<QueryClient>()

/** Ensures any invalidation of a multi-page infinite query trims cached pages to page 1 before refetching. */
export function installInfiniteTrimGuard(queryClient: QueryClient): void {
  if (guardedClients.has(queryClient)) return
  guardedClients.add(queryClient)
  queryClient.getQueryCache().subscribe(event => {
    if (event.type !== 'updated' || event.action.type !== 'invalidate') return
    const data = event.query.state.data
    if (!isInfiniteData(data) || data.pages.length <= 1) return
    if (event.query.state.fetchStatus === 'fetching') return
    event.query.setState({
      data: {
        pages: data.pages.slice(0, 1),
        pageParams: data.pageParams.slice(0, 1),
      },
    })
  })
}

function useInfiniteTrimGuard() {
  const queryClient = useQueryClient()
  useEffect(() => installInfiniteTrimGuard(queryClient), [queryClient])
}

/** Imports: their list, each one, and the upload options. `import.updated` refreshes them all. */
export const importsKey = ['imports'] as const

/** The device's time zone, by which the server orders Home for the time of day; undefined where the browser does not say. */
function timeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
  } catch {
    return undefined
  }
}

export const homeQuery = (api: ApiClient) => ({ queryKey: queryKeys.home(), queryFn: () => api.catalog.home({ tz: timeZone() }) })

export function useHome() {
  return useQuery(homeQuery(useApi()))
}

function dailyMixes(home: HomeResponse) {
  const made = home.sections.find(section => section.id === 'made-for-you')
  return made?.kind === 'items' ? made.items.flatMap(item => item.kind === 'mix' ? [item.mix] : []) : []
}

/** Read today's suggestions from Home's cache. Never add them to the user's list of saves. */
export function useDailyMixes(enabled = true) {
  return useQuery({ ...homeQuery(useApi()), enabled, staleTime: Infinity, select: dailyMixes })
}

export const mixQuery = (api: ApiClient, id: string) => ({ queryKey: queryKeys.mix(id), queryFn: () => byId(id, () => api.radio.mix(id)) })

export const presetMixQuery = (api: ApiClient, slug: string) => ({
  queryKey: queryKeys.presetMix(slug),
  queryFn: () => api.radio.presetMix(slug),
})

/** Resolves the right query for any mix summary (lazy preset, synthesized artist mix, or stored mix). */
export function mixDetailQuery(
  api: ApiClient,
  mix: Pick<MixSummary, 'id' | 'presetSlug' | 'seed' | 'trackCount'>,
): { queryKey: readonly unknown[]; queryFn: () => Promise<MixDetail> } {
  if (mix.presetSlug) return presetMixQuery(api, mix.presetSlug)
  if (mix.seed?.type === 'artist' && mix.trackCount === 0) {
    return { queryKey: queryKeys.similarMix('artist', mix.seed.id), queryFn: () => api.radio.artistMix(mix.seed!.id) }
  }
  return mixQuery(api, mix.id)
}

/** A mix made for the user. Under Home's key, so a new day's mixes refresh an open mix too. */
export function useMix(id: string, enabled = true) {
  return useQuery({
    ...mixQuery(useApi(), id),
    enabled: Boolean(id) && enabled,
    refetchOnMount: query => (query.state.data?.artistSongs || query.state.data?.mostPlayedWindow) ? 'always' : true,
  })
}

function patchDiscoverMix(queryClient: QueryClient, mix: MixDetail) {
  const { tracks: _tracks, config: _config, ...summary } = mix
  queryClient.setQueryData<MixDiscoverResponse>(queryKeys.mixDiscover(), current => {
    if (!current) return current
    let changed = false
    const sections = current.sections.map(section => ({
      ...section,
      items: section.items.map(item => {
        if (item.id !== mix.id && (!mix.presetSlug || item.presetSlug !== mix.presetSlug)) return item
        changed = true
        return { ...item, ...summary }
      }),
    }))
    return changed ? { ...current, sections } : current
  })
}

/** A lazy preset mix (`GET /mixes/preset/:slug`), generated on demand and cached for the day. */
export function usePresetMix(slug: string) {
  const api = useApi()
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: queryKeys.presetMix(slug),
    queryFn: async () => {
      const mix = await api.radio.presetMix(slug)
      queryClient.setQueryData(queryKeys.mix(mix.id), mix)
      patchDiscoverMix(queryClient, mix)
      return mix
    },
    enabled: slug.length > 0,
  })
}

/** Categorized daily and preset mixes for Library → Mixes discovery (`GET /mixes/discover`). */
export function useDiscoverMixes(enabled = true) {
  const api = useApi()
  return useQuery({
    queryKey: queryKeys.mixDiscover(),
    queryFn: () => api.radio.discoverMixes(),
    enabled,
    staleTime: 60_000,
  })
}

/** The user's own custom mixes, newest first. */
export function useCustomMixes(enabled = true) {
  const api = useApi()
  return useQuery({ queryKey: queryKeys.customMixes(), queryFn: () => api.radio.mixes(), enabled })
}

/** Past refreshes of a custom mix, newest first, to restore one. */
export function useMixRuns(id: string, enabled = true) {
  const api = useApi()
  return useQuery({ queryKey: queryKeys.mixRuns(id), queryFn: () => byId(id, () => api.radio.mixRuns(id)), enabled })
}

const mixRefreshKey = ['mix-refresh'] as const

/** Whether a refresh of the mix is on its way, wherever it was started (its page, its card). */
export function useMixRefreshing(id: string) {
  return useIsMutating({ mutationKey: mixRefreshKey, predicate: mutation => (mutation.state.variables as { id?: string } | undefined)?.id === id }) > 0
}

/**
 * Lists that show a custom mix: its own list, the Library (where mixes are listed beside the
 * rest), saved mixes and Home. A changed mix replaces its cached page at once.
 */
function mixesChanged(queryClient: QueryClient, mix?: MixDetail) {
  if (mix) queryClient.setQueryData(queryKeys.mix(mix.id), mix)
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.customMixes() }),
    queryClient.invalidateQueries({ queryKey: [...queryKeys.likes(), 'mix'] }),
    queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() }),
    // Home's rails, not the mix just put in the cache (which is under Home's key too).
    queryClient.invalidateQueries({ queryKey: queryKeys.home(), predicate: query => !mix || query.queryKey[2] !== mix.id }),
  ])
}

/**
 * Making, changing and removing custom mixes. Each one updates the lists that show the mix;
 * the place that started it shows how it went (the dialog, a menu entry, the page's banner).
 */
export function useCustomMixMutations() {
  const api = useApi()
  const queryClient = useQueryClient()
  const create = useMutation({
    mutationFn: (request: CreateCustomMixRequest) => api.radio.createMix(request),
    onSuccess: mix => mixesChanged(queryClient, mix),
  })
  const update = useMutation({
    mutationFn: ({ id, request }: { id: string; request: UpdateCustomMixRequest }) => api.radio.updateMix(id, request),
    onSuccess: mix => mixesChanged(queryClient, mix),
  })
  const remove = useMutation({
    mutationFn: (mix: Pick<MixSummary, 'id'>) => api.radio.deleteMix(mix.id),
    // The mix's own page is left to the caller, which takes the user elsewhere before dropping it.
    onSuccess: (_ok, mix) => {
      queryClient.setQueryData<Page<MixSummary>>(queryKeys.customMixes(), page => page && { ...page, items: page.items.filter(item => item.id !== mix.id) })
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.customMixes() }),
        queryClient.invalidateQueries({ queryKey: [...queryKeys.likes(), 'mix'] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.home(), predicate: query => query.queryKey[2] !== mix.id }),
      ])
    },
  })
  const refresh = useMutation({
    mutationKey: mixRefreshKey,
    mutationFn: (mix: Pick<MixSummary, 'id'>) => api.radio.refreshMix(mix.id),
    onSuccess: mix => Promise.all([mixesChanged(queryClient, mix), queryClient.invalidateQueries({ queryKey: queryKeys.mixRuns(mix.id) })]),
  })
  const snapshot = useMutation({
    mutationFn: ({ mix, request }: { mix: Pick<MixSummary, 'id'>; request?: MixSnapshotRequest }) => api.radio.snapshotMix(mix.id, request),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.playlists() }),
  })
  const restore = useMutation({
    mutationFn: ({ mix, runId }: { mix: Pick<MixSummary, 'id'>; runId: string }) => api.radio.restoreMixRun(mix.id, runId),
    onSuccess: mix => Promise.all([mixesChanged(queryClient, mix), queryClient.invalidateQueries({ queryKey: queryKeys.mixRuns(mix.id) })]),
  })
  return { create, update, remove, refresh, snapshot, restore }
}

/** A song's, album's or artist's Similar songs mix. `enabled: false` waits: an album page asks once it knows the album has music that plays. */
export function useSimilarMix(type: MixSeed['type'], id: string, { enabled = true }: { enabled?: boolean } = {}) {
  const api = useApi()
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: queryKeys.similarMix(type, id),
    enabled,
    queryFn: ({ signal }) => byId(id, async () => {
      const mix = await (type === 'track' ? api.radio.trackMix(id) : type === 'album' ? api.radio.albumMix(id) : api.radio.artistMix(id))
      // Playback and drops refer to the resulting mix by its own id.
      // A request that outlives sign-out must not put the old user's mix back in the cache.
      if (!signal.aborted) queryClient.setQueryData(queryKeys.mix(mix.id), mix)
      return mix
    }),
  })
}

export const albumQuery = (api: ApiClient, id: string) => ({ queryKey: queryKeys.album(id), queryFn: () => byId(id, () => api.catalog.album(id)) })
export const artistQuery = (api: ApiClient, id: string) => ({ queryKey: queryKeys.artist(id), queryFn: () => byId(id, () => api.catalog.artist(id)) })
export const playlistQuery = (api: ApiClient, id: string) => ({ queryKey: queryKeys.playlist(id), queryFn: () => byId(id, () => api.userdata.playlist(id)) })

/**
 * How long an album whose songs are still being looked up waits for them: it asks again with
 * `wait` (`useFollowPending`), which the server answers when they are in, for a minute; then
 * the page says they are late. Check again starts another minute.
 */
export const TRACK_LIST_FOLLOW_MS = 60_000

/**
 * An album page's album. While its songs are being looked up it follows the lookup
 * (`useFollowPending`) for a minute from when the page opened; `refetch` (the page's "Check
 * again") starts another minute.
 */
export function useAlbum(id: string) {
  const api = useApi()
  const query = useQuery(albumQuery(api, id))
  const [round, setRound] = useState(0)
  useFollowPending({
    queryKey: queryKeys.album(id), pending: Boolean(query.data && awaitsTrackList(query.data)), enabled: true,
    forMs: TRACK_LIST_FOLLOW_MS, round,
    ask: (wait, signal) => byId(id, () => api.catalog.album(id, { wait }, { signal })),
    isPending: awaitsTrackList,
  })
  const { refetch } = query
  const checkAgain = useCallback<typeof refetch>(options => {
    setRound(value => value + 1)
    return refetch(options)
  }, [refetch])
  // Spread, the result loses the union that ties `data` to `status`; it is the same result with one function changed.
  return { ...query, refetch: checkAgain } as typeof query
}

/**
 * How long an artist whose discography is still coming in follows it. A large one takes
 * minutes; the server answers each `wait` as a part lands, and its invalidations usually
 * come sooner.
 */
const DISCOGRAPHY_FOLLOW_MS = 10 * 60_000

/** `poll: false` for a page that only borrows the artist (an album's "More by"): the invalidations are enough there. */
export function useArtist(id: string, { enabled = true, poll = true }: { enabled?: boolean; poll?: boolean } = {}) {
  const api = useApi()
  const query = useQuery({ ...artistQuery(api, id), enabled })
  useFollowPending({
    queryKey: queryKeys.artist(id), pending: Boolean(query.data?.detailPending), enabled: enabled && poll,
    forMs: DISCOGRAPHY_FOLLOW_MS,
    ask: (wait, signal) => byId(id, () => api.catalog.artist(id, { wait }, { signal })),
    isPending: artist => Boolean(artist.detailPending),
  })
  return query
}

export function useArtistSongs(id: string, kind: ArtistSongKind, enabled = true) {
  const api = useApi()
  return useQuery({
    queryKey: queryKeys.artistSongs(id, kind),
    queryFn: () => byId(id, () => api.catalog.artistSongs(id, kind)),
    enabled,
    staleTime: 0,
  })
}

/** One section of an artist page, a page at a time as it scrolls ("See all"). */
export function useArtistReleases(id: string, section: ArtistSectionKey, enabled = true) {
  useInfiniteTrimGuard()
  const api = useApi()
  return useInfiniteQuery({
    queryKey: queryKeys.artistReleases(id, section),
    queryFn: ({ pageParam }) => byId(id, () => api.catalog.artistReleases(id, { section, cursor: pageParam, limit: 60 })),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined,
    enabled,
  })
}

export function usePlaylist(id: string, enabled = true) {
  return useQuery({ ...playlistQuery(useApi(), id), enabled })
}

/** Your playlists and other people's public ones, recently changed first. */
export function usePlaylists() {
  const api = useApi()
  return useQuery({
    queryKey: queryKeys.playlists(),
    queryFn: () => everything(cursor => api.userdata.playlists({ cursor, limit: 200 })),
  })
}

/** Mixes the user saved to their library, newest save first. */
export function useLikedMixes(enabled = true) {
  const api = useApi()
  return useQuery({
    queryKey: [...queryKeys.likes(), 'mix'],
    queryFn: () => everything(cursor => api.userdata.likes('mix', { cursor, limit: 200 })),
    enabled,
  })
}

export function useWants(
  enabled: boolean | ((query: { state: { status: string } }) => boolean) = true,
  options?: { retryOnMount?: boolean },
) {
  const api = useApi()
  return useQuery({
    queryKey: queryKeys.wants(),
    queryFn: () => everything(cursor => api.userdata.wants({ cursor, limit: 200 })),
    enabled,
    retryOnMount: options?.retryOnMount,
  })
}

export function useCachePins(enabled = true) {
  const api = useApi()
  return useQuery({ queryKey: queryKeys.cachePins(), queryFn: () => api.userdata.cachePins(), enabled })
}

export function useGenres() {
  const api = useApi()
  return useQuery({
    queryKey: [...queryKeys.library(), 'genres'],
    queryFn: () => everything(cursor => api.catalog.genres({ cursor, limit: 200 })),
  })
}

/** Albums of a genre picked for the user, none in their library: the Recommended rail of a genre. */
export function useGenreRecommendations(genre: string | undefined) {
  const api = useApi()
  return useQuery({
    queryKey: [...queryKeys.library(), 'genres', genre, 'recommended'],
    queryFn: async () => (await api.catalog.genreRecommendations({ genre: genre! })).albums,
    enabled: Boolean(genre),
  })
}

/** `items` is the Library's All: albums, artists, playlists and Liked Songs in one list. */
export type LibraryKind = 'items' | 'albums' | 'artists' | 'tracks'
/** `played` is All's alone; the other lists are never asked for it. */
export type LibraryFilter = { sort: LibraryItemsSort; genre?: string; show?: LibraryShow }
type LibraryItems = { items: LibraryItem; albums: AlbumSummary; artists: ArtistSummary; tracks: TrackSummary }

const libraryKeys = { items: queryKeys.libraryItems, albums: queryKeys.libraryAlbums, artists: queryKeys.libraryArtists, tracks: queryKeys.libraryTracks }
const pageSizes: Record<LibraryKind, number> = { items: 60, albums: 60, artists: 60, tracks: 100 }

/** One of the library's lists, a page at a time as it scrolls. */
export const libraryListQuery = <K extends LibraryKind>(api: ApiClient, kind: K, filter: LibraryFilter) => {
  const list = (fetch: (query: Partial<LibraryListQuery>) => Promise<Page<unknown>>) => ({ sort, ...query }: Omit<Partial<LibraryListQuery>, 'sort'> & { sort: LibraryItemsSort }) =>
    fetch({ ...query, sort: sort === 'played' ? 'recent' : sort })
  const fetchers = { items: api.catalog.items, albums: list(api.catalog.albums), artists: list(api.catalog.artists), tracks: list(api.catalog.tracks) }
  return infiniteQueryOptions({
    queryKey: [...libraryKeys[kind](), filter],
    queryFn: ({ pageParam }) => fetchers[kind]({ ...filter, cursor: pageParam, limit: pageSizes[kind] }) as Promise<Page<LibraryItems[K]>>,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined,
  })
}

/**
 * A new sort or genre keeps the current list on screen until its own first page arrives. The
 * combined Library loads only the lists its filter shows (`enabled`).
 */
export function useLibraryList<K extends LibraryKind>(kind: K, filter: LibraryFilter, enabled = true) {
  useInfiniteTrimGuard()
  return useInfiniteQuery({ ...libraryListQuery(useApi(), kind, filter), placeholderData: keepPreviousData, enabled })
}

const showKey = (userId: string) => `squirmy.library.show.${userId}`
const showListeners = new Set<() => void>()

export function subscribeLibraryShow(listener: () => void) {
  showListeners.add(listener)
  return () => void showListeners.delete(listener)
}

/** Everything or Saved, as this account last had it in this browser; null until there is a choice. */
export function readLibraryShow(userId: string): LibraryShow | null {
  try {
    const stored = localStorage.getItem(showKey(userId))
    return stored === 'everything' || stored === 'saved' ? stored : null
  } catch {
    return null
  }
}

export function writeLibraryShow(userId: string, show: LibraryShow) {
  try {
    localStorage.setItem(showKey(userId), show)
  } catch {
    // Without storage the page keeps its default.
  }
  for (const listener of showListeners) listener()
}

/**
 * How the Library opens for an account with no choice made in this browser: Everything when
 * its settings include the server's music or it has saved nothing yet, else Saved. `empty`
 * says it was the latter.
 */
export const libraryStartQuery = (api: ApiClient) => queryOptions({
  queryKey: [...queryKeys.library(), 'start'],
  queryFn: async (): Promise<{ show: LibraryShow; empty: boolean }> => {
    const query = { show: 'saved', limit: 1 } as const
    const [settings, ...saved] = await Promise.all([
      api.userdata.settings(), api.catalog.albums(query), api.catalog.artists(query), api.catalog.tracks(query),
    ])
    if (settings.libraryIncludesServerMusic) return { show: 'everything', empty: false }
    const empty = saved.every(page => page.items.length === 0)
    return { show: empty ? 'everything' : 'saved', empty }
  },
})

/** The server's lists (`/collection/*`): its albums, their artists and its songs, whatever is in the user's library. */
export type CollectionKind = 'albums' | 'artists' | 'tracks'
const collectionKeys = { albums: queryKeys.collectionAlbums, artists: queryKeys.collectionArtists, tracks: queryKeys.collectionTracks }

/** One of the server's lists, a page at a time: the library's lists over all of the server's music (Home's See all). */
export function useCollectionList<K extends CollectionKind>(kind: K, filter: LibraryFilter, enabled = true) {
  useInfiniteTrimGuard()
  const api = useApi()
  const fetchers = { albums: api.catalog.collectionAlbums, artists: api.catalog.collectionArtists, tracks: api.catalog.collectionTracks }
  const sort = filter.sort === 'played' ? 'recent' : filter.sort
  return useInfiniteQuery({
    queryKey: [...collectionKeys[kind](), filter],
    queryFn: ({ pageParam }) => fetchers[kind]({ ...filter, sort, cursor: pageParam, limit: pageSizes[kind] }) as Promise<Page<LibraryItems[K]>>,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
    enabled,
  })
}

/**
 * Whose uploads a page lists: the user's own (Your uploads), or for an admin everyone's,
 * one person's or the inbox's (`uploader`).
 */
export type UploadsScope = { admin: false } | { admin: true; uploader?: UploaderFilter }

const uploadsKey = (scope: UploadsScope) => (scope.admin ? [...queryKeys.adminUploads(), scope.uploader ?? null] : [...queryKeys.uploads()])

/** Uploads by album, newest first, a page at a time. */
export function useUploads(scope: UploadsScope) {
  useInfiniteTrimGuard()
  const api = useApi()
  return useInfiniteQuery({
    queryKey: uploadsKey(scope),
    queryFn: ({ pageParam }) => (scope.admin
      ? api.uploads.adminList({ cursor: pageParam, limit: 50, ...(scope.uploader && { uploader: scope.uploader }) })
      : api.uploads.list({ cursor: pageParam, limit: 50 })),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
  })
}

/** The most matches the Library's own search lists; past it, the page asks for more letters. */
export const LIBRARY_MATCH_LIMIT = 50
/** The server's library search ignores shorter queries, so the Library filters what it has instead. */
export const LIBRARY_MATCH_MIN_LENGTH = 2

/** Whether `text` is long enough for the Library to search the whole library on the server. */
export const searchesServer = (text: string) => [...text.trim()].length >= LIBRARY_MATCH_MIN_LENGTH

/**
 * Albums, artists and songs in the library matching `text`, asked of the server once typing
 * pauses, best first, within `genre` when one is given. Under `LIBRARY_MATCH_MIN_LENGTH`
 * characters it asks nothing. On this server requests just the kind on screen, including
 * music the listener hasn't saved. A deep link or Back can use the cached answer immediately.
 */
export function useLibraryMatches(text: string, genre?: string, serverKind?: SearchKind, show?: LibraryShow) {
  const api = useApi()
  const typed = text.trim()
  const q = useDebounced(typed, 150, typed)
  const scope = serverKind ? { scope: 'server' as const, type: serverKind } : undefined
  const query = useQuery({
    queryKey: [...queryKeys.search(), 'library', q, LIBRARY_MATCH_LIMIT, genre ?? null, scope, show],
    queryFn: ({ signal }) => api.search.library({ q, limit: LIBRARY_MATCH_LIMIT, ...(genre && { genre }), ...(show && { show }), ...scope }, { signal }),
    enabled: searchesServer(q),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  })
  return { ...query, pending: typed !== q || query.isFetching, stale: typed !== q || query.isPlaceholderData }
}

export const likedTracksKey = [...queryKeys.likes(), 'track'] as const

export const likedTracksQuery = (api: ApiClient) => infiniteQueryOptions({
  queryKey: likedTracksKey,
  queryFn: ({ pageParam }) => api.userdata.likes('track', { cursor: pageParam, limit: 100 }),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: page => page.nextCursor ?? undefined,
})

export function useLikedTracks() {
  useInfiniteTrimGuard()
  return useInfiniteQuery(likedTracksQuery(useApi()))
}

export type LikedSummary = { count: number; hasMore: boolean }

/**
 * Lightweight sidebar view of Liked Songs without keeping an unbounded infinite query observer
 * permanently active across every route. Reads the cached first page when present, prefetches
 * page 1 once when no screen is already loading it, and skips off-screen refetches once the
 * badge already shows `100+`.
 */
export function useLikedSummary(): LikedSummary | null {
  const api = useApi()
  const queryClient = useQueryClient()
  const snapshotRef = useRef<{ data: unknown; summary: LikedSummary | null }>({ data: undefined, summary: null })

  const subscribe = useCallback((notify: () => void) => (
    queryClient.getQueryCache().subscribe(event => {
      const key = event.query.queryKey
      if (key.length !== 2 || key[0] !== likedTracksKey[0] || key[1] !== likedTracksKey[1]) return
      if (event.type === 'updated' && event.action.type === 'invalidate' && !event.query.isActive()) {
        const data = event.query.state.data
        // Only refresh off-screen when an exact count (< 100) could visibly change; "100+" needs 0 requests.
        if (isInfiniteData(data) && !data.pages.at(-1)?.nextCursor) {
          void queryClient.prefetchInfiniteQuery({ ...likedTracksQuery(api), staleTime: 0 })
        }
        return
      }
      // Only notify when cached data actually changes; ignore render-time observer/add events.
      if (event.type === 'removed' || (event.type === 'updated' && (event.action.type === 'success' || event.action.type === 'setState'))) {
        notify()
      }
    })
  ), [api, queryClient])

  const getSnapshot = useCallback((): LikedSummary | null => {
    const data = queryClient.getQueryData<InfiniteData<Page<TrackSummary>>>(likedTracksKey)
    if (data === snapshotRef.current.data) return snapshotRef.current.summary
    const summary: LikedSummary | null = data
      ? { count: itemsOf(data).length, hasMore: Boolean(data.pages.at(-1)?.nextCursor) }
      : null
    snapshotRef.current = { data, summary }
    return summary
  }, [queryClient])

  useEffect(() => {
    installInfiniteTrimGuard(queryClient)
    const existing = queryClient.getQueryCache().find({ queryKey: likedTracksKey, exact: true })
    if (!existing || (existing.state.data === undefined && existing.state.fetchStatus !== 'fetching')) {
      void queryClient.prefetchInfiniteQuery(likedTracksQuery(api))
    }
  }, [api, queryClient])

  return useSyncExternalStore(subscribe, getSnapshot)
}

/**
 * Loads up to `limit` Liked Songs for sidebar playback without storing 50+ pages in the query
 * cache while off the Liked Songs page. Reuses page 1 when fresh and follows cursors directly.
 */
export async function loadLikedTracks(
  queryClient: QueryClient,
  api: ApiClient,
  limit: number,
  signal?: AbortSignal,
): Promise<{ items: TrackSummary[]; complete: boolean }> {
  const state = queryClient.getQueryState<InfiniteData<Page<TrackSummary>>>(likedTracksKey)
  let pages: Page<TrackSummary>[]
  if (state?.data && !state.isInvalidated && state.data.pages.length > 0) {
    pages = state.data.pages
  } else {
    try {
      const loaded = await queryClient.fetchInfiniteQuery(likedTracksQuery(api))
      pages = loaded.pages
    } catch {
      return { items: [], complete: false }
    }
  }
  const items = pages.flatMap(page => page.items)
  let cursor = pages.at(-1)?.nextCursor ?? undefined
  while (cursor && items.length < limit) {
    if (signal?.aborted) return { items: [], complete: false }
    try {
      const next = await api.userdata.likes('track', { cursor, limit: 100 })
      items.push(...next.items)
      const nextCursor = next.nextCursor ?? undefined
      if (!nextCursor || nextCursor === cursor) {
        cursor = undefined
        break
      }
      cursor = nextCursor
    } catch {
      return { items: items.slice(0, limit), complete: false }
    }
  }
  return { items: items.slice(0, limit), complete: true }
}

export type PagedResult<T> = InfiniteQueryObserverResult<InfiniteData<Page<T>>>

export const itemsOf = <T>(data: InfiniteData<Page<T>> | undefined): T[] => data?.pages.flatMap(page => page.items) ?? []

/** What `useNextPage` needs of an infinite query, whatever its pages hold. */
type PagedQuery = Pick<InfiniteQueryObserverResult, 'hasNextPage' | 'isPlaceholderData' | 'isFetchingNextPage' | 'isFetchNextPageError' | 'error'> & { fetchNextPage: () => Promise<unknown> }

/** A page past the first that failed, and a way to ask for it again. */
export type MoreFailure = { error: unknown; retrying: boolean; onRetry: () => void }

/**
 * Loads a paged list's next page as its end comes into view (`onEndReached`). A page that fails
 * stops the paging there, as the iOS app does, rather than asking for it again each time the end
 * is in view: the list says so at its end (`moreFailure`) with a way to try again. `paused` (while
 * a search stands in for the list) loads nothing.
 */
export function useNextPage(query: PagedQuery | undefined, paused = false) {
  // While another sort's list stands in, its cursor is not this list's.
  const hasNextPage = Boolean(query?.hasNextPage && !query.isPlaceholderData) && !paused
  const { fetchNextPage, isFetchingNextPage = false } = query ?? {}
  const failed = hasNextPage && Boolean(query?.isFetchNextPageError)
  const onEndReached = useCallback(() => {
    if (hasNextPage && !failed && !isFetchingNextPage) void fetchNextPage?.()
  }, [hasNextPage, failed, isFetchingNextPage, fetchNextPage])
  const moreFailure: MoreFailure | undefined = failed ? { error: query!.error, retrying: isFetchingNextPage, onRetry: () => void fetchNextPage?.() } : undefined
  return { hasNextPage, onEndReached, loadingMore: hasNextPage && isFetchingNextPage && !failed, moreFailure }
}

/**
 * The items of a paged list, loading the pages still missing until there are `limit`.
 * `complete` is false when a page failed to load: `items` are then the ones loaded so far.
 */
export async function loadItems<T>(query: PagedResult<T>, limit: number, signal?: AbortSignal): Promise<{ items: T[]; complete: boolean }> {
  let state = query
  while (state.hasNextPage && itemsOf(state.data).length < limit) {
    // Other readers may need the page in flight. Stop before requesting another.
    if (signal?.aborted) return { items: [], complete: false }
    state = await state.fetchNextPage()
    if (state.isFetchNextPageError) return { items: itemsOf(state.data).slice(0, limit), complete: false }
  }
  return { items: itemsOf(state.data).slice(0, limit), complete: true }
}

/** A search route that is not there yet answers 404: no results, and a note that search is missing. */
/** The search page and the search dialog share the same results. */
export const searchQuery = (api: ApiClient, term: string, facets: SearchFacets = {}) => ({
  queryKey: [...queryKeys.search(), 'combined', term, ...(hasSearchFacets(facets) ? [facets] : [])],
  queryFn: ({ signal }: { signal: AbortSignal }) => api.search.find({ q: term, limit: 20, scope: 'server', ...facets }, { signal }),
  staleTime: 60_000,
})

export function useUserSettings() {
  const api = useApi()
  return useQuery({ queryKey: queryKeys.settings(), queryFn: () => api.userdata.settings() })
}

export function useScrobbling(enabled = true) {
  const api = useApi()
  return useQuery({ queryKey: queryKeys.scrobbling(), queryFn: () => api.scrobble.status(), enabled })
}

export function useBlockedArtists(enabled = true) {
  const api = useApi()
  return useQuery({ queryKey: queryKeys.blockedArtists(), queryFn: () => api.userdata.blockedArtists({ limit: 200 }), enabled })
}
