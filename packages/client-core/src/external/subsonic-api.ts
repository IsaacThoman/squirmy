import { md5 } from '@noble/hashes/legacy.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { z } from 'zod'
import { ApiError, type CallOptions, type FetchLike } from '../api/unvalidated.js'
import type { ExternalAuth, ExternalLogin, ExternalOptions } from './types.js'

type Parameter = string | number | boolean
export type SubsonicParams = Record<string, Parameter | Parameter[] | null | undefined>
const remoteId = z.union([z.string().min(1), z.number().int()]).transform(String)
const response = z.object({
  'subsonic-response': z.looseObject({
    status: z.enum(['ok', 'failed']),
    error: z.object({ code: z.coerce.number() }).optional(),
    version: z.string().optional(), type: z.string().optional(), serverVersion: z.string().optional(),
  }),
})

function encode(params: SubsonicParams): string {
  const pairs: string[] = []
  for (const [key, value] of Object.entries(params)) {
    if (value == null) continue
    for (const part of Array.isArray(value) ? value : [value]) pairs.push(`${key}=${encodeURIComponent(String(part))}`)
  }
  return pairs.join('&')
}

function protocolError(code: number) {
  switch (code) {
    case 20: return new ApiError(400, 'client_version', 'This server needs a newer Subsonic client.')
    case 30: return new ApiError(400, 'server_version', 'This server needs a newer version of Subsonic.')
    case 40: case 44: return new ApiError(401, 'invalid_credentials', 'Check your Subsonic username and password or API key.')
    case 41: case 42: case 43: return new ApiError(400, 'unsupported_auth', 'This server does not support this sign-in method.')
    case 50: return new ApiError(403, 'forbidden', 'Your account cannot do that on this server.')
    case 70: return new ApiError(404, 'not_found', 'That item was not found on this server.')
    default: return new ApiError(400, 'subsonic_error', `The server could not complete the request (Subsonic ${code}).`)
  }
}

const invalidResponse = () => new ApiError(502, 'invalid_response', 'The server did not return a valid Subsonic response.')

export type SubsonicParser<T> = { safeParse(data: unknown): { success: true; data: T } | { success: false } }

export function read<T>(schema: SubsonicParser<T>, data: unknown): T {
  const result = schema.safeParse(data)
  if (!result.success) throw invalidResponse()
  return result.data
}

type Connection = Pick<ExternalOptions, 'baseUrl' | 'fetch' | 'randomUUID' | 'onUnauthorized'> & ExternalAuth

export function subsonicApi({ baseUrl, account, token, randomUUID, fetch, onUnauthorized }: Connection) {
  const base = baseUrl.replace(/\/+$/, '').replace(/\/rest$/i, '') + '/rest/'
  const supports = (name: string) => account.extensions?.includes(name) === true
  const endpoint = (method: string) => base + method + '.view'
  const auth = (): SubsonicParams => {
    if (token.startsWith('key:')) return { apiKey: token.slice(4) }
    // Subsonic 1.13 token auth hashes the UTF-8 password with a fresh salt on every request.
    const s = randomUUID().replaceAll('-', '')
    return { u: account.username, s, t: bytesToHex(md5(utf8ToBytes(token.slice(4) + s))) }
  }
  const params = (query: SubsonicParams) => encode({
    v: account.extensions?.find(value => value.startsWith('version:'))?.slice(8) ?? '1.16.1',
    c: 'Squirmy', f: 'json', ...auth(), ...query,
  })
  const url = (method: string, query: SubsonicParams) => endpoint(method) + '?' + params(query)

  async function call(method: string, query: SubsonicParams = {}, options: CallOptions & { json?: object } = {}) {
    // A form keeps tokens and large playlist edits out of URLs. getTranscodeDecision
    // has a JSON body and requires authentication and media parameters in the URL.
    const form = !options.json && supports('formPost')
    const init: Parameters<FetchLike>[1] = { method: 'GET', credentials: 'omit', redirect: 'error', headers: { Accept: 'application/json' }, signal: options.signal }
    if (form || options.json) {
      init.method = 'POST'
      init.headers['Content-Type'] = form ? 'application/x-www-form-urlencoded' : 'application/json'
      init.body = form ? params(query) : JSON.stringify(options.json)
    }
    let status: number
    let body: string
    try {
      const result = await fetch(form ? endpoint(method) : url(method, query), init)
      status = result.status
      body = await result.text()
    } catch {
      // Platform network errors sometimes include the full request URL.
      throw new ApiError(0, 'network_error', 'Couldn’t reach the music server.')
    }
    if (status === 401) {
      onUnauthorized?.()
      throw protocolError(40)
    }
    if (status < 200 || status >= 300) throw new ApiError(status, 'http_error', `The music server returned HTTP ${status}.`)
    let parsed: unknown
    try { parsed = JSON.parse(body) } catch { throw invalidResponse() }
    const envelope = read(response, parsed)['subsonic-response']
    if (envelope.status === 'failed') {
      const error = protocolError(envelope.error?.code ?? 0)
      if (error.status === 401) onUnauthorized?.()
      throw error
    }
    return envelope
  }

  return { call, url, supports, folder: { musicFolderId: account.libraryId } }
}

export type SubsonicApi = ReturnType<typeof subsonicApi>

/** Auxiliary metadata can be missing on older implementations. Authorization failures must propagate. */
export function optional(error: unknown): undefined {
  if (!(error instanceof ApiError) || error.status === 401) throw error
  return undefined
}

export async function loginSubsonic(input: ExternalLogin): Promise<ExternalAuth> {
  const extensions: string[] = []
  const auth: ExternalAuth = {
    token: (input.apiKey ? 'key:' : 'pwd:') + input.password,
    account: {
      kind: 'subsonic', username: input.username.trim(), userId: '', serverName: 'Subsonic', version: '',
      canDownload: true, deviceId: input.deviceId, extensions,
    },
  }
  const { account } = auth
  const { call } = subsonicApi({ ...input, ...auth })
  const ping = await call('ping').catch(async (error: unknown) => {
    if (!(error instanceof ApiError) || error.code !== 'server_version') throw error
    extensions.push('version:1.13.0')
    return call('ping')
  })
  account.serverName = ping.type || 'Subsonic'
  account.version = ping.serverVersion ?? ping.version ?? ''
  if (input.apiKey) {
    account.username = read(z.object({ username: z.string().min(1) }), (await call('tokenInfo')).tokenInfo).username
  }
  const [features, folders, user] = await Promise.all([
    call('getOpenSubsonicExtensions').catch(optional), call('getMusicFolders').catch(optional),
    call('getUser', { username: account.username }).catch(optional),
  ])
  const supported = z.array(z.object({ name: z.string(), versions: z.array(z.number()).nullish() })).safeParse(features?.openSubsonicExtensions)
  for (const feature of supported.data ?? []) {
    extensions.push(feature.name, ...(feature.versions ?? []).map(v => `${feature.name}:${v}`))
  }
  const libraries = z.object({ musicFolder: z.array(z.object({ id: remoteId, name: z.string() })) }).safeParse(folders?.musicFolders)
  account.libraries = libraries.data?.musicFolder ?? []
  const profile = z.object({ username: z.string().optional(), downloadRole: z.boolean().optional() }).safeParse(user?.user).data
  account.canDownload = profile?.downloadRole !== false
  account.username = profile?.username || account.username
  account.userId = account.username
  return auth
}
