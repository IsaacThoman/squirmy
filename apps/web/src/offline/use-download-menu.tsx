import type { TrackSummary } from '@squirmy/contracts'
import { Download, DownloadCloud, Trash2 } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import type { MenuEntry, MenuItem } from '@/components/ui/menu'
import { isPlayable } from '@/lib/catalog'
import { ActionError } from '@/api/errors'
import { plural } from '@/lib/format'
import { downloadKey, savedSongs, type DownloadTarget } from '@/lib/offline-downloads'
import { useViewer } from '@/player/on-demand-context'
import { useOffline, useOfflineDownloads } from './context'

const noopSubscribe = () => () => {}

export function useDownloadMenu(target: DownloadTarget, load: () => TrackSummary[] | Promise<TrackSummary[]>, available: boolean): MenuEntry[] {
  const viewer = useViewer()
  const downloads = useOfflineDownloads()
  const offline = useOffline()
  const key = downloadKey(target)
  const store = downloads?.store
  const count = useSyncExternalStore(store?.subscribe ?? noopSubscribe, () => {
    const index = store?.getIndex()
    const group = index?.groups[key]
    if (!group) return target.kind === 'track' && index?.tracks[key.slice('track:'.length)] ? 0 : -1
    return group.keys.filter(track => !index?.tracks[track]).length
  })
  /** "5 of 17 songs saved" while some of a saved album or playlist is not on this device, else null. */
  const partial = () => {
    const index = store?.getIndex()
    const group = index?.groups[key]
    if (!index || !group) return null
    const { saved, total } = savedSongs(index, group)
    return saved === total ? null : `${saved} of ${plural(total, 'song')} saved`
  }
  const short = useSyncExternalStore(store?.subscribe ?? noopSubscribe, partial)
  const progress = useSyncExternalStore(store?.subscribe ?? noopSubscribe, () => {
    const pending = store?.getProgress()
    return pending?.key === key ? pending : null
  })
  if (!downloads || downloads.error) return []

  const download: MenuItem = {
    label: 'Download for offline',
    icon: <Download />,
    disabled: !available || offline,
    done: () => partial() ?? 'Downloaded',
    detail: progress ? [progress.total ? `${progress.done} of ${plural(progress.songs, 'song')} saved` : 'Getting songs…'] : short ? [short] : undefined,
    onSelect: () => downloads.download(target, async () => {
      const tracks = await load()
      const playable = tracks.filter(track => isPlayable(track, viewer))
      if (tracks.length && !tracks.some(track => track.availability === 'server')) {
        throw new ActionError(tracks.length === 1 ? 'Not saved. This song isn’t on the server.' : `0 of ${tracks.length} songs saved. None are on the server.`)
      }
      return playable
    }),
  }
  const remove: MenuItem = {
    label: 'Remove download',
    icon: <Trash2 />,
    done: 'Download removed',
    onSelect: () => target.kind === 'track' ? downloads.store.removeTrack(target.summary) : downloads.store.remove(key),
  }
  // Keep the selected item's position while the menu is showing its own progress.
  if (count < 0) return available && downloads.canDownload ? [download] : []
  // Songs the server has gained since can still be saved, so a partial one offers both.
  if (count === 0 && !short && !progress) return [{ ...remove, icon: <DownloadCloud /> }]
  return downloads.canDownload && (available || !progress) ? [download, remove] : [remove]
}
