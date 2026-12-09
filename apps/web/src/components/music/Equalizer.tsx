import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { cn } from '@/lib/utils'
import { useEngine } from '@/player/engine/engine-context'
import type { BrowserEngine } from '@/player/engine/types'
import { PlaybackVisibilityContext } from '@/player/player-context'
import { bandLevels, BAR_COUNT, PlayingBarsMotion, RESTING_LEVELS, type BarsInput } from '@/player/visualizer'

/** A bar's width, as a share of the bars' height: at its lowest a bar is a dot this wide. */
const DOT = 0.18
const reducedMotion = '(prefers-reduced-motion: reduce)'

function subscribeToVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}

/**
 * Six capsules beside the track that is playing, dancing to the music (`player/visualizer.ts`):
 * low notes on the left, high on the right. When the music plays on another device, where this
 * page cannot hear it, they move to a beat of their own. They stand still at uneven heights
 * while it is paused, and under reduced motion. Sized by its height (`h-3.5` unless a class
 * says otherwise); its width follows.
 */
export function Equalizer({ playing, className }: { playing: boolean; className?: string }) {
  const engine = useEngine()
  const contextVisible = useContext(PlaybackVisibilityContext)
  const hidden = useSyncExternalStore(subscribeToVisibility, () => document.hidden, () => false)
  const [inView, setInView] = useState(true)
  const root = useRef<HTMLSpanElement>(null)
  const bars = useRef<(HTMLSpanElement | null)[]>([])
  // Kept across a pause, so the bars settle from where they were.
  const motion = useRef<PlayingBarsMotion>(null)
  const hiddenAt = useRef<number | null>(null)

  useEffect(() => {
    const element = root.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1]
      if (entry) setInView(entry.isIntersecting)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const active = contextVisible && !hidden && inView

  useEffect(() => {
    if (!active) {
      hiddenAt.current ??= performance.now()
      return
    }
    const still = typeof matchMedia === 'function' && matchMedia(reducedMotion).matches
    const state = (motion.current ??= new PlayingBarsMotion())
    if (hiddenAt.current !== null) {
      state.decayEnvelope((performance.now() - hiddenAt.current) / 1000)
      hiddenAt.current = null
    }
    let frame = 0
    let last: number | null = null
    const draw = (now: number) => {
      const seconds = last === null ? 0 : (now - last) / 1000
      last = now
      const moving = state.step(input(playing && !still, engine, now), seconds)
      state.levels.forEach((level, index) => {
        const bar = bars.current[index]
        if (bar) bar.style.height = barHeight(level)
      })
      frame = moving ? requestAnimationFrame(draw) : 0
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [engine, playing, active])

  return (
    <span ref={root} role="img" aria-label={playing ? 'Playing' : 'Paused'}
      className={cn('flex aspect-[25/14] h-3.5 shrink-0 items-center justify-between text-primary [contain:strict]', className)}>
      {RESTING_LEVELS.map((level, index) => (
        <span key={index} ref={bar => { bars.current[index] = bar }} data-slot="equalizer-bar"
          className="w-[10%] rounded-full bg-current" style={{ height: barHeight(level) }} />
      ))}
    </span>
  )
}

function barHeight(level: number): string {
  return `${((DOT + (1 - DOT) * level) * 100).toFixed(2)}%`
}

const rest: BarsInput = { kind: 'rest' }
/** One read of the engine per frame, however many bars are on the page. */
const heard = { at: -1, engine: null as BrowserEngine | null, input: rest as BarsInput, bins: new Float32Array(0), levelsDb: Array<number>(BAR_COUNT).fill(-120) }

function input(moving: boolean, engine: BrowserEngine | null, now: number): BarsInput {
  if (!moving) return rest
  if (heard.at === now && heard.engine === engine) return heard.input
  heard.at = now
  heard.engine = engine
  const analyser = engine?.getStatus().state === 'playing' ? engine.analyser?.() ?? null : null
  if (analyser) {
    if (heard.bins.length !== analyser.frequencyBinCount) heard.bins = new Float32Array(analyser.frequencyBinCount)
    analyser.getFloatFrequencyData(heard.bins)
    heard.input = { kind: 'audio', levelsDb: bandLevels(heard.bins, analyser.context.sampleRate, heard.levelsDb) }
  } else {
    // The music plays where this page cannot hear it: on another device, or not yet here.
    heard.input = { kind: 'synthetic', seconds: now / 1000 }
  }
  return heard.input
}
