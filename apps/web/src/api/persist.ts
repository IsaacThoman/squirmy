import { runtimeServerUrl } from '@/lib/desktop'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { SetupStatus, User } from '@squirmy/contracts'
import { defaultShouldDehydrateQuery, dehydrate, hydrate, onlineManager, type DehydratedState, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { setupStatusKey, signOutPending } from '@/auth/session'
import { hasOfflineAudio } from '@/lib/offline-downloads'

/**
 * Keeps the query cache in IndexedDB split into two stores:
 *   1. `boot`: a tiny (<30 KB) per-user record holding identity, setup and critical shell pages
 *      (`home`, `playlists`, `settings`) restored before the first paint.
 *   2. `entries`: per-query records keyed by `[scope, queryHash]`, written incrementally only
 *      for dirty queries and restored lazily on idle so a huge cache never blocks boot or
 *      rewrites unchanged pages.
 *
 * A record is never shown to anyone else: it is found through the user who saved it, and
 * dropped across both stores when they sign out or the server no longer knows their session.
 */

const DATABASE = 'squirmy-cache'
const DB_VERSION = 2
const BOOT_STORE = 'boot'
const ENTRIES_STORE = 'entries'
const LEGACY_STORE = 'queries'
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
/** The most non-boot per-query entries kept on disk, newest first. */
const MAX_QUERIES = 250
/** Cap non-paginated PlaylistDetail.items persisted as a placeholder so a 10k playlist never bloats IDB. */
export const MAX_PERSISTED_PLAYLIST_ITEMS = 200
/** Omit any single query whose trimmed payload still exceeds 512 KB. */
export const MAX_ENTRY_BYTES = 512 * 1024
const SAVE_DELAY_MS = 1000
/** How long the first render waits for IndexedDB before it goes ahead without the cache. */
const RESTORE_TIMEOUT_MS = 300
/**
 * A record written by another build may hold shapes this one does not read. The URL of this
 * module changes with every build that ships it, so a deploy starts each cache afresh.
 */
const BUILD = import.meta.url

type DehydratedQuery = DehydratedState['queries'][number]

type BootRecord = {
  build: string
  savedAt: number
  /** Who the record belongs to. Shown while the server confirms the session, never trusted. */
  user: User
  setup: SetupStatus | null
  queries: DehydratedQuery[]
}

type EntryRecord = {
  scope: string
  build: string
  savedAt: number
  dataUpdatedAt: number
  query: DehydratedQuery
}

/** What may be written to disk: pages of music, not secrets, admin state, searches, lyrics or signed URLs. */
const persistedRoots = new Set(['home', 'library', 'album', 'artist', 'track', 'likes', 'playlists', 'wants', 'settings', 'history'])
// Under `library` but for admins: the library's scan statistics.
const excluded = new Set(['stats'])
const OMIT_ENTRY = Symbol('omit-entry')

export function isPersisted(key: QueryKey): boolean {
  const [root, id, subpage] = key
  return typeof root === 'string' && persistedRoots.has(root)
    && !(typeof id === 'string' && excluded.has(id))
    && !(root === 'album' && subpage === 'formats')
}

/** Critical-path shell queries kept in the tiny boot record and restored before first render. */
export function isBootQuery(key: QueryKey): boolean {
  if (key.length !== 1) return false
  const root = key[0]
  return root === 'home' || root === 'playlists' || root === 'settings'
}

/** Fast iterative byte-budget check that stops early without allocating a JSON string. */
function exceedsByteBudget(value: unknown, budget: number): boolean {
  let used = 0
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const current = stack.pop()
    if (typeof current === 'string') {
      used += current.length + 2
    } else if (typeof current === 'number' || typeof current === 'boolean') {
      used += 8
    } else if (current && typeof current === 'object') {
      if (Array.isArray(current)) {
        used += 2 + current.length
        for (let i = 0; i < current.length; i++) stack.push(current[i])
      } else {
        const record = current as Record<string, unknown>
        for (const key in record) {
          used += key.length + 4
          stack.push(record[key])
        }
      }
    } else {
      used += 4
    }
    if (used > budget) return true
  }
  return false
}

/** Paged lists keep their first page; oversized playlist details keep a bounded placeholder window. */
function trimData(key: QueryKey, data: unknown): unknown | typeof OMIT_ENTRY {
  let trimmed = data
  if (trimmed && typeof trimmed === 'object' && 'pages' in trimmed && 'pageParams' in trimmed) {
    const { pages, pageParams } = trimmed as { pages: unknown[]; pageParams: unknown[] }
    if (Array.isArray(pages) && Array.isArray(pageParams)) {
      trimmed = { pages: pages.slice(0, 1), pageParams: pageParams.slice(0, 1) }
    }
  } else if (
    key[0] === 'playlists' && key.length >= 2 && trimmed && typeof trimmed === 'object'
    && 'items' in trimmed && Array.isArray((trimmed as { items: unknown }).items)
  ) {
    const items = (trimmed as { items: unknown[] }).items
    if (items.length > MAX_PERSISTED_PLAYLIST_ITEMS) {
      trimmed = { ...(trimmed as Record<string, unknown>), items: items.slice(0, MAX_PERSISTED_PLAYLIST_ITEMS) }
    }
  }
  if (exceedsByteBudget(trimmed, MAX_ENTRY_BYTES)) return OMIT_ENTRY
  return trimmed
}

function trimDehydrated(queries: readonly DehydratedQuery[]): DehydratedQuery[] {
  const kept: DehydratedQuery[] = []
  for (const query of queries) {
    const data = trimData(query.queryKey, query.state.data)
    if (data === OMIT_ENTRY) continue
    kept.push(data === query.state.data ? query : { ...query, state: { ...query.state, data } })
  }
  return kept
}

export function snapshot(client: QueryClient): DehydratedState {
  const state = dehydrate(client, { shouldDehydrateQuery: (query: Query) => defaultShouldDehydrateQuery(query) && isPersisted(query.queryKey) })
  const sorted = state.queries
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
    .slice(0, MAX_QUERIES)
  return { mutations: [], queries: trimDehydrated(sorted) }
}

const origin = () => runtimeServerUrl() || (typeof location === 'undefined' ? '' : location.origin)
const scopeOf = (userId: string, server = origin()) => `${server}|user:${userId}`
const bootKey = (userId: string, server = origin()) => `${server}|boot:${userId}`
// Which user's record to open on the next start, before the server says who is signed in.
const pointerKey = (server = origin()) => `${server}|current`
const scopeRange = (scope: string) => (
  typeof IDBKeyRange !== 'undefined' ? IDBKeyRange.bound([scope], [scope, []], false, true) : undefined
)

let opening: Promise<IDBDatabase> | undefined

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (db.objectStoreNames?.contains?.(LEGACY_STORE)) db.deleteObjectStore(LEGACY_STORE)
      if (!db.objectStoreNames?.contains?.(BOOT_STORE)) db.createObjectStore(BOOT_STORE)
      if (!db.objectStoreNames?.contains?.(ENTRIES_STORE)) db.createObjectStore(ENTRIES_STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB did not open'))
    request.onblocked = () => reject(new Error('IndexedDB is blocked'))
  })
  opening.catch(() => { opening = undefined })
  return opening
}

async function runTx<T>(
  stores: readonly string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction) => () => T,
): Promise<T> {
  const database = await open()
  return new Promise((resolve, reject) => {
    const tx = database.transaction([...stores], mode)
    const result = run(tx)
    tx.oncomplete = () => resolve(result())
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
}

/** Tracks `queryHash -> dataUpdatedAt` hydrated from disk so `startPersisting` won't immediately rewrite restored pages. */
const restoredTimestamps = new WeakMap<QueryClient, Map<string, number>>()
/** Tracks `queryHash -> dataUpdatedAt` known to be on disk per QueryClient for LRU eviction. */
const persistedEntries = new WeakMap<QueryClient, Map<string, number>>()

function recordRestored(client: QueryClient, queries: readonly DehydratedQuery[]) {
  let map = restoredTimestamps.get(client)
  if (!map) {
    map = new Map()
    restoredTimestamps.set(client, map)
  }
  for (const query of queries) map.set(query.queryHash, query.state.dataUpdatedAt)
}

type StoredBoot = { userId?: string; record?: BootRecord; hydrateEntries?: boolean }

async function readBoot(server = origin()): Promise<StoredBoot> {
  const userId = await runTx([BOOT_STORE], 'readonly', tx => {
    const req = tx.objectStore(BOOT_STORE).get(pointerKey(server)) as IDBRequest<string | undefined>
    return () => req.result
  })
  if (!userId) return {}
  const record = await runTx([BOOT_STORE], 'readonly', tx => {
    const req = tx.objectStore(BOOT_STORE).get(bootKey(userId, server)) as IDBRequest<BootRecord | undefined>
    return () => req.result
  })
  if (!record || signOutPending()) return { userId }
  if (record.build !== BUILD || Date.now() - record.savedAt > MAX_AGE_MS) {
    // Downloads can outlive the browsing cache. Restore only the identity and setup
    // for the offline shell, and let the server confirm both on reconnect.
    if (!navigator.onLine && await hasOfflineAudio(userId)) {
      return { userId, record: { ...record, queries: [] }, hydrateEntries: false }
    }
    return { userId }
  }
  return { userId, record, hydrateEntries: true }
}

async function hydrateEntries(client: QueryClient, userId: string, server = origin()): Promise<void> {
  if (typeof indexedDB === 'undefined' || signOutPending() || stopped) return
  const scope = scopeOf(userId, server)
  const records = await runTx([ENTRIES_STORE], 'readonly', tx => {
    const store = tx.objectStore(ENTRIES_STORE)
    const range = scopeRange(scope)
    const req = (range ? store.getAll(range) : store.getAll()) as IDBRequest<EntryRecord[]>
    return () => req.result ?? []
  })
  if (signOutPending() || stopped) return
  const meState = client.getQueryState<User | null>(queryKeys.me())
  if (meState?.status === 'success' && meState.data === null) return
  if (meState?.data && meState.data.id !== userId) return

  const now = Date.now()
  const known = persistedEntries.get(client) ?? new Map<string, number>()
  persistedEntries.set(client, known)
  const toHydrate: DehydratedQuery[] = []
  const hydratedHashes = new Set<string>()
  for (const entry of records) {
    if (!entry || entry.scope !== scope) continue
    if (entry.build !== BUILD || now - entry.savedAt > MAX_AGE_MS) continue
    const hash = entry.query.queryHash
    known.set(hash, entry.dataUpdatedAt)
    const existing = client.getQueryCache().get(hash)
    // Never clobber live data or an in-flight fetch with an older cached placeholder.
    if (existing && (
      existing.state.fetchStatus === 'fetching'
      || existing.state.dataUpdatedAt > entry.dataUpdatedAt
      || (existing.state.data !== undefined && !existing.state.isInvalidated)
    )) continue
    toHydrate.push(entry.query)
    hydratedHashes.add(hash)
  }
  if (toHydrate.length === 0) return
  recordRestored(client, toHydrate)
  hydrate(client, { mutations: [], queries: toHydrate })
  void client.invalidateQueries({ predicate: query => hydratedHashes.has(query.queryHash), refetchType: 'none' })
}

async function restoreBoot(client: QueryClient, expectedUserId?: string, server = origin()): Promise<StoredBoot> {
  if (typeof indexedDB === 'undefined') return {}
  const timeout = new Promise<StoredBoot>(resolve => setTimeout(() => resolve({}), RESTORE_TIMEOUT_MS))
  const stored = await Promise.race([readBoot(server).catch((): StoredBoot => ({})), timeout])
  const { record } = stored
  if (expectedUserId && stored.userId !== expectedUserId) return {}
  if (!record) return stored
  // The live session check races disk restore. Its account takes precedence, including sign-out.
  const meState = client.getQueryState<User | null>(queryKeys.me())
  if (meState?.status === 'success' && meState.data?.id !== record.user.id) return {}
  if (record.queries.length > 0) {
    recordRestored(client, record.queries)
    hydrate(client, { mutations: [], queries: record.queries })
    const hashes = new Set(record.queries.map(q => q.queryHash))
    // Refetch everything restored as soon as a screen shows it: a stored page is a placeholder, not an answer.
    void client.invalidateQueries({ predicate: query => hashes.has(query.queryHash), refetchType: 'none' })
  }
  if (!meState?.dataUpdatedAt) client.setQueryData(queryKeys.me(), record.user, { updatedAt: 0 })
  if (record.setup && !record.setup.needsSetup && !client.getQueryState(setupStatusKey)?.dataUpdatedAt) {
    client.setQueryData(setupStatusKey, record.setup, { updatedAt: 0 })
  }
  return stored
}

/**
 * Fills the cache from the record of whoever used this browser last (both boot queries and
 * per-query entries). The session and setup status come back stale, so the guards render at
 * once and ask the server again; if the session has ended, the persister drops the record
 * and the app shows sign-in.
 */
export async function restoreQueryCache(client: QueryClient, expectedUserId?: string, server = origin()): Promise<boolean> {
  const stored = await restoreBoot(client, expectedUserId, server)
  if (!stored.record) return false
  if (stored.hydrateEntries && stored.userId) {
    await hydrateEntries(client, stored.userId, server).catch(() => undefined)
  }
  return true
}

/**
 * Restores only the tiny boot record before first render (never blocking on hundreds of
 * cached detail pages), then hydrates the rest of the persisted entries asynchronously on idle.
 * `warm` runs when someone was signed in here but nothing could be restored (a new build, a
 * week away): their first page is then asked for alongside the session instead of after it.
 */
export async function restoreBeforeRender(client: QueryClient, warm: () => void): Promise<void> {
  const server = origin()
  const stored = await restoreBoot(client, undefined, server).catch((): StoredBoot => ({}))
  // A fresh tab starts with Query assuming it is online. When the entire signed-in
  // shell was restored offline, wait for reconnect instead of retrying every page.
  // Without both records the bootstrap must still be able to reach its error screen.
  if (stored.record?.setup && !stored.record.setup.needsSetup && !navigator.onLine) onlineManager.setOnline(false)
  if (stored.userId && !stored.record) warm()
  if (stored.record && stored.hydrateEntries && stored.userId) {
    const userId = stored.userId
    whenIdle(() => { void hydrateEntries(client, userId, server).catch(() => undefined) })
  }
}

let stopped = false
let externalPaused = false
const cancellers = new Set<() => void>()

/** Pauses IndexedDB query cache writes while an external server session is active (memory-only on web). */
export function setExternalPersistPaused(paused: boolean): void {
  externalPaused = paused
  if (paused) {
    for (const cancel of cancellers) cancel()
  }
}

async function deleteRecord(userId: string | undefined, server = origin()): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  await runTx([BOOT_STORE, ENTRIES_STORE], 'readwrite', tx => {
    const boot = tx.objectStore(BOOT_STORE)
    boot.delete(pointerKey(server))
    if (userId) {
      const scope = scopeOf(userId, server)
      boot.delete(bootKey(userId, server))
      const entries = tx.objectStore(ENTRIES_STORE)
      const range = scopeRange(scope)
      if (range) {
        entries.delete(range)
      } else if (typeof entries.getAllKeys === 'function') {
        const req = entries.getAllKeys()
        req.onsuccess = () => {
          for (const key of req.result) {
            if (Array.isArray(key) && key[0] === scope) entries.delete(key)
          }
        }
      }
    }
    return () => undefined
  }).catch(() => undefined)
}

/** Deletes the signed-in user's record and pauses writing until the page reloads or the session is cleared. Call before signing out. */
export function forgetPersistedCache(userId: string | undefined): Promise<void> {
  stopped = true
  for (const cancel of cancellers) cancel()
  return deleteRecord(userId)
}

/** Re-enables IndexedDB persistence after an in-page sign-out that did not reload the page. */
export function resumePersisting(): void {
  stopped = false
}

/** Runs `task` when the page is idle, so writing the cache never delays a click or a frame. */
const whenIdle = (task: () => void) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(task, { timeout: 5000 })
  else setTimeout(task, 0)
}

/**
 * Writes only dirty queries once the cache has been quiet for a second and the page is idle,
 * and at once when the tab is hidden. Boot queries (`home`, `playlists`, `settings`, `me`,
 * `setup-status`) live in `boot`; every other persisted query writes only its own record in
 * `entries`. When the server reports the session gone (`me` becomes null), both stores are
 * cleared instead.
 */
export function startPersisting(client: QueryClient): () => void {
  if (typeof indexedDB === 'undefined') return () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  const server = origin()
  let pending = false
  let bootDirty = false
  const dirtyHashes = new Set<string>()
  const deletedHashes = new Set<string>()
  let lastUserId = client.getQueryData<User | null>(queryKeys.me())?.id
  let writtenUserId: string | undefined
  let known = persistedEntries.get(client)
  if (!known) {
    known = new Map()
    persistedEntries.set(client, known)
  }

  const seedDirtyFromCache = () => {
    const restored = restoredTimestamps.get(client)
    bootDirty = true
    for (const query of client.getQueryCache().getAll()) {
      if (!defaultShouldDehydrateQuery(query) || !isPersisted(query.queryKey)) continue
      if (isBootQuery(query.queryKey)) continue
      if (restored?.get(query.queryHash) === query.state.dataUpdatedAt) continue
      dirtyHashes.add(query.queryHash)
    }
  }
  seedDirtyFromCache()

  const saveDelta = async () => {
    const user = client.getQueryData<User | null>(queryKeys.me())
    if (stopped || externalPaused || !user) return
    if (writtenUserId && writtenUserId !== user.id) {
      known.clear()
      seedDirtyFromCache()
    }
    const writeBoot = bootDirty || writtenUserId !== user.id
    const toWriteHashes = new Set(dirtyHashes)
    const toDeleteHashes = new Set(deletedHashes)
    bootDirty = false
    dirtyHashes.clear()
    deletedHashes.clear()

    if (!writeBoot && toWriteHashes.size === 0 && toDeleteHashes.size === 0) return

    const now = Date.now()
    const scope = scopeOf(user.id, server)
    let bootRecord: BootRecord | null = null
    if (writeBoot) {
      const bootDehydrated = dehydrate(client, {
        shouldDehydrateQuery: (query: Query) => defaultShouldDehydrateQuery(query) && isBootQuery(query.queryKey),
      })
      bootRecord = {
        build: BUILD,
        savedAt: now,
        user,
        setup: client.getQueryData<SetupStatus>(setupStatusKey) ?? null,
        queries: trimDehydrated(bootDehydrated.queries),
      }
    }

    const entryRecords: EntryRecord[] = []
    if (toWriteHashes.size > 0) {
      const dehydrated = dehydrate(client, {
        shouldDehydrateQuery: (query: Query) =>
          toWriteHashes.has(query.queryHash) && defaultShouldDehydrateQuery(query) && isPersisted(query.queryKey) && !isBootQuery(query.queryKey),
      })
      for (const query of trimDehydrated(dehydrated.queries)) {
        entryRecords.push({
          scope,
          build: BUILD,
          savedAt: now,
          dataUpdatedAt: query.state.dataUpdatedAt,
          query,
        })
        known.set(query.queryHash, query.state.dataUpdatedAt)
      }
    }
    for (const hash of toDeleteHashes) known.delete(hash)

    // Evict oldest per-query entries beyond MAX_QUERIES in the same write transaction.
    if (known.size > MAX_QUERIES) {
      const sorted = [...known.entries()].sort((a, b) => a[1] - b[1])
      const excess = known.size - MAX_QUERIES
      for (let i = 0; i < excess; i++) {
        const hash = sorted[i]![0]
        known.delete(hash)
        toDeleteHashes.add(hash)
      }
    }

    const stores: string[] = []
    if (bootRecord) stores.push(BOOT_STORE)
    if (entryRecords.length > 0 || toDeleteHashes.size > 0) stores.push(ENTRIES_STORE)
    if (stores.length === 0) return

    await runTx(stores, 'readwrite', tx => {
      if (bootRecord) {
        const bootStore = tx.objectStore(BOOT_STORE)
        bootStore.put(bootRecord, bootKey(user.id, server))
        bootStore.put(user.id, pointerKey(server))
      }
      if (entryRecords.length > 0 || toDeleteHashes.size > 0) {
        const entriesStore = tx.objectStore(ENTRIES_STORE)
        for (const entry of entryRecords) {
          entriesStore.put(entry, [scope, entry.query.queryHash])
        }
        for (const hash of toDeleteHashes) {
          entriesStore.delete([scope, hash])
        }
      }
      return () => undefined
    })
    writtenUserId = user.id
  }

  const flush = () => {
    clearTimeout(timer)
    if (!pending) return
    pending = false
    void saveDelta().catch(() => undefined)
  }
  const cancel = () => {
    clearTimeout(timer)
    pending = false
    bootDirty = false
    dirtyHashes.clear()
    deletedHashes.clear()
  }
  cancellers.add(cancel)

  const unsubscribe = client.getQueryCache().subscribe(event => {
    if (externalPaused) return
    if (event.type === 'added') return
    if (event.type === 'updated' && event.action.type !== 'success') return
    const key = event.query.queryKey
    if (key.length === 1 && key[0] === queryKeys.me()[0]) {
      const user = client.getQueryData<User | null>(queryKeys.me())
      if (event.type === 'updated' && event.query.state.status === 'success' && user === null) {
        cancel()
        if (stopped) {
          // Signing out in-page (offline sign-out, account deletion) ends the sign-out pause so the next sign-in persists again.
          stopped = false
          lastUserId = undefined
          writtenUserId = undefined
          known.clear()
          return
        }
        void deleteRecord(lastUserId, server)
        lastUserId = undefined
        writtenUserId = undefined
        known.clear()
        return
      }
      if (stopped) return
      if (user) {
        lastUserId = user.id
        bootDirty = true
      }
    } else if (stopped) {
      return
    } else if (key.length === 1 && key[0] === setupStatusKey[0]) {
      bootDirty = true
    } else if (isPersisted(key)) {
      if (isBootQuery(key)) {
        bootDirty = true
      } else if (event.type === 'removed') {
        dirtyHashes.delete(event.query.queryHash)
        deletedHashes.add(event.query.queryHash)
      } else {
        deletedHashes.delete(event.query.queryHash)
        dirtyHashes.add(event.query.queryHash)
      }
    } else {
      return
    }
    pending = true
    clearTimeout(timer)
    timer = setTimeout(() => whenIdle(flush), SAVE_DELAY_MS)
  })
  const hidden = () => { if (document.visibilityState === 'hidden') flush() }
  document.addEventListener('visibilitychange', hidden)
  addEventListener('pagehide', hidden)
  return () => {
    cancellers.delete(cancel)
    unsubscribe()
    cancel()
    document.removeEventListener('visibilitychange', hidden)
    removeEventListener('pagehide', hidden)
  }
}
