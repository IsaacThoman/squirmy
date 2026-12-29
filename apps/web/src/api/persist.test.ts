import { queryKeys } from '@squirmy/contracts/runtime'
import type { PlaylistDetail, User } from '@squirmy/contracts'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { album, home, playlistDetail, summary } from '@/fixtures/catalog'
import { currentUser, users } from '@/fixtures/server'

type FakeRequest<T = unknown> = {
  result?: T
  onsuccess?: () => void
  onupgradeneeded?: (event: { oldVersion: number; newVersion: number }) => void
  onerror?: () => void
  onblocked?: () => void
}
type FakeTransaction = {
  oncomplete?: () => void
  onerror?: () => void
  onabort?: () => void
  objectStore: (name: string) => FakeStore
}
type FakeStore = {
  get: (key: unknown) => FakeRequest
  getAll: (range?: FakeRange) => FakeRequest<unknown[]>
  getAllKeys: () => FakeRequest<unknown[]>
  put: (value: unknown, key: unknown) => FakeRequest
  delete: (key: unknown) => FakeRequest
}

class FakeRange {
  readonly lower: unknown
  readonly upper: unknown
  readonly lowerOpen: boolean
  readonly upperOpen: boolean
  constructor(lower: unknown, upper: unknown, lowerOpen = false, upperOpen = false) {
    this.lower = lower
    this.upper = upper
    this.lowerOpen = lowerOpen
    this.upperOpen = upperOpen
  }
  static bound(lower: unknown, upper: unknown, lowerOpen = false, upperOpen = false) {
    return new FakeRange(lower, upper, lowerOpen, upperOpen)
  }
}

function cmpKey(a: unknown, b: unknown): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.min(a.length, b.length)
    for (let i = 0; i < len; i++) {
      const c = cmpKey(a[i], b[i])
      if (c !== 0) return c
    }
    return a.length - b.length
  }
  if (Array.isArray(a)) return 1
  if (Array.isArray(b)) return -1
  return (a as string) < (b as string) ? -1 : (a as string) > (b as string) ? 1 : 0
}

function inRange(key: unknown, range: FakeRange): boolean {
  const lo = cmpKey(key, range.lower)
  if (range.lowerOpen ? lo <= 0 : lo < 0) return false
  const hi = cmpKey(key, range.upper)
  if (range.upperOpen ? hi >= 0 : hi > 0) return false
  return true
}

/** Multi-store IndexedDB double with structuredClone, IDBKeyRange bounds, and upgrade version tracking. */
function fakeIndexedDB(initialVersion = 0, initialStores?: Record<string, Map<string, { key: unknown; value: unknown }>>) {
  let version = initialVersion
  const stores = new Map<string, Map<string, { key: unknown; value: unknown }>>(
    initialStores ? Object.entries(initialStores) : [],
  )
  const counts = { puts: new Map<string, number>(), gets: new Map<string, number>(), getAlls: new Map<string, number>() }
  const bump = (map: Map<string, number>, store: string) => map.set(store, (map.get(store) ?? 0) + 1)
  const keyOf = (key: unknown) => JSON.stringify(key)

  const handle = (name: string): FakeStore => {
    const map = stores.get(name)
    if (!map) throw new Error(`Missing object store ${name}`)
    const makeReq = <T,>(value: T): FakeRequest<T> => {
      const req: FakeRequest<T> = { result: value }
      queueMicrotask(() => req.onsuccess?.())
      return req
    }
    return {
      get: key => {
        bump(counts.gets, name)
        const entry = map.get(keyOf(key))
        return makeReq(entry ? structuredClone(entry.value) : undefined)
      },
      getAll: range => {
        bump(counts.getAlls, name)
        const result: unknown[] = []
        for (const entry of map.values()) {
          if (!range || inRange(entry.key, range)) result.push(structuredClone(entry.value))
        }
        return makeReq(result)
      },
      getAllKeys: () => makeReq([...map.values()].map(entry => structuredClone(entry.key))),
      put: (value, key) => {
        bump(counts.puts, name)
        map.set(keyOf(key), { key: structuredClone(key), value: structuredClone(value) })
        return makeReq(key)
      },
      delete: query => {
        if (query instanceof FakeRange) {
          for (const [ks, entry] of [...map.entries()]) {
            if (inRange(entry.key, query)) map.delete(ks)
          }
        } else {
          map.delete(keyOf(query))
        }
        return makeReq(undefined)
      },
    }
  }

  const database = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map())
      return handle(name)
    },
    deleteObjectStore: (name: string) => {
      stores.delete(name)
    },
    transaction: (names: string | string[]) => {
      const allowed = Array.isArray(names) ? names : [names]
      const tx: FakeTransaction = {
        objectStore: name => {
          if (!allowed.includes(name)) throw new Error(`Store ${name} not in transaction`)
          return handle(name)
        },
      }
      setTimeout(() => tx.oncomplete?.())
      return tx
    },
  }

  const totalSize = () => [...stores.values()].reduce((sum, map) => sum + map.size, 0)
  const bootGet = (key: string) => stores.get('boot')?.get(keyOf(key))?.value
  const bootSet = (key: string, value: unknown) => {
    if (!stores.has('boot')) stores.set('boot', new Map())
    stores.get('boot')!.set(keyOf(key), { key, value })
  }

  return {
    stores,
    counts,
    totalSize,
    bootGet,
    bootSet,
    indexedDB: {
      open: (_name: string, nextVersion = 1) => {
        const request: FakeRequest = {}
        setTimeout(() => {
          request.result = database
          if (nextVersion > version) {
            const oldVersion = version
            version = nextVersion
            request.onupgradeneeded?.({ oldVersion, newVersion: nextVersion })
          }
          request.onsuccess?.()
        })
        return request
      },
    },
  }
}

let storage: ReturnType<typeof fakeIndexedDB>
// The persister keeps its database and stopped state per page load; each test is a new page.
const load = () => import('./persist')

const user: User = currentUser
const bootKey = (id: string) => `${location.origin}|boot:${id}`
const pointerKey = `${location.origin}|current`

function signedIn(client: QueryClient, who: User = user) {
  client.setQueryData(queryKeys.me(), who)
  client.setQueryData(['setup-status'], { needsSetup: false, version: 'test', serverName: 'Squirmy', newAccounts: 'approval' })
}

const hide = () => {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.resetModules()
  storage = fakeIndexedDB()
  vi.stubGlobal('indexedDB', storage.indexedDB)
  vi.stubGlobal('IDBKeyRange', FakeRange)
})

afterEach(() => {
  vi.unstubAllGlobals()
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
})

describe('isPersisted', () => {
  it('keeps pages of music and leaves out the session, searches, lyrics, format offers and admin state', async () => {
    const { isPersisted } = await load()
    for (const key of [queryKeys.home(), [...queryKeys.libraryAlbums(), { sort: 'recent' }], queryKeys.album('a'), queryKeys.artist('b'), queryKeys.playlists(), queryKeys.wants(), [...queryKeys.likes(), 'track']]) {
      expect(isPersisted(key), JSON.stringify(key)).toBe(true)
    }
    for (const key of [queryKeys.me(), queryKeys.jamLink('id'), [...queryKeys.search(), 'library', 'x'], queryKeys.lyrics('t'), queryKeys.albumFormats('a'), queryKeys.adminUsers(), [...queryKeys.library(), 'stats'], ['app-passwords'], ['imports'], ['setup-status']]) {
      expect(isPersisted(key), JSON.stringify(key)).toBe(false)
    }
  })
})

describe('the persisted cache', () => {
  it('pauses a complete offline shell on reload, then resumes stale reads when the connection returns', async () => {
    const { startPersisting, restoreBeforeRender } = await load()
    const { onlineManager, QueryClient } = await import('@tanstack/react-query')
    const client = new QueryClient()
    vi.stubGlobal('navigator', { onLine: false })
    const warm = vi.fn()
    try {
      await restoreBeforeRender(client, warm)
      expect(onlineManager.isOnline()).toBe(true)
      const before = new QueryClient()
      signedIn(before)
      startPersisting(before)
      before.setQueryData(queryKeys.home(), home)
      hide()
      await vi.waitFor(() => expect(storage.bootGet(pointerKey)).toBe(user.id))
      await restoreBeforeRender(client, warm)
      expect(warm).not.toHaveBeenCalled()
      expect(client.getQueryData(queryKeys.me())).toEqual(user)
      expect(client.getQueryData(queryKeys.home())).toEqual(home)
      expect(onlineManager.isOnline()).toBe(false)
      client.mount()
      const fetch = vi.fn(async () => home)
      const pending = client.fetchQuery({ queryKey: queryKeys.home(), queryFn: fetch })
      expect(fetch).not.toHaveBeenCalled()
      onlineManager.setOnline(true)
      await pending
      expect(fetch).toHaveBeenCalledOnce()
    } finally {
      onlineManager.setOnline(true)
      client.unmount()
    }
  })

  it('restores the pages of the last session, stale, and the session to check again', async () => {
    const { startPersisting } = await load()
    const before = new QueryClient()
    signedIn(before)
    before.setQueryData(queryKeys.home(), home)
    before.setQueryData(queryKeys.album(album('blue-hour').id), album('blue-hour'))
    before.setQueryData([...queryKeys.libraryAlbums(), { sort: 'recent' }], { pages: [{ items: [summary(album('blue-hour'))], nextCursor: 'c' }, { items: [], nextCursor: null }], pageParams: [undefined, 'c'] })
    before.setQueryData([...queryKeys.search(), 'library', 'blue'], { artists: [], albums: [], tracks: [], provider: null })
    before.setQueryData(queryKeys.lyrics('t'), { trackId: 't', synced: null, plain: 'la', instrumental: false, source: 'x' })
    startPersisting(before)
    before.setQueryData(queryKeys.home(), home)
    hide()
    await vi.waitFor(() => expect(storage.bootGet(pointerKey)).toBe(user.id))

    vi.resetModules()
    const after = new QueryClient()
    expect(await (await load()).restoreQueryCache(after)).toBe(true)
    expect(after.getQueryData(queryKeys.home())).toEqual(home)
    expect(after.getQueryData(queryKeys.album(album('blue-hour').id))).toEqual(album('blue-hour'))
    expect(after.getQueryData<{ pages: unknown[] }>([...queryKeys.libraryAlbums(), { sort: 'recent' }])?.pages).toHaveLength(1)
    expect(after.getQueryData([...queryKeys.search(), 'library', 'blue'])).toBeUndefined()
    expect(after.getQueryData(queryKeys.lyrics('t'))).toBeUndefined()
    expect(after.getQueryData(queryKeys.me())).toEqual(user)
    expect(after.getQueryState(queryKeys.me())?.dataUpdatedAt).toBe(0)
    expect(after.getQueryState(queryKeys.home())?.isInvalidated).toBe(true)
  })

  it('writes only dirty per-query entries without rewriting boot or untouched queries, and restores boot before entries', async () => {
    const { startPersisting } = await load()
    const before = new QueryClient()
    signedIn(before)
    const blue = album('blue-hour')
    const glass = album('glass-city')
    before.setQueryData(queryKeys.home(), home)
    before.setQueryData(queryKeys.album(blue.id), blue)
    startPersisting(before)
    before.setQueryData(queryKeys.home(), home)
    hide()
    await vi.waitFor(() => expect(storage.stores.get('entries')?.size).toBe(1))

    // Updating a single album writes only that one entry (never re-writing `boot` or `blue`).
    storage.counts.puts.clear()
    before.setQueryData(queryKeys.album(glass.id), glass)
    hide()
    await vi.waitFor(() => expect(storage.stores.get('entries')?.size).toBe(2))
    expect(storage.counts.puts.get('boot') ?? 0).toBe(0)
    expect(storage.counts.puts.get('entries')).toBe(1)

    // `restoreBeforeRender` reads ONLY the tiny `boot` store synchronously; `entries` wait for idle.
    vi.resetModules()
    storage.counts.gets.clear()
    storage.counts.getAlls.clear()
    const idleTasks: (() => void)[] = []
    vi.stubGlobal('requestIdleCallback', (cb: () => void) => {
      idleTasks.push(cb)
      return idleTasks.length
    })
    const after = new QueryClient()
    await (await load()).restoreBeforeRender(after, () => {})
    expect(after.getQueryData(queryKeys.home())).toEqual(home)
    expect(after.getQueryData(queryKeys.album(blue.id))).toBeUndefined()
    expect(storage.counts.getAlls.get('entries') ?? 0).toBe(0)

    // Running the scheduled idle task hydrates the per-query entries lazily.
    expect(idleTasks.length).toBe(1)
    idleTasks[0]!()
    await vi.waitFor(() => expect(after.getQueryData(queryKeys.album(blue.id))).toEqual(blue))
    expect(after.getQueryData(queryKeys.album(glass.id))).toEqual(glass)
  })

  it('caps oversized PlaylistDetail.items and drops legacy monolithic v1 store on upgrade', async () => {
    const legacy = new Map<string, { key: unknown; value: unknown }>([
      [JSON.stringify(`${location.origin}|current`), { key: `${location.origin}|current`, value: user.id }],
    ])
    storage = fakeIndexedDB(1, { queries: legacy })
    vi.stubGlobal('indexedDB', storage.indexedDB)

    const { MAX_PERSISTED_PLAYLIST_ITEMS, startPersisting } = await load()
    const client = new QueryClient()
    signedIn(client)
    const base = playlistDetail('00000000-0000-4000-8400-000000000001')!
    const huge: PlaylistDetail = {
      ...base,
      trackCount: 1000,
      items: Array.from({ length: 1000 }, (_, i) => ({ ...base.items[0]!, itemId: `item-${i}` })),
    }
    startPersisting(client)
    client.setQueryData(queryKeys.playlist(huge.id), huge)
    hide()
    await vi.waitFor(() => expect(storage.stores.get('entries')?.size).toBe(1))
    expect(storage.stores.has('queries')).toBe(false)

    vi.resetModules()
    const restored = new QueryClient()
    expect(await (await load()).restoreQueryCache(restored)).toBe(true)
    const loaded = restored.getQueryData<PlaylistDetail>(queryKeys.playlist(huge.id))
    expect(loaded?.items).toHaveLength(MAX_PERSISTED_PLAYLIST_ITEMS)
    expect(loaded?.trackCount).toBe(1000)
  })

  it('restores nothing from another build, or from more than a week ago', async () => {
    storage.bootSet(pointerKey, user.id)
    storage.bootSet(bootKey(user.id), { build: 'another build', savedAt: Date.now(), user, setup: null, queries: [] })
    expect(await (await load()).restoreQueryCache(new QueryClient())).toBe(false)

    const { MAX_AGE_MS, restoreQueryCache, startPersisting } = await load()
    const client = new QueryClient()
    signedIn(client)
    startPersisting(client)
    client.setQueryData(queryKeys.home(), home)
    hide()
    await vi.waitFor(() => expect(storage.bootGet(bootKey(user.id))).toMatchObject({ user }))
    const record = storage.bootGet(bootKey(user.id)) as { savedAt: number }
    record.savedAt = Date.now() - MAX_AGE_MS - 1
    expect(await restoreQueryCache(new QueryClient())).toBe(false)
  })

  it.each(['session first', 'storage first'])('keeps the old account’s pages out of a new session (%s)', async order => {
    const { startPersisting, restoreQueryCache } = await load()
    const { meQuery } = await import('@/auth/session')
    const { fakeServices } = await import('@/test/fake-services')
    const before = new QueryClient()
    signedIn(before)
    const stop = startPersisting(before)
    before.setQueryData(queryKeys.home(), home)
    const detail = album('blue-hour')
    before.setQueryData(queryKeys.album(detail.id), detail)
    hide()
    await vi.waitFor(() => expect(storage.stores.get('entries')?.size).toBe(1))
    stop()

    const after = new QueryClient()
    const next = users[1]!
    const { services } = fakeServices({ user: next })
    const check = () => after.fetchQuery(meQuery(services.api, after))
    if (order === 'session first') await check()
    await restoreQueryCache(after)
    if (order === 'storage first') {
      expect(after.getQueryData(queryKeys.home())).toEqual(home)
      await check()
    }
    expect(after.getQueryData(queryKeys.me())).toEqual(next)
    expect(after.getQueryData(queryKeys.home())).toBeUndefined()
    expect(after.getQueryData(queryKeys.album(detail.id))).toBeUndefined()
  })

  it('opens only the record of whoever used the browser last', async () => {
    const { startPersisting } = await load()
    const client = new QueryClient()
    signedIn(client)
    startPersisting(client)
    client.setQueryData(queryKeys.home(), home)
    hide()
    await vi.waitFor(() => expect(storage.bootGet(bootKey(user.id))).toBeDefined())
    storage.bootSet(pointerKey, users[1]!.id)
    vi.resetModules()
    const next = new QueryClient()
    expect(await (await load()).restoreQueryCache(next)).toBe(false)
    expect(next.getQueryData(queryKeys.home())).toBeUndefined()
  })

  it('deletes both boot and per-query entries when the server says the session is gone', async () => {
    const { startPersisting } = await load()
    const client = new QueryClient()
    signedIn(client)
    startPersisting(client)
    client.setQueryData(queryKeys.home(), home)
    client.setQueryData(queryKeys.album(album('blue-hour').id), album('blue-hour'))
    hide()
    await vi.waitFor(() => expect(storage.stores.get('entries')?.size).toBe(1))
    client.setQueryData(queryKeys.me(), null)
    await vi.waitFor(() => expect(storage.totalSize()).toBe(0))
  })

  it('deletes the record on sign-out and writes nothing after it', async () => {
    const { forgetPersistedCache, startPersisting } = await load()
    const client = new QueryClient()
    signedIn(client)
    startPersisting(client)
    client.setQueryData(queryKeys.home(), home)
    client.setQueryData(queryKeys.album(album('blue-hour').id), album('blue-hour'))
    hide()
    await vi.waitFor(() => expect(storage.stores.get('entries')?.size).toBe(1))
    await forgetPersistedCache(user.id)
    client.setQueryData(queryKeys.home(), { sections: [] })
    hide()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(storage.totalSize()).toBe(0)
  })

  it('re-enables IndexedDB persistence after an in-page sign-out or account deletion', async () => {
    const { forgetPersistedCache, startPersisting } = await load()
    const { setSignedInUser } = await import('@/auth/session')
    const client = new QueryClient()
    signedIn(client)
    startPersisting(client)
    client.setQueryData(queryKeys.home(), home)
    hide()
    await vi.waitFor(() => expect(storage.bootGet(bootKey(user.id))).toBeDefined())

    // Simulate offline logout / account deletion (no page reload): forget cache, then clear session.
    await forgetPersistedCache(user.id)
    setSignedInUser(client, null, 'unreachable')
    expect(storage.totalSize()).toBe(0)

    // Signing in as another account in the same tab persists its cache again.
    const nextUser = users[1]!
    setSignedInUser(client, nextUser)
    client.setQueryData(queryKeys.home(), home)
    hide()
    await vi.waitFor(() => expect(storage.bootGet(pointerKey)).toBe(nextUser.id))
    expect(storage.bootGet(bootKey(nextUser.id))).toBeDefined()

    // And the newly persisted cache restores cleanly on a later load.
    vi.resetModules()
    const reloaded = new QueryClient()
    expect(await (await load()).restoreQueryCache(reloaded)).toBe(true)
    expect(reloaded.getQueryData(queryKeys.me())).toEqual(nextUser)
    expect(reloaded.getQueryData(queryKeys.home())).toEqual(home)
  })

  it('re-enables persistence via resumePersisting even without an intermediate subscriber event', async () => {
    const { forgetPersistedCache, resumePersisting, startPersisting } = await load()
    const client = new QueryClient()
    signedIn(client)
    await forgetPersistedCache(user.id)
    client.setQueryData(queryKeys.me(), null)
    resumePersisting()
    startPersisting(client)
    signedIn(client, users[1]!)
    client.setQueryData(queryKeys.home(), home)
    hide()
    await vi.waitFor(() => expect(storage.bootGet(pointerKey)).toBe(users[1]!.id))
  })
})
