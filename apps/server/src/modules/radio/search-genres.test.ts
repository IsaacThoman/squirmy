import { describe, expect, it, vi } from 'vitest'
import { createDistinctGenreCache, DISTINCT_GENRES_MAX_TTL_MS } from './search-genres.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('createDistinctGenreCache', () => {
  it('bypasses caching when TTL is zero or disabled', async () => {
    let ttl = 0
    const load = vi.fn(async () => ['Rock', 'Jazz'])
    const cache = createDistinctGenreCache({ load, ttlMs: () => ttl })

    expect(await cache.get()).toEqual(['Rock', 'Jazz'])
    expect(await cache.get()).toEqual(['Rock', 'Jazz'])
    expect(load).toHaveBeenCalledTimes(2)

    // Populating with positive TTL then disabling clears retention immediately.
    ttl = 60_000
    await cache.get()
    expect(load).toHaveBeenCalledTimes(3)
    ttl = 0
    await cache.get()
    expect(load).toHaveBeenCalledTimes(4)
  })

  it('caps retention at min(ttlMs, 3s) and clears expired references on miss', async () => {
    let now = 1_700_000_000_000
    let ttl = 60_000
    let version = 0
    const load = vi.fn(async () => [`Genre ${++version}`])
    const cache = createDistinctGenreCache({ load, ttlMs: () => ttl, now: () => now })

    expect(await cache.get()).toEqual(['Genre 1'])
    now += DISTINCT_GENRES_MAX_TTL_MS - 1
    expect(await cache.get()).toEqual(['Genre 1'])
    expect(load).toHaveBeenCalledTimes(1)

    // Past 3s cap (well below 60s full-catalog TTL), cache misses and reloads.
    now += 2
    expect(await cache.get()).toEqual(['Genre 2'])
    expect(load).toHaveBeenCalledTimes(2)

    // Smaller caller TTL is honored when below 3s.
    cache.clear()
    ttl = 500
    expect(await cache.get()).toEqual(['Genre 3'])
    now += 499
    expect(await cache.get()).toEqual(['Genre 3'])
    expect(load).toHaveBeenCalledTimes(3)
    now += 2
    load.mockRejectedValueOnce(new Error('transient reload failure'))
    await expect(cache.get()).rejects.toThrow('transient reload failure')
    // Expired reference was cleared on miss, so even rolling clock back cannot serve stale data.
    now -= 100
    expect(await cache.get()).toEqual(['Genre 4'])
    expect(load).toHaveBeenCalledTimes(5)
  })

  it('coalesces concurrent calls into a single load', async () => {
    const gate = deferred<string[]>()
    const load = vi.fn(() => gate.promise)
    const cache = createDistinctGenreCache({ load, ttlMs: () => 60_000 })

    const pending = Promise.all([cache.get(), cache.get(), cache.get(), cache.get()])
    expect(load).toHaveBeenCalledTimes(1)
    gate.resolve(['Shoegaze', 'Math Rock'])
    expect(await pending).toEqual([
      ['Shoegaze', 'Math Rock'],
      ['Shoegaze', 'Math Rock'],
      ['Shoegaze', 'Math Rock'],
      ['Shoegaze', 'Math Rock'],
    ])
    expect(await cache.get()).toEqual(['Shoegaze', 'Math Rock'])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('prevents stale retention or clobbering when cleared while a load is in flight', async () => {
    const staleGate = deferred<string[]>()
    const freshGate = deferred<string[]>()
    const load = vi.fn<() => Promise<string[]>>()
      .mockReturnValueOnce(staleGate.promise)
      .mockReturnValueOnce(freshGate.promise)
    const cache = createDistinctGenreCache({ load, ttlMs: () => 60_000 })

    const staleReq = cache.get()
    expect(load).toHaveBeenCalledTimes(1)

    // Clear while stale load is in flight, then start and finish a fresh load before stale resolves.
    cache.clear()
    const freshReq = cache.get()
    expect(load).toHaveBeenCalledTimes(2)
    freshGate.resolve(['Fresh Genre'])
    expect(await freshReq).toEqual(['Fresh Genre'])

    staleGate.resolve(['Stale Genre'])
    expect(await staleReq).toEqual(['Stale Genre'])

    // Stale completion did not overwrite the fresh cache.
    expect(await cache.get()).toEqual(['Fresh Genre'])
    expect(load).toHaveBeenCalledTimes(2)

    // Clear while in flight with no overlapping fresh load: stale completion does not populate cache.
    cache.clear()
    const soloGate = deferred<string[]>()
    load.mockReturnValueOnce(soloGate.promise).mockResolvedValueOnce(['Fresh After Solo'])
    const soloReq = cache.get()
    cache.clear()
    soloGate.resolve(['Stale Solo'])
    expect(await soloReq).toEqual(['Stale Solo'])
    expect(await cache.get()).toEqual(['Fresh After Solo'])
    expect(load).toHaveBeenCalledTimes(4)
  })

  it('releases coalesced waiters on error and recovers cleanly on the next call', async () => {
    const gate = deferred<string[]>()
    const load = vi.fn<() => Promise<string[]>>()
      .mockReturnValueOnce(gate.promise)
      .mockResolvedValueOnce(['Recovered Genre'])
    const cache = createDistinctGenreCache({ load, ttlMs: () => 60_000 })

    const settled = Promise.allSettled([cache.get(), cache.get()])
    expect(load).toHaveBeenCalledTimes(1)
    gate.reject(new Error('db timeout'))
    const [first, second] = await settled
    expect(first.status).toBe('rejected')
    expect(second.status).toBe('rejected')
    expect((first as PromiseRejectedResult).reason).toMatchObject({ message: 'db timeout' })
    expect((second as PromiseRejectedResult).reason).toMatchObject({ message: 'db timeout' })

    expect(await cache.get()).toEqual(['Recovered Genre'])
    expect(await cache.get()).toEqual(['Recovered Genre'])
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('returns all rows and coalesces when over row or char budget without retaining after completion', async () => {
    // 1. Over row budget: concurrent callers coalesce and receive every row, but result is not retained.
    const rowGate = deferred<string[]>()
    const overRows = ['a', 'b', 'c', 'd-past-row-cap']
    const rowLoad = vi.fn<() => Promise<string[]>>()
      .mockReturnValueOnce(rowGate.promise)
      .mockResolvedValueOnce(overRows)
    const rowCache = createDistinctGenreCache({ load: rowLoad, ttlMs: () => 60_000, maxRows: 3, maxChars: 1024 })

    const concRows = Promise.all([rowCache.get(), rowCache.get()])
    expect(rowLoad).toHaveBeenCalledTimes(1)
    rowGate.resolve(overRows)
    expect(await concRows).toEqual([overRows, overRows])
    expect(await rowCache.get()).toEqual(overRows)
    expect(rowLoad).toHaveBeenCalledTimes(2)

    // 2. Over cumulative char budget (within row budget): returns all rows, does not retain.
    const overChars = ['123456', '789012', 'past-char-cap']
    const charLoad = vi.fn(async () => overChars)
    const charCache = createDistinctGenreCache({ load: charLoad, ttlMs: () => 60_000, maxRows: 10, maxChars: 15 })

    expect(await charCache.get()).toEqual(overChars)
    expect(await charCache.get()).toEqual(overChars)
    expect(charLoad).toHaveBeenCalledTimes(2)
  })
})
