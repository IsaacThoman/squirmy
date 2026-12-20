/**
 * In-process cache of hot JSON reads (Home, library lists, album, artist and playlist
 * pages), so revisiting a screen costs a map lookup instead of a dozen queries.
 *
 * Correctness comes from the realtime invalidations, the same ones that tell clients to
 * refetch (`realtime/index.ts` calls `dropCachedReads` for every `invalidate`, locally at
 * once and again when the NOTIFY arrives, so changes made by a separate worker reach this
 * process too). Each entry names the query-key roots it depends on; an invalidation for
 * one of those roots drops it: for one user's entries when it targets that user, for
 * everyone's when it targets all users or admins. A key root this file does not know drops
 * everything it targets, so a new kind of invalidation can only make the cache forget
 * more. Entries also expire after five minutes, which bounds staleness from the changes
 * nothing announces (another user's plays reordering an artist's top tracks, a provider
 * miss expiring).
 *
 * Everything is keyed per user: library membership and playability become per user, and
 * pages carry the user's likes. A read that overlaps an invalidation is not stored, so a
 * result computed from data older than the invalidation is never kept.
 */
import type { FastifyReply, FastifyRequest } from 'fastify'
import { getConfig } from '../config.js'
import { weakEtag } from './conditional.js'

/** The first element of a `queryKeys` key: what changed. */
export type CacheTag =
  | 'home' | 'library' | 'album' | 'artist' | 'track' | 'search' | 'likes' | 'playlists' | 'history' | 'wants' | 'blocked-artists' | 'mixes'

/** Key roots that never change what a cached read returns. */
const unrelated = new Set(['admin', 'settings', 'scrobbling', 'me', 'lyrics', 'uploads'])
const known = new Set<string>(['home', 'library', 'album', 'artist', 'track', 'search', 'likes', 'playlists', 'history', 'wants', 'blocked-artists', 'mixes'])

const ttlMs = 5 * 60_000
/** A dropped entry that was read this recently is computed again in the background. */
const rewarmWithinMs = 15 * 60_000
/** Invalidations arrive in bursts (a scan sends them every half second); rewarm after the burst. */
const rewarmDelayMs = 2_000

type Compute = () => Promise<unknown>

type Entry = {
  userId: string
  tags: readonly CacheTag[]
  /** The artist or album whose page (or artist's releases) this is. */
  owner?: string
  /** The ids the body names, so a catalog change is checked without scanning every body. */
  ids: ReadonlySet<string>
  body: string
  bytes: number
  etag: string
  expiresAt: number
  readAt: number
  rewarm?: Compute
}

/** Insertion order is recency order: a hit is moved to the end, eviction takes the front. */
const entries = new Map<string, Entry>()
let storedBytes = 0
/** Bumped by every drop, so a read that overlapped one knows not to store its result. */
let globalGeneration = 0
const userGenerations = new Map<string, number>()
export type CatalogStubChanges = { entities: Set<string>; discographies: Set<string> }
type Flight = { pending: Promise<{ body: string; etag: string }>; catalogChanges: CatalogStubChanges }
const inFlight = new Map<string, Flight>()
const rewarmTimers = new Map<string, NodeJS.Timeout>()

function maxBytes() {
  const config = getConfig()
  return (config.SQUIRMY_READ_CACHE_MB ?? (config.NODE_ENV === 'test' ? 0 : 64)) * 1024 * 1024
}

const generationOf = (userId: string) => `${globalGeneration}:${userGenerations.get(userId) ?? 0}`
const pageRead = /\|\/api\/v1\/(?:artists|albums)\/([^/?]+)(\/releases)?(?:\?|$)/
/** Roots of entity keys (`['album', id]`): an invalidation of one drops only the reads that show it. */
const entityRoots = new Set(['album', 'artist', 'track'])
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const quotedId = /"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/g

function idsIn(body: string): ReadonlySet<string> {
  const ids = new Set<string>()
  quotedId.lastIndex = 0
  for (let match = quotedId.exec(body); match !== null; match = quotedId.exec(body)) {
    ids.add(match[1]!)
  }
  return ids
}

function remove(key: string) {
  const entry = entries.get(key)
  if (!entry) return
  entries.delete(key)
  storedBytes -= entry.bytes
}

function store(key: string, entry: Entry) {
  remove(key)
  const limit = maxBytes()
  if (entry.bytes > limit / 8) return
  entries.set(key, entry)
  storedBytes += entry.bytes
  for (const [oldest] of entries) {
    if (storedBytes <= limit) break
    remove(oldest)
  }
}

async function load(key: string, userId: string, tags: readonly CacheTag[], compute: Compute, rewarm: boolean, keep?: (result: unknown) => boolean) {
  const generation = generationOf(userId)
  const flightKey = `${generation}|${key}`
  const existing = inFlight.get(flightKey)
  if (existing) return existing.pending
  const catalogChanges: CatalogStubChanges = { entities: new Set(), discographies: new Set() }
  const pending = (async () => {
    const result = await compute()
    const body = JSON.stringify(result)
    const bytes = Buffer.byteLength(body)
    const etag = weakEtag(body)
    const page = pageRead.exec(key)
    // A detail page supplies the resolved id when the URL named a redirect.
    const owner = page && !page[2] ? (result as { id: string }).id : page?.[1]
    const ids = idsIn(body)
    if (generationOf(userId) === generation && !showsCatalogChanges(ids, owner, catalogChanges) && (keep?.(result) ?? true)) {
      const now = Date.now()
      store(key, { userId, tags, owner, ids, body, bytes, etag, expiresAt: now + ttlMs, readAt: now, rewarm: rewarm ? compute : undefined })
    }
    return { body, etag }
  })().finally(() => inFlight.delete(flightKey))
  inFlight.set(flightKey, { pending, catalogChanges })
  return pending
}

export type CachedRead = {
  /** The user the answer is for. */
  userId: string
  /** What the answer depends on; an invalidation of any of these drops it. */
  tags: readonly CacheTag[]
  /** Compute it again in the background after an invalidation, when it was read recently. */
  rewarm?: boolean
  /** The request's URL with options that do not change the answer left out (`wait`). Defaults to the URL. */
  url?: string
  /** Whether an answer may be stored. A page still being filled in (`detailPending`) is not: the next read has more. */
  keep?: (result: unknown) => boolean
}

/**
 * Answers a GET from the cache, or computes, stores and sends it. The body is the
 * `JSON.stringify` of what `compute` returns, as Fastify would have sent it. The key is the
 * request's URL, so every query string is its own entry.
 */
export async function cachedRead(request: FastifyRequest, reply: FastifyReply, read: CachedRead, compute: Compute) {
  if (maxBytes() === 0) return compute()
  const key = `${read.userId}|${read.url ?? request.url}`
  const now = Date.now()
  const hit = entries.get(key)
  let answer: { body: string; etag: string }
  if (hit && hit.expiresAt > now) {
    entries.delete(key)
    entries.set(key, hit)
    hit.readAt = now
    answer = hit
  } else {
    answer = await load(key, read.userId, read.tags, compute, read.rewarm ?? false, read.keep)
  }
  return reply.header('etag', answer.etag).type('application/json; charset=utf-8').send(answer.body)
}

type Target = { user: string } | 'admins' | 'all'

function scheduleRewarm(key: string, entry: Entry) {
  if (!entry.rewarm || Date.now() - entry.readAt > rewarmWithinMs) return
  clearTimeout(rewarmTimers.get(key))
  rewarmTimers.set(key, setTimeout(() => {
    rewarmTimers.delete(key)
    if (entries.has(key) || maxBytes() === 0) return
    void load(key, entry.userId, entry.tags, entry.rewarm!, true)
      .then(() => { const stored = entries.get(key); if (stored) stored.readAt = entry.readAt })
      .catch(() => {})
  }, rewarmDelayMs).unref())
}

function showsCatalogChanges(ids: ReadonlySet<string>, owner: string | undefined, { entities, discographies }: CatalogStubChanges) {
  if (owner && discographies.has(owner)) return true
  const [fewer, more] = entities.size <= ids.size ? [entities, ids] : [ids, entities]
  for (const id of fewer) if (more.has(id)) return true
  return false
}

/** Drops reads that show an edited entity or list new/changed releases for a credited artist. */
export function dropCatalogStubReads(changes: CatalogStubChanges) {
  const { entities, discographies } = changes
  if (entities.size + discographies.size === 0) return
  for (const { catalogChanges } of inFlight.values()) {
    for (const id of entities) catalogChanges.entities.add(id)
    for (const id of discographies) catalogChanges.discographies.add(id)
  }
  for (const [key, entry] of entries) {
    if (!showsCatalogChanges(entry.ids, entry.owner, changes)) continue
    remove(key)
    scheduleRewarm(key, entry)
  }
}

/**
 * Drops the cached reads an invalidation makes stale. Called by `realtime` for every
 * `invalidate(target, keys)`, in the process that sent it and in the API process that
 * receives the NOTIFY.
 *
 * A key root (`['library']`, `['album']`) drops every read that depends on it. An entity's
 * key (`['album', id]`, `['artist', id]`, `['track', id]`) drops only the reads that show
 * the entity (its id is in the body) or are its page, and `related` names more entities
 * whose own pages are dropped: the realtime module adds the artists and editions whose
 * pages list an album that changed (`realtime/related.ts`), since a page listing it for the
 * first time does not show it yet. Enrichment writes albums all day; dropping every
 * album-tagged read of every user for each one left the cache nearly always cold.
 */
export function dropCachedReads(target: Target | readonly Target[], keys: readonly (readonly unknown[])[], related: readonly string[] = []) {
  const roots = new Set<string>()
  const shown = new Set<string>()
  const pages = new Set<string>(related)
  for (const key of keys) {
    const root = String(key[0])
    if (unrelated.has(root)) continue
    const id = key[1]
    if (entityRoots.has(root) && typeof id === 'string' && uuid.test(id)) {
      shown.add(id)
      pages.add(id)
    } else roots.add(root)
  }
  if (roots.size === 0 && shown.size === 0 && pages.size === 0) return
  const everything = [...roots].some((root) => !known.has(root))
  const targets: readonly Target[] = Array.isArray(target) ? target : [target as Target]
  const global = targets.some((one) => one === 'all' || one === 'admins')
  const users = new Set(targets.flatMap((one) => typeof one === 'object' ? [one.user] : []))
  if (roots.size > 0) {
    if (global) globalGeneration++
    for (const user of users) userGenerations.set(user, (userGenerations.get(user) ?? 0) + 1)
  }
  // A read computing meanwhile is not stored when it shows one of them (any user's: an
  // entity change is everyone's).
  if (shown.size + pages.size > 0) {
    for (const { catalogChanges } of inFlight.values()) {
      for (const id of shown) catalogChanges.entities.add(id)
      for (const id of pages) catalogChanges.discographies.add(id)
    }
  }
  for (const [key, entry] of entries) {
    if (!global && !users.has(entry.userId)) continue
    const byRoot = everything || entry.tags.some((tag) => roots.has(tag))
    if (!byRoot && !(entry.owner && pages.has(entry.owner)) && !showsAny(entry.ids, shown)) continue
    remove(key)
    scheduleRewarm(key, entry)
  }
}

function showsAny(ids: ReadonlySet<string>, shown: ReadonlySet<string>) {
  for (const id of shown) if (ids.has(id)) return true
  return false
}

/** Forgets everything. Tests use it between cases. */
export function clearReadCache() {
  entries.clear()
  storedBytes = 0
  globalGeneration++
  for (const timer of rewarmTimers.values()) clearTimeout(timer)
  rewarmTimers.clear()
}

/** Entry count and size, for tests and diagnostics. */
export function readCacheStats() {
  return { entries: entries.size, bytes: storedBytes }
}
