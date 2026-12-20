import { useEffect, useRef, useState } from 'react'

export type FullScreenView = 'art' | 'visualizer'

/** Full screen where available, and the whole window on browsers that decline the request. */
export function useLeanBack(enabled: boolean) {
  const [view, setView] = useState<FullScreenView | null>(null)
  const requested = useRef(false)
  if (!enabled && view) setView(null)
  const open = view !== null

  useEffect(() => {
    if (!open) return
    const onChange = () => {
      if (requested.current && !document.fullscreenElement) setView(null)
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      // Leave only the full screen this player requested. The guest session may have ended.
      if (requested.current && document.fullscreenElement) void document.exitFullscreen?.().catch(() => {})
      requested.current = false
    }
  }, [open])

  const enter = (next: FullScreenView) => {
    setView(next)
    if (document.fullscreenElement || !document.fullscreenEnabled) return
    requested.current = true
    void document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => { requested.current = false })
  }
  return { view, enter, exit: () => setView(null) }
}
