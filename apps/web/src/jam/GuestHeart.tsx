import type { LikeEntityType } from '@squirmy/contracts'
import { Heart } from 'lucide-react'
import { useEffect } from 'react'
import { SaveHeart } from '@/components/music/LibrarySave'
import type { QueueItem } from '@/player/player-context'
import type { HostLibrary } from './actions'
import type { JamRemote } from './remote'

export function QueueHeart({ remote, version, item: { entry, track }, library }: {
  remote: JamRemote; version?: number; item: QueueItem; library?: HostLibrary
}) {
  useEffect(() => remote.refreshHeart(entry), [entry, remote, version])
  return <GuestHeart library={library} type="track" item={track} />
}

/** A saved heart remains visible when the host turns editing off. */
export function GuestHeart({ library, type, item, className }: {
  library?: HostLibrary; type: LikeEntityType; item: { id: string; liked?: boolean; title?: string; name?: string }; className?: string
}) {
  if (!library) return null
  const { host, edit } = library
  const title = item.title ?? item.name ?? ''
  if (!edit) return item.liked
    ? <span className="grid size-9 shrink-0 place-items-center text-primary" aria-label={`${title} saved in ${host}’s library`} role="img"><Heart aria-hidden className="size-[18px]" fill="currentColor" /></span>
    : null
  return (
    <SaveHeart
      id={item.id} liked={Boolean(item.liked)} title={title}
      aria-description={`Changes ${host}’s library`}
      className={className ?? 'pointer-coarse:size-11'}
      onToggle={() => void edit.save({ type, id: item.id, title }, !item.liked).catch(() => {})}
    />
  )
}
