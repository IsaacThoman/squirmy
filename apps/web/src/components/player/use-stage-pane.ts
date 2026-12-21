import { useState, type KeyboardEvent } from 'react'
import { useMediaQuery } from '@/lib/use-media-query'
import type { NowPlayingPane } from './NowPlaying'

export function useStagePane(leanBack: boolean, desktopPane: NowPlayingPane, onPaneChange?: (pane: NowPlayingPane) => void) {
  const [fullPane, setFullPane] = useState<NowPlayingPane | null>(null)
  if (!leanBack && fullPane !== null) setFullPane(null)
  const wide = useMediaQuery('(width >= 64rem)')
  const tall = useMediaQuery('(height >= 40rem)')
  const tv = leanBack && wide && tall
  const pane = fullPane ?? desktopPane
  const lyrics = pane === 'lyrics'
  const queue = pane === 'queue'
  const toggle = (next: 'lyrics' | 'queue') => {
    const selection = pane === next ? 'art' : next
    if (leanBack) setFullPane(selection)
    else onPaneChange?.(selection)
  }
  return { pane, lyrics, queue, toggle, tv }
}

/** Left and right move along either row of buttons, as on a TV remote. */
export function onRowKeyDown(event: KeyboardEvent<HTMLDivElement>) {
  if (event.defaultPrevented || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
  if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return
  const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')]
  const at = buttons.indexOf(document.activeElement as HTMLElement)
  if (at < 0) return
  event.preventDefault()
  buttons[Math.max(0, Math.min(buttons.length - 1, at + (event.key === 'ArrowRight' ? 1 : -1)))]?.focus()
}
