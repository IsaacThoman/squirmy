import type { EngineStatus } from '@squirmy/client-core'
import { act, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EngineContext } from '@/player/engine/engine-context'
import type { BrowserEngine } from '@/player/engine/types'
import { PlaybackVisibilityContext, PositionClock } from '@/player/player-context'
import { Equalizer } from './Equalizer'

const bars = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-slot="equalizer-bar"]')]
const heights = (container: HTMLElement) => bars(container).map(bar => bar.style.height)

let frames: FrameRequestCallback[] = []
let clock = 0
/** Runs the bars' animation frames for `ms`, a frame every 16 ms. */
function advance(ms: number) {
  for (const end = clock + ms; clock < end;) {
    clock += 16
    const due = frames
    frames = []
    act(() => due.forEach(callback => callback(clock)))
  }
}

beforeEach(() => {
  frames = []
  clock = 0
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => frames.push(callback))
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

/** An engine whose analyser hears one band (`loudBin` and nothing else), in the state given. */
function engine(state: EngineStatus['state'], loudBin: number | null, loudness = () => -20): BrowserEngine {
  const analyser = {
    frequencyBinCount: 1024,
    context: { sampleRate: 48_000 },
    getFloatFrequencyData(bins: Float32Array) {
      bins.fill(-140)
      if (loudBin !== null) bins[loudBin] = loudness()
    },
  } as unknown as AnalyserNode
  return { getStatus: () => ({ state }) as EngineStatus, analyser: () => analyser } as unknown as BrowserEngine
}

const withEngine = (value: BrowserEngine | null, children: ReactNode) =>
  <EngineContext.Provider value={value && { engine: value, replace: () => {} }}>{children}</EngineContext.Provider>

describe('Equalizer', () => {
  it('stands six bars still at uneven heights while paused', () => {
    const { container } = render(<Equalizer playing={false} />)
    expect(screen.getByRole('img', { name: 'Paused' })).toBeInTheDocument()
    expect(bars(container)).toHaveLength(6)
    const still = heights(container)
    expect(new Set(still).size).toBeGreaterThan(3)
    advance(500)
    expect(heights(container)).toEqual(still)
  })

  it('follows the music this page plays: a loud bass is a tall left bar and dots elsewhere', () => {
    // 48 kHz over 2048 frames is 23.4 Hz a bin: bin 3 is 70 Hz, the first bar's band.
    const { container } = render(withEngine(engine('playing', 3), <Equalizer playing />))
    expect(screen.getByRole('img', { name: 'Playing' })).toBeInTheDocument()
    advance(400)
    const [first, ...rest] = heights(container).map(parseFloat)
    expect(first).toBe(100)
    for (const height of rest) expect(height).toBe(18)
  })

  it('moves to a beat of its own when the music plays on another device', () => {
    const { container } = render(withEngine(engine('idle', null), <Equalizer playing />))
    const seen = new Set<string>()
    for (let step = 0; step < 10; step++) {
      advance(100)
      seen.add(heights(container).join())
    }
    expect(seen.size).toBeGreaterThan(5)
  })

  it('stands still under reduced motion', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(query => ({ matches: query.includes('reduce'), media: query }) as MediaQueryList)
    const { container } = render(withEngine(engine('playing', 3), <Equalizer playing />))
    const still = heights(container)
    advance(400)
    expect(heights(container)).toEqual(still)
  })

  it('pauses animation frames while covered and resumes when visible again', () => {
    const { container, rerender } = render(
      withEngine(engine('playing', 3), (
        <PlaybackVisibilityContext value={false}>
          <Equalizer playing />
        </PlaybackVisibilityContext>
      )),
    )
    expect(frames).toHaveLength(0)
    const still = heights(container)
    advance(400)
    expect(heights(container)).toEqual(still)

    rerender(
      withEngine(engine('playing', 3), (
        <PlaybackVisibilityContext value={true}>
          <Equalizer playing />
        </PlaybackVisibilityContext>
      )),
    )
    expect(frames.length).toBeGreaterThan(0)
    advance(400)
    expect(parseFloat(heights(container)[0]!)).toBe(100)
  })

  it('follows a quieter passage when it scrolls back into view', () => {
    const time = vi.spyOn(performance, 'now').mockImplementation(() => clock)
    let intersect!: IntersectionObserverCallback
    const observer = { observe: () => {}, disconnect: () => {} } as unknown as IntersectionObserver
    vi.stubGlobal('IntersectionObserver', function (callback: IntersectionObserverCallback) {
      intersect = callback
      return observer
    })
    try {
      let loudness = -10
      const { container } = render(withEngine(engine('playing', 3, () => loudness), <Equalizer playing />))
      advance(400)
      expect(heights(container)[0]).toBe('100%')

      act(() => intersect([{ isIntersecting: false } as IntersectionObserverEntry], observer))
      frames = []
      loudness = -52
      advance(20_000)
      act(() => intersect([{ isIntersecting: true } as IntersectionObserverEntry], observer))
      advance(400)

      expect(parseFloat(heights(container)[0]!)).toBeGreaterThan(70)
      expect(heights(container).slice(1)).toEqual(Array(5).fill('18%'))
    } finally {
      vi.unstubAllGlobals()
      time.mockRestore()
    }
  })

  it('only schedules PositionClock frames while listeners are subscribed', () => {
    let pos = 100
    const positionClock = new PositionClock(() => pos)
    positionClock.setRunning(true)
    expect(frames).toHaveLength(0)

    const listener = vi.fn()
    const unsubscribe = positionClock.subscribe(listener)
    expect(frames).toHaveLength(1)
    pos = 250
    advance(16)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(positionClock.get()).toBe(250)

    unsubscribe()
    frames = []
    pos = 500
    advance(64)
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
