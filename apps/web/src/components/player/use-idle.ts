import { useCallback, useEffect, useRef, useState, type KeyboardEventHandler } from 'react'

/** With nothing moved or pressed for this long while music plays, lean-back mode's controls and the pointer fade away, in ms. */
export const LEAN_BACK_IDLE_MS = 3500

/**
 * Whether the viewer has left the screen alone for `ms`: no pointer moved, no tap, no wheel, and
 * no key. Keep the controls while paused or choosing a mode.
 */
export function useIdle(ms: number, hold: boolean): [idle: boolean, onKeyDownCapture: KeyboardEventHandler<HTMLDivElement>] {
  const [idle, setIdle] = useState(false)
  if (hold && idle) setIdle(false)
  const timer = useRef<number | undefined>(undefined)
  const wake = useCallback(() => {
    setIdle(false)
    window.clearTimeout(timer.current)
    if (!hold) timer.current = window.setTimeout(() => setIdle(true), ms)
  }, [hold, ms])
  useEffect(() => {
    // Resuming remotely or closing a menu starts the countdown over.
    if (!hold) timer.current = window.setTimeout(() => setIdle(true), ms)
    const events = ['pointermove', 'pointerdown', 'wheel', 'touchstart'] as const
    for (const event of events) window.addEventListener(event, wake, { passive: true })
    return () => {
      window.clearTimeout(timer.current)
      for (const event of events) window.removeEventListener(event, wake)
    }
  }, [hold, ms, wake])
  const onKeyDownCapture: KeyboardEventHandler<HTMLDivElement> = event => {
    wake()
    // The first press on a faded control reveals it without changing playback.
    if (!idle || hold || (event.key !== 'Enter' && event.key !== ' ')) return
    if ((event.target as Element).closest('.now-playing-toolbar, .now-playing-controls, .now-playing-track > button, .queue-toolbar > button, .now-playing-queue [role="switch"]')) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  return [idle && !hold, onKeyDownCapture]
}
