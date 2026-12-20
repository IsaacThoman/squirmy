import { afterEach, describe, expect, it, vi } from 'vitest'
import { ScopeMeter, SCOPE_PROCESSOR } from './limiter-worklet.js'
import { attachScopeMeter } from './scope-meter'

function tone(rate: number, frequency: number, phase = 0) {
  return Float32Array.from({ length: rate }, (_, i) => 0.01 * Math.sin(2 * Math.PI * frequency * i / rate + phase))
}

function measure(left: Float32Array, right: Float32Array, rate: number, block = 128) {
  const reports: [number, number][] = []
  const meter = new ScopeMeter(rate, (lufs, peak) => reports.push([lufs, peak]))
  for (let i = 0; i < left.length; i += block) {
    meter.process(left.subarray(i, i + block), right.subarray(i, i + block))
  }
  return reports
}

describe('Studio Scope metering', () => {
  it.each([44_100, 48_000, 96_000])('K-weights each channel separately at %i Hz', rate => {
    // Steady-state momentary readings from ffmpeg ebur128. A mono downmix would read silence.
    for (const [frequency, expected] of [[50, -44.6], [1000, -40], [8000, -36.7]] as const) {
      const left = tone(rate, frequency)
      const reports = measure(left, left.map(x => -x), rate)
      expect(reports).toHaveLength(10)
      expect(Math.abs(reports.at(-1)![0] - expected)).toBeLessThan(0.1)
    }
  })

  it('catches a peak 3 dB above the samples in the right channel, across render blocks', () => {
    const rate = 44_100
    const left = new Float32Array(rate)
    const right = tone(rate, rate / 4, Math.PI / 4)
    const reports = measure(left, right, rate)
    expect(reports.at(-1)![1]).toBeCloseTo(-40, 1)
    expect(measure(left, right, rate, 37)).toEqual(reports)
  })

  it('slides the 400 ms window and returns to finite silence after a burst', () => {
    const rate = 48_000
    const input = tone(rate, 1000)
    input.fill(0, 0.4 * rate)
    const reports = measure(input, input, rate)
    expect(reports[3]![0]).toBeCloseTo(-40, 1)
    expect(reports[5]![0]).toBeCloseTo(-43, 1)
    expect(reports[5]![1]).toBeCloseTo(-40, 1)
    expect(reports.at(-1)).toEqual([-120, -120])
  })
})

function analyser(registered = true) {
  const addModule = vi.fn(async (_url: URL) => {
    await Promise.resolve()
    registered = true
  })
  const context = { audioWorklet: { addModule }, state: 'running' }
  const port = { postMessage: vi.fn(), close: vi.fn(), onmessage: null as ((event: { data: number[] }) => void) | null }
  const create = vi.fn(class {
    port = port
    constructor() {
      if (!registered) throw new DOMException('Missing processor', 'InvalidStateError')
    }
  })
  vi.stubGlobal('AudioWorkletNode', create)
  const connect = vi.fn()
  const disconnect = vi.fn()
  const node = { context, connect, disconnect } as unknown as AnalyserNode
  return { node, create, connect, disconnect, port, addModule }
}

describe('attachScopeMeter', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('stops rendering on disconnect even when the stop message is delayed', async () => {
    const register = vi.fn()
    vi.stubGlobal('registerProcessor', register)
    vi.stubGlobal('AudioWorkletProcessor', class {
      port = { close: vi.fn(), postMessage: vi.fn() }
    })
    vi.stubGlobal('sampleRate', 48_000)
    vi.resetModules()
    await import('./limiter-worklet.js')
    const Processor = register.mock.calls.find(([name]) => name === SCOPE_PROCESSOR)![1]
    const processor = new Processor()
    expect(processor.process([[]])).toBe(true)
    expect(processor.process([[new Float32Array(128)]])).toBe(true)
    expect(processor.process([[]])).toBe(false)
    const early = new Processor()
    early.port.onmessage({ data: 'stop' })
    expect(early.process([[]])).toBe(false)
  })

  it('shares a zero-output tap and disconnects only that tap when the last view closes', () => {
    const { node, create, connect, disconnect, port, addModule } = analyser()
    const listener = vi.fn()
    const first = attachScopeMeter(node, listener)
    const second = attachScopeMeter(node, listener)
    expect(addModule).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledWith(node.context, SCOPE_PROCESSOR, {
      numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit',
    })
    expect(connect).toHaveBeenCalledTimes(1)
    first()
    first()
    expect(disconnect).not.toHaveBeenCalled()
    const deliver = port.onmessage!
    deliver({ data: [-37, -23] })
    expect(listener).toHaveBeenCalledWith(-37, -23)
    second()
    expect(disconnect).toHaveBeenCalledWith(connect.mock.calls[0]![0])
    expect(port.postMessage).toHaveBeenCalledWith('stop')
    expect(port.close).toHaveBeenCalledOnce()
    expect(port.onmessage).toBeNull()
    deliver({ data: [-40, -32] })
    expect(listener).toHaveBeenCalledOnce()
  })

  it('uses the cached limiter asset once across a cancelled mount and a remount', async () => {
    const { node, connect, addModule } = analyser(false)
    attachScopeMeter(node, vi.fn())()
    const release = attachScopeMeter(node, vi.fn())
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(addModule).toHaveBeenCalledOnce()
    expect(addModule.mock.calls[0]![0].pathname).toMatch(/\/limiter-worklet\.js$/)
    expect(connect).toHaveBeenCalledOnce()
    release()
  })

  it('creates no processor after cancellation while loading', async () => {
    const { node, create, connect } = analyser(false)
    const release = attachScopeMeter(node, vi.fn())
    release()
    create.mockClear()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(create).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
  })

  it('leaves playback alone when the worklet is unavailable or blocked', async () => {
    const { node, connect, addModule } = analyser(false)
    addModule.mockRejectedValueOnce(new DOMException('Unavailable', 'AbortError'))
    const release = attachScopeMeter(node, vi.fn())
    await new Promise(resolve => setTimeout(resolve, 0))
    release()
    vi.stubGlobal('AudioWorkletNode', undefined)
    attachScopeMeter(node, vi.fn())()
    expect(addModule).toHaveBeenCalledOnce()
    expect(connect).not.toHaveBeenCalled()
  })
})
