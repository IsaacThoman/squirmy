import { createHash } from 'node:crypto'
import dns, { type LookupAddress } from 'node:dns'
import { BlockList, isIP, isIPv4 } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { and, eq, gt, sql } from 'drizzle-orm'
import { Agent } from 'undici'
import { db } from '../database/client.js'
import { httpCache } from '../database/schema.js'
import { isPublicAddress } from './address.js'
import { AppError } from './errors.js'
import { currentLane, type Lane } from './lane.js'
import { getVersion } from './version.js'

/** A response as cachedFetch returns it, from the network or from `http_cache`. */
export type HttpResult = {
  status: number
  /** The body parsed as JSON, when it is JSON. */
  json?: unknown
  text: string
  /** True when the result came from `http_cache` without a request. */
  cached: boolean
}

/**
 * How a response is treated. `ok` is cached for `ttlSeconds`, `miss` for a shorter time,
 * `retry` is retried with backoff and never cached, `error` is returned uncached.
 */
export type ResponseKind = 'ok' | 'miss' | 'retry' | 'error'

export type CachedFetchOptions = {
  /** How long a successful response is served from the cache. */
  ttlSeconds: number
  headers?: Record<string, string>
  method?: 'GET' | 'POST'
  /** Request body. Part of the cache key, so POST lookups cache too. */
  body?: string
  /** Callers sharing a key share one queue, across processes. */
  rateLimitKey?: string
  /** Minimum spacing between requests on `rateLimitKey`. */
  rateLimitMs?: number
  /** Also cache 4xx responses other than 404/410, for the miss TTL. Off by default. */
  cacheErrors?: boolean
  /**
   * `default` reads and writes the cache, `reload` skips reading but stores the fresh
   * response, `no-store` neither reads nor writes (use it for submissions).
   */
  cache?: 'default' | 'reload' | 'no-store'
  /** Abort a request that takes longer than this. Default 15 seconds. */
  timeoutMs?: number
  outbound?: { allowLan: boolean }
  /** Retries after a throttled response. Default 3. */
  retries?: number
  /**
   * Overrides the status-based classification, for APIs that report errors in a 200
   * body (Deezer). Return undefined to fall back to the default.
   */
  classify?: (result: HttpResult) => ResponseKind | undefined
}

/** A provider failed in a way the caller cannot fix: network error, timeout, 5xx, bad key. */
export class ProviderError extends AppError {
  constructor(
    readonly provider: string,
    message: string,
    /** The upstream HTTP status, when there was a response. */
    readonly upstreamStatus?: number,
    /** The provider's own error code, when it sends one (Last.fm, AcoustID, Deezer). */
    readonly upstreamCode?: number | string,
    options?: ErrorOptions,
  ) {
    super(502, 'provider_unavailable', `${provider}: ${message}`)
    if (options?.cause) this.cause = options.cause
    this.name = 'ProviderError'
  }
}

/** A URL `requestPublic` will not fetch: not https, not on the public internet, or redirected too often. */
export class RefusedUrlError extends ProviderError {
  constructor(provider: string, message: string, options?: ErrorOptions) {
    super(provider, message, undefined, undefined, options)
    this.name = 'RefusedUrlError'
  }
}

/** Builds the error a client throws for a response it cannot use. */
export function unexpectedResponse(provider: string, result: HttpResult): ProviderError {
  return new ProviderError(provider, `unexpected HTTP ${result.status}: ${result.text.slice(0, 200)}`, result.status)
}

/** Misses are cached for at most this long so a newly added entry shows up soon. */
const missTtlSeconds = 6 * 3600
const defaultTimeoutMs = 15_000
const maxRetryWaitMs = 60_000
/** Most bytes of a body cachedFetch reads. Provider answers are far smaller; more is a fault, and is not kept. */
const maxBodyBytes = 8 * 1024 * 1024
const redirectStatuses = new Set([301, 302, 303, 307, 308])
const maxRedirects = 3
/** Query parameters that carry credentials; masked in the stored URL. */
const secretParams = new Set(['api_key', 'client', 'client_key', 'token', 'sk', 'api_sig'])

/** `Squirmy/<version> ( https://github.com/IsaacThoman/squirmy )`, as every provider asks. */
export function userAgent(): string {
  return `Squirmy/${getVersion()} ( https://github.com/IsaacThoman/squirmy )`
}

let rateLimitsEnabled = true

/**
 * Turns cachedFetch's rate limiting off or on. Tests that replay recorded fixtures turn
 * it off so they do not wait out real intervals; recording keeps it on.
 */
export function setRateLimitsEnabled(enabled: boolean) {
  rateLimitsEnabled = enabled
}

/**
 * Longest a background request sleeps before it looks again, so a run a page starts
 * waiting on moves to the interactive lane within this long.
 */
const backgroundRecheckMs = 1000

/** Batch size for `pruneHttpCache` deletes so cleanup never holds long locks. */
const HTTP_CACHE_PRUNE_BATCH = 5000

type BackgroundWaiter = { wake: () => void }
/** Per-key in-process background queues so only one waiter per key polls Postgres at a time. */
const backgroundQueues = new Map<string, BackgroundWaiter[]>()

type InFlightEntry = { promise: Promise<HttpResult>; promoted: boolean }
/** Single-flight deduplication for concurrent `default`-mode `cachedFetch` calls. */
const inFlight = new Map<string, InFlightEntry>()

/** Deletes expired `http_cache` rows in batches. Returns how many rows were removed. */
export async function pruneHttpCache(batchSize = HTTP_CACHE_PRUNE_BATCH): Promise<number> {
  let total = 0
  for (;;) {
    const deleted = await db.execute<{ key: string }>(sql`
      delete from http_cache
      where key in (
        select key from http_cache
        where expires_at <= now()
        limit ${batchSize}
      )
      returning key`)
    total += deleted.length
    if (deleted.length < batchSize) return total
  }
}

function waitForBackgroundTurn(queue: BackgroundWaiter[], waiter: BackgroundWaiter): Promise<void> {
  return new Promise((resolve) => {
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      waiter.wake = () => {}
      resolve()
    }
    waiter.wake = finish
    const timer = setTimeout(finish, backgroundRecheckMs).unref()
    if (queue[0] === waiter) finish()
  })
}

/**
 * Waits for a request slot on `key`, spaced at least `intervalMs` from every other request
 * on it, in any process: `rate_limits` holds the earliest time the next one may start.
 * Returns how long it waited, in milliseconds.
 *
 * Two lanes share the spacing (`lib/lane.ts`). An interactive request reserves the next
 * slot at once, so interactive callers queue in the order the database sees them. A
 * background request never reserves ahead: it takes a slot only when one is free now, and
 * otherwise sleeps until the next one and asks again. In-process background waiters share
 * one queue per key so only the head waiter polls Postgres.
 */
export async function rateLimit(key: string, intervalMs: number, lane: Lane | (() => Lane) = currentLane): Promise<number> {
  const initialLane = typeof lane === 'function' ? lane() : lane
  const isPromoted = () => (typeof lane === 'function' ? lane() : currentLane()) === 'interactive'
  const interval = sql`(${intervalMs}::double precision * interval '1 millisecond')`
  if (initialLane === 'interactive') {
    const rows = await db.execute<{ wait_ms: number }>(sql`
      with clock as (select clock_timestamp() as now)
      insert into rate_limits as r (key, next_at)
      select ${key}, now + ${interval} from clock
      on conflict (key) do update set next_at = greatest(r.next_at, (select now from clock)) + ${interval}
      returning (extract(epoch from r.next_at - (select now from clock)) * 1000 - ${intervalMs}::double precision)::double precision as wait_ms
    `)
    const wait = Number(rows[0]?.wait_ms ?? 0)
    if (wait <= 0) return 0
    await sleep(wait)
    return wait
  }
  const started = Date.now()
  let queue = backgroundQueues.get(key)
  if (!queue) {
    queue = []
    backgroundQueues.set(key, queue)
  }
  const waiter: BackgroundWaiter = { wake: () => {} }
  queue.push(waiter)
  const leave = () => {
    const index = queue.indexOf(waiter)
    if (index === -1) return
    queue.splice(index, 1)
    if (queue.length === 0) {
      if (backgroundQueues.get(key) === queue) backgroundQueues.delete(key)
    } else if (index === 0) {
      queue[0]!.wake()
    }
  }
  let promoted = false
  try {
    for (;;) {
      while (queue[0] !== waiter) {
        await waitForBackgroundTurn(queue, waiter)
        if (isPromoted()) {
          promoted = true
          break
        }
      }
      if (promoted) break
      // Claims the slot when it is free now; else reads when it frees. The update re-checks its
      // condition after waiting on a concurrent claim's row lock, so one of two callers wins.
      const [row] = await db.execute<{ claimed: boolean; wait_ms: number | null }>(sql`
        with claimed as (
          update rate_limits set next_at = clock_timestamp() + ${interval}
          where key = ${key} and next_at <= clock_timestamp()
          returning 1
        ), inserted as (
          insert into rate_limits (key, next_at)
          select ${key}, clock_timestamp() + ${interval} where not exists (select 1 from claimed)
          on conflict (key) do nothing
          returning 1
        )
        select exists (select 1 from claimed) or exists (select 1 from inserted) as claimed,
          (select extract(epoch from next_at - clock_timestamp()) * 1000 from rate_limits where key = ${key})::double precision as wait_ms
      `)
      if (row?.claimed) return Date.now() - started
      // A page may start waiting on this run meanwhile: it then reserves like one.
      const wait = Math.min(Math.max(Number(row?.wait_ms ?? 0), 1), backgroundRecheckMs)
      // A little jitter, so background callers waiting on one slot do not all ask at once.
      await sleep(wait + Math.random() * 20)
      if (isPromoted()) {
        promoted = true
        break
      }
    }
  } finally {
    leave()
  }
  return (Date.now() - started) + await rateLimit(key, intervalMs, 'interactive')
}

/**
 * fetch with Squirmy's User-Agent and a timeout. Network failures and timeouts become a
 * ProviderError; HTTP error statuses are returned as they are.
 */
export async function request(provider: string, url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<Response> {
  const { timeoutMs = defaultTimeoutMs, headers, ...rest } = init
  try {
    return await fetch(url, {
      ...rest,
      headers: { 'User-Agent': userAgent(), ...(headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === 'TimeoutError'
    throw new ProviderError(provider, timedOut ? `timed out after ${timeoutMs} ms` : `request failed: ${(error as Error).message}`, undefined, undefined, { cause: error })
  }
}

const lanAddresses = new BlockList()
lanAddresses.addSubnet('10.0.0.0', 8)
lanAddresses.addSubnet('172.16.0.0', 12)
lanAddresses.addSubnet('192.168.0.0', 16)

function permittedAddress(address: string, allowLan: boolean): boolean {
  return isPublicAddress(address) || (allowLan && isIPv4(address) && lanAddresses.check(address))
}

/** Validate every resolved address in the socket lookup to avoid a second DNS resolution. */
function guardedLookup(allowLan: boolean) {
  return (
    hostname: string,
    options: dns.LookupOptions,
    callback: (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
  ): void => {
    dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, '')
      const refused = addresses.find((entry) => !permittedAddress(entry.address, allowLan))
      if (refused || addresses.length === 0) {
        const failure: NodeJS.ErrnoException = new Error(`${hostname} resolves to ${refused?.address ?? 'no address'}, which is outside the allowed networks`)
        failure.code = 'ERR_NON_PUBLIC_ADDRESS'
        return callback(failure, '')
      }
      if (options.all) callback(null, addresses)
      else callback(null, addresses[0]!.address, addresses[0]!.family)
    })
  }
}

/** A fetch `dispatcher` that connects only to public addresses. */
export const publicDispatcher = new Agent({ connect: { lookup: guardedLookup(false) } })

const lanDispatcher = new Agent({ connect: { lookup: guardedLookup(true) } })

/** Sends data to a configured endpoint. Redirects are never followed with its payload or credentials. */
export async function requestOutbound(provider: string, url: string, init: RequestInit & { timeoutMs?: number }, allowLan: boolean): Promise<Response> {
  const target = new URL(url)
  const host = target.hostname.replace(/^\[(.*)\]$/, '$1')
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password
      || (isIP(host) && !permittedAddress(host, allowLan))) {
    throw new RefusedUrlError(provider, 'destination is outside the allowed networks or uses an invalid URL')
  }
  try {
    return await request(provider, url, { ...init, redirect: 'manual', dispatcher: allowLan ? lanDispatcher : publicDispatcher } as RequestInit)
  } catch (error) {
    if (refusedAddress(error)) throw new RefusedUrlError(provider, 'destination is outside the allowed networks', { cause: error })
    throw error
  }
}

function refusedAddress(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ERR_NON_PUBLIC_ADDRESS') return true
  }
  return false
}

function checkPublicUrl(provider: string, url: URL): void {
  if (url.protocol !== 'https:') throw new RefusedUrlError(provider, `refused a ${url.protocol} URL`)
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1')
  // A literal address is connected to without a lookup, so the dispatcher never sees it.
  if (isIP(host) && !isPublicAddress(host)) throw new RefusedUrlError(provider, `refused the address ${host}`)
}

/**
 * `request` for URLs that come from outside, such as image links in provider data: https
 * only, connections only to public addresses (`publicDispatcher`), and at most three
 * redirects, each checked the same way. Refusals throw RefusedUrlError.
 */
export async function requestPublic(provider: string, url: string, init: Omit<RequestInit, 'redirect'> & { timeoutMs?: number } = {}): Promise<Response> {
  let target: URL
  try {
    target = new URL(url)
  } catch {
    throw new RefusedUrlError(provider, 'refused an invalid URL')
  }
  for (let redirects = 0; ; redirects++) {
    checkPublicUrl(provider, target)
    let response: Response
    try {
      response = await request(provider, target.toString(), { ...init, redirect: 'manual', dispatcher: publicDispatcher } as RequestInit)
    } catch (error) {
      if (refusedAddress(error)) throw new RefusedUrlError(provider, `refused ${target.hostname}: not a public address`, { cause: error })
      throw error
    }
    const location = redirectStatuses.has(response.status) ? response.headers.get('location') : null
    if (location === null) return response
    await response.body?.cancel()
    if (redirects >= maxRedirects) throw new RefusedUrlError(provider, `more than ${maxRedirects} redirects`)
    try {
      target = new URL(location, target)
    } catch {
      throw new RefusedUrlError(provider, 'refused an invalid redirect')
    }
  }
}

/** The body as text. Past `maxBodyBytes` it throws ProviderError, without reading the rest. */
async function readBody(provider: string, response: Response): Promise<string> {
  const tooLarge = () => new ProviderError(provider, `response larger than ${maxBodyBytes / 1024 / 1024} MiB`, response.status)
  if (Number(response.headers.get('content-length') ?? 0) > maxBodyBytes) {
    await response.body?.cancel()
    throw tooLarge()
  }
  if (!response.body) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    // Leaving the loop cancels the stream.
    if (size > maxBodyBytes) throw tooLarge()
    chunks.push(chunk)
  }
  // As response.text() does: UTF-8, without a byte order mark.
  return new TextDecoder().decode(Buffer.concat(chunks))
}

async function executeFetch(
  provider: string,
  url: string,
  method: 'GET' | 'POST',
  mode: 'default' | 'reload' | 'no-store',
  key: string,
  options: CachedFetchOptions,
  lane: () => Lane = currentLane,
): Promise<HttpResult> {
  const retries = options.retries ?? 3
  for (let attempt = 0; ; attempt++) {
    if (options.rateLimitKey && options.rateLimitMs && rateLimitsEnabled) await rateLimit(options.rateLimitKey, options.rateLimitMs, lane)
    const init = {
      method,
      headers: options.headers,
      body: options.body,
      timeoutMs: options.timeoutMs,
    }
    const response = options.outbound ? await requestOutbound(provider, url, init, options.outbound.allowLan) : await request(provider, url, init)
    const result: HttpResult = { ...parse(response.status, await readBody(provider, response)), cached: false }
    const kind = options.classify?.(result) ?? classifyStatus(result.status, options.cacheErrors)

    if (kind === 'retry') {
      if (attempt >= retries) return result
      await sleep(retryDelay(response.headers.get('retry-after'), attempt))
      continue
    }
    if (mode !== 'no-store' && (kind === 'ok' || kind === 'miss')) {
      const ttl = kind === 'ok' ? options.ttlSeconds : Math.min(options.ttlSeconds, missTtlSeconds)
      const row = { provider, url: redact(url), status: result.status, body: result.text, fetchedAt: new Date(), expiresAt: new Date(Date.now() + ttl * 1000) }
      await db.insert(httpCache).values({ key, ...row }).onConflictDoUpdate({ target: httpCache.key, set: row })
    }
    return result
  }
}

/**
 * GETs (or POSTs) a provider URL through the shared response cache.
 *
 * A fresh `http_cache` row is served without a request. Concurrent `default`-mode callers
 * for the same key share one in-flight request. Otherwise the call waits for its
 * rate-limit slot, fetches, retries 429/503 with backoff (honoring Retry-After), and
 * stores the result: successes for `ttlSeconds`, 404/410 for at most six hours, 5xx
 * never. Network failures, timeouts and bodies over 8 MiB throw ProviderError; HTTP
 * errors are returned.
 */
export async function cachedFetch(provider: string, url: string, options: CachedFetchOptions): Promise<HttpResult> {
  const method = options.method ?? 'GET'
  const mode = options.cache ?? 'default'
  const key = createHash('sha256').update(`${provider}\n${method}\n${url}\n${options.body ?? ''}`).digest('hex')

  if (mode !== 'default') return executeFetch(provider, url, method, mode, key, options)

  const existing = inFlight.get(key)
  if (existing) {
    if (currentLane() === 'interactive') existing.promoted = true
    return existing.promise
  }

  // Register synchronously before the cache lookup so concurrent cache-miss callers share
  // both the DB check and any resulting upstream fetch with no race window.
  const entry: InFlightEntry = { promoted: currentLane() === 'interactive', promise: undefined! }
  entry.promise = (async () => {
    const [row] = await db.select({ status: httpCache.status, body: httpCache.body }).from(httpCache)
      .where(and(eq(httpCache.key, key), gt(httpCache.expiresAt, new Date())))
    if (row) return { ...parse(row.status, row.body), cached: true }
    return executeFetch(
      provider, url, method, mode, key, options,
      () => (entry.promoted ? 'interactive' : currentLane()),
    )
  })().finally(() => {
    if (inFlight.get(key) === entry) inFlight.delete(key)
  })
  inFlight.set(key, entry)
  return entry.promise
}

function classifyStatus(status: number, cacheErrors = false): ResponseKind {
  if (status >= 200 && status < 300) return 'ok'
  if (status === 429 || status === 503) return 'retry'
  if (status === 404 || status === 410) return 'miss'
  if (status >= 400 && status < 500 && cacheErrors) return 'miss'
  return 'error'
}

function parse(status: number, text: string): Omit<HttpResult, 'cached'> {
  const first = text.trimStart()[0]
  if (first !== '{' && first !== '[') return { status, text }
  try {
    return { status, json: JSON.parse(text), text }
  } catch {
    return { status, text }
  }
}

/** Retry-After in seconds or as an HTTP date, else exponential backoff from one second. */
function retryDelay(retryAfter: string | null, attempt: number): number {
  let wait = 1000 * 2 ** attempt
  if (retryAfter) {
    const seconds = Number(retryAfter)
    const date = Date.parse(retryAfter)
    if (Number.isFinite(seconds)) wait = seconds * 1000
    else if (Number.isFinite(date)) wait = date - Date.now()
  }
  return Math.min(Math.max(wait, 0), maxRetryWaitMs)
}

function redact(url: string): string {
  const parsed = new URL(url)
  for (const name of [...parsed.searchParams.keys()]) {
    if (secretParams.has(name)) parsed.searchParams.set(name, 'redacted')
  }
  return parsed.toString()
}
