import { ApiError, type CallOptions, type FetchLike } from '../api/unvalidated.js'
import { parsePlexContainer, type PlexContainer } from './plex-metadata.js'

type Query = Record<string, string | number | boolean | undefined>
type Request = CallOptions & { method?: 'GET' | 'PUT' | 'POST' | 'DELETE' }
type Connection = { baseUrl: string; fetch: FetchLike; token: string; deviceId: string; onUnauthorized?: () => void }

export function plexHeaders(deviceId: string, token?: string) {
  return {
    'X-Plex-Product': 'Squirmy', 'X-Plex-Client-Identifier': deviceId, 'X-Plex-Version': '1.0',
    ...(token && { 'X-Plex-Token': token }),
  }
}

export async function plexRequest(fetch: FetchLike, url: string, headers: Record<string, string>, opts: Request = {}, unauthorized?: () => void) {
  let response
  try {
    response = await fetch(url, { headers, credentials: 'omit', redirect: 'error', method: opts.method ?? 'GET', signal: opts.signal })
  } catch {
    throw new ApiError(0, 'network_error', 'Couldn’t reach Plex.')
  }
  if (response.status === 401) {
    unauthorized?.()
    throw new ApiError(401, 'invalid_credentials', 'Plex didn’t accept this token. Sign in again or check the server address.')
  }
  if (response.status === 403) throw new ApiError(403, 'forbidden', 'This Plex account cannot do that.')
  if (!response.ok) throw new ApiError(response.status, response.status === 404 ? 'not_found' : 'plex_error', 'Plex could not complete this request.')
  return response.text().catch(() => { throw new ApiError(0, 'network_error', 'The connection to Plex was interrupted.') })
}

export function plexJson(body: string): unknown {
  try { return JSON.parse(body) } catch { throw new ApiError(502, 'invalid_response', 'Plex returned an unreadable response.') }
}

export function plexApi({ baseUrl, deviceId, token, fetch, onUnauthorized }: Connection) {
  const root = baseUrl.replace(/\/+$/, '')
  const headers = plexHeaders(deviceId, token)
  function endpoint(path: string, query: Query) {
    // Plex supplies relative artwork, lyrics and part keys. Keep tokens on this server and
    // under its reverse-proxy prefix, even when a metadata response includes a malformed key.
    if (!/^\/(?!\/)/.test(path) || /[?#\\\s]|(?:^|\/)\.{1,2}(?:\/|$)|%2e|%2f|%5c/i.test(path)) {
      throw new ApiError(502, 'invalid_path', 'Plex returned an invalid media path.')
    }
    const params = Object.entries(query).flatMap(([key, value]) => value === undefined ? []
      : [encodeURIComponent(key) + '=' + encodeURIComponent(value)]).join('&')
    return root + path + (params ? '?' + params : '')
  }
  return {
    // Only native media consumers that cannot set headers receive a signed URL.
    url: (path: string, query: Query = {}) => endpoint(path, { ...query, ...headers }),
    text: (path: string, opts?: Request) => plexRequest(fetch, endpoint(path, {}), { ...headers, Accept: '*/*' }, opts, onUnauthorized),
    async call(path: string, query: Query = {}, opts: Request = {}): Promise<PlexContainer> {
      const body = await plexRequest(fetch, endpoint(path, query), { ...headers, Accept: 'application/json' }, opts, onUnauthorized)
      if (!body.trim() || opts.method && opts.method !== 'GET' && !body.trimStart().startsWith('{')) return {}
      const obj = plexJson(body)
      const parsed = parsePlexContainer(obj && typeof obj === 'object' && 'MediaContainer' in obj ? obj.MediaContainer : undefined)
      if (!parsed) throw new ApiError(502, 'invalid_response', 'Plex returned invalid library data.')
      return parsed
    },
  }
}
export type PlexApi = ReturnType<typeof plexApi>
