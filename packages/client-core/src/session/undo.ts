import { CYCLE_LIMIT, HISTORY_LIMIT, queuedCount, reduceParsedSession, type Session } from './core.js'
import type { QueueEntry, QueueMoveList, SessionCommand } from '@squirmy/contracts'
import { QUEUE_LIMIT, UNDO_KEEP_MS, UNDO_LIMIT } from '@squirmy/contracts/runtime'

/**
 * What undoing one queue edit needs, kept from the sessions before and after it (see "Undo"
 * in the session contract). Entries are named by id, so edits made since, from any device,
 * leave it meaningful.
 */
export type UndoStep = { commandId: string; at: number } & (
  /**
   * `placements`: each list the entry left and the id of the entry before it there (null: it was
   * first). `orderAfter`: its predecessor in collection order, for undo while shuffled.
   */
  | { type: 'removeFromQueue'; entry: QueueEntry; placements: { list: RemovableList; after: string | null }[]; orderAfter: string | null | undefined }
  | { type: 'enqueue'; ids: string[] }
  | { type: 'moveInQueue'; list: EditedList; entryId: string; after: string | null; orderAfter?: string | null }
  /** The entries `manual` held. */
  | { type: 'clearQueue'; entries: QueueEntry[] }
)

/** The lists a move edit can change. */
type EditedList = QueueMoveList
const EDITED_LISTS = ['manual', 'queue', 'autoplayQueue'] as const satisfies readonly EditedList[]
/** Every list `removeFromQueue` can take an entry out of. */
type RemovableList = EditedList | 'history' | 'playedInCycle'
const REMOVABLE_LISTS = ['manual', 'queue', 'autoplayQueue', 'history', 'playedInCycle'] as const satisfies readonly RemovableList[]

/** Shuffle may start between the edit and undo. Remember the same order shuffleOn would capture. */
function orderPredecessor(before: Session, list: RemovableList, index: number): string | null | undefined {
  if (list !== 'queue' && list !== 'playedInCycle') return undefined
  if (before.shuffle) {
    const rank = before.playOrder.indexOf(before[list][index]!.id)
    return rank < 0 ? undefined : before.playOrder[rank - 1] ?? null
  }
  if (index > 0) return before[list][index - 1]!.id
  if (list === 'playedInCycle') return null
  if (before.current && !before.fromManual) return before.current.id
  return before.playedInCycle.at(-1)?.id ?? null
}

/** The step that undoes `command`, which turned `before` into `after`; null for a command that cannot be undone. */
export function undoStepFor(command: SessionCommand, commandId: string, before: Session, after: Session, at: number): UndoStep | null {
  switch (command.type) {
    case 'removeFromQueue': {
      let entry: QueueEntry | undefined
      let orderAfter: string | null | undefined
      const placements: { list: RemovableList; after: string | null }[] = []
      for (const list of REMOVABLE_LISTS) {
        const index = before[list].findIndex(item => item.id === command.entryId)
        if (index < 0) continue
        entry ??= before[list][index]!
        if (list === 'queue' || list === 'playedInCycle') orderAfter = orderPredecessor(before, list, index)
        placements.push({ list, after: before[list][index - 1]?.id ?? null })
      }
      if (!entry || !placements.length) return null
      return { type: 'removeFromQueue', commandId, at, entry, placements, orderAfter }
    }
    case 'enqueue': {
      const had = new Set(before.manual.map(entry => entry.id))
      const ids = after.manual.filter(entry => !had.has(entry.id)).map(entry => entry.id)
      return ids.length ? { type: 'enqueue', commandId, at, ids } : null
    }
    case 'moveInQueue': {
      for (const list of EDITED_LISTS) {
        const index = before[list].findIndex(entry => entry.id === command.entryId)
        if (index < 0) continue
        const orderAfter = orderPredecessor(before, list, index)
        return {
          type: 'moveInQueue',
          commandId,
          at,
          list,
          entryId: command.entryId,
          after: before[list][index - 1]?.id ?? null,
          ...(orderAfter !== undefined ? { orderAfter } : {}),
        }
      }
      return null
    }
    case 'clearQueue':
      return before.manual.length ? { type: 'clearQueue', commandId, at, entries: before.manual } : null
    default:
      return null
  }
}

/** Keeps `step` on `stack`: the newest last, at most `UNDO_LIMIT`, none older than `UNDO_KEEP_MS`. */
export function pushUndo(stack: readonly UndoStep[], step: UndoStep): UndoStep[] {
  return [...fresh(stack, step.at), step].slice(-UNDO_LIMIT)
}

/**
 * Updates the in-memory undo stack after `command` turned `before` into `after`: clears it
 * when a new context replaces the queue, follows real `repeat === 'one'` `trackEnded` re-IDs
 * onto matching `orderAfter` anchors without touching physical list placements, and pushes
 * newly undoable edits.
 */
export function updateUndoStack(
  stack: UndoStep[],
  command: SessionCommand,
  commandId: string,
  before: Session,
  after: Session,
  at: number,
): UndoStep[] {
  if (command.type === 'playTracks' || (command.type === 'continueFrom' && after !== before)) {
    return stack.length ? [] : stack
  }
  if (after === before) return stack
  if (isRepeatOneTransition(command, before, after)) {
    return remapRepeatOrderAnchor(stack, before.current!.id, after.current!.id)
  }
  const step = undoStepFor(command, commandId, before, after, at)
  return step ? pushUndo(stack, step) : stack
}

/** True only when `trackEnded` actually ran the `repeat === 'one'` branch on a playable context entry. */
function isRepeatOneTransition(command: SessionCommand, before: Session, after: Session): boolean {
  return command.type === 'trackEnded'
    && before !== after
    && before.repeat === 'one'
    && !before.fromManual
    && before.current !== null
    && after.current !== null
    && before.current.id === command.entryId
    && before.current.state !== 'failed'
    && !before.current.blocked
    && before.current.id !== after.current.id
    && before.current.trackId === after.current.trackId
    && before.manual === after.manual
    && before.queue === after.queue
    && before.playedInCycle === after.playedInCycle
    && before.autoplayQueue === after.autoplayQueue
}

function remapRepeatOrderAnchor(stack: UndoStep[], oldId: string, newId: string): UndoStep[] {
  let changed = false
  const next = stack.map(step => {
    if (step.type === 'removeFromQueue' && step.orderAfter === oldId) {
      changed = true
      return { ...step, orderAfter: newId }
    }
    if (step.type === 'moveInQueue' && step.list === 'queue' && step.orderAfter === oldId) {
      changed = true
      return { ...step, orderAfter: newId }
    }
    return step
  })
  return changed ? next : stack
}

/** The steps still kept at `now`. */
export function fresh(stack: readonly UndoStep[], now: number): UndoStep[] {
  return stack.filter(step => now - step.at < UNDO_KEEP_MS)
}

/**
 * The session with `step` undone, or an error code: `nothing_to_undo` when nothing of it is
 * left to undo (the entries it removed are back, those it added are gone), `queue_full` when
 * putting entries back would grow the queue past `QUEUE_LIMIT`. `now` and `commandId` are
 * for the reducer, which a move back goes through so shuffle keeps its rules.
 */
export function applyUndo(session: Session, step: UndoStep, now: number, commandId: string): Session | 'nothing_to_undo' | 'queue_full' {
  switch (step.type) {
    case 'removeFromQueue': {
      if (holds(session, step.entry.id)) return 'nothing_to_undo'
      const counts = step.placements.some(({ list }) => list === 'manual' || list === 'queue')
      if (counts && queuedCount(session) >= QUEUE_LIMIT) return 'queue_full'
      const restored: Partial<Pick<Session, RemovableList>> = {}
      let inserted = false
      let restoredInOrder = false
      for (const { list, after } of step.placements) {
        const item = list === 'playedInCycle' ? step.entry : clearSkipped(step.entry)
        const next = insertAfter(session[list], after, item, entry => entry.id)
        const capped = list === 'history' ? next.slice(-HISTORY_LIMIT) : list === 'playedInCycle' ? next.slice(-CYCLE_LIMIT) : next
        if (!capped.some(entry => entry.id === step.entry.id)) continue
        restored[list] = capped
        inserted = true
        if (list === 'queue' || list === 'playedInCycle') restoredInOrder = true
      }
      if (!inserted) return 'nothing_to_undo'
      const playOrder = restoredInOrder && session.shuffle && step.orderAfter !== undefined && !session.playOrder.includes(step.entry.id)
        ? insertAfter(session.playOrder, step.orderAfter, step.entry.id, id => id)
        : session.playOrder
      return { ...session, ...restored, playOrder }
    }
    case 'enqueue': {
      const ids = new Set(step.ids)
      const manual = session.manual.filter(entry => !ids.has(entry.id))
      if (manual.length === session.manual.length) return 'nothing_to_undo'
      return { ...session, manual }
    }
    case 'moveInQueue': {
      let currentList: EditedList | undefined
      let from = -1
      for (const list of EDITED_LISTS) {
        const index = session[list].findIndex(entry => entry.id === step.entryId)
        if (index >= 0) {
          currentList = list
          from = index
          break
        }
      }
      if (!currentList) return 'nothing_to_undo'
      const target = session[step.list]
      const anchor = step.after === null ? -1 : target.findIndex(entry => entry.id === step.after)
      if (currentList === step.list) {
        // Its index once it has moved: right after the anchor, which shifts down when the entry came before it.
        const toIndex = anchor < 0 ? 0 : anchor < from ? anchor + 1 : anchor
        if (toIndex === from) return 'nothing_to_undo'
        const next = reduceParsedSession(session, { command: { type: 'moveInQueue', entryId: step.entryId, toIndex, toList: step.list }, now, commandId })
        return next === session ? 'nothing_to_undo' : next
      }
      if (currentList === 'autoplayQueue' && queuedCount(session) >= QUEUE_LIMIT) return 'queue_full'
      if (step.list === 'autoplayQueue' && session.autoplayQueue.length >= QUEUE_LIMIT) return 'queue_full'
      const toIndex = anchor < 0 ? 0 : anchor + 1
      const next = reduceParsedSession(session, { command: { type: 'moveInQueue', entryId: step.entryId, toIndex, toList: step.list }, now, commandId })
      if (next === session) return 'nothing_to_undo'
      if (step.list === 'queue' && session.shuffle && step.orderAfter !== undefined && !session.playOrder.includes(step.entryId)) {
        return { ...next, playOrder: insertAfter(session.playOrder, step.orderAfter, step.entryId, id => id) }
      }
      return next
    }
    case 'clearQueue': {
      const held = heldIds(session)
      const entries = step.entries.filter(entry => !held.has(entry.id))
      if (!entries.length) return 'nothing_to_undo'
      if (queuedCount(session) + entries.length > QUEUE_LIMIT) return 'queue_full'
      return { ...session, manual: [...entries, ...session.manual] }
    }
  }
}

/** Collects every entry id held anywhere in the session once for O(1) membership checks. */
function heldIds(session: Session): Set<string> {
  const ids = new Set<string>()
  if (session.current) ids.add(session.current.id)
  for (const list of [session.manual, session.queue, session.autoplayQueue, session.history, session.playedInCycle]) {
    for (let i = 0; i < list.length; i += 1) ids.add(list[i]!.id)
  }
  return ids
}

/** Whether the session holds an entry with this id anywhere. */
function holds(session: Session, id: string): boolean {
  return session.current?.id === id
    || [session.manual, session.queue, session.autoplayQueue, session.history, session.playedInCycle].some(list => list.some(entry => entry.id === id))
}

/** `list` with `item` right after the item keyed `after`; at the front when that is null or gone. */
function insertAfter<T>(list: readonly T[], after: string | null, item: T, key: (item: T) => string): T[] {
  const index = after === null ? -1 : list.findIndex(other => key(other) === after)
  return [...list.slice(0, index + 1), item, ...list.slice(index + 1)]
}

function clearSkipped(entry: QueueEntry): QueueEntry {
  if (!entry.skipped) return entry
  const { skipped: _skipped, ...rest } = entry
  return rest
}
