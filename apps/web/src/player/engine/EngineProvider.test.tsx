import { act, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EngineProvider } from './EngineProvider'
import { useEngine } from './engine-context'
import type { BrowserEngine } from './types'

const createBrowserEngine = vi.fn<() => BrowserEngine>()

vi.mock('./choose', () => ({
  createBrowserEngine: () => createBrowserEngine(),
}))

function Probe({ onEngine }: { onEngine: (engine: BrowserEngine | null) => void }) {
  onEngine(useEngine())
  return null
}

afterEach(() => {
  vi.restoreAllMocks()
  delete (globalThis as { AudioContext?: unknown }).AudioContext
})

describe('EngineProvider warmup gestures', () => {
  it('keeps gesture listeners attached when pointerdown does not unlock audio and detaches after touchend succeeds', async () => {
    const warm = vi.fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
    const engine = {
      limiter: false,
      canBoost: false,
      playbackQuery: () => ({}),
      load: vi.fn(),
      preload: vi.fn(),
      play: vi.fn(),
      pause: vi.fn(),
      seek: vi.fn(),
      setGain: vi.fn(),
      setRate: vi.fn(),
      stop: vi.fn(),
      getStatus: () => ({ entryId: null, state: 'idle' as const, positionMs: 0 }),
      subscribe: () => () => {},
      isBlocked: () => false,
      unlock: vi.fn(),
      warm,
      setEqualizer: vi.fn(),
      setOutputDevice: vi.fn(async () => {}),
      dispose: vi.fn(),
    } satisfies BrowserEngine
    createBrowserEngine.mockReturnValue(engine)
    ;(globalThis as { AudioContext?: unknown }).AudioContext = function FakeAudioContext() {}

    const view = render(
      <EngineProvider>
        <Probe onEngine={() => {}} />
      </EngineProvider>,
    )

    await act(async () => {
      window.dispatchEvent(new Event('pointerdown'))
      await Promise.resolve()
    })
    expect(warm).toHaveBeenCalledTimes(1)

    await act(async () => {
      window.dispatchEvent(new Event('touchend'))
      await Promise.resolve()
    })
    expect(warm).toHaveBeenCalledTimes(2)

    // Once warm resolves true, subsequent gestures no longer call warm().
    await act(async () => {
      window.dispatchEvent(new Event('click'))
      await Promise.resolve()
    })
    expect(warm).toHaveBeenCalledTimes(2)

    view.unmount()
  })
})
