import '@/zod-config'
import { ApiError, createApiClient } from '@squirmy/client-core'
import { API_PREFIX } from '@squirmy/contracts/runtime'
import { AlbumPage, ApiErrorBody, ArtistPage, Id, JamCommandResponse, JamJoined, JamLibraryItemPage, JamMixDetail, JamMixPage, JamPlaylist, JamPlaylistDetail, JamPlaylistPage, JamSnapshot, Ok, TrackPage, type AddPlaylistItemsRequest, type JamCommandRequest, type JamJoinRequest, type LibraryItemsSort, type LibraryPinKind, type LibrarySort, type LikeEntityType, type MovePlaylistItemRequest } from '@squirmy/contracts'
import type { z } from 'zod'
import type { Services } from '@/api/services'

const prefix = API_PREFIX + '/jam'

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

async function request<T>(path: string, schema: z.ZodType<T>, guestToken?: string, body?: unknown, signal?: AbortSignal, method = body ? 'POST' : 'GET'): Promise<T> {
  const response = await guestFetch(path, guestToken, {
    method,
    headers: { 'X-Squirmy-Request': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal,
  })
  const data: unknown = await response.text().then(JSON.parse).catch(() => null)
  if (!response.ok) {
    const parsed = ApiErrorBody.safeParse(data)
    if (parsed.success) throw new ApiError(response.status, parsed.data.error.code, parsed.data.error.message)
    throw new ApiError(response.status, 'request_failed', 'The server couldn’t complete the request.')
  }
  return schema.parse(data)
}

type PageOptions = { cursor?: string; signal: AbortSignal }

/** These paths all stay under /jam. Even the host's own browser must never fall
 * through to /me/likes or the signed-in user's playlist routes. */
function libraryApi(token: string) {
  const page = <T>(name: string, schema: z.ZodType<T>, { cursor, signal }: PageOptions, sort?: LibraryItemsSort) => {
    const query = new URLSearchParams({ limit: name === 'tracks' || name === 'liked' ? '200' : '100' })
    if (cursor) query.set('cursor', cursor)
    if (sort) query.set('sort', sort)
    return request('/library/' + name + '?' + query.toString(), schema, token, undefined, signal)
  }
  const playlist = (id: string) => '/library/playlists/' + Id.parse(id)
  return {
    items: (options: PageOptions, sort: LibraryItemsSort) => page('items', JamLibraryItemPage, options, sort),
    albums: (options: PageOptions, sort: LibrarySort) => page('albums', AlbumPage, options, sort),
    artists: (options: PageOptions) => page('artists', ArtistPage, options),
    tracks: (options: PageOptions, sort: LibrarySort) => page('tracks', TrackPage, options, sort),
    liked: (options: PageOptions) => page('liked', TrackPage, options),
    playlists: (options: PageOptions) => page('playlists', JamPlaylistPage, options),
    mixes: (options: PageOptions) => page('mixes', JamMixPage, options),
    playlist: (id: string, signal: AbortSignal) => request(playlist(id), JamPlaylistDetail, token, undefined, signal),
    mix: (id: string, signal: AbortSignal) => request('/library/mixes/' + Id.parse(id), JamMixDetail, token, undefined, signal),
    edit: (signal: AbortSignal) => ({
      like: (type: LikeEntityType, id: string, liked: boolean) =>
        request('/library/likes/' + type + '/' + Id.parse(id), Ok, token, undefined, signal, liked ? 'PUT' : 'DELETE'),
      pin: (kind: LibraryPinKind, id: string, pinned: boolean) =>
        request('/library/pins/' + kind + '/' + Id.parse(id), Ok, token, undefined, signal, pinned ? 'PUT' : 'DELETE'),
      create: (name: string) => request('/library/playlists', JamPlaylist, token, { name }, signal),
      add: (id: string, tracks: AddPlaylistItemsRequest['tracks']) => request(playlist(id) + '/items', Ok, token, { tracks }, signal),
      move: (id: string, move: MovePlaylistItemRequest) => request(playlist(id) + '/items/move', Ok, token, move, signal),
      remove: (id: string, itemId: string) =>
        request(playlist(id) + '/items/' + Id.parse(itemId), Ok, token, undefined, signal, 'DELETE'),
    }),
  }
}

export type LibraryEditor = ReturnType<ReturnType<typeof libraryApi>['edit']>

export type Exit = 'ended' | 'removed' | 'expired' | 'left'

export function exitReason(error: unknown): Exit | null {
  if (!(error instanceof ApiError)) return null
  if (error.code === 'jam_removed') return 'removed'
  if (error.code === 'jam_expired') return 'expired'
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
  const joined = await request('/join', JamJoined, undefined, body, signal)
  if (!signal.aborted) savedToken(token, joined.guestToken)
  return joined
}

export function guestApi(token: string, guestToken: string) {
  const catalog = new Set<AbortController>()
  const unsupported = (): never => { throw new Error('Unavailable to a remote') }
  // The usual search, catalog and lyrics hooks, confined to the guest routes. A separate
  // query cache keeps even a signed-in visitor's album pages and likes out of this view.
  const services: Services = {
    api: createApiClient({
      baseUrl: '', validate: import.meta.env.DEV, xhr: unsupported,
      fetch: (url, { method, headers, body, signal }) => {
        const path = url.slice(API_PREFIX.length)
        const route = path.split('?')[0]
        if (method === 'POST' ? route !== '/tracks/summaries' :
          method !== 'GET' || !/^\/(search|artists\/[\w-]+(\/releases)?|albums\/[\w-]+|tracks\/[\w-]+(\/lyrics|\/sonic)?)$/.test(route)) unsupported()
        return guestFetch(path, guestToken, { method, headers, body, signal: signal as AbortSignal | undefined }, catalog)
      },
    }),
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
      return request('/session?' + query.toString(), JamSnapshot, guestToken, undefined, signal)
    },
    command: (body: JamCommandRequest, signal: AbortSignal) => request('/command', JamCommandResponse, guestToken, body, signal),
    rename: (name: string, signal: AbortSignal) => request('/name', Ok, guestToken, { name }, signal),
    leave: async () => {
      await request('/leave', Ok, guestToken, {})
      savedToken(token, null)
    },
  }
}
