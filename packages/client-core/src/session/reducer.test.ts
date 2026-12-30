import { COMMAND_TRACK_LIMIT, type QueueEntry, QUEUE_LIMIT, type QueueSeed, SessionQueue, SessionState } from '@squirmy/contracts'
import { describe, expect, it } from 'vitest'
import {
  type AnySessionCommand,
  createInitialSession,
  CYCLE_LIMIT,
  HISTORY_LIMIT,
  joinSession,
  peekNextEntry,
  positionAt,
  PREVIOUS_DISPLAY_LIMIT,
  queueBehind,
  queueChanged,
  reduceParsedSession,
  reduceSession,
  type Session,
  splitSession,
} from './reducer.js'
import { sleepRemainingMs } from './sleep.js'
import { applyUndo, undoStepFor, updateUndoStack, type UndoStep } from './undo.js'

const track = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const album = track(999)
const seed = (n: number, extra: Partial<QueueSeed> = {}): QueueSeed => ({ trackId: track(n), albumId: album, durationMs: 200_000, ...extra })
const seeds = (...ns: number[]) => ns.map(n => seed(n))

let commandCounter = 0
function run(session: Session, command: AnySessionCommand, now = 1000, deviceId = 'phone'): Session {
  commandCounter += 1
  return reduceSession(session, { command, now, commandId: `c${commandCounter}`, deviceId })
}

/** Plays tracks 1..count at t=0 on `phone`. */
function playing(count = 5, extra: Partial<Extract<AnySessionCommand, { type: 'playTracks' }>> = {}): Session {
  return run(createInitialSession(), { type: 'playTracks', tracks: seeds(...range(1, count)), seed: 1, ...extra }, 0)
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const trackNumbers = (entries: QueueEntry[]) => entries.map(entry => Number(entry.trackId.slice(-12)))
const currentTrack = (session: Session) => session.current && Number(session.current.trackId.slice(-12))

describe('playback speed', () => {
  it('defaults older session state to normal speed', () => {
    const { rate, ...state } = splitSession(playing()).state
    expect(rate).toBe(1)
    expect(SessionState.parse(state).rate).toBe(1)
  })

  it('anchors the old position before applying a new rate', () => {
    const slow = run(playing(), { type: 'setRate', rate: 0.5 }, 10_000)
    expect(positionAt(slow, 14_000)).toBe(12_000)
    const fast = run(slow, { type: 'setRate', rate: 2 }, 14_000)
    expect(fast).toMatchObject({ positionMs: 12_000, anchorAt: 14_000, rate: 2 })
    expect(positionAt(fast, 18_000)).toBe(20_000)
    expect(positionAt(fast, 200_000)).toBe(200_000)
    expect(run(fast, { type: 'setRate', rate: 2.1 }, 18_000)).toBe(fast)
  })

  it('scales only the sleep timers that follow the music', () => {
    let session = run(playing(2), { type: 'setRate', rate: 2 }, 0)
    session = run(session, { type: 'setSleepTimer', timer: { kind: 'track' } }, 0)
    expect(sleepRemainingMs(session, 5000)).toBe(95_000)
    session = run(session, { type: 'setSleepTimer', timer: { kind: 'queue' } }, 5000)
    expect(sleepRemainingMs(session, 5000)).toBe(195_000)
    session = run(session, { type: 'setSleepTimer', timer: { kind: 'time', durationMs: 300_000 } }, 5000)
    expect(sleepRemainingMs(session, 6000)).toBe(299_000)
  })

  it('keeps the rate through pause, seek, sync and a track boundary', () => {
    const fast = run(playing(2), { type: 'setRate', rate: 2 }, 0)
    const paused = run(fast, { type: 'pause' }, 3000)
    expect(positionAt(paused, 4000)).toBe(6000)
    const sought = run(paused, { type: 'seek', positionMs: 15_000 }, 5000)
    const resumed = run(sought, { type: 'play' }, 6000)
    expect(positionAt(resumed, 7000)).toBe(17_000)
    const synced = run(resumed, { type: 'syncPosition', entryId: fast.current!.id, positionMs: 18_000, stalled: true }, 7000)
    expect(positionAt(synced, 7500)).toBe(18_000)
    const next = run(resumed, { type: 'trackEnded', entryId: fast.current!.id }, 99_000)
    expect(next).toMatchObject({ rate: 2, positionMs: 0, anchorAt: 99_000 })
    expect(positionAt(next, 100_000)).toBe(2000)
  })
})

describe('reduceSession', () => {
  it('returns the same object for invalid and unknown commands', () => {
    const session = playing()
    expect(run(session, { type: 'seek', positionMs: -5 })).toBe(session)
    expect(run(session, { type: 'bogus' } as unknown as AnySessionCommand)).toBe(session)
    expect(run(session, { type: 'playTracks', tracks: [], seed: 1 })).toBe(session)
    expect(reduceSession(session, { command: { type: 'pause' }, now: Number.NaN, commandId: 'x' })).toBe(session)
  })

  describe('playTracks', () => {
    it('starts the first track and queues the rest', () => {
      const session = playing(3, { context: { type: 'album', id: album, title: 'A' } })
      expect(currentTrack(session)).toBe(1)
      expect(trackNumbers(session.queue)).toEqual([2, 3])
      expect(session).toMatchObject({ playing: true, positionMs: 0, anchorAt: 0, activeDeviceId: 'phone', playOrder: [], context: { id: album } })
    })

    it('starts at startIndex with the earlier tracks behind it, unplayed, without shuffle', () => {
      const session = playing(5, { startIndex: 2 })
      expect(currentTrack(session)).toBe(3)
      expect(trackNumbers(session.queue)).toEqual([4, 5])
      expect(trackNumbers(session.playedInCycle)).toEqual([1, 2])
      expect(session.history).toEqual([])
    })

    it('clamps startIndex', () => {
      expect(currentTrack(playing(3, { startIndex: 10 }))).toBe(3)
    })

    it('drops the suggestions made for what played before', () => {
      let session = run(playing(1), { type: 'setAutoplayQueue', tracks: seeds(50, 51) })
      session = run(session, { type: 'playTracks', tracks: seeds(50, 60), seed: 1 })
      expect(currentTrack(session)).toBe(50)
      expect(session.autoplayQueue).toEqual([])
    })

    it('marks the suggestions, and the mark goes with one as it plays and into the history', () => {
      let session = run(playing(1), { type: 'setAutoplayQueue', tracks: seeds(50, 51) })
      expect(session.autoplayQueue.every(entry => entry.autoplay)).toBe(true)
      expect(session.current!.autoplay).toBeUndefined()
      session = run(session, { type: 'next' })
      expect(currentTrack(session)).toBe(50)
      expect(session.current!.autoplay).toBe(true)
      session = run(session, { type: 'next' })
      expect(session.history.at(-1)!.autoplay).toBe(true)
    })

    it('derives entry ids from the command id', () => {
      const session = reduceSession(createInitialSession(), { command: { type: 'playTracks', tracks: seeds(1, 2), seed: 1 }, now: 0, commandId: 'abc' })
      expect([session.current!.id, ...session.queue.map(entry => entry.id)]).toEqual(['abc.0', 'abc.1'])
    })

    it('with shuffle and a start index, queues every other track in shuffled order', () => {
      const session = playing(6, { shuffle: true, startIndex: 3 })
      expect(currentTrack(session)).toBe(4)
      expect(trackNumbers(session.queue).sort()).toEqual([1, 2, 3, 5, 6])
      expect(session.shuffle).toBe(true)
      expect(session.playedInCycle).toEqual([])
      const collection = [session.current!, ...session.queue].sort((a, b) => a.trackId.localeCompare(b.trackId))
      expect(session.playOrder).toEqual(collection.map(entry => entry.id))
    })

    it('with shuffle and no start index, starts at the first of the shuffled order', () => {
      const a = playing(6, { shuffle: true, seed: 7 })
      const b = playing(6, { shuffle: true, seed: 7 })
      expect(currentTrack(a)).toBe(currentTrack(b))
      expect(trackNumbers(a.queue)).toEqual(trackNumbers(b.queue))
      expect(a.queue).toHaveLength(5)
    })

    it('moves the previous current entry to history and resets the cycle', () => {
      let session = playing(2)
      session = run(session, { type: 'next' })
      session = run(session, { type: 'playTracks', tracks: seeds(7), seed: 1 })
      expect(trackNumbers(session.history)).toEqual([1, 2])
      expect(session.playedInCycle).toEqual([])
    })

    it('starts a preparing entry stalled at 0', () => {
      const session = run(createInitialSession(), { type: 'playTracks', tracks: [seed(1, { state: 'preparing' })], seed: 1 })
      expect(session).toMatchObject({ playing: true, stalled: true, positionMs: 0 })
      expect(positionAt(session, 60_000)).toBe(0)
    })
  })

  describe('position', () => {
    it('advances from the anchor while playing and caps at the duration', () => {
      const session = playing()
      expect(positionAt(session, 5000)).toBe(5000)
      expect(positionAt(session, 10_000_000)).toBe(200_000)
    })

    it('does not cap when the duration is unknown', () => {
      const session = run(createInitialSession(), { type: 'playTracks', tracks: [seed(1, { durationMs: 0 })], seed: 1 }, 0)
      expect(positionAt(session, 500_000)).toBe(500_000)
    })

    it('is 0 without a current entry', () => {
      expect(positionAt(createInitialSession(), 5000)).toBe(0)
    })
  })

  describe('play and pause', () => {
    it('pause re-anchors at the current position', () => {
      const session = run(playing(), { type: 'pause' }, 4000)
      expect(session).toMatchObject({ playing: false, positionMs: 4000, anchorAt: 4000 })
      expect(positionAt(session, 9000)).toBe(4000)
    })

    it('play resumes from the paused position', () => {
      const session = run(run(playing(), { type: 'pause' }, 4000), { type: 'play' }, 6000)
      expect(session).toMatchObject({ playing: true, positionMs: 4000, anchorAt: 6000 })
    })

    it('play at the end restarts the track', () => {
      let session = run(createInitialSession(), { type: 'playTracks', tracks: seeds(1), seed: 1 }, 0)
      session = run(session, { type: 'trackEnded', entryId: session.current!.id }, 200_000)
      expect(session).toMatchObject({ playing: false, positionMs: 200_000 })
      expect(run(session, { type: 'play' }, 300_000)).toMatchObject({ playing: true, positionMs: 0, anchorAt: 300_000 })
    })

    it('play with nothing current starts the queue', () => {
      const session = run(createInitialSession(), { type: 'enqueue', tracks: seeds(1, 2), placement: 'last' })
      expect(session.current).toBeNull()
      const started = run(session, { type: 'play' })
      expect(currentTrack(started)).toBe(1)
      expect(started.playing).toBe(true)
    })

    it('are no-ops in the state they ask for', () => {
      const session = playing()
      expect(run(session, { type: 'play' })).toBe(session)
      const paused = run(session, { type: 'pause' })
      expect(run(paused, { type: 'pause' })).toBe(paused)
      expect(run(createInitialSession(), { type: 'play' })).toEqual(createInitialSession())
    })
  })

  describe('active device', () => {
    it('is claimed by the device that starts playback when none is active', () => {
      expect(playing().activeDeviceId).toBe('phone')
      const paused = run(playing(), { type: 'deviceLost', deviceId: 'phone' })
      expect(run(paused, { type: 'play' }, 2000, 'web').activeDeviceId).toBe('web')
    })

    it('is not claimed without a device id or without playback', () => {
      const queued = run(createInitialSession(), { type: 'enqueue', tracks: seeds(1), placement: 'last' }, 0, 'web')
      expect(queued.activeDeviceId).toBeNull()
      expect(reduceSession(createInitialSession(), { command: { type: 'playTracks', tracks: seeds(1), seed: 1 }, now: 0, commandId: 'x' }).activeDeviceId).toBeNull()
    })

    it('does not change when another device starts playback', () => {
      const paused = run(playing(), { type: 'pause' })
      expect(run(paused, { type: 'play' }, 2000, 'web').activeDeviceId).toBe('phone')
    })

    it('takes over from an away active device when another playable device starts playback', () => {
      const stalled = { ...playing(3), stalled: true }
      const fromTracks = reduceSession(stalled, {
        command: { type: 'playTracks', tracks: seeds(4, 5), seed: 1 },
        now: 2000,
        commandId: 'c1',
        deviceId: 'web',
        activeDeviceAway: true,
      })
      expect(fromTracks).toMatchObject({ activeDeviceId: 'web', playing: true, stalled: false })

      const fromQueue = reduceSession(stalled, {
        command: { type: 'playQueueEntry', entryId: stalled.queue[0]!.id },
        now: 2000,
        commandId: 'c2',
        deviceId: 'web',
        activeDeviceAway: true,
      })
      expect(fromQueue).toMatchObject({ activeDeviceId: 'web', playing: true, stalled: false })

      const fromNext = reduceSession(stalled, {
        command: { type: 'next' },
        now: 2000,
        commandId: 'c3',
        deviceId: 'web',
        activeDeviceAway: true,
      })
      expect(fromNext).toMatchObject({ activeDeviceId: 'web', playing: true, stalled: false })

      const fromPlayWhilePlaying = reduceSession(stalled, {
        command: { type: 'play' },
        now: 2000,
        commandId: 'c4',
        deviceId: 'web',
        activeDeviceAway: true,
      })
      expect(fromPlayWhilePlaying).toMatchObject({ activeDeviceId: 'web', playing: true, stalled: false, positionMs: 0, anchorAt: 2000 })

      const pausedStalled = run(stalled, { type: 'pause' }, 2000)
      const fromResume = reduceSession(pausedStalled, {
        command: { type: 'play' },
        now: 3000,
        commandId: 'c5',
        deviceId: 'web',
        activeDeviceAway: true,
      })
      expect(fromResume).toMatchObject({ activeDeviceId: 'web', playing: true, stalled: false })

      // Non-playback edits and pauses leave the away device active while it has time to return.
      const enqueued = reduceSession(stalled, {
        command: { type: 'enqueue', tracks: seeds(9), placement: 'last' },
        now: 2000,
        commandId: 'c6',
        deviceId: 'web',
        activeDeviceAway: true,
      })
      expect(enqueued.activeDeviceId).toBe('phone')

      const paused = reduceSession(stalled, {
        command: { type: 'pause' },
        now: 2000,
        commandId: 'c7',
        deviceId: 'web',
        activeDeviceAway: true,
      })
      expect(paused.activeDeviceId).toBe('phone')

      // A remote-only client (no deviceId) never claims playback, and an unsolicited playHere keeps its guard.
      const byRemote = reduceSession(stalled, {
        command: { type: 'playTracks', tracks: seeds(4), seed: 1 },
        now: 2000,
        commandId: 'c8',
        activeDeviceAway: true,
      })
      expect(byRemote.activeDeviceId).toBe('phone')

      const unsolicited = reduceSession(stalled, {
        command: { type: 'play', playHere: true },
        now: 2000,
        commandId: 'c9',
        deviceId: 'web',
        activeDeviceAway: true,
      })
      expect(unsolicited).toBe(stalled)
    })

    it('transfer re-anchors and moves playback', () => {
      const session = run(playing(), { type: 'transfer', deviceId: 'web' }, 7000)
      expect(session).toMatchObject({ activeDeviceId: 'web', playing: true, positionMs: 7000, anchorAt: 7000 })
      expect(run(session, { type: 'transfer', deviceId: 'web', play: false }, 8000)).toMatchObject({ playing: false, positionMs: 8000 })
      expect(run(session, { type: 'transfer', deviceId: 'web' }, 9000)).toBe(session)
    })

    it('transfer cannot start playback without a current entry', () => {
      expect(run(createInitialSession(), { type: 'transfer', deviceId: 'web', play: true })).toMatchObject({ playing: false, activeDeviceId: 'web' })
    })

    it('deviceLost pauses at the computed position and clears the device', () => {
      const session = run(playing(), { type: 'deviceLost', deviceId: 'phone' }, 12_000)
      expect(session).toMatchObject({ playing: false, positionMs: 12_000, activeDeviceId: null })
      const other = playing()
      expect(run(other, { type: 'deviceLost', deviceId: 'web' })).toBe(other)
    })
  })

  describe('next and track end', () => {
    it('next plays the queue head and records history', () => {
      const session = run(playing(3), { type: 'next' }, 5000)
      expect(currentTrack(session)).toBe(2)
      expect(trackNumbers(session.queue)).toEqual([3])
      expect(trackNumbers(session.history)).toEqual([1])
      expect(trackNumbers(session.playedInCycle)).toEqual([1])
      expect(session).toMatchObject({ playing: true, positionMs: 0, anchorAt: 5000 })
    })

    it('next while paused starts playing', () => {
      const paused = run(playing(3), { type: 'pause' })
      expect(run(paused, { type: 'next' }).playing).toBe(true)
    })

    it('at the end of the queue pauses at the end of the current track', () => {
      let session = playing(1)
      session = run(session, { type: 'setAutoplay', value: false })
      session = run(session, { type: 'next' }, 3000)
      expect(currentTrack(session)).toBe(1)
      expect(session).toMatchObject({ playing: false, positionMs: 200_000 })
    })

    it('continues from the autoplay queue when the queue runs out', () => {
      let session = playing(1)
      session = run(session, { type: 'setAutoplayQueue', tracks: seeds(50, 51) })
      session = run(session, { type: 'trackEnded', entryId: session.current!.id })
      expect(currentTrack(session)).toBe(50)
      expect(trackNumbers(session.autoplayQueue)).toEqual([51])
      const off = run(run(playing(1), { type: 'setAutoplayQueue', tracks: seeds(50) }), { type: 'setAutoplay', value: false })
      expect(currentTrack(run(off, { type: 'next' }))).toBe(1)
    })

    it('trackEnded is ignored unless it names the current entry', () => {
      const session = playing(3)
      expect(run(session, { type: 'trackEnded', entryId: 'nope' })).toBe(session)
      const ended = run(session, { type: 'trackEnded', entryId: session.current!.id })
      expect(run(ended, { type: 'trackEnded', entryId: session.current!.id })).toBe(ended)
    })

    it('trackEnded from a device other than the active one is ignored', () => {
      const session = playing(3)
      expect(run(session, { type: 'trackEnded', entryId: session.current!.id }, 1000, 'web')).toBe(session)
    })

    it('repeat one restarts the track under a fresh id on trackEnded, but next still advances', () => {
      let session = run(playing(3), { type: 'setRepeat', value: 'one' })
      const first = session.current!
      session = run(session, { type: 'trackEnded', entryId: first.id }, 200_000)
      expect(session.current).toMatchObject({ trackId: first.trackId })
      expect(session.current!.id).not.toBe(first.id)
      expect(session.history.at(-1)).toBe(first)
      expect(session).toMatchObject({ playing: true, positionMs: 0, anchorAt: 200_000 })
      expect(currentTrack(run(session, { type: 'next' }))).toBe(2)
    })

    it('repeat all starts a new cycle in the order played', () => {
      let session = run(playing(3), { type: 'setRepeat', value: 'all' })
      for (let i = 0; i < 3; i += 1) session = run(session, { type: 'trackEnded', entryId: session.current!.id })
      expect(currentTrack(session)).toBe(1)
      expect(trackNumbers(session.queue)).toEqual([2, 3])
      expect(session.playedInCycle).toEqual([])
      const ids = [session.current!.id, ...session.queue.map(entry => entry.id), ...session.history.map(entry => entry.id)]
      expect(new Set(ids).size).toBe(ids.length)
    })

    it('repeat all with shuffle keeps the new cycle in playOrder, in collection order', () => {
      let session = run(playing(4, { shuffle: true }), { type: 'setRepeat', value: 'all' })
      for (let i = 0; i < 4; i += 1) session = run(session, { type: 'next' })
      const cycle = [session.current!, ...session.queue]
      expect(trackNumbers(cycle).sort()).toEqual([1, 2, 3, 4])
      expect(session.playOrder).toEqual([...cycle].sort((a, b) => a.trackId.localeCompare(b.trackId)).map(entry => entry.id))
      session = run(session, { type: 'setShuffle', value: false, seed: 0 })
      expect(trackNumbers([...session.playedInCycle, session.current!, ...session.queue])).toEqual([1, 2, 3, 4])
    })

    it('history is bounded', () => {
      let session = playing(HISTORY_LIMIT + 10)
      for (let i = 0; i < HISTORY_LIMIT + 5; i += 1) session = run(session, { type: 'next' })
      expect(session.history).toHaveLength(HISTORY_LIMIT)
      expect(currentTrack({ ...session, current: session.history.at(-1)! })).toBe(HISTORY_LIMIT + 5)
    })
  })

  describe('previous', () => {
    it('steps back through history within the first 3 seconds', () => {
      let session = run(playing(3), { type: 'next' }, 1000)
      session = run(session, { type: 'previous' }, 2000)
      expect(currentTrack(session)).toBe(1)
      expect(trackNumbers(session.queue)).toEqual([2, 3])
      expect(session.history).toEqual([])
      expect(session.playedInCycle).toEqual([])
    })

    it('restarts the track after 3 seconds', () => {
      const session = run(playing(3), { type: 'previous' }, 3000)
      expect(currentTrack(session)).toBe(1)
      expect(session).toMatchObject({ positionMs: 0, anchorAt: 3000 })
    })

    it('restarts the track when there is no history', () => {
      expect(run(playing(3), { type: 'previous' }, 1000)).toMatchObject({ positionMs: 0, anchorAt: 1000 })
    })

    it('keeps the entry it puts back in the queue in playOrder with shuffle', () => {
      let session = run(playing(4, { shuffle: true }), { type: 'next' }, 1000)
      const current = session.current!
      session = run(session, { type: 'previous' }, 1500)
      expect(session.queue[0]).toBe(current)
      expect(session.playOrder.filter(id => id === current.id)).toHaveLength(1)
    })

    it('with nothing current and no history is a no-op', () => {
      const session = createInitialSession()
      expect(run(session, { type: 'previous' })).toBe(session)
    })

    it('with restart: false steps back however far into the track', () => {
      let session = run(playing(3), { type: 'next' }, 1000)
      session = run(session, { type: 'previous', restart: false }, 60_000)
      expect(currentTrack(session)).toBe(1)
      expect(session).toMatchObject({ positionMs: 0, anchorAt: 60_000 })
      expect(trackNumbers(session.queue)).toEqual([2, 3])
    })

    it('with restart: false and nothing to step back to is a no-op', () => {
      const session = playing(3)
      expect(run(session, { type: 'previous', restart: false }, 60_000)).toBe(session)
    })
  })

  describe('a collection started from one of its tracks', () => {
    const album11 = () => playing(11, { startIndex: 2, context: { type: 'album', id: album, title: 'Dummy' } })

    it('previous goes back to the track before the start, then the one before that', () => {
      let session = album11()
      session = run(session, { type: 'previous' }, 1000)
      expect(currentTrack(session)).toBe(2)
      expect(trackNumbers(session.queue)).toEqual(range(3, 11))
      session = run(session, { type: 'previous' }, 1500)
      expect(currentTrack(session)).toBe(1)
      // The first track restarts rather than going back to what played before the album.
      expect(run(session, { type: 'previous' }, 2000)).toMatchObject({ positionMs: 0, anchorAt: 2000, current: session.current })
    })

    it('previous never goes back past the start of the collection into what played before', () => {
      let session = playing(3)
      session = run(session, { type: 'next' })
      session = run(session, { type: 'playTracks', tracks: seeds(20, 21), seed: 1 }, 5000)
      session = run(session, { type: 'previous' }, 6000)
      expect(currentTrack(session)).toBe(20)
      expect(session).toMatchObject({ positionMs: 0, anchorAt: 6000 })
      expect(trackNumbers(session.history)).toEqual([1, 2])
    })

    it('repeat all comes round to the first track after the last', () => {
      let session = run(playing(11, { startIndex: 10 }), { type: 'setRepeat', value: 'all' })
      expect(session.queue).toEqual([])
      session = run(session, { type: 'trackEnded', entryId: session.current!.id })
      expect(currentTrack(session)).toBe(1)
      expect(trackNumbers(session.queue)).toEqual(range(2, 11))
    })

    it('repeat all after starting in the middle plays the whole collection in order', () => {
      let session = run(album11(), { type: 'setRepeat', value: 'all' })
      const heard: number[] = [currentTrack(session)!]
      for (let i = 0; i < 12; i += 1) {
        session = run(session, { type: 'trackEnded', entryId: session.current!.id })
        heard.push(currentTrack(session)!)
      }
      expect(heard).toEqual([...range(3, 11), ...range(1, 4)])
    })

    it('repeat all leaves out what was added with Play next', () => {
      let session = run(playing(2), { type: 'setRepeat', value: 'all' })
      session = run(session, { type: 'enqueue', tracks: seeds(9), placement: 'next' })
      for (let i = 0; i < 3; i += 1) session = run(session, { type: 'trackEnded', entryId: session.current!.id })
      expect(currentTrack(session)).toBe(1)
      expect(trackNumbers(session.queue)).toEqual([2])
    })

    it('shuffle on takes in the tracks before the start, and shuffle off puts them back behind', () => {
      let session = album11()
      session = run(session, { type: 'setShuffle', value: true, seed: 11 })
      expect(trackNumbers(session.queue).sort((a, b) => a - b)).toEqual([1, 2, ...range(4, 11)])
      expect(session.playedInCycle).toEqual([])
      session = run(session, { type: 'setShuffle', value: false, seed: 0 })
      expect(currentTrack(session)).toBe(3)
      expect(trackNumbers(session.queue)).toEqual(range(4, 11))
      expect(trackNumbers(session.playedInCycle)).toEqual([1, 2])
    })

    it('shuffle on leaves the tracks already heard behind', () => {
      let session = playing(5)
      session = run(session, { type: 'next' })
      session = run(session, { type: 'next' })
      session = run(session, { type: 'setShuffle', value: true, seed: 4 })
      expect(trackNumbers(session.playedInCycle)).toEqual([1, 2])
      expect(trackNumbers(session.queue).sort()).toEqual([4, 5])
    })

    it('shuffle off continues in collection order after the current track', () => {
      let session = playing(8, { shuffle: true, seed: 5 })
      for (let i = 0; i < 3; i += 1) session = run(session, { type: 'next' })
      const at = currentTrack(session)!
      session = run(session, { type: 'setShuffle', value: false, seed: 0 })
      expect(currentTrack(session)).toBe(at)
      expect(trackNumbers(session.queue)).toEqual(range(at + 1, 8))
      expect(trackNumbers(session.playedInCycle).sort((a, b) => a - b)).toEqual(range(1, at - 1))
      const ids = [session.current, ...session.queue, ...session.history, ...session.autoplayQueue].map(entry => entry!.id)
      expect(new Set(ids).size).toBe(ids.length)
    })

    it('shuffle leaves the songs queued by hand as they are', () => {
      let session = run(playing(8), { type: 'enqueue', tracks: seeds(20, 21), placement: 'last' })
      const manual = session.manual
      session = run(session, { type: 'setShuffle', value: true, seed: 8 })
      expect(session.manual).toBe(manual)
      expect(session.playOrder).not.toContain(manual[0]!.id)
      session = run(session, { type: 'setShuffle', value: false, seed: 0 })
      expect(session.manual).toBe(manual)
      expect(trackNumbers(session.queue)).toEqual(range(2, 8))
    })
  })

  describe('updateTracks', () => {
    it('rewrites every entry of a merged track, keeping entry ids and states', () => {
      let session = run(playing(3), { type: 'enqueue', tracks: seeds(1), placement: 'last' })
      const before = session
      session = run(session, { type: 'updateTracks', tracks: [{ trackId: track(1), id: track(40), durationMs: 209_226 }], albums: [{ albumId: album, id: track(41) }] })
      expect(session.current).toEqual({ ...before.current!, trackId: track(40), durationMs: 209_226, albumId: track(41) })
      expect(session.manual[0]).toMatchObject({ id: before.manual[0]!.id, trackId: track(40) })
      expect(session.queue[0]).toMatchObject({ trackId: track(2), albumId: track(41) })
    })

    it('caps the position at a shorter length and is a no-op when nothing changes', () => {
      let session = run(run(playing(1), { type: 'seek', positionMs: 150_000 }, 1000), { type: 'pause' }, 1000)
      session = run(session, { type: 'updateTracks', tracks: [{ trackId: track(1), id: track(1), durationMs: 100_000 }] })
      expect(session.positionMs).toBe(100_000)
      expect(run(session, { type: 'updateTracks', tracks: [{ trackId: track(1), id: track(1), durationMs: 100_000 }] })).toBe(session)
      expect(run(session, { type: 'updateTracks', tracks: [{ trackId: track(7), id: track(8), durationMs: 1 }] })).toBe(session)
    })
  })

  describe('older sessions', () => {
    it('reads a session stored before the tracks before the start were kept behind it', () => {
      // An older server dropped them.
      const legacy: Session = { ...playing(4, { startIndex: 1 }), playedInCycle: [] }
      expect(run(legacy, { type: 'previous' }, 1000)).toMatchObject({ positionMs: 0, anchorAt: 1000 })
      const jumped = run(legacy, { type: 'playQueueEntry', entryId: legacy.queue[1]!.id })
      expect(currentTrack(jumped)).toBe(4)
      expect(trackNumbers(jumped.playedInCycle)).toEqual([2, 3])
    })
  })

  describe('seek', () => {
    it('re-anchors at the clamped position', () => {
      expect(run(playing(), { type: 'seek', positionMs: 50_000 }, 9000)).toMatchObject({ positionMs: 50_000, anchorAt: 9000 })
      expect(run(playing(), { type: 'seek', positionMs: 900_000 }).positionMs).toBe(200_000)
    })

    it('is ignored without a current entry or while preparing', () => {
      const empty = createInitialSession()
      expect(run(empty, { type: 'seek', positionMs: 10 })).toBe(empty)
      const preparing = run(empty, { type: 'playTracks', tracks: [seed(1, { state: 'preparing' })], seed: 1 })
      expect(run(preparing, { type: 'seek', positionMs: 10 })).toBe(preparing)
    })
  })

  describe('shuffle', () => {
    it('keeps a repeated song at its original collection position under its new id', () => {
      const before = run(playing(4, { shuffle: true, startIndex: 2 }), { type: 'setRepeat', value: 'one' })
      const repeated = run(before, { type: 'trackEnded', entryId: before.current!.id })
      expect(repeated.history.at(-1)).toBe(before.current)
      expect(repeated.current!.id).not.toBe(before.current!.id)
      expect(repeated.playOrder[2]).toBe(repeated.current!.id)
      const back = run(repeated, { type: 'setShuffle', value: false, seed: 0 })
      expect(trackNumbers(back.playedInCycle)).toEqual([1, 2])
      expect(trackNumbers(back.queue)).toEqual([4])
    })

    it('preserves collection order when the final shuffled entry stops in place', () => {
      let session = playing(4, { shuffle: true, seed: 1 })
      while (session.queue.length) session = run(session, { type: 'next' })
      expect(currentTrack(session)).toBe(1)
      const stopped = run(session, { type: 'trackEnded', entryId: session.current!.id })
      const back = run(stopped, { type: 'setShuffle', value: false, seed: 0 })
      expect(back.playing).toBe(false)
      expect(trackNumbers(back.playedInCycle)).toEqual([])
      expect(trackNumbers(back.queue)).toEqual([2, 3, 4])
    })

    it.each([0, 1])('restores a removed context row at index %i when shuffle starts before undo', index => {
      const before = playing(4)
      const remove = { type: 'removeFromQueue' as const, entryId: before.queue[index]!.id }
      const removed = run(before, remove)
      const step = undoStepFor(remove, 'remove', before, removed, 1000)!
      const shuffled = run(removed, { type: 'setShuffle', value: true, seed: 1 })
      const restored = applyUndo(shuffled, step, 2000, 'undo')
      if (typeof restored === 'string') throw new Error(restored)
      expect(restored.playOrder).toEqual([before.current!, ...before.queue].map(entry => entry.id))
      expect(run(restored, { type: 'setShuffle', value: false, seed: 0 }).queue).toEqual(before.queue)
    })

    it.each([
      { count: 2, startIndex: 0, move: false, repeats: 1, clearHistory: false },
      { count: 4, startIndex: 1, move: false, repeats: 2, clearHistory: false },
      { count: 4, startIndex: 1, move: true, repeats: 1, clearHistory: false },
      { count: 4, startIndex: 1, move: false, repeats: 1, clearHistory: true },
      { count: 4, startIndex: 1, move: true, repeats: 1, clearHistory: true },
      { count: 4, startIndex: 1, move: false, repeats: HISTORY_LIMIT + 1, clearHistory: false },
      { count: 4, startIndex: 1, move: true, repeats: HISTORY_LIMIT + 1, clearHistory: false },
    ])('restores the row after a repeated predecessor ($count tracks, move $move, repeats $repeats, clearHistory $clearHistory)', ({ count, startIndex, move, repeats, clearHistory }) => {
      const before = run(playing(count, { startIndex }), { type: 'setRepeat', value: 'one' })
      const entryId = before.queue[0]!.id
      const edit = move
        ? { type: 'moveInQueue', entryId, toList: 'manual', toIndex: 0 } as const
        : { type: 'removeFromQueue', entryId } as const
      const edited = run(before, edit)
      let stack: UndoStep[] = updateUndoStack([], edit, 'edit', before, edited, 1000)
      let shuffled = run(edited, { type: 'setShuffle', value: true, seed: 1 })
      stack = updateUndoStack(stack, { type: 'setShuffle', value: true, seed: 1 }, 'shuf', edited, shuffled, 1100)
      for (let i = 0; i < repeats; i += 1) {
        const endCmd = { type: 'trackEnded' as const, entryId: shuffled.current!.id }
        const next = run(shuffled, endCmd)
        stack = updateUndoStack(stack, endCmd, `end-${i}`, shuffled, next, 1200 + i)
        shuffled = next
      }
      if (clearHistory) {
        const cleared = run(shuffled, { type: 'clearHistory' })
        stack = updateUndoStack(stack, { type: 'clearHistory' }, 'clear', shuffled, cleared, 1500)
        shuffled = cleared
      }
      const restored = applyUndo(shuffled, stack[0]!, 2000, 'undo')
      if (typeof restored === 'string') throw new Error(restored)
      const back = run(restored, { type: 'setShuffle', value: false, seed: 0 })
      expect(back.queue).toEqual(before.queue)
      expect(back.playedInCycle).toEqual(before.playedInCycle)
    })

    it('restores the context order when a move to manual is undone after shuffling', () => {
      const before = playing(6)
      const move = { type: 'moveInQueue', entryId: before.queue[1]!.id, toList: 'manual', toIndex: 0 } as const
      const moved = run(before, move)
      const step = undoStepFor(move, 'move', before, moved, 1000)!
      const shuffled = run(moved, { type: 'setShuffle', value: true, seed: 1 })
      const restored = applyUndo(shuffled, step, 2000, 'undo')
      if (typeof restored === 'string') throw new Error(restored)
      expect(restored.manual).toEqual([])
      expect(run(restored, { type: 'setShuffle', value: false, seed: 0 }).queue).toEqual(before.queue)
    })

    it('shuffling then un-shuffling restores collection order', () => {
      let session = playing(12)
      const original = session.queue
      session = run(session, { type: 'setShuffle', value: true, seed: 42 })
      expect(trackNumbers(session.queue)).not.toEqual(trackNumbers(original))
      expect(session.playOrder).toEqual([session.current!, ...original].map(entry => entry.id))
      session = run(session, { type: 'setShuffle', value: false, seed: 0 })
      expect(session.queue).toEqual(original)
      expect(session.playOrder).toEqual([])
    })

    it('un-shuffling after play next keeps the added entry first', () => {
      let session = run(playing(5), { type: 'setShuffle', value: true, seed: 3 })
      session = run(session, { type: 'enqueue', tracks: seeds(9), placement: 'next' })
      session = run(session, { type: 'setShuffle', value: false, seed: 0 })
      expect(trackNumbers(session.manual)).toEqual([9])
      expect(trackNumbers(session.queue)).toEqual([2, 3, 4, 5])
      expect(currentTrack(run(session, { type: 'next' }))).toBe(9)
    })

    it('is deterministic for a seed and never returns the input order', () => {
      const a = run(playing(2), { type: 'setShuffle', value: true, seed: 5 })
      expect(trackNumbers(a.queue)).toEqual([2])
      const three = run(playing(3), { type: 'setShuffle', value: true, seed: 0 })
      expect(trackNumbers(three.queue)).toEqual([3, 2])
    })

    it('setting the current value is a no-op', () => {
      const session = playing()
      expect(run(session, { type: 'setShuffle', value: false, seed: 1 })).toBe(session)
    })

    it('does not bring back songs heard past the 50-entry history cap (56 songs, 51 natural endings)', () => {
      let session = playing(56)
      for (let i = 0; i < 51; i += 1) {
        session = run(session, { type: 'trackEnded', entryId: session.current!.id })
      }
      expect(currentTrack(session)).toBe(52)
      expect(session.history).toHaveLength(HISTORY_LIMIT)
      expect(session.playedInCycle).toHaveLength(51)
      expect(session.playedInCycle.every(entry => entry.skipped === undefined)).toBe(true)

      const shuffled = run(session, { type: 'setShuffle', value: true, seed: 7 })
      expect(currentTrack(shuffled)).toBe(52)
      expect(trackNumbers(shuffled.queue).sort((a, b) => a - b)).toEqual([53, 54, 55, 56])
      expect(shuffled.playedInCycle).toHaveLength(51)
      expect(shuffled.queue.every(entry => entry.skipped === undefined)).toBe(true)
    })

    it('does not bring back heard songs after clearHistory, manual queue eviction, or repeat-one eviction', () => {
      // clearHistory
      let cleared = playing(10)
      for (let i = 0; i < 3; i += 1) cleared = run(cleared, { type: 'trackEnded', entryId: cleared.current!.id })
      cleared = run(cleared, { type: 'clearHistory' })
      expect(cleared.history).toEqual([])
      const clearedShuf = run(cleared, { type: 'setShuffle', value: true, seed: 3 })
      expect(trackNumbers(clearedShuf.queue).sort((a, b) => a - b)).toEqual([5, 6, 7, 8, 9, 10])
      expect(trackNumbers(clearedShuf.playedInCycle)).toEqual([1, 2, 3])

      // manual queue pushing song 1 out of history
      let manual = playing(10)
      manual = run(manual, { type: 'trackEnded', entryId: manual.current!.id })
      manual = run(manual, { type: 'enqueue', tracks: Array.from({ length: HISTORY_LIMIT }, (_, i) => seed(100 + i)), placement: 'last' })
      for (let i = 0; i < HISTORY_LIMIT; i += 1) manual = run(manual, { type: 'trackEnded', entryId: manual.current!.id })
      const manualShuf = run(manual, { type: 'setShuffle', value: true, seed: 4 })
      expect(trackNumbers(manualShuf.queue).sort((a, b) => a - b)).toEqual([3, 4, 5, 6, 7, 8, 9, 10])
      expect(trackNumbers(manualShuf.playedInCycle)).toEqual([1, 2])

      // repeat-one pushing song 1 out of history
      let repeated = playing(10)
      repeated = run(repeated, { type: 'trackEnded', entryId: repeated.current!.id })
      repeated = run(repeated, { type: 'setRepeat', value: 'one' })
      for (let i = 0; i < HISTORY_LIMIT; i += 1) repeated = run(repeated, { type: 'trackEnded', entryId: repeated.current!.id })
      const repeatedShuf = run(repeated, { type: 'setShuffle', value: true, seed: 5 })
      expect(trackNumbers(repeatedShuf.queue).sort((a, b) => a - b)).toEqual([3, 4, 5, 6, 7, 8, 9, 10])
      expect(trackNumbers(repeatedShuf.playedInCycle)).toEqual([1])
    })

    it('still shuffles in genuinely bypassed entries from startIndex, continueFrom, and forward jump even after clearHistory or 51+ endings', () => {
      // startIndex: tracks 1..2 skipped, then 51 tracks heard naturally, then shuffle on
      let started = playing(58, { startIndex: 2 })
      expect(started.playedInCycle.map(entry => entry.skipped)).toEqual([true, true])
      for (let i = 0; i < 51; i += 1) started = run(started, { type: 'trackEnded', entryId: started.current!.id })
      const startedShuf = run(started, { type: 'setShuffle', value: true, seed: 9 })
      expect(trackNumbers(startedShuf.queue).sort((a, b) => a - b)).toEqual([1, 2, 55, 56, 57, 58])
      expect(startedShuf.queue.every(entry => entry.skipped === undefined)).toBe(true)
      expect(trackNumbers(startedShuf.playedInCycle)).toEqual(range(3, 53))

      // continueFrom: tracks before index are marked skipped
      let cont = playing(3)
      cont = run(cont, { type: 'continueFrom', tracks: seeds(20, 21, 1, 22, 23), index: 2, seed: 1, context: { type: 'album', id: 'b', title: 'B' } })
      expect(cont.playedInCycle.map(entry => entry.skipped)).toEqual([true, true])
      cont = run(cont, { type: 'clearHistory' })
      const contShuf = run(cont, { type: 'setShuffle', value: true, seed: 6 })
      expect(trackNumbers(contShuf.queue).sort((a, b) => a - b)).toEqual([20, 21, 22, 23])
      expect(contShuf.queue.every(entry => entry.skipped === undefined)).toBe(true)

      // forward playQueueEntry: displaced current is heard, bypassed queue entries are skipped
      let jumped = playing(8)
      jumped = run(jumped, { type: 'playQueueEntry', entryId: jumped.queue[3]!.id }) // jump from 1 to 5, skipping 2..4
      expect(trackNumbers(jumped.playedInCycle)).toEqual([1, 2, 3, 4])
      expect(jumped.playedInCycle.map(entry => entry.skipped)).toEqual([undefined, true, true, true])
      jumped = run(jumped, { type: 'clearHistory' })
      const jumpedShuf = run(jumped, { type: 'setShuffle', value: true, seed: 8 })
      expect(trackNumbers(jumpedShuf.playedInCycle)).toEqual([1])
      expect(trackNumbers(jumpedShuf.queue).sort((a, b) => a - b)).toEqual([2, 3, 4, 6, 7, 8])
      expect(jumpedShuf.queue.every(entry => entry.skipped === undefined)).toBe(true)
    })

    it('preserves heard vs unheard entries across unshuffle -> reshuffle even after clearHistory or past history cap', () => {
      // Shuffled 60-track session: play 52 songs so early heard songs fall out of history.
      let session = playing(60, { shuffle: true, seed: 17 })
      for (let i = 0; i < 52; i += 1) session = run(session, { type: 'trackEnded', entryId: session.current!.id })
      const at = currentTrack(session)!
      const heardBeforeUnshuffle = new Set(trackNumbers(session.playedInCycle))
      const unheardBeforeUnshuffle = new Set(trackNumbers(session.queue))

      const unshuffled = run(session, { type: 'setShuffle', value: false, seed: 0 })
      expect(currentTrack(unshuffled)).toBe(at)
      expect(trackNumbers(unshuffled.queue)).toEqual(range(at + 1, 60))
      expect(unshuffled.queue.every(entry => entry.skipped === undefined)).toBe(true)
      for (const entry of unshuffled.playedInCycle) {
        const n = Number(entry.trackId.slice(-12))
        if (heardBeforeUnshuffle.has(n)) expect(entry.skipped).toBeUndefined()
        if (unheardBeforeUnshuffle.has(n)) expect(entry.skipped).toBe(true)
      }

      // Reshuffling after clearHistory keeps earlier-rank heard songs behind and pulls only earlier-rank unheard songs into queue.
      const cleared = run(unshuffled, { type: 'clearHistory' })
      const reshuffled = run(cleared, { type: 'setShuffle', value: true, seed: 23 })
      const expectedBehind = [...heardBeforeUnshuffle].filter(n => n < at).sort((a, b) => a - b)
      const expectedQueued = [
        ...[...unheardBeforeUnshuffle].filter(n => n < at),
        ...range(at + 1, 60),
      ].sort((a, b) => a - b)
      expect(trackNumbers(reshuffled.playedInCycle).sort((a, b) => a - b)).toEqual(expectedBehind)
      expect(trackNumbers(reshuffled.queue).sort((a, b) => a - b)).toEqual(expectedQueued)
      expect(reshuffled.queue.every(entry => entry.skipped === undefined)).toBe(true)
    })

    it('never leaks skipped onto current, manual, queue, history or autoplay on rewind, previous, repeat-all, or undo', () => {
      // previous and rewind strip skipped from current and returned queue entries
      let session = playing(6, { startIndex: 3 }) // playedInCycle: [1*, 2*, 3*], current: 4, queue: [5, 6]
      const prev = run(session, { type: 'previous', restart: false })
      expect(currentTrack(prev)).toBe(3)
      expect(prev.current?.skipped).toBeUndefined()
      expect(prev.queue.every(entry => entry.skipped === undefined)).toBe(true)
      expect(prev.playedInCycle.map(entry => entry.skipped)).toEqual([true, true])

      // Playing track 3 forward records it as heard (no skipped in playedInCycle or history)
      const afterHeard = run(prev, { type: 'next' })
      expect(afterHeard.history.every(entry => entry.skipped === undefined)).toBe(true)
      expect(afterHeard.playedInCycle.map(entry => entry.skipped)).toEqual([true, true, undefined])

      // Rewind via playQueueEntry strips skipped from target current and all returned queue entries
      const rewound = run(session, { type: 'playQueueEntry', entryId: session.playedInCycle[0]!.id })
      expect(currentTrack(rewound)).toBe(1)
      expect(rewound.current?.skipped).toBeUndefined()
      expect(trackNumbers(rewound.queue)).toEqual([2, 3, 4, 5, 6])
      expect(rewound.queue.every(entry => entry.skipped === undefined)).toBe(true)

      // repeat-all wrap strips skipped from current and queue
      let wrapped = run(playing(4, { startIndex: 2 }), { type: 'setRepeat', value: 'all' })
      wrapped = run(wrapped, { type: 'trackEnded', entryId: wrapped.current!.id }) // 3 -> 4
      wrapped = run(wrapped, { type: 'trackEnded', entryId: wrapped.current!.id }) // 4 -> wrap to 1
      expect(currentTrack(wrapped)).toBe(1)
      expect(wrapped.current?.skipped).toBeUndefined()
      expect(trackNumbers(wrapped.queue)).toEqual([2, 3, 4])
      expect(wrapped.queue.every(entry => entry.skipped === undefined)).toBe(true)

      // undo of removing a skipped entry restores skipped in playedInCycle and never leaks to other lists
      const withSkipped = playing(5, { startIndex: 2 }) // playedInCycle: [1*, 2*]
      const removeCmd = { type: 'removeFromQueue', entryId: withSkipped.playedInCycle[1]!.id } as const
      const removed = run(withSkipped, removeCmd)
      const step = undoStepFor(removeCmd, 'rm-skip', withSkipped, removed, 2000)!
      const undone = applyUndo(removed, step, 3000, 'undo-skip')
      if (typeof undone === 'string') throw new Error(undone)
      expect(undone.playedInCycle.map(entry => entry.skipped)).toEqual([true, true])
      const shufUndone = run(undone, { type: 'setShuffle', value: true, seed: 11 })
      expect(trackNumbers(shufUndone.queue).sort((a, b) => a - b)).toEqual([1, 2, 4, 5])
      expect(shufUndone.queue.every(entry => entry.skipped === undefined)).toBe(true)
    })

    it('preserves bypassed order and skipped marks across remove -> shuffleOn -> undo -> shuffleOff -> shuffleOn', () => {
      const before = playing(5, { startIndex: 3 }) // playedInCycle: [1*, 2*, 3*], current: 4, queue: [5]
      expect(trackNumbers(before.playedInCycle)).toEqual([1, 2, 3])
      expect(before.playedInCycle.map(entry => entry.skipped)).toEqual([true, true, true])

      const removeCmd = { type: 'removeFromQueue', entryId: before.playedInCycle[1]!.id } as const
      const removed = run(before, removeCmd)
      const step = undoStepFor(removeCmd, 'rm-bypassed', before, removed, 1000)!
      const shuffled = run(removed, { type: 'setShuffle', value: true, seed: 5 })
      const undone = applyUndo(shuffled, step, 2000, 'undo-bypassed')
      if (typeof undone === 'string') throw new Error(undone)

      const unshuffled = run(undone, { type: 'setShuffle', value: false, seed: 0 })
      expect(currentTrack(unshuffled)).toBe(4)
      expect(trackNumbers(unshuffled.playedInCycle)).toEqual([1, 2, 3])
      expect(unshuffled.playedInCycle.map(entry => entry.skipped)).toEqual([true, true, true])
      expect(trackNumbers(unshuffled.queue)).toEqual([5])
      expect(unshuffled.queue.every(entry => entry.skipped === undefined)).toBe(true)

      const reshuffled = run(unshuffled, { type: 'setShuffle', value: true, seed: 6 })
      expect(currentTrack(reshuffled)).toBe(4)
      expect(reshuffled.playedInCycle).toEqual([])
      expect(trackNumbers(reshuffled.queue).sort((a, b) => a - b)).toEqual([1, 2, 3, 5])
      expect(reshuffled.queue.every(entry => entry.skipped === undefined)).toBe(true)
    })

    it('preserves repeat-one order anchor across clearHistory and duplicate track IDs via updateUndoStack, while ignoring stale/non-repeat ends and truly removed predecessors', () => {
      // Duplicate track IDs [1, 2, 3, 2, 4]: track 2 repeats, then clearHistory runs -> undo still lands track 3 after the first track 2.
      let before = run(createInitialSession(), {
        type: 'playTracks',
        tracks: seeds(1, 2, 3, 2, 4),
        startIndex: 1,
        seed: 1,
        shuffle: false,
      })
      before = run(before, { type: 'setRepeat', value: 'one' })
      const originalCurrentId = before.current!.id
      const track3Id = before.queue[0]!.id
      const track4Id = before.queue[2]!.id
      const rm3 = { type: 'removeFromQueue', entryId: track3Id } as const
      const afterRm3 = run(before, rm3)
      let stack: UndoStep[] = updateUndoStack([], rm3, 'rm-3', before, afterRm3, 1000)

      // Unrelated edit (removing track 4, whose orderAfter is the second copy of track 2) plus an enqueue edit must stay untouched.
      const rm4 = { type: 'removeFromQueue', entryId: track4Id } as const
      const afterRm4 = run(afterRm3, rm4)
      stack = updateUndoStack(stack, rm4, 'rm-4', afterRm3, afterRm4, 1010)
      const unrelatedOrderAfter = (stack[1] as Extract<UndoStep, { type: 'removeFromQueue' }>).orderAfter
      const enq = { type: 'enqueue', tracks: seeds(99), placement: 'last' } as const
      const afterEnq = run(afterRm4, enq)
      stack = updateUndoStack(stack, enq, 'enq-99', afterRm4, afterEnq, 1020)

      let shuffled = run(afterEnq, { type: 'setShuffle', value: true, seed: 7 })
      const endCmd = { type: 'trackEnded', entryId: shuffled.current!.id } as const
      const repeated = run(shuffled, endCmd)
      stack = updateUndoStack(stack, endCmd, 'rep-1', shuffled, repeated, 1100)
      shuffled = repeated

      // Stale trackEnded with old id is a no-op and must leave stack identity intact.
      const staleCmd = { type: 'trackEnded', entryId: originalCurrentId } as const
      expect(updateUndoStack(stack, staleCmd, 'stale', shuffled, run(shuffled, staleCmd), 1150)).toBe(stack)

      // Only rm-3's orderAfter remapped to the new repeated current id; unrelated steps and physical placements stayed intact.
      const step3 = stack[0] as Extract<UndoStep, { type: 'removeFromQueue' }>
      const step4 = stack[1] as Extract<UndoStep, { type: 'removeFromQueue' }>
      expect(step3.orderAfter).toBe(shuffled.current!.id)
      expect(step3.placements).toEqual([{ list: 'queue', after: null }])
      expect(step4.orderAfter).toBe(unrelatedOrderAfter)
      expect(stack[2]!.type).toBe('enqueue')

      // Clearing history does not break album order on undo -> shuffleOff.
      const cleared = run(shuffled, { type: 'clearHistory' })
      stack = updateUndoStack(stack, { type: 'clearHistory' }, 'clear', shuffled, cleared, 1200)
      const undone = applyUndo(cleared, stack[0]!, 2000, 'u-dup')
      if (typeof undone === 'string') throw new Error(undone)
      const back = run(undone, { type: 'setShuffle', value: false, seed: 0 })
      expect(trackNumbers(back.playedInCycle)).toEqual([1])
      expect(back.playedInCycle.map(entry => entry.skipped)).toEqual([true])
      expect(trackNumbers(back.queue)).toEqual([3, 2])

      // Non-repeat advance into a second copy of the same song must NOT remap orderAfter.
      let dupNoRepeat = run(createInitialSession(), {
        type: 'playTracks',
        tracks: seeds(2, 2, 3),
        seed: 1,
        shuffle: false,
      })
      const rmSecond2 = { type: 'removeFromQueue', entryId: dupNoRepeat.queue[1]!.id } as const // track 3, orderAfter = second copy of 2
      const afterRmSecond = run(dupNoRepeat, rmSecond2)
      let noRepeatStack = updateUndoStack([], rmSecond2, 'rm-t3', dupNoRepeat, afterRmSecond, 1000)
      // Remove first track 2's successor (second track 2) after advancing into it? Here advance from first 2 -> second 2 with repeat off.
      const rmFirstFollower = { type: 'removeFromQueue', entryId: dupNoRepeat.queue[0]!.id } as const
      const afterRmFollower = run(dupNoRepeat, rmFirstFollower) // orderAfter = first copy of 2
      let followerStack = updateUndoStack([], rmFirstFollower, 'rm-2b', dupNoRepeat, afterRmFollower, 1000)
      const nonRepeatEnd = { type: 'trackEnded', entryId: afterRmFollower.current!.id } as const
      const advancedNonRepeat = run(afterRmFollower, nonRepeatEnd) // advances to track 3 (repeat off)
      expect(updateUndoStack(followerStack, nonRepeatEnd, 'end-off', afterRmFollower, advancedNonRepeat, 1100)).toBe(followerStack)
      // Even when advancing into another copy of the same trackId (2 -> 2) with repeat off, never remap.
      const dupEnd = { type: 'trackEnded', entryId: afterRmSecond.current!.id } as const
      const advancedSameTrack = run(afterRmSecond, dupEnd)
      expect(advancedSameTrack.current!.trackId).toBe(afterRmSecond.current!.trackId)
      expect(updateUndoStack(noRepeatStack, dupEnd, 'end-same-track', afterRmSecond, advancedSameTrack, 1100)).toBe(noRepeatStack)

      // Blocked current under repeat-one falls through to queue (not a repeat-one re-ID) and must NOT remap.
      let blockedBase = run(createInitialSession(), {
        type: 'playTracks',
        tracks: [seed(1), seed(2), seed(3)],
        seed: 1,
        shuffle: false,
      })
      blockedBase = run(blockedBase, { type: 'setRepeat', value: 'one' })
      const rmTrack2 = { type: 'removeFromQueue', entryId: blockedBase.queue[0]!.id } as const
      const afterRm2 = run(blockedBase, rmTrack2)
      let blockedStack = updateUndoStack([], rmTrack2, 'rm-b2', blockedBase, afterRm2, 1000)
      const blockedCurrent: Session = { ...afterRm2, current: { ...afterRm2.current!, blocked: true } }
      const blockedEnd = { type: 'trackEnded', entryId: blockedCurrent.current!.id } as const
      const afterBlockedEnd = run(blockedCurrent, blockedEnd)
      expect(updateUndoStack(blockedStack, blockedEnd, 'end-blocked', blockedCurrent, afterBlockedEnd, 1100)).toBe(blockedStack)

      // Truly removed predecessor keeps documented front insertion without guessing across copies.
      let goneBase = run(createInitialSession(), {
        type: 'playTracks',
        tracks: seeds(1, 2, 3, 2, 4),
        seed: 1,
        shuffle: false,
      })
      const predId = goneBase.queue[0]!.id // first copy of 2
      const targetId = goneBase.queue[1]!.id // track 3 (orderAfter = predId)
      const rmTarget = { type: 'removeFromQueue', entryId: targetId } as const
      const afterRmTarget = run(goneBase, rmTarget)
      let goneStack = updateUndoStack([], rmTarget, 'rm-t', goneBase, afterRmTarget, 1000)
      const rmPred = { type: 'removeFromQueue', entryId: predId } as const
      const afterRmPred = run(afterRmTarget, rmPred)
      goneStack = updateUndoStack(goneStack, rmPred, 'rm-p', afterRmTarget, afterRmPred, 1050)
      const goneShuf = run(afterRmPred, { type: 'setShuffle', value: true, seed: 3 })
      const goneUndone = applyUndo(goneShuf, goneStack[0]!, 2000, 'u-gone')
      if (typeof goneUndone === 'string') throw new Error(goneUndone)
      // Predecessor genuinely gone -> front of playOrder (not after the second copy of track 2).
      expect(goneUndone.playOrder[0]).toBe(targetId)
    })

    it('conservatively avoids re-queuing ambiguous pre-upgrade playedInCycle entries without skipped', () => {
      // Simulate a pre-upgrade stored session whose playedInCycle entries have no `skipped` field and are not in history.
      const base = playing(6, { startIndex: 2 })
      const legacy: Session = {
        ...base,
        history: [],
        playedInCycle: base.playedInCycle.map(({ skipped: _skipped, ...rest }) => rest),
      }
      const shuffled = run(legacy, { type: 'setShuffle', value: true, seed: 12 })
      expect(trackNumbers(shuffled.playedInCycle)).toEqual([1, 2])
      expect(trackNumbers(shuffled.queue).sort((a, b) => a - b)).toEqual([4, 5, 6])
    })
  })

  describe('queue editing', () => {
    it('enqueue adds to the songs queued by hand: Play next at their front, Add to queue at their end', () => {
      let session = playing(3)
      const context = session.queue
      session = run(session, { type: 'enqueue', tracks: seeds(7), placement: 'last' })
      session = run(session, { type: 'enqueue', tracks: seeds(8, 9), placement: 'next' })
      session = run(session, { type: 'enqueue', tracks: seeds(6), placement: 'last' })
      expect(trackNumbers(session.manual)).toEqual([8, 9, 7, 6])
      expect(session.queue).toBe(context)
      expect(session.playOrder).toEqual([])
    })

    it('enqueue leaves playOrder alone while shuffled', () => {
      let session = run(playing(3), { type: 'setShuffle', value: true, seed: 1 })
      const order = session.playOrder
      session = run(session, { type: 'enqueue', tracks: seeds(7), placement: 'last' })
      expect(session.playOrder).toBe(order)
    })

    it('playQueueEntry jumps to the entry, putting the ones before it behind, unplayed', () => {
      let session = playing(4)
      session = run(session, { type: 'playQueueEntry', entryId: session.queue[1]!.id })
      expect(currentTrack(session)).toBe(3)
      expect(trackNumbers(session.queue)).toEqual([4])
      expect(trackNumbers(session.history)).toEqual([1])
      expect(trackNumbers(session.playedInCycle)).toEqual([1, 2])
      expect(currentTrack(run(session, { type: 'previous' }, 1000))).toBe(2)
    })

    it('playQueueEntry keeps the songs queued by hand that it jumps past', () => {
      let session = run(playing(5), { type: 'enqueue', tracks: seeds(8, 9), placement: 'next' })
      session = run(session, { type: 'playQueueEntry', entryId: session.queue[2]!.id })
      expect(currentTrack(session)).toBe(4)
      expect(trackNumbers(session.manual)).toEqual([8, 9])
      expect(trackNumbers(session.queue)).toEqual([5])
      expect(trackNumbers(session.playedInCycle)).toEqual([1, 2, 3])
      // One queued by hand is played without skipping anything.
      session = run(session, { type: 'playQueueEntry', entryId: session.manual[1]!.id })
      expect(currentTrack(session)).toBe(9)
      expect(session.fromManual).toBe(true)
      expect(trackNumbers(session.manual)).toEqual([8])
      expect(trackNumbers(session.queue)).toEqual([5])
      expect(trackNumbers(session.playedInCycle)).toEqual([1, 2, 3, 4])
    })

    it('playQueueEntry plays from the autoplay queue, skipping the queue and the suggestions before it', () => {
      let session = run(playing(3), { type: 'setAutoplayQueue', tracks: seeds(50, 51, 52) })
      session = run(session, { type: 'enqueue', tracks: seeds(9), placement: 'last' })
      session = run(session, { type: 'playQueueEntry', entryId: session.autoplayQueue[1]!.id })
      expect(currentTrack(session)).toBe(51)
      expect(trackNumbers(session.autoplayQueue)).toEqual([52])
      expect(trackNumbers(session.manual)).toEqual([9])
      expect(session.queue).toEqual([])
      expect(trackNumbers(session.playedInCycle)).toEqual([1, 2, 3])
      expect(run(session, { type: 'playQueueEntry', entryId: 'missing' })).toBe(session)
    })

    it('playQueueEntry rewinds to an entry in playedInCycle, matching repeated previous steps while keeping manual', () => {
      let session = playing(6)
      session = run(session, { type: 'next' })
      session = run(session, { type: 'next' })
      session = run(session, { type: 'next' })
      session = run(session, { type: 'enqueue', tracks: seeds(9), placement: 'last' })
      expect(currentTrack(session)).toBe(4)
      expect(trackNumbers(session.playedInCycle)).toEqual([1, 2, 3])
      expect(trackNumbers(session.history)).toEqual([1, 2, 3])
      expect(trackNumbers(session.queue)).toEqual([5, 6])

      // Rewinding to track 2 returns tracks 3 and 4 to the front of queue and drops 2 and 3 from history.
      const target = session.playedInCycle[1]!
      const rewound = run(session, { type: 'playQueueEntry', entryId: target.id })
      expect(currentTrack(rewound)).toBe(2)
      expect(rewound.playing).toBe(true)
      expect(rewound.fromManual).toBe(false)
      expect(trackNumbers(rewound.playedInCycle)).toEqual([1])
      expect(trackNumbers(rewound.history)).toEqual([1])
      expect(trackNumbers(rewound.manual)).toEqual([9])
      expect(trackNumbers(rewound.queue)).toEqual([3, 4, 5, 6])

      // Stepping previous twice from the same paused/playing point reaches the same queue and history.
      let stepped = run(session, { type: 'previous', restart: false })
      stepped = run(stepped, { type: 'previous', restart: false })
      expect(currentTrack(stepped)).toBe(currentTrack(rewound))
      expect(trackNumbers(stepped.playedInCycle)).toEqual(trackNumbers(rewound.playedInCycle))
      expect(trackNumbers(stepped.history)).toEqual(trackNumbers(rewound.history))
      expect(trackNumbers(stepped.manual)).toEqual(trackNumbers(rewound.manual))
      expect(trackNumbers(stepped.queue)).toEqual(trackNumbers(rewound.queue))
    })

    it('playQueueEntry rewinding from a manual track puts it back at the front of manual', () => {
      let session = playing(5, { startIndex: 3 })
      session = run(session, { type: 'enqueue', tracks: seeds(8, 9), placement: 'next' })
      session = run(session, { type: 'next' })
      expect(currentTrack(session)).toBe(8)
      expect(session.fromManual).toBe(true)
      expect(trackNumbers(session.playedInCycle)).toEqual([1, 2, 3, 4])

      session = run(session, { type: 'playQueueEntry', entryId: session.playedInCycle[1]!.id })
      expect(currentTrack(session)).toBe(2)
      expect(session.fromManual).toBe(false)
      expect(trackNumbers(session.playedInCycle)).toEqual([1])
      expect(trackNumbers(session.manual)).toEqual([8, 9])
      expect(trackNumbers(session.queue)).toEqual([3, 4, 5])
    })

    it('playQueueEntry rewinds in shuffled order and keeps playOrder intact', () => {
      let session = playing(8, { shuffle: true, seed: 7 })
      session = run(session, { type: 'next' })
      session = run(session, { type: 'next' })
      session = run(session, { type: 'next' })
      const firstPlayed = session.playedInCycle[0]!
      const expectedAfter = [...session.playedInCycle.slice(1), session.current!, ...session.queue]
      session = run(session, { type: 'playQueueEntry', entryId: firstPlayed.id })
      expect(session.current?.id).toBe(firstPlayed.id)
      expect(session.playedInCycle).toEqual([])
      expect(session.queue.map(entry => entry.id)).toEqual(expectedAfter.map(entry => entry.id))
      expect(session.queue.every(entry => session.playOrder.includes(entry.id))).toBe(true)
    })

    it('playQueueEntry ignores unplayable entries in playedInCycle and skips unplayable ones in between', () => {
      let session = run(createInitialSession(), {
        type: 'playTracks',
        tracks: [seed(1), seed(2, { blocked: true }), seed(3), seed(4)],
        startIndex: 3,
        seed: 1,
      })
      expect(run(session, { type: 'playQueueEntry', entryId: session.playedInCycle[1]!.id })).toBe(session)
      session = run(session, { type: 'playQueueEntry', entryId: session.playedInCycle[0]!.id })
      expect(currentTrack(session)).toBe(1)
      expect(trackNumbers(session.queue)).toEqual([3, 4])
      expect(session.playedInCycle).toEqual([])
    })

    it('queueBehind caps playedInCycle and removes only displayed entries from history', () => {
      const make = (id: string) => ({ id })
      const older = [make('old-1'), make('old-2')]
      const cycle = Array.from({ length: PREVIOUS_DISPLAY_LIMIT + 5 }, (_, index) => make(`c-${index}`))
      const { history, previous } = queueBehind([...older, ...cycle, make('manual-1')], cycle)
      expect(previous).toHaveLength(PREVIOUS_DISPLAY_LIMIT)
      expect(previous[0]!.id).toBe('c-5')
      expect(previous.at(-1)!.id).toBe(`c-${PREVIOUS_DISPLAY_LIMIT + 4}`)
      // Entries in history beyond the displayed cap stay visible under History, as do older and manual entries.
      expect(history.map(entry => entry.id)).toEqual(['old-1', 'old-2', 'c-0', 'c-1', 'c-2', 'c-3', 'c-4', 'manual-1'])
    })

    it('removeFromQueue removes from the queue, playOrder and autoplay queue', () => {
      let session = run(run(playing(4), { type: 'setShuffle', value: true, seed: 2 }), { type: 'setAutoplayQueue', tracks: seeds(50) })
      const victim = session.queue[0]!
      session = run(session, { type: 'removeFromQueue', entryId: victim.id })
      expect(session.queue).not.toContain(victim)
      expect(session.playOrder).not.toContain(victim.id)
      session = run(session, { type: 'removeFromQueue', entryId: session.autoplayQueue[0]!.id })
      expect(session.autoplayQueue).toEqual([])
      expect(run(session, { type: 'removeFromQueue', entryId: 'missing' })).toBe(session)
      expect(run(session, { type: 'removeFromQueue', entryId: session.current!.id })).toBe(session)
    })

    it('removeFromQueue removes individual entries from history and playedInCycle', () => {
      // Earlier collection entry in history only, then a collection started from index 2 so
      // tracks 10 and 11 sit in playedInCycle only, and advancing puts track 12 into both.
      let session = playing(2)
      session = run(session, { type: 'playTracks', tracks: seeds(10, 11, 12, 13, 14), startIndex: 2, seed: 1 })
      session = run(session, { type: 'next' })
      expect(trackNumbers(session.history)).toEqual([1, 12])
      expect(trackNumbers(session.playedInCycle)).toEqual([10, 11, 12])

      // Removing a history-only entry leaves playedInCycle and queue untouched by identity.
      const beforeHistoryOnly = session
      const historyOnly = session.history[0]!
      session = run(session, { type: 'removeFromQueue', entryId: historyOnly.id })
      expect(trackNumbers(session.history)).toEqual([12])
      expect(session.playedInCycle).toBe(beforeHistoryOnly.playedInCycle)
      expect(session.queue).toBe(beforeHistoryOnly.queue)
      expect(session.manual).toBe(beforeHistoryOnly.manual)
      expect(session.autoplayQueue).toBe(beforeHistoryOnly.autoplayQueue)

      // Removing a playedInCycle-only entry leaves history untouched and previous skips past it.
      const beforeCycleOnly = session
      const cycleOnly = session.playedInCycle[1]!
      session = run(session, { type: 'removeFromQueue', entryId: cycleOnly.id })
      expect(trackNumbers(session.playedInCycle)).toEqual([10, 12])
      expect(session.history).toBe(beforeCycleOnly.history)

      // Removing an entry present in both history and playedInCycle hides it from both lists.
      const both = session.history[0]!
      expect(session.playedInCycle.at(-1)).toBe(both)
      session = run(session, { type: 'removeFromQueue', entryId: both.id })
      expect(session.history).toEqual([])
      expect(trackNumbers(session.playedInCycle)).toEqual([10])
      expect(queueBehind(session.history, session.playedInCycle)).toEqual({ history: [], previous: session.playedInCycle })
      expect(currentTrack(run(session, { type: 'previous', restart: false }))).toBe(10)
    })

    it('removeFromQueue drops removed playedInCycle entries from playOrder without breaking shuffle-off or repeat-all', () => {
      let session = playing(6, { shuffle: true, seed: 7 })
      session = run(session, { type: 'next' })
      session = run(session, { type: 'next' })
      const removed = session.playedInCycle[0]!
      const keptTrack = Number(session.playedInCycle[1]!.trackId.slice(-12))
      const removedTrack = Number(removed.trackId.slice(-12))
      session = run(session, { type: 'removeFromQueue', entryId: removed.id })
      expect(session.history.map(entry => entry.id)).not.toContain(removed.id)
      expect(session.playedInCycle.map(entry => entry.id)).not.toContain(removed.id)
      expect(session.playOrder).not.toContain(removed.id)

      const unshuffled = run(session, { type: 'setShuffle', value: false, seed: 0 })
      const allUnshuffled = trackNumbers([...unshuffled.playedInCycle, unshuffled.current!, ...unshuffled.queue])
      expect(allUnshuffled).not.toContain(removedTrack)
      expect(allUnshuffled).toContain(keptTrack)
      expect(allUnshuffled).toEqual([...allUnshuffled].sort((a, b) => a - b))

      let repeated = run(session, { type: 'setRepeat', value: 'all' })
      for (let i = 0; i < session.queue.length + 1; i += 1) repeated = run(repeated, { type: 'next' })
      expect(trackNumbers([repeated.current!, ...repeated.queue])).not.toContain(removedTrack)
    })

    it('moveInQueue moves within the queue and clamps the index', () => {
      let session = playing(5)
      session = run(session, { type: 'moveInQueue', entryId: session.queue[0]!.id, toIndex: 99 })
      expect(trackNumbers(session.queue)).toEqual([3, 4, 5, 2])
      expect(run(session, { type: 'moveInQueue', entryId: session.queue[0]!.id, toIndex: 0 })).toBe(session)
    })

    it('moveInQueue while shuffled makes the new order the one shuffle-off restores', () => {
      let session = run(playing(5), { type: 'setShuffle', value: true, seed: 9 })
      session = run(session, { type: 'moveInQueue', entryId: session.queue[3]!.id, toIndex: 0 })
      const order = session.queue
      expect(session.playOrder).toEqual([session.current!, ...order].map(entry => entry.id))
      expect(run(session, { type: 'setShuffle', value: false, seed: 0 }).queue).toEqual(order)
    })

    it('moveInQueue moves within the autoplay queue', () => {
      let session = run(playing(1), { type: 'setAutoplayQueue', tracks: seeds(50, 51, 52) })
      session = run(session, { type: 'moveInQueue', entryId: session.autoplayQueue[2]!.id, toIndex: 0 })
      expect(trackNumbers(session.autoplayQueue)).toEqual([52, 50, 51])
    })

    it('moveInQueue moves entries across manual, queue, and autoplayQueue', () => {
      // Queue -> manual when manual is empty (0 items) and when manual has 1 item.
      let session = run(playing(4), { type: 'setAutoplayQueue', tracks: seeds(50, 51) })
      const firstFromQueue = session.queue[0]!
      session = run(session, { type: 'moveInQueue', entryId: firstFromQueue.id, toIndex: 0, toList: 'manual' })
      expect(trackNumbers(session.manual)).toEqual([2])
      expect(trackNumbers(session.queue)).toEqual([3, 4])
      expect(session.manual[0]).toBe(firstFromQueue)

      // Manual -> queue when manual has only 1 item (empties manual).
      session = run(session, { type: 'moveInQueue', entryId: firstFromQueue.id, toIndex: 1, toList: 'queue' })
      expect(session.manual).toEqual([])
      expect(trackNumbers(session.queue)).toEqual([3, 2, 4])

      // Queue -> manual at clamped end index, then another into manual with 1 item.
      session = run(session, { type: 'moveInQueue', entryId: session.queue[2]!.id, toIndex: 99, toList: 'manual' })
      expect(trackNumbers(session.manual)).toEqual([4])
      session = run(session, { type: 'moveInQueue', entryId: session.queue[0]!.id, toIndex: 1, toList: 'manual' })
      expect(trackNumbers(session.manual)).toEqual([4, 3])
      expect(trackNumbers(session.queue)).toEqual([2])

      // AutoplayQueue -> manual and autoplayQueue -> queue.
      const auto0 = session.autoplayQueue[0]!
      const auto1 = session.autoplayQueue[1]!
      session = run(session, { type: 'moveInQueue', entryId: auto0.id, toIndex: 1, toList: 'manual' })
      expect(trackNumbers(session.manual)).toEqual([4, 50, 3])
      expect(trackNumbers(session.autoplayQueue)).toEqual([51])
      expect(session.manual[1]).toBe(auto0)

      session = run(session, { type: 'moveInQueue', entryId: auto1.id, toIndex: 0, toList: 'queue' })
      expect(trackNumbers(session.queue)).toEqual([51, 2])
      expect(session.autoplayQueue).toEqual([])
      expect(session.queue[0]).toBe(auto1)

      // Manual -> autoplayQueue and queue -> autoplayQueue.
      const manualEntry = session.manual[0]!
      session = run(session, { type: 'moveInQueue', entryId: manualEntry.id, toIndex: 0, toList: 'autoplayQueue' })
      expect(trackNumbers(session.manual)).toEqual([50, 3])
      expect(trackNumbers(session.autoplayQueue)).toEqual([4])

      const queueEntry = session.queue[1]!
      session = run(session, { type: 'moveInQueue', entryId: queueEntry.id, toIndex: 99, toList: 'autoplayQueue' })
      expect(trackNumbers(session.queue)).toEqual([51])
      expect(trackNumbers(session.autoplayQueue)).toEqual([4, 2])

      // Explicit same toList behaves identically to omitting toList.
      const same = run(session, { type: 'moveInQueue', entryId: session.manual[1]!.id, toIndex: 0, toList: 'manual' })
      expect(trackNumbers(same.manual)).toEqual([3, 50])
      expect(same.queue).toBe(session.queue)
      expect(same.autoplayQueue).toBe(session.autoplayQueue)
      expect(run(same, { type: 'moveInQueue', entryId: same.manual[0]!.id, toIndex: 0, toList: 'manual' })).toBe(same)

      // Unknown entry or current/history entry is a no-op.
      expect(run(session, { type: 'moveInQueue', entryId: 'missing', toIndex: 0, toList: 'manual' })).toBe(session)
      expect(run(session, { type: 'moveInQueue', entryId: session.current!.id, toIndex: 0, toList: 'manual' })).toBe(session)
    })

    it('moveInQueue across lists keeps playOrder intact across shuffle off and on', () => {
      let session = run(playing(6), { type: 'setShuffle', value: true, seed: 9 })
      session = run(session, { type: 'enqueue', tracks: seeds(20), placement: 'last' })
      session = run(session, { type: 'setAutoplayQueue', tracks: seeds(50, 51) })

      // Moving out of queue into manual removes the entry from playOrder without disturbing remaining order.
      const pulled = session.queue[1]!
      const orderWithoutPulled = session.playOrder.filter(id => id !== pulled.id)
      session = run(session, { type: 'moveInQueue', entryId: pulled.id, toIndex: 0, toList: 'manual' })
      expect(session.playOrder).toEqual(orderWithoutPulled)
      expect(session.playOrder).not.toContain(pulled.id)
      // Turning shuffle off restores the remaining context in original order and keeps manual untouched.
      const unshuffledAfterPull = run(session, { type: 'setShuffle', value: false, seed: 0 })
      expect(trackNumbers(unshuffledAfterPull.manual)).toEqual([Number(pulled.trackId.slice(-12)), 20])
      expect(trackNumbers(unshuffledAfterPull.queue)).toEqual(
        [2, 3, 4, 5, 6].filter(n => n !== Number(pulled.trackId.slice(-12))),
      )

      // Moving out of queue into autoplayQueue also removes the entry from playOrder.
      const pushed = session.queue[0]!
      const orderWithoutPushed = session.playOrder.filter(id => id !== pushed.id)
      session = run(session, { type: 'moveInQueue', entryId: pushed.id, toIndex: 0, toList: 'autoplayQueue' })
      expect(session.playOrder).toEqual(orderWithoutPushed)
      expect(session.playOrder).not.toContain(pushed.id)

      // Moving from manual into queue updates playOrder cleanly with no duplicates, so shuffle off keeps its spot.
      const manualTrack = session.manual[1]!
      session = run(session, { type: 'moveInQueue', entryId: manualTrack.id, toIndex: 1, toList: 'queue' })
      expect(new Set(session.playOrder).size).toBe(session.playOrder.length)
      expect(session.playOrder).toContain(manualTrack.id)
      expect(session.playOrder).toEqual([session.current!.id, ...session.queue.map(entry => entry.id)])

      // Moving from autoplayQueue into queue also updates playOrder cleanly.
      const suggested = session.autoplayQueue[1]!
      session = run(session, { type: 'moveInQueue', entryId: suggested.id, toIndex: 0, toList: 'queue' })
      expect(new Set(session.playOrder).size).toBe(session.playOrder.length)
      expect(session.playOrder).toEqual([session.current!.id, ...session.queue.map(entry => entry.id)])

      const expectedOrder = session.queue
      const unshuffled = run(session, { type: 'setShuffle', value: false, seed: 0 })
      expect(unshuffled.playOrder).toEqual([])
      expect(unshuffled.queue).toEqual(expectedOrder)
      // Re-enabling shuffle then turning it off again keeps all entries in queue intact.
      const reshuffled = run(unshuffled, { type: 'setShuffle', value: true, seed: 4 })
      expect(new Set(reshuffled.playOrder).size).toBe(reshuffled.playOrder.length)
      const unshuffledAgain = run(reshuffled, { type: 'setShuffle', value: false, seed: 0 })
      expect(unshuffledAgain.queue).toEqual(expectedOrder)
    })

    it('moveInQueue respects QUEUE_LIMIT across autoplayQueue while allowing manual <-> queue moves at the limit', () => {
      const many = (count: number) => Array.from({ length: count }, (_, index) => seed(index + 1))
      let session = run(playing(1), { type: 'playTracks', tracks: many(COMMAND_TRACK_LIMIT), seed: 1 })
      session = run(session, { type: 'enqueue', tracks: many(QUEUE_LIMIT - COMMAND_TRACK_LIMIT), placement: 'last' })
      session = run(session, { type: 'enqueue', tracks: seeds(99_000), placement: 'last' })
      session = run(session, { type: 'setAutoplayQueue', tracks: seeds(99_001) })
      expect(session.manual.length + session.queue.length).toBe(QUEUE_LIMIT)

      // Moving between manual and queue keeps total unchanged, so it succeeds even at QUEUE_LIMIT.
      const movedDown = run(session, { type: 'moveInQueue', entryId: session.manual[0]!.id, toIndex: 0, toList: 'queue' })
      expect(movedDown.manual.length + movedDown.queue.length).toBe(QUEUE_LIMIT)
      expect(movedDown.queue[0]!.id).toBe(session.manual[0]!.id)
      const movedUp = run(movedDown, { type: 'moveInQueue', entryId: movedDown.queue[0]!.id, toIndex: 0, toList: 'manual' })
      expect(movedUp.manual.length + movedUp.queue.length).toBe(QUEUE_LIMIT)
      expect(movedUp.manual[0]!.id).toBe(session.manual[0]!.id)

      // Moving from autoplayQueue into manual or queue is refused at QUEUE_LIMIT.
      expect(run(session, { type: 'moveInQueue', entryId: session.autoplayQueue[0]!.id, toIndex: 0, toList: 'manual' })).toBe(session)
      expect(run(session, { type: 'moveInQueue', entryId: session.autoplayQueue[0]!.id, toIndex: 0, toList: 'queue' })).toBe(session)

      // Moving into a full autoplayQueue is refused too.
      const fullAutoplay = run(playing(3), { type: 'setAutoplayQueue', tracks: many(QUEUE_LIMIT) })
      expect(fullAutoplay.autoplayQueue).toHaveLength(QUEUE_LIMIT)
      expect(run(fullAutoplay, { type: 'moveInQueue', entryId: fullAutoplay.queue[0]!.id, toIndex: 0, toList: 'autoplayQueue' })).toBe(fullAutoplay)
    })

    it('enqueue changes nothing once the queue would grow past QUEUE_LIMIT, counting both lists', () => {
      const many = (count: number) => Array.from({ length: count }, (_, index) => seed(index + 1))
      let session = run(playing(1), { type: 'playTracks', tracks: many(COMMAND_TRACK_LIMIT), seed: 1 })
      session = run(session, { type: 'enqueue', tracks: many(QUEUE_LIMIT - COMMAND_TRACK_LIMIT), placement: 'next' })
      expect(session.manual.length + session.queue.length).toBe(QUEUE_LIMIT - 1)
      const full = run(session, { type: 'enqueue', tracks: seeds(7), placement: 'last' })
      expect(full.manual.length + full.queue.length).toBe(QUEUE_LIMIT)
      expect(run(full, { type: 'enqueue', tracks: seeds(8), placement: 'last' })).toBe(full)
      expect(run(full, { type: 'enqueue', tracks: seeds(8), placement: 'next' })).toBe(full)
      // Refused as a whole, never cut short.
      expect(run(session, { type: 'enqueue', tracks: seeds(8, 9), placement: 'last' })).toBe(session)
      const shuffled = run(session, { type: 'setShuffle', value: true, seed: 3 })
      expect(run(shuffled, { type: 'enqueue', tracks: seeds(8, 9), placement: 'next' })).toBe(shuffled)
    })

    it('playTracks and setAutoplayQueue never hold more than QUEUE_LIMIT entries', () => {
      const many = (count: number) => Array.from({ length: count }, (_, index) => seed(index + 1))
      expect(COMMAND_TRACK_LIMIT).toBeLessThanOrEqual(QUEUE_LIMIT)
      const replaced = run(playing(1), { type: 'playTracks', tracks: many(COMMAND_TRACK_LIMIT), seed: 1 })
      expect(replaced.queue).toHaveLength(COMMAND_TRACK_LIMIT - 1)
      expect(run(replaced, { type: 'playTracks', tracks: many(COMMAND_TRACK_LIMIT + 1), seed: 1 })).toBe(replaced)
      const suggested = run(playing(1), { type: 'setAutoplayQueue', tracks: many(QUEUE_LIMIT + 5) })
      expect(suggested.autoplayQueue).toHaveLength(QUEUE_LIMIT)
      expect(currentTrack(suggested)).toBe(1)
      expect(run(suggested, { type: 'appendAutoplayQueue', tracks: seeds(99) })).toBe(suggested)
    })

    it('appendAutoplayQueue appends suggestions while keeping existing entry ids and caps at QUEUE_LIMIT', () => {
      const initial = run(playing(1), { type: 'setAutoplayQueue', tracks: seeds(50, 51) })
      expect(run(initial, { type: 'appendAutoplayQueue', tracks: [] })).toBe(initial)
      const head = initial.autoplayQueue
      const appended = run(initial, { type: 'appendAutoplayQueue', tracks: seeds(52, 53) })
      expect(appended.autoplayQueue.slice(0, 2)).toEqual(head)
      expect(appended.autoplayQueue[0]).toBe(head[0])
      expect(appended.autoplayQueue[1]).toBe(head[1])
      expect(trackNumbers(appended.autoplayQueue)).toEqual([50, 51, 52, 53])
      expect(appended.autoplayQueue.every(entry => entry.autoplay === true)).toBe(true)
      const almostFull = run(playing(1), {
        type: 'setAutoplayQueue',
        tracks: Array.from({ length: QUEUE_LIMIT - 1 }, (_, index) => seed(index + 1)),
      })
      const topped = run(almostFull, { type: 'appendAutoplayQueue', tracks: seeds(9001, 9002) })
      expect(topped.autoplayQueue).toHaveLength(QUEUE_LIMIT)
      expect(topped.autoplayQueue.at(-1)?.trackId).toBe(track(9001))
    })

    it('clearQueue empties the songs queued by hand only; clearHistory the history', () => {
      let session = run(run(playing(3), { type: 'next' }), { type: 'enqueue', tracks: seeds(8), placement: 'last' })
      expect(run(playing(3), { type: 'clearQueue' }).queue).toHaveLength(2)
      session = run(session, { type: 'clearQueue' })
      expect(session.manual).toEqual([])
      expect(trackNumbers(session.queue)).toEqual([3])
      expect(run(session, { type: 'clearQueue' })).toBe(session)
      session = run(session, { type: 'clearHistory' })
      expect(session.history).toEqual([])
      expect(run(session, { type: 'clearHistory' })).toBe(session)
    })
  })

  describe('songs queued by hand', () => {
    it('play before the rest of the context, and playTracks keeps them after the song it starts', () => {
      let session = run(playing(3), { type: 'enqueue', tracks: seeds(8, 9), placement: 'last' })
      session = run(session, { type: 'next' })
      expect(currentTrack(session)).toBe(8)
      expect(session.fromManual).toBe(true)
      session = run(session, { type: 'playTracks', tracks: seeds(20, 21, 22), startIndex: 1, seed: 1, context: { type: 'album', id: 'b', title: 'B' } })
      expect(currentTrack(session)).toBe(21)
      expect(session.fromManual).toBe(false)
      expect(trackNumbers(session.manual)).toEqual([9])
      expect(trackNumbers(session.queue)).toEqual([22])
      // The song queued by hand that played was heard, not part of the new context.
      expect(trackNumbers(session.playedInCycle)).toEqual([20])
      const order: number[] = []
      for (let i = 0; i < 2; i += 1) {
        session = run(session, { type: 'next' })
        order.push(currentTrack(session)!)
      }
      expect(order).toEqual([9, 22])
    })

    it('never go behind the current entry, so repeat all and previous leave them out', () => {
      let session = run(playing(2), { type: 'enqueue', tracks: seeds(8), placement: 'last' })
      session = run(session, { type: 'setRepeat', value: 'all' })
      session = run(session, { type: 'next' })
      expect(currentTrack(session)).toBe(8)
      session = run(session, { type: 'next' })
      expect(currentTrack(session)).toBe(2)
      expect(trackNumbers(session.playedInCycle)).toEqual([1])
      expect(trackNumbers(session.history)).toEqual([1, 8])
      session = run(session, { type: 'next' })
      expect(currentTrack(session)).toBe(1)
      expect(trackNumbers(session.queue)).toEqual([2])
    })

    it('previous puts one queued by hand back at the front of them', () => {
      let session = run(playing(3), { type: 'enqueue', tracks: seeds(8, 9), placement: 'last' })
      session = run(session, { type: 'next' })
      session = run(session, { type: 'previous' }, 1000)
      expect(currentTrack(session)).toBe(1)
      expect(session.fromManual).toBe(false)
      expect(trackNumbers(session.manual)).toEqual([8, 9])
      expect(trackNumbers(session.queue)).toEqual([2, 3])
    })

    it('are taken out and moved within their own list', () => {
      let session = run(playing(3), { type: 'enqueue', tracks: seeds(7, 8, 9), placement: 'last' })
      const context = session.queue
      session = run(session, { type: 'moveInQueue', entryId: session.manual[2]!.id, toIndex: 0 })
      expect(trackNumbers(session.manual)).toEqual([9, 7, 8])
      expect(session.queue).toBe(context)
      session = run(session, { type: 'removeFromQueue', entryId: session.manual[1]!.id })
      expect(trackNumbers(session.manual)).toEqual([9, 8])
      expect(session.queue).toBe(context)
    })

    it('count toward the end-of-queue sleep timer', () => {
      let session = run(playing(1), { type: 'enqueue', tracks: seeds(8), placement: 'last' })
      session = run(session, { type: 'setSleepTimer', timer: { kind: 'queue' } })
      const ended = run(session, { type: 'trackEnded', entryId: session.current!.id })
      expect(currentTrack(ended)).toBe(8)
      expect(ended.playing).toBe(true)
      expect(sleepRemainingMs(session, 0)).toBe(400_000)
    })
  })

  describe('continueFrom', () => {
    const albumContext = { type: 'album' as const, id: 'album-b', title: 'B' }

    it('makes the list the context around the song playing, without touching playback', () => {
      let session = run(playing(3, { context: { type: 'liked', id: null, title: null } }), { type: 'enqueue', tracks: seeds(9), placement: 'last' })
      session = run(session, { type: 'setAutoplayQueue', tracks: seeds(50) })
      session = run(session, { type: 'seek', positionMs: 30_000 }, 2000)
      const current = session.current!
      const next = run(session, { type: 'continueFrom', tracks: seeds(20, 1, 21, 22), index: 1, seed: 1, context: albumContext }, 3000)
      expect(next).toMatchObject({ current, playing: true, positionMs: 30_000, anchorAt: 2000, context: albumContext, fromManual: false })
      expect(trackNumbers(next.queue)).toEqual([21, 22])
      expect(trackNumbers(next.playedInCycle)).toEqual([20])
      expect(trackNumbers(next.manual)).toEqual([9])
      expect(next.autoplayQueue).toEqual([])
      expect(next.history).toBe(session.history)
      const ids = [next.current, ...next.manual, ...next.queue, ...next.playedInCycle].map(entry => entry!.id)
      expect(new Set(ids).size).toBe(ids.length)
      // What was queued by hand still plays first, then the new context.
      expect(currentTrack(run(next, { type: 'next' }))).toBe(9)
      expect(currentTrack(run(run(next, { type: 'next' }), { type: 'next' }))).toBe(21)
    })

    it('while shuffled, queues the rest of the list in a new order', () => {
      const session = playing(3, { shuffle: true, seed: 4 })
      const at = currentTrack(session)!
      const tracks = seeds(20, at, 21, 22, 23)
      const next = run(session, { type: 'continueFrom', tracks, index: 1, seed: 7, context: albumContext })
      expect(next.current).toBe(session.current)
      expect(trackNumbers(next.queue).sort((a, b) => a - b)).toEqual([20, 21, 22, 23])
      expect(next.playedInCycle).toEqual([])
      expect(next.playOrder).toHaveLength(5)
      expect(next.playOrder[1]).toBe(session.current!.id)
      const unshuffled = run(next, { type: 'setShuffle', value: false, seed: 0 })
      expect(trackNumbers(unshuffled.queue)).toEqual([21, 22, 23])
      expect(trackNumbers(unshuffled.playedInCycle)).toEqual([20])
    })

    it('takes over from a song queued by hand, which then belongs to the list', () => {
      let session = run(playing(2), { type: 'enqueue', tracks: seeds(9), placement: 'last' })
      session = run(session, { type: 'next' })
      expect(session.fromManual).toBe(true)
      session = run(session, { type: 'continueFrom', tracks: seeds(8, 9, 10), index: 1, seed: 1, context: albumContext })
      expect(session.fromManual).toBe(false)
      expect(trackNumbers(session.queue)).toEqual([10])
      expect(currentTrack(run(session, { type: 'previous' }, 1000))).toBe(8)
    })

    it('changes nothing unless the row is the song playing', () => {
      const session = playing(3)
      expect(run(session, { type: 'continueFrom', tracks: seeds(20, 21), index: 1, seed: 1, context: albumContext })).toBe(session)
      expect(run(session, { type: 'continueFrom', tracks: seeds(1), index: 3, seed: 1, context: albumContext })).toBe(session)
      const empty = createInitialSession()
      expect(run(empty, { type: 'continueFrom', tracks: seeds(1), index: 0, seed: 1, context: albumContext })).toBe(empty)
    })
  })

  describe('settings', () => {
    it('repeat, autoplay and volume', () => {
      let session = createInitialSession()
      session = run(session, { type: 'setRepeat', value: 'all' })
      session = run(session, { type: 'setAutoplay', value: false })
      session = run(session, { type: 'setVolume', deviceId: 'phone', value: 0.5 })
      expect(session).toMatchObject({ repeat: 'all', autoplay: false, volumes: { phone: 0.5 } })
      expect(run(session, { type: 'setRepeat', value: 'all' })).toBe(session)
      expect(run(session, { type: 'setVolume', deviceId: 'phone', value: 0.5 })).toBe(session)
      expect(run(session, { type: 'setVolume', deviceId: 'phone', value: 2 })).toBe(session)
    })
  })

  describe('on-demand entries', () => {
    const preparing = () => run(createInitialSession(), {
      type: 'playTracks',
      tracks: [seed(1, { state: 'preparing' }), seed(2), seed(1, { state: 'preparing' }), seed(3)],
      seed: 1,
    }, 0)

    it('ready un-stalls the current entry and updates every entry of the track', () => {
      const session = run(preparing(), { type: 'setEntryState', trackId: track(1), state: 'ready' }, 5000)
      expect(session).toMatchObject({ stalled: false, positionMs: 0, anchorAt: 5000, playing: true })
      expect(session.current!.state).toBe('ready')
      expect(session.queue[1]!.state).toBe('ready')
      expect(positionAt(session, 6000)).toBe(1000)
    })

    it('failed on the current entry advances to the next playable entry', () => {
      let session = preparing()
      session = run(session, { type: 'setEntryState', trackId: track(1), state: 'failed' }, 5000)
      expect(currentTrack(session)).toBe(2)
      expect(session.history).toEqual([])
      session = run(session, { type: 'next' })
      expect(currentTrack(session)).toBe(3)
      expect(session.queue).toEqual([])
    })

    it('failed with nothing playable left pauses on the failed entry', () => {
      let session = run(createInitialSession(), { type: 'playTracks', tracks: [seed(1, { state: 'preparing' })], seed: 1 }, 0)
      session = run(session, { type: 'setAutoplay', value: false })
      session = run(session, { type: 'setEntryState', trackId: track(1), state: 'failed' })
      expect(session).toMatchObject({ playing: false, stalled: false, positionMs: 0, current: { state: 'failed' } })
      expect(run(session, { type: 'previous' })).toMatchObject({ positionMs: 0 })
    })

    it('playQueueEntry refuses a failed entry, previous skips failed history', () => {
      let session = run(playing(3), { type: 'next' })
      session = run(session, { type: 'setEntryState', trackId: track(3), state: 'failed' })
      expect(run(session, { type: 'playQueueEntry', entryId: session.queue[0]!.id })).toBe(session)
      session = run(session, { type: 'setEntryState', trackId: track(1), state: 'failed' })
      expect(currentTrack(run(session, { type: 'previous' }, 1000))).toBe(2)
    })

    it('failed leaves a ready current entry playing and fails its other entries', () => {
      let session = run(preparing(), { type: 'setEntryState', trackId: track(1), state: 'ready' }, 5000)
      session = run(session, { type: 'setEntryState', trackId: track(1), state: 'failed' }, 6000)
      expect(session).toMatchObject({ playing: true, current: { trackId: track(1), state: 'ready' } })
      expect(positionAt(session, 7000)).toBe(2000)
      expect(session.queue[1]).toMatchObject({ trackId: track(1), state: 'failed' })
    })

    it('unknown track is a no-op', () => {
      const session = playing()
      expect(run(session, { type: 'setEntryState', trackId: track(77), state: 'ready' })).toBe(session)
    })
  })

  describe('syncPosition', () => {
    it('re-anchors at the reported position', () => {
      const session = playing()
      expect(run(session, { type: 'syncPosition', entryId: session.current!.id, positionMs: 4000, stalled: true }, 5000))
        .toMatchObject({ positionMs: 4000, anchorAt: 5000, stalled: true })
      expect(run(session, { type: 'syncPosition', entryId: 'other', positionMs: 4000, stalled: false })).toBe(session)
    })
  })

  describe('split, join and queueChanged', () => {
    it('round-trips and detects queue changes', () => {
      const session = playing()
      const { state, queue } = splitSession(session)
      expect(SessionState.parse(state)).toEqual(state)
      expect(SessionQueue.parse(queue)).toEqual(queue)
      expect(joinSession(state, queue)).toEqual(session)
      expect(queueChanged(session, run(session, { type: 'pause' }))).toBe(false)
      expect(queueChanged(session, run(session, { type: 'next' }))).toBe(true)
      expect(queueChanged(session, run(session, { type: 'setEntryState', trackId: track(1), state: 'ready' }))).toBe(false)
    })
  })
})

describe('reduceSession under random commands', () => {
  /** Mulberry32: a small deterministic PRNG. */
  function prng(seedValue: number) {
    let state = seedValue
    return () => {
      state = (state + 0x6d2b79f5) | 0
      let t = Math.imul(state ^ (state >>> 15), 1 | state)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  function randomCommand(random: () => number, session: Session): AnySessionCommand {
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!
    const int = (max: number) => Math.floor(random() * max)
    const someSeeds = () => Array.from({ length: 1 + int(6) }, () => seed(1 + int(12), {
      state: random() < 0.2 ? 'preparing' : 'ready',
      durationMs: random() < 0.1 ? 0 : 1000 + int(300_000),
      ...(random() < 0.15 ? { blocked: true } : {}),
    }))
    const entryIds = [...session.manual, ...session.queue, ...session.autoplayQueue, ...session.history, ...session.playedInCycle, ...(session.current ? [session.current] : [])].map(entry => entry.id)
    const anEntry = () => (entryIds.length && random() < 0.9 ? pick(entryIds) : 'missing')
    const device = () => pick(['phone', 'web', 'tv'])
    const commands: (() => AnySessionCommand)[] = [
      () => ({ type: 'play' }),
      () => ({ type: 'pause' }),
      () => ({ type: 'next' }),
      () => ({ type: 'previous' }),
      () => ({ type: 'seek', positionMs: int(400_000) }),
      () => ({ type: 'setShuffle', value: random() < 0.5, seed: int(1e9) }),
      () => ({ type: 'setRepeat', value: pick(['off', 'all', 'one'] as const) }),
      () => ({ type: 'setAutoplay', value: random() < 0.5 }),
      () => ({ type: 'playTracks', tracks: someSeeds(), seed: int(1e9), shuffle: random() < 0.5, ...(random() < 0.5 ? { startIndex: int(8) } : {}) }),
      () => ({ type: 'enqueue', tracks: someSeeds(), placement: pick(['next', 'last'] as const) }),
      () => ({ type: 'playQueueEntry', entryId: anEntry() }),
      () => ({ type: 'removeFromQueue', entryId: anEntry() }),
      () => ({
        type: 'moveInQueue',
        entryId: anEntry(),
        toIndex: int(10),
        ...(random() < 0.6 ? { toList: pick(['manual', 'queue', 'autoplayQueue'] as const) } : {}),
      }),
      () => ({ type: 'clearQueue' }),
      () => ({ type: 'clearHistory' }),
      () => ({ type: 'transfer', deviceId: device(), ...(random() < 0.5 ? { play: random() < 0.5 } : {}) }),
      () => ({ type: 'setVolume', deviceId: device(), value: random() }),
      () => ({ type: 'trackEnded', entryId: anEntry() }),
      () => ({ type: 'setEntryState', trackId: track(1 + int(12)), state: pick(['ready', 'preparing', 'failed'] as const) }),
      () => ({ type: 'setBlockedTracks', trackIds: [track(1 + int(12))], blocked: random() < 0.5 }),
      () => ({ type: 'setAutoplayQueue', tracks: random() < 0.2 ? [] : someSeeds() }),
      () => ({ type: 'deviceLost', deviceId: device() }),
      () => ({ type: 'syncPosition', entryId: anEntry(), positionMs: int(400_000), stalled: random() < 0.3 }),
      () => ({ type: 'updateTracks', tracks: [{ trackId: track(1 + int(12)), id: track(1 + int(12)), durationMs: int(400_000) }] }),
      () => ({ type: 'setSleepTimer', timer: pick([null, { kind: 'time', durationMs: 1 + int(60_000) }, { kind: 'track' }, { kind: 'queue' }] as const) }),
      () => ({ type: 'endSleepTimer' }),
    ]
    return pick(commands)()
  }

  function invariantViolations(session: Session): string[] {
    const problems: string[] = []
    const { state, queue } = splitSession(session)
    if (!SessionState.safeParse(state).success) problems.push('state does not match SessionState')
    if (!SessionQueue.safeParse(queue).success) problems.push('queue does not match SessionQueue')
    const ids = [session.current, ...session.manual, ...session.queue, ...session.autoplayQueue, ...session.history].filter(Boolean).map(entry => entry!.id)
    if (new Set(ids).size !== ids.length) problems.push('duplicate entry ids')
    const queueIds = session.queue.map(entry => entry.id)
    if (session.shuffle) {
      const order = new Set(session.playOrder)
      if (order.size !== session.playOrder.length) problems.push('playOrder repeats an id')
      if (!queueIds.every(id => order.has(id))) problems.push('playOrder misses a queued entry')
      if (session.manual.some(entry => order.has(entry.id))) problems.push('playOrder includes a manual entry')
    } else if (session.playOrder.length) {
      problems.push('playOrder set without shuffle')
    }
    if (session.current?.state === 'preparing' && (!session.stalled || session.positionMs !== 0)) problems.push('preparing but not stalled at 0')
    if (session.current && session.current.durationMs > 0 && session.positionMs > session.current.durationMs) problems.push('position past the end')
    if (session.playing && (!session.current || session.current.state === 'failed' || session.current.blocked)) problems.push('playing nothing')
    if (session.playing && session.activeDeviceId === null) problems.push('playing without an active device')
    if (session.history.length > HISTORY_LIMIT) problems.push('history too long')
    if (session.playedInCycle.length > CYCLE_LIMIT) problems.push('cycle too long')
    if (session.current && session.playedInCycle.some(entry => entry.id === session.current!.id)) problems.push('current entry behind itself')
    if (session.current?.skipped !== undefined) problems.push('skipped leaked onto current')
    if (session.manual.some(entry => entry.skipped !== undefined)) problems.push('skipped leaked onto manual')
    if (session.queue.some(entry => entry.skipped !== undefined)) problems.push('skipped leaked onto queue')
    if (session.history.some(entry => entry.skipped !== undefined)) problems.push('skipped leaked onto history')
    if (session.autoplayQueue.some(entry => entry.skipped !== undefined)) problems.push('skipped leaked onto autoplayQueue')
    const historyIds = new Set(session.history.map(entry => entry.id))
    if (session.playedInCycle.some(entry => entry.skipped && historyIds.has(entry.id))) problems.push('skipped entry also in history')
    return problems
  }

  it('never produces an invalid state', () => {
    for (let run = 0; run < 200; run += 1) {
      const random = prng(run + 1)
      let session = createInitialSession()
      let now = 0
      for (let step = 0; step < 150; step += 1) {
        const command = randomCommand(random, session)
        now += Math.floor(random() * 20_000)
        const next = reduceSession(session, { command, now, commandId: `r${run}s${step}`, deviceId: random() < 0.5 ? 'phone' : 'web' })
        const problems = invariantViolations(next)
        if (problems.length) throw new Error(`run ${run}, step ${step}, ${JSON.stringify(command)}: ${problems.join(', ')}`)
        if (next === session) expect(queueChanged(session, next)).toBe(false)
        session = next
      }
    }
  })

  it('is deterministic', () => {
    const play = () => {
      const random = prng(99)
      let session = createInitialSession()
      for (let step = 0; step < 200; step += 1) {
        session = reduceSession(session, { command: randomCommand(random, session), now: step * 1000, commandId: `d${step}`, deviceId: 'phone' })
      }
      return session
    }
    expect(play()).toEqual(play())
  })

  it('skips blocked entries in queue and autoplay, refuses jumping to them, and skips current when blocked', () => {
    const start = reduceSession(createInitialSession(), {
      command: {
        type: 'playTracks',
        tracks: [seed(1, { blocked: true }), seed(2), seed(3, { blocked: true }), seed(4)],
        seed: 1,
      },
      now: 1000,
      commandId: 'c1',
      deviceId: 'web',
    })
    expect(start.current?.trackId).toBe(track(2))
    expect(start.queue.map(entry => ({ trackId: entry.trackId, blocked: entry.blocked }))).toEqual([
      { trackId: track(3), blocked: true },
      { trackId: track(4), blocked: undefined },
    ])
    // Cannot jump directly to a blocked entry.
    expect(reduceSession(start, { command: { type: 'playQueueEntry', entryId: start.queue[0]!.id }, now: 2000, commandId: 'c2' })).toBe(start)
    // Advancing skips the blocked entry and lands on track 4.
    const next = reduceSession(start, { command: { type: 'next' }, now: 3000, commandId: 'c3' })
    expect(next.current?.trackId).toBe(track(4))
    // Autoplay keeps blocked songs in autoplayQueue and skips them when advancing.
    const withAutoplay = reduceSession(next, {
      command: { type: 'setAutoplayQueue', tracks: [seed(5, { blocked: true }), seed(6)] },
      now: 4000,
      commandId: 'c4',
    })
    expect(withAutoplay.autoplayQueue[0]?.blocked).toBe(true)
    const afterAutoplay = reduceSession(withAutoplay, { command: { type: 'trackEnded', entryId: withAutoplay.current!.id }, now: 5000, commandId: 'c5', deviceId: 'web' })
    expect(afterAutoplay.current?.trackId).toBe(track(6))
    // Blocking the currently playing track advances past it (or pauses when nothing playable remains).
    const blockedCurrent = reduceSession(withAutoplay, { command: { type: 'setBlockedTracks', trackIds: [track(4)], blocked: true }, now: 6000, commandId: 'c6' })
    expect(blockedCurrent.current?.trackId).toBe(track(6))
    expect(blockedCurrent.playing).toBe(true)
    // Unblocking restores entries in place.
    const unblocked = reduceSession(start, { command: { type: 'setBlockedTracks', trackIds: [track(3)], blocked: false }, now: 7000, commandId: 'c7' })
    expect(unblocked.queue[0]?.blocked).toBeUndefined()
  })

  it('shuffle then un-shuffle restores collection order from any queue', () => {
    for (let run = 0; run < 100; run += 1) {
      const random = prng(1000 + run)
      const count = 2 + Math.floor(random() * 40)
      let session = playing(count)
      session = reduceSession(session, { command: { type: 'enqueue', tracks: seeds(70, 71), placement: 'last' }, now: 1, commandId: `e${run}` })
      const original = session.queue
      session = reduceSession(session, { command: { type: 'setShuffle', value: true, seed: Math.floor(random() * 1e9) }, now: 2, commandId: `s${run}` })
      session = reduceSession(session, { command: { type: 'setShuffle', value: false, seed: 0 }, now: 3, commandId: `u${run}` })
      expect(session.queue).toEqual(original)
    }
  })
})

describe('peekNextEntry', () => {
  const mkEntry = (n: number, extra: Partial<QueueEntry> = {}): QueueEntry => ({
    id: `e.${n}`,
    trackId: track(n),
    albumId: album,
    durationMs: 200_000,
    state: 'ready',
    ...extra,
  })

  function expectMatchesReducer(session: Session, endCommandId = 'end-cmd') {
    const peeked = peekNextEntry(session, endCommandId)
    if (!session.current) {
      expect(peeked).toBeNull()
      return
    }
    const predicted = reduceParsedSession(session, {
      command: { type: 'trackEnded', entryId: session.current.id },
      now: 10_000,
      commandId: endCommandId,
      deviceId: session.activeDeviceId ?? 'phone',
    })
    const expectedNext = predicted.playing && predicted.current && predicted.current.id !== session.current.id
      ? { entry: predicted.current, fromManual: predicted.fromManual, playing: predicted.playing }
      : null
    const actualNext = peeked && peeked.playing && peeked.entry.id !== session.current.id ? peeked : null
    expect(actualNext).toEqual(expectedNext)
  }

  it('matches reduceParsedSession(trackEnded) across repeat modes, manual queue, autoplay, unavailable entries and sleep timers', () => {
    const base = { ...createInitialSession(), activeDeviceId: 'phone' }
    const currents: (QueueEntry | null)[] = [
      null,
      mkEntry(1),
      mkEntry(1, { state: 'preparing' }),
      mkEntry(1, { state: 'failed' }),
      mkEntry(1, { blocked: true }),
    ]
    const manuals: QueueEntry[][] = [
      [],
      [mkEntry(10, { state: 'failed' }), mkEntry(11, { blocked: true })],
      [mkEntry(10, { state: 'failed' }), mkEntry(12)],
      [mkEntry(13, { state: 'preparing' }), mkEntry(14)],
    ]
    const queues: QueueEntry[][] = [
      [],
      [mkEntry(20, { state: 'failed' }), mkEntry(21, { blocked: true })],
      [mkEntry(20, { blocked: true }), mkEntry(22)],
    ]
    const cycles: QueueEntry[][] = [
      [],
      [mkEntry(30, { state: 'failed' }), mkEntry(31, { blocked: true })],
      [mkEntry(30, { state: 'failed' }), mkEntry(32)],
      [mkEntry(30, { state: 'failed', skipped: true }), mkEntry(33, { skipped: true })],
    ]
    const autoplays: QueueEntry[][] = [
      [],
      [mkEntry(40, { state: 'failed' }), mkEntry(41)],
    ]
    const timers: Session['sleepTimer'][] = [
      undefined,
      { kind: 'track' },
      { kind: 'queue' },
      { kind: 'time', endsAt: 999_999, durationMs: 60_000 },
    ]

    for (const current of currents) {
      for (const repeat of ['off', 'all', 'one'] as const) {
        for (const playingState of [true, false]) {
          for (const fromManual of [false, true]) {
            for (const manual of manuals) {
              for (const queue of queues) {
                for (const playedInCycle of cycles) {
                  for (const autoplay of [false, true]) {
                    for (const autoplayQueue of autoplays) {
                      for (const sleepTimer of timers) {
                        expectMatchesReducer({
                          ...base,
                          current,
                          repeat,
                          playing: playingState,
                          fromManual,
                          manual,
                          queue,
                          playedInCycle,
                          autoplay,
                          autoplayQueue,
                          ...(sleepTimer ? { sleepTimer } : {}),
                        })
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  })
})

describe('applyUndo(clearQueue)', () => {
  it('restores cleared entries while skipping any already held anywhere in the session', () => {
    let session = playing(4)
    session = run(session, { type: 'enqueue', tracks: seeds(10, 11, 12, 13, 14), placement: 'last' })
    const beforeClear = session
    const cleared = run(beforeClear, { type: 'clearQueue' })
    const step = undoStepFor({ type: 'clearQueue' }, 'clear-1', beforeClear, cleared, 2000)!
    expect(step.type).toBe('clearQueue')

    const [e0, e1, e2, e3, e4] = beforeClear.manual
    // Reintroduce some cleared entries across current, manual, queue, history and playedInCycle.
    const overlapping: Session = {
      ...cleared,
      current: e0!,
      manual: [e1!, ...cleared.manual],
      queue: [...cleared.queue, e2!],
      history: [...cleared.history, e3!],
    }
    const undone = applyUndo(overlapping, step, 2500, 'undo-1')
    expect(typeof undone).not.toBe('string')
    const restored = undone as Session
    expect(restored.manual.map(entry => entry.id)).toEqual([e4!.id, e1!.id])

    // When every cleared entry is already held, undo reports nothing_to_undo.
    const allHeld: Session = { ...overlapping, playedInCycle: [...overlapping.playedInCycle, e4!] }
    expect(applyUndo(allHeld, step, 2600, 'undo-2')).toBe('nothing_to_undo')
  })
})

describe('setShuffle(false) O(N) order restoration', () => {
  it('restores original playOrder with unranked entries, unplayable history, and fromManual states', () => {
    let session = run(createInitialSession(), {
      type: 'playTracks',
      tracks: seeds(...Array.from({ length: 10 }, (_, i) => i + 1)),
      seed: 123,
      shuffle: true,
    })
    const originalOrder = [...session.playOrder]
    // Advance a few tracks so playedInCycle holds ranked entries, plus inject an unranked entry and a failed entry.
    session = run(session, { type: 'next' })
    session = run(session, { type: 'next' })
    const failedEntry = { ...session.playedInCycle[0]!, state: 'failed' as const }
    const unrankedBehind = { id: 'unranked.behind', trackId: track(99), albumId: null, durationMs: 1000, state: 'ready' as const }
    const unrankedQueue = { id: 'unranked.queue', trackId: track(98), albumId: null, durationMs: 1000, state: 'ready' as const }
    const augmented: Session = {
      ...session,
      playedInCycle: [unrankedBehind, failedEntry, ...session.playedInCycle.slice(1)],
      queue: [...session.queue, unrankedQueue],
    }

    const unshuffled = run(augmented, { type: 'setShuffle', value: false, seed: 1 })
    expect(unshuffled.shuffle).toBe(false)
    expect(unshuffled.playOrder).toEqual([])
    // Unranked/failed entries from playedInCycle stay at the front of playedInCycle.
    expect(unshuffled.playedInCycle[0]).toBe(unrankedBehind)
    expect(unshuffled.playedInCycle[1]).toBe(failedEntry)
    // Unranked queue entry stays at the tail of queue.
    expect(unshuffled.queue.at(-1)).toBe(unrankedQueue)
    // All ranked entries across playedInCycle + current + queue follow original playOrder.
    const currentIndex = originalOrder.indexOf(augmented.current!.id)
    const rankedBefore = unshuffled.playedInCycle.slice(2)
    for (let i = 1; i < rankedBefore.length; i += 1) {
      expect(originalOrder.indexOf(rankedBefore[i - 1]!.id)).toBeLessThan(originalOrder.indexOf(rankedBefore[i]!.id))
    }
    for (const entry of rankedBefore) expect(originalOrder.indexOf(entry.id)).toBeLessThan(currentIndex)
    // Total count of ranked entries before + current + after matches all playable ranked entries.
    expect(rankedBefore.length + 1 + (unshuffled.queue.length - 1)).toBe(9)

    // When current is fromManual, only queue is sorted back to playOrder.
    const fromManual: Session = { ...augmented, fromManual: true }
    const unshuffledManual = run(fromManual, { type: 'setShuffle', value: false, seed: 1 })
    expect(unshuffledManual.queue.at(-1)).toBe(unrankedQueue)
    const rankedQueue = unshuffledManual.queue.slice(0, -1)
    for (let i = 1; i < rankedQueue.length; i += 1) {
      expect(originalOrder.indexOf(rankedQueue[i - 1]!.id)).toBeLessThan(originalOrder.indexOf(rankedQueue[i]!.id))
    }
  })
})
