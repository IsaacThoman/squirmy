import {
  albumSummaryOf, artistSummaryOf, mixSummaryOf, playedCollection, playlistSummaryOf,
  reorderJumpBackIn, reorderLibraryItems, type OptimisticCollectionPlay, type PlayedCollection,
} from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { AlbumDetail, ArtistDetail, HomeItem, HomeResponse, LibraryItem, MixDetail, Page, PlaybackContext, PlaylistDetail } from '@squirmy/contracts'
import { replaceEqualDeep, type InfiniteData, type QueryClient } from '@tanstack/react-query'

const isPagedLibraryItems = (data: unknown): data is InfiniteData<Page<LibraryItem>> =>
  Boolean(data && typeof data === 'object' && Array.isArray((data as InfiniteData<Page<LibraryItem>>).pages))
const isHome = (data: unknown): data is HomeResponse => {
  if (!data || typeof data !== 'object' || 'totalCount' in data) return false
  const sections = (data as { sections?: unknown }).sections
  return Array.isArray(sections) && sections.every(section =>
    Boolean(section && typeof section === 'object' && typeof (section as { id?: unknown }).id === 'string'
      && typeof (section as { kind?: unknown }).kind === 'string' && !('category' in section)))
}

const libraryKey = [...queryKeys.libraryItems(), { sort: 'played' }]
const pending = new WeakMap<QueryClient, Set<OptimisticCollectionPlay>>()

/** Merge local starts into reads made while the server is still handling those commands. */
export function installPlayedOrdering(queryClient: QueryClient): void {
  queryClient.setQueryDefaults(libraryKey, {
    structuralSharing: (previous, next) => replaceEqualDeep(previous,
      isPagedLibraryItems(next) ? withLibraryPlays(next, pending.get(queryClient) ?? []) : next),
  })
  queryClient.setQueryDefaults(queryKeys.home(), {
    structuralSharing: (previous, next) => replaceEqualDeep(previous,
      isHome(next) ? withHomePlays(queryClient, next, pending.get(queryClient) ?? []) : next),
  })
  // `mixDiscover()` lives under the `['home']` prefix (`['home', 'mixes', 'discover']`) and also has
  // a `sections` array; override the prefix default so Home's Jump back in ordering never touches it.
  queryClient.setQueryDefaults(queryKeys.mixDiscover(), {
    structuralSharing: replaceEqualDeep,
  })
}

function withLibraryPlays(data: InfiniteData<Page<LibraryItem>>, plays: Iterable<OptimisticCollectionPlay>) {
  let pages: readonly Page<LibraryItem>[] = data.pages
  for (const { context, at } of plays) pages = reorderLibraryItems(pages, context, at)
  return pages === data.pages ? data : { ...data, pages: [...pages] }
}

function withHomePlays(queryClient: QueryClient, home: HomeResponse, plays: Iterable<OptimisticCollectionPlay>) {
  for (const { context } of plays) home = reorderJumpBackIn(home, context, played => resolveHomeItem(queryClient, played))
  return home
}

function homeItemFromLibraryItem(item: LibraryItem): HomeItem {
  switch (item.kind) {
    case 'liked': return { kind: 'liked' }
    case 'album': return { kind: 'album', album: item.album }
    case 'artist': return { kind: 'artist', artist: item.artist }
    case 'playlist': return { kind: 'playlist', playlist: item.playlist }
    case 'mix': return { kind: 'mix', mix: item.mix }
  }
}

function resolveHomeItem(queryClient: QueryClient, played: PlayedCollection): HomeItem | undefined {
  if (played.kind === 'liked') return { kind: 'liked' }
  switch (played.kind) {
    case 'album': {
      const detail = queryClient.getQueryData<AlbumDetail>(queryKeys.album(played.id))
      if (detail) return { kind: 'album', album: albumSummaryOf(detail) }
      break
    }
    case 'artist': {
      const detail = queryClient.getQueryData<ArtistDetail>(queryKeys.artist(played.id))
      if (detail) return { kind: 'artist', artist: artistSummaryOf(detail) }
      break
    }
    case 'playlist': {
      const detail = queryClient.getQueryData<PlaylistDetail>(queryKeys.playlist(played.id))
      if (detail) return { kind: 'playlist', playlist: playlistSummaryOf(detail) }
      break
    }
    case 'mix': {
      const detail = queryClient.getQueryData<MixDetail>(queryKeys.mix(played.id))
      if (detail) return { kind: 'mix', mix: mixSummaryOf(detail) }
      break
    }
  }
  for (const query of queryClient.getQueryCache().findAll({ queryKey: queryKeys.libraryItems() })) {
    if (!isPagedLibraryItems(query.state.data)) continue
    for (const page of query.state.data.pages) {
      for (const item of page.items) {
        if (item.kind !== played.kind) continue
        const id = item.kind === 'album' ? item.album.id
          : item.kind === 'artist' ? item.artist.id
            : item.kind === 'playlist' ? item.playlist.id
              : item.kind === 'mix' ? item.mix.id : ''
        if (id === played.id) return homeItemFromLibraryItem(item)
      }
    }
  }
  return undefined
}

/**
 * Optimistically moves a collection started here to the front of cached Library Recently played
 * lists and Home's Jump back in rail, preserving query timestamps so server invalidations still
 * reconcile normally.
 */
export function markPlayedOptimistically(
  queryClient: QueryClient,
  context: PlaybackContext | null | undefined,
  now: () => number = Date.now,
): ((ok: boolean) => void) | undefined {
  if (!context || !playedCollection(context)) return
  const play = { context, at: new Date(now()).toISOString() }
  const plays = pending.get(queryClient) ?? new Set()
  pending.set(queryClient, plays)
  plays.add(play)

  for (const query of queryClient.getQueryCache().findAll({ queryKey: libraryKey })) {
    if (!isPagedLibraryItems(query.state.data)) continue
    const next = withLibraryPlays(query.state.data, [play])
    if (next !== query.state.data) {
      queryClient.setQueryData(query.queryKey, next, { updatedAt: query.state.dataUpdatedAt })
    }
  }

  const homeQuery = queryClient.getQueryCache().find({ queryKey: queryKeys.home(), exact: true })
  const home = homeQuery?.state.data as HomeResponse | undefined
  if (homeQuery && home) {
    const nextHome = withHomePlays(queryClient, home, [play])
    if (nextHome !== home) {
      queryClient.setQueryData<HomeResponse>(homeQuery.queryKey, nextHome, { updatedAt: homeQuery.state.dataUpdatedAt })
    }
  }
  return () => {
    plays.delete(play)
    // Drop responses that may precede the acknowledgment. Cancelling reverts to the last
    // cache write (including the optimistic order), which stays visible while the query refreshes.
    const library = { queryKey: libraryKey }
    const home = { queryKey: queryKeys.home(), exact: true }
    void queryClient.cancelQueries(library)
    void queryClient.cancelQueries(home)
    void queryClient.invalidateQueries(library)
    void queryClient.invalidateQueries(home)
  }
}
