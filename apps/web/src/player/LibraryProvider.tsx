import { runtimeTransportUrl } from '@/lib/desktop'
import { cachedInLibrary, entityIds, heartFields, heartRollback } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { ArtistDetail, CachePinEntityType, CachePinsResponse, ChangedEntity, CreatePlaylistRequest, EntityFields, MixDetail, MixSummary, Page, PlaylistSummary, TrackSummary, User, WantItem } from '@squirmy/contracts'
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { lazy, useCallback, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { matchPath, useLocation, useNavigate } from 'react-router'
import { applyChanges, queryMayContainEntities } from '@/realtime/apply-changes'
import { ActionError, failedStep } from '@/api/errors'
import { patchEntity } from '@/api/patch'
import { mixQuery, playlistQuery, useCachePins, useCustomMixMutations, usePlaylists, useUserSettings, useWants } from '@/api/queries'
import { useApi } from '@/api/services'
import { useExternalSession } from '@/auth/external'
import { createExternalMediaFetch } from '@/auth/external-url'
import { setupStatusKey, useCachePinsEnabled, useCurrentUser, useFileDownloads, useSharingEnabled, useWantlistEnabled } from '@/auth/session'
import type { RepeatedAdd } from '@/components/layout/AlreadyInPlaylistDialog'
import { LazyDialog } from '@/components/layout/LazyDialog'
import type { ShareTarget } from '@/components/share/ShareDialog'
import type { MixBuilderTarget } from '@/components/layout/MixBuilderDialog'
import { ConfirmDialog } from '@/components/ui/dialog'
import { downloadExternalTrackFile, downloadTrackFile as fetchTrackFile } from '@/lib/file-download'
import { plural } from '@/lib/format'
import { useAfterPaint } from '@/lib/use-after-paint'
import { usePlaylistUndo } from './use-playlist-undo'
import { LibraryCommandsContext, LibraryContext, LibraryFailures, LibraryFailuresContext, type CachePinTarget, type LibraryActions, type LibraryCommands, type LibraryTarget, type WantTarget } from './library-context'

// Rarely opened modal dialogs: loaded on first open and kept mounted so closing animations stay intact.
const AlreadyInPlaylistDialog = lazy(() => import('@/components/layout/AlreadyInPlaylistDialog').then(module => ({ default: module.AlreadyInPlaylistDialog })))
const PlaylistDialog = lazy(() => import('@/components/layout/PlaylistDialog').then(module => ({ default: module.PlaylistDialog })))
const ShareDialog = lazy(() => import('@/components/share/ShareDialog').then(module => ({ default: module.ShareDialog })))
const MixBuilderDialog = lazy(() => import('@/components/layout/MixBuilderDialog').then(module => ({ default: module.MixBuilderDialog })))

/** Sets fields of one entity in every cached answer that can hold it. */
function patchCache(client: QueryClient, entity: ChangedEntity, id: string, patch: Record<string, unknown>) {
  const entities = new Set<ChangedEntity>([entity])
  for (const query of client.getQueryCache().getAll()) {
    const data = query.state.data
    if (data === undefined || !queryMayContainEntities(query.queryKey, entities)) continue
    const patched = patchEntity(data, id, patch)
    if (patched !== data) client.setQueryData(query.queryKey, patched, { updatedAt: query.state.dataUpdatedAt })
  }
}

/**
 * Drops reads of the entity already on their way, before it is patched optimistically: an album
 * page re-reads itself while its songs arrive, and an answer sent before the save would land
 * after the patch and put the old heart back until the next refetch. They are cancelled without
 * reverting, so what they held stays and the patch lands on it; the save's changes and
 * invalidations bring the server's answer after.
 */
function dropReadsOf(client: QueryClient, entity: ChangedEntity, id: string, fields: Record<string, unknown>) {
  const entities = new Set<ChangedEntity>([entity])
  void client.cancelQueries({
    predicate: query => (
      query.state.fetchStatus === 'fetching'
      && query.state.data !== undefined
      && queryMayContainEntities(query.queryKey, entities)
      && entityIds(query.state.data).has(id)
      && patchEntity(query.state.data, id, fields) !== query.state.data
    ),
  }, { revert: false })
}

/** Yields cached answers that can contain `entity`, so `cachedInLibrary` stops on the first match without indexing unrelated lists. */
function* answersForEntity(client: QueryClient, entity: ChangedEntity): Iterable<unknown> {
  const entities = new Set<ChangedEntity>([entity])
  for (const query of client.getQueryCache().getAll()) {
    if (query.state.data !== undefined && queryMayContainEntities(query.queryKey, entities)) yield query.state.data
  }
}

const wantedId = (target: WantTarget) => (target.type === 'album' ? target.album.id : target.track.id)
const wantedTitle = (target: WantTarget) => (target.type === 'album' ? target.album.title : target.track.title)
function playlistTracks(tracks: TrackSummary[]) {
  if (tracks.length > 1000) throw new ActionError('Add up to 1,000 songs at a time. Select fewer songs and try again.')
  return tracks.map(track => ({ trackId: track.id, albumId: track.album?.id ?? null }))
}

/** A promise whose rejection nobody has to handle: fire-and-forget callers leave failures to the control. */
const handled = <T,>(promise: Promise<T>): Promise<T> => {
  promise.catch(() => {})
  return promise
}

/** Whether a retried form asks for other details than the try that made the playlist did. */
const otherDetails = (before: CreatePlaylistRequest, request: CreatePlaylistRequest) =>
  request.name !== before.name || (request.description ?? null) !== (before.description ?? null) || (request.isPublic ?? false) !== (before.isPublic ?? false)

const songs = (tracks: TrackSummary[]) => (tracks.length === 1 ? tracks[0].title : plural(tracks.length, 'song'))

/**
 * The library (the heart), wants and playlists against the API. Saves and wants are optimistic:
 * every cached answer that shows the entity changes at once, and goes back if the server says
 * no. The server's invalidations then bring the lists that gained or lost it.
 */
export function LibraryProvider({ children }: { children: ReactNode }) {
  const api = useApi()
  const external = useExternalSession()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const user = useCurrentUser()
  const wantlistEnabled = useWantlistEnabled()
  const sharingEnabled = useSharingEnabled()
  const cachePinsEnabled = useCachePinsEnabled()
  const fileDownloads = useFileDownloads()
  const canDownloadFiles = fileDownloads === 'all' || (fileDownloads === 'admins' && user.role === 'admin')
  const [sharing, setSharing] = useState<ShareTarget | null>(null)
  const afterPaint = useAfterPaint()
  const wants = useWants(query => wantlistEnabled && afterPaint && query.state.status !== 'error', { retryOnMount: false }).data
  const cachePins = useCachePins(cachePinsEnabled && afterPaint).data
  const allPlaylists = usePlaylists().data
  const userShowRatings = useUserSettings().data?.showRatings ?? false
  const showRatings = userShowRatings && (!external || !!external.api.external.userdata.rate)
  const plex = external?.account.kind === 'plex'
  const canBlock = external === null
  const [draft, setDraft] = useState<{ tracks: TrackSummary[] } | null>(null)
  const [mixDraft, setMixDraft] = useState<MixBuilderTarget | null>(null)
  const [deleting, setDeleting] = useState<Pick<MixSummary, 'id' | 'name'> | null>(null)
  const mixes = useCustomMixMutations()
  const [repeatedAdd, setRepeatedAdd] = useState<RepeatedAdd | null>(null)
  const [failures] = useState(() => new LibraryFailures())
  const announced = useSyncExternalStore(failures.subscribe, failures.latest)
  const heart = (target: LibraryTarget, fields: EntityFields) =>
    applyChanges(queryClient, [{ kind: 'patch', entity: target.type, id: target.id, fields }])
  const refreshSaved = () => {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.likes() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.library() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.home() }),
    ])
  }

  // The heart. A saved track or artist is in the library at once; after a removal only the server
  // knows whether it still is (on the collection, on a saved album). It shows here as the same
  // `patch` change the server then sends every device of the user, with the values it holds, and
  // the lists that gain or lose it (the library's, Liked Songs, Home) follow the server's
  // invalidation, so nothing is fetched twice and no page or search is fetched at all.
  const save = useMutation({
    mutationFn: ({ target, saved }: { target: LibraryTarget; saved: boolean }) =>
      (saved ? api.userdata.like(target.type, target.id) : api.userdata.unlike(target.type, target.id)),
    onMutate: ({ target, saved }) => {
      const fields = heartFields(target.type, saved)
      // What a refusal puts back: only saving a track or artist sets `inLibrary` optimistically.
      const inLibrary = saved && (target.type === 'track' || target.type === 'artist')
        ? cachedInLibrary(answersForEntity(queryClient, target.type), target.id)
        : undefined
      dropReadsOf(queryClient, target.type, target.id, fields)
      heart(target, fields)
      failures.clear(`save:${target.id}`)
      return { inLibrary }
    },
    // The heart goes back and says so beside itself; nothing floats over the page.
    onError: (_error, { target, saved }, context) => {
      heart(target, heartRollback(target.type, saved, context?.inLibrary))
      failures.fail(
        `save:${target.id}`,
        saved ? 'Couldn’t save. Try again.' : 'Couldn’t remove. Try again.',
        saved ? `Couldn’t save “${target.title}” to your library. Try again.` : `Couldn’t remove “${target.title}” from your library. Try again.`,
      )
    },
    onSuccess: (_result, { target, saved }) => {
      if (!external) return
      // Plex uses the same user rating for a heart and for the star menu.
      if (plex && target.type === 'track') heart(target, { rating: saved ? 5 : null })
      refreshSaved()
    },
  })

  const want = useMutation({
    mutationFn: ({ target, wanted }: { target: WantTarget; wanted: boolean }) =>
      (wanted ? api.userdata.want(target.type, wantedId(target)) : api.userdata.unwant(target.type, wantedId(target))),
    onMutate: ({ target, wanted }) => {
      const id = wantedId(target)
      failures.clear(`want:${id}`)
      patchCache(queryClient, target.type, id, { wanted })
      const item: WantItem = target.type === 'album'
        ? { type: 'album', album: target.album, wantedAt: new Date().toISOString(), fulfilledAt: null }
        : { type: 'track', track: target.track, wantedAt: new Date().toISOString(), fulfilledAt: null }
      queryClient.setQueryData<Page<WantItem>>(queryKeys.wants(), page => page && {
        ...page,
        items: [...(wanted ? [item] : []), ...page.items.filter(existing => (existing.type === 'album' ? existing.album.id : existing.track.id) !== id)],
      })
    },
    onError: (_error, { target, wanted }) => {
      patchCache(queryClient, target.type, wantedId(target), { wanted: !wanted })
      failures.fail(
        `want:${wantedId(target)}`,
        wanted ? 'Couldn’t add to your Wantlist. Try again.' : 'Couldn’t remove from your Wantlist. Try again.',
        wanted ? `Couldn’t add “${wantedTitle(target)}” to your Wantlist. Try again.` : `Couldn’t remove “${wantedTitle(target)}” from your Wantlist. Try again.`,
      )
      return queryClient.invalidateQueries({ queryKey: queryKeys.wants() })
    },
  })

  const { added: songsAdded, removed: songsRemoved } = usePlaylistUndo()
  const add = useMutation({
    mutationFn: ({ playlist, tracks, skipDuplicates }: { playlist: Pick<PlaylistSummary, 'id' | 'name'>; tracks: TrackSummary[]; skipDuplicates?: boolean; announced?: boolean }) =>
      api.userdata.addPlaylistItems(playlist.id, { tracks: playlistTracks(tracks), skipDuplicates }),
    // The place that added them says it did, or that it did not (the menu entry, the sidebar row,
    // the dialog); the status line keeps it a while longer, with Undo.
    onSuccess: ({ addedItemIds, ...detail }, { tracks, announced }) => {
      queryClient.setQueryData(queryKeys.playlist(detail.id), detail)
      songsAdded({ ...detail, addedItemIds }, tracks.length, announced)
      if (external) {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.playlists() }),
          queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() }),
        ])
      }
    },
  })

  // The playlist the open New playlist dialog has made. When its songs fail to go in, the dialog
  // stays open to try again, and the retry adds them to this one (with any details changed since)
  // rather than making a second, as the iOS app does.
  const made = useRef<{ playlist: PlaylistSummary; request: CreatePlaylistRequest } | null>(null)
  const create = useMutation({
    mutationFn: async ({ request, tracks }: { request: CreatePlaylistRequest; tracks: TrackSummary[] }) => {
      const items = playlistTracks(tracks)
      const retry = made.current !== null
      let playlist = made.current?.playlist ?? await api.userdata.createPlaylist(request)
      if (made.current && otherDetails(made.current.request, request)) playlist = await api.userdata.updatePlaylist(playlist.id, request)
      made.current = { playlist, request }
      if (!tracks.length) return playlist
      try {
        // A retry leaves out songs that went in on a try whose answer never came back.
        await api.userdata.addPlaylistItems(playlist.id, { tracks: items, skipDuplicates: retry || undefined })
      } catch (error) {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.playlists() }),
          queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() }),
        ])
        throw failedStep(error, `Made “${playlist.name}”, but couldn’t add ${tracks.length === 1 ? `“${tracks[0].title}”` : songs(tracks)}. Try again.`)
      }
      return playlist
    },
    // With songs, the new playlist in the sidebar says it is made; an empty one opens to be filled.
    onSuccess: async (playlist, { tracks }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.playlists() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() }),
      ])
      if (!tracks.length) void navigate(`/playlist/${playlist.id}`)
    },
  })
  // Stars show at once, as the heart does, and go back when the server refuses; the menu entry that set them says why.
  const rate = useMutation({
    mutationFn: ({ track, rating }: { track: TrackSummary; rating: number }) => api.userdata.rate('track', track.id, rating),
    onMutate: ({ track, rating }) => applyChanges(queryClient, [{ kind: 'patch', entity: 'track', id: track.id, fields: { rating: rating || null } }]),
    onError: (_error, { track }) => applyChanges(queryClient, [{ kind: 'patch', entity: 'track', id: track.id, fields: { rating: track.rating ?? null } }]),
    onSuccess: (_result, { track, rating }) => {
      if (!plex) return
      applyChanges(queryClient, [{ kind: 'patch', entity: 'track', id: track.id, fields: { liked: rating >= 4 } }])
      refreshSaved()
    },
  })
  const { mutateAsync: setRating } = rate
  const block = useMutation({
    mutationFn: ({ artist, blocked }: { artist: { id: string; name: string }; blocked: boolean }) =>
      (blocked ? api.userdata.blockArtist(artist.id) : api.userdata.unblockArtist(artist.id)),
    onMutate: ({ artist, blocked }) => {
      const previousMe = queryClient.getQueryData<User>(queryKeys.me())
      const previousArtist = queryClient.getQueryData<ArtistDetail>(queryKeys.artist(artist.id))
      queryClient.setQueryData<User>(queryKeys.me(), current => {
        if (!current) return current
        const next = blocked
          ? [artist.id, ...(current.blockedArtistIds ?? []).filter(id => id !== artist.id)]
          : (current.blockedArtistIds ?? []).filter(id => id !== artist.id)
        return { ...current, blockedArtistIds: next }
      })
      queryClient.setQueryData<ArtistDetail>(queryKeys.artist(artist.id), current => current && {
        ...current,
        blocked,
      })
      return { previousMe, previousArtist }
    },
    onError: (_error, { artist }, context) => {
      if (context?.previousMe) queryClient.setQueryData(queryKeys.me(), context.previousMe)
      if (context?.previousArtist) queryClient.setQueryData(queryKeys.artist(artist.id), context.previousArtist)
    },
    onSettled: (_data, _error, { artist }) => Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.me(), exact: true }),
      queryClient.invalidateQueries({ queryKey: queryKeys.blockedArtists() }),
      queryClient.invalidateQueries({ queryKey: queryKeys.artist(artist.id) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.home() }),
    ]),
  })
  const { mutateAsync: setArtistBlocked } = block
  // A blocked song grays where it shows, as the server's `patch` change then does on every device.
  const blockTrack = useMutation({
    mutationFn: ({ track, blocked }: { track: { id: string; title: string }; blocked: boolean }) =>
      (blocked ? api.userdata.blockTrack(track.id) : api.userdata.unblockTrack(track.id)),
    onMutate: ({ track, blocked }) => {
      dropReadsOf(queryClient, 'track', track.id, { blocked })
      applyChanges(queryClient, [{ kind: 'patch', entity: 'track', id: track.id, fields: { blocked } }])
    },
    onError: (_error, { track, blocked }) => applyChanges(queryClient, [{ kind: 'patch', entity: 'track', id: track.id, fields: { blocked: !blocked } }]),
    // Mix pictures leave blocked songs out.
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.home() }),
  })
  const { mutateAsync: setTrackBlocked } = blockTrack
  // A summary from a card has no recipe: the mix is loaded (from the cache when it was opened) first.
  const editMix = useCallback(async (mix: MixSummary) => {
    const detail: MixDetail = 'config' in mix && mix.config ? mix as MixDetail : await queryClient.fetchQuery(mixQuery(api, mix.id))
    setMixDraft({ kind: 'edit', mix: detail })
  }, [api, queryClient])
  // Its page, when open, goes back to the mixes before the mix is gone, so it never says "Nothing here".
  const deleteMix = useCallback(async (mix: Pick<MixSummary, 'id' | 'name'>, pathname = window.location.pathname) => {
    await mixes.remove.mutateAsync(mix, {
      onSuccess: () => {
        if (matchPath('/mix/:id', pathname)?.params.id === mix.id) void navigate('/library?filter=mixes', { replace: true })
        // Dropped once its page has gone, rather than asked for again: it is gone.
        queryClient.removeQueries({ queryKey: queryKeys.mix(mix.id) })
      },
    })
  }, [mixes.remove, navigate, queryClient])
  const openDraft = useCallback((tracks: TrackSummary[]) => {
    made.current = null
    setDraft({ tracks })
  }, [])

  const cachePin = useMutation({
    mutationFn: ({ target, pinned }: { target: CachePinTarget; pinned: boolean }) =>
      (pinned ? api.userdata.pinCache(target.type, target.id) : api.userdata.unpinCache(target.type, target.id)),
    onMutate: ({ target, pinned }) => {
      const previous = queryClient.getQueryData<CachePinsResponse>(queryKeys.cachePins())
      const field = target.type === 'album' ? 'albumIds' : target.type === 'track' ? 'trackIds' : 'playlistIds'
      queryClient.setQueryData<CachePinsResponse>(queryKeys.cachePins(), current => {
        const base: CachePinsResponse = current ?? { albumIds: [], trackIds: [], playlistIds: [] }
        const without = base[field].filter(id => id !== target.id)
        return { ...base, [field]: pinned ? [target.id, ...without] : without }
      })
      return { previous }
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.cachePins(), context.previous)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.cachePins() }),
  })
  const { mutateAsync: setCachePinned } = cachePin
  const cachePinnedSets = useMemo(() => ({
    album: new Set(cachePins?.albumIds ?? []),
    track: new Set(cachePins?.trackIds ?? []),
    playlist: new Set(cachePins?.playlistIds ?? []),
  }), [cachePins])
  const isCachePinned = useCallback((type: CachePinEntityType, id: string) => cachePinnedSets[type].has(id), [cachePinnedSets])

  const wantedIds = useMemo(() => new Set(wants?.items.map(item => (item.type === 'album' ? item.album.id : item.track.id))), [wants])
  const ownPlaylists = useMemo(() => allPlaylists?.items.filter(playlist => playlist.ownerId === user.id) ?? [], [allPlaylists, user.id])
  const playlists = useMemo(() => allPlaylists?.items.filter(playlist => (playlist.ownerId === user.id || playlist.collaboratorRole)) ?? [], [allPlaylists, user.id])
  const { mutateAsync: setSaved } = save
  const { mutateAsync: setWanted } = want
  const { mutateAsync: addTo } = add

  // Songs the playlist has already are asked about first. Its cached copy is current enough:
  // the server's invalidations refresh it whenever it changes elsewhere. When what it holds
  // cannot be read, nothing is added: the place that asked says it did not work, to try again,
  // rather than adding songs it may have already without asking.
  const addToPlaylist = useCallback(async (playlist: Pick<PlaylistSummary, 'id' | 'name'>, tracks: TrackSummary[]) => {
    if (!tracks.length) return true
    const detail = await queryClient.fetchQuery({ ...playlistQuery(api, playlist.id), staleTime: 60_000 }).catch((error: unknown) => {
      throw failedStep(error, 'Couldn’t check for songs it has already. Try again.')
    })
    const there = new Set(detail.items.map(item => item.track.id))
    const repeated = tracks.filter(track => there.has(track.id))
    if (repeated.length) {
      setRepeatedAdd({ playlist, tracks, repeated })
      return false
    }
    await addTo({ playlist, tracks, announced: true })
    return true
  }, [api, queryClient, addTo])

  const downloadTrackFile = useCallback(async (track: TrackSummary) => {
    try {
      if (external) {
        await downloadExternalTrackFile(external.api, track, createExternalMediaFetch(runtimeTransportUrl() || external.baseUrl))
      } else {
        await fetchTrackFile(track)
      }
    } catch (error) {
      if (!external) void queryClient.invalidateQueries({ queryKey: setupStatusKey })
      throw error
    }
  }, [external, queryClient])

  const commands = useMemo<LibraryCommands>(() => ({
    setCachePinned: (target, pinned) => handled(setCachePinned({ target, pinned }).then(() => {})),
    setSaved: (target, saved) => handled(setSaved({ target, saved }).then(() => {})),
    setWanted: (target, wanted) => handled(setWanted({ target, wanted }).then(() => {})),
    addToPlaylist: (playlist, tracks) => handled(addToPlaylist(playlist, tracks)),
    newPlaylist: (tracks = []) => openDraft(tracks),
    songsRemoved,
    share: setSharing,
    downloadTrackFile: track => handled(downloadTrackFile(track)),
    newMix: initial => setMixDraft({ kind: 'create', initial }),
    editMix: mix => handled(editMix(mix)),
    deleteMix: setDeleting,
    setRating: (track, rating) => handled(setRating({ track, rating }).then(() => {})),
    setArtistBlocked: (artist, blocked) => handled(setArtistBlocked({ artist, blocked }).then(() => {})),
    setTrackBlocked: (track, blocked) => handled(setTrackBlocked({ track, blocked }).then(() => {})),
  }), [setCachePinned, setSaved, setWanted, addToPlaylist, openDraft, songsRemoved, downloadTrackFile, editMix, setRating, setArtistBlocked, setTrackBlocked])

  const actions = useMemo<LibraryActions>(() => ({
    ...commands,
    wantlistEnabled,
    isWanted: (id, fromServer = false) => fromServer || wantedIds.has(id),
    cachePinsEnabled,
    isCachePinned,
    playlists,
    ownPlaylists,
    sharingEnabled,
    canDownloadFiles,
    showRatings,
    canBlock,
  }), [commands, wantlistEnabled, wantedIds, cachePinsEnabled, isCachePinned, playlists, ownPlaylists, sharingEnabled, canDownloadFiles, showRatings, canBlock])

  return (
    <LibraryCommandsContext value={commands}>
      <LibraryContext value={actions}>
        <LibraryFailuresContext value={failures}>
          {children}
          {/* The heart that was refused says so beside itself; this tells screen readers which item it was. */}
          <p role="status" className="sr-only">{announced}</p>
        </LibraryFailuresContext>
        <LazyDialog open={repeatedAdd !== null} onClose={() => setRepeatedAdd(null)} title="Add to playlist">
          <AlreadyInPlaylistDialog
            add={repeatedAdd}
            onOpenChange={open => { if (!open) setRepeatedAdd(null) }}
            onAddAnyway={() => addTo({ playlist: repeatedAdd!.playlist, tracks: repeatedAdd!.tracks })}
            onSkip={async () => {
              const fresh = repeatedAdd!.tracks.filter(track => !repeatedAdd!.repeated.includes(track))
              // The server leaves out anything added meanwhile, too.
              if (fresh.length) await addTo({ playlist: repeatedAdd!.playlist, tracks: fresh, skipDuplicates: true })
            }}
          />
        </LazyDialog>
        <LazyDialog open={draft !== null} onClose={() => setDraft(null)} title="New playlist">
          <PlaylistDialog
            open={draft !== null}
            onOpenChange={open => { if (!open) setDraft(null) }}
            description={draft?.tracks.length ? `It starts with ${songs(draft.tracks)}.` : undefined}
            onSubmit={request => create.mutateAsync({ request, tracks: draft?.tracks ?? [] })}
          />
        </LazyDialog>
        <LazyDialog open={sharing !== null} onClose={() => setSharing(null)} title="Share">
          <ShareDialog
            target={sharing}
            onOpenChange={open => { if (!open) setSharing(null) }}
            onCreate={async request => {
              const link = await api.share.create(request)
              // The server tells this user's other screens; this one need not wait for it.
              void queryClient.invalidateQueries({ queryKey: queryKeys.shares() })
              return link
            }}
          />
        </LazyDialog>
        <LazyDialog open={mixDraft !== null} onClose={() => setMixDraft(null)} title={mixDraft?.kind === 'edit' ? 'Edit mix' : 'New mix'}>
          <MixBuilderDialog
            target={mixDraft}
            onOpenChange={open => { if (!open) setMixDraft(null) }}
            showRatings={showRatings}
            onCreate={async request => {
              const mix = await mixes.create.mutateAsync(request)
              void navigate(`/mix/${mix.id}`)
            }}
            onUpdate={(id, request) => mixes.update.mutateAsync({ id, request })}
          />
        </LazyDialog>
        {deleting && <DeleteMixConfirm mix={deleting} onClose={() => setDeleting(null)} onConfirm={deleteMix} />}
      </LibraryContext>
    </LibraryCommandsContext>
  )
}

/** Mounted only while confirming a mix deletion, keeping `useLocation` out of `LibraryProvider`. */
function DeleteMixConfirm({ mix, onClose, onConfirm }: {
  mix: Pick<MixSummary, 'id' | 'name'>
  onClose: () => void
  onConfirm: (mix: Pick<MixSummary, 'id' | 'name'>, pathname: string) => Promise<void>
}) {
  const { pathname } = useLocation()
  return (
    <ConfirmDialog
      open
      onOpenChange={open => { if (!open) onClose() }}
      title={`Delete “${mix.name}”?`}
      description="Playlists you saved from it stay."
      confirmLabel="Delete mix"
      onConfirm={() => onConfirm(mix, pathname)}
    />
  )
}
