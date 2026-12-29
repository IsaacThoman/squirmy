import { type QueueOp, type QueueSeed, SessionQueueOps } from '@squirmy/contracts'
import { describe, expect, it } from 'vitest'
import { applyQueueOps, diffQueue, QUEUE_OPS_LIMITS, queueLengths } from './queue-ops.js'
import { type AnySessionCommand, createInitialSession, HISTORY_LIMIT, reduceSession, type Session, splitSession } from './reducer.js'
import { isValidSessionQueueOps } from './validate.js'

const track = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const seed = (n: number, extra: Partial<QueueSeed> = {}): QueueSeed => ({ trackId: track(n), albumId: track(999), durationMs: 200_000, ...extra })
const seeds = (count: number, from = 1) => Array.from({ length: count }, (_, i) => seed(from + i))
const LISTS = ['manual', 'queue', 'history', 'autoplayQueue', 'playOrder', 'playedInCycle'] as const
const UNLIMITED = { inline: Infinity, permute: Infinity, bytes: Infinity }

let serial = 0
function run(session: Session, command: AnySessionCommand, now = 1000): Session {
  serial += 1
  return reduceSession(session, { command, now, commandId: `c${serial}`, deviceId: 'phone' })
}

/** Diffs, sends the operations through JSON as the socket would, and applies them. */
function roundTrip(previous: Session, next: Session, limits = UNLIMITED) {
  const before = splitSession(previous).queue
  const after = splitSession(next).queue
  const ops = diffQueue(before, after, limits)
  if (!ops) return { ops, applied: null, before, after }
  const message = JSON.parse(JSON.stringify({ version: 2, queueVersion: 2, baseQueueVersion: 1, scope: { type: 'shared' }, lengths: queueLengths(after), ops }))
  const parsed = SessionQueueOps.parse(message)
  return { ops, applied: applyQueueOps(before, parsed.ops, parsed.lengths), before, after }
}

const bytes = (ops: QueueOp[] | null) => JSON.stringify(ops).length

describe('diffQueue and applyQueueOps', () => {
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
    const someSeeds = (most: number) => Array.from({ length: 1 + int(most) }, () => seed(1 + int(40), {
      state: random() < 0.2 ? 'preparing' : 'ready',
      durationMs: random() < 0.1 ? 0 : 1000 + int(300_000),
    }))
    const entryIds = [...session.manual, ...session.queue, ...session.autoplayQueue, ...session.history, ...session.playedInCycle, ...(session.current ? [session.current] : [])].map(entry => entry.id)
    const anEntry = () => (entryIds.length && random() < 0.95 ? pick(entryIds) : 'missing')
    const current = () => session.current?.id ?? 'missing'
    const commands: [weight: number, make: () => AnySessionCommand][] = [
      [1, () => ({ type: 'play' })],
      [1, () => ({ type: 'pause' })],
      [3, () => ({ type: 'next' })],
      [2, () => ({ type: 'previous', ...(random() < 0.5 ? { restart: false } : {}) })],
      [1, () => ({ type: 'setShuffle', value: random() < 0.5, seed: int(1e9) })],
      [1, () => ({ type: 'setRepeat', value: pick(['off', 'all', 'one'] as const) })],
      [1, () => ({ type: 'setAutoplay', value: random() < 0.5 })],
      [1, () => ({ type: 'playTracks', tracks: someSeeds(80), seed: int(1e9), shuffle: random() < 0.3, ...(random() < 0.5 ? { startIndex: int(60) } : {}) })],
      [1, () => {
        const tracks = someSeeds(30)
        const index = int(tracks.length)
        if (session.current) tracks[index] = seed(Number(session.current.trackId.slice(-12)))
        return { type: 'continueFrom', tracks, index, seed: int(1e9), context: { type: 'album', id: 'a', title: 'A' } }
      }],
      [3, () => ({ type: 'enqueue', tracks: someSeeds(6), placement: pick(['next', 'last'] as const) })],
      [2, () => ({ type: 'playQueueEntry', entryId: anEntry() })],
      [2, () => ({ type: 'removeFromQueue', entryId: anEntry() })],
      [2, () => ({
        type: 'moveInQueue',
        entryId: anEntry(),
        toIndex: int(80),
        ...(random() < 0.6 ? { toList: pick(['manual', 'queue', 'autoplayQueue'] as const) } : {}),
      })],
      [0.3, () => ({ type: 'clearQueue' })],
      [0.3, () => ({ type: 'clearHistory' })],
      [6, () => ({ type: 'trackEnded', entryId: current() })],
      [2, () => ({ type: 'setEntryState', trackId: track(1 + int(40)), state: pick(['ready', 'preparing', 'failed'] as const) })],
      [1, () => ({ type: 'setAutoplayQueue', tracks: random() < 0.2 ? [] : someSeeds(20) })],
      [1, () => ({ type: 'appendAutoplayQueue', tracks: someSeeds(6) })],
      [1, () => ({ type: 'updateTracks', tracks: [{ trackId: track(1 + int(40)), id: track(1 + int(40)), durationMs: int(400_000) }] })],
    ]
    const total = commands.reduce((sum, [weight]) => sum + weight, 0)
    let roll = random() * total
    for (const [weight, make] of commands) {
      roll -= weight
      if (roll < 0) return make()
    }
    return commands[0]![1]()
  }

  it('turns the previous queue into the next under random commands, leaving untouched lists as they were', () => {
    for (let round = 0; round < 120; round += 1) {
      const random = prng(round + 1)
      let session = run(createInitialSession(), { type: 'playTracks', tracks: seeds(30), seed: 1 }, 0)
      let now = 0
      for (let step = 0; step < 250; step += 1) {
        const command = randomCommand(random, session)
        now += Math.floor(random() * 20_000)
        const next = reduceSession(session, { command, now, commandId: `r${round}s${step}`, deviceId: 'phone' })
        const { ops, applied, before, after } = roundTrip(session, next)
        const where = `round ${round}, step ${step}, ${command.type}`
        expect(ops, where).not.toBeNull()
        expect(applied, where).toEqual(after)
        for (const list of LISTS) if (before[list] === after[list]) expect(applied![list], `${where}: ${list}`).toBe(before[list])
        // Within the limits, the operations either fit or the change goes whole.
        const limited = diffQueue(before, after)
        if (limited) expect(applyQueueOps(before, limited, queueLengths(after)), where).toEqual(after)
        session = next
      }
    }
    // 30,000 commands from a seeded generator: about a second here, but several on a busy CI runner.
  }, 30_000)

  it('sends a track end on a full queue in a few hundred bytes', () => {
    let session = run(createInitialSession(), { type: 'playTracks', tracks: seeds(5000), seed: 1 }, 0)
    session = run(session, { type: 'enqueue', tracks: seeds(4999, 5001), placement: 'last' })
    // Fill the history and the cycle to their caps, so they drop from the front as they grow.
    for (let i = 0; i < HISTORY_LIMIT + 5; i += 1) session = run(session, { type: 'trackEnded', entryId: session.current!.id })
    const next = run(session, { type: 'trackEnded', entryId: session.current!.id })
    const { ops, applied, after } = roundTrip(session, next, QUEUE_OPS_LIMITS)
    expect(applied).toEqual(after)
    expect(bytes(ops)).toBeLessThan(600)
    expect(JSON.stringify(splitSession(next).queue).length).toBeGreaterThan(1_000_000)
  })

  it('writes an entry another list already holds as a ref', () => {
    const session = run(createInitialSession(), { type: 'playTracks', tracks: seeds(10), seed: 1 }, 0)
    const id = session.queue[4]!.id
    const next = run(session, { type: 'playQueueEntry', entryId: session.queue[5]!.id })
    const { ops, applied, after } = roundTrip(session, next)
    expect(applied).toEqual(after)
    // The skipped entries move behind the current one by ref with a skipped delta; only the entry that was playing is written out.
    expect(JSON.stringify(ops)).toContain(`{"ref":"${id}","skipped":true}`)
    expect(ops!.flatMap(op => (op.op === 'splice' ? op.insert : [])).filter(item => typeof item === 'object' && !('ref' in item))).toHaveLength(1)
  })

  it('keeps >256 forward-skipped and rewound entries incremental via skipped ref deltas instead of falling back to a full snapshot', () => {
    const session = run(createInitialSession(), { type: 'playTracks', tracks: seeds(5000), seed: 1 }, 0)
    const jumped = run(session, { type: 'playQueueEntry', entryId: session.queue[300]!.id })
    const forward = roundTrip(session, jumped, QUEUE_OPS_LIMITS)
    expect(forward.ops).not.toBeNull()
    expect(forward.applied).toEqual(forward.after)
    const forwardInlined = forward.ops!.flatMap(op => (op.op === 'splice' ? op.insert : [])).filter(item => typeof item === 'object' && !('ref' in item))
    expect(forwardInlined).toHaveLength(1)
    expect(bytes(forward.ops)).toBeLessThan(20_000)
    expect(JSON.stringify(forward.after).length).toBeGreaterThan(700_000)

    // Rewinding back across those 300 skipped entries clears `skipped` via `{ ref, skipped: false }` with 0 inlined entries.
    const rewound = run(jumped, { type: 'playQueueEntry', entryId: jumped.playedInCycle[1]!.id })
    const backward = roundTrip(jumped, rewound, QUEUE_OPS_LIMITS)
    expect(backward.ops).not.toBeNull()
    expect(backward.applied).toEqual(backward.after)
    expect(JSON.stringify(backward.ops)).toContain('"skipped":false')
    const backwardInlined = backward.ops!.flatMap(op => (op.op === 'splice' ? op.insert : [])).filter(item => typeof item === 'object' && !('ref' in item))
    expect(backwardInlined).toHaveLength(1) // displaced current only
    expect(bytes(backward.ops)).toBeLessThan(20_000)

    // Validating queueOps accepts valid skipped flags and rejects invalid ones.
    const validMsg = { version: 2, queueVersion: 2, baseQueueVersion: 1, scope: { type: 'shared' }, lengths: queueLengths(forward.after), ops: forward.ops }
    expect(isValidSessionQueueOps(validMsg)).toBe(true)
    expect(isValidSessionQueueOps({
      ...validMsg,
      ops: [{ op: 'splice', list: 'playedInCycle', at: 0, remove: 0, insert: [{ ref: 'c1.1', skipped: 'bad' }] }],
    })).toBe(false)
    expect(isValidSessionQueueOps({
      ...validMsg,
      ops: [{ op: 'splice', list: 'playedInCycle', at: 0, remove: 0, insert: [{ ...session.current!, skipped: false }] }],
    })).toBe(false)
  })

  it('diffs in-place skipped changes with a skipped ref patch and stays mixed-version compatible', () => {
    const base = splitSession(run(createInitialSession(), { type: 'playTracks', tracks: seeds(4), startIndex: 2, seed: 1, shuffle: false }, 0)).queue
    const clearedFirst = { ...base, playedInCycle: [{ ...base.playedInCycle[0]! }, base.playedInCycle[1]!] }
    delete clearedFirst.playedInCycle[0]!.skipped
    const ops = diffQueue(base, clearedFirst, QUEUE_OPS_LIMITS)
    expect(ops).toEqual([{ op: 'patch', list: 'playedInCycle', at: 0, entry: { ref: base.playedInCycle[0]!.id, skipped: false } }])
    const wire = JSON.parse(JSON.stringify({ version: 2, queueVersion: 2, baseQueueVersion: 1, scope: { type: 'shared' }, lengths: queueLengths(clearedFirst), ops }))
    expect(isValidSessionQueueOps(wire)).toBe(true)
    const parsed = SessionQueueOps.parse(wire)
    expect(applyQueueOps(base, parsed.ops, parsed.lengths)).toEqual(clearedFirst)

    // Old server -> new client: plain refs and entries without `skipped` validate and apply cleanly.
    const legacyBase = {
      ...base,
      playedInCycle: base.playedInCycle.map(({ skipped: _skipped, ...rest }) => rest),
    }
    const oldServerOps: QueueOp[] = [
      { op: 'splice', list: 'queue', at: 0, remove: 0, insert: [{ ref: legacyBase.playedInCycle[0]!.id }] },
      { op: 'splice', list: 'playedInCycle', at: 0, remove: 1, insert: [] },
    ]
    const oldServerLengths = { ...queueLengths(legacyBase), queue: legacyBase.queue.length + 1, playedInCycle: legacyBase.playedInCycle.length - 1 }
    const oldServerWire = { version: 2, queueVersion: 2, baseQueueVersion: 1, scope: { type: 'shared' }, lengths: oldServerLengths, ops: oldServerOps }
    expect(isValidSessionQueueOps(oldServerWire)).toBe(true)
    expect(applyQueueOps(legacyBase, oldServerOps, oldServerLengths)?.queue[0]?.skipped).toBeUndefined()

    // New server -> old client: stripping `skipped` from QueueEntryRef (as an older client ignoring unknown keys does)
    // still resolves refs and matches lengths, and any stale skipped marker left on `queue` is stripped if later played.
    const started = run(createInitialSession(), { type: 'playTracks', tracks: seeds(6), startIndex: 2, seed: 1, shuffle: false }, 0)
    const shuffled = run(started, { type: 'setShuffle', value: true, seed: 7 })
    const shuffleOps = diffQueue(splitSession(started).queue, splitSession(shuffled).queue, QUEUE_OPS_LIMITS)!
    const oldClientOps = shuffleOps.map((op): QueueOp => {
      if (op.op === 'splice') {
        return { ...op, insert: op.insert.map(item => (typeof item === 'object' && 'ref' in item ? { ref: item.ref } : item)) }
      }
      return op
    })
    const oldClientQueue = applyQueueOps(splitSession(started).queue, oldClientOps, queueLengths(splitSession(shuffled).queue))
    expect(oldClientQueue).not.toBeNull()
    expect(queueLengths(oldClientQueue!)).toEqual(queueLengths(splitSession(shuffled).queue))
    // Even if an upgraded client resumes offline from that saved queue with a stale skipped flag on `queue`, playing clears it.
    let resumed: Session = { ...shuffled, ...oldClientQueue! }
    while (resumed.queue.length > 0) {
      resumed = run(resumed, { type: 'next' })
      expect(resumed.current?.skipped).toBeUndefined()
      expect(resumed.history.every(entry => entry.skipped === undefined)).toBe(true)
      expect(resumed.playedInCycle.every(entry => entry.skipped === undefined)).toBe(true)
    }
  })

  it('carries the songs queued by hand as their own list', () => {
    const session = run(createInitialSession(), { type: 'playTracks', tracks: seeds(10), seed: 1 }, 0)
    const added = run(session, { type: 'enqueue', tracks: seeds(2, 50), placement: 'last' })
    const first = roundTrip(session, added)
    expect(first.applied).toEqual(first.after)
    expect(first.ops!.map(op => op.list)).toEqual(['manual'])
    const played = run(added, { type: 'next' })
    const second = roundTrip(added, played)
    expect(second.applied).toEqual(second.after)
    expect(second.applied!.queue).toBe(second.before.queue)
    expect(queueLengths(second.after)).toMatchObject({ manual: 1, queue: 9 })
  })

  it('moves one entry with two small splices, however far', () => {
    const session = run(createInitialSession(), { type: 'playTracks', tracks: seeds(3000), seed: 1 }, 0)
    const next = run(session, { type: 'moveInQueue', entryId: session.queue[0]!.id, toIndex: 2900 })
    const { ops, applied, after } = roundTrip(session, next, QUEUE_OPS_LIMITS)
    expect(applied).toEqual(after)
    expect(ops).toHaveLength(2)
    expect(bytes(ops)).toBeLessThan(200)
  })

  it('diffs cross-list moves across manual, queue, and autoplayQueue using entry refs', () => {
    let session = run(createInitialSession(), { type: 'playTracks', tracks: seeds(6), seed: 1 }, 0)
    session = run(session, { type: 'enqueue', tracks: seeds(2, 50), placement: 'last' })
    session = run(session, { type: 'setAutoplayQueue', tracks: seeds(2, 80) })

    const pairs: [from: 'manual' | 'queue' | 'autoplayQueue', to: 'manual' | 'queue' | 'autoplayQueue'][] = [
      ['manual', 'queue'],
      ['queue', 'manual'],
      ['autoplayQueue', 'manual'],
      ['autoplayQueue', 'queue'],
      ['manual', 'autoplayQueue'],
      ['queue', 'autoplayQueue'],
    ]

    for (const [from, to] of pairs) {
      const entry = session[from][0]!
      const next = run(session, { type: 'moveInQueue', entryId: entry.id, toIndex: 0, toList: to })
      const { ops, applied, after } = roundTrip(session, next, QUEUE_OPS_LIMITS)
      const label = `${from} -> ${to}`
      expect(ops, label).not.toBeNull()
      expect(applied, label).toEqual(after)
      expect(JSON.stringify(ops), label).toContain(`{"ref":"${entry.id}"}`)
      // No full entry object is inlined: both lists use small splices with a ref.
      const inlined = ops!.flatMap(op => (op.op === 'splice' ? op.insert : [])).filter(item => typeof item === 'object' && !('ref' in item))
      expect(inlined, label).toHaveLength(0)
      expect(bytes(ops), label).toBeLessThan(250)
      session = next
    }

    // Moving out of and into queue while shuffled also round-trips cleanly.
    let shuffled = run(session, { type: 'setShuffle', value: true, seed: 7 })
    const pulled = shuffled.queue[0]!
    const afterPull = run(shuffled, { type: 'moveInQueue', entryId: pulled.id, toIndex: 0, toList: 'manual' })
    const pullDiff = roundTrip(shuffled, afterPull, QUEUE_OPS_LIMITS)
    expect(pullDiff.applied).toEqual(pullDiff.after)
    expect(JSON.stringify(pullDiff.ops)).toContain(`{"ref":"${pulled.id}"}`)

    const pushed = afterPull.manual[0]!
    const afterPush = run(afterPull, { type: 'moveInQueue', entryId: pushed.id, toIndex: 1, toList: 'queue' })
    const pushDiff = roundTrip(afterPull, afterPush, QUEUE_OPS_LIMITS)
    expect(pushDiff.applied).toEqual(pushDiff.after)
    expect(JSON.stringify(pushDiff.ops)).toContain(`{"ref":"${pushed.id}"}`)
    shuffled = afterPush
    expect(shuffled.playOrder).toContain(pushed.id)
  })

  it('patches the entries of a track whose state changed', () => {
    let session = run(createInitialSession(), { type: 'playTracks', tracks: [seed(1), seed(2, { state: 'preparing' }), seed(3)], seed: 1 }, 0)
    session = run(session, { type: 'enqueue', tracks: [seed(2, { state: 'preparing' })], placement: 'last' })
    const next = run(session, { type: 'setEntryState', trackId: track(2), state: 'ready' })
    const { ops, applied, after } = roundTrip(session, next)
    expect(applied).toEqual(after)
    expect(ops!.map(op => op.op)).toEqual(['patch', 'patch'])
  })

  it('diffs single-entry removals in history and playedInCycle at any position', () => {
    let session = run(createInitialSession(), { type: 'playTracks', tracks: seeds(12), seed: 1 }, 0)
    for (let i = 0; i < 6; i += 1) session = run(session, { type: 'next' })
    // Add an earlier history-only entry by starting a new collection from the middle (creating playedInCycle-only entries too).
    session = run(session, { type: 'playTracks', tracks: seeds(10, 20), startIndex: 4, seed: 2, shuffle: false })
    session = run(session, { type: 'next' })
    session = run(session, { type: 'next' })
    session = run(session, { type: 'setShuffle', value: true, seed: 5 })
    session = run(session, { type: 'next' })

    // Middle of history only
    const historyMid = session.history[2]!
    const afterHistory = run(session, { type: 'removeFromQueue', entryId: historyMid.id })
    const r1 = roundTrip(session, afterHistory, QUEUE_OPS_LIMITS)
    expect(r1.applied).toEqual(r1.after)
    expect(r1.ops).toEqual([{ op: 'splice', list: 'history', at: 2, remove: 1, insert: [] }])
    expect(r1.applied!.playedInCycle).toBe(r1.before.playedInCycle)
    expect(r1.applied!.playOrder).toBe(r1.before.playOrder)

    // Entry present in both history and playedInCycle (and playOrder while shuffled)
    const bothId = afterHistory.playedInCycle.at(-1)!.id
    const afterBoth = run(afterHistory, { type: 'removeFromQueue', entryId: bothId })
    const r2 = roundTrip(afterHistory, afterBoth, QUEUE_OPS_LIMITS)
    expect(r2.applied).toEqual(r2.after)
    expect(r2.ops!.map(op => [op.op, op.list])).toEqual([
      ['splice', 'history'],
      ['splice', 'playedInCycle'],
      ['splice', 'playOrder'],
    ])
    expect(r2.applied!.queue).toBe(r2.before.queue)

    // Re-inserting into both history and playedInCycle (as undo does) inlines once and refs the second
    const restored = roundTrip(afterBoth, afterHistory, QUEUE_OPS_LIMITS)
    expect(restored.applied).toEqual(restored.after)
    expect(JSON.stringify(restored.ops)).toContain(`{"ref":"${bothId}"}`)

    // First and middle entries of playedInCycle only
    const cycleFirst = afterBoth.playedInCycle[0]!
    const afterCycleFirst = run(afterBoth, { type: 'removeFromQueue', entryId: cycleFirst.id })
    const r3 = roundTrip(afterBoth, afterCycleFirst, QUEUE_OPS_LIMITS)
    expect(r3.applied).toEqual(r3.after)
    expect(r3.ops!.some(op => op.op === 'splice' && op.list === 'playedInCycle' && op.at === 0 && op.remove === 1)).toBe(true)
  })

  it('removes scattered ids by id', () => {
    const before = { ...splitSession(createInitialSession()).queue, playOrder: ['a', 'b', 'c', 'd', 'e', 'f'] }
    const after = { ...before, playOrder: ['a', 'c', 'e', 'f'] }
    const ops = diffQueue(before, after)
    expect(ops).toEqual([{ op: 'removeIds', list: 'playOrder', ids: ['b', 'd'] }])
    expect(applyQueueOps(before, ops!, queueLengths(after))).toEqual(after)
  })

  it('applies successive patches without changing the base or what a base ref resolves to', () => {
    const session = run(createInitialSession(), { type: 'playTracks', tracks: seeds(5), seed: 1 })
    const before = splitSession(session).queue
    const first = before.queue[0]!
    const second = before.queue[1]!
    Object.freeze(before.queue)
    const ops: QueueOp[] = [
      { op: 'patch', list: 'queue', at: 0, entry: { ...first, state: 'preparing' } },
      { op: 'patch', list: 'queue', at: 1, entry: { ...second, state: 'failed' } },
      { op: 'patch', list: 'queue', at: 0, entry: { ref: first.id } },
    ]
    const applied = applyQueueOps(before, ops)
    // An earlier inline entry takes precedence over the base when a ref names it.
    expect(applied?.queue[0]?.state).toBe('preparing')
    expect(applied?.queue[1]?.state).toBe('failed')
    expect(before.queue[0]).toBe(first)
    expect(before.queue[1]).toBe(second)
    expect(applyQueueOps(before, [...ops, { op: 'patch', list: 'queue', at: 99, entry: first }])).toBeNull()
  })

  it('reorders with a permutation, and goes whole past the limits', () => {
    const small = run(createInitialSession(), { type: 'playTracks', tracks: seeds(40), seed: 1 }, 0)
    const shuffledSmall = run(small, { type: 'setShuffle', value: true, seed: 7 })
    const { ops, applied, after } = roundTrip(small, shuffledSmall, QUEUE_OPS_LIMITS)
    expect(applied).toEqual(after)
    expect(ops!.some(op => op.op === 'permute')).toBe(true)

    const large = run(createInitialSession(), { type: 'playTracks', tracks: seeds(5000), seed: 1 }, 0)
    expect(diffQueue(splitSession(large).queue, splitSession(run(large, { type: 'setShuffle', value: true, seed: 7 })).queue)).toBeNull()
    // A new queue writes out every entry.
    expect(diffQueue(splitSession(large).queue, splitSession(run(large, { type: 'playTracks', tracks: seeds(300, 6000), seed: 1 })).queue)).toBeNull()
  })

  it('refuses operations that do not fit the queue held', () => {
    const session = run(createInitialSession(), { type: 'playTracks', tracks: seeds(5), seed: 1 }, 0)
    const { queue } = splitSession(session)
    const lengths = queueLengths(queue)
    expect(applyQueueOps(queue, [{ op: 'splice', list: 'queue', at: 3, remove: 5, insert: [] }])).toBeNull()
    expect(applyQueueOps(queue, [{ op: 'splice', list: 'queue', at: 0, remove: 0, insert: [{ ref: 'unknown' }] }])).toBeNull()
    expect(applyQueueOps(queue, [{ op: 'splice', list: 'playOrder', at: 0, remove: 0, insert: [queue.queue[0]!] }])).toBeNull()
    expect(applyQueueOps(queue, [{ op: 'splice', list: 'queue', at: 0, remove: 0, insert: ['an-id'] }])).toBeNull()
    expect(applyQueueOps(queue, [{ op: 'patch', list: 'queue', at: 0, entry: queue.queue[1]! }])).toBeNull()
    expect(applyQueueOps(queue, [{ op: 'permute', list: 'queue', at: 0, from: [0, 0] }])).toBeNull()
    expect(applyQueueOps(queue, [{ op: 'splice', list: 'queue', at: 0, remove: 1, insert: [] }], lengths)).toBeNull()
    expect(applyQueueOps(queue, [], lengths)).toEqual(queue)
  })

  it('handles duplicate ids with changed fields in a multi-item splice', () => {
    const base = splitSession(run(createInitialSession(), { type: 'playTracks', tracks: seeds(4), seed: 1 }, 0)).queue
    const orig = base.queue[0]!
    const modified = { ...orig, state: 'failed' as const }
    // Inserting modified before original (which matches previous) exercises inline-before-ref resolution.
    const next = { ...base, manual: [modified, orig] }
    const ops = diffQueue(base, next, QUEUE_OPS_LIMITS)
    expect(ops).not.toBeNull()
    expect(applyQueueOps(base, ops!, queueLengths(next))).toEqual(next)
  })
})
