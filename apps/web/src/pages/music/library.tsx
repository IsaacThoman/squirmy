import { queryKeys } from '@squirmy/contracts/runtime'
import type { LibraryShow, Page as ListPage } from '@squirmy/contracts'
import { useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useSearchParams } from 'react-router'
import { usePlaylistFolders } from '@/api/playlist-folders'
import {
  itemsOf, LIBRARY_MATCH_LIMIT, libraryStartQuery, readLibraryShow, searchesServer, subscribeLibraryShow, useCollectionList, useCustomMixes, useDailyMixes, useDiscoverMixes, useLibraryList, useLibraryMatches, useLikedMixes, useLikedTracks, useNextPage, usePlaylists, writeLibraryShow,
} from '@/api/queries'
import { useApi } from '@/api/services'
import { useExternalSession, useIsExternal } from '@/auth/external'
import { useCurrentUser } from '@/auth/session'
import { LibraryView, type LibraryItem } from '@/components/views/LibraryView'
import {
  defaultSort, hasShow, isLibraryFilter, isLibrarySort, matches, pinTarget, readLibraryLayout, sortFor, sortsFor, writeLibraryLayout,
  type LibraryFilterName,
} from '@/components/views/library-state'
import { usePageTitle } from '@/lib/document-title'
import { plural } from '@/lib/format'
import { useUrlDraft } from '@/lib/use-url-draft'
import { useLibraryCommands } from '@/player/library-context'
import { usePlayerControls } from '@/player/player-context'
import { usePlayCollections } from '@/player/use-play-collections'
import { SONGS_AFTER } from './loaded'

const LibraryPlaylistFolders = lazy(() => import('@/components/layout/PlaylistTools').then(module => ({ default: module.LibraryPlaylistFolders })))

const EXTERNAL_LIBRARY_FILTERS: readonly LibraryFilterName[] = ['all', 'playlists', 'albums', 'artists', 'songs']
/** The filters a genre narrows: the albums (alone or under All) and the songs on them. */
const GENRE_FILTERS: readonly LibraryFilterName[] = ['all', 'albums', 'songs']

/** A chip keeps the search, sort and applicable genre. Each page's default filter is its bare address. */
function libraryHref(filter: LibraryFilterName, params: URLSearchParams, base = '/library') {
  const next = new URLSearchParams()
  if (filter !== (base === '/collection' ? 'albums' : 'all')) next.set('filter', filter)
  const sort = params.get('sort')
  // Each filter opens in its own default, so a sort is carried only when it is not that.
  if (isLibrarySort(sort) && sort !== defaultSort(filter)) next.set('sort', sort)
  const genre = params.get('genre')
  if (genre && GENRE_FILTERS.includes(filter)) next.set('genre', genre)
  const query = params.get('q')
  if (query) next.set('q', query)
  return next.size ? `${base}?${next}` : base
}

/** Keep the query with its history entry, without adding an entry for every keystroke. */
function useLibraryParams() {
  const [params, setParams] = useSearchParams()
  const [query, setDraft] = useUrlDraft(params.get('q') ?? '')
  const setParam = (key: 'q' | 'sort' | 'genre' | 'folder', value: string | undefined) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    // Opening or leaving a playlist folder clears the search in the same navigation.
    if (key === 'folder') next.delete('q')
    if (key === 'q' || key === 'folder') setDraft(next.get('q') ?? '')
    setParams(next, { replace: true })
  }
  return { params, query, setParam }
}

/**
 * Everything (the user's saves and the server's music) or Saved, remembered per account in this
 * browser. Undefined until an account without a choice is known to have saved something or
 * nothing (`libraryStartQuery`). An empty account's Everything is kept, so its first save
 * does not reduce the page to that one item.
 */
function useLibraryShow(userId: string, enabled: boolean) {
  const stored = useSyncExternalStore(subscribeLibraryShow, () => readLibraryShow(userId))
  const [opened, setOpened] = useState<LibraryShow>()
  const chosen = stored ?? opened
  const start = useQuery({ ...libraryStartQuery(useApi()), enabled: enabled && !chosen })
  // Kept while the page is open, so unsaving the last album does not switch it either.
  if (enabled && !chosen && start.data) setOpened(start.data.show)
  const empty = enabled && !stored && start.data?.empty === true
  useEffect(() => {
    if (empty) writeLibraryShow(userId, 'everything')
  }, [empty, userId])
  const choose = useCallback((show: LibraryShow) => writeLibraryShow(userId, show), [userId])
  // Offline or refused, the page still opens, on what the user saved.
  const show = chosen ?? start.data?.show ?? (start.error || start.fetchStatus === 'paused' ? 'saved' : undefined)
  return [enabled ? show : undefined, choose] as const
}

/** `/library`: All, unless the address names another filter. */
export function LibraryPage() {
  const isExternal = useIsExternal()
  const [params] = useSearchParams()
  const filter = params.get('filter')
  const valid = isLibraryFilter(filter) ? filter : 'all'
  return <CombinedLibrary filter={isExternal && valid === 'mixes' ? 'all' : valid} />
}

const songsContext = { type: 'other', id: null, title: 'Songs' } as const
const likedContext = { type: 'liked', id: null, title: 'Liked Songs' } as const

const listCount = <T,>(list: { data?: InfiniteData<ListPage<T>>; hasNextPage: boolean }, one: string) => {
  if (!list.data) return undefined
  const count = itemsOf(list.data).length
  return list.hasNextPage ? `${count.toLocaleString()}+ ${one}s` : plural(count, one)
}

/** What a one-letter filter of All matches an item by: the title and the line under it. */
function itemText(item: LibraryItem): string[] {
  switch (item.kind) {
    case 'liked': return ['Liked Songs']
    case 'playlist': return [item.playlist.name, item.playlist.ownerName]
    case 'mix': return [item.mix.name, item.mix.description]
    case 'album': return [item.album.title, item.album.artistCredit]
    case 'artist': return [item.artist.name]
  }
}

/**
 * The combined Library. Only the lists the filter shows are loaded. Two characters or more
 * search the whole library on the server (playlists and mixes are only ever filtered here); one
 * character filters what is loaded.
 */
function CombinedLibrary({ filter }: { filter: LibraryFilterName }) {
  const external = useExternalSession()
  const isExternal = !!external
  const user = useCurrentUser()
  const library = useLibraryCommands()
  const controls = usePlayerControls()
  const { playAlbum, playMix, playPlaylist, playLoaded } = usePlayCollections()
  const { params, query, setParam } = useLibraryParams()
  const [layout, setLayout] = useState(readLibraryLayout)
  const folders = usePlaylistFolders(!isExternal).data
  const selectedFolder = filter === 'playlists' ? folders?.find(folder => folder.id === params.get('folder')) : undefined
  const folderIds = useMemo(() => new Set(folders?.map(folder => folder.id)), [folders])
  const chosen = params.get('sort')
  const sort = sortFor(filter, isLibrarySort(chosen) ? chosen : null)
  const genre = params.get('genre') ?? undefined

  const [show, setShow] = useLibraryShow(user.id, !isExternal)
  // The lists wait to know which of the two they are.
  const ready = isExternal || show !== undefined

  const showsPlaylists = filter === 'all' || filter === 'playlists'
  const showsMixes = !isExternal && (filter === 'all' || filter === 'mixes')
  const showsAlbums = filter === 'all' || filter === 'albums'
  // All is one list from the server, in the sort's order; a search of it adds the albums and artists found.
  const all = useLibraryList('items', { sort, genre, show }, ready && filter === 'all')
  const albums = useLibraryList('albums', { sort, genre, show }, ready && filter === 'albums')
  // The server lists artists by name whatever the order asked for.
  const artists = useLibraryList('artists', { sort: 'recent', show }, ready && filter === 'artists')
  const songs = useLibraryList('tracks', { sort, genre, show }, ready && filter === 'songs')
  const playlistList = usePlaylists()
  const playlists = playlistList.data?.items
  const wantsMixes = !isExternal && (filter === 'mixes' || (filter === 'all' && searchesServer(query)))
  const daily = useDailyMixes(!isExternal && filter === 'mixes')
  const discover = useDiscoverMixes(!isExternal && filter === 'mixes')
  const likedMixList = useLikedMixes(wantsMixes)
  const customMixList = useCustomMixes(wantsMixes)
  // The user's own mixes first, then those saved from Home or Similar songs; a mix in both shows once.
  const savedMixes = useMemo(() => {
    if (!likedMixList.data || !customMixList.data) return undefined
    const own = customMixList.data.items
    const ids = new Set(own.map(mix => mix.id))
    return [...own, ...likedMixList.data.items.filter(mix => !ids.has(mix.id))]
  }, [likedMixList.data, customMixList.data])
  // A saved suggestion stays in Made for you with its up-to-date save state. Prefer discover's
  // full daily list (up to 12) when available, falling back to Home's surfaced daily mixes.
  const madeForYou = useMemo(() => {
    if (filter !== 'mixes') return undefined
    const discoverDaily = discover.data?.sections.find(section => section.category === 'daily')?.items
    const source = discoverDaily?.length ? discoverDaily : daily.data
    if (!source?.length) return undefined
    const saved = new Map(savedMixes?.map(mix => [mix.id, mix]))
    const q = query.trim()
    const resolved = source.map(mix => saved.get(mix.id) ?? mix)
    return (q ? resolved.filter(mix => matches(q, mix.name, mix.description)) : resolved).map(mix => ({ kind: 'mix', mix }) as const)
  }, [filter, discover.data, daily.data, savedMixes, query])
  const discoverSections = useMemo(() => {
    if (filter !== 'mixes' || !discover.data?.sections.length) return undefined
    const saved = new Map(savedMixes?.map(mix => [mix.id, mix]))
    const q = query.trim()
    return discover.data.sections
      .filter(section => section.category !== 'daily')
      .map(section => {
        const resolved = section.items.map(mix => saved.get(mix.id) ?? mix)
        return {
          ...section,
          items: q ? resolved.filter(mix => matches(q, mix.name, mix.description, section.title)) : resolved,
        }
      })
      .filter(section => section.items.length > 0)
  }, [filter, discover.data, savedMixes, query])
  const mixList = likedMixList.error ? likedMixList : customMixList
  const retryMixes = () => {
    if (likedMixList.error) void likedMixList.refetch()
    if (customMixList.error) void customMixList.refetch()
  }
  // Without the playlists, Liked Songs and the albums still show; the page says the rest failed.
  // Under All the server lists them, so only a search of All (which lists them here) needs them.
  const playlistsFailed = showsPlaylists && (filter === 'playlists' || searchesServer(query)) && !playlists && Boolean(playlistList.error)
  const liked = useLikedTracks()

  const searchText = filter === 'playlists' || filter === 'mixes' ? '' : query
  // A search keeps to the genre chosen, as the lists do; the artists' list takes no genre.
  const found = useLibraryMatches(searchText, filter === 'artists' ? undefined : genre, undefined, show)
  const searching = searchesServer(searchText)
  // The search's own failure, once it is done retrying: the list behind it may well have loaded.
  const searchFailed = searching && !found.pending && found.data === undefined && Boolean(found.error)
  const matched = searching ? found.data : undefined
  const listed = filter === 'all' ? all : filter === 'artists' ? artists : filter === 'songs' ? songs : filter === 'albums' ? albums : null
  const mixesFailed = filter === 'mixes' && !savedMixes && Boolean(likedMixList.error || customMixList.error)
  // The list's first answer failed. The page stays: the chips, and under All the playlists, are still usable.
  const listFailed = Boolean(listed?.error && !listed.data) || mixesFailed
  const albumsFailed = showsAlbums && listFailed

  const items = useMemo((): LibraryItem[] | undefined => {
    if (filter === 'songs') return undefined
    const q = query.trim()
    if (filter === 'all' && !searching) {
      if (listFailed) return []
      if (!all.data) return undefined
      const loaded = itemsOf(all.data)
      return q ? loaded.filter(item => matches(q, ...itemText(item))) : loaded
    }
    if (filter === 'mixes') {
      if (mixesFailed) return []
      if (!savedMixes?.length && daily.isLoading) return undefined
      const made = new Set(madeForYou?.map(item => item.mix.id))
      return savedMixes?.filter(mix => !made.has(mix.id) && (!q || matches(q, mix.name, mix.description))).map(mix => ({ kind: 'mix', mix }) as const)
    }
    const collections: LibraryItem[] = []
    if (showsPlaylists) {
      if (!playlists && !playlistsFailed) return undefined
      const playlistItems = [{ kind: 'liked' } as const, ...(playlists ?? []).map(playlist => ({ kind: 'playlist', playlist }) as const)]
      collections.push(
        ...(q ? playlistItems.filter(item => matches(q, item.kind === 'liked' ? 'Liked Songs' : item.playlist.name, item.kind === 'liked' ? '' : item.playlist.ownerName)) : playlistItems),
      )
    }
    if (filter === 'playlists') {
      if (selectedFolder) return collections.filter(item => item.kind === 'playlist' && item.playlist.folderId === selectedFolder.id)
      if (!q) return collections.filter(item => item.kind !== 'playlist' || !item.playlist.folderId || !folderIds.has(item.playlist.folderId))
    }
    if (showsMixes && savedMixes) {
      const visibleMixes = q ? savedMixes.filter(mix => matches(q, mix.name, mix.description)) : savedMixes
      collections.push(...visibleMixes.map(mix => ({ kind: 'mix', mix }) as const))
    }
    if (showsAlbums && !(albumsFailed && !searching)) {
      const loaded = albums.data && itemsOf(albums.data)
      const list = searching ? matched?.albums : loaded && (q ? loaded.filter(album => matches(q, album.title, album.artistCredit)) : loaded)
      if (!list) return undefined
      collections.push(...list.map(album => ({ kind: 'album', album }) as const))
    }
    // All shows artists beside the rest, so a search of it finds them there too.
    if (filter === 'artists' || filter === 'all') {
      const loaded = artists.data && itemsOf(artists.data)
      const list = searching ? matched?.artists : loaded && (q ? loaded.filter(artist => matches(q, artist.name)) : loaded)
      if (!list) return undefined
      collections.push(...list.map(artist => ({ kind: 'artist', artist }) as const))
    }
    return collections
  }, [filter, selectedFolder, folderIds, showsPlaylists, showsMixes, showsAlbums, albumsFailed, listFailed, mixesFailed, playlists, playlistsFailed, savedMixes, daily.isLoading, madeForYou, query, searching, matched, all.data, albums.data, artists.data])

  const tracks = useMemo(() => {
    if (filter !== 'songs') return undefined
    if (searching) return matched?.tracks
    if (!songs.data) return undefined
    const loaded = itemsOf(songs.data)
    const q = query.trim()
    return q ? loaded.filter(track => matches(q, track.title, track.artistCredit, track.album?.title ?? '')) : loaded
  }, [filter, searching, matched, songs.data, query])

  const { onEndReached, loadingMore, moreFailure } = useNextPage(listed ?? undefined, searching)

  const matchedCount = !matched ? 0 : filter === 'songs' ? matched.tracks.length : filter === 'artists' ? matched.artists.length : matched.albums.length
  const discoverCount = discoverSections?.reduce((sum, section) => sum + section.items.length, 0) ?? 0
  const count = filter === 'albums' ? listCount(albums, 'album')
    : filter === 'artists' ? listCount(artists, 'artist')
      : filter === 'songs' ? listCount(songs, 'song')
        : filter === 'mixes' && items ? plural(items.length + (madeForYou?.length ?? 0) + discoverCount, 'mix', 'mixes')
          // Liked Songs is listed, and labeled, as a playlist, so it counts as one.
          : filter === 'playlists' && items ? plural(items.length, 'playlist') : undefined
  const api = useApi()
  const queryClient = useQueryClient()
  const emptyPersonalLibrary = !isExternal
    && !query.trim()
    && !genre
    && !listFailed
    && show === 'saved'
    && (
      (filter === 'all' && items !== undefined && items.length === 1 && items[0]?.kind === 'liked' && liked.data !== undefined && itemsOf(liked.data).length === 0)
      || ((filter === 'albums' || filter === 'artists' || filter === 'songs') && (filter === 'songs' ? tracks?.length === 0 : items?.length === 0))
    )
  const serverHasMusic = useQuery({
    queryKey: [...queryKeys.library(), 'collection', 'has-music'],
    queryFn: async () => (await api.catalog.collectionAlbums({ limit: 1 })).items.length > 0,
    enabled: emptyPersonalLibrary,
    staleTime: 60_000,
  }).data === true
  // The list moves once the server has the pin, so the menu waits for both.
  const pinItem = async (item: LibraryItem, pinned: boolean) => {
    const [kind, id] = pinTarget(item)
    await (pinned ? api.userdata.pin(kind, id) : api.userdata.unpin(kind, id))
    if (pinned) external?.api.external.rememberPin?.({ ...item, pinned, playedAt: null })
    await queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() })
  }

  const playSong = async (index: number) => {
    // Filtered, the matches on screen are what is played.
    if (query.trim()) controls.playTracks(tracks ?? [], index, songsContext)
    else await playLoaded(songs, index + SONGS_AFTER, list => controls.playTracks(list, index, songsContext))
  }

  return (
    <LibraryView
      show={hasShow(filter) ? show : undefined}
      onShowChange={setShow}
      filter={filter}
      filters={isExternal ? EXTERNAL_LIBRARY_FILTERS : undefined}
      filterHref={name => libraryHref(name, params)}
      sort={sort}
      sorts={sortsFor(filter)}
      onSortChange={next => setParam('sort', next === defaultSort(filter) ? undefined : next)}
      layout={layout}
      onLayoutChange={next => {
        setLayout(next)
        writeLibraryLayout(next)
      }}
      query={query}
      onQueryChange={next => setParam('q', next)}
      genre={genre}
      onClearGenre={() => setParam('genre', undefined)}
      items={items}
      madeForYou={madeForYou}
      madeForYouFailure={filter === 'mixes' && daily.error && !daily.data && !discover.data?.sections.length
        ? { error: daily.error, retrying: daily.isFetching, onRetry: () => void daily.refetch() }
        : undefined}
      discoverSections={discoverSections}
      playlistFolders={filter === 'playlists' && folders && (
        <Suspense fallback={null}>
          <LibraryPlaylistFolders folders={folders} selected={selectedFolder}
            canMove={id => Boolean(playlists?.some(playlist => playlist.id === id && playlist.ownerId === user.id))}
            onOpen={id => setParam('folder', id)} />
        </Suspense>
      )}
      tracks={tracks}
      // All lists collections; a search also finds songs, which follow them rather than going unsaid.
      songMatches={filter === 'all' ? matched?.tracks : undefined}
      playlistsFailure={playlistsFailed ? { error: playlistList.error, onRetry: () => void playlistList.refetch() } : undefined}
      listFailure={listFailed ? (mixesFailed
        ? { error: mixList.error, retrying: likedMixList.isFetching || customMixList.isFetching, onRetry: retryMixes }
        : { error: listed!.error, retrying: listed!.isFetching, onRetry: () => void listed!.refetch() }) : undefined}
      searchFailure={searchFailed ? { error: found.error, onRetry: () => void found.refetch() } : undefined}
      count={count}
      likedCount={liked.data ? listCount(liked, 'song') : undefined}
      pending={searching && found.pending}
      stale={searching && found.stale}
      capped={searching && matchedCount >= LIBRARY_MATCH_LIMIT}
      loadingMore={loadingMore}
      moreFailure={moreFailure}
      onEndReached={onEndReached}
      canAddMusic={user.role === 'admin'}
      showServerMusicHint={emptyPersonalLibrary && serverHasMusic}
      onPlayAlbum={album => void playAlbum(album)}
      onPlayPlaylist={playlist => void playPlaylist(playlist)}
      onPlayMix={mix => void playMix(mix)}
      onPlayLiked={() => void playLoaded(liked, 5000, list => controls.playTracks(list, 0, likedContext, { collection: true }))}
      onPlaySong={index => void playSong(index)}
      onNewPlaylist={() => library.newPlaylist()}
      onNewMix={() => library.newMix()}
      onPin={pinItem}
    />
  )
}

type ServerFilter = 'albums' | 'artists' | 'songs'
const isServerFilter = (value: string | null): value is ServerFilter => value === 'albums' || value === 'artists' || value === 'songs'

/** `/collection`: the server's music, Home's See all. Its albums, unless the address names another filter. */
export function CollectionPage() {
  const [params] = useSearchParams()
  const filter = params.get('filter')
  return <ServerMusic filter={isServerFilter(filter) ? filter : 'albums'} />
}

/**
 * All of the server's music, whatever is in the user's library: the Library's view over the
 * server's lists, with its sorts, genre and search, and no pins or playlists. Two characters
 * or more search on the server, as the Library does; one filters what is loaded.
 */
function ServerMusic({ filter }: { filter: ServerFilter }) {
  usePageTitle('On this server')
  const user = useCurrentUser()
  const controls = usePlayerControls()
  const { playAlbum, playLoaded } = usePlayCollections()
  const { params, query, setParam } = useLibraryParams()
  const [layout, setLayout] = useState(readLibraryLayout)
  const chosen = params.get('sort')
  const sort = sortFor(filter, isLibrarySort(chosen) ? chosen : null)
  const genre = params.get('genre') ?? undefined

  const albums = useCollectionList('albums', { sort, genre }, filter === 'albums')
  // Artists come by name whatever the order asked for.
  const artists = useCollectionList('artists', { sort: 'recent' }, filter === 'artists')
  const songs = useCollectionList('tracks', { sort, genre }, filter === 'songs')
  const kind = filter === 'albums' ? 'album' : filter === 'artists' ? 'artist' : 'track'
  const found = useLibraryMatches(query, filter === 'artists' ? undefined : genre, kind)
  const searching = searchesServer(query)
  const searchFailed = searching && !found.pending && found.data === undefined && Boolean(found.error)
  const matched = searching ? found.data : undefined
  const listed = filter === 'artists' ? artists : filter === 'songs' ? songs : albums
  const listFailed = Boolean(listed.error && !listed.data)

  const items = useMemo((): LibraryItem[] | undefined => {
    if (filter === 'songs') return undefined
    const q = query.trim()
    if (filter === 'albums') {
      if (listFailed && !searching) return []
      const loaded = albums.data && itemsOf(albums.data)
      const list = searching ? matched?.albums : loaded && (q ? loaded.filter(album => matches(q, album.title, album.artistCredit)) : loaded)
      return list?.map(album => ({ kind: 'album', album }) as const)
    }
    const loaded = artists.data && itemsOf(artists.data)
    const list = searching ? matched?.artists : loaded && (q ? loaded.filter(artist => matches(q, artist.name)) : loaded)
    return list?.map(artist => ({ kind: 'artist', artist }) as const)
  }, [filter, listFailed, searching, matched, albums.data, artists.data, query])

  const tracks = useMemo(() => {
    if (filter !== 'songs') return undefined
    if (searching) return matched?.tracks
    if (!songs.data) return undefined
    const loaded = itemsOf(songs.data)
    const q = query.trim()
    return q ? loaded.filter(track => matches(q, track.title, track.artistCredit, track.album?.title ?? '')) : loaded
  }, [filter, searching, matched, songs.data, query])

  const { onEndReached, loadingMore, moreFailure } = useNextPage(listed, searching)

  const matchedCount = !matched ? 0 : filter === 'songs' ? matched.tracks.length : filter === 'artists' ? matched.artists.length : matched.albums.length
  const count = filter === 'albums' ? listCount(albums, 'album') : filter === 'artists' ? listCount(artists, 'artist') : listCount(songs, 'song')
  const playSong = async (index: number) => {
    if (query.trim()) controls.playTracks(tracks ?? [], index, songsContext)
    else await playLoaded(songs, index + SONGS_AFTER, list => controls.playTracks(list, index, songsContext))
  }

  return (
    <LibraryView
      server
      filter={filter}
      filterHref={name => libraryHref(name, params, '/collection')}
      sort={sort}
      sorts={sortsFor(filter)}
      onSortChange={next => setParam('sort', next === defaultSort(filter) ? undefined : next)}
      layout={layout}
      onLayoutChange={next => {
        setLayout(next)
        writeLibraryLayout(next)
      }}
      query={query}
      onQueryChange={next => setParam('q', next)}
      genre={genre}
      onClearGenre={() => setParam('genre', undefined)}
      items={items}
      tracks={tracks}
      listFailure={listFailed ? { error: listed.error, retrying: listed.isFetching, onRetry: () => void listed.refetch() } : undefined}
      searchFailure={searchFailed ? { error: found.error, onRetry: () => void found.refetch() } : undefined}
      count={count}
      pending={searching && found.pending}
      stale={searching && found.stale}
      capped={searching && matchedCount >= LIBRARY_MATCH_LIMIT}
      loadingMore={loadingMore}
      onEndReached={onEndReached}
      moreFailure={moreFailure}
      canAddMusic={user.role === 'admin'}
      onPlayAlbum={album => void playAlbum(album)}
      onPlayPlaylist={() => {}}
      onPlayLiked={() => {}}
      onPlaySong={index => void playSong(index)}
      onNewPlaylist={() => {}}
      onNewMix={() => {}}
    />
  )
}
