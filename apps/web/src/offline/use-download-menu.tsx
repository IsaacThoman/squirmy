import type { TrackSummary } from '@squirmy/contracts'
import { Download, DownloadCloud, Trash2 } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import type { MenuEntry, MenuItem } from '@/components/ui/menu'
import { isPlayable } from '@/lib/catalog'
import { downloadKey, type DownloadTarget } from '@/lib/offline-downloads'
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
  const progress = useSyncExternalStore(store?.subscribe ?? noopSubscribe, () => {
    const pending = store?.getProgress()
    return pending?.key === key ? pending : null
  })
  if (!downloads || downloads.error) return []

  const download: MenuItem = {
    label: 'Download for offline',
    icon: <Download />,
    disabled: !available || offline,
    done: 'Downloaded',
    detail: progress ? [progress.total ? `${progress.done} of ${progress.total} songs saved` : 'Getting songs…'] : undefined,
    onSelect: () => downloads.download(target, async () => (await load()).filter(track => isPlayable(track, viewer))),
  }
  const remove: MenuItem = {
    label: 'Remove download',
    icon: <Trash2 />,
    done: 'Download removed',
    onSelect: () => target.kind === 'track' ? downloads.store.removeTrack(target.summary) : downloads.store.remove(key),
  }
  // Keep the selected item's position while the menu is showing its own progress.
  if (count < 0) return available && downloads.canDownload ? [download] : []
  if (count === 0 && !progress) return [{ ...remove, icon: <DownloadCloud /> }]
  return downloads.canDownload && (available || !progress) ? [download, remove] : [remove]
}
