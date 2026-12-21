import { runtimeServerUrl } from '@/lib/desktop'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { SetupStatus, User } from '@squirmy/contracts'
import { defaultShouldDehydrateQuery, dehydrate, hydrate, onlineManager, type DehydratedState, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { setupStatusKey, signOutPending } from '@/auth/session'
import { hasOfflineAudio } from '@/lib/offline-downloads'

/**
 * Keeps the query cache in IndexedDB, so a reload paints the last Home, library and album
 * pages at once and refreshes them behind. There is one record per server and user. A record
 * is never shown to anyone else: it is found through the user who saved it, and dropped when
 * they sign out or the server no longer knows their session.
 */

const DATABASE = 'squirmy-cache'
const STORE = 'queries'
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
/** The most queries a record keeps, newest first. Album and artist pages add up over a week. */
const MAX_QUERIES = 250
const SAVE_DELAY_MS = 1000
/** How long the first render waits for IndexedDB before it goes ahead without the cache. */
const RESTORE_TIMEOUT_MS = 300
/**
 * A record written by another build may hold shapes this one does not read. The URL of this
 * module changes with every build that ships it, so a deploy starts each cache afresh.
 */
const BUILD = import.meta.url

type CacheRecord = {
  build: string
  savedAt: number
  /** Who the record belongs to. Shown while the server confirms the session, never trusted. */
  user: User
  setup: SetupStatus | null
  state: DehydratedState
}

/** What may be written to disk: pages of music, not secrets, admin state, searches, lyrics or signed URLs. */
const persistedRoots = new Set(['home', 'library', 'album', 'artist', 'track', 'likes', 'playlists', 'wants', 'settings', 'history'])
// Under `library` but for admins: the library's scan statistics.
const excluded = new Set(['stats'])

export function isPersisted(key: QueryKey): boolean {
  const [root, id, subpage] = key
  return typeof root === 'string' && persistedRoots.has(root)
    && !(typeof id === 'string' && excluded.has(id))
    && !(root === 'album' && subpage === 'formats')
}

/** Paged lists keep their first page; a restored list refetches only that one. */
function firstPageOnly(data: unknown): unknown {
  if (!data || typeof data !== 'object' || !('pages' in data) || !('pageParams' in data)) return data
  const { pages, pageParams } = data as { pages: unknown[]; pageParams: unknown[] }
  return { pages: pages.slice(0, 1), pageParams: pageParams.slice(0, 1) }
}

export function snapshot(client: QueryClient): DehydratedState {
  const state = dehydrate(client, { shouldDehydrateQuery: (query: Query) => defaultShouldDehydrateQuery(query) && isPersisted(query.queryKey) })
  const queries = state.queries
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
    .slice(0, MAX_QUERIES)
    .map(query => ({ ...query, state: { ...query.state, data: firstPageOnly(query.state.data) } }))
  return { mutations: [], queries }
}

const origin = () => runtimeServerUrl() || (typeof location === 'undefined' ? '' : location.origin)
const recordKey = (userId: string, server = origin()) => `${server}|user:${userId}`
// Which user's record to open on the next start, before the server says who is signed in.
const pointerKey = (server = origin()) => `${server}|current`

let opening: Promise<IDBDatabase> | undefined

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB did not open'))
    request.onblocked = () => reject(new Error('IndexedDB is blocked'))
  })
  opening.catch(() => { opening = undefined })
  return opening
}

async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const database = await open()
  return new Promise((resolve, reject) => {
    const tx = database.transaction(STORE, mode)
    const request = run(tx.objectStore(STORE))
    tx.oncomplete = () => resolve(request ? request.result : undefined)
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
}

const get = <T>(key: string) => transaction<T>('readonly', store => store.get(key) as IDBRequest<T>)

type Stored = { userId?: string; record?: CacheRecord }

async function readStored(server = origin()): Promise<Stored> {
  const userId = await get<string>(pointerKey(server))
  if (!userId) return {}
  const record = await get<CacheRecord>(recordKey(userId, server))
  if (!record || signOutPending()) return { userId }
  if (record.build !== BUILD || Date.now() - record.savedAt > MAX_AGE_MS) {
    // Downloads can outlive the browsing cache. Restore only the identity and setup
    // for the offline shell, and let the server confirm both on reconnect.
    if (!navigator.onLine && await hasOfflineAudio(userId)) return { userId, record: { ...record, state: { queries: [], mutations: [] } } }
    return { userId }
  }
  return { userId, record }
}

async function restore(client: QueryClient, expectedUserId?: string, server = origin()): Promise<Stored> {
  if (typeof indexedDB === 'undefined') return {}
  const timeout = new Promise<Stored>(resolve => setTimeout(() => resolve({}), RESTORE_TIMEOUT_MS))
  const stored = await Promise.race([readStored(server).catch((): Stored => ({})), timeout])
  const { record } = stored
  if (expectedUserId && stored.userId !== expectedUserId) return {}
  if (!record) return stored
  // If an overlapped session check already resolved signed-out, never restore the previous user's cache.
  const meState = client.getQueryState(queryKeys.me())
  if (meState?.status === 'success' && meState.data === null) return stored
  hydrate(client, record.state)
  // Refetch everything restored as soon as a screen shows it: a stored page is a placeholder, not an answer.
  void client.invalidateQueries({ predicate: query => isPersisted(query.queryKey), refetchType: 'none' })
  if (!meState?.dataUpdatedAt) client.setQueryData(queryKeys.me(), record.user, { updatedAt: 0 })
  if (record.setup && !record.setup.needsSetup && !client.getQueryState(setupStatusKey)?.dataUpdatedAt) {
    client.setQueryData(setupStatusKey, record.setup, { updatedAt: 0 })
  }
  return stored
}

/**
 * Fills the cache from the record of whoever used this browser last. The session and setup
 * status come back stale, so the guards render at once and ask the server again; if the
 * session has ended, the persister drops the record and the app shows sign-in.
 */
export async function restoreQueryCache(client: QueryClient, expectedUserId?: string, server?: string): Promise<boolean> {
  return Boolean((await restore(client, expectedUserId, server)).record)
}

/**
 * Restores, but never holds the first render for longer than IndexedDB takes to answer.
 * `warm` runs when someone was signed in here but nothing could be restored (a new build, a
 * week away): their first page is then asked for alongside the session instead of after it.
 */
export async function restoreBeforeRender(client: QueryClient, warm: () => void): Promise<void> {
  const stored = await restore(client).catch((): Stored => ({}))
  // A fresh tab starts with Query assuming it is online. When the entire signed-in
  // shell was restored offline, wait for reconnect instead of retrying every page.
  // Without both records the bootstrap must still be able to reach its error screen.
  if (stored.record?.setup && !stored.record.setup.needsSetup && !navigator.onLine) onlineManager.setOnline(false)
  if (stored.userId && !stored.record) warm()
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
  await transaction('readwrite', store => {
    store.delete(pointerKey(server))
    if (userId) store.delete(recordKey(userId, server))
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

async function save(client: QueryClient, server: string): Promise<void> {
  const user = client.getQueryData<User | null>(queryKeys.me())
  if (stopped || externalPaused || !user) return
  const record: CacheRecord = {
    build: BUILD,
    savedAt: Date.now(),
    user,
    setup: client.getQueryData<SetupStatus>(setupStatusKey) ?? null,
    state: snapshot(client),
  }
  await transaction('readwrite', store => {
    store.put(record, recordKey(user.id, server))
    store.put(user.id, pointerKey(server))
  })
}

/** Runs `task` when the page is idle, so writing the cache never delays a click or a frame. */
const whenIdle = (task: () => void) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(task, { timeout: 5000 })
  else setTimeout(task, 0)
}

/**
 * Writes the cache once it has been quiet for a second and the page is idle, and at once
 * when the tab is hidden. When the server reports the session gone (`me` becomes null), the
 * record is deleted instead.
 */
export function startPersisting(client: QueryClient): () => void {
  if (typeof indexedDB === 'undefined') return () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  const server = origin()
  let pending = false
  let lastUserId = client.getQueryData<User | null>(queryKeys.me())?.id
  const flush = () => {
    clearTimeout(timer)
    if (!pending) return
    pending = false
    void save(client, server).catch(() => undefined)
  }
  const cancel = () => {
    clearTimeout(timer)
    pending = false
  }
  cancellers.add(cancel)
  const unsubscribe = client.getQueryCache().subscribe(event => {
    if (externalPaused) return
    if (event.type === 'added') return
    if (event.type === 'updated' && event.action.type !== 'success') return
    const key = event.query.queryKey
    if (key.length === 1 && key[0] === queryKeys.me()[0]) {
      const user = client.getQueryData<User | null>(queryKeys.me())
      if (event.query.state.status === 'success' && user === null) {
        cancel()
        if (stopped) {
          // Signing out in-page (offline sign-out, account deletion) ends the sign-out pause so the next sign-in persists again.
          stopped = false
          lastUserId = undefined
          return
        }
        void deleteRecord(lastUserId, server)
        lastUserId = undefined
        return
      }
      if (stopped) return
      if (user) lastUserId = user.id
    } else if (stopped) {
      return
    }
    if (!isPersisted(key) && key[0] !== queryKeys.me()[0]) return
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
