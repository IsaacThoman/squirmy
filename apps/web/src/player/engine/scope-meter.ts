import { SCOPE_PROCESSOR } from './limiter-worklet.js'

type Listener = (lufs: number, peakDb: number) => void
type Tap = { listeners: Set<Listener>, meter?: AudioWorkletNode }

const taps = new WeakMap<AnalyserNode, Tap>()
const loading = new WeakMap<BaseAudioContext, Promise<void>>()

/**
 * Listen after EQ and before limiting. The analyser passes stereo through to a sink with
 * no outputs, so opening Scope cannot affect playback. Silence reads -120 on both meters.
 */
export function attachScopeMeter(node: AnalyserNode, listener: Listener): () => void {
  if (typeof AudioWorkletNode !== 'function' || !node.context?.audioWorklet || node.context.state === 'closed') return () => {}

  // Each subscription has its own lifetime, even if two views pass the same callback.
  const notify: Listener = (lufs, peakDb) => listener(lufs, peakDb)
  const current = taps.get(node)
  const tap = current ?? { listeners: new Set<Listener>() }
  tap.listeners.add(notify)
  if (!current) {
    taps.set(node, tap)
    void connect(node, tap)
  }
  return () => {
    if (tap.listeners.delete(notify) && !tap.listeners.size) release(node, tap)
  }
}

async function connect(node: AnalyserNode, tap: Tap) {
  const { context } = node
  const create = () => new AudioWorkletNode(context, SCOPE_PROCESSOR, {
    numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit',
  })
  try {
    let meter: AudioWorkletNode
    try {
      // OutputChain normally registered both processors already. Avoid a second request offline.
      meter = create()
    } catch {
      // Scope may have opened while the limiter was still loading. Use the same precached URL.
      let ready = loading.get(context)
      if (!ready) {
        ready = context.audioWorklet.addModule(new URL('./limiter-worklet.js', import.meta.url))
          .finally(() => loading.delete(context))
        loading.set(context, ready)
      }
      await ready
      if (taps.get(node) !== tap || context.state === 'closed') return
      meter = create()
    }
    tap.meter = meter
    meter.onprocessorerror = () => release(node, tap)
    meter.port.onmessage = ({ data }: MessageEvent<[number, number]>) => {
      for (const listener of tap.listeners) listener(data[0], data[1])
    }
    node.connect(meter)
  } catch {
    // Missing worklet support or an unavailable asset leaves the rest of Scope usable.
    release(node, tap)
  }
}

function release(node: AnalyserNode, tap: Tap) {
  if (taps.get(node) !== tap) return
  taps.delete(node)
  tap.listeners.clear()
  const { meter } = tap
  if (!meter) return
  meter.onprocessorerror = null
  meter.port.onmessage = null
  meter.port.postMessage('stop')
  meter.port.close()
  try {
    node.disconnect(meter)
  } catch {
    // The output chain may already have disconnected the analyser during disposal.
  }
}
