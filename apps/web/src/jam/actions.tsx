import { COMMAND_TRACK_LIMIT } from '@squirmy/contracts/runtime'
import type { ArtistSectionKey, TrackSummary } from '@squirmy/contracts'
import { ArrowDownToLine, ArrowUpToLine, Disc3, ListEnd, ListPlus, ListStart, Mic2, Play, Trash2 } from 'lucide-react'
import { librarySaveEntry } from '@/components/music/library-save-entry'
import type { MenuEntry } from '@/components/ui/menu'
import { isPlayable } from '@/lib/catalog'
import type { QueueItem } from '@/player/player-context'
import { guestViewer, type JamRemote } from './remote'

export type Destination =
  | { kind: 'album'; id: string }
  | { kind: 'artist'; id: string }
  | { kind: 'playlist'; id: string }
  | { kind: 'mix'; id: string }
  | { kind: 'liked' }
  | { kind: 'releases'; id: string; name: string; section: ArtistSectionKey }

export type HostLibrary = {
  host: string
  read: Omit<JamRemote['api']['library'], 'edit'>
  edit?: {
    change: JamRemote['editLibrary']
    save: JamRemote['setSaved']
    addToPlaylist: (tracks: TrackSummary[]) => void
  }
}

export type MusicActions = {
  controls: JamRemote['controls']
  open: (page: Destination) => void
  library?: HostLibrary
}

export type LoadSongs = (limit: number) => Promise<TrackSummary[]>

export function playlistAction({ library }: MusicActions, tracks: TrackSummary[], load?: LoadSongs): MenuEntry[] {
  const edit = library?.edit
  if (!edit || tracks.length === 0 || tracks.length > 1000) return []
  return [{ label: 'Add to playlist…', icon: <ListPlus />, onSelect: () => load ? load(1000).then(edit.addToPlaylist) : edit.addToPlaylist(tracks) }]
}

export function queueActions({ controls }: MusicActions, tracks: TrackSummary[], load?: LoadSongs): MenuEntry[] {
  const disabled = !tracks.some(track => isPlayable(track, guestViewer))
  const enqueue = (where: 'next' | 'last') => load
    ? load(COMMAND_TRACK_LIMIT).then(all => controls.enqueue(all, where))
    : controls.enqueue(tracks, where)
  return [
    { label: 'Play next', icon: <ListStart />, disabled, onSelect: () => enqueue('next') },
    { label: 'Add to queue', icon: <ListEnd />, disabled, onSelect: () => enqueue('last') },
  ]
}

export function songMenu(actions: MusicActions, track: TrackSummary, play?: () => void, items = queueActions(actions, [track])) {
  const { album, artists } = track
  const entries: MenuEntry[] = [{ kind: 'header', label: track.title, detail: track.artistCredit }]
  if (play) entries.push({ label: 'Play now', icon: <Play />, disabled: !isPlayable(track, guestViewer), onSelect: play })
  entries.push(...items)
  const edit = actions.library?.edit
  if (edit) entries.push(
    { kind: 'separator' },
    librarySaveEntry(track, () => edit.save({ type: 'track', id: track.id, title: track.title }, !track.liked)),
    ...playlistAction(actions, [track]),
  )
  if (album || artists.length) entries.push({ kind: 'separator' })
  if (album) entries.push({ label: 'Go to album', icon: <Disc3 />, onSelect: () => actions.open({ kind: 'album', id: album.id }) })
  const choices = artists.map(({ id, name }) => ({ label: name, onSelect: () => actions.open({ kind: 'artist', id }) }))
  if (choices.length === 1) entries.push({ label: 'Go to artist', icon: <Mic2 />, onSelect: choices[0]!.onSelect })
  else if (choices.length) entries.push({ kind: 'submenu', label: 'Go to artist', icon: <Mic2 />, items: choices })
  return entries
}

/** Existing queue entries move by id so a guest never duplicates a song by moving it. */
export function queueMenu(actions: MusicActions, { entry, track }: QueueItem, manualLength: number, queued?: { index: number; count: number }, joins?: boolean) {
  if (!queued && !joins) return songMenu(actions, track)
  const { controls } = actions
  const items: MenuEntry[] = queued
    ? [
      { label: 'Move to top', icon: <ArrowUpToLine />, disabled: queued.index === 0, onSelect: () => controls.moveEntry(entry.id, 0) },
      { label: 'Move to bottom', icon: <ArrowDownToLine />, disabled: queued.index === queued.count - 1, onSelect: () => controls.moveEntry(entry.id, queued.count - 1) },
    ]
    : [
      { label: 'Play next', icon: <ListStart />, onSelect: () => controls.moveEntry(entry.id, 0, 'manual') },
      { label: 'Add to queue', icon: <ListEnd />, onSelect: () => controls.moveEntry(entry.id, manualLength, 'manual') },
    ]
  items.push({ label: 'Remove from queue', icon: <Trash2 />, onSelect: () => controls.removeEntry(entry.id) })
  return songMenu(actions, track, entry.state === 'failed' ? undefined : () => controls.playEntry(entry.id), items)
}
