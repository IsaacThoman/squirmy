import { useEffect, useRef, useState } from 'react'

/** Full screen where available, and the whole window on browsers that decline the request. */
export function useLeanBack(enabled: boolean) {
  const [open, setOpen] = useState(false)
  const requested = useRef(false)
  if (!enabled && open) setOpen(false)

  useEffect(() => {
    if (!open) return
    const onChange = () => {
      if (requested.current && !document.fullscreenElement) setOpen(false)
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      // Leave only the full screen this player requested. The guest session may have ended.
      if (requested.current && document.fullscreenElement) void document.exitFullscreen?.().catch(() => {})
      requested.current = false
    }
  }, [open])

  const enter = () => {
    setOpen(true)
    if (document.fullscreenElement || !document.fullscreenEnabled) return
    requested.current = true
    void document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => { requested.current = false })
  }
  return { open, enter, exit: () => setOpen(false) }
}
