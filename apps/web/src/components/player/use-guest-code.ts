import type { JamInfo } from '@squirmy/contracts'
import { useSyncExternalStore } from 'react'

const KEY = 'squirmy.guestCode'
const listeners = new Set<() => void>()
// Still works in a private window that refuses storage.
let unsaved: string | null = null

function read() {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return unsaved
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

/**
 * Whether this browser keeps the session's QR code in the corner of full screen. The host turns
 * it on for one session at a time. The start time names the session, as a new link changes its id.
 */
export function useGuestCode(jam: JamInfo | undefined) {
  const shownFor = useSyncExternalStore(subscribe, read, () => null)
  const setShown = (shown: boolean) => {
    unsaved = shown && jam ? String(jam.startedAt) : null
    try {
      if (unsaved === null) localStorage.removeItem(KEY)
      else localStorage.setItem(KEY, unsaved)
    } catch {
      // Kept in memory above.
    }
    for (const listener of listeners) listener()
  }
  return [jam !== undefined && shownFor === String(jam.startedAt), setShown] as const
}
