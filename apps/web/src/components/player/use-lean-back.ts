import { useDesktop } from '@/desktop/context'
import { desktopBridge, isDesktopRuntime } from '@/lib/desktop'
import { useEffect, useRef, useState } from 'react'

/** Full screen where available, and the whole window on browsers that decline the request. */
export function useLeanBack(enabled: boolean) {
  const [open, setOpen] = useState(false)
  const requested = useRef(false)
  const desktop = useDesktop()
  const fullscreen = desktop?.fullscreen
  const wasFullscreen = useRef(fullscreen)

  useEffect(() => {
    if (wasFullscreen.current && !fullscreen) {
      requested.current = false
      setOpen(false)
    }
    wasFullscreen.current = fullscreen
  }, [fullscreen])

  useEffect(() => {
    const bridge = desktopBridge()
    if (!bridge || !open) return
    void bridge.miniPlayer.setSuppressedForLeanBack(true)
    return () => {
      void bridge.miniPlayer.setSuppressedForLeanBack(false)
      if (requested.current) void bridge.windowControls.setFullscreen(false).catch(() => {})
      requested.current = false
    }
  }, [open])

  if (!enabled && open) setOpen(false)

  useEffect(() => {
    if (isDesktopRuntime() || !open) return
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
    const bridge = desktopBridge()
    if (bridge) {
      if (!fullscreen && !requested.current) {
        requested.current = true
        void bridge.windowControls.setFullscreen(true).catch(() => { requested.current = false })
      }
      return
    }
    if (document.fullscreenElement || !document.fullscreenEnabled) return
    requested.current = true
    void document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => { requested.current = false })
  }
  return { open, fullscreen, enter, exit: () => setOpen(false) }
}
