import { ApiError, createUnvalidatedApiClient, type ApiClient, type FetchLike } from '@squirmy/client-core/api-unvalidated'
import { API_PREFIX } from '@squirmy/contracts/runtime'
import type {
  AddPlaylistItemsRequest,
  AlbumPage,
  ArtistPage,
  JamCommandRequest,
  JamCommandResponse,
  JamJoinRequest,
  JamJoined,
  JamLibraryItemPage,
  JamMixDetail,
  JamMixPage,
  JamPlaylist,
  JamPlaylistDetail,
  JamPlaylistPage,
  JamSnapshot,
  LibraryItemsSort,
  LibraryPinKind,
  LibrarySort,
  LikeEntityType,
  MovePlaylistItemRequest,
  Ok,
  TrackPage,
} from '@squirmy/contracts'
import type { Services } from '@/api/services'

const prefix = API_PREFIX + '/jam'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function assertId(id: string): string {
  if (!UUID_RE.test(id)) throw new Error(`Invalid id: ${id}`)
  return id
}

function parseApiError(status: number, data: unknown): ApiError {
  if (data && typeof data === 'object' && 'error' in data) {
    const err = (data as { error?: unknown }).error
    if (err && typeof err === 'object') {
      const { code, message, details } = err as { code?: unknown; message?: unknown; details?: unknown }
      if (typeof code === 'string' && typeof message === 'string') {
        return new ApiError(status, code, message, details)
      }
    }
  }
  return new ApiError(status, 'request_failed', 'The server couldn’t complete the request.')
}

type JamResponses = {
  AlbumPage: AlbumPage
  ArtistPage: ArtistPage
  JamCommandResponse: JamCommandResponse
  JamJoined: JamJoined
  JamLibraryItemPage: JamLibraryItemPage
  JamMixDetail: JamMixDetail
  JamMixPage: JamMixPage
  JamPlaylist: JamPlaylist
  JamPlaylistDetail: JamPlaylistDetail
  JamPlaylistPage: JamPlaylistPage
  JamSnapshot: JamSnapshot
  Ok: Ok
  TrackPage: TrackPage
}
type JamSchemaKey = keyof JamResponses

let devSchemasPromise: Promise<typeof import('@squirmy/contracts')> | undefined
function loadDevSchemas() {
  devSchemasPromise ??= import('@/zod-config').then(() => import('@squirmy/contracts'))
  return devSchemasPromise
}

/** Even in a signed-in browser, a guest never sends account cookies, or the invite URL as a referrer.
 * Time out the body too: a phone can lose its connection after the headers arrive. */
async function guestFetch(path: string, guestToken: string | undefined, init: RequestInit, requests?: Set<AbortController>) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timeout = setTimeout(abort, 25_000)
  requests?.add(controller)
  init.signal?.addEventListener('abort', abort)
  try {
    if (init.signal?.aborted) abort()
    const response = await fetch(prefix + path, {
      ...init,
      credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
      headers: { ...init.headers, ...(guestToken && { 'X-Jam-Token': guestToken }) },
      signal: controller.signal,
    })
    const text = await response.text()
    return { ok: response.ok, status: response.status, statusText: response.statusText, text: async () => text }
  } catch {
    throw new ApiError(0, 'network_error', 'Can’t reach the server.')
  } finally {
    clearTimeout(timeout)
    requests?.delete(controller)
    init.signal?.removeEventListener('abort', abort)
  }
}

async function request<K extends JamSchemaKey>(
  path: string,
  schema: K,
  guestToken?: string,
  body?: unknown,
  signal?: AbortSignal,
  method = body ? 'POST' : 'GET',
): Promise<JamResponses[K]> {
  const response = await guestFetch(path, guestToken, {
    method,
    headers: { 'X-Squirmy-Request': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal,
  })
  const data: unknown = await response.text().then(JSON.parse).catch(() => null)
  if (!response.ok) throw parseApiError(response.status, data)
  if (import.meta.env.DEV) {
    const schemas = await loadDevSchemas()
    return schemas[schema].parse(data) as JamResponses[K]
  }
  return data as JamResponses[K]
}

type PageOptions = { cursor?: string; signal: AbortSignal }

/** These paths all stay under /jam. Even the host's own browser must never fall
 * through to /me/likes or the signed-in user's playlist routes. */
function libraryApi(token: string) {
  const page = <K extends JamSchemaKey>(name: string, schema: K, { cursor, signal }: PageOptions, sort?: LibraryItemsSort) => {
    const query = new URLSearchParams({ limit: name === 'tracks' || name === 'liked' ? '200' : '100' })
    if (cursor) query.set('cursor', cursor)
    if (sort) query.set('sort', sort)
    return request('/library/' + name + '?' + query.toString(), schema, token, undefined, signal)
  }
  const playlist = (id: string) => '/library/playlists/' + assertId(id)
  return {
    items: (options: PageOptions, sort: LibraryItemsSort) => page('items', 'JamLibraryItemPage', options, sort),
    albums: (options: PageOptions, sort: LibrarySort) => page('albums', 'AlbumPage', options, sort),
    artists: (options: PageOptions) => page('artists', 'ArtistPage', options),
    tracks: (options: PageOptions, sort: LibrarySort) => page('tracks', 'TrackPage', options, sort),
    liked: (options: PageOptions) => page('liked', 'TrackPage', options),
    playlists: (options: PageOptions) => page('playlists', 'JamPlaylistPage', options),
    mixes: (options: PageOptions) => page('mixes', 'JamMixPage', options),
    playlist: (id: string, signal: AbortSignal) => request(playlist(id), 'JamPlaylistDetail', token, undefined, signal),
    mix: (id: string, signal: AbortSignal) => request('/library/mixes/' + assertId(id), 'JamMixDetail', token, undefined, signal),
    edit: (signal: AbortSignal) => ({
      like: (type: LikeEntityType, id: string, liked: boolean) =>
        request('/library/likes/' + type + '/' + assertId(id), 'Ok', token, undefined, signal, liked ? 'PUT' : 'DELETE'),
      pin: (kind: LibraryPinKind, id: string, pinned: boolean) =>
        request('/library/pins/' + kind + '/' + assertId(id), 'Ok', token, undefined, signal, pinned ? 'PUT' : 'DELETE'),
      create: (name: string) => request('/library/playlists', 'JamPlaylist', token, { name }, signal),
      add: (id: string, tracks: AddPlaylistItemsRequest['tracks']) => request(playlist(id) + '/items', 'Ok', token, { tracks }, signal),
      move: (id: string, move: MovePlaylistItemRequest) => request(playlist(id) + '/items/move', 'Ok', token, move, signal),
      remove: (id: string, itemId: string) =>
        request(playlist(id) + '/items/' + assertId(itemId), 'Ok', token, undefined, signal, 'DELETE'),
    }),
  }
}

export type LibraryEditor = ReturnType<ReturnType<typeof libraryApi>['edit']>

export type Exit = 'ended' | 'removed' | 'expired' | 'full' | 'left'

export function exitReason(error: unknown): Exit | null {
  if (!(error instanceof ApiError)) return null
  if (error.code === 'jam_removed') return 'removed'
  if (error.code === 'jam_expired') return 'expired'
  if (error.code === 'jam_full') return 'full'
  if (error.code === 'jam_ended' || error.code === 'jam_not_found' || error.status === 404) return 'ended'
  return null
}

function savedToken(token: string, value?: string | null) {
  const key = 'squirmy.jam.' + token
  try {
    if (value === undefined) return sessionStorage.getItem(key) ?? undefined
    if (value === null) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, value)
  } catch {
    // A private window without storage can still join and control the session.
  }
}

export async function join(token: string, signal: AbortSignal) {
  const body: JamJoinRequest = { token, guestToken: savedToken(token) }
  try {
    const joined = await request('/join', 'JamJoined', undefined, body, signal)
    if (!signal.aborted) savedToken(token, joined.guestToken)
    return joined
  } catch (error) {
    const reason = exitReason(error)
    // Retain a revoked credential so reloading the same link still reports removal,
    // but clear expired or ended tokens so reloading cannot loop on a dead credential.
    if (reason && reason !== 'removed') savedToken(token, null)
    throw error
  }
}

function createGuestApiClient(fetch: FetchLike, unsupported: () => never): ApiClient {
  const options = { baseUrl: '', xhr: unsupported, fetch }
  const base = createUnvalidatedApiClient(options)
  if (!import.meta.env.DEV) return base
  let validatedPromise: Promise<ApiClient> | undefined
  const loadValidated = () => {
    validatedPromise ??= import('@/zod-config')
      .then(() => import('@squirmy/client-core'))
      .then(({ createApiClient }) => createApiClient({ ...options, validate: true }))
    return validatedPromise
  }
  const wrap = <T extends Record<string, (...args: never[]) => unknown>>(
    group: 'catalog' | 'search',
    target: T,
  ): T => new Proxy(target, {
    get(obj, prop, receiver) {
      const original = Reflect.get(obj, prop, receiver)
      if (typeof original !== 'function' || typeof prop !== 'string') return original
      return (...args: unknown[]) => loadValidated().then(client => {
        const fn = (client[group] as Record<string, (...params: unknown[]) => unknown>)[prop]
        return fn(...args)
      })
    },
  })
  return {
    ...base,
    catalog: wrap('catalog', base.catalog),
    search: wrap('search', base.search),
  }
}

export function guestApi(token: string, guestToken: string) {
  const catalog = new Set<AbortController>()
  const unsupported = (): never => { throw new Error('Unavailable to a remote') }
  // The usual search, catalog and lyrics hooks, confined to the guest routes. A separate
  // query cache keeps even a signed-in visitor's album pages and likes out of this view.
  const services: Services = {
    api: createGuestApiClient((url, { method, headers, body, signal }) => {
      const path = url.slice(API_PREFIX.length)
      const route = path.split('?')[0]
      if (method === 'POST' ? route !== '/tracks/summaries' :
        method !== 'GET' || !/^\/(search|artists\/[\w-]+(\/releases)?|albums\/[\w-]+|tracks\/[\w-]+(\/lyrics)?)$/.test(route)) unsupported()
      return guestFetch(path, guestToken, { method, headers, body, signal: signal as AbortSignal | undefined }, catalog)
    }, unsupported),
    createSocket: unsupported,
  }
  return {
    services,
    library: libraryApi(guestToken),
    cancelCatalog: () => { for (const request of catalog) request.abort() },
    session: (signal: AbortSignal, since: JamSnapshot, immediate: boolean) => {
      const query = new URLSearchParams()
      if (!immediate) query.set('version', String(since.version))
      query.set('queueVersion', String(since.queueVersion))
      if (since.libraryVersion !== undefined) query.set('libraryVersion', String(since.libraryVersion))
      return request('/session?' + query.toString(), 'JamSnapshot', guestToken, undefined, signal)
    },
    command: (body: JamCommandRequest, signal: AbortSignal) => request('/command', 'JamCommandResponse', guestToken, body, signal),
    rename: (name: string, signal: AbortSignal) => request('/name', 'Ok', guestToken, { name }, signal),
    forget: () => savedToken(token, null),
    leave: async () => {
      await request('/leave', 'Ok', guestToken, {})
      savedToken(token, null)
    },
  }
}
