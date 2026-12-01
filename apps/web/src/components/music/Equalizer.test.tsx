import type { EngineStatus } from '@squirmy/client-core'
import { act, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EngineContext } from '@/player/engine/engine-context'
import type { BrowserEngine } from '@/player/engine/types'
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
function engine(state: EngineStatus['state'], loudBin: number | null): BrowserEngine {
  const analyser = {
    frequencyBinCount: 1024,
    context: { sampleRate: 48_000 },
    getFloatFrequencyData(bins: Float32Array) {
      bins.fill(-140)
      if (loudBin !== null) bins[loudBin] = -20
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
})
