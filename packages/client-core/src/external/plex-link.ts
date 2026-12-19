import { z } from 'zod'
import { ApiError, type AbortSignalLike, type FetchLike } from '../api/unvalidated.js'
import { plexHeaders, plexJson, plexRequest } from './plex-api.js'
import { loginPlex } from './plex.js'
import type { ExternalAuth } from './types.js'

const pin = z.object({ id: z.coerce.number().int().positive(), code: z.string().min(1), expiresIn: z.number().optional() })
const approval = z.object({ authToken: z.string().nullish(), expiresIn: z.number().optional() })
const user = z.object({ id: z.coerce.number().int().positive(), username: z.string().nullish(), title: z.string().nullish() })
const resources = z.array(z.object({
  name: z.string(), clientIdentifier: z.string(), provides: z.string(), accessToken: z.string().nullish(),
  owned: z.boolean().optional(), allowSync: z.boolean().optional(),
  connections: z.array(z.object({ uri: z.string(), local: z.boolean().optional(), relay: z.boolean().optional() })).optional(),
}).catch({ name: '', clientIdentifier: '', provides: '' }))

export type PlexServerChoice = { name: string; url: string; login(fetch: FetchLike): Promise<ExternalAuth> }

function parse<T>(schema: z.ZodType<T>, body: string): T {
  const parsed = schema.safeParse(plexJson(body))
  if (!parsed.success) throw new ApiError(502, 'invalid_response', 'Plex returned an invalid sign-in response.')
  return parsed.data
}

/** Only Plex sees the account token. Each connection keeps its server token in a closure
 * until the listener selects a server. Never send credentials to a typed or edited URL. */
export async function startPlexLink({ fetch, deviceId }: { fetch: FetchLike; deviceId: string }) {
  const request = (path: string, token?: string, signal?: AbortSignalLike) =>
    plexRequest(fetch, 'https://plex.tv/api/v2/' + path, { ...plexHeaders(deviceId, token), Accept: 'application/json' },
      { method: path === 'pins' ? 'POST' : 'GET', signal })
  const { code, id, expiresIn } = parse(pin, await request('pins'))
  const expiresAt = Date.now() + (expiresIn ?? 900) * 1000
  const expired = () => new ApiError(410, 'expired', 'This Plex code expired. Request a new code and try again.')
  async function poll(signal?: AbortSignalLike): Promise<PlexServerChoice[] | null> {
    if (Date.now() >= expiresAt) throw expired()
    const result = parse(approval, await request('pins/' + id, undefined, signal).catch(error => {
      if (error instanceof ApiError && error.status === 404) throw expired()
      throw error
    }))
    if (!result.authToken) {
      if (result.expiresIn != null && result.expiresIn <= 0) throw expired()
      return null
    }
    const [account, servers] = await Promise.all([
      request('user', result.authToken, signal).then(body => parse(user, body)),
      request('resources?includeHttps=1&includeRelay=1&includeIPv6=1', result.authToken, signal).then(body => parse(resources, body)),
    ])
    const choices: PlexServerChoice[] = []
    for (const server of servers) {
      const password = server.accessToken
      if (!password || !server.clientIdentifier || !server.provides.split(',').includes('server')) continue
      const priority = (c: { local?: boolean; relay?: boolean; uri: string }) =>
        (c.relay ? 4 : c.local ? 0 : 2) + (c.uri.startsWith('https:') ? 0 : 1)
      for (const connection of (server.connections ?? []).sort((a, b) => priority(a) - priority(b))) {
        // Only accept HTTP server roots. In particular, reject userinfo, queries,
        // fragments, network paths and ambiguous backslashes before displaying a choice.
        const url = connection.uri.replace(/\/+$/, '')
        if (!/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::\d{1,5})?(?:\/[\w-]+)*$/i.test(url)) continue
        if (choices.some(c => c.url === url)) continue
        choices.push({
          url, name: server.name,
          login: fetch => loginPlex({ baseUrl: url, fetch, password, deviceId }, {
            serverId: server.clientIdentifier, owned: server.owned === true, canDownload: server.allowSync,
            username: account.username || account.title || 'Plex', userId: String(account.id),
          }),
        })
      }
    }
    if (!choices.length) throw new ApiError(404, 'no_servers', 'No Plex Media Servers are available to this account.')
    return choices
  }
  return { code, poll }
}
