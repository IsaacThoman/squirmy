import type { TrackSummary } from '@squirmy/contracts'
import { createContext, type ReactNode } from 'react'
import type { MenuEntry } from '@/components/ui/menu'
import type { PlayerControls, QueueItem } from '@/player/player-context'

/** Guest controls always target the shared session, even in a signed-in browser. */
export const GuestQueueContext = createContext<{
  addedBy: (item: QueueItem) => string | null
  heart: (item: QueueItem) => ReactNode
  addToPlaylist?: (tracks: TrackSummary[]) => void
  menu: (item: QueueItem, queued?: { index: number; count: number }, joins?: boolean) => MenuEntry[]
  controls: Pick<PlayerControls, 'moveEntry' | 'removeEntries'>
} | null>(null)
