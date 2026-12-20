import { visualizerBuffer, type VisualizerListener } from '@squirmy/client-core/socket'
import { API_PREFIX, VISUALIZER_FRAME_BYTES } from '@squirmy/contracts/runtime'

/** Keep the invite and any account cookie off the wire, as in guestFetch. */
export function guestVisualizer(guestToken: string, listener: VisualizerListener) {
  const buffer = visualizerBuffer(listener)
  const controller = new AbortController()
  let retry: ReturnType<typeof setTimeout> | undefined
  async function open() {
    try {
      const response = await fetch(API_PREFIX + '/jam/visualizer', {
        headers: { 'X-Jam-Token': guestToken },
        credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal,
      })
      if ([401, 403, 404, 410].includes(response.status)) return
      if (!response.ok || !response.body) throw new Error('Visualizer unavailable')
      const reader = response.body.getReader()
      // HTTP chunk boundaries need not coincide with frame boundaries.
      let frame = new Uint8Array(VISUALIZER_FRAME_BYTES)
      let used = 0
      while (!controller.signal.aborted) {
        const { value, done } = await reader.read()
        if (done || controller.signal.aborted) break
        for (let i = 0; i < value.length;) {
          const length = Math.min(value.length - i, frame.length - used)
          frame.set(value.subarray(i, i + length), used)
          i += length
          used += length
          if (used === frame.length) {
            buffer.push(frame)
            frame = new Uint8Array(VISUALIZER_FRAME_BYTES)
            used = 0
          }
        }
      }
    } catch {
      // Session polling handles removal and connectivity. Stay on the
      // track's musical timing while waiting for live levels to return.
    }
    buffer.clear()
    if (!controller.signal.aborted) retry = setTimeout(open, 3000)
  }
  void open()
  return () => {
    controller.abort()
    clearTimeout(retry)
    buffer.clear()
  }
}
