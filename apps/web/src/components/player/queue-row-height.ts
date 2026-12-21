import { createContext, useSyncExternalStore } from 'react'

const standard = 48
export const QueueRowHeight = createContext(standard)

function subscribe(update: () => void) {
  window.addEventListener('resize', update)
  return () => window.removeEventListener('resize', update)
}

function tvRowHeight() {
  return Math.round(Math.max(68, Math.min(window.innerHeight * 0.09, window.innerWidth * 0.06, 192)))
}

/** One measurement drives the virtual list, scrolling, drag targets and visible rows. */
export function useQueueRowHeight(tv: boolean) {
  const height = useSyncExternalStore(subscribe, tvRowHeight)
  return tv ? height : standard
}
