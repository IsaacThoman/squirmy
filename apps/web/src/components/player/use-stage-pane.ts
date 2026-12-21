import { useState, type KeyboardEvent } from 'react'
import { useMediaQuery } from '@/lib/use-media-query'
import type { NowPlayingPane } from './NowPlaying'

export type StagePane = NowPlayingPane | 'both'

export function useStagePane(leanBack: boolean, centered: boolean, desktopPane: NowPlayingPane, onPaneChange?: (pane: NowPlayingPane) => void) {
  const [fullPane, setFullPane] = useState<StagePane | null>(null)
  if (!leanBack && fullPane !== null) setFullPane(null)
  const wide = useMediaQuery('(width >= 64rem)')
  const tall = useMediaQuery('(height >= 40rem)')
  const tv = leanBack && wide && tall
  const split = leanBack && wide && !centered
  const selected = fullPane ?? desktopPane
  const pane = selected === 'both' && !split ? 'lyrics' : selected
  const lyrics = pane === 'lyrics' || pane === 'both'
  const queue = pane === 'queue' || pane === 'both'
  const toggle = (next: 'lyrics' | 'queue') => {
    if (!leanBack) return onPaneChange?.(pane === next ? 'art' : next)
    if (pane === 'both') setFullPane(next === 'lyrics' ? 'queue' : 'lyrics')
    else if (pane === next) setFullPane('art')
    else setFullPane(split && pane !== 'art' ? 'both' : next)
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
