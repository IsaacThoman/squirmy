import type { QueueEntry } from '@squirmy/contracts'
import { describe, expect, it } from 'vitest'
import { AUTOPLAY_BATCH, AUTOPLAY_EXCLUDE, AUTOPLAY_EXCLUDE_PLAYED, AUTOPLAY_LOW_WATER, autoplayRequest } from './autoplay.js'

const entry = (trackId: string, overrides: Partial<QueueEntry> = {}): QueueEntry =>
  ({ id: `e-${trackId}`, trackId, albumId: null, durationMs: 1, state: 'ready', ...overrides } as QueueEntry)
const entries = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => entry(`${prefix}${index}`))
const session = (overrides: Partial<Parameters<typeof autoplayRequest>[0]> = {}) => ({
  autoplay: true, current: entry('now'), manual: [] as QueueEntry[], queue: [] as QueueEntry[], history: [] as QueueEntry[], autoplayQueue: [] as QueueEntry[], ...overrides,
})

describe('autoplayRequest', () => {
  it('asks however long the queue is, seeded from the tracks just before the suggestions', () => {
    const queue = entries('q', 30)
    const request = autoplayRequest(session({ queue, history: entries('h', 5) }))
    expect(request?.seeds).toEqual(queue.slice(-10).map(item => item.trackId))
    expect(request?.exclude).toEqual(['h0', 'h1', 'h2', 'h3', 'h4', 'now', ...queue.map(item => item.trackId)])
    expect(request?.limit).toBe(AUTOPLAY_BATCH)
    expect(request?.instantFirst).toBe(true)
  })

  it('reaches back into the history when the queue is short, most recent last', () => {
    const request = autoplayRequest(session({ queue: entries('q', 2), history: entries('h', 12) }))
    expect(request?.seeds).toEqual(['h5', 'h6', 'h7', 'h8', 'h9', 'h10', 'h11', 'now', 'q0', 'q1'])
  })

  it('keeps out only the end of a very long queue, and what played last', () => {
    const queue = entries('q', AUTOPLAY_EXCLUDE + 100)
    const history = entries('h', AUTOPLAY_EXCLUDE_PLAYED + 20)
    const request = autoplayRequest(session({ queue, history }))
    expect(request?.exclude).toHaveLength(AUTOPLAY_EXCLUDE_PLAYED + 1 + AUTOPLAY_EXCLUDE)
    expect(request?.exclude[0]).toBe('h20')
    expect(request?.exclude.at(-1)).toBe(queue.at(-1)!.trackId)
  })

  it('asks for nothing with autoplay off, nothing playing, or suggestions above low water', () => {
    expect(autoplayRequest(session({ autoplay: false }))).toBeNull()
    expect(autoplayRequest(session({ current: null }))).toBeNull()
    expect(autoplayRequest(session({ autoplayQueue: entries('s', AUTOPLAY_LOW_WATER + 1) }))).toBeNull()
  })

  it('tops up when playable suggestions reach low water, seeding from autoplayQueue and skipping instantFirst', () => {
    const existing = entries('a', AUTOPLAY_LOW_WATER)
    const request = autoplayRequest(
      session({ history: entries('h', 8), autoplayQueue: [...existing, entry('bad', { state: 'failed' }), entry('blk', { blocked: true })] }),
      new Set(['dismissed1']),
    )
    expect(request).toEqual({
      seeds: ['h4', 'h5', 'h6', 'h7', 'now', ...existing.map(item => item.trackId)],
      exclude: ['h0', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'now', ...existing.map(item => item.trackId), 'bad', 'blk', 'dismissed1'],
      limit: AUTOPLAY_BATCH - AUTOPLAY_LOW_WATER,
      instantFirst: false,
    })
  })

  it('seeds from the songs queued by hand before the rest of the context', () => {
    const request = autoplayRequest(session({ manual: [entry('m')], queue: [entry('q')] }))
    expect(request?.seeds).toEqual(['now', 'm', 'q'])
    expect(request?.exclude).toEqual(['now', 'm', 'q'])
  })

  it('names a track once, though the queue repeats it', () => {
    expect(autoplayRequest(session({ queue: [entry('now'), entry('a'), entry('a')] }))?.exclude).toEqual(['now', 'a'])
  })
})
