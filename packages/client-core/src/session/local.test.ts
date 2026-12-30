import type { QueueEntry } from '@squirmy/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeEngine, type ResolvedPlayback } from '../engine.js'
import type { ExternalPlay } from '../external/types.js'
import { SessionClient } from './client.js'
import { LocalSessionTransport, type LocalSessionOptions } from './local.js'

const track = (n: number) => ({ trackId: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'), durationMs: 100_000 })
const settle = () => vi.advanceTimersByTimeAsync(0)

function setup(options: LocalSessionOptions = {}, failFirstOpen = false) {
  const reports: ExternalPlay[] = []
  const transport = new LocalSessionTransport({ report: play => reports.push(play), ...options })
  const engine = new FakeEngine()
  engine.durationMs = track(1).durationMs
  const resolvePlayback = vi.fn(async (item: QueueEntry): Promise<ResolvedPlayback> => ({
    trackId: item.trackId, albumId: null, fileId: item.trackId,
    url: 'https://music.test/subpath/rest/stream?id=' + item.trackId, expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    profile: 'original', mime: 'audio/flac', codec: 'flac', transcoded: false, lossless: true,
    durationMs: item.durationMs, bytes: null, sampleRate: 44100, bitDepth: null, bitrate: null,
    normalization: null, timing: null, transcodeReason: null,
    source: { codec: 'flac', lossless: true, sampleRate: 44100, channels: 2, versionId: null, bytes: null, bitDepth: null, bitrate: null },
  }))
  if (failFirstOpen) resolvePlayback.mockRejectedValueOnce(new Error('Server unreachable'))
  const onLoadError = vi.fn()
  const client = new SessionClient({
    device: { id: 'phone-001', name: 'My phone', kind: 'ios' }, transport,
    player: { engine, resolvePlayback, onLoadError, baseUrl: 'https://music.test/subpath' }, reportIntervalMs: 15_000,
  })
  client.start()
  const play = (...ids: number[]) => client.dispatch({ type: 'playTracks', tracks: ids.map(track), seed: 42 })
  return { client, engine, reports, play, transport, resolvePlayback, onLoadError }
}

describe('device-local session', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
  })
  afterEach(() => vi.useRealTimers())

  it('keeps local controls available without a socket and advances into a preload exactly once', async () => {
    const { client, play, reports, engine } = setup()
    expect(client.getSnapshot()).toMatchObject({ connection: 'online', canDetach: false, canJam: false, canSetRate: true, canUndo: true })
    expect(await client.detach()).toEqual({ ok: false, error: 'unsupported' })
    play(1, 2, 3)
    await settle()
    expect(engine.loaded?.url).toBe('https://music.test/subpath/rest/stream?id=' + track(1).trackId)
    expect(client.dispatch({ type: 'transfer', deviceId: 'unavailable' })).toBeNull()
    expect(engine.getStatus().state).toBe('playing')
    expect(engine.preloaded?.entryId).toBe(client.getSnapshot().queue.queue[0]?.id)
    expect(reports).toMatchObject([{ state: 'playing', trackId: track(1).trackId }])
    await vi.advanceTimersByTimeAsync(100_000)
    engine.finish()
    await settle()
    expect(client.getSnapshot().session.current?.trackId).toBe(track(2).trackId)
    expect(client.getSnapshot().queue.queue.map(item => item.trackId)).toEqual([track(3).trackId])
    expect(reports.filter(item => item.state === 'stopped')).toMatchObject([{ trackId: track(1).trackId, listenedMs: 100_000, positionMs: 100_000 }])
    expect(reports.at(-1)).toMatchObject({ state: 'playing', trackId: track(2).trackId })
    expect(client.save().pending).toEqual([])
    client.dispose()
    expect(reports.at(-1)).toMatchObject({ state: 'stopped', trackId: track(2).trackId })
  })

  it('counts elapsed listening without seek jumps, pauses or stalls, including a skip at the end of the queue', async () => {
    const { client, engine, reports, play } = setup()
    play(1)
    await vi.advanceTimersByTimeAsync(3200)
    client.dispatch({ type: 'seek', positionMs: 60_000 })
    await vi.advanceTimersByTimeAsync(1500)
    client.dispatch({ type: 'pause' })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(reports.at(-1)).toMatchObject({ state: 'paused', listenedMs: 4700, positionMs: 61_500 })
    client.dispatch({ type: 'play' })
    await vi.advanceTimersByTimeAsync(2000)
    engine.buffer()
    await vi.advanceTimersByTimeAsync(24_000)
    expect(client.getSnapshot().session.stalled).toBe(true)
    engine.resume()
    await vi.advanceTimersByTimeAsync(1000)
    client.dispatch({ type: 'next' })
    await settle()
    expect(reports.at(-1)).toMatchObject({ state: 'stopped', listenedMs: 7700, positionMs: 64_500 })
    client.dispose()
    expect(reports.filter(item => item.state === 'stopped')).toHaveLength(1)
  })

  it('restores paused, preserving shuffle, queue, exact position and manual tracks after an account switch', async () => {
    const { client, play } = setup()
    play(1, 2, 3)
    client.dispatch({ type: 'setShuffle', value: true, seed: 10 })
    client.dispatch({ type: 'enqueue', tracks: [track(4)], placement: 'next' })
    await vi.advanceTimersByTimeAsync(5123)
    const saved = client.save()
    client.dispose()
    await vi.advanceTimersByTimeAsync(3600_000)
    const restored = setup({ restore: saved })
    await settle()
    expect(restored.client.getSnapshot().session).toMatchObject({ playing: false, shuffle: true, positionMs: 5123 })
    expect(restored.client.getSnapshot().queue).toEqual(saved.queue)
    expect(restored.engine.getStatus()).toMatchObject({ state: 'paused', positionMs: 5123 })
    expect(restored.reports).toEqual([])
    restored.client.dispatch({ type: 'play' })
    await settle()
    restored.engine.finish()
    await settle()
    expect(restored.client.getSnapshot().session.current?.trackId).toBe(track(4).trackId)
    restored.client.dispose()
  })

  it('keeps a synchronous pause, rate changes and a replay of the last track in separate reports', async () => {
    let slip = 0
    const { client, play, reports } = setup({ now: () => Date.now() + slip })
    play(1)
    await vi.advanceTimersByTimeAsync(2000)
    client.dispatch({ type: 'setRate', rate: 2 })
    await vi.advanceTimersByTimeAsync(2000)
    slip = 1
    client.dispatch({ type: 'pause' })
    await settle()
    expect(reports.at(-1)).toMatchObject({ state: 'paused', listenedMs: 6002 })
    await vi.advanceTimersByTimeAsync(6000)
    client.dispatch({ type: 'play' })
    await vi.advanceTimersByTimeAsync(2000)
    client.dispatch({ type: 'next' })
    await settle()
    expect(reports.at(-1)).toMatchObject({ state: 'stopped', listenedMs: 10002 })
    client.dispatch({ type: 'play' })
    await settle()
    expect(reports.at(-1)).toMatchObject({ state: 'playing', listenedMs: 0, positionMs: 0 })
    client.dispose()
  })

  it('leaves an unavailable paused restore alone until Play, then tries the same song', async () => {
    const first = setup()
    first.play(1, 2)
    await vi.advanceTimersByTimeAsync(6000)
    const restore = first.client.save()
    first.client.dispose()
    const { resolvePlayback, onLoadError, client, engine } = setup({ restore }, true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(resolvePlayback).toHaveBeenCalledTimes(1)
    expect(onLoadError).not.toHaveBeenCalled()
    expect(client.getSnapshot().session).toMatchObject({ playing: false, current: { trackId: track(1).trackId }, positionMs: 6000 })
    client.dispatch({ type: 'play' })
    await settle()
    expect(engine.getStatus()).toMatchObject({ state: 'playing', positionMs: 6000 })
    client.dispose()
  })

  it('undoes a queue change without rewinding playback and enforces a sleep timer', async () => {
    const { client, play, engine } = setup()
    play(1, 2)
    const id = client.dispatch({ type: 'enqueue', tracks: [track(3)], placement: 'last' })
    await vi.advanceTimersByTimeAsync(2000)
    client.dispatch({ type: 'undo', commandId: id! })
    expect(client.getSnapshot().queue.manual).toHaveLength(0)
    expect(client.getPositionMs()).toBe(2000)
    client.dispatch({ type: 'setSleepTimer', timer: { kind: 'time', durationMs: 3000 } })
    await vi.advanceTimersByTimeAsync(3001)
    expect(client.getSnapshot().session.playing).toBe(false)
    expect(client.getSnapshot().session.sleepTimer).toBeUndefined()
    expect(engine.getStatus().state).toBe('paused')
    client.dispose()
  })

  it('undoes several edits by id across an advance, leaving later additions and radio intact', async () => {
    const { client, play, engine } = setup({ suggest: async () => [track(5)] })
    play(1, 2, 3)
    const entries = client.getSnapshot().queue.queue
    const removed = entries.map(({ id }) => client.dispatch({ type: 'removeFromQueue', entryId: id })!)
    client.dispatch({ type: 'enqueue', tracks: [track(4), track(6)], placement: 'last' })
    await settle()
    engine.finish()
    await settle()
    for (const commandId of removed.reverse()) client.dispatch({ type: 'undo', commandId })
    await settle()
    const { session, queue } = client.getSnapshot()
    expect(session.current?.trackId).toBe(track(4).trackId)
    expect(queue.queue).toEqual(entries)
    expect(queue.manual.map(item => item.trackId)).toEqual([track(6).trackId])
    expect(queue.autoplayQueue.map(item => item.trackId)).toEqual([track(5).trackId])
    client.dispose()
  })

  it('refreshes autoplay at queue end, deduplicates suggestions and ignores stale replies', async () => {
    let resolve!: (tracks: ReturnType<typeof track>[]) => void
    const first = new Promise<ReturnType<typeof track>[]>(done => { resolve = done })
    const suggest = vi.fn().mockReturnValueOnce(first).mockResolvedValue([track(2), track(3), track(3)])
    const { client, play, engine } = setup({ suggest })
    play(1)
    play(2)
    await settle()
    resolve([track(4)])
    await settle()
    expect(client.getSnapshot().queue.autoplayQueue.map(item => item.trackId)).toEqual([track(3).trackId])
    engine.finish()
    await settle()
    expect(client.getSnapshot().session.current).toMatchObject({ autoplay: true, trackId: track(3).trackId })
    client.dispose()
  })

  it('can request suggestions again for an offline seed when the server returns', async () => {
    const suggest = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([track(2)])
    const { client, play, transport } = setup({ suggest })
    play(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(suggest).toHaveBeenCalledOnce()
    transport.retrySuggestions()
    await settle()
    expect(client.getSnapshot().queue.autoplayQueue.map(item => item.trackId)).toEqual([track(2).trackId])
    client.dispose()
  })

  it('tops up autoplay continuously at low water, keeping existing entry ids and excluding dismissed tracks', async () => {
    const batch = (from: number, count: number) => Array.from({ length: count }, (_, index) => track(from + index))
    const suggest = vi.fn()
      .mockResolvedValueOnce(batch(2, 10))
      .mockResolvedValueOnce([track(7), ...batch(12, 8)])
    const { client, play, engine } = setup({ suggest })
    play(1)
    await settle()
    const initial = client.getSnapshot().queue.autoplayQueue
    expect(initial).toHaveLength(10)
    expect(suggest).toHaveBeenCalledWith(track(1).trackId)

    // Remove five suggestions so playable count hits low water (5): top-up keeps surviving ids and omits removed track 7.
    for (const entry of initial.slice(5)) client.dispatch({ type: 'removeFromQueue', entryId: entry.id })
    await settle()
    expect(suggest).toHaveBeenCalledTimes(2)
    expect(suggest).toHaveBeenLastCalledWith(track(6).trackId)
    const topped = client.getSnapshot().queue.autoplayQueue
    expect(topped).toHaveLength(10)
    expect(topped.slice(0, 5).map(entry => entry.id)).toEqual(initial.slice(0, 5).map(entry => entry.id))
    expect(topped.map(entry => entry.trackId)).toEqual([...batch(2, 5), ...batch(12, 5)].map(item => item.trackId))

    engine.finish()
    await settle()
    expect(client.getSnapshot().session.current?.id).toBe(initial[0]!.id)
    client.dispose()
  })

  it('preserves undo album order across shuffle, repeat-one and clearHistory for remove and move to manual', async () => {
    for (const moveToManual of [false, true]) {
      const { client, engine } = setup()
      client.dispatch({ type: 'playTracks', tracks: [1, 2, 3, 2, 4].map(track), startIndex: 1, seed: 1, shuffle: false })
      client.dispatch({ type: 'setRepeat', value: 'one' })
      await settle()
      const targetId = client.getSnapshot().queue.queue[0]!.id // track 3
      const editId = moveToManual
        ? client.dispatch({ type: 'moveInQueue', entryId: targetId, toList: 'manual', toIndex: 0 })!
        : client.dispatch({ type: 'removeFromQueue', entryId: targetId })!
      client.dispatch({ type: 'setShuffle', value: true, seed: 7 })
      await settle()
      engine.finish()
      await settle()
      engine.finish()
      await settle()
      client.dispatch({ type: 'clearHistory' })
      client.dispatch({ type: 'undo', commandId: editId })
      client.dispatch({ type: 'setShuffle', value: false, seed: 0 })
      await settle()
      const { session, queue } = client.getSnapshot()
      expect(session.current?.trackId).toBe(track(2).trackId)
      expect(queue.playedInCycle.map(e => e.trackId)).toEqual([track(1).trackId])
      expect(queue.playedInCycle[0]?.skipped).toBe(true)
      expect(queue.queue.map(e => e.trackId)).toEqual([track(3).trackId, track(2).trackId, track(4).trackId])
      expect(queue.manual).toEqual([])
      client.dispose()
    }
  })
})
