import { queryKeys } from '@squirmy/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sent = vi.hoisted(() => [] as { at: number; keys: unknown[][] }[])
vi.mock('../../realtime/index.js', () => ({
  invalidate: vi.fn(async (_target: unknown, keys: unknown[][]) => {
    sent.push({ at: Date.now(), keys })
  }),
  publish: vi.fn(async () => {}),
}))

const { flushInvalidations, invalidateSoon } = await import('./progress.js')

describe('scan invalidations', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    sent.length = 0
  })
  afterEach(async () => {
    await flushInvalidations()
    vi.useRealTimers()
  })

  it('sends a lone change half a second later, and a burst at most every four seconds', async () => {
    const start = Date.now()
    invalidateSoon([queryKeys.library()])
    await vi.advanceTimersByTimeAsync(499)
    expect(sent).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(sent).toHaveLength(1)

    // A scan: a change every 100 ms for ten seconds.
    for (let i = 0; i < 100; i++) {
      invalidateSoon([queryKeys.library(), queryKeys.album(`a${i}`)])
      await vi.advanceTimersByTimeAsync(100)
    }
    const beats = sent.slice(1).map((one) => one.at - start)
    expect(beats.length).toBeLessThanOrEqual(3)
    for (const [index, at] of beats.entries()) expect(at).toBeGreaterThanOrEqual(500 + 4000 * (index + 1))
    // Every key goes out once a beat, coalesced.
    expect(sent[1]!.keys.filter((key) => key[0] === 'library')).toHaveLength(1)

    // The last changes go out within four seconds of the last flush.
    await vi.advanceTimersByTimeAsync(4000)
    const albums = new Set(sent.flatMap((one) => one.keys.filter((key) => key[0] === 'album').map((key) => key[1])))
    expect(albums.size).toBe(100)

    // After a quiet spell, a change goes out half a second later again.
    await vi.advanceTimersByTimeAsync(10_000)
    const quiet = Date.now()
    invalidateSoon([queryKeys.home()])
    await vi.advanceTimersByTimeAsync(500)
    expect(sent.at(-1)!.at - quiet).toBe(500)
  })
})
