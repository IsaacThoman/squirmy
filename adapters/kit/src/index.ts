/**
 * The provider side of docs/provider-protocol.md, for writing an acquisition provider in a
 * few lines: an HTTP server that checks the shared secret, validates every request with the
 * contract schemas, keeps acquire jobs idempotent by the server's job id, and delivers the
 * files a job produces to the server's upload URL before posting completion.
 *
 * The provider supplies `resolve` (what it can offer for an item) and `fetch` (the files for
 * an offer it made). Nothing else is needed. Either may throw `ProviderBusyError` when its
 * source is rate limiting it, so the server asks again later instead of graying the tracks.
 *
 * A provider that wants to be set up from the server's admin page also declares `settings`:
 * the kit then answers `PUT /settings`, checks the values against the declared fields, and
 * refuses `resolve` and `acquire` as not configured until the provider accepted some.
 * `adapterEnvironment` and `stopOnShutdown` cover being run by the desktop app.
 *
 * A provider whose files the operator owns can also declare `holdings`: the kit then
 * answers `POST /holdings` (and `GET /holdings/artwork/{id}`), so the operator can count
 * what it holds as part of the server's collection. `HoldingsLedger` does the paging and
 * the "what changed since" bookkeeping for a provider that can list everything it has.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream, openAsBlob } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Readable } from 'node:stream'
import {
  PROVIDER_HOLDINGS_PAGE, PROVIDER_LISTING_EXPIRED, PROVIDER_NOT_CONFIGURED, PROVIDER_PROTOCOL_VERSION, ProviderAcquireRequest, ProviderHolding, ProviderHoldingsRequest, ProviderHoldingsResponse,
  ProviderResolveRequest, ProviderSettingFields, ProviderSettingsRequest,
  type ProviderAcquireResponse, type ProviderCapabilities, type ProviderJobStatus, type ProviderOffer, type ProviderResolveItem,
  type ProviderResolveResponse, type ProviderSettingField, type ProviderSettingsRejection, type ProviderSettingsResponse,
} from '@squirmy/contracts'

export { PROVIDER_PROTOCOL_VERSION }

/** One file to deliver: where it is on disk, and the path it gets inside the server's import. */
export type DeliveryFile = { path: string; name: string }

/** Setting values after the kit checked them: one entry per declared field, null when unset and without a default. */
export type SettingValues = Record<string, string | number | boolean | null>

export type ProviderSettings = {
  /** The fields, as `capabilities.settings.fields` and the adapter's `adapter.json` list them. */
  fields: readonly ProviderSettingFieldInput[]
  /**
   * Takes new values into use. They already fit the fields: required ones are present,
   * numbers are within bounds, defaults are filled in. Throw `ProviderSettingsError` for
   * anything else that is wrong with them (a folder that is not there, a sign-in that
   * fails); the provider then keeps what it had. Calls never overlap.
   */
  apply: (values: SettingValues) => Promise<void> | void
}

/** A field as written in code or `adapter.json`: `required` may be left out. */
export type ProviderSettingFieldInput = Omit<ProviderSettingField, 'required'> & { required?: boolean }

/** What a provider that lists its holdings supplies. `HoldingsLedger` has both `revision` and `list`. */
export type ProviderHoldings = {
  /** `capabilities.holdings.revision`: any text that changes whenever the list would. */
  readonly revision: string
  /**
   * One page of the listing (docs/provider-protocol.md, "Holdings"). Throw
   * `ListingExpiredError` for a cursor that can no longer be continued, and
   * `ProviderBusyError` while the list is not ready.
   */
  list: (request: ProviderHoldingsRequest) => Promise<HoldingsPage> | HoldingsPage
  /**
   * The image behind an item's `artwork.id`, as a file on disk or as bytes; null when there
   * is none. Leave out for a provider that lists no artwork.
   */
  artwork?: (id: string) => Promise<HoldingArtwork | null> | HoldingArtwork | null
}

/** A `POST /holdings` answer as a provider writes it: `removed` and `checkpoint` may be left out. */
export type HoldingsPage = Omit<ProviderHoldingsResponse, 'removed' | 'checkpoint'> & { removed?: string[]; checkpoint?: string | null }
export type HoldingArtwork = { contentType: string } & ({ path: string } | { data: Uint8Array })

export type ProviderOptions = {
  /** The shared secret the server sends as a bearer token. */
  secret: string
  /**
   * What `GET /capabilities` answers. Set `version` to the provider's own version: when it
   * changes, the server asks again for the tracks an older version could not supply.
   */
  capabilities: Omit<ProviderCapabilities, 'protocol' | 'settings' | 'holdings'>
  /**
   * What the provider holds for the operator, when it can list it. Declares
   * `capabilities.holdings` and answers `POST /holdings`. Every listed item's `offerId` must
   * be one `fetch` accepts for as long as the item is listed.
   */
  holdings?: ProviderHoldings
  /**
   * Settings the admin enters on the server. Leave out for a provider configured where it
   * runs (environment variables, a file). With it the provider starts not configured.
   */
  settings?: ProviderSettings
  /** Offers for one requested item; an empty list means it cannot be supplied. */
  resolve: (item: ProviderResolveItem) => Promise<ProviderOffer[]> | ProviderOffer[]
  /**
   * The files for an offer this provider made. Throw to fail the job. Called once per job;
   * `cleanup` runs after the files were delivered (or the job failed). `signal` aborts when
   * the server closes.
   */
  fetch: (offerId: string, job: { jobId: string; signal: AbortSignal }) => Promise<{ files: DeliveryFile[]; cleanup?: () => Promise<void> }>
  /** Called with errors from background deliveries. Defaults to `console.error`. */
  onError?: (error: unknown) => void
  /**
   * Asked before a new job is taken. True declines it as `busy`, which the server retries
   * later without counting it as a miss. Defaults to never busy.
   */
  busy?: () => boolean
  /** Maximum finished jobs kept in `jobs` for status polling and idempotency. Defaults to 1000. */
  maxFinishedJobs?: number
  /** How long finished jobs stay in `jobs` before eviction, in milliseconds. Defaults to 24 hours. */
  finishedJobTtlMs?: number
}

export type ProviderJob = {
  jobId: string
  offerId: string
  status: ProviderJobStatus['status']
  error: string | null
  /** `busy` when it failed with `ProviderBusyError`: the server sends it again later. */
  reason: string | null
  /** The latest delivery the server sent: a repeated acquire carries a fresh token. */
  delivery: ProviderAcquireRequest['delivery']
  done: Promise<void>
}

export type ProviderServer = {
  server: Server
  /** Jobs by the server's job id. */
  jobs: Map<string, ProviderJob>
  /** Starts listening and returns the base URL. Port 0 picks a free port. */
  listen: (port?: number, host?: string) => Promise<string>
  close: () => Promise<void>
  /** False only for a provider with `settings` that has not accepted any yet. */
  readonly configured: boolean
}

const maxBodyBytes = 1024 * 1024
const DELIVERY_CONCURRENCY = 4
const DEFAULT_MAX_FINISHED_JOBS = 1_000
const DEFAULT_FINISHED_JOB_TTL_MS = 24 * 60 * 60 * 1000

/**
 * Thrown from `resolve` or `fetch` when the provider (or its source) cannot serve the
 * request now, such as a rate limit. The server retries later and counts it neither as a
 * track it lacks nor as a failure of the provider. `resolve` answers 429 with
 * `Retry-After`; a failed job reports `reason: "busy"`.
 */
export class ProviderBusyError extends Error {
  constructor(message = 'Provider is busy', readonly retryAfterSeconds?: number) {
    super(message)
    this.name = 'ProviderBusyError'
  }
}

/**
 * Thrown from `holdings.list` for a `cursor` that cannot be continued (the provider
 * restarted, or its list changed too much since). The kit answers 409 `listing_expired`
 * and the server starts the listing again from the first page.
 */
export class ListingExpiredError extends Error {
  constructor(message = 'This listing can no longer be continued') {
    super(message)
    this.name = 'ListingExpiredError'
  }
}

/** The `error` of the 409 a provider answers to `POST /holdings` with a cursor it cannot continue. */
export const LISTING_EXPIRED = PROVIDER_LISTING_EXPIRED

/**
 * Thrown from `settings.apply` when the values cannot be used. `fields` says what is wrong
 * with which field, by key; the admin page shows each message under its input.
 */
export class ProviderSettingsError extends Error {
  constructor(message: string, readonly fields: Record<string, string> = {}) {
    super(message)
    this.name = 'ProviderSettingsError'
  }
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/**
 * Checks values against the declared fields and fills in defaults. An empty string counts
 * as unset. Throws `ProviderSettingsError` naming every field that does not fit.
 */
export function checkSettings(fields: readonly ProviderSettingField[], given: Record<string, unknown>): SettingValues {
  const errors: Record<string, string> = {}
  const values: SettingValues = {}
  const known = new Set(fields.map((field) => field.key))
  for (const key of Object.keys(given)) if (!known.has(key)) errors[key] = 'This is not one of the settings'
  for (const field of fields) {
    const raw = given[field.key]
    const value = raw === undefined || raw === null || raw === '' ? field.default ?? null : raw
    values[field.key] = value as SettingValues[string]
    if (value === null) {
      if (field.required) errors[field.key] = 'This is required'
    } else if (field.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) errors[field.key] = 'This must be a number'
      else if (field.min !== undefined && value < field.min) errors[field.key] = `This must be at least ${field.min}`
      else if (field.max !== undefined && value > field.max) errors[field.key] = `This must be at most ${field.max}`
    } else if (field.type === 'boolean') {
      if (typeof value !== 'boolean') errors[field.key] = 'This must be on or off'
    } else if (typeof value !== 'string') {
      errors[field.key] = 'This must be text'
    } else if (field.type === 'select' && !field.options?.some((option) => option.value === value)) {
      errors[field.key] = 'This is not one of the choices'
    }
  }
  if (Object.keys(errors).length > 0) throw new ProviderSettingsError('Some settings are not valid', errors)
  return values
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request) {
    bytes += (chunk as Buffer).length
    if (bytes > maxBodyBytes) throw new HttpError(413, 'Request body too large')
    chunks.push(chunk as Buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'The body is not JSON')
  }
}

function send(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  response.writeHead(status, { 'content-type': 'application/json', ...headers })
  response.end(JSON.stringify(body))
}

function authorized(request: IncomingMessage, secret: string): boolean {
  const header = request.headers.authorization ?? ''
  const given = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '')
  const expected = Buffer.from(secret)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/** Posts JSON or a body to one of the server's delivery URLs with the job's token. */
async function post(url: string, token: string, body: FormData | string, signal?: AbortSignal) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}) },
    body,
    signal,
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`The server answered ${response.status} to ${url}: ${text.slice(0, 300)}`)
}

/**
 * Uploads files to a job's delivery with bounded concurrency (one streamed request per file),
 * then posts completion. Reads `job.delivery` before each request, so a fresh token from a
 * repeated acquire is used from then on.
 */
export async function deliver(
  job: Pick<ProviderJob, 'delivery'>,
  files: readonly DeliveryFile[],
  options: { concurrency?: number; signal?: AbortSignal } = {},
) {
  const controller = new AbortController()
  const onAbort = () => controller.abort(options.signal!.reason)
  if (options.signal) {
    if (options.signal.aborted) controller.abort(options.signal.reason)
    else options.signal.addEventListener('abort', onAbort, { once: true })
  }
  try {
    controller.signal.throwIfAborted()
    const limit = Math.max(1, Math.floor(options.concurrency ?? DELIVERY_CONCURRENCY))
    let next = 0
    let firstError: unknown
    let failed = false
    const worker = async () => {
      while (!failed && !controller.signal.aborted) {
        const index = next++
        if (index >= files.length) return
        const file = files[index]!
        try {
          const form = new FormData()
          form.append('relativePath', file.name)
          form.append('file', await openAsBlob(file.path), file.name.split('/').at(-1))
          controller.signal.throwIfAborted()
          await post(job.delivery.uploadUrl, job.delivery.token, form, controller.signal)
        } catch (error) {
          if (!failed) {
            failed = true
            firstError = error
            controller.abort(error)
          }
          return
        }
      }
    }
    const count = Math.min(limit, files.length)
    if (count > 0) await Promise.all(Array.from({ length: count }, worker))
    if (failed) throw firstError
    controller.signal.throwIfAborted()
    await post(job.delivery.completeUrl, job.delivery.token, JSON.stringify({ status: 'completed' }), controller.signal)
  } finally {
    options.signal?.removeEventListener('abort', onAbort)
  }
}

/** Tells the server a job failed; `reason: "busy"` asks it to send the job again later. */
export async function reportFailure(
  job: Pick<ProviderJob, 'delivery'>,
  error: string,
  reason?: string,
  options: { signal?: AbortSignal } = {},
) {
  await post(
    job.delivery.completeUrl,
    job.delivery.token,
    JSON.stringify({ status: 'failed', error, ...(reason ? { reason } : {}) }),
    options.signal,
  )
}

/** Creates a provider HTTP server. It does not listen until `listen` is called. */
export function createProviderServer(options: ProviderOptions): ProviderServer {
  const jobs = new Map<string, ProviderJob>()
  const finished = new Map<string, number>()
  const maxFinishedJobs = Math.max(0, Math.floor(options.maxFinishedJobs ?? DEFAULT_MAX_FINISHED_JOBS))
  const finishedJobTtlMs = Math.max(0, options.finishedJobTtlMs ?? DEFAULT_FINISHED_JOB_TTL_MS)
  const closing = new AbortController()
  const onError = options.onError ?? ((error: unknown) => console.error('[provider]', error))
  // Parsed once, so a mistake in the declared fields fails when the provider is created.
  const fields = options.settings ? ProviderSettingFields.parse(options.settings.fields) : null
  let configured = fields === null
  let applying: Promise<unknown> = Promise.resolve()

  const isActive = (job: ProviderJob) => job.status === 'queued' || job.status === 'running'

  /** Evicts oldest finished jobs past the cap or TTL. Active jobs are never evicted. */
  function evictFinished(now = Date.now()) {
    const cutoff = now - finishedJobTtlMs
    for (const [id, completedAt] of finished) {
      if (finished.size <= maxFinishedJobs && completedAt > cutoff) break
      finished.delete(id)
      const job = jobs.get(id)
      if (job && !isActive(job)) jobs.delete(id)
    }
  }

  /** `PUT /settings`: one at a time, so `apply` never runs twice at once. */
  function applySettings(given: Record<string, unknown>): Promise<void> {
    const next = applying.then(async () => {
      await options.settings!.apply(checkSettings(fields!, given))
      configured = true
    })
    applying = next.catch(() => {})
    return next
  }

  async function run(job: ProviderJob) {
    let fetched: Awaited<ReturnType<ProviderOptions['fetch']>> | undefined
    try {
      job.status = 'running'
      fetched = await options.fetch(job.offerId, { jobId: job.jobId, signal: closing.signal })
      closing.signal.throwIfAborted()
      await deliver(job, fetched.files, { signal: closing.signal })
      job.status = 'completed'
    } catch (error) {
      job.status = 'failed'
      job.error = error instanceof Error ? error.message : String(error)
      job.reason = error instanceof ProviderBusyError ? 'busy' : null
      if (!closing.signal.aborted) {
        await reportFailure(job, job.error, job.reason ?? undefined, { signal: closing.signal })
          .catch((reportError: unknown) => {
            if (!closing.signal.aborted) onError(reportError)
          })
      }
    } finally {
      await fetched?.cleanup?.().catch(onError)
      if (!isActive(job)) {
        finished.delete(job.jobId)
        finished.set(job.jobId, Date.now())
        evictFinished()
      }
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://provider')
    if (!authorized(request, options.secret)) throw new HttpError(401, 'Unauthorized')
    if (request.method === 'GET' && url.pathname === '/capabilities') {
      return send(response, 200, {
        protocol: PROVIDER_PROTOCOL_VERSION, ...options.capabilities, ...(fields ? { settings: { configured, fields } } : {}),
        ...(options.holdings ? { holdings: { revision: options.holdings.revision } } : {}),
      } satisfies ProviderCapabilities)
    }
    if (request.method === 'PUT' && url.pathname === '/settings' && fields) {
      const parsed = ProviderSettingsRequest.safeParse(await readJson(request))
      if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid request')
      try {
        await applySettings(parsed.data.values)
      } catch (error) {
        if (!(error instanceof ProviderSettingsError)) throw error
        return send(response, 422, { error: error.message, fields: error.fields } satisfies ProviderSettingsRejection)
      }
      return send(response, 200, { configured: true } satisfies ProviderSettingsResponse)
    }
    // The server answers this by sending the settings it stores and asking once more.
    if (!configured && request.method === 'POST' && (url.pathname === '/resolve' || url.pathname === '/acquire' || url.pathname === '/holdings')) {
      return send(response, 503, { error: PROVIDER_NOT_CONFIGURED })
    }
    if (request.method === 'POST' && url.pathname === '/holdings' && options.holdings) {
      const parsed = ProviderHoldingsRequest.safeParse(await readJson(request))
      if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid request')
      try {
        // Checked on the way out too: a listing the server would refuse is this provider's bug to see.
        return send(response, 200, validateHoldingsPage(await options.holdings.list(parsed.data)))
      } catch (error) {
        if (error instanceof ListingExpiredError) return send(response, 409, { error: LISTING_EXPIRED })
        if (!(error instanceof ProviderBusyError)) throw error
        return send(response, 429, { error: error.message }, error.retryAfterSeconds === undefined ? {} : { 'retry-after': String(error.retryAfterSeconds) })
      }
    }
    const art = request.method === 'GET' && options.holdings?.artwork ? /^\/holdings\/artwork\/([^/]+)$/.exec(url.pathname) : null
    if (art) {
      const image = await options.holdings!.artwork!(decodeURIComponent(art[1]!))
      if (!image) throw new HttpError(404, 'No such artwork')
      if ('data' in image) {
        response.writeHead(200, { 'content-type': image.contentType, 'content-length': String(image.data.byteLength) })
        response.end(image.data)
        return
      }
      const info = await stat(image.path).catch(() => null)
      if (!info?.isFile()) throw new HttpError(404, 'No such artwork')
      response.writeHead(200, { 'content-type': image.contentType, 'content-length': String(info.size) })
      createReadStream(image.path).on('error', () => response.destroy()).pipe(response)
      return
    }
    if (request.method === 'POST' && url.pathname === '/resolve') {
      const parsed = ProviderResolveRequest.safeParse(await readJson(request))
      if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid request')
      try {
        const items = await Promise.all(parsed.data.items.map(async (item) => ({ ref: item.ref, offers: await options.resolve(item) })))
        return send(response, 200, { items } satisfies ProviderResolveResponse)
      } catch (error) {
        if (!(error instanceof ProviderBusyError)) throw error
        return send(response, 429, { error: error.message }, error.retryAfterSeconds === undefined ? {} : { 'retry-after': String(error.retryAfterSeconds) })
      }
    }
    if (request.method === 'POST' && url.pathname === '/acquire') {
      const parsed = ProviderAcquireRequest.safeParse(await readJson(request))
      if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid request')
      evictFinished()
      const { jobId, offerId, delivery } = parsed.data
      const known = jobs.get(jobId)
      if (known?.status === 'failed' && known.reason === 'busy') {
        // It failed only because it was busy; the server sending it again means try again now.
        finished.delete(jobId)
        Object.assign(known, { status: 'queued', error: null, reason: null, delivery })
        known.done = known.done.then(() => run(known))
        return send(response, 200, { accepted: true, providerJobId: jobId } satisfies ProviderAcquireResponse)
      }
      if (known) {
        // The same job again: keep the work, use the newest delivery details.
        known.delivery = delivery
        return send(response, 200, { accepted: true, providerJobId: jobId } satisfies ProviderAcquireResponse)
      }
      if (options.busy?.()) return send(response, 200, { accepted: false, error: 'Provider is busy', reason: 'busy' } satisfies ProviderAcquireResponse)
      const job: ProviderJob = { jobId, offerId, status: 'queued', error: null, reason: null, delivery, done: Promise.resolve() }
      jobs.set(jobId, job)
      job.done = run(job)
      return send(response, 200, { accepted: true, providerJobId: jobId } satisfies ProviderAcquireResponse)
    }
    const status = request.method === 'GET' ? /^\/jobs\/([^/]+)$/.exec(url.pathname) : null
    if (status) {
      const job = jobs.get(decodeURIComponent(status[1]!))
      if (!job) throw new HttpError(404, 'No such job')
      return send(response, 200, { status: job.status, error: job.error, ...(job.reason ? { reason: job.reason } : {}) } satisfies ProviderJobStatus)
    }
    throw new HttpError(404, 'Not found')
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (error instanceof HttpError) return send(response, error.status, { error: error.message })
      onError(error)
      send(response, 500, { error: 'Internal error' })
    })
  })

  return {
    server,
    jobs,
    get configured() {
      return configured
    },
    listen: (port = 0, host = '127.0.0.1') => new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        const address = server.address() as AddressInfo
        const shown = address.family === 'IPv6' ? `[${address.address}]` : address.address
        resolve(`http://${shown === '0.0.0.0' ? '127.0.0.1' : shown}:${address.port}`)
      })
    }),
    close: async () => {
      closing.abort()
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      await closed
      await Promise.allSettled([...jobs.values()].map((job) => job.done))
    },
  }
}

type LedgerCursor = { epoch: string; seq: number; since: number | null; phase: 'removed' | 'items'; after: string | null }

const encodeCursor = (cursor: LedgerCursor) => Buffer.from(JSON.stringify([cursor.epoch, cursor.seq, cursor.since, cursor.phase, cursor.after])).toString('base64url')

function decodeCursor(text: string): LedgerCursor | null {
  try {
    const [epoch, seq, since, phase, after] = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as unknown[]
    if (typeof epoch !== 'string' || typeof seq !== 'number' || (since !== null && typeof since !== 'number')) return null
    if ((phase !== 'removed' && phase !== 'items') || (after !== null && typeof after !== 'string')) return null
    return { epoch, seq, since, phase, after }
  } catch {
    return null
  }
}

type HeldEntry = { item: ProviderHolding; seq: number; parsed?: ProviderHolding }
const ledgerPageEntries = new WeakMap<HoldingsPage, HeldEntry[]>()
const MAX_DELTA_CACHE = 16
const emptyIds: readonly string[] = []

function validateHoldingsPage(page: HoldingsPage): ProviderHoldingsResponse {
  const entries = ledgerPageEntries.get(page)
  if (entries) {
    ledgerPageEntries.delete(page)
    const removed = page.removed ?? []
    const checkpoint = page.checkpoint ?? null
    const valid = entries.length === page.items.length
      && entries.length <= PROVIDER_HOLDINGS_PAGE
      && removed.length <= PROVIDER_HOLDINGS_PAGE
      && typeof page.full === 'boolean'
      && (page.next === null || (typeof page.next === 'string' && page.next.length <= 1000))
      && (checkpoint === null || (typeof checkpoint === 'string' && checkpoint.length <= 1000))
      && removed.every((id) => typeof id === 'string' && id.length >= 1 && id.length <= 200)
      && entries.every((entry, i) => entry.item === page.items[i])
    if (valid) {
      const items = entries.map((entry) => (entry.parsed ??= ProviderHolding.parse(entry.item)))
      return { items, removed, next: page.next, checkpoint, full: page.full }
    }
  }
  return ProviderHoldingsResponse.parse(page)
}

/** Indexes ids by the monotonic `seq` they were written at, for O(log R + delta) queries. */
class SeqBuckets {
  private readonly bySeq = new Map<number, Set<string>>()
  private entries: Array<{ seq: number; ids: Set<string> }> = []
  private emptyBuckets = 0
  private readonly cache = new Map<number, readonly string[]>()

  add(seq: number, id: string) {
    let ids = this.bySeq.get(seq)
    if (!ids) {
      ids = new Set()
      this.bySeq.set(seq, ids)
      this.entries.push({ seq, ids })
    }
    ids.add(id)
  }

  remove(seq: number, id: string) {
    const ids = this.bySeq.get(seq)
    if (!ids || !ids.delete(id)) return
    if (ids.size === 0) {
      this.bySeq.delete(seq)
      this.emptyBuckets += 1
      if (this.emptyBuckets * 2 >= this.entries.length) {
        this.entries = this.entries.filter((entry) => entry.ids.size > 0)
        this.emptyBuckets = 0
      }
    }
  }

  invalidate() {
    this.cache.clear()
  }

  /** All ids with `seq > since`, sorted ascending. Cached per `since` until invalidated. */
  idsAfter(since: number): readonly string[] {
    const cached = this.cache.get(since)
    if (cached) return cached
    let low = 0
    let high = this.entries.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.entries[middle]!.seq <= since) low = middle + 1
      else high = middle
    }
    if (low >= this.entries.length) return emptyIds
    const result: string[] = []
    for (let i = low; i < this.entries.length; i += 1) {
      for (const id of this.entries[i]!.ids) result.push(id)
    }
    result.sort()
    if (this.cache.size >= MAX_DELTA_CACHE) {
      const oldest = this.cache.keys().next().value
      if (oldest !== undefined) this.cache.delete(oldest)
    }
    this.cache.set(since, result)
    return result
  }
}

/**
 * The listing side of holdings for a provider that can say everything it holds: give it
 * the whole list whenever it may have changed (`replace`), and pass it as
 * `ProviderOptions.holdings` (with `artwork` added when there is any).
 *
 * It keeps the items in memory with a counter that goes up with every change, so it can
 * answer "what changed since" from a checkpoint it handed out: the items added or changed
 * since, and the ids removed. A checkpoint from before a restart, or from further back than
 * the removals it still remembers, gets everything instead (`full: true`). Pages are in id
 * order, so an item that changes while the server is paging is either on a later page or
 * in the next "what changed since".
 */
export class HoldingsLedger {
  /** New with every start: checkpoints and cursors from another run of the provider are not understood. */
  private readonly epoch = randomBytes(6).toString('hex')
  private seq = 0
  private readonly held = new Map<string, HeldEntry>()
  private readonly heldBySeq = new SeqBuckets()
  private readonly gone = new Map<string, number>()
  private readonly goneBySeq = new SeqBuckets()
  /** "What changed since" can be answered for checkpoints from this counter on. */
  private floor = 0
  private sorted: string[] | null = null

  /** `maxRemoved`: how many removed ids are remembered for "what changed since" before older checkpoints get everything. */
  constructor(private readonly options: { maxRemoved?: number } = {}) {}

  get revision(): string {
    return `${this.epoch}:${this.seq}`
  }

  get size(): number {
    return this.held.size
  }

  /**
   * Takes the whole list as it is now. An item counts as changed when its `version` differs.
   * Returns whether anything changed.
   */
  replace(items: Iterable<ProviderHolding>): boolean {
    const now = new Map<string, ProviderHolding>()
    for (const item of items) now.set(item.id, item)
    const seq = this.seq + 1
    let changed = false
    for (const [id, item] of now) {
      const previous = this.held.get(id)
      if (previous?.item.version === item.version) continue
      if (previous) this.heldBySeq.remove(previous.seq, id)
      this.held.set(id, { item, seq })
      this.heldBySeq.add(seq, id)
      const removedAt = this.gone.get(id)
      if (removedAt !== undefined) {
        this.gone.delete(id)
        this.goneBySeq.remove(removedAt, id)
      }
      changed = true
    }
    for (const [id, previous] of this.held) {
      if (now.has(id)) continue
      this.held.delete(id)
      this.heldBySeq.remove(previous.seq, id)
      this.gone.set(id, seq)
      this.goneBySeq.add(seq, id)
      changed = true
    }
    if (!changed) return false
    this.seq = seq
    this.sorted = null
    this.heldBySeq.invalidate()
    this.goneBySeq.invalidate()
    const keep = this.options.maxRemoved ?? 100_000
    if (this.gone.size > keep) {
      // Oldest first: a Map keeps insertion order, and a removal is always the newest entry.
      for (const [id, removedAt] of this.gone) {
        if (this.gone.size <= keep) break
        this.gone.delete(id)
        this.goneBySeq.remove(removedAt, id)
        this.floor = Math.max(this.floor, removedAt)
      }
    }
    return true
  }

  list = ({ cursor, since, limit }: ProviderHoldingsRequest): HoldingsPage => {
    const size = Math.max(1, Math.min(limit, PROVIDER_HOLDINGS_PAGE))
    let at: LedgerCursor
    if (cursor !== null) {
      const known = decodeCursor(cursor)
      if (!known || known.epoch !== this.epoch || (known.since !== null && known.since < this.floor)) throw new ListingExpiredError()
      at = known
    } else {
      const [epoch, counter] = since?.split(':') ?? []
      const from = epoch === this.epoch && counter !== undefined && /^\d+$/.test(counter) ? Number(counter) : null
      const delta = from !== null && from >= this.floor && from <= this.seq
      at = { epoch: this.epoch, seq: this.seq, since: delta ? from : null, phase: delta ? 'removed' : 'items', after: null }
    }
    const checkpoint = `${this.epoch}:${at.seq}`
    const full = at.since === null
    const removed: string[] = []
    const items: ProviderHolding[] = []
    const entries: HeldEntry[] = []
    const page = (next: LedgerCursor | null): HoldingsPage => {
      const result: HoldingsPage = { items, removed, next: next ? encodeCursor(next) : null, checkpoint, full }
      ledgerPageEntries.set(result, entries)
      return result
    }

    if (at.phase === 'removed') {
      const ids = this.goneBySeq.idsAfter(at.since!)
      const start = at.after === null ? 0 : firstAfter(ids, at.after)
      const end = Math.min(ids.length, start + size)
      for (let i = start; i < end; i += 1) removed.push(ids[i]!)
      if (end < ids.length) return page({ ...at, after: ids[end - 1]! })
      at = { ...at, phase: 'items', after: null }
    }
    const ids = full ? (this.sorted ??= [...this.held.keys()].sort()) : this.heldBySeq.idsAfter(at.since!)
    let index = at.after === null ? 0 : firstAfter(ids, at.after)
    const room = size - removed.length
    const end = Math.min(ids.length, index + room)
    for (; index < end; index += 1) {
      const entry = this.held.get(ids[index]!)!
      entries.push(entry)
      items.push(entry.item)
    }
    // Nothing fit beside the removals: the items start on the next page.
    if (room === 0 && index < ids.length) return page(at)
    return page(index < ids.length ? { ...at, after: ids[index - 1]! } : null)
  }
}

/** Index of the first entry of a sorted list that is greater than `value`. */
function firstAfter(sorted: readonly string[], value: string): number {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (sorted[middle]! <= value) low = middle + 1
    else high = middle
  }
  return low
}

/**
 * How the adapter is being run. The desktop app sets `SQUIRMY_ADAPTER_MANAGED=1`, hands
 * over the shared secret in `SQUIRMY_ADAPTER_SECRET` and chooses `PORT` and `HOST`; the
 * adapter then takes its settings only from `PUT /settings`. Run by hand, `managed` is
 * false and the adapter reads its own variables.
 */
export function adapterEnvironment(env: NodeJS.ProcessEnv = process.env): { managed: boolean; secret: string | undefined; port: number | undefined; host: string | undefined } {
  const managed = env.SQUIRMY_ADAPTER_MANAGED === '1'
  return { managed, secret: managed ? env.SQUIRMY_ADAPTER_SECRET : undefined, port: env.PORT ? Number(env.PORT) : undefined, host: env.HOST || undefined }
}

/**
 * Calls `onShutdown` once when the input closes or a line `shutdown` arrives on it. The
 * desktop app holds a managed adapter's stdin open and stops it this way, because Windows
 * has no SIGTERM for console children, and a closed pipe also means the desktop app is gone.
 * Returns a function that stops watching.
 */
export function watchShutdown(input: Readable, onShutdown: () => void): () => void {
  let triggered = false
  let pending = ''
  const cleanup = () => {
    input.off('data', onData)
    input.off('end', trigger)
    input.off('close', trigger)
    input.pause()
  }
  const trigger = () => {
    if (triggered) return
    triggered = true
    cleanup()
    onShutdown()
  }
  const onData = (chunk: Buffer | string) => {
    const lines = (pending + chunk.toString()).split('\n')
    // Only "shutdown" matters, so a long partial line never needs keeping.
    pending = (lines.pop() ?? '').slice(0, 64)
    if (lines.some((line) => line.replace(/\r$/, '') === 'shutdown')) trigger()
  }
  if (input.readableEnded || input.destroyed) {
    trigger()
    return cleanup
  }
  input.on('data', onData)
  input.on('end', trigger)
  input.on('close', trigger)
  input.resume()
  return cleanup
}

/**
 * Stops the adapter cleanly: `close` runs once, then the process exits. Always on SIGTERM
 * and SIGINT; when `managed`, also when stdin closes or says `shutdown` (`watchShutdown`).
 * Stdin is left alone otherwise, since a service started by hand often has none.
 */
export function stopOnShutdown(close: () => Promise<void>, options: { managed?: boolean; input?: Readable; exit?: (code: number) => void } = {}) {
  const exit = options.exit ?? ((code: number) => process.exit(code))
  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    void close().then(() => exit(0), () => exit(1))
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  if (options.managed) watchShutdown(options.input ?? process.stdin, stop)
}

/** Lowercase, no diacritics, punctuation as spaces, single spaces: for comparing titles and names. */
export function textKey(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

// Words that describe an edition rather than different music: a bracketed or dashed suffix
// made only of these (and numbers), with at least one strong word, is not part of the title.
// "(Live)", "(Remix)" or "(Mono)" stay.
const strongEditionWords = new Set([
  'deluxe', 'expanded', 'special', 'anniversary', 'remaster', 'remastered', 'remasters', 'explicit', 'clean', 'edited',
  'bonus', 'collectors', 'limited', 'legacy', 'reissue', 'standard',
])
const weakEditionWords = new Set(['super', 'edition', 'version', 'track', 'tracks', 'digital', 'the', 'and'])
const ordinal = /^\d+(st|nd|rd|th)?$/
const suffixes = [/\s*\(([^()]*)\)\s*$/, /\s*\[([^[\]]*)\]\s*$/, /\s+[-–—]\s+([^-–—()[\]]+)$/]

function isEdition(text: string): boolean {
  const words = textKey(text).split(' ').filter(Boolean)
  if (['feat', 'ft', 'featuring'].includes(words[0] ?? '')) return true
  return words.some((word) => strongEditionWords.has(word))
    && words.every((word) => strongEditionWords.has(word) || weakEditionWords.has(word) || ordinal.test(word))
}

/**
 * `textKey` of a title without trailing edition qualifiers and guest credits, so
 * "Something (Remastered 2009)" and "Something" compare equal, and "Song (Live)" does not.
 */
export function titleKey(title: string): string {
  let current = title.trim()
  for (;;) {
    const match = suffixes.map((pattern) => pattern.exec(current)).find((found) => found && isEdition(found[1]!))
    if (!match || !textKey(current.slice(0, match.index))) return textKey(current)
    current = current.slice(0, match.index).trim()
  }
}
