/**
 * The server's side of the provider protocol (docs/provider-protocol.md). Every call has a
 * timeout, sends the provider's secret as a bearer token, follows redirects only within the
 * provider's own origin, reads at most a few megabytes, and validates the answer with its
 * contract schema. Anything else is a `ProviderCallError`, which callers turn into a job
 * failure or a provider's `last_error`; nothing a provider sends can throw anything else.
 */
import {
  PROVIDER_LISTING_EXPIRED, PROVIDER_NOT_CONFIGURED, ProviderAcquireResponse, ProviderCapabilities, ProviderHoldingsResponse, ProviderJobStatus, ProviderResolveResponse,
  ProviderSettingsRejection, ProviderSettingsResponse,
  type ProviderAcquireRequest, type ProviderHoldingsRequest, type ProviderResolveRequest, type ProviderSettingValues,
} from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import type { z } from 'zod'
import { db } from '../../database/client.js'
import { acquisitionProviders, rateLimits } from '../../database/schema.js'
import { AppError } from '../../lib/errors.js'
import { userAgent } from '../../lib/http.js'
import { movedEndpoint } from './managed.js'
import { getInstanceId } from './server-settings.js'
import { ProviderSettingsRejected, storedSettings } from './settings.js'

/** Headers propagated between chained Squirmy instances to detect cycles and bound passthrough depth. */
export const ORIGIN_CHAIN_HEADER = 'x-squirmy-origin-chain'
export const MAX_HOPS_HEADER = 'x-squirmy-max-hops'

export type ProviderTrace = { origins: string[]; remainingHops?: number }

/**
 * A provider could not be reached or answered something unusable. `busy`: it refused for
 * now (HTTP 429, or 503 with `Retry-After`): it is up and says to come back later, which
 * is neither a miss nor a failure it answers for.
 */
export class ProviderCallError extends AppError {
  constructor(message: string, readonly busy = false, readonly retryAfterSeconds: number | null = null) {
    super(502, 'provider_unavailable', message)
    this.name = 'ProviderCallError'
  }
}

/** Nothing answered at the address, or it refused the secret: a managed provider may have moved. */
class ProviderUnreachable extends ProviderCallError {}

/** The provider answered 503 `not_configured`: it restarted and wants its settings again. */
class ProviderNotConfigured extends ProviderCallError {
  constructor() {
    super('The provider is not configured')
  }
}

/** The provider answered 409 `listing_expired`: the cursor of a `/holdings` listing cannot be continued. */
export class ProviderListingExpired extends ProviderCallError {
  constructor() {
    super('The provider can no longer continue this listing')
  }
}

/**
 * Wording that says a refusal is temporary: the protocol's busy wording ("Provider is
 * busy", sent before `reason` existed) and the usual ways of saying a source is rate
 * limiting. A provider passing on its source's rate limit as a failed job is busy, not
 * missing the track.
 */
const busyWording = /^provider is busy\b|\brate[- ]?limit|\btoo many requests\b/i

/** Whether a provider's refusal or failure is a busy one: `reason: "busy"`, or busy wording. */
export function saysBusy(answer: { reason?: string | null; error?: string | null }): boolean {
  return answer.reason === 'busy' || busyWording.test(answer.error?.trim() ?? '')
}

/**
 * How long to wait before asking a busy provider again: `firstSeconds` doubling with each
 * attempt up to `maxSeconds`, or longer when the provider said how long (`Retry-After`, up
 * to five minutes).
 */
export function busyWaitSeconds(attempt: number, retryAfterSeconds: number | null, options: { firstSeconds?: number; maxSeconds?: number } = {}): number {
  const { firstSeconds = 5, maxSeconds = 60 } = options
  const backoff = Math.min(maxSeconds, firstSeconds * 2 ** attempt)
  return Math.max(backoff, Math.min(300, retryAfterSeconds ?? 0))
}

/** `Retry-After` in seconds: a number, or an HTTP date. Null when absent or unreadable. */
function retryAfter(response: Response): number | null {
  const value = response.headers.get('retry-after')?.trim()
  if (!value) return null
  if (/^\d+$/.test(value)) return Number(value)
  const at = Date.parse(value)
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - Date.now()) / 1000))
}

/**
 * Where to reach a provider and how to sign in to it. With the provider's `id`, a call can
 * recover from the two things that happen to a provider behind the server's back: it lost
 * its settings in a restart, or (a managed one) the desktop app moved it.
 */
export type ProviderEndpoint = { baseUrl: string; secret: string; id?: string }

const maxBodyBytes = 4 * 1024 * 1024
const maxRedirects = 3
const timeouts = { capabilities: 10_000, resolve: 15_000, acquire: 15_000, status: 10_000, settings: 30_000, holdings: 60_000, artwork: 30_000 }

/** Overrides the per-call timeouts (milliseconds) in tests. */
export function configureProviderTimeouts(options: Partial<typeof timeouts>) {
  Object.assign(timeouts, options)
}

/** Joins a provider-relative path onto the base URL, keeping any path the base has. */
function urlFor(baseUrl: string, path: string): URL {
  const base = new URL(baseUrl)
  base.pathname = `${base.pathname.replace(/\/+$/, '')}${path}`
  return base
}

async function readLimited(response: Response): Promise<string> {
  if (!response.body) return ''
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.byteLength
    if (bytes > maxBodyBytes) throw new ProviderCallError(`The response is larger than ${maxBodyBytes} bytes`)
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function traceHeaders(trace?: ProviderTrace): Promise<Record<string, string>> {
  const origins = trace?.origins?.length ? trace.origins : [await getInstanceId().catch(() => '')].filter(Boolean)
  return {
    ...(origins.length ? { [ORIGIN_CHAIN_HEADER]: origins.join(',') } : {}),
    ...(trace?.remainingHops === undefined ? {} : { [MAX_HOPS_HEADER]: String(trace.remainingHops) }),
  }
}

type CallOptions = { method: 'GET' | 'POST' | 'PUT'; body?: unknown; timeoutMs: number; trace?: ProviderTrace }

/** One request to a provider, as the file comment describes. */
async function callOnce<Schema extends z.ZodType>(endpoint: ProviderEndpoint, path: string, schema: Schema, options: CallOptions): Promise<z.infer<Schema>> {
  let url = urlFor(endpoint.baseUrl, path)
  const origin = url.origin
  const signal = AbortSignal.timeout(options.timeoutMs)
  const extra = await traceHeaders(options.trace)
  try {
    for (let hop = 0; ; hop += 1) {
      const response = await fetch(url, {
        method: options.method,
        redirect: 'manual',
        signal,
        headers: {
          authorization: `Bearer ${endpoint.secret}`,
          accept: 'application/json',
          'user-agent': userAgent(),
          ...extra,
          ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      })
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel()
        const location = response.headers.get('location')
        const next = location ? new URL(location, url) : null
        if (!next || next.origin !== origin) throw new ProviderCallError('The provider redirected to another host')
        if (hop >= maxRedirects) throw new ProviderCallError('The provider redirected too many times')
        url = next
        continue
      }
      const text = await readLimited(response)
      if (response.status === 401 || response.status === 403) throw new ProviderUnreachable('The provider refused the shared secret')
      if (response.status === 503 && errorOf(text) === PROVIDER_NOT_CONFIGURED) throw new ProviderNotConfigured()
      if (response.status === 409 && errorOf(text) === PROVIDER_LISTING_EXPIRED) throw new ProviderListingExpired()
      if (response.status === 422 && path === '/settings') {
        const rejection = ProviderSettingsRejection.safeParse(parseJson(text))
        if (rejection.success) throw new ProviderSettingsRejected(rejection.data.error.slice(0, 300), rejection.data.fields)
      }
      if (!response.ok) {
        const wait = retryAfter(response)
        // A bare 503 is often a proxy in front of a provider that is down: that is an outage.
        const busy = response.status === 429 || (response.status === 503 && wait !== null)
        throw new ProviderCallError(`HTTP ${response.status} from ${path}: ${text.slice(0, 200)}`, busy, wait)
      }
      let json: unknown
      try {
        json = JSON.parse(text)
      } catch {
        throw new ProviderCallError(`${path} did not answer with JSON`)
      }
      const parsed = schema.safeParse(json)
      if (!parsed.success) throw new ProviderCallError(`${path} answered with an unexpected shape: ${parsed.error.issues[0]?.message ?? 'invalid'}`)
      return parsed.data
    }
  } catch (error) {
    if (error instanceof AppError) throw error
    if (signal.aborted) throw new ProviderCallError(`${path} did not answer within ${options.timeoutMs / 1000} seconds`)
    throw new ProviderUnreachable(`Could not reach the provider: ${(error as Error).message}`)
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** The `error` of a provider's JSON error body, when it is a string. */
function errorOf(text: string): string | null {
  const body = parseJson(text) as { error?: unknown } | null
  return typeof body?.error === 'string' ? body.error : null
}

/**
 * `PUT /settings`: gives the provider every value, replacing what it held. Throws
 * `ProviderSettingsRejected` (422, with the per-field messages) when it does not accept them.
 */
export async function putSettings(endpoint: ProviderEndpoint, values: ProviderSettingValues): Promise<void> {
  await callOnce(endpoint, '/settings', ProviderSettingsResponse, { method: 'PUT', body: { values }, timeoutMs: timeouts.settings })
}

/**
 * Sends a provider the settings stored for it. False when none are stored. Throws
 * `ProviderSettingsRejected` when the provider no longer accepts them (the folder is gone,
 * say), and `ProviderCallError` when it cannot be reached.
 */
export async function pushStoredSettings(endpoint: ProviderEndpoint & { id: string }): Promise<boolean> {
  const [row] = await db.select({ settings: acquisitionProviders.settings, settingsSecretEncrypted: acquisitionProviders.settingsSecretEncrypted })
    .from(acquisitionProviders).where(eq(acquisitionProviders.id, endpoint.id))
  const values = row ? storedSettings(row) : null
  if (!values) return false
  await putSettings(endpoint, values)
  return true
}

/**
 * A provider that says it is not configured gets its settings and the call once more. When
 * that does not help (nothing is stored, or it rejects what is), the call fails as `busy`:
 * the provider is up and may be fine after the admin looks at it, so no track is counted as
 * missing and no failing streak starts. The reason is kept as the provider's `last_error`.
 */
async function callConfigured<Schema extends z.ZodType>(endpoint: ProviderEndpoint, path: string, schema: Schema, options: CallOptions): Promise<z.infer<Schema>> {
  try {
    return await callOnce(endpoint, path, schema, options)
  } catch (error) {
    if (!(error instanceof ProviderNotConfigured)) throw error
  }
  const { id } = endpoint
  let reason = 'The provider is waiting for its settings'
  try {
    if (id && await pushStoredSettings({ ...endpoint, id })) return await callOnce(endpoint, path, schema, options)
  } catch (error) {
    if (error instanceof ProviderSettingsRejected) reason = `The provider did not accept its settings: ${error.message}`
    else if (!(error instanceof ProviderNotConfigured)) throw error
  }
  if (id) await db.update(acquisitionProviders).set({ lastError: reason.slice(0, 500), updatedAt: new Date() }).where(eq(acquisitionProviders.id, id))
  throw new ProviderCallError(reason, true)
}

/**
 * A call with both recoveries: settings sent again to a provider that lost them, and a
 * managed provider looked up again at the desktop app when it is not where it was.
 */
async function call<Schema extends z.ZodType>(endpoint: ProviderEndpoint, path: string, schema: Schema, options: CallOptions): Promise<z.infer<Schema>> {
  try {
    return await callConfigured(endpoint, path, schema, options)
  } catch (error) {
    if (!(error instanceof ProviderUnreachable) || !endpoint.id) throw error
    const moved = await movedEndpoint(endpoint.id, endpoint)
    if (!moved) throw error
    return callConfigured({ ...moved, id: endpoint.id }, path, schema, options)
  }
}

/** `GET /capabilities`. */
export function fetchCapabilities(endpoint: ProviderEndpoint, trace?: ProviderTrace): Promise<ProviderCapabilities> {
  return call(endpoint, '/capabilities', ProviderCapabilities, { method: 'GET', timeoutMs: timeouts.capabilities, trace })
}

/** `POST /resolve` with up to 100 items. */
export async function resolveItems(endpoint: ProviderEndpoint & { id: string }, request: ProviderResolveRequest, timeoutMs = timeouts.resolve, trace?: ProviderTrace): Promise<ProviderResolveResponse> {
  const key = `acquisition:resolve:${endpoint.id}`
  // Another worker may have received Retry-After. Let callers requeue and free their job slot.
  const [cooldown] = await db.select({
    seconds: sql<number>`ceil(extract(epoch from ${rateLimits.nextAt} - now()))::int`,
  }).from(rateLimits).where(eq(rateLimits.key, key))
  if (cooldown && cooldown.seconds > 0) throw new ProviderCallError('The provider asked to wait before resolving again', true, cooldown.seconds)
  try {
    return await call(endpoint, '/resolve', ProviderResolveResponse, { method: 'POST', body: request, timeoutMs, trace })
  } catch (error) {
    if (error instanceof ProviderCallError && error.busy) {
      const seconds = busyWaitSeconds(0, error.retryAfterSeconds)
      await db.insert(rateLimits).values({ key, nextAt: sql`now() + ${seconds} * interval '1 second'` })
        .onConflictDoUpdate({ target: rateLimits.key, set: { nextAt: sql`greatest(${rateLimits.nextAt}, excluded.next_at)` } })
    }
    throw error
  }
}

/** `POST /acquire`. */
export function acquire(endpoint: ProviderEndpoint, request: ProviderAcquireRequest, trace?: ProviderTrace): Promise<ProviderAcquireResponse> {
  return call(endpoint, '/acquire', ProviderAcquireResponse, { method: 'POST', body: request, timeoutMs: timeouts.acquire, trace })
}

/** `GET /jobs/{providerJobId}`. */
export function jobStatus(endpoint: ProviderEndpoint, providerJobId: string, trace?: ProviderTrace): Promise<ProviderJobStatus> {
  return call(endpoint, `/jobs/${encodeURIComponent(providerJobId)}`, ProviderJobStatus, { method: 'GET', timeoutMs: timeouts.status, trace })
}

/**
 * `POST /holdings`: one page of what the provider holds. Throws `ProviderListingExpired`
 * when the cursor can no longer be continued, and a busy `ProviderCallError` while the
 * provider cannot say what it holds (its storage is away): neither says anything is gone.
 */
export function listHoldings(endpoint: ProviderEndpoint & { id: string }, request: ProviderHoldingsRequest): Promise<ProviderHoldingsResponse> {
  return call(endpoint, '/holdings', ProviderHoldingsResponse, { method: 'POST', body: request, timeoutMs: timeouts.holdings })
}

const maxArtworkBytes = 20 * 1024 * 1024

/**
 * `GET /holdings/artwork/{id}`: the bytes of a cover the provider listed, or null when it
 * has none under that id. Held to the same rules as every call: a timeout, the bearer
 * secret, redirects only within the provider's origin, and a size limit.
 */
export async function fetchHoldingArtwork(endpoint: ProviderEndpoint, artworkId: string): Promise<Uint8Array | null> {
  const route = `/holdings/artwork/${encodeURIComponent(artworkId)}`
  let url = urlFor(endpoint.baseUrl, route)
  const origin = url.origin
  const signal = AbortSignal.timeout(timeouts.artwork)
  try {
    for (let hop = 0; ; hop += 1) {
      const response = await fetch(url, { redirect: 'manual', signal, headers: { authorization: `Bearer ${endpoint.secret}`, 'user-agent': userAgent() } })
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel()
        const location = response.headers.get('location')
        const next = location ? new URL(location, url) : null
        if (!next || next.origin !== origin) throw new ProviderCallError('The provider redirected to another host')
        if (hop >= maxRedirects) throw new ProviderCallError('The provider redirected too many times')
        url = next
        continue
      }
      if (response.status === 404) {
        await response.body?.cancel()
        return null
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw new ProviderCallError(`HTTP ${response.status} from ${route}`, response.status === 429, retryAfter(response))
      }
      const chunks: Buffer[] = []
      let bytes = 0
      for await (const chunk of response.body) {
        bytes += chunk.byteLength
        if (bytes > maxArtworkBytes) throw new ProviderCallError(`The image is larger than ${maxArtworkBytes} bytes`)
        chunks.push(Buffer.from(chunk))
      }
      return Buffer.concat(chunks)
    }
  } catch (error) {
    if (error instanceof AppError) throw error
    if (signal.aborted) throw new ProviderCallError(`${route} did not answer within ${timeouts.artwork / 1000} seconds`)
    throw new ProviderCallError(`Could not reach the provider: ${(error as Error).message}`)
  }
}
