import { type AnySessionCommand, createInitialSession, reduceSession, type Session } from '@squirmy/client-core'
import { COMMAND_TRACK_LIMIT, QUEUE_LIMIT, type QueueSeed, type SessionCommand, UNDO_KEEP_MS, UNDO_LIMIT } from '@squirmy/contracts'
import { describe, expect, it } from 'vitest'
import { applyUndo, fresh, pushUndo, undoStepFor, type UndoStep } from './undo.js'

const track = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const seeds = (...ns: number[]): QueueSeed[] => ns.map(n => ({ trackId: track(n), albumId: null, durationMs: 200_000 }))
const numbers = (session: Session) => session.queue.map(entry => Number(entry.trackId.slice(-12)))
const manualNumbers = (session: Session) => session.manual.map(entry => Number(entry.trackId.slice(-12)))

let serial = 0
const run = (session: Session, command: AnySessionCommand) => reduceSession(session, { command, now: 1000, commandId: `c${++serial}`, deviceId: 'phone' })

/** Runs an undoable command and returns the session after it with the step that undoes it. */
function edit(session: Session, command: SessionCommand): { after: Session; step: UndoStep } {
  const commandId = `e${++serial}`
  const after = reduceSession(session, { command, now: 1000, commandId, deviceId: 'phone' })
  const step = undoStepFor(command, commandId, session, after, 1000)
  if (!step) throw new Error(`no step for ${command.type}`)
  return { after, step }
}

function undone(session: Session, step: UndoStep): Session {
  const result = applyUndo(session, step, 2000, `u${++serial}`)
  if (typeof result === 'string') throw new Error(result)
  return result
}

const playing = (...ns: number[]) => run(createInitialSession(), { type: 'playTracks', tracks: seeds(...ns), seed: 1 })

describe('undo', () => {
  it('round-trips every undoable command', () => {
    const before = run(playing(1, 2, 3, 4, 5), { type: 'enqueue', tracks: seeds(7, 8, 9), placement: 'last' })
    for (const command of [
      { type: 'removeFromQueue', entryId: before.queue[2]!.id },
      { type: 'removeFromQueue', entryId: before.queue[0]!.id },
      { type: 'removeFromQueue', entryId: before.manual[1]!.id },
      { type: 'enqueue', tracks: seeds(8, 9), placement: 'next' },
      { type: 'enqueue', tracks: seeds(8), placement: 'last' },
      { type: 'moveInQueue', entryId: before.queue[0]!.id, toIndex: 3 },
      { type: 'moveInQueue', entryId: before.queue[3]!.id, toIndex: 0 },
      { type: 'moveInQueue', entryId: before.manual[2]!.id, toIndex: 0 },
      { type: 'clearQueue' },
    ] satisfies SessionCommand[]) {
      const { after, step } = edit(before, command)
      const back = undone(after, step)
      expect(back.queue, command.type).toEqual(before.queue)
      expect(back.manual, command.type).toEqual(before.manual)
    }
  })

  it('puts a removed entry back after its old neighbour, wherever that is now', () => {
    const before = playing(1, 2, 3, 4, 5)
    const { after, step } = edit(before, { type: 'removeFromQueue', entryId: before.queue[2]!.id })
    // Another device moves the neighbour to the end.
    const elsewhere = run(after, { type: 'moveInQueue', entryId: before.queue[1]!.id, toIndex: 9 })
    expect(numbers(undone(elsewhere, step))).toEqual([2, 5, 3, 4])
    // Its neighbour is playing now: back at the front.
    expect(numbers(undone(run(run(after, { type: 'next' }), { type: 'next' }), step))).toEqual([4, 5])
  })

  it('puts a song queued by hand back among those, not into the context', () => {
    const before = run(playing(1, 2, 3), { type: 'enqueue', tracks: seeds(7, 8), placement: 'last' })
    const { after, step } = edit(before, { type: 'removeFromQueue', entryId: before.manual[1]!.id })
    const back = undone(run(after, { type: 'enqueue', tracks: seeds(9), placement: 'next' }), step)
    expect(manualNumbers(back)).toEqual([9, 7, 8])
    expect(numbers(back)).toEqual([2, 3])
  })

  it('moves an entry back after its old neighbour', () => {
    const before = playing(1, 2, 3, 4, 5)
    const { after, step } = edit(before, { type: 'moveInQueue', entryId: before.queue[0]!.id, toIndex: 3 })
    const elsewhere = run(after, { type: 'removeFromQueue', entryId: before.queue[2]!.id })
    expect(numbers(undone(elsewhere, step))).toEqual([2, 3, 5])
  })

  it('undoes cross-list moves across manual, queue, and autoplayQueue', () => {
    let before = run(playing(1, 2, 3, 4), { type: 'enqueue', tracks: seeds(7, 8), placement: 'last' })
    before = run(before, { type: 'setAutoplayQueue', tracks: seeds(50, 51) })

    for (const command of [
      { type: 'moveInQueue', entryId: before.manual[1]!.id, toIndex: 1, toList: 'queue' },
      { type: 'moveInQueue', entryId: before.queue[1]!.id, toIndex: 0, toList: 'manual' },
      { type: 'moveInQueue', entryId: before.autoplayQueue[1]!.id, toIndex: 1, toList: 'manual' },
      { type: 'moveInQueue', entryId: before.autoplayQueue[0]!.id, toIndex: 2, toList: 'queue' },
      { type: 'moveInQueue', entryId: before.manual[0]!.id, toIndex: 1, toList: 'autoplayQueue' },
      { type: 'moveInQueue', entryId: before.queue[2]!.id, toIndex: 0, toList: 'autoplayQueue' },
    ] satisfies SessionCommand[]) {
      const { after, step } = edit(before, command)
      const back = undone(after, step)
      expect(back.manual, `${command.toList}`).toEqual(before.manual)
      expect(back.queue, `${command.toList}`).toEqual(before.queue)
      expect(back.autoplayQueue, `${command.toList}`).toEqual(before.autoplayQueue)
    }

    // Works when manual started empty or with 1 item, and when later edits moved the entry or removed its predecessor.
    const singleManual = run(playing(1, 2, 3, 4), { type: 'enqueue', tracks: seeds(9), placement: 'last' })
    const movedDown = edit(singleManual, { type: 'moveInQueue', entryId: singleManual.manual[0]!.id, toIndex: 1, toList: 'queue' })
    expect(movedDown.after.manual).toEqual([])
    const movedAgain = run(movedDown.after, { type: 'moveInQueue', entryId: singleManual.manual[0]!.id, toIndex: 0, toList: 'autoplayQueue' })
    const backToManual = undone(movedAgain, movedDown.step)
    expect(manualNumbers(backToManual)).toEqual([9])
    expect(backToManual.autoplayQueue).toEqual([])

    // Predecessor removed since: entry returns to index 0 of its original list.
    const movedUp = edit(before, { type: 'moveInQueue', entryId: before.queue[1]!.id, toIndex: 0, toList: 'manual' })
    const withoutPredecessor = run(movedUp.after, { type: 'removeFromQueue', entryId: before.queue[0]!.id })
    const backAtFront = undone(withoutPredecessor, movedUp.step)
    expect(numbers(backAtFront)).toEqual([3, 4])
    expect(manualNumbers(backAtFront)).toEqual([7, 8])

    // Entry moved out of queue while shuffled restores playOrder on undo.
    const shuffled = run(playing(1, 2, 3, 4, 5, 6), { type: 'setShuffle', value: true, seed: 3 })
    const pulled = edit(shuffled, { type: 'moveInQueue', entryId: shuffled.queue[1]!.id, toIndex: 0, toList: 'manual' })
    expect(pulled.after.playOrder).not.toContain(shuffled.queue[1]!.id)
    const restoredShuffled = undone(pulled.after, pulled.step)
    expect(restoredShuffled.manual).toEqual([])
    expect(restoredShuffled.queue).toEqual(shuffled.queue)
    expect(restoredShuffled.playOrder).toEqual(shuffled.playOrder)

    // Entry moved into queue while shuffled removes it from playOrder cleanly on undo.
    const shuffledWithManual = run(shuffled, { type: 'enqueue', tracks: seeds(9), placement: 'last' })
    const pushed = edit(shuffledWithManual, { type: 'moveInQueue', entryId: shuffledWithManual.manual[0]!.id, toIndex: 1, toList: 'queue' })
    expect(pushed.after.playOrder).toContain(shuffledWithManual.manual[0]!.id)
    const undonePush = undone(pushed.after, pushed.step)
    expect(undonePush.manual).toEqual(shuffledWithManual.manual)
    expect(undonePush.queue).toEqual(shuffledWithManual.queue)
    expect(undonePush.playOrder).not.toContain(shuffledWithManual.manual[0]!.id)
    expect(undonePush.queue.every(entry => undonePush.playOrder.includes(entry.id))).toBe(true)

    // Undoing a move into autoplayQueue returns queue_full when manual + queue reached QUEUE_LIMIT since.
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ trackId: track(index + 1), albumId: null, durationMs: 200_000 }))
    let full = run(createInitialSession(), { type: 'playTracks', tracks: many(COMMAND_TRACK_LIMIT), seed: 1 })
    full = run(full, { type: 'enqueue', tracks: many(QUEUE_LIMIT - COMMAND_TRACK_LIMIT), placement: 'last' })
    full = run(full, { type: 'enqueue', tracks: seeds(99_998), placement: 'last' })
    const movedOut = edit(full, { type: 'moveInQueue', entryId: full.manual[0]!.id, toIndex: 0, toList: 'autoplayQueue' })
    const refilled = run(movedOut.after, { type: 'enqueue', tracks: seeds(99_999), placement: 'last' })
    expect(applyUndo(refilled, movedOut.step, 2000, 'u-full')).toBe('queue_full')
  })

  it('removes only the added entries still queued, and keeps what was queued since a clear', () => {
    const before = playing(1, 2, 3)
    const added = edit(before, { type: 'enqueue', tracks: seeds(8, 9), placement: 'last' })
    expect(manualNumbers(undone(run(added.after, { type: 'removeFromQueue', entryId: added.after.manual.at(-1)!.id }), added.step))).toEqual([])

    const queued = run(before, { type: 'enqueue', tracks: seeds(5, 6), placement: 'last' })
    const cleared = edit(queued, { type: 'clearQueue' })
    expect(numbers(cleared.after)).toEqual([2, 3])
    const back = undone(run(cleared.after, { type: 'enqueue', tracks: seeds(7), placement: 'last' }), cleared.step)
    expect(manualNumbers(back)).toEqual([5, 6, 7])
    expect(numbers(back)).toEqual([2, 3])
  })

  it('puts the shuffle order back with an entry of the context', () => {
    const before = run(playing(1, 2, 3, 4, 5, 6), { type: 'setShuffle', value: true, seed: 3 })
    const removed = edit(before, { type: 'removeFromQueue', entryId: before.queue[1]!.id })
    expect(undone(removed.after, removed.step).playOrder).toEqual(before.playOrder)
  })

  it('undoes removing entries from history and playedInCycle, including shuffle playOrder', () => {
    let before = playing(1, 2)
    before = run(before, { type: 'playTracks', tracks: seeds(10, 11, 12, 13, 14), startIndex: 2, seed: 1 })
    before = run(before, { type: 'next' })
    // history: [1, 12], playedInCycle: [10, 11, 12]

    const fromHistoryOnly = edit(before, { type: 'removeFromQueue', entryId: before.history[0]!.id })
    const backHistory = undone(fromHistoryOnly.after, fromHistoryOnly.step)
    expect(backHistory.history).toEqual(before.history)
    expect(backHistory.playedInCycle).toEqual(before.playedInCycle)

    const fromCycleOnly = edit(before, { type: 'removeFromQueue', entryId: before.playedInCycle[1]!.id })
    const backCycle = undone(fromCycleOnly.after, fromCycleOnly.step)
    expect(backCycle.playedInCycle).toEqual(before.playedInCycle)
    expect(backCycle.history).toEqual(before.history)

    const fromBoth = edit(before, { type: 'removeFromQueue', entryId: before.history[1]!.id })
    expect(fromBoth.after.history.map(entry => entry.id)).not.toContain(before.history[1]!.id)
    expect(fromBoth.after.playedInCycle.map(entry => entry.id)).not.toContain(before.history[1]!.id)
    const backBoth = undone(fromBoth.after, fromBoth.step)
    expect(backBoth.history).toEqual(before.history)
    expect(backBoth.playedInCycle).toEqual(before.playedInCycle)

    // Shuffled playedInCycle entry restores playOrder too.
    let shuffled = run(playing(1, 2, 3, 4, 5), { type: 'setShuffle', value: true, seed: 3 })
    shuffled = run(shuffled, { type: 'next' })
    shuffled = run(shuffled, { type: 'next' })
    const removedShuffled = edit(shuffled, { type: 'removeFromQueue', entryId: shuffled.playedInCycle[0]!.id })
    const backShuffled = undone(removedShuffled.after, removedShuffled.step)
    expect(backShuffled.history).toEqual(shuffled.history)
    expect(backShuffled.playedInCycle).toEqual(shuffled.playedInCycle)
    expect(backShuffled.playOrder).toEqual(shuffled.playOrder)
  })

  it('has nothing to undo once the edit no longer applies', () => {
    const before = playing(1, 2, 3)
    const added = edit(before, { type: 'enqueue', tracks: seeds(8), placement: 'next' })
    expect(applyUndo(run(added.after, { type: 'next' }), added.step, 2000, 'u')).toBe('nothing_to_undo')
    const removed = edit(before, { type: 'removeFromQueue', entryId: before.queue[0]!.id })
    expect(applyUndo(undone(removed.after, removed.step), removed.step, 2000, 'u')).toBe('nothing_to_undo')
  })

  it('makes no step for commands it cannot undo, or that changed nothing', () => {
    const before = playing(1, 2, 3)
    expect(undoStepFor({ type: 'next' }, 'x', before, run(before, { type: 'next' }), 0)).toBeNull()
    expect(undoStepFor({ type: 'removeFromQueue', entryId: 'missing' }, 'x', before, before, 0)).toBeNull()
    const empty = run(before, { type: 'clearQueue' })
    expect(undoStepFor({ type: 'clearQueue' }, 'x', empty, empty, 0)).toBeNull()
  })

  it('keeps the last steps for a while', () => {
    const step = (n: number, at = n): UndoStep => ({ type: 'enqueue', commandId: `s${n}`, at, ids: [] })
    let stack: UndoStep[] = []
    for (let n = 0; n < UNDO_LIMIT + 5; n += 1) stack = pushUndo(stack, step(n))
    expect(stack.map(item => item.commandId)).toEqual(Array.from({ length: UNDO_LIMIT }, (_, i) => `s${i + 5}`))
    expect(fresh(stack, 5 + UNDO_KEEP_MS).map(item => item.commandId)).toEqual(stack.slice(1).map(item => item.commandId))
  })
})
