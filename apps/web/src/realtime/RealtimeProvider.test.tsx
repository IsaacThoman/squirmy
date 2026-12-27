import { queryKeys } from '@squirmy/contracts/runtime'
import type { EntityChange } from '@squirmy/contracts'
import { QueryObserver } from '@tanstack/react-query'
import { act, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppRoutes } from '@/App'
import { album, track } from '@/fixtures/catalog'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import { BATCH_MS } from './RealtimeProvider'

const demo = track('night-swimming-demo')
const resultRows = () => { const list = screen.queryByRole('list', { name: /^Results for/ }); return list ? within(list).getAllByRole('listitem') : [] }
const rowOf = (title: string) => resultRows().find(item => within(item).queryByText(title) !== null)
// Availability now appears on the detail line. Compare the titles to track row order.
const rowOrder = () => resultRows().map(item => item.querySelector('span[dir=auto][title]')?.textContent)

afterEach(() => vi.useRealTimers())

describe('realtime changes', () => {
  it('grays out a song a fetch failed for where it is, without running the search again or moving a row', async () => {
    const { services, socket, api } = fakeServices()
    const { queryClient } = renderWithApp(<AppRoutes />, '/search?q=night swimming', services)
    await waitFor(() => expect(rowOf(demo.title)).toBeDefined())
    expect(rowOf(demo.title)!).not.toHaveAttribute('title', 'Not available')
    const searches = api.search.find.mock.calls.length
    const before = rowOrder()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    // What the server sends for every track any user's fetch ends with, many times a minute.
    const changes: EntityChange[] = [{ kind: 'availability', tracks: [{ id: demo.id, availability: 'none' }], albums: [] }]
    act(() => socket.serverEmit('changes', { changes }))
    // Unavailable as rows say it: faded, with "Not available" as their title and note.
    await waitFor(() => expect(rowOf(demo.title)!).toHaveAttribute('title', 'Not available'))
    expect(rowOf(demo.title)!).toHaveTextContent('Not available · Song · Mira Vale')

    expect(api.search.find.mock.calls.length).toBe(searches)
    expect(invalidate).not.toHaveBeenCalled()
    expect(rowOrder()).toEqual(before)
  })

  it('refetches only the page of an entity that changed, and closes one that is gone', async () => {
    const { services, socket, api } = fakeServices()
    const { queryClient } = renderWithApp(<AppRoutes />, '/', services)
    await screen.findByRole('heading', { name: 'Listen now' })
    const blue = album('blue-hour')
    queryClient.setQueryData(queryKeys.album(blue.id), await api.catalog.album(blue.id))
    queryClient.setQueryData(queryKeys.playlist('gone'), { id: 'gone' })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const reset = vi.spyOn(queryClient, 'resetQueries')

    act(() => socket.serverEmit('changes', { changes: [
      { kind: 'updated', entity: 'album', ids: [blue.id] },
      { kind: 'deleted', entity: 'playlist', ids: ['gone'] },
    ] satisfies EntityChange[] }))
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.album(blue.id) }))
    expect(reset).toHaveBeenCalledWith({ queryKey: queryKeys.playlist('gone') })
    expect(invalidate).toHaveBeenCalledTimes(1)
  })

  it('patches a heart or library mark from another device everywhere it is cached', async () => {
    const { services, socket } = fakeServices()
    const { queryClient } = renderWithApp(<AppRoutes />, '/', services)
    await screen.findByRole('heading', { name: 'Listen now' })
    queryClient.setQueryData(['somewhere'], { items: [{ ...demo, liked: false, inLibrary: false, library: null }] })
    act(() => socket.serverEmit('changes', { changes: [
      { kind: 'patch', entity: 'track', id: demo.id, fields: { liked: true, inLibrary: true, library: 'saved' } },
    ] satisfies EntityChange[] }))
    await waitFor(() => expect(queryClient.getQueryData<{ items: typeof demo[] }>(['somewhere'])!.items[0]).toMatchObject({ liked: true, inLibrary: true, library: 'saved' }))
  })

  it('refetches each invalidated query once per burst', async () => {
    const { services, socket } = fakeServices()
    const { queryClient } = renderWithApp(<AppRoutes />, '/', services)
    await screen.findByRole('heading', { name: 'Listen now' })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    vi.useFakeTimers()
    act(() => {
      for (let n = 0; n < 30; n++) socket.serverEmit('invalidate', { keys: [queryKeys.libraryAlbums(), queryKeys.library(), queryKeys.home()] })
    })
    expect(invalidate).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(BATCH_MS))
    expect(invalidate.mock.calls).toEqual([[{ queryKey: queryKeys.library() }], [{ queryKey: queryKeys.home() }]])
  })

  it('trims multi-page infinite queries to page 1 on invalidation and reconnect, and skips immutable lyrics and setup-status', async () => {
    const { services, socket, api } = fakeServices()
    // 50 items per page so the virtualized list does not immediately trigger onEndReached for page 2.
    const likedPages = Array.from({ length: 10 }, (_, page) => ({
      items: Array.from({ length: 50 }, (_, row) => ({
        ...demo,
        id: `00000000-0000-4000-8000-${String(page * 50 + row).padStart(12, '0')}`,
      })),
      nextCursor: page < 9 ? `cursor-${page + 1}` : null,
    }))
    let pageCalls = 0
    api.userdata.likes.mockImplementation((async (_type?: string, { cursor }: { cursor?: string } = {}) => {
      pageCalls++
      const idx = cursor ? Number(cursor.split('-')[1]) : 0
      return likedPages[idx]!
    }) as never)
    const { queryClient } = renderWithApp(<AppRoutes />, '/liked', services)
    await waitFor(() => expect(pageCalls).toBeGreaterThanOrEqual(1))

    // Seed 10 pages into `likes/track` plus cached `lyrics` (staleTime: Infinity) and `setup-status`.
    queryClient.setQueryData([...queryKeys.likes(), 'track'], {
      pages: likedPages,
      pageParams: likedPages.map((_, i) => (i === 0 ? undefined : `cursor-${i}`)),
    })
    const lyricsFetcher = vi.fn(async () => ({ trackId: demo.id, source: 'lrclib', pending: false, instrumental: false, plain: 'la', synced: null, lines: [] }))
    const setupFetcher = vi.fn(async () => ({ needsSetup: false }))
    const lyricsObs = new QueryObserver(queryClient, { queryKey: queryKeys.lyrics(demo.id), queryFn: lyricsFetcher, staleTime: Infinity })
    const unsubLyrics = lyricsObs.subscribe(() => {})
    await lyricsObs.refetch()
    const setupObs = new QueryObserver(queryClient, { queryKey: ['setup-status'], queryFn: setupFetcher })
    const unsubSetup = setupObs.subscribe(() => {})
    await setupObs.refetch()
    lyricsFetcher.mockClear()
    setupFetcher.mockClear()

    // 1) Heart click invalidation trims 10 pages -> 1 page refetch instead of walking all 10 pages.
    pageCalls = 0
    act(() => socket.serverEmit('invalidate', { keys: [queryKeys.likes()] }))
    await waitFor(() => expect(pageCalls).toBe(1))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(pageCalls).toBe(1)

    // 2) Reconnect trims 10 pages -> 1 page and never refetches lyrics or setup-status.
    queryClient.setQueryData([...queryKeys.likes(), 'track'], {
      pages: likedPages,
      pageParams: likedPages.map((_, i) => (i === 0 ? undefined : `cursor-${i}`)),
    })
    pageCalls = 0
    act(() => {
      socket.connected = false
      socket.serverEmit('disconnect', 'transport close')
      socket.connect()
    })
    await waitFor(() => expect(pageCalls).toBe(1))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(pageCalls).toBe(1)
    expect(lyricsFetcher).not.toHaveBeenCalled()
    expect(setupFetcher).not.toHaveBeenCalled()
    unsubLyrics()
    unsubSetup()
  })

  it('skips invalidating sync-covered catalog queries on reconnect when server seq has not advanced', async () => {
    const { services, socket, api } = fakeServices()
    const syncChanges = vi.fn(async ({ since }: { since: string }) => ({
      seq: since, resync: false, library: null, liked: null,
      albums: [], artists: [], playlists: [], mixes: [], tracks: [], likes: [],
      removedAlbums: [], removedArtists: [], removedPlaylists: [], removedMixes: [],
    }))
    ;(api as unknown as { sync: { changes: typeof syncChanges } }).sync = { changes: syncChanges }
    renderWithApp(<AppRoutes />, '/liked', services)
    await waitFor(() => expect(api.userdata.likes).toHaveBeenCalled())

    act(() => socket.serverEmit('changes', { changes: [], seq: '100' }))
    api.userdata.likes.mockClear()
    api.userdata.playlists.mockClear()

    act(() => {
      socket.connected = false
      socket.serverEmit('disconnect', 'transport close')
      socket.connect()
    })
    await waitFor(() => expect(syncChanges).toHaveBeenCalledWith({ since: '100' }))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(api.userdata.likes).not.toHaveBeenCalled()
    expect(api.userdata.playlists).not.toHaveBeenCalled()
  })
})
