import {
  albumSummaryOf, artistSummaryOf, mixSummaryOf, playedCollection, playlistSummaryOf,
  reorderJumpBackIn, reorderLibraryItems, type PlayedCollection,
} from '@squirmy/client-core'
import {
  queryKeys, type AlbumDetail, type ArtistDetail, type HomeItem, type HomeResponse,
  type LibraryItem, type MixDetail, type Page, type PlaybackContext, type PlaylistDetail,
} from '@squirmy/contracts'
import type { InfiniteData, QueryClient } from '@tanstack/react-query'

const isPagedLibraryItems = (data: unknown): data is InfiniteData<Page<LibraryItem>> =>
  Boolean(data && typeof data === 'object' && Array.isArray((data as InfiniteData<Page<LibraryItem>>).pages))

const isPlayedLibraryItemsQuery = (queryKey: readonly unknown[]): boolean => {
  const filter = queryKey[2]
  return Boolean(filter && typeof filter === 'object' && (filter as { sort?: unknown }).sort === 'played')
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
): void {
  if (!playedCollection(context)) return
  const playedAtIso = new Date(now()).toISOString()

  for (const query of queryClient.getQueryCache().findAll({ queryKey: queryKeys.libraryItems() })) {
    if (!isPlayedLibraryItemsQuery(query.queryKey) || !isPagedLibraryItems(query.state.data)) continue
    const nextPages = reorderLibraryItems(query.state.data.pages, context, playedAtIso)
    if (nextPages !== query.state.data.pages) {
      queryClient.setQueryData<InfiniteData<Page<LibraryItem>>>(
        query.queryKey,
        { ...query.state.data, pages: [...nextPages] },
        { updatedAt: query.state.dataUpdatedAt },
      )
    }
  }

  const homeQuery = queryClient.getQueryCache().find({ queryKey: queryKeys.home(), exact: true })
  const home = homeQuery?.state.data as HomeResponse | undefined
  if (homeQuery && home) {
    const nextHome = reorderJumpBackIn(home, context, played => resolveHomeItem(queryClient, played))
    if (nextHome !== home) {
      queryClient.setQueryData<HomeResponse>(homeQuery.queryKey, nextHome, { updatedAt: homeQuery.state.dataUpdatedAt })
    }
  }
}
