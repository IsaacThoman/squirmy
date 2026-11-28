import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EngineContext } from '@/player/engine/engine-context'
import type { BrowserEngine } from '@/player/engine/types'
import { AudioVisualizer } from './AudioVisualizer'

function canvas() {
  const context = {
    setTransform: vi.fn(), clearRect: vi.fn(), createLinearGradient: () => ({ addColorStop: vi.fn() }),
    beginPath: vi.fn(), roundRect: vi.fn(), fill: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(),
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
  return context
}

function engine() {
  const tap = {
    node: { getByteTimeDomainData: vi.fn(), getByteFrequencyData: vi.fn() },
    release: vi.fn(),
  }
  return {
    engine: { tapAnalyser: vi.fn(() => tap), subscribe: vi.fn(() => vi.fn()) } as unknown as BrowserEngine,
    tap,
    replace: vi.fn(),
  }
}

afterEach(() => vi.restoreAllMocks())

describe('AudioVisualizer', () => {
  it('renders a decorative spectrum and releases the analyser when closed', () => {
    const context = canvas()
    const slot = engine()
    const frames = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
    const { container, unmount } = render(
      <EngineContext value={slot}><AudioVisualizer mode="spectrum" playing /></EngineContext>,
    )
    expect(container.querySelector('canvas')).toHaveAttribute('aria-hidden', 'true')
    expect(context.roundRect).toHaveBeenCalled()
    expect(slot.engine.tapAnalyser).toHaveBeenCalledOnce()
    frames.mock.calls[0]![0](16)
    expect(slot.tap.node.getByteFrequencyData).toHaveBeenCalledOnce()
    unmount()
    expect(slot.tap.release).toHaveBeenCalledOnce()
  })

  it('draws a still waveform without creating an analyser when reduced motion is preferred', () => {
    const context = canvas()
    const slot = engine()
    vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
      matches: query === '(prefers-reduced-motion: reduce)', addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }) as unknown as MediaQueryList)
    const frames = vi.spyOn(window, 'requestAnimationFrame')
    render(<EngineContext value={slot}><AudioVisualizer mode="wave" playing /></EngineContext>)
    expect(context.stroke).toHaveBeenCalled()
    expect(slot.engine.tapAnalyser).not.toHaveBeenCalled()
    expect(frames).not.toHaveBeenCalled()
  })
})
