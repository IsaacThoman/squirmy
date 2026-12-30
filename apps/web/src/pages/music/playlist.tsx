import { COMMAND_TRACK_LIMIT, queryKeys } from '@squirmy/contracts/runtime'
import type { MovePlaylistItemRequest, PlaylistDetail, PlaylistItem } from '@squirmy/contracts'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Download, Folder, Image, Layers, Users } from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { itemsOf, useLikedTracks, useNextPage, usePlaylist } from '@/api/queries'
import { useApi } from '@/api/services'
import { useExternalSession } from '@/auth/external'
import { useCurrentUser } from '@/auth/session'
import { CollectionSkeleton } from '@/components/music/Skeletons'
import { ConfirmDialog } from '@/components/ui/dialog'
import type { MenuEntry } from '@/components/ui/menu'
import { LikedView, PlaylistView } from '@/components/views/PlaylistView'
import { moveItem } from '@/lib/reorder'
import { FAILURE_MS, useLibraryCommands } from '@/player/library-context'
import { usePlayerControls, type PlayOptions } from '@/player/player-context'
import { usePlayCollections } from '@/player/use-play-collections'
import { Loaded, SONGS_AFTER } from './loaded'

const PlaylistDialog = lazy(() => import('@/components/layout/PlaylistDialog').then(module => ({ default: module.PlaylistDialog })))
const playlistTool = <K extends keyof typeof import('@/components/layout/PlaylistTools')>(name: K) => lazy(() => import('@/components/layout/PlaylistTools').then(module => ({ default: module[name] })))
const CollaboratorsDialog = playlistTool('CollaboratorsDialog')
const DedupePlaylistDialog = playlistTool('DedupePlaylistDialog')
const ExportPlaylistDialog = playlistTool('ExportPlaylistDialog')
const MovePlaylistDialog = playlistTool('MovePlaylistDialog')
const PlaylistCoverDialog = playlistTool('PlaylistCoverDialog')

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
  // Said, with Undo, once the server has removed them: until then there is nothing to put back.
  const { songsRemoved } = useLibraryCommands()
  const pendingDrops = useRef(0)
  const dropSeq = useRef(0)
  const drop = useMutation({
    mutationFn: ({ item: { itemId } }: { item: PlaylistItem; seq: number }) => api.userdata.removePlaylistItem(playlist.id, itemId),
    onMutate: () => {
      pendingDrops.current += 1
    },
    onSuccess: (detail, { item, seq }) => {
      songsRemoved(detail, [item])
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
    onError: (_error, { item }) => {
      pendingDrops.current = Math.max(0, pendingDrops.current - 1)
      return refused(`Couldn’t remove “${item.track.title}”. Try again.`)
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
          drop.mutate({ item: entry, seq: ++dropSeq.current })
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
            const removeMany = external ? external.api.external.removePlaylistItems : api.userdata.removePlaylistItems
            if (removeMany) latest = await removeMany(playlist.id, [...gone])
            else {
              for (const item of items) latest = await api.userdata.removePlaylistItem(playlist.id, item.itemId)
            }
            if (latest) songsRemoved(latest, items)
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

const likedContext = { type: 'liked', id: null, title: 'Liked Songs' } as const

export function LikedPage() {
  const liked = useLikedTracks()
  const controls = usePlayerControls()
  const { playLoaded } = usePlayCollections()
  const { hasNextPage, onEndReached, moreFailure } = useNextPage(liked)
  const play = (index: number, options?: PlayOptions) => {
    const limit = index < COMMAND_TRACK_LIMIT ? COMMAND_TRACK_LIMIT : index + SONGS_AFTER
    return playLoaded(liked, limit, tracks => controls.playTracks(tracks, index, likedContext, options))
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
