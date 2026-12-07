/**
 * Passthrough support for serving this Squirmy instance as an acquisition provider:
 *
 * - During `POST /resolve`, recordings not found locally are resolved against this server's
 *   own active upstream providers under a tight time budget (default 8s) so the downstream
 *   server's 15s resolve timeout is respected. Timed-out items are omitted (left unanswered)
 *   rather than falsely returned as empty misses.
 * - During `POST /acquire`, a passthrough recording offer materializes (or reuses) a catalog
 *   recording stub, triggers or joins this server's own acquisition pipeline into `_Fetched/`
 *   (warming the local cache for future requests), and waits up to `passthroughTimeoutSeconds`.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import type { ProviderOffer, ProviderRecordingQuery } from '@squirmy/contracts'
import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { acquisitionOffers, acquisitionProviderOffers, mediaFiles, recordings } from '../../database/schema.js'
import { AppError } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { creditKey, matchKey } from '../../lib/text.js'
import { resolveOne } from '../catalog/redirects.js'
import { resolveImportRoot } from '../imports/service.js'
import { editionFreeKey, textArray } from '../search/keys.js'
import { lockStubs } from '../search/materialize.js'
import { ownedRecordings } from './catalog.js'
import { ProviderCallError, resolveItems, saysBusy, type ProviderTrace } from './client.js'
import { loadJob, requestTrackForPeer } from './jobs.js'
import { stillWorking } from './outcomes.js'
import { getAcquisitionPolicy } from './policy.js'
import { activeProviders } from './providers.js'
import { usableOffers } from './resolve.js'
import { loadDeliverableFiles, matchLocalRecordings } from './server-match.js'

const PASSTHROUGH_OFFER_TTL_MS = 60 * 60_000
const DEFAULT_RESOLVE_BUDGET_MS = 8_000
const MIN_UPSTREAM_CALL_MS = 1_500
const POLL_INTERVAL_MS = 250
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type PassthroughOfferPayload = {
  query: ProviderRecordingQuery
  upstreamProviderId: string
  upstreamOffer: ProviderOffer
  origins: string[]
  remainingHops: number
}

export type PassthroughResolveResult = {
  /** Wrapped offers keyed by the downstream request's `ref`. */
  offers: Map<string, ProviderOffer[]>
  /** Refs that could not be answered in time (omitted from the resolve response). */
  unanswered: Set<string>
  /** Set when every active upstream provider was busy and nothing resolved. */
  busyRetryAfter: number | null
}

const lowerUuid = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim().toLowerCase() ?? ''
  return UUID_PATTERN.test(trimmed) ? trimmed : null
}

const artistOf = (key: string) => key.split('|')[0] ?? ''
const sameArtist = (a: string, b: string) => a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `)

/** Whether this server can materialize passthrough files locally (requires a managed root). */
export async function canPassthrough(): Promise<boolean> {
  if ((await activeProviders()).length === 0) return false
  const policy = await getAcquisitionPolicy()
  return resolveImportRoot(policy.targetRootId).then(() => true, () => false)
}

/**
 * Resolves recordings missing locally against this server's own active upstream providers
 * within `budgetMs`. Returns short-lived opaque offers stored in `acquisition_provider_offers`.
 */
export async function resolvePassthroughRecordings(
  items: readonly { ref: string; query: ProviderRecordingQuery }[],
  peerKeyId: string,
  trace: { origins: string[]; remainingHops: number },
  budgetMs = DEFAULT_RESOLVE_BUDGET_MS,
): Promise<PassthroughResolveResult> {
  const offers = new Map<string, ProviderOffer[]>()
  const unanswered = new Set<string>()
  if (items.length === 0) return { offers, unanswered, busyRetryAfter: null }
  const providers = await activeProviders()
  if (providers.length === 0 || !(await canPassthrough())) return { offers, unanswered, busyRetryAfter: null }

  const deadline = Date.now() + Math.min(budgetMs, 10_000)
  const pending = new Map(items.map((item) => [item.ref, item.query]))
  let busyProviders = 0
  let maxRetryAfter: number | null = null
  const toStore: { id: string; ref: string; offer: ProviderOffer; payload: PassthroughOfferPayload; expiresAt: Date }[] = []

  for (const provider of providers) {
    if (pending.size === 0) break
    const remainingMs = deadline - Date.now()
    if (remainingMs < MIN_UPSTREAM_CALL_MS) {
      for (const ref of pending.keys()) unanswered.add(ref)
      break
    }
    const batch = [...pending.entries()]
    try {
      const response = await resolveItems(
        provider,
        { items: batch.map(([ref, recording]) => ({ ref, kind: 'recording' as const, recording })) },
        remainingMs,
        trace satisfies ProviderTrace,
      )
      const byRef = new Map(response.items.map((entry) => [entry.ref, usableOffers(entry.offers)]))
      const now = Date.now()
      for (const [ref, query] of batch) {
        const usable = byRef.get(ref)
        if (!usable) {
          unanswered.add(ref)
          continue
        }
        if (usable.length === 0) continue
        const wrapped: ProviderOffer[] = []
        for (const upstreamOffer of usable) {
          const id = newId()
          const upstreamExpiry = upstreamOffer.expiresAt ? Date.parse(upstreamOffer.expiresAt) : Infinity
          const expiresAt = new Date(Math.min(upstreamExpiry, now + PASSTHROUGH_OFFER_TTL_MS))
          const exposed: ProviderOffer = {
            ...upstreamOffer,
            offerId: `offer:${id}`,
            etaSeconds: (upstreamOffer.etaSeconds ?? 5) + 5,
            expiresAt: expiresAt.toISOString(),
          }
          wrapped.push(exposed)
          toStore.push({
            id,
            ref,
            offer: exposed,
            expiresAt,
            payload: {
              query,
              upstreamProviderId: provider.id,
              upstreamOffer,
              origins: trace.origins,
              remainingHops: trace.remainingHops,
            },
          })
        }
        offers.set(ref, wrapped)
        pending.delete(ref)
        unanswered.delete(ref)
      }
    } catch (error) {
      if (!(error instanceof ProviderCallError)) throw error
      if (error.busy) {
        busyProviders += 1
        maxRetryAfter = Math.max(maxRetryAfter ?? 0, error.retryAfterSeconds ?? 5)
      }
      for (const [ref] of batch) unanswered.add(ref)
    }
  }

  if (toStore.length > 0) {
    await db.insert(acquisitionProviderOffers).values(toStore.map((entry) => ({
      id: entry.id,
      peerKeyId,
      kind: 'passthrough_recording' as const,
      payload: entry.payload as unknown as Record<string, unknown>,
      expiresAt: entry.expiresAt,
    })))
  }

  const allBusy = busyProviders === providers.length && offers.size === 0
  return { offers, unanswered, busyRetryAfter: allBusy ? (maxRetryAfter ?? 5) : null }
}

/**
 * Finds an existing recording matching `query` or inserts a minimal catalog stub row so
 * this server's acquisition pipeline can fetch, verify, and cache the audio file.
 */
async function ensureRecordingStub(query: ProviderRecordingQuery): Promise<string> {
  const queryMbid = lowerUuid(query.mbid)
  const isrcs = [...new Set(query.isrcs.map((isrc) => isrc.trim().toUpperCase()).filter(Boolean))]
  const title = query.title.trim() || 'Unknown'
  const artist = query.artist.trim() || 'Unknown'
  const tKey = matchKey(title)
  const mKey = creditKey(artist, title)
  const editionKey = editionFreeKey(title)
  const artistKey = matchKey(artist)

  const lockKey = queryMbid ? `recording:mbid:${queryMbid}` : `recording:credit:${artistKey}|${editionKey}`

  return db.transaction(async (tx) => {
    await lockStubs(tx, 'shared')
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('squirmy:search-stubs:title'), hashtext(${lockKey}))`)

    if (queryMbid) {
      const [byMbid] = await tx.select({ id: recordings.id }).from(recordings).where(eq(recordings.mbid, queryMbid)).limit(1)
      if (byMbid) return byMbid.id
    }
    if (isrcs.length > 0) {
      const byIsrc = await tx.execute<{ id: string; mbid: string | null }>(sql`
        select id, mbid from recordings where isrcs && ${textArray(isrcs)} limit 10`)
      const compatible = byIsrc.find((row) => !queryMbid || !row.mbid || row.mbid.toLowerCase() === queryMbid)
      if (compatible) return compatible.id
    }
    if (editionKey && artistKey) {
      const byTitle = await tx.select({
        id: recordings.id,
        mbid: recordings.mbid,
        matchKey: recordings.matchKey,
        durationMs: recordings.durationMs,
      }).from(recordings).where(eq(recordings.titleKey, tKey)).limit(20)
      const hit = byTitle.find((row) => {
        if (queryMbid && row.mbid && row.mbid.toLowerCase() !== queryMbid) return false
        if (!sameArtist(artistOf(row.matchKey), artistKey)) return false
        if (query.durationMs !== null && row.durationMs !== null && Math.abs(row.durationMs - query.durationMs) > 5_000) return false
        return true
      })
      if (hit) return hit.id
    }

    const id = newId()
    const [inserted] = await tx.insert(recordings).values({
      id,
      mbid: queryMbid,
      title,
      artistCredit: artist,
      durationMs: query.durationMs,
      isrcs,
      titleKey: tKey,
      matchKey: mKey,
    }).onConflictDoNothing({ target: recordings.mbid }).returning({ id: recordings.id })
    if (inserted) return inserted.id
    if (queryMbid) {
      const [existing] = await tx.select({ id: recordings.id }).from(recordings).where(eq(recordings.mbid, queryMbid)).limit(1)
      if (existing) return existing.id
    }
    return id
  })
}

export type PassthroughAcquireResult =
  | { status: 'ready'; file: typeof mediaFiles.$inferSelect }
  | { status: 'failed'; error: string; busy: boolean }
  | { status: 'timeout'; error: string }

/** Loads the best present local file linked to `recordingId` (following merges). */
async function bestFileForRecording(recordingId: string, includeCachedFiles: boolean): Promise<typeof mediaFiles.$inferSelect | null> {
  const resolved = await resolveOne('recordings', recordingId)
  if (!resolved) return null
  const [file] = await db.select().from(mediaFiles).where(and(
    eq(mediaFiles.recordingId, resolved),
    isNull(mediaFiles.missingSince),
    gte(mediaFiles.probeStage, 1),
    includeCachedFiles ? undefined : eq(mediaFiles.cached, false),
  )).orderBy(desc(mediaFiles.lossless), sql`${mediaFiles.bitrate} desc nulls last`, desc(mediaFiles.addedAt), mediaFiles.id).limit(1)
  return file ?? null
}

/**
 * Acquires a passthrough recording via this server's own acquisition pipeline, waiting up
 * to `timeoutMs` for a verified file to land on disk. If the timeout expires while the
 * upstream job is still running, the upstream job continues in the background to warm the cache.
 */
export async function acquirePassthroughRecording(input: {
  peerKeyId: string
  payload: PassthroughOfferPayload
  timeoutMs: number
  signal?: AbortSignal
  onUpstreamJob?: (upstreamJobId: string) => Promise<void>
}): Promise<PassthroughAcquireResult> {
  // Fast path: check whether a local file already satisfies the query (e.g. cached since /resolve).
  const local = await matchLocalRecordings([{ ref: '0', query: input.payload.query }], { includeCachedFiles: true })
  const localOffer = local.get('0')?.[0]
  if (localOffer?.offerId.startsWith('local:file:')) {
    const fileId = localOffer.offerId.slice('local:file:'.length)
    const [file] = await loadDeliverableFiles([fileId], true)
    if (file) return { status: 'ready', file }
  }

  const recordingId = await ensureRecordingStub(input.payload.query)

  // Seed the fresh upstream offer so `acquisition.start` does not need a second resolve call.
  const offerUsable = usableOffers([input.payload.upstreamOffer])
  if (offerUsable.length > 0) {
    await db.insert(acquisitionOffers).values({
      providerId: input.payload.upstreamProviderId,
      recordingId,
      offers: offerUsable,
      resolvedAt: new Date(),
    }).onConflictDoUpdate({
      target: [acquisitionOffers.providerId, acquisitionOffers.recordingId],
      set: { offers: sql`excluded.offers`, resolvedAt: new Date() },
    })
  }

  let upstreamJobId: string
  try {
    const job = await requestTrackForPeer({
      peerKeyId: input.peerKeyId,
      recordingId,
      preferredProviderId: input.payload.upstreamProviderId,
      chain: { origins: input.payload.origins, remainingHops: input.payload.remainingHops },
    })
    upstreamJobId = job.id
    await input.onUpstreamJob?.(job.id)
  } catch (error) {
    if (error instanceof AppError && error.code === 'already_available') {
      const file = await bestFileForRecording(recordingId, true)
      if (file) return { status: 'ready', file }
    }
    if (error instanceof AppError) {
      return { status: 'failed', error: error.message, busy: error.status === 429 }
    }
    throw error
  }

  const deadline = Date.now() + input.timeoutMs
  for (;;) {
    if (input.signal?.aborted) {
      return { status: 'failed', error: 'Server is shutting down', busy: true }
    }
    const resolvedId = (await resolveOne('recordings', recordingId)) ?? recordingId
    if ((await ownedRecordings([resolvedId])).has(resolvedId)) {
      const file = await bestFileForRecording(resolvedId, true)
      if (file) return { status: 'ready', file }
    }

    const job = await loadJob(upstreamJobId)
    if (!job) {
      return { status: 'failed', error: 'Upstream acquisition job disappeared', busy: false }
    }
    if (job.completedAt !== null) {
      // Recheck ownership once after completion (the file may have merged into another row).
      const finalId = (await resolveOne('recordings', recordingId)) ?? recordingId
      if ((await ownedRecordings([finalId])).has(finalId)) {
        const file = await bestFileForRecording(finalId, true)
        if (file) return { status: 'ready', file }
      }
      if ((await stillWorking([finalId])).size === 0) {
        return {
          status: 'failed',
          error: job.error ?? 'Upstream provider could not supply this track',
          busy: saysBusy({ error: job.error }),
        }
      }
    }

    if (Date.now() >= deadline) {
      if (job.status === 'resolving' && saysBusy({ error: job.error })) {
        return { status: 'failed', error: job.error ?? 'Upstream provider is busy', busy: true }
      }
      return {
        status: 'timeout',
        error: `Upstream provider did not deliver within ${Math.round(input.timeoutMs / 1000)} seconds`,
      }
    }

    await sleep(Math.min(POLL_INTERVAL_MS, Math.max(10, deadline - Date.now())))
  }
}
