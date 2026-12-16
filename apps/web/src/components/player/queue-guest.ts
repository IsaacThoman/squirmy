import { createContext } from 'react'
import type { MenuEntry } from '@/components/ui/menu'
import type { PlayerControls, QueueItem } from '@/player/player-context'

/** A remote shares the queue, including drag, keyboard and selection, without an account's library or menus. */
export const GuestQueueContext = createContext<{
  addedBy: (item: QueueItem) => string | null
  menu: (item: QueueItem, queued?: { index: number; count: number }, joins?: boolean) => MenuEntry[]
  controls: Pick<PlayerControls, 'moveEntry' | 'removeEntries'>
} | null>(null)
