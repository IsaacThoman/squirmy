import { queryKeys } from '@squirmy/contracts/runtime'
import type { AlbumDetail } from '@squirmy/contracts'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { album, likedTracks } from '@/fixtures/catalog'
import { fakeServices } from '@/test/fake-services'
import { createQueryClient } from './query-client'
import { likedTracksKey, TRACK_LIST_FOLLOW_MS, useAlbum, useCustomMixes, useLikedSummary } from './queries'
import { ServicesContext } from './services'

describe('useAlbum', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('asks again with wait for a minute while the songs are looked up, and for another minute after Check again', async () => {
    const { services, api } = fakeServices()
    const pending: AlbumDetail = { ...album('low-tide'), discs: [], trackCount: 0, ownedTrackCount: 0, durationMs: 0, detailPending: true }
    api.catalog.album.mockResolvedValue(pending)
    const client = createQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ServicesContext value={services}><QueryClientProvider client={client}>{children}</QueryClientProvider></ServicesContext>
    )
    const { result } = renderHook(() => useAlbum(pending.id), { wrapper })

    await act(() => vi.advanceTimersByTimeAsync(TRACK_LIST_FOLLOW_MS + 10_000))
    const spent = api.catalog.album.mock.calls.length
    // A server that answers at once is asked about once a second, always with wait.
    expect(spent).toBeGreaterThan(10)
    expect(spent).toBeLessThan(70)
    expect(api.catalog.album).toHaveBeenLastCalledWith(pending.id, { wait: expect.any(Number) }, { signal: expect.anything() })
    // The minute is over: nothing more is asked by itself.
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(api.catalog.album).toHaveBeenCalledTimes(spent)

    await act(async () => { await result.current.refetch() })
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(api.catalog.album.mock.calls.length).toBeGreaterThan(spent + 2)
  })
})

describe('useCustomMixes', () => {
  it('calls api.radio.mixes once without looping even if nextCursor is present', async () => {
    const { services, api } = fakeServices()
    api.radio.mixes.mockResolvedValue({ items: [], nextCursor: 'unexpected-cursor' })
    const client = createQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ServicesContext value={services}><QueryClientProvider client={client}>{children}</QueryClientProvider></ServicesContext>
    )
    const { result } = renderHook(() => useCustomMixes(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(api.radio.mixes).toHaveBeenCalledOnce()
  })
})

describe('useLikedSummary', () => {
  it('prefetches page 1 without registering an active infinite observer, and skips off-screen refetches when already 100+', async () => {
    const { services, api } = fakeServices()
    api.userdata.likes.mockResolvedValue({ items: likedTracks, nextCursor: 'page-2' })
    const client = createQueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ServicesContext value={services}><QueryClientProvider client={client}>{children}</QueryClientProvider></ServicesContext>
    )
    const { result } = renderHook(() => useLikedSummary(), { wrapper })
    await waitFor(() => expect(result.current).toEqual({ count: likedTracks.length, hasMore: true }))

    // The underlying infinite query has zero active observers.
    const query = client.getQueryCache().find({ queryKey: likedTracksKey, exact: true })
    expect(query?.getObserversCount()).toBe(0)

    // Invalidating likes while off-screen triggers 0 HTTP requests when `hasMore` is already true.
    api.userdata.likes.mockClear()
    await client.invalidateQueries({ queryKey: queryKeys.likes() })
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(api.userdata.likes).not.toHaveBeenCalled()
  })
})
