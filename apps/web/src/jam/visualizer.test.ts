import { afterEach, expect, it, vi } from 'vitest'
import { guestVisualizer } from './visualizer'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('opens only the guest stream, assembles split binary frames and stops on close', async () => {
  vi.useFakeTimers()
  const bytes = new Uint8Array(96)
  bytes[48] = 255
  new DataView(bytes.buffer).setFloat64(88, 1234)
  const response = new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, 32))
      controller.enqueue(bytes.slice(32, 74))
      controller.enqueue(bytes.slice(74))
    },
  }))
  const request = vi.fn(async (_path: string, _options: RequestInit) => response)
  vi.stubGlobal('fetch', request)
  const samples: (number | undefined)[] = []
  const stop = guestVisualizer('guest-key', sample => samples.push(sample?.bands[0]))
  expect(request).toHaveBeenCalledWith('/api/v1/jam/visualizer', expect.objectContaining({
    headers: { 'X-Jam-Token': 'guest-key' }, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
  }))
  await vi.advanceTimersByTimeAsync(110)
  expect(samples).toEqual([1])
  stop()
  expect(request.mock.calls[0][1].signal?.aborted).toBe(true)
  expect(samples).toEqual([1, undefined])
  await vi.advanceTimersByTimeAsync(4000)
  expect(request).toHaveBeenCalledTimes(1)
})
