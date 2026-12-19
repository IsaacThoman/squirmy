import type { ChangedEntity, EntityChange, EntityFields } from '@squirmy/contracts'
import { changedEntityKey } from '@squirmy/contracts/runtime'
import { clearTimer, setTimer } from './timers.js'

type QueryKey = readonly unknown[]

/** New field values by entity id. */
export type EntityPatches = ReadonlyMap<string, Readonly<Record<string, unknown>>>

const indexed = new WeakMap<object, ReadonlySet<string>>()
/** For large arrays inside cached answers, maps each nested entity id to the index(es) holding it. */
const arrayIndex = new WeakMap<unknown[], Map<string, number | number[]>>()
const arrayIndexMinLength = 64
const noIds: ReadonlySet<string> = new Set()

/**
 * Every `id` anywhere in `data`, an answer a cache holds. Remembered per answer: answers
 * are replaced, never changed in place, so an answer read again (a patch, a heart, a page
 * looking for a summary) is not walked again, and one that names none of the ids at hand
 * is passed over with a few lookups however big it is.
 */
export function entityIds(data: unknown): ReadonlySet<string> {
  if (!data || typeof data !== 'object') return noIds
  let ids = indexed.get(data)
  if (!ids) {
    const found = new Set<string>()
    collectIds(data, found)
    indexed.set(data, found)
    ids = found
  }
  return ids
}

function recordIndex(map: Map<string, number | number[]>, id: string, index: number) {
  const existing = map.get(id)
  if (existing === undefined) {
    map.set(id, index)
  } else if (typeof existing === 'number') {
    if (existing !== index) map.set(id, [existing, index])
  } else if (existing[existing.length - 1] !== index) {
    existing.push(index)
  }
}

function collectIds(data: object, into: Set<string>, idxMap?: Map<string, number | number[]>, atIndex = -1) {
  if (Array.isArray(data)) {
    if (!idxMap && data.length >= arrayIndexMinLength) {
      let ownMap = arrayIndex.get(data)
      if (!ownMap) {
        ownMap = new Map<string, number | number[]>()
        for (let i = 0; i < data.length; i++) {
          const item: unknown = data[i]
          if (item && typeof item === 'object') collectIds(item as object, into, ownMap, i)
        }
        arrayIndex.set(data, ownMap)
        return
      }
      for (const id of ownMap.keys()) into.add(id)
      return
    }
    for (let i = 0; i < data.length; i++) {
      const item: unknown = data[i]
      if (item && typeof item === 'object') collectIds(item as object, into, idxMap, atIndex)
    }
    return
  }
  const record = data as Record<string, unknown>
  if (typeof record.id === 'string') {
    into.add(record.id)
    if (idxMap) recordIndex(idxMap, record.id, atIndex)
  }
  for (const key in record) {
    const value = record[key]
    if (value && typeof value === 'object') collectIds(value as object, into, idxMap, atIndex)
  }
}

/** Whether `data` names any of `ids` (`entityIds`). */
export function mentionsAny(data: unknown, ids: Iterable<string>): boolean {
  const known = entityIds(data)
  if (known.size === 0) return false
  for (const id of ids) if (known.has(id)) return true
  return false
}

/**
 * A copy of `data` in which every object whose `id` has an entry in `patches` gets those
 * of its fields it already carries set to the new values. Unchanged parts keep their
 * identity, and the same `data` comes back when nothing matched, so a cache can tell which
 * answers to write back. Ids are UUIDs, unique across entity types, so one walk updates an
 * entity everywhere it shows: album pages, lists, playlists, search results. An answer that
 * names none of the entities is not walked (`entityIds`).
 */
export function patchEntities<T>(data: T, patches: EntityPatches): T {
  if (patches.size === 0 || !mentionsAny(data, patches.keys())) return data
  return walk(data, patches, { changes: 0 })
}

function isObject(value: unknown): value is object {
  return value !== null && typeof value === 'object'
}

function walk<T>(data: T, patches: EntityPatches, layout: { changes: number }): T {
  const before = layout.changes
  if (Array.isArray(data)) {
    const idxMap = arrayIndex.get(data)
    if (idxMap) {
      let single = -1
      let matched: Set<number> | null = null
      for (const id of patches.keys()) {
        const hit = idxMap.get(id)
        if (hit === undefined) continue
        if (typeof hit === 'number') {
          if (matched) matched.add(hit)
          else if (single === -1) single = hit
          else if (single !== hit) matched = new Set([single, hit])
        } else {
          if (!matched) matched = single === -1 ? new Set<number>() : new Set([single])
          for (let i = 0; i < hit.length; i++) matched.add(hit[i]!)
        }
      }
      if (single === -1 && !matched) return data
      let next: unknown[] | null = null
      if (matched) {
        for (const index of matched) {
          const item: unknown = data[index]
          const patched = walk(item, patches, layout)
          if (patched !== item) (next ??= [...data])[index] = patched
        }
      } else {
        const item: unknown = data[single]
        const patched = walk(item, patches, layout)
        if (patched !== item) (next ??= [...data])[single] = patched
      }
      if (next && layout.changes === before) {
        arrayIndex.set(next, idxMap)
        const ids = indexed.get(data)
        if (ids) indexed.set(next, ids)
      }
      return (next ?? data) as T
    }
    let next: unknown[] | null = null
    for (let index = 0; index < data.length; index++) {
      const item: unknown = data[index]
      if (!item || typeof item !== 'object') continue
      const patched = walk(item, patches, layout)
      if (patched !== item) (next ??= [...data])[index] = patched
    }
    if (next && layout.changes === before) {
      const ids = indexed.get(data)
      if (ids) indexed.set(next, ids)
    }
    return (next ?? data) as T
  }
  if (!isObject(data)) return data
  const record = data as Record<string, unknown>
  let next: Record<string, unknown> | null = null
  const patch = typeof record.id === 'string' ? patches.get(record.id) : undefined
  if (patch) {
    for (const key in patch) {
      const value = patch[key]
      const previous = record[key]
      if (!(key in record) || previous === value) continue
      if (key === 'id' || isObject(previous) || isObject(value)) layout.changes += 1
      next ??= { ...record }
      next[key] = value
    }
  }
  for (const key in record) {
    const value = record[key]
    if (!isObject(value) || (next && next[key] !== value)) continue
    const patched = walk(value, patches, layout)
    if (patched !== value) (next ??= { ...record })[key] = patched
  }
  if (next && layout.changes === before) {
    const ids = indexed.get(data)
    if (ids) indexed.set(next, ids)
  }
  return (next ?? data) as T
}

/** What a client does with a batch of `changes`. */
export type ChangePlan = {
  /** Values to set on every cached copy of each entity. */
  patches: Map<string, Record<string, unknown>>
  /** Entities' own queries to fetch again (`updated`). */
  refetch: QueryKey[]
  /** Entities' own queries whose entity is gone (`deleted`). */
  gone: QueryKey[]
  /** The per-viewer fields each `patch` set, for state a client keeps outside its cache. */
  fields: { entity: ChangedEntity; id: string; fields: EntityFields }[]
}

/**
 * Turns changes into cache work. Later changes to the same field win, as they were sent in
 * order. An entity that is gone is not also refetched.
 */
export function planChanges(changes: readonly EntityChange[]): ChangePlan {
  const patches = new Map<string, Record<string, unknown>>()
  const refetch = new Map<string, QueryKey>()
  const gone = new Map<string, QueryKey>()
  const fields: ChangePlan['fields'] = []
  const set = (id: string, values: Record<string, unknown>) => patches.set(id, { ...patches.get(id), ...values })
  for (const change of changes) {
    if (change.kind === 'availability') {
      for (const track of change.tracks) set(track.id, { availability: track.availability })
      for (const { id, ...values } of change.albums) set(id, values)
    } else if (change.kind === 'patch') {
      set(change.id, change.fields)
      fields.push({ entity: change.entity, id: change.id, fields: change.fields })
    } else {
      for (const id of change.ids) {
        const key = changedEntityKey(change.entity, id)
        const hash = JSON.stringify(key)
        if (change.kind === 'deleted') {
          gone.set(hash, key)
          refetch.delete(hash)
        } else if (!gone.has(hash)) {
          refetch.set(hash, key)
        }
      }
    }
  }
  return { patches, refetch: [...refetch.values()], gone: [...gone.values()], fields }
}

/**
 * The keys without repeats and without those a shorter key in the list already covers
 * (keys match by prefix, so `['library']` covers `['library', 'albums']`).
 */
export function coverKeys(keys: readonly QueryKey[]): QueryKey[] {
  const unique = new Map<string, { key: QueryKey; parts: string[] }>()
  for (const key of keys) {
    const hash = JSON.stringify(key)
    if (!unique.has(hash)) unique.set(hash, { key, parts: key.map(part => JSON.stringify(part)) })
  }
  const sorted = [...unique.values()].sort((a, b) => a.parts.length - b.parts.length)
  const kept: { key: QueryKey; parts: string[] }[] = []
  for (const entry of sorted) {
    if (!kept.some((shorter) => shorter.parts.every((part, index) => part === entry.parts[index]))) kept.push(entry)
  }
  return kept.map((entry) => entry.key)
}

/**
 * Collects what the socket says over a short window and hands it over at once, so a burst
 * (a scan, an album arriving track by track) costs one pass over the cache and one refetch
 * per query rather than one per message.
 */
export class RealtimeBatch<Tag extends string = 'refetch'> {
  private keys = new Map<Tag, QueryKey[]>()
  private changes: EntityChange[] = []
  private timer: unknown

  constructor(
    private readonly flush: (batch: { keys: ReadonlyMap<Tag, QueryKey[]>; changes: EntityChange[] }) => void,
    private readonly delayMs = 100,
  ) {}

  /** Query keys to invalidate, under a tag the flush tells apart (how eagerly to refetch them). */
  invalidate(keys: readonly QueryKey[], tag: Tag = 'refetch' as Tag) {
    this.keys.set(tag, [...this.keys.get(tag) ?? [], ...keys])
    this.schedule()
  }

  change(changes: readonly EntityChange[]) {
    this.changes.push(...changes)
    this.schedule()
  }

  /** Hands over what is waiting now. */
  run() {
    clearTimer(this.timer)
    this.timer = undefined
    if (this.keys.size === 0 && this.changes.length === 0) return
    const keys = new Map([...this.keys].map(([tag, list]) => [tag, coverKeys(list)] as const))
    const changes = this.changes
    this.keys = new Map()
    this.changes = []
    this.flush({ keys, changes })
  }

  /** Drops what is waiting, for a socket that is going away. */
  clear() {
    clearTimer(this.timer)
    this.timer = undefined
    this.keys = new Map()
    this.changes = []
  }

  private schedule() {
    this.timer ??= setTimer(() => this.run(), this.delayMs)
  }
}
