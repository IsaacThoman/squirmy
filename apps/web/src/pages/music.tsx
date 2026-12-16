import { usePlaylistFolders } from '@/api/playlist-folders'
/**
 * Route containers for the music pages. Each one gathers its data with TanStack Query and
 * hands it to a view in components/views.
 */
import { artistSongEmpty, artistSongKinds, artistSongTitles, filterKind, searchFilters, searchItemsOfKind, type SearchFilter } from '@squirmy/client-core'
import type { HomeSection, MixDetail, MixSeed, MovePlaylistItemRequest, Page as ListPage, PlaylistDetail } from '@squirmy/contracts'
import { COMMAND_TRACK_LIMIT, SearchFacets, queryKeys } from '@squirmy/contracts'
import { useMutation, useQueryClient, type InfiniteData, type UseQueryResult } from '@tanstack/react-query'
import { Download, Folder, Image, Layers, Users } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router'
import { moveItem } from '@/lib/reorder'
import { useCachedSummary } from '@/api/prefetch'
import {
  isNotFound, itemsOf, LIBRARY_MATCH_LIMIT, searchesServer, useNextPage, useAlbum, useArtist, useArtistReleases, useArtistSongs, useCollectionList, useGenreRecommendations, useGenres, useHome, useLibraryList, useLibraryMatches,
  useCustomMixes, useCustomMixMutations, useDailyMixes, useLikedMixes, useLikedTracks, useMix, useMixRefreshing, usePlaylist, usePlaylists, useSimilarMix, useWants,
} from '@/api/queries'
import { errorMessage } from '@/api/errors'
import { recipeFromMix } from '@/lib/mix-recipe'
import { useApi } from '@/api/services'
import { useMergedSearch, useSearchPages } from '@/api/use-search'
import { useExternalSession, useIsExternal } from '@/auth/external'
import { useCurrentUser, useWantlistEnabled } from '@/auth/session'
import { CollectionSkeleton } from '@/components/music/Skeletons'
import { ConfirmDialog } from '@/components/ui/dialog'
import { type MenuEntry } from '@/components/ui/menu'
import { QueryState } from '@/components/ui/query-state'
import { AlbumView } from '@/components/views/AlbumView'
import { ArtistReleasesView, ArtistView } from '@/components/views/ArtistView'
import { GenreView } from '@/components/views/GenreView'
import { LibraryView, type LibraryItem } from '@/components/views/LibraryView'
import {
  defaultSort, isLibraryFilter, isLibrarySort, matches, pinTarget, readLibraryLayout, sortFor, sortsFor, writeLibraryLayout,
  type LibraryFilterName,
} from '@/components/views/library-state'
import { mixMenuEntries } from '@/components/music/mix-menu'
import { SongsView, LikedView, MixView, PlaylistView } from '@/components/views/PlaylistView'
import { AlbumPreview, ArtistPreview } from '@/components/views/Previews'
import { SearchView, type SearchList } from '@/components/views/SearchView'
import { WantlistView } from '@/components/views/WantlistView'
import { artistBlocked, isArtistSectionKey, isPlayable } from '@/lib/catalog'
import { usePageTitle } from '@/lib/document-title'
import { plural } from '@/lib/format'
import { useUrlDraft } from '@/lib/use-url-draft'
import { FAILURE_MS, useLibrary } from '@/player/library-context'
import { useViewer } from '@/player/on-demand-context'
import { usePlayerControls, type PlayOptions } from '@/player/player-context'
import { usePlayCollections } from '@/player/use-play-collections'
import { ErrorPage, NotFoundPage } from './home'
import { useSearchChoice } from './use-search-choice'

const MixRunsDialog = lazy(() => import('@/components/views/MixRunsDialog').then(module => ({ default: module.MixRunsDialog })))
const PlaylistDialog = lazy(() => import('@/components/layout/PlaylistDialog').then(module => ({ default: module.PlaylistDialog })))
const playlistTool = <K extends keyof typeof import('@/components/layout/PlaylistTools')>(name: K) => lazy(() => import('@/components/layout/PlaylistTools').then(module => ({ default: module[name] })))
const CollaboratorsDialog = playlistTool('CollaboratorsDialog')
const DedupePlaylistDialog = playlistTool('DedupePlaylistDialog')
const ExportPlaylistDialog = playlistTool('ExportPlaylistDialog')
const LibraryPlaylistFolders = playlistTool('LibraryPlaylistFolders')
const MovePlaylistDialog = playlistTool('MovePlaylistDialog')
const PlaylistCoverDialog = playlistTool('PlaylistCoverDialog')

/** A page's main query: its skeleton while loading, "Nothing here" for a 404, a retry for other failures. */
function Loaded<T>({ query, skeleton, children }: { query: UseQueryResult<T>; skeleton: ReactNode; children: (data: T) => ReactNode }) {
  return (
    <QueryState
      query={query}
      loading={skeleton}
      errorTitle="This page did not load"
      variant="page"
      renderError={error => (isNotFound(error) ? <NotFoundPage /> : <ErrorPage error={error} retrying={query.isFetching} onRetry={() => void query.refetch()} />)}
    >
      {children}
    </QueryState>
  )
}

/** `/mix/:id`: a mix made for the user, read-only, from Home's Made for you or Jump back in. */
export function MixPage() {
  const query = useMix(useParams().id ?? '')
  return <LoadedMix query={query} />
}

/** `/similar/track/:id`, `/similar/album/:id`: a song's or album's Similar songs, made on the first open of the day. */
export function SimilarMixPage({ type }: { type: MixSeed['type'] }) {
  const query = useSimilarMix(type, useParams().id ?? '')
  return <LoadedMix query={query} />
}

function LoadedMix({ query }: { query: UseQueryResult<MixDetail> }) {
  return (
    <Loaded query={query} skeleton={<CollectionSkeleton />}>
      {mix => <MixPageView key={mix.id} mix={mix} />}
    </Loaded>
  )
}

/**
 * A mix's page. One made for the user is saved with the heart, and can be made into a custom
 * mix; a custom mix is refreshed, edited, kept as a playlist or deleted from here.
 */
function MixPageView({ mix }: { mix: MixDetail }) {
  const isExternal = useIsExternal()
  const controls = usePlayerControls()
  const library = useLibrary()
  const viewer = useViewer()
  const mixes = useCustomMixMutations()
  const refreshing = useMixRefreshing(mix.id)
  const [refreshFailure, setRefreshFailure] = useState<string>()
  const [runsOpen, setRunsOpen] = useState(false)
  const playable = mix.tracks.filter(track => isPlayable(track, viewer))
  const toggleSaved = isExternal ? undefined : () => library.setSaved({ type: 'mix', id: mix.id, title: mix.name }, !mix.liked)
  // Said above the songs rather than anywhere else, until the next try.
  const refresh = () => {
    setRefreshFailure(undefined)
    return mixes.refresh.mutateAsync(mix).catch((error: unknown) => {
      setRefreshFailure(errorMessage(error))
      throw error
    })
  }
  const edit = () => library.editMix(mix)
  return (
    <>
      <MixView
        mix={mix}
        onToggleSaved={toggleSaved}
        custom={mix.custom ? { refreshing, refreshFailure, onRefresh: () => void refresh().catch(() => {}), onEdit: () => void edit() } : undefined}
        menu={mixMenuEntries({
          onEnqueue: placement => controls.enqueue(playable, placement),
          playlists: library.playlists,
          onAddToPlaylist: playlist => (playlist ? library.addToPlaylist(playlist, mix.tracks) : library.newPlaylist(mix.tracks)),
          liked: toggleSaved ? mix.liked : undefined,
          onToggleSaved: toggleSaved,
          onCustomize: isExternal ? undefined : () => library.newMix(recipeFromMix(mix)),
          custom: mix.custom
            ? {
                onRefresh: refresh,
                onEdit: async () => {
                  await edit()
                  return false
                },
                onSnapshot: () => mixes.snapshot.mutateAsync({ mix }),
                onRuns: () => setRunsOpen(true),
                onDelete: () => library.deleteMix(mix),
              }
            : undefined,
        })}
      />
      {mix.custom && runsOpen && (
        <Suspense fallback={null}>
          <MixRunsDialog
            mix={mix}
            onOpenChange={setRunsOpen}
            onRestore={run => mixes.restore.mutateAsync({ mix, runId: run.id })}
          />
        </Suspense>
      )}
    </>
  )
}

/** `/home/:section`: all the songs of a Home song row (Most played, Rediscover), from its See all. */
export function HomeSongsPage() {
  const sectionId = useParams().section ?? ''
  const home = useHome()
  const controls = usePlayerControls()
  const library = useLibrary()
  const viewer = useViewer()
  return (
    <Loaded query={home} skeleton={<CollectionSkeleton />}>
      {data => {
        const section = data.sections.find((item): item is Extract<HomeSection, { kind: 'tracks' }> => item.kind === 'tracks' && item.id === sectionId)
        // Home leaves out a row with nothing in it, so a row that emptied has no page.
        if (!section) return <NotFoundPage />
        const playable = section.tracks.filter(track => isPlayable(track, viewer))
        if (section.mix) {
          const mix: MixDetail = { ...section.mix, tracks: section.tracks }
          const toggleSaved = () => library.setSaved({ type: 'mix', id: mix.id, title: mix.name }, !mix.liked)
          return (
            <MixView
              key={mix.id}
              mix={mix}
              onToggleSaved={toggleSaved}
              menu={mixMenuEntries({
                onEnqueue: placement => controls.enqueue(playable, placement),
                playlists: library.playlists,
                onAddToPlaylist: playlist => (playlist ? library.addToPlaylist(playlist, mix.tracks) : library.newPlaylist(mix.tracks)),
                liked: mix.liked,
                onToggleSaved: toggleSaved,
                onCustomize: () => library.newMix(recipeFromMix(mix)),
              })}
            />
          )
        }
        return (
          <SongsView
            key={section.id}
            section={section}
            menu={mixMenuEntries({
              onEnqueue: placement => controls.enqueue(playable, placement),
              playlists: library.playlists,
              onAddToPlaylist: playlist => (playlist ? library.addToPlaylist(playlist, section.tracks) : library.newPlaylist(section.tracks)),
            })}
          />
        )
      }}
    </Loaded>
  )
}

export function AlbumPage() {
  const { playAlbum } = usePlayCollections()
  const id = useParams().id ?? ''
  const query = useAlbum(id)
  const summary = useCachedSummary('album', id, query.data === undefined)
  // The lead artist's discography, for other versions and "More by" under the songs; asked once the album is here.
  const leadId = query.data?.artists[0]?.id
  const artist = useArtist(leadId ?? '', { enabled: Boolean(leadId), poll: false }).data
  // Songs like the album, under its own, as on iOS: its Similar songs mix, made by the server at most
  // once a day, from an album with music that plays and not by a blocked artist (the server refuses those).
  const viewer = useViewer()
  const mixable = Boolean(query.data && !artistBlocked(query.data, viewer) && query.data.discs.some(disc => disc.tracks.some(track => isPlayable(track, viewer))))
  const similar = useSimilarMix('album', id, { enabled: mixable }).data
  return (
    <Loaded query={query} skeleton={summary ? <AlbumPreview album={summary} /> : <CollectionSkeleton />}>
      {album => (
        <AlbumView
          key={album.id}
          album={album}
          artist={artist}
          similar={mixable ? similar : undefined}
          onPlayAlbum={other => void playAlbum(other)}
          onRefresh={() => query.refetch()}
        />
      )}
    </Loaded>
  )
}

export function ArtistPage() {
  const { playAlbum } = usePlayCollections()
  const id = useParams().id ?? ''
  const query = useArtist(id)
  const summary = useCachedSummary('artist', id, query.data === undefined)
  return (
    <Loaded query={query} skeleton={summary ? <ArtistPreview artist={summary} /> : <CollectionSkeleton round />}>
      {artist => <ArtistView key={artist.id} artist={artist} onPlayAlbum={album => void playAlbum(album)} />}
    </Loaded>
  )
}

export function ArtistSongsPage() {
  const { id = '', kind: slug } = useParams()
  const external = useIsExternal()
  const kind = artistSongKinds.find(value => value === slug && (!external || value === 'top'))
  const mix = useArtistSongs(id, kind ?? 'top', Boolean(kind) && !external)
  if (!kind) return <NotFoundPage />
  return external ? <ExternalTopSongs id={id} /> : <LoadedMix query={mix} />
}

function ExternalTopSongs({ id }: { id: string }) {
  const artist = useArtist(id)
  const controls = usePlayerControls()
  const library = useLibrary()
  const viewer = useViewer()
  return (
    <Loaded query={artist} skeleton={<CollectionSkeleton />}>
      {data => (
        <SongsView
          artist={data}
          section={{ id: data.id, title: artistSongTitles.top, tracks: data.topTracks }}
          emptyMessage={artistSongEmpty.top}
          menu={mixMenuEntries({
            onEnqueue: placement => controls.enqueue(data.topTracks.filter(track => isPlayable(track, viewer)), placement),
            playlists: library.playlists,
            onAddToPlaylist: playlist => (playlist ? library.addToPlaylist(playlist, data.topTracks) : library.newPlaylist(data.topTracks)),
          })}
        />
      )}
    </Loaded>
  )
}

/** "See all" of one section of an artist page: `/artist/:id/releases/:section`. */
export function ArtistReleasesPage() {
  const { playAlbum } = usePlayCollections()
  const { id = '', section = '' } = useParams()
  const known = isArtistSectionKey(section)
  const artist = useArtist(id)
  const summary = useCachedSummary('artist', id, artist.data === undefined)
  const releases = useArtistReleases(id, known ? section : 'album', known)
  const next = useNextPage(releases)
  if (!known || isNotFound(artist.error) || isNotFound(releases.error)) return <NotFoundPage />
  if (releases.error && !releases.data) return <ErrorPage error={releases.error} retrying={releases.isFetching} onRetry={() => void releases.refetch()} />
  return (
    <ArtistReleasesView
      key={`${id}/${section}`}
      artist={artist.data ?? summary}
      artistId={id}
      section={section}
      total={artist.data?.sections?.find(candidate => candidate.key === section)?.total}
      albums={releases.data && itemsOf(releases.data)}
      onEndReached={next.onEndReached}
      moreFailure={next.moreFailure}
      onPlayAlbum={album => void playAlbum(album)}
    />
  )
}

export function PlaylistPage() {
  const id = useParams().id ?? ''
  // The playlist being deleted is not asked for again: the server's invalidation of the
  // playlists also refreshes this one, which would answer 404 while the page is still open.
  const [deleting, setDeleting] = useState<string | null>(null)
  const query = usePlaylist(id, deleting !== id)
  return (
    <Loaded query={query} skeleton={<CollectionSkeleton />}>
      {playlist => <EditablePlaylist key={playlist.id} playlist={playlist} onDeleting={on => setDeleting(on ? playlist.id : null)} />}
    </Loaded>
  )
}

function EditablePlaylist({ playlist, onDeleting }: { playlist: PlaylistDetail; onDeleting: (deleting: boolean) => void }) {
  const api = useApi()
  const external = useExternalSession()
  const isExternal = !!external
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const user = useCurrentUser()
  const [dialog, setDialog] = useState<'edit' | 'delete' | 'collaborators' | 'cover' | 'folder' | 'dedupe' | 'export' | null>(null)
  const key = queryKeys.playlist(playlist.id)
  const save = (detail: PlaylistDetail) => queryClient.setQueryData(key, detail)
  const refetch = () => queryClient.invalidateQueries({ queryKey: key })
  const change = (edit: (detail: PlaylistDetail) => PlaylistDetail) => queryClient.setQueryData<PlaylistDetail>(key, detail => detail && edit(detail))

  const update = useMutation({
    mutationFn: (patch: Parameters<typeof api.userdata.updatePlaylist>[1]) => api.userdata.updatePlaylist(playlist.id, patch),
    onSuccess: summary => {
      queryClient.setQueryData<PlaylistDetail>(key, detail => detail && { ...detail, ...summary })
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.playlists(), exact: true }),
        queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() }),
      ])
    },
  })
  const deleted = useRef(false)
  const remove = useMutation({
    mutationFn: () => api.userdata.deletePlaylist(playlist.id),
    onMutate: () => onDeleting(true),
    onError: () => onDeleting(false),
    onSuccess: () => {
      deleted.current = true
      void navigate('/library?filter=playlists', { replace: true })
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.playlists(), exact: true }),
        queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() }),
      ])
    },
  })
  // Dropped from the cache once the page has gone: removed while it shows, the page would ask for it again.
  useEffect(() => () => {
    if (deleted.current) queryClient.removeQueries({ queryKey: queryKeys.playlist(playlist.id), exact: true })
  }, [queryClient, playlist.id])
  // Moves and removals show at once; the server's answer, or a refetch after a failure, replaces them.
  // A failure is said above the songs for a few seconds, as they go back to where they were.
  const [failure, setFailure] = useState<string>()
  const failureTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(failureTimer.current), [])
  const refused = (message: string) => {
    clearTimeout(failureTimer.current)
    setFailure(message)
    failureTimer.current = setTimeout(() => setFailure(undefined), FAILURE_MS)
    return refetch()
  }
  const move = useMutation({
    mutationFn: (body: MovePlaylistItemRequest) => api.userdata.movePlaylistItem(playlist.id, body),
    onSuccess: save,
    onError: () => refused('Couldn’t move the song. Try again.'),
  })
  const pendingDrops = useRef(0)
  const dropSeq = useRef(0)
  const drop = useMutation({
    mutationFn: ({ itemId }: { itemId: string; title: string; seq: number }) => api.userdata.removePlaylistItem(playlist.id, itemId),
    onMutate: () => {
      pendingDrops.current += 1
    },
    onSuccess: (detail, { seq }) => {
      pendingDrops.current = Math.max(0, pendingDrops.current - 1)
      if (pendingDrops.current > 0) return
      if (seq === dropSeq.current) save(detail)
      else void refetch()
      if (isExternal) {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.playlists() }),
          queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() }),
        ])
      }
    },
    onError: (_error, { title }) => {
      pendingDrops.current = Math.max(0, pendingDrops.current - 1)
      return refused(`Couldn’t remove “${title}”. Try again.`)
    },
  })

  const owned = playlist.ownerId === user.id
  const extraMenu: MenuEntry[] = []
  if (isExternal) {
    if (playlist.items.length > 1 && owned) {
      extraMenu.push({ label: 'Remove duplicates…', icon: <Layers />, onSelect: () => setDialog('dedupe') })
    }
  } else if (playlist.customCover !== undefined) {
    if (owned) {
      extraMenu.push({ label: 'Collaborators…', icon: <Users />, onSelect: () => setDialog('collaborators') })
      extraMenu.push(
        { label: 'Change cover…', icon: <Image />, onSelect: () => setDialog('cover') },
        { label: 'Move to folder…', icon: <Folder />, onSelect: () => setDialog('folder') },
      )
    }
    if (playlist.items.length > 1 && (owned || playlist.collaboratorRole === 'edit')) {
      extraMenu.push({ label: 'Remove duplicates…', icon: <Layers />, onSelect: () => setDialog('dedupe') })
    }
    extraMenu.push({ label: 'Export playlist…', icon: <Download />, onSelect: () => setDialog('export') })
  }
  return (
    <>
      <PlaylistView
        playlist={playlist}
        owned={owned}
        extraMenu={extraMenu}
        onEdit={() => setDialog('edit')}
        onTogglePublic={() => update.mutateAsync({ isPublic: !playlist.isPublic })}
        onDelete={() => setDialog('delete')}
        onMove={(from, to) => {
          if (to < 0 || to >= playlist.items.length || from === to) return
          change(detail => ({ ...detail, items: moveItem(detail.items, from, to) }))
          move.mutate({
            itemId: playlist.items[from].itemId, toIndex: to,
            anchor: { itemId: playlist.items[to].itemId, side: from < to ? 'after' : 'before' },
          })
        }}
        onRemove={index => {
          const entry = playlist.items[index]
          if (!entry) return
          const { itemId, track } = entry
          change(detail => {
            const items = detail.items.filter(item => item.itemId !== itemId)
            if (items.length === detail.items.length) return detail
            return {
              ...detail,
              items,
              trackCount: Math.max(0, detail.trackCount - (detail.items.length - items.length)),
              durationMs: Math.max(0, detail.durationMs - track.durationMs),
            }
          })
          drop.mutate({ itemId, title: track.title, seq: ++dropSeq.current })
        }}
        onRemoveMany={async indexes => {
          const items = indexes.flatMap(index => (playlist.items[index] ? [playlist.items[index]] : []))
          if (!items.length) return
          const gone = new Set(items.map(item => item.itemId))
          change(detail => {
            const kept = detail.items.filter(item => !gone.has(item.itemId))
            const removed = detail.items.filter(item => gone.has(item.itemId))
            if (!removed.length) return detail
            const removedDuration = removed.reduce((sum, item) => sum + item.track.durationMs, 0)
            return {
              ...detail,
              items: kept,
              trackCount: Math.max(0, detail.trackCount - removed.length),
              durationMs: Math.max(0, detail.durationMs - removedDuration),
            }
          })
          pendingDrops.current += 1
          const seq = ++dropSeq.current
          let latest: PlaylistDetail | undefined
          try {
            // Subsonic assigns fresh item IDs after each change. Send all selected
            // occurrences in one operation against the same playlist revision.
            const removeMany = external?.api.external.removePlaylistItems
            if (removeMany) latest = await removeMany(playlist.id, [...gone])
            else {
              for (const item of items) latest = await api.userdata.removePlaylistItem(playlist.id, item.itemId)
            }
            pendingDrops.current = Math.max(0, pendingDrops.current - 1)
            if (pendingDrops.current === 0) {
              if (latest && seq === dropSeq.current) save(latest)
              else if (latest) void refetch()
              if (isExternal) {
                void queryClient.invalidateQueries({ queryKey: queryKeys.playlists() })
                void queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() })
              }
            }
          } catch {
            pendingDrops.current = Math.max(0, pendingDrops.current - 1)
            await refused(items.length === 1 ? `Couldn’t remove “${items[0].track.title}”. Try again.` : 'Couldn’t remove all the songs. Try again.')
          }
        }}
        failure={failure}
      />
      <Suspense fallback={null}>
        {dialog === 'collaborators' && <CollaboratorsDialog id={playlist.id} onClose={() => setDialog(null)} />}
        {dialog === 'cover' && <PlaylistCoverDialog playlist={playlist} onClose={() => setDialog(null)} />}
        {dialog === 'folder' && <MovePlaylistDialog playlist={playlist} onClose={() => setDialog(null)} />}
        {dialog === 'dedupe' && <DedupePlaylistDialog id={playlist.id} onClose={() => setDialog(null)} />}
        {dialog === 'export' && <ExportPlaylistDialog id={playlist.id} onClose={() => setDialog(null)} />}
        {dialog === 'edit' && <PlaylistDialog open onOpenChange={open => setDialog(open ? 'edit' : null)} playlist={playlist} onSubmit={request => update.mutateAsync(request)} />}
      </Suspense>
      <ConfirmDialog
        open={dialog === 'delete'}
        onOpenChange={open => setDialog(open ? 'delete' : null)}
        title={`Delete “${playlist.name}”?`}
        description={`${playlist.isPublic ? 'It is public, so it goes away for everyone who can see it. ' : ''}This can’t be undone. No songs are removed from your library or your other playlists.`}
        confirmLabel="Delete"
        onConfirm={() => remove.mutateAsync()}
      />
    </>
  )
}

export function LikedPage() {
  const liked = useLikedTracks()
  const controls = usePlayerControls()
  const { playLoaded } = usePlayCollections()
  const context = { type: 'liked', id: null, title: 'Liked Songs' } as const
  const { hasNextPage, onEndReached, moreFailure } = useNextPage(liked)
  const play = (index: number, options?: PlayOptions) => {
    const limit = index < COMMAND_TRACK_LIMIT ? COMMAND_TRACK_LIMIT : index + SONGS_AFTER
    return playLoaded(liked, limit, tracks => controls.playTracks(tracks, index, context, options))
  }
  return (
    <Loaded query={liked} skeleton={<CollectionSkeleton />}>
      {data => (
        <LikedView
          tracks={itemsOf(data)}
          complete={!hasNextPage}
          onEndReached={onEndReached}
          moreFailure={moreFailure}
          onPlay={(index, options) => void play(index, options)}
        />
      )}
    </Loaded>
  )
}

export function WantlistPage() {
  const enabled = useWantlistEnabled()
  const wants = useWants(enabled)
  if (!enabled) return <Navigate to="/" replace />
  return (
    <Loaded query={wants} skeleton={<WantlistView albums={undefined} tracks={undefined} />}>
      {page => (
        <WantlistView
          albums={page.items.flatMap(item => (item.type === 'album' ? [item.album] : []))}
          tracks={page.items.flatMap(item => (item.type === 'track' ? [item.track] : []))}
        />
      )}
    </Loaded>
  )
}

const filterOf = (value: string | null): SearchFilter => (searchFilters as readonly string[]).includes(value ?? '') ? value as SearchFilter : 'all'
const EXTERNAL_SEARCH_FILTERS: readonly SearchFilter[] = ['all', 'track', 'album', 'artist', 'playlist']
const EXTERNAL_LIBRARY_FILTERS: readonly LibraryFilterName[] = ['all', 'playlists', 'albums', 'artists', 'songs']

/**
 * `/search?q=…&type=…`: what is typed and the filter live in the URL, so Back returns to the
 * same results (the answers are cached) at the same place (the shell restores the scroll).
 */
export function SearchPage() {
  const isExternal = useIsExternal()
  const navigate = useNavigate()
  const library = useLibrary()
  const [params, setParams] = useSearchParams()
  const genreList = useGenres()
  // Null until known, so the page's guidance does not flash before the genres arrive; none if they did not load.
  const genres = useMemo(() => genreList.data?.items.map(genre => genre.name) ?? (genreList.isError ? [] : null), [genreList.data, genreList.isError])
  const query = params.get('q') ?? ''
  const rawFilter = filterOf(params.get('type'))
  const filter: SearchFilter = isExternal && !EXTERNAL_SEARCH_FILTERS.includes(rawFilter) ? 'all' : rawFilter
  const [typed, setTyped] = useUrlDraft(query)
  const term = typed.trim()
  const parsed = SearchFacets.safeParse(Object.fromEntries(params))
  const facets = isExternal ? {} : (parsed.success ? parsed.data : {})
  const all = useMergedSearch(typed, { active: filter === 'all', playlists: library.ownPlaylists, facets })
  const pages = useSearchPages(typed, filterKind(filter), filter === 'playlist' ? {} : facets)
  const { choose, reasonFor, recents } = useSearchChoice(term, 'page')
  const show = (q: string, next: SearchFilter, selected = facets) => {
    const nextParams = new URLSearchParams()
    if (q) nextParams.set('q', q)
    if (next !== 'all') nextParams.set('type', next)
    if (selected.quality) nextParams.set('quality', selected.quality)
    if (selected.decade) nextParams.set('decade', String(selected.decade))
    if (selected.liked) nextParams.set('liked', 'true')
    setParams(nextParams, { replace: true })
  }

  const list = useMemo<SearchList>(() => {
    const allItems = all.results?.items ?? null
    if (filter === 'all') {
      return {
        items: allItems, creditItems: all.results?.creditItems, stale: all.stale, pending: Boolean(allItems) && !all.stale && all.catalogPending,
        failed: all.failed, catalogFailed: all.catalogFailed, retry: all.retry, retrying: all.retrying,
      }
    }
    // Until the filter's own first page arrives, the mixed list's rows of that kind stand in. The
    // mixed list has no lyric snippets (its lyric matches are songs), so Lyrics waits for its page.
    const standIn = pages.items === null && all.results && !all.stale
      ? (filter === 'lyrics' || filter === 'credits'
          ? searchItemsOfKind(all.results, filter)
          : all.results.items.filter(item => item.type === filter))
      : null
    return {
      items: pages.items ?? standIn, stale: pages.items !== null && pages.stale, pending: pages.loadingMore || pages.catalogPending || (standIn !== null && pages.loading),
      failed: pages.failed, catalogFailed: pages.catalogFailed, retry: pages.retry, retrying: pages.loading,
      hasMore: pages.hasMore, loadMore: pages.loadMore, moreFailed: pages.moreFailed, moreError: pages.error,
    }
  }, [all, pages, filter])

  return (
    <SearchView
      query={typed}
      onQueryChange={q => {
        setTyped(q)
        show(q, filter)
      }}
      filter={filter}
      filters={isExternal ? EXTERNAL_SEARCH_FILTERS : undefined}
      onFilterChange={next => show(typed, next)}
      facets={isExternal ? undefined : facets}
      onFacetsChange={isExternal ? undefined : next => show(typed, filter, next)}
      list={list}
      recents={recents.list}
      onRemoveRecent={recents.remove}
      onClearRecents={recents.clear}
      genres={genres}
      onBrowseGenre={genre => void navigate(`/search/genre/${encodeURIComponent(genre)}`)}
      onChoose={choose}
      reasonFor={reasonFor}
    />
  )
}

/** The filters a genre narrows: the albums (alone or under All) and the songs on them. */
const GENRE_FILTERS: readonly LibraryFilterName[] = ['all', 'albums', 'songs']

/** A genre from Search's tiles: albums of it recommended for the user, then their own. */
export function GenrePage() {
  const { playAlbum } = usePlayCollections()
  const { genre = '' } = useParams()
  const recommended = useGenreRecommendations(genre)
  const albums = useLibraryList('albums', { sort: 'artist', genre })
  return (
    <GenreView
      key={genre}
      genre={genre}
      // A failure leaves the row out rather than holding up the user's own albums.
      recommended={recommended.isError ? [] : recommended.data}
      albums={albums.data && itemsOf(albums.data)}
      more={Boolean(albums.hasNextPage)}
      albumsFailure={albums.error && !albums.data ? { error: albums.error, retrying: albums.isFetching, onRetry: () => void albums.refetch() } : undefined}
      onPlayAlbum={album => void playAlbum(album)}
    />
  )
}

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

/** `/library`: All, unless the address names another filter. */
export function LibraryPage() {
  const isExternal = useIsExternal()
  const [params] = useSearchParams()
  const filter = params.get('filter')
  const valid = isLibraryFilter(filter) ? filter : 'all'
  return <CombinedLibrary filter={isExternal && valid === 'mixes' ? 'all' : valid} />
}

/** How many songs after the one played go into the queue with it. */
const SONGS_AFTER = 300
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
  const library = useLibrary()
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

  const showsPlaylists = filter === 'all' || filter === 'playlists'
  const showsMixes = !isExternal && (filter === 'all' || filter === 'mixes')
  const showsAlbums = filter === 'all' || filter === 'albums'
  // All is one list from the server, in the sort's order; a search of it adds the albums and artists found.
  const all = useLibraryList('items', { sort, genre }, filter === 'all')
  const albums = useLibraryList('albums', { sort, genre }, filter === 'albums')
  // The server lists artists by name whatever the order asked for.
  const artists = useLibraryList('artists', { sort: 'recent' }, filter === 'artists')
  const songs = useLibraryList('tracks', { sort, genre }, filter === 'songs')
  const playlistList = usePlaylists()
  const playlists = playlistList.data?.items
  const wantsMixes = !isExternal && (filter === 'mixes' || (filter === 'all' && searchesServer(query)))
  const daily = useDailyMixes(!isExternal && filter === 'mixes')
  const likedMixList = useLikedMixes(wantsMixes)
  const customMixList = useCustomMixes(wantsMixes)
  // The user's own mixes first, then those saved from Home or Similar songs; a mix in both shows once.
  const savedMixes = useMemo(() => {
    if (!likedMixList.data || !customMixList.data) return undefined
    const own = customMixList.data.items
    const ids = new Set(own.map(mix => mix.id))
    return [...own, ...likedMixList.data.items.filter(mix => !ids.has(mix.id))]
  }, [likedMixList.data, customMixList.data])
  // A saved suggestion stays in Made for you with its up-to-date save state. The All
  // filter and searches of the whole library continue to contain only library items.
  const madeForYou = useMemo(() => {
    if (filter !== 'mixes' || !daily.data?.length) return undefined
    const saved = new Map(savedMixes?.map(mix => [mix.id, mix]))
    return daily.data.map(mix => saved.get(mix.id) ?? mix)
      .filter(mix => matches(query, mix.name, mix.description)).map(mix => ({ kind: 'mix', mix }) as const)
  }, [filter, daily.data, savedMixes, query])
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
  const found = useLibraryMatches(searchText, filter === 'artists' ? undefined : genre)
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
    if (filter === 'all' && !searching) {
      if (listFailed) return []
      return all.data && itemsOf(all.data).filter(item => matches(query, ...itemText(item)))
    }
    if (filter === 'mixes') {
      if (mixesFailed) return []
      if (!savedMixes?.length && daily.isLoading) return undefined
      const made = new Set(madeForYou?.map(item => item.mix.id))
      return savedMixes?.filter(mix => !made.has(mix.id) && matches(query, mix.name, mix.description)).map(mix => ({ kind: 'mix', mix }) as const)
    }
    const collections: LibraryItem[] = []
    if (showsPlaylists) {
      if (!playlists && !playlistsFailed) return undefined
      collections.push(
        ...[{ kind: 'liked' } as const, ...(playlists ?? []).map(playlist => ({ kind: 'playlist', playlist }) as const)]
          .filter(item => matches(query, item.kind === 'liked' ? 'Liked Songs' : item.playlist.name, item.kind === 'liked' ? '' : item.playlist.ownerName)),
      )
    }
    if (filter === 'playlists') {
      if (selectedFolder) return collections.filter(item => item.kind === 'playlist' && item.playlist.folderId === selectedFolder.id)
      if (!query.trim()) return collections.filter(item => item.kind !== 'playlist' || !item.playlist.folderId || !folderIds.has(item.playlist.folderId))
    }
    if (showsMixes && savedMixes) {
      collections.push(
        ...savedMixes.filter(mix => matches(query, mix.name, mix.description)).map(mix => ({ kind: 'mix', mix }) as const),
      )
    }
    if (showsAlbums && !(albumsFailed && !searching)) {
      const list = searching ? matched?.albums : albums.data && itemsOf(albums.data).filter(album => matches(query, album.title, album.artistCredit))
      if (!list) return undefined
      collections.push(...list.map(album => ({ kind: 'album', album }) as const))
    }
    // All shows artists beside the rest, so a search of it finds them there too.
    if (filter === 'artists' || filter === 'all') {
      const list = searching ? matched?.artists : artists.data && itemsOf(artists.data).filter(artist => matches(query, artist.name))
      if (!list) return undefined
      collections.push(...list.map(artist => ({ kind: 'artist', artist }) as const))
    }
    return collections
  }, [filter, selectedFolder, folderIds, showsPlaylists, showsMixes, showsAlbums, albumsFailed, listFailed, mixesFailed, playlists, playlistsFailed, savedMixes, daily.isLoading, madeForYou, query, searching, matched, all.data, albums.data, artists.data])

  const tracks = useMemo(() => {
    if (filter !== 'songs') return undefined
    if (searching) return matched?.tracks
    return songs.data && itemsOf(songs.data).filter(track => matches(query, track.title, track.artistCredit, track.album?.title ?? ''))
  }, [filter, searching, matched, songs.data, query])

  const { onEndReached, loadingMore, moreFailure } = useNextPage(listed ?? undefined, searching)

  const matchedCount = !matched ? 0 : filter === 'songs' ? matched.tracks.length : filter === 'artists' ? matched.artists.length : matched.albums.length
  const count = filter === 'albums' ? listCount(albums, 'album')
    : filter === 'artists' ? listCount(artists, 'artist')
      : filter === 'songs' ? listCount(songs, 'song')
        : filter === 'mixes' && items ? plural(items.length + (madeForYou?.length ?? 0), 'mix', 'mixes')
          // Liked Songs is listed, and labeled, as a playlist, so it counts as one.
          : filter === 'playlists' && items ? plural(items.length, 'playlist') : undefined
  const api = useApi()
  const queryClient = useQueryClient()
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
      madeForYouFailure={filter === 'mixes' && daily.error && !daily.data
        ? { error: daily.error, retrying: daily.isFetching, onRetry: () => void daily.refetch() }
        : undefined}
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
      searchFailure={searchFailed ?{ error: found.error, onRetry: () => void found.refetch() } : undefined}
      count={count}
      likedCount={liked.data ? listCount(liked, 'song') : undefined}
      pending={searching && found.pending}
      stale={searching && found.stale}
      capped={searching && matchedCount >= LIBRARY_MATCH_LIMIT}
      loadingMore={loadingMore}
      moreFailure={moreFailure}
      onEndReached={onEndReached}
      canAddMusic={user.role === 'admin'}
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
    if (filter === 'albums') {
      if (listFailed && !searching) return []
      const list = searching ? matched?.albums : albums.data && itemsOf(albums.data).filter(album => matches(query, album.title, album.artistCredit))
      return list?.map(album => ({ kind: 'album', album }) as const)
    }
    const list = searching ? matched?.artists : artists.data && itemsOf(artists.data).filter(artist => matches(query, artist.name))
    return list?.map(artist => ({ kind: 'artist', artist }) as const)
  }, [filter, listFailed, searching, matched, albums.data, artists.data, query])

  const tracks = useMemo(() => {
    if (filter !== 'songs') return undefined
    if (searching) return matched?.tracks
    return songs.data && itemsOf(songs.data).filter(track => matches(query, track.title, track.artistCredit, track.album?.title ?? ''))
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
