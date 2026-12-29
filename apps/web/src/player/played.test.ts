import { JUMP_BACK_IN } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { AlbumDetail, AlbumSummary, HomeResponse, LibraryItem, MixDiscoverResponse, Page, PlaylistSummary } from '@squirmy/contracts'
import { QueryClient, QueryObserver, type InfiniteData } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { installPlayedOrdering, markPlayedOptimistically } from './played'

const album = (id: string): AlbumSummary => ({
  id, mbid: null, title: `Album ${id}`, artistCredit: 'Artist', artists: [], year: 2024, type: 'album',
  artwork: null, availability: 'full', trackCount: 8, ownedTrackCount: 8,
})

const playlist = (id: string): PlaylistSummary => ({
  id, name: `Playlist ${id}`, description: null, ownerId: 'u1', ownerName: 'User', isPublic: false,
  trackCount: 4, durationMs: 400_000, artworks: [], updatedAt: '2026-12-01T00:00:00.000Z',
})

describe('markPlayedOptimistically (web)', () => {
  it('reorders cached played library lists and Home Jump back in without disturbing other sorts', () => {
    const queryClient = new QueryClient()
    const playedKey = [...queryKeys.libraryItems(), { sort: 'played' }]
    const recentKey = [...queryKeys.libraryItems(), { sort: 'recent' }]
    const initial: InfiniteData<Page<LibraryItem>> = {
      pages: [{
        items: [
          { kind: 'playlist', playlist: playlist('p-pin'), playedAt: null, pinned: true },
          { kind: 'album', album: album('a1'), playedAt: null, pinned: false },
          { kind: 'album', album: album('a2'), playedAt: null, pinned: false },
        ],
        nextCursor: null,
      }],
      pageParams: [undefined],
    }
    queryClient.setQueryData(playedKey, initial, { updatedAt: 1000 })
    queryClient.setQueryData(recentKey, initial, { updatedAt: 1500 })
    queryClient.setQueryData<HomeResponse>(queryKeys.home(), {
      sections: [{ kind: 'items', id: JUMP_BACK_IN, title: 'Jump back in', items: [{ kind: 'album', album: album('a1') }] }],
    }, { updatedAt: 2000 })

    markPlayedOptimistically(queryClient, { type: 'album', id: 'a2', title: 'Album a2' }, () => Date.UTC(2026, 11, 8))

    const played = queryClient.getQueryData<InfiniteData<Page<LibraryItem>>>(playedKey)!
    expect(played.pages[0]!.items.map(item => (item.kind === 'album' ? item.album.id : item.kind === 'playlist' ? item.playlist.id : item.kind)))
      .toEqual(['p-pin', 'a2', 'a1'])
    expect(queryClient.getQueryState(playedKey)?.dataUpdatedAt).toBe(1000)

    // Other sorts are untouched.
    expect(queryClient.getQueryData(recentKey)).toBe(initial)

    // Home Jump back in prepends a2 resolved from the cached libraryItems query.
    const home = queryClient.getQueryData<HomeResponse>(queryKeys.home())!
    expect(home.sections[0]).toMatchObject({
      id: JUMP_BACK_IN,
      items: [{ kind: 'album', album: { id: 'a2' } }, { kind: 'album', album: { id: 'a1' } }],
    })
    expect(queryClient.getQueryState(queryKeys.home())?.dataUpdatedAt).toBe(2000)
  })

  it('strips detail fields when prepending a cached album page to Jump back in', () => {
    const queryClient = new QueryClient()
    const detail: AlbumDetail = {
      ...album('a5'),
      releaseDate: null, genres: [], description: null, label: null, durationMs: 0, discs: [],
      liked: false, wanted: false, library: null, versions: [], moreBy: null, ownedVersions: [], versionId: null,
    }
    queryClient.setQueryData(queryKeys.album('a5'), detail)
    queryClient.setQueryData<HomeResponse>(queryKeys.home(), {
      sections: [{ kind: 'items', id: JUMP_BACK_IN, title: 'Jump back in', items: [{ kind: 'liked' }] }],
    })

    markPlayedOptimistically(queryClient, { type: 'album', id: 'a5', title: 'Album a5' })

    const home = queryClient.getQueryData<HomeResponse>(queryKeys.home())!
    const first = home.sections[0]!.kind === 'items' ? home.sections[0]!.items[0] : undefined
    expect(first).toEqual({ kind: 'album', album: { ...album('a5'), liked: false } })
    expect(first && first.kind === 'album' && 'discs' in first.album).toBe(false)
  })

  it('keeps active lists and genre-filtered cached pages ordered before and after the acknowledgment', async () => {
    const client = new QueryClient()
    installPlayedOrdering(client)
    const playedKey = [...queryKeys.libraryItems(), { sort: 'played', genre: 'rock' }]
    const homeKey = queryKeys.home()
    const first = { kind: 'album' as const, album: album('a1') }
    const second = { kind: 'album' as const, album: album('a2') }
    const library = (items: typeof first[]): InfiniteData<Page<LibraryItem>> => ({
      pages: [{ items: items.map(item => ({ ...item, playedAt: '2026-12-08T00:00:00.000Z', pinned: false })), nextCursor: null }],
      pageParams: [undefined],
    })
    const home = (items: typeof first[]): HomeResponse => ({ sections: [{ kind: 'items', id: JUMP_BACK_IN, title: 'Jump back in', items }] })
    let resolveStale!: (home: HomeResponse) => void
    let resolveConfirmed!: (home: HomeResponse) => void
    const staleHome = new Promise<HomeResponse>(resolve => { resolveStale = resolve })
    const confirmedHome = new Promise<HomeResponse>(resolve => { resolveConfirmed = resolve })
    let serverConfirmed = false
    client.setQueryData(playedKey, library([first, second]))
    client.setQueryData(homeKey, home([first, second]))
    const observer = new QueryObserver(client, { queryKey: homeKey, queryFn: () => serverConfirmed ? confirmedHome : staleHome })
    const release = observer.subscribe(() => {})
    const listRead = client.fetchQuery({ queryKey: playedKey, queryFn: async () => library([first, second]) })

    const settle = markPlayedOptimistically(client, { type: 'album', id: second.album.id, title: second.album.title }, () => Date.UTC(2026, 11, 8))!
    expect(observer.getCurrentResult().data).toEqual(home([second, first]))
    expect(client.getQueryData(playedKey)).toEqual(library([second, first]))
    await listRead
    expect(client.getQueryData(playedKey)).toEqual(library([second, first]))

    // The old Home request outlives the acknowledgment, even after the replacement read finishes.
    serverConfirmed = true
    settle(true)
    resolveConfirmed(home([second, first]))
    await vi.waitFor(() => expect(observer.getCurrentResult().isFetching).toBe(false))
    resolveStale(home([first, second]))
    await staleHome
    expect(observer.getCurrentResult().data).toEqual(home([second, first]))
    await client.fetchQuery({ queryKey: playedKey, queryFn: async () => library([second, first]) })
    expect(client.getQueryData(playedKey)).toEqual(library([second, first]))
    release()
  })

  it('does not inject Home Jump back in sections into mixDiscover queries under the home prefix', async () => {
    const client = new QueryClient()
    installPlayedOrdering(client)
    const playedAlbum = album('a1')
    client.setQueryData<AlbumDetail>(queryKeys.album(playedAlbum.id), {
      ...playedAlbum,
      releaseDate: null, genres: [], description: null, label: null, durationMs: 0, discs: [],
      liked: false, wanted: false, library: null, versions: [], moreBy: null, ownedVersions: [], versionId: null,
    })
    const discover: MixDiscoverResponse = {
      sections: [{
        category: 'mood',
        title: 'Moods & vibes',
        items: [{
          id: 'mix-1', name: 'Chill Mix', description: 'Laid-back tracks', artworks: [],
          trackCount: 0, durationMs: 0, generatedAt: '1970-01-01T00:00:00.000Z',
          seed: null, liked: false, custom: false, presetSlug: 'mood:chill', presetCategory: 'mood',
        }],
      }],
      totalCount: 1,
    }

    const settle = markPlayedOptimistically(client, { type: 'album', id: playedAlbum.id, title: playedAlbum.title })!
    await client.fetchQuery({ queryKey: queryKeys.mixDiscover(), queryFn: async () => discover })
    expect(client.getQueryData(queryKeys.mixDiscover())).toEqual(discover)

    const emptyDiscover: MixDiscoverResponse = { sections: [], totalCount: 0 }
    await client.fetchQuery({ queryKey: queryKeys.mixDiscover(), queryFn: async () => emptyDiscover })
    expect(client.getQueryData(queryKeys.mixDiscover())).toEqual(emptyDiscover)

    settle(true)
  })
})
