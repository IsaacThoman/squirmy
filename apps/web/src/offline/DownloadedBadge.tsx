import type { TrackSummary } from '@squirmy/contracts'
import { CircleArrowDown } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { cn } from '@/lib/utils'
import { downloadKey, type DownloadTarget } from '@/lib/offline-downloads'
import { useDownloaded, useOfflineDownloads } from './context'

const noopSubscribe = () => () => {}

export function DownloadedBadge({ target, track }: { target?: DownloadTarget; track?: TrackSummary }) {
  const downloaded = useDownloaded(track?.id, track?.album?.id)
  const store = useOfflineDownloads()?.store
  const complete = useSyncExternalStore(store?.subscribe ?? noopSubscribe, () => {
    if (!store || !target) return false
    const { groups, tracks } = store.getIndex()
    const group = groups[downloadKey(target)]
    return !!group?.keys.length && group.keys.every(key => !!tracks[key])
  })
  if (!downloaded && !complete) return null
  return (
    <span className={cn('inline-flex shrink-0 align-middle text-primary', target && 'ml-2')} role="img" aria-label="Downloaded" title="Downloaded">
      <CircleArrowDown aria-hidden className="size-4" />
    </span>
  )
}
