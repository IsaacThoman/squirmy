import type { ServerEvent } from '@squirmy/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FetchStatusStore, READY_MS } from './fetch-status'

type Update = Extract<ServerEvent, { type: 'acquisition.updated' }>
const update = (status: Update['status'], trackId: string | null = 'song'): Update => ({ type: 'acquisition.updated', jobId: 'job', trackId, status })

afterEach(() => { vi.useRealTimers() })

describe('FetchStatusStore', () => {
  it('follows a fetch from waiting to ready, and then says nothing', () => {
    vi.useFakeTimers()
    const store = new FetchStatusStore()
    const listener = vi.fn()
    store.subscribe(listener)
    const heard = (['resolving', 'queued', 'downloading', 'importing', 'completed'] as const).map(status => {
      store.update(update(status))
      return store.get('song')
    })
    expect(heard).toEqual(['waiting', 'waiting', 'getting', 'getting', 'ready'])
    expect(listener).toHaveBeenCalledTimes(3)
    expect(store.get('another')).toBeNull()
    vi.advanceTimersByTime(READY_MS)
    expect(store.get('song')).toBeNull()
  })

  it('keeps a failure until the song is asked for again', () => {
    vi.useFakeTimers()
    const store = new FetchStatusStore()
    store.update(update('failed'))
    vi.advanceTimersByTime(READY_MS * 10)
    expect(store.get('song')).toBe('failed')
    store.update(update('resolving'))
    expect(store.get('song')).toBe('waiting')
  })

  it('leaves a new fetch alone when the last one’s Ready runs out, and a job with no song', () => {
    vi.useFakeTimers()
    const store = new FetchStatusStore()
    store.update(update('completed'))
    store.update(update('downloading'))
    vi.advanceTimersByTime(READY_MS)
    expect(store.get('song')).toBe('getting')
    const listener = vi.fn()
    store.subscribe(listener)
    store.update(update('downloading', null))
    expect(listener).not.toHaveBeenCalled()
  })
})
