import { afterEach, describe, expect, it, vi } from 'vitest'
import { DETAIL_WAIT_MS, followPendingDetail } from './detail-wait.js'

type Page = { n: number; detailPending?: true }

describe('followPendingDetail', () => {
  afterEach(() => vi.useRealTimers())

  it('asks with wait until an answer is final, handing each answer on', async () => {
    const answers: Page[] = [{ n: 1, detailPending: true }, { n: 2 }]
    const ask = vi.fn(async (_wait: number) => answers.shift()!)
    const seen: number[] = []
    const final = await followPendingDetail({
      ask, pending: (page) => Boolean(page.detailPending), onAnswer: (page) => seen.push(page.n), signal: new AbortController().signal, forMs: 60_000,
    })
    expect(final).toBe(true)
    expect(seen).toEqual([1, 2])
    expect(ask.mock.calls.map(([wait]) => wait)).toEqual([DETAIL_WAIT_MS, DETAIL_WAIT_MS])
  })

  it('asks no more than once a second when the server answers at once, and stops after forMs', async () => {
    vi.useFakeTimers()
    const ask = vi.fn(async () => ({ n: 0, detailPending: true as const }))
    const done = followPendingDetail({ ask, pending: () => true, onAnswer: () => {}, signal: new AbortController().signal, forMs: 5000 })
    await vi.advanceTimersByTimeAsync(6000)
    expect(await done).toBe(false)
    expect(ask.mock.calls.length).toBeGreaterThanOrEqual(4)
    expect(ask.mock.calls.length).toBeLessThanOrEqual(6)
  })

  it('stops when aborted, and waits before asking again after a failure', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const ask = vi.fn(async () => {
      throw new Error('offline')
    })
    const done = followPendingDetail({ ask, pending: () => true, onAnswer: () => {}, signal: controller.signal, forMs: 60_000 })
    await vi.advanceTimersByTimeAsync(4000)
    expect(ask).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2000)
    expect(ask).toHaveBeenCalledTimes(2)
    controller.abort()
    expect(await done).toBe(false)
  })
})
