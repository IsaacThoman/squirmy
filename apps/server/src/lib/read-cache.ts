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
import { promisify } from 'node:util'
import { brotliCompress, brotliCompressSync, constants as zlibConstants, gzip, gzipSync } from 'node:zlib'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { getConfig } from '../config.js'
import { etagMatches, revalidate, weakEtag } from './conditional.js'

/** The first element of a `queryKeys` key: what changed (plus narrow sub-roots for hot lists). */
export type CacheTag =
  | 'home' | 'library' | 'library-items' | 'album' | 'artist' | 'track' | 'search' | 'likes' | 'playlists' | 'playlists-list' | 'history' | 'wants' | 'blocked-artists' | 'mixes'

/** Key roots that never change what a cached read returns. */
const unrelated = new Set(['admin', 'settings', 'scrobbling', 'me', 'lyrics', 'uploads'])
const known = new Set<string>(['home', 'library', 'library-items', 'album', 'artist', 'track', 'search', 'likes', 'playlists', 'playlists-list', 'history', 'wants', 'blocked-artists', 'mixes'])

const ttlMs = 5 * 60_000
/** A dropped entry that was read this recently is computed again in the background. */
const rewarmWithinMs = 15 * 60_000
/** Invalidations arrive in bursts (a scan sends them every half second); rewarm after the burst. */
const rewarmDelayMs = 2_000
const rewarmJitterMs = 250
/** Caps background rewarms so an 'all' drop cannot saturate the DB pool. */
const rewarmConcurrency = 2

const compressThreshold = 1024
const syncCompressThreshold = 32_768
const brotliOptions = { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } }
const compressBrotliAsync = promisify(brotliCompress)
const compressGzipAsync = promisify(gzip)

type CompressedEncoding = 'br' | 'gzip'
type Compute = () => Promise<unknown>

type Entry = {
  userId: string
  tags: readonly CacheTag[]
  /** The artist or album whose page (or artist's releases) this is. */
  owner?: string
  /** The ids the body names, so a catalog change is checked without scanning every body. */
  ids: ReadonlySet<string>
  body: string
  /** Uncompressed UTF-8 byte length of `body`. */
  rawBytes: number
  /** Total memory accounted against the cache cap (`rawBytes` + any cached compressed buffers). */
  bytes: number
  etag: string
  expiresAt: number
  readAt: number
  rewarm?: Compute
  br?: Buffer
  gzip?: Buffer
  brPending?: Promise<Buffer>
  gzipPending?: Promise<Buffer>
}

type RewarmTask = {
  key: string
  userId: string
  tags: readonly CacheTag[]
  compute: Compute
  readAt: number
}

/** Insertion order is recency order: a hit is moved to the end, eviction takes the front. */
const entries = new Map<string, Entry>()
/** Inverted indexes kept in sync with `entries` for O(matches) invalidations. */
const byId = new Map<string, Set<string>>()
const byOwner = new Map<string, Set<string>>()
const byUser = new Map<string, Set<string>>()
const byTag = new Map<CacheTag, Set<string>>()
let storedBytes = 0
export type CatalogStubChanges = { entities: Set<string>; discographies: Set<string> }
type LoadedRead = { body: string; rawBytes: number; etag: string }
type Flight = {
  userId: string
  tags: readonly CacheTag[]
  dropped: boolean
  pending: Promise<LoadedRead>
  catalogChanges: CatalogStubChanges
}
const inFlight = new Map<string, Flight>()
const rewarmTimers = new Map<string, NodeJS.Timeout>()
const rewarmQueue = new Map<string, RewarmTask>()
let activeRewarms = 0

function maxBytes() {
  const config = getConfig()
  return (config.SQUIRMY_READ_CACHE_MB ?? (config.NODE_ENV === 'test' ? 0 : 64)) * 1024 * 1024
}

const pageRead = /\|\/api\/v1\/(?:artists|albums|playlists|mixes)\/([^/?]+)(\/releases)?(?:\?|$)/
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

function addToIndex<K>(index: Map<K, Set<string>>, indexKey: K, cacheKey: string) {
  let set = index.get(indexKey)
  if (!set) {
    set = new Set()
    index.set(indexKey, set)
  }
  set.add(cacheKey)
}

function removeFromIndex<K>(index: Map<K, Set<string>>, indexKey: K, cacheKey: string) {
  const set = index.get(indexKey)
  if (!set) return
  set.delete(cacheKey)
  if (set.size === 0) index.delete(indexKey)
}

function indexEntry(key: string, entry: Entry) {
  addToIndex(byUser, entry.userId, key)
  if (entry.owner) addToIndex(byOwner, entry.owner, key)
  for (const tag of entry.tags) addToIndex(byTag, tag, key)
  for (const id of entry.ids) addToIndex(byId, id, key)
}

function unindexEntry(key: string, entry: Entry) {
  removeFromIndex(byUser, entry.userId, key)
  if (entry.owner) removeFromIndex(byOwner, entry.owner, key)
  for (const tag of entry.tags) removeFromIndex(byTag, tag, key)
  for (const id of entry.ids) removeFromIndex(byId, id, key)
}

function remove(key: string) {
  const entry = entries.get(key)
  if (!entry) return
  entries.delete(key)
  storedBytes -= entry.bytes
  unindexEntry(key, entry)
}

function evictToLimit(limit: number) {
  for (const [oldest] of entries) {
    if (storedBytes <= limit) break
    remove(oldest)
  }
}

function store(key: string, entry: Entry) {
  remove(key)
  const limit = maxBytes()
  if (entry.bytes > limit / 8) return
  entries.set(key, entry)
  storedBytes += entry.bytes
  indexEntry(key, entry)
  evictToLimit(limit)
}

function cancelRewarm(key: string) {
  const timer = rewarmTimers.get(key)
  if (timer) {
    clearTimeout(timer)
    rewarmTimers.delete(key)
  }
  rewarmQueue.delete(key)
}

/** Picks 'br' or 'gzip' from Accept-Encoding using RFC 9110 q-values, preferring br on ties. */
function preferredEncoding(header: string | string[] | undefined): CompressedEncoding | null {
  if (!header) return null
  const raw = Array.isArray(header) ? header.join(',') : header
  let brQ = -1
  let gzipQ = -1
  let starQ = -1
  for (const part of raw.split(',')) {
    const trimmed = part.trim().toLowerCase()
    if (!trimmed) continue
    const semi = trimmed.indexOf(';')
    const coding = (semi === -1 ? trimmed : trimmed.slice(0, semi)).trim()
    let q = 1
    if (semi !== -1) {
      const match = /(?:^|;)\s*q\s*=\s*([0-9]+(?:\.[0-9]+)?)/.exec(trimmed.slice(semi + 1))
      if (match) {
        q = Number(match[1])
        if (!Number.isFinite(q) || q < 0 || q > 1) continue
      }
    }
    if (coding === 'br') brQ = Math.max(brQ, q)
    else if (coding === 'gzip' || coding === 'x-gzip') gzipQ = Math.max(gzipQ, q)
    else if (coding === '*') starQ = Math.max(starQ, q)
  }
  const effBr = brQ >= 0 ? brQ : 0
  const effGzip = gzipQ >= 0 ? gzipQ : (starQ > 0 ? starQ : 0)
  if (effBr <= 0 && effGzip <= 0) return null
  return effBr >= effGzip ? 'br' : 'gzip'
}

function appendVaryAcceptEncoding(reply: FastifyReply) {
  const existing = reply.getHeader('vary')
  if (!existing) {
    reply.header('vary', 'accept-encoding')
    return
  }
  const value = Array.isArray(existing) ? existing.join(', ') : String(existing)
  if (value.split(',').some((part) => part.trim().toLowerCase() === 'accept-encoding')) return
  reply.header('vary', `${value}, accept-encoding`)
}

function attachCompressed(key: string, entry: Entry, encoding: CompressedEncoding, buf: Buffer) {
  if (entries.get(key) !== entry || entry[encoding]) return
  entry[encoding] = buf
  entry.bytes += buf.length
  storedBytes += buf.length
  evictToLimit(maxBytes())
}

async function compressedBody(key: string, entry: Entry, encoding: CompressedEncoding): Promise<Buffer> {
  const existing = encoding === 'br' ? entry.br : entry.gzip
  if (existing) return existing
  const pendingKey = encoding === 'br' ? 'brPending' : 'gzipPending'
  const inflight = entry[pendingKey]
  if (inflight) return inflight
  const run = (async () => {
    const buf = entry.rawBytes < syncCompressThreshold
      ? (encoding === 'br' ? brotliCompressSync(entry.body, brotliOptions) : gzipSync(entry.body))
      : (encoding === 'br' ? await compressBrotliAsync(entry.body, brotliOptions) : await compressGzipAsync(entry.body))
    attachCompressed(key, entry, encoding, buf)
    return buf
  })().finally(() => {
    delete entry[pendingKey]
  })
  entry[pendingKey] = run
  return run
}

async function load(
  key: string,
  flightKey: string,
  userId: string,
  tags: readonly CacheTag[],
  compute: Compute,
  rewarm: boolean,
  keep?: (result: unknown) => boolean,
) {
  const existing = inFlight.get(flightKey)
  if (existing && !existing.dropped) return existing.pending
  const catalogChanges: CatalogStubChanges = { entities: new Set(), discographies: new Set() }
  let flight!: Flight
  const pending = (async () => {
    const result = await compute()
    const body = JSON.stringify(result)
    const rawBytes = Buffer.byteLength(body)
    const etag = weakEtag(body)
    const page = pageRead.exec(key)
    // A detail page supplies the resolved id when the URL named a redirect.
    const owner = page && !page[2] ? (result as { id: string }).id : page?.[1]
    const ids = idsIn(body)
    if (!flight.dropped && !showsCatalogChanges(ids, owner, catalogChanges) && (keep?.(result) ?? true)) {
      const now = Date.now()
      store(key, { userId, tags, owner, ids, body, rawBytes, bytes: rawBytes, etag, expiresAt: now + ttlMs, readAt: now, rewarm: rewarm ? compute : undefined })
    }
    return { body, rawBytes, etag }
  })().finally(() => {
    if (inFlight.get(flightKey) === flight) inFlight.delete(flightKey)
  })
  flight = { userId, tags, dropped: false, pending, catalogChanges }
  inFlight.set(flightKey, flight)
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
  cancelRewarm(key)
  const now = Date.now()
  const hit = entries.get(key)
  let answer: LoadedRead
  let entry: Entry | undefined
  if (hit && hit.expiresAt > now) {
    entries.delete(key)
    entries.set(key, hit)
    hit.readAt = now
    answer = hit
    entry = hit
  } else {
    // Coalesce in-flight work by raw request URL so a `?wait=15000` follow-pending request
    // never stalls a normal `wait=0` request, while finished entries share `key`.
    const flightKey = `${read.userId}|${request.url}`
    answer = await load(key, flightKey, read.userId, read.tags, compute, read.rewarm ?? false, read.keep)
    const stored = entries.get(key)
    if (stored && stored.etag === answer.etag) entry = stored
  }
  if ((request.method === 'GET' || request.method === 'HEAD') && !reply.hasHeader('cache-control') && etagMatches(request.headers['if-none-match'], answer.etag)) {
    reply.header('etag', answer.etag).header('cache-control', revalidate)
    if (answer.rawBytes >= compressThreshold) appendVaryAcceptEncoding(reply)
    return reply.code(304).send()
  }
  if (entry && entry.rawBytes >= compressThreshold && request.method !== 'HEAD' && request.headers['x-no-compression'] === undefined) {
    const encoding = preferredEncoding(request.headers['accept-encoding'])
    if (encoding) {
      const compressed = await compressedBody(key, entry, encoding)
      appendVaryAcceptEncoding(reply)
      return reply
        .header('etag', answer.etag)
        .header('content-encoding', encoding)
        .type('application/json; charset=utf-8')
        .send(compressed)
    }
  }
  return reply.header('etag', answer.etag).type('application/json; charset=utf-8').send(answer.body)
}

type Target = { user: string } | 'admins' | 'all'

function drainRewarms() {
  while (activeRewarms < rewarmConcurrency && rewarmQueue.size > 0) {
    const next = rewarmQueue.entries().next().value
    if (!next) break
    const [key, task] = next
    rewarmQueue.delete(key)
    if (entries.has(key) || maxBytes() === 0) continue
    activeRewarms++
    void load(key, key, task.userId, task.tags, task.compute, true)
      .then(() => { const stored = entries.get(key); if (stored) stored.readAt = task.readAt })
      .catch(() => {})
      .finally(() => {
        activeRewarms--
        drainRewarms()
      })
  }
}

function scheduleRewarm(key: string, entry: Entry) {
  if (!entry.rewarm || Date.now() - entry.readAt > rewarmWithinMs) return
  cancelRewarm(key)
  const delay = rewarmDelayMs + Math.floor(Math.random() * rewarmJitterMs)
  rewarmTimers.set(key, setTimeout(() => {
    rewarmTimers.delete(key)
    if (entries.has(key) || maxBytes() === 0) return
    rewarmQueue.set(key, { key, userId: entry.userId, tags: entry.tags, compute: entry.rewarm!, readAt: entry.readAt })
    drainRewarms()
  }, delay).unref())
}

function showsCatalogChanges(ids: ReadonlySet<string>, owner: string | undefined, { entities, discographies }: CatalogStubChanges) {
  if (owner && discographies.has(owner)) return true
  const [fewer, more] = entities.size <= ids.size ? [entities, ids] : [ids, entities]
  for (const id of fewer) if (more.has(id)) return true
  return false
}

function dropKey(key: string) {
  const entry = entries.get(key)
  if (!entry) return
  remove(key)
  scheduleRewarm(key, entry)
}

/** Drops reads that show an edited entity or list new/changed releases for a credited artist. */
export function dropCatalogStubReads(changes: CatalogStubChanges) {
  const { entities, discographies } = changes
  if (entities.size + discographies.size === 0) return
  for (const { catalogChanges } of inFlight.values()) {
    for (const id of entities) catalogChanges.entities.add(id)
    for (const id of discographies) catalogChanges.discographies.add(id)
  }
  if (entries.size === 0) return
  for (const id of discographies) {
    const set = byOwner.get(id)
    if (set) for (const key of set) dropKey(key)
  }
  for (const id of entities) {
    const set = byId.get(id)
    if (set) for (const key of set) dropKey(key)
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
  for (const key of keys) {
    const root = String(key[0])
    if (unrelated.has(root)) continue
    const id = key[1]
    if (root === 'library' && key.length === 2 && id === 'items') {
      roots.add('library-items')
    } else if (root === 'playlists' && typeof id === 'string' && uuid.test(id)) {
      shown.add(id)
      roots.add('playlists-list')
    } else if (root === 'home' && id === 'mix' && typeof key[2] === 'string' && uuid.test(key[2])) {
      shown.add(key[2])
    } else if (entityRoots.has(root) && typeof id === 'string' && uuid.test(id)) {
      shown.add(id)
    } else roots.add(root)
  }
  if (roots.size === 0 && shown.size === 0 && related.length === 0) return
  let everything = false
  if (roots.size > 0) {
    for (const root of roots) {
      if (!known.has(root)) {
        everything = true
        break
      }
    }
  }
  const targets: readonly Target[] = Array.isArray(target) ? target : [target as Target]
  const global = targets.some((one) => one === 'all' || one === 'admins')
  const users = global ? null : new Set(targets.flatMap((one) => typeof one === 'object' ? [one.user] : []))
  // Mark matching in-flight reads so they are not stored if their tags or entities changed meanwhile.
  if (inFlight.size > 0) {
    for (const flight of inFlight.values()) {
      const targetMatches = global || (users?.has(flight.userId) ?? false)
      if (targetMatches && (everything || (roots.size > 0 && flight.tags.some((tag) => roots.has(tag))))) {
        flight.dropped = true
      }
      if (shown.size > 0 || related.length > 0) {
        for (const id of shown) {
          flight.catalogChanges.entities.add(id)
          flight.catalogChanges.discographies.add(id)
        }
        for (const id of related) flight.catalogChanges.discographies.add(id)
      }
    }
  }
  if (entries.size === 0) return
  if (users) {
    let userTotal = 0
    for (const user of users) userTotal += byUser.get(user)?.size ?? 0
    if (userTotal === 0) return
    if (everything) {
      for (const user of users) {
        const set = byUser.get(user)
        if (set) for (const key of set) dropKey(key)
      }
      return
    }
    const dropForUser = (key: string) => {
      const entry = entries.get(key)
      if (!entry || !users.has(entry.userId)) return
      remove(key)
      scheduleRewarm(key, entry)
    }
    if (roots.size > 0) {
      let tagTotal = 0
      for (const root of roots) tagTotal += byTag.get(root as CacheTag)?.size ?? 0
      if (userTotal <= tagTotal) {
        for (const user of users) {
          const set = byUser.get(user)
          if (!set) continue
          for (const key of set) {
            const entry = entries.get(key)
            if (entry && entry.tags.some((tag) => roots.has(tag))) dropKey(key)
          }
        }
      } else {
        for (const root of roots) {
          const set = byTag.get(root as CacheTag)
          if (set) for (const key of set) dropForUser(key)
        }
      }
    }
    for (const id of related) {
      const set = byOwner.get(id)
      if (set) for (const key of set) dropForUser(key)
    }
    for (const id of shown) {
      const owned = byOwner.get(id)
      if (owned) for (const key of owned) dropForUser(key)
      const shownIn = byId.get(id)
      if (shownIn) for (const key of shownIn) dropForUser(key)
    }
    return
  }

  if (everything) {
    for (const key of entries.keys()) dropKey(key)
    return
  }
  for (const root of roots) {
    const set = byTag.get(root as CacheTag)
    if (set) for (const key of set) dropKey(key)
  }
  for (const id of related) {
    const set = byOwner.get(id)
    if (set) for (const key of set) dropKey(key)
  }
  for (const id of shown) {
    const owned = byOwner.get(id)
    if (owned) for (const key of owned) dropKey(key)
    const shownIn = byId.get(id)
    if (shownIn) for (const key of shownIn) dropKey(key)
  }
}

/** Forgets everything. Tests use it between cases. */
export function clearReadCache() {
  entries.clear()
  byId.clear()
  byOwner.clear()
  byUser.clear()
  byTag.clear()
  storedBytes = 0
  for (const flight of inFlight.values()) flight.dropped = true
  for (const timer of rewarmTimers.values()) clearTimeout(timer)
  rewarmTimers.clear()
  rewarmQueue.clear()
}

/** Entry count and size, for tests and diagnostics. */
export function readCacheStats() {
  return { entries: entries.size, bytes: storedBytes }
}
