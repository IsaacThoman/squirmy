import type { QueueEntry, QueueEntryRef, QueueLengths, QueueListName, QueueOp, QueueOpItem, SessionQueue } from '@squirmy/contracts'

/**
 * Past any of these a queue change goes out whole (`session:queue`) rather than as
 * operations: the operations would cost about as much as the queue, or more to apply.
 * `inline`: entries written out in full. `permute`: the longest reordering. `bytes`: the
 * operations' JSON.
 */
export const QUEUE_OPS_LIMITS = { inline: 256, permute: 2000, bytes: 64 * 1024 }
export type QueueOpsLimits = typeof QUEUE_OPS_LIMITS

/** Lists in the order `diffQueue` writes them, so a ref can name an entry an earlier list inlined. */
const LISTS = ['manual', 'queue', 'history', 'autoplayQueue', 'playedInCycle', 'playOrder'] as const satisfies readonly QueueListName[]
const ENTRY_LISTS = ['manual', 'queue', 'history', 'autoplayQueue', 'playedInCycle'] as const

type Item = QueueEntry | string

/** The lengths `session:queueOps` carries for checking. */
export function queueLengths(queue: SessionQueue): QueueLengths {
  return {
    manual: queue.manual.length,
    queue: queue.queue.length,
    history: queue.history.length,
    autoplayQueue: queue.autoplayQueue.length,
    playOrder: queue.playOrder.length,
    playedInCycle: queue.playedInCycle.length,
  }
}

/**
 * The entries a ref may name: those inlined by the operations applied so far (the latest
 * wins), then those of the base queue, the first of each id in `ENTRY_LISTS` order. The
 * server and the client build it from the same base in the same order, so a ref means the
 * same entry at both ends.
 */
class Entries {
  private readonly inlined = new Map<string, QueueEntry>()
  private base: Map<string, QueueEntry> | null = null
  private lookups = 0

  constructor(private readonly queue: SessionQueue) {}

  get(id: string): QueueEntry | undefined {
    const inlined = this.inlined.get(id)
    if (inlined !== undefined) return inlined
    if (this.base) return this.base.get(id)
    // Most single-item edits (`next`, `trackEnded`, `moveInQueue`) perform 1–2 lookups;
    // a linear scan avoids allocating and hashing a full map of a 10,000-track queue.
    if (this.lookups < 3) {
      this.lookups += 1
      for (let l = 0; l < ENTRY_LISTS.length; l += 1) {
        const items = this.queue[ENTRY_LISTS[l]!]
        for (let i = 0; i < items.length; i += 1) {
          const entry = items[i]!
          if (entry.id === id) return entry
        }
      }
      return undefined
    }
    return this.baseEntries().get(id)
  }

  inline(entry: QueueEntry): void {
    this.inlined.set(entry.id, entry)
  }

  /** Built only after several lookups, so small edits stay allocation-free. */
  private baseEntries(): Map<string, QueueEntry> {
    if (this.base) return this.base
    const base = new Map<string, QueueEntry>()
    for (let l = 0; l < ENTRY_LISTS.length; l += 1) {
      const items = this.queue[ENTRY_LISTS[l]!]
      for (let i = 0; i < items.length; i += 1) {
        const entry = items[i]!
        if (!base.has(entry.id)) base.set(entry.id, entry)
      }
    }
    return this.base = base
  }
}

/**
 * Applies `session:queueOps` operations to `base`. Lists no operation names keep their
 * identity. Null when they do not apply: an index past the end, an unknown ref, an item of
 * the wrong kind for its list, a patch that changes an entry's id, or (when `lengths` is
 * given) lengths that differ afterwards. The caller then asks for the whole queue.
 */
export function applyQueueOps(base: SessionQueue, ops: readonly QueueOp[], lengths?: QueueLengths): SessionQueue | null {
  const entries = new Entries(base)
  const lists: Partial<Record<QueueListName, Item[]>> = {}
  for (const op of ops) {
    const applied = applyOp(op, base[op.list], entries, lists[op.list])
    if (!applied) return null
    lists[op.list] = applied
  }
  const result = { ...base, ...lists } as SessionQueue
  if (lengths && LISTS.some(list => result[list].length !== lengths[list])) return null
  return result
}

/** One operation on one list. Patches can reuse a copy created by earlier operations. */
function applyOp(op: QueueOp, base: readonly Item[], entries: Entries, copy?: Item[]): Item[] | null {
  const items = copy ?? base
  switch (op.op) {
    case 'splice': {
      const { at, remove, insert } = op
      const len = items.length
      if (at + remove > len) return null
      const insertLen = insert.length
      const result = new Array<Item>(len - remove + insertLen)
      for (let i = 0; i < at; i += 1) result[i] = items[i]!
      for (let i = 0; i < insertLen; i += 1) {
        const resolved = resolve(op.list, insert[i]!, entries)
        if (resolved === undefined) return null
        result[at + i] = resolved
      }
      const shift = insertLen - remove
      for (let i = at + remove; i < len; i += 1) result[i + shift] = items[i]!
      return result
    }
    case 'removeIds': {
      const ids = new Set(op.ids)
      return items.filter(item => !ids.has(keyOf(item)))
    }
    case 'permute': {
      const { at, from } = op
      if (at + from.length > items.length) return null
      const seen = new Uint8Array(from.length)
      for (let i = 0; i < from.length; i += 1) {
        const index = from[i]!
        if (index >= from.length || seen[index]) return null
        seen[index] = 1
      }
      const result = items.slice()
      for (let i = 0; i < from.length; i += 1) result[at + i] = items[at + from[i]!]!
      return result
    }
    case 'patch': {
      const current = items[op.at]
      if (op.list === 'playOrder' || current === undefined) return null
      const entry = resolve(op.list, op.entry, entries)
      if (entry === undefined || keyOf(entry) !== keyOf(current)) return null
      const result = copy ?? base.slice()
      result[op.at] = entry
      return result
    }
  }
}

function resolve(list: QueueListName, item: QueueOpItem, entries: Entries): Item | undefined {
  if (list === 'playOrder') return typeof item === 'string' ? item : undefined
  if (typeof item === 'string') return undefined
  if ('ref' in item) {
    const held = entries.get(item.ref)
    if (held === undefined) return undefined
    if (item.skipped === true) return held.skipped ? held : { ...held, skipped: true }
    if (item.skipped === false) {
      if (!held.skipped) return held
      const { skipped: _skipped, ...rest } = held
      return rest
    }
    return held
  }
  entries.inline(item)
  return item
}

type Budget = {
  inlined: number
  minBytes: number
  readonly limits: QueueOpsLimits
}

/**
 * The operations that turn `previous` into `next`, or null when they would pass `limits`
 * (send the whole queue then). Only lists whose identity changed are compared, so the
 * reducer's unchanged lists cost nothing. Each changed list is trimmed of what it shares at
 * both ends, and what is left becomes one of: an insertion, a removal, one entry moved, a
 * shift (entries dropped from the front and others appended, as `history` and
 * `playedInCycle` do at their caps), a reordering, a removal of scattered ids, or else one
 * splice; then entries whose state or track changed are patched. Diffing the result rather
 * than replaying commands covers every way a session changes.
 */
export function diffQueue(previous: SessionQueue, next: SessionQueue, limits: QueueOpsLimits = QUEUE_OPS_LIMITS): QueueOp[] | null {
  const entries = new Entries(previous)
  const ops: QueueOp[] = []
  const budget: Budget = { inlined: 0, minBytes: 2, limits }

  const accountOp = (op: QueueOp): boolean => {
    if (op.op === 'permute') {
      if (op.from.length > limits.permute) return false
      budget.minBytes += op.from.length * 2
    } else if (op.op === 'splice') {
      for (let i = 0; i < op.insert.length; i += 1) {
        const item = op.insert[i]!
        if (typeof item === 'string') {
          budget.minBytes += item.length + 2
        } else if ('ref' in item) {
          budget.minBytes += item.ref.length + (item.skipped === undefined ? 9 : 25)
        } else {
          budget.inlined += 1
          budget.minBytes += item.id.length + item.trackId.length + 20
        }
        if (budget.inlined > limits.inline || budget.minBytes > limits.bytes) return false
      }
    } else if (op.op === 'removeIds') {
      for (let i = 0; i < op.ids.length; i += 1) {
        budget.minBytes += op.ids[i]!.length + 2
        if (budget.minBytes > limits.bytes) return false
      }
    } else if (op.op === 'patch') {
      if ('ref' in op.entry) {
        budget.minBytes += op.entry.ref.length + (op.entry.skipped === undefined ? 9 : 25)
      } else {
        budget.inlined += 1
        budget.minBytes += op.entry.id.length + op.entry.trackId.length + 20
      }
    }
    return budget.inlined <= limits.inline && budget.minBytes <= limits.bytes
  }

  for (const list of LISTS) {
    const before: readonly Item[] = previous[list]
    const after: readonly Item[] = next[list]
    if (before === after) continue
    const shaped = reshape(list, before, after, entries, budget)
    if (!shaped) return null
    if (shaped.exact) {
      // Every untouched item shares object identity with `before` and every inserted item
      // matches `after` without modifying earlier refs, so we can skip copying `before`
      // and scanning `after` for patches while still registering any inlined entries.
      for (let i = 0; i < shaped.ops.length; i += 1) {
        const op = shaped.ops[i]!
        if (!accountOp(op)) return null
        if (op.op === 'splice' && list !== 'playOrder') {
          for (let j = 0; j < op.insert.length; j += 1) {
            const item = op.insert[j]!
            if (typeof item === 'object' && !('ref' in item)) entries.inline(item)
          }
        }
        ops.push(op)
      }
      continue
    }
    // Applied as they are made, with the same resolver the client uses, so what a ref
    // names and what still needs a patch are what the client will see.
    let copy: Item[] | undefined
    const push = (op: QueueOp): boolean => {
      if (!accountOp(op)) return false
      copy = applyOp(op, before, entries, copy)!
      ops.push(op)
      return true
    }
    for (let i = 0; i < shaped.ops.length; i += 1) {
      if (!push(shaped.ops[i]!)) return null
    }
    if (list !== 'playOrder') {
      const current = copy ?? before
      for (let at = 0; at < after.length; at += 1) {
        const want = after[at] as QueueEntry
        const have = current[at] as QueueEntry
        if (have !== want && !sameEntry(have, want)) {
          if (!push({ op: 'patch', list, at, entry: itemOf(want, entries) as QueueEntry | QueueEntryRef })) return null
        }
      }
    }
  }
  return JSON.stringify(ops).length > limits.bytes ? null : ops
}

type ReshapeResult = {
  ops: QueueOp[]
  /** True when the ops already match every item of `after` with no patches needed. */
  exact: boolean
}

/** Operations that give `before` the ids of `after`, in order. Entries are written as refs where the client holds an equal one. */
function reshape(
  list: QueueListName,
  before: readonly Item[],
  after: readonly Item[],
  entries: Entries,
  budget: Budget,
): ReshapeResult | null {
  const { limits } = budget
  let start = 0
  let allSameRef = true
  const minLen = Math.min(before.length, after.length)
  while (start < minLen) {
    const bItem = before[start]!
    const aItem = after[start]!
    if (bItem === aItem) {
      start += 1
      continue
    }
    if (keyOf(bItem) !== keyOf(aItem)) break
    allSameRef = false
    start += 1
  }
  let end = 0
  const maxEnd = minLen - start
  while (end < maxEnd) {
    const bItem = before[before.length - 1 - end]!
    const aItem = after[after.length - 1 - end]!
    if (bItem === aItem) {
      end += 1
      continue
    }
    if (keyOf(bItem) !== keyOf(aItem)) break
    allSameRef = false
    end += 1
  }

  const aLen = before.length - start - end
  const bLen = after.length - start - end
  if (aLen === 0 && bLen === 0) return { ops: [], exact: allSameRef || list === 'playOrder' }

  const encodeSlice = (from: number, count: number): { items: QueueOpItem[]; exact: boolean } | null => {
    if (count === 0) return { items: [], exact: true }
    const minPerItem = list === 'playOrder' ? 2 : 9
    if (budget.minBytes + count * minPerItem > limits.bytes) return null
    if (list === 'playOrder') {
      const out = new Array<string>(count)
      let bytes = budget.minBytes
      for (let i = 0; i < count; i += 1) {
        const s = after[from + i] as string
        bytes += s.length + 2
        if (bytes > limits.bytes) return null
        out[i] = s
      }
      return { items: out, exact: true }
    }
    // Check lower-bound byte cost before triggering `entries.baseEntries()` map construction.
    let minEst = budget.minBytes
    for (let i = 0; i < count; i += 1) {
      minEst += (after[from + i] as QueueEntry).id.length + 9
      if (minEst > limits.bytes) return null
    }
    const out = new Array<QueueOpItem>(count)
    let inlined = budget.inlined
    let bytes = budget.minBytes
    let sawInline = false
    let sawRefAfterInline = false
    for (let i = 0; i < count; i += 1) {
      const encoded = itemOf(after[from + i]!, entries)
      if (typeof encoded === 'string') {
        bytes += encoded.length + 2
      } else if ('ref' in encoded) {
        if (sawInline) sawRefAfterInline = true
        bytes += encoded.ref.length + (encoded.skipped === undefined ? 9 : 25)
      } else {
        sawInline = true
        inlined += 1
        bytes += encoded.id.length + encoded.trackId.length + 20
      }
      if (inlined > limits.inline || bytes > limits.bytes) return null
      out[i] = encoded
    }
    return { items: out, exact: !sawRefAfterInline }
  }

  if (aLen === 0) {
    const encoded = encodeSlice(start, bLen)
    if (!encoded) return null
    return { ops: [{ op: 'splice', list, at: start, remove: 0, insert: encoded.items }], exact: allSameRef && encoded.exact }
  }
  if (bLen === 0) {
    return { ops: [{ op: 'splice', list, at: start, remove: aLen, insert: [] }], exact: allSameRef || list === 'playOrder' }
  }

  const sameRange = (xFrom: number, yFrom: number, count: number): { match: boolean; sameRef: boolean } => {
    let sameRef = true
    for (let i = 0; i < count; i += 1) {
      const x = before[xFrom + i]!
      const y = after[yFrom + i]!
      if (x === y) continue
      if (keyOf(x) !== keyOf(y)) return { match: false, sameRef: false }
      sameRef = false
    }
    return { match: true, sameRef }
  }

  const last = aLen - 1
  if (aLen === bLen && aLen > 1) {
    // One item moved: what was trimmed leaves it at one end of the rest.
    if (keyOf(before[start]!) === keyOf(after[start + last]!)) {
      const check = sameRange(start + 1, start, last)
      if (check.match) {
        const moved = encodeSlice(start + last, 1)
        if (!moved) return null
        return {
          ops: [
            { op: 'splice', list, at: start, remove: 1, insert: [] },
            { op: 'splice', list, at: start + last, remove: 0, insert: moved.items },
          ],
          exact: allSameRef && check.sameRef && moved.exact,
        }
      }
    }
    if (keyOf(before[start + last]!) === keyOf(after[start]!)) {
      const check = sameRange(start, start + 1, last)
      if (check.match) {
        const moved = encodeSlice(start, 1)
        if (!moved) return null
        return {
          ops: [
            { op: 'splice', list, at: start + last, remove: 1, insert: [] },
            { op: 'splice', list, at: start, remove: 0, insert: moved.items },
          ],
          exact: allSameRef && check.sameRef && moved.exact,
        }
      }
    }
  }

  // Some dropped from the front and others appended: a list at its cap.
  const isOrder = list === 'playOrder'
  const b0Key = isOrder ? (after[start] as string) : (after[start] as QueueEntry).id
  let shift = -1
  if (isOrder) {
    for (let i = 1; i < aLen; i += 1) {
      if (before[start + i] === b0Key) {
        shift = i
        break
      }
    }
  } else {
    for (let i = 1; i < aLen; i += 1) {
      if ((before[start + i] as QueueEntry).id === b0Key) {
        shift = i
        break
      }
    }
  }
  if (shift > 0 && aLen - shift <= bLen) {
    const kept = aLen - shift
    const check = sameRange(start + shift, start, kept)
    if (check.match) {
      if (kept === bLen) {
        return {
          ops: [{ op: 'splice', list, at: start, remove: shift, insert: [] }],
          exact: allSameRef && check.sameRef,
        }
      }
      const tail = encodeSlice(start + kept, bLen - kept)
      if (!tail) return null
      return {
        ops: [
          { op: 'splice', list, at: start, remove: shift, insert: [] },
          { op: 'splice', list, at: start + kept, remove: 0, insert: tail.items },
        ],
        exact: allSameRef && check.sameRef && tail.exact,
      }
    }
  }

  if (aLen === bLen) {
    // Check permute limit before building the permutation map; equal-length rewrites
    // past the permute cap also exceed the diff budget, so send the queue whole.
    if (aLen > limits.permute || budget.minBytes + aLen * 2 > limits.bytes) return null
    const from = permutation(before, after, start, aLen)
    if (from) return { ops: [{ op: 'permute', list, at: start, from }], exact: false }
  }

  if (bLen < aLen) {
    const removed = removedIds(before, start, end, aLen, after, bLen)
    if (removed) return { ops: [{ op: 'removeIds', list, ids: removed }], exact: false }
  }

  const encoded = encodeSlice(start, bLen)
  if (!encoded) return null
  return { ops: [{ op: 'splice', list, at: start, remove: aLen, insert: encoded.items }], exact: allSameRef && encoded.exact }
}

/** Where each item of `b` is in `a`, when `b` reorders `a`; null otherwise. */
function permutation(before: readonly Item[], after: readonly Item[], start: number, len: number): number[] | null {
  const at = new Map<string, number[]>()
  for (let i = len - 1; i >= 0; i -= 1) {
    const key = keyOf(before[start + i]!)
    const list = at.get(key)
    if (list) list.push(i)
    else at.set(key, [i])
  }
  const from = new Array<number>(len)
  for (let i = 0; i < len; i += 1) {
    const index = at.get(keyOf(after[start + i]!))?.pop()
    if (index === undefined) return null
    from[i] = index
  }
  return from
}

/**
 * The ids `removeIds` drops to turn the middle `a` into `b`, when `b` is `a` with items
 * left out and none of those ids is anywhere else in the list (it removes every match).
 */
function removedIds(
  before: readonly Item[],
  start: number,
  end: number,
  aLen: number,
  after: readonly Item[],
  bLen: number,
): string[] | null {
  const removed: string[] = []
  let j = 0
  for (let i = 0; i < aLen; i += 1) {
    const aKey = keyOf(before[start + i]!)
    if (j < bLen && aKey === keyOf(after[start + j]!)) j += 1
    else removed.push(aKey)
  }
  if (j < bLen) return null
  const ids = new Set(removed)
  if (ids.size !== removed.length) return null
  for (let i = 0; i < bLen; i += 1) if (ids.has(keyOf(after[start + i]!))) return null
  for (let i = 0; i < start; i += 1) if (ids.has(keyOf(before[i]!))) return null
  for (let i = before.length - end; i < before.length; i += 1) if (ids.has(keyOf(before[i]!))) return null
  return removed
}

/** An entry as an operation carries it: a ref when the client holds an equal entry (or one differing only in `skipped`) under its id. */
function itemOf(item: Item, entries: Entries): QueueOpItem {
  if (typeof item === 'string') return item
  const held = entries.get(item.id)
  if (!held) return item
  if (held === item || sameEntry(held, item)) return { ref: item.id }
  if (sameEntryIgnoringSkipped(held, item)) return { ref: item.id, skipped: item.skipped === true }
  return item
}

function keyOf(item: Item): string {
  return typeof item === 'string' ? item : item.id
}

function sameEntryIgnoringSkipped(a: QueueEntry, b: QueueEntry): boolean {
  return a.id === b.id
    && a.trackId === b.trackId
    && a.albumId === b.albumId
    && a.durationMs === b.durationMs
    && a.state === b.state
    && a.addedBy === b.addedBy
    && a.blocked === b.blocked
    && a.autoplay === b.autoplay
}

/** Same fields with the same values; a field left out equals one that is undefined. */
function sameEntry(a: QueueEntry, b: QueueEntry): boolean {
  return sameEntryIgnoringSkipped(a, b) && a.skipped === b.skipped
}
