/**
 * The life cycle of an acquisition job:
 *
 *   resolving ─▶ queued ─▶ downloading ─▶ importing ─▶ completed
 *       │           │           │             └──────▶ failed
 *       └───────────┴───────────┴──▶ failed | rejected
 *
 * - **resolving**: `acquisition.start` asks the providers in priority order for offers
 *   (fresh cached ones first), picks one, waits for a free slot at the provider
 *   (`maxConcurrent`) and calls `POST /acquire` with the delivery URLs and a token for this
 *   job only. Jobs waiting for a slot take it by origin (`play`, then `prefetch`,
 *   `download`, `library`), oldest first within one. A provider that declines makes the
 *   job `rejected`; one that says it is busy (or is rate limited, at any step before files
 *   arrive) gets the job again later, with no miss and nothing counted against it.
 * - **queued → downloading**: the provider accepted; the first upload makes it downloading.
 *   Files stream into an import of kind `acquisition`.
 * - **importing**: the provider posted `complete`; the import is committed and
 *   `acquisition.finish` waits for it, then checks the delivery against the request
 *   (verify.ts). Files that are what was asked for are placed on the album they were
 *   requested from (place.ts) while the import runs, so the import files them.
 *
 * A **holding job** fetches a file a provider keeps for the operator (holdings.ts): it is
 * made with that provider and the offer stored with the holding, so it asks no provider
 * for offers, any user who can play the collection may start it, and its failure records
 * no miss: the holding is left alone for a few minutes instead.
 *
 * One job per format is in flight per recording or album: the `idempotency_key` is
 * `recording:<id>` or `album:<id>`, with a suffix for a requested tier. It gets the job id
 * appended when it ends. Every status
 * change publishes `acquisition.updated`; the end of a job tells the playback sessions
 * (outcomes.ts). `acquisition.sweep` fails jobs past the policy's timeout, polls providers
 * that went quiet, and restarts the step a lost pg-boss job was doing, so nothing waits
 * forever after a restart.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import { ProviderOffer, queryKeys, type AcquisitionJobStatus, type AcquisitionOrigin, type AudioTier, type EntryFailure, type ProviderAlbumQuery } from '@squirmy/contracts'
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core'
import { getConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { acquisitionJobs, users } from '../../database/schema.js'
import { enqueue } from '../../jobs/index.js'
import { randomToken, hashToken } from '../../lib/crypto.js'
import { AppError, conflict, forbidden, notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { invalidate, publish } from '../../realtime/index.js'
import { resolveMerged, resolveOne } from '../catalog/redirects.js'
import { uuidArray } from '../catalog/sql.js'
import { commitImport, createImport, failImport, getImport, importCopies, refileImport } from '../imports/index.js'
import { incomingFolder, resolveImportRoot } from '../imports/service.js'
import { albumWithTracks, ownedRecordings, providerAlbumQuery } from './catalog.js'
import { acquire, busyWaitSeconds, jobStatus, ProviderCallError, resolveItems, saysBusy, type ProviderTrace } from './client.js'
import { announceOutcome, stillWorking } from './outcomes.js'
import { discardUnrequested, evictWhenOver } from './evict.js'
import { backOffHolding, coveredHoldings, HOLDING_RETRY_MS, isHoldingCovered } from './holdings.js'
import { placeDelivery } from './place.js'
import { deliveryUrls, getAcquisitionPolicy } from './policy.js'
import { noteProviderDelivered, noteProviderFailure, recordProviderFailure } from './health.js'
import { currentMisses } from './misses.js'
import { activeProviders, noteProviderError, providerEndpoint, providerSupportsTier, requestHoldingsSync, type ActiveProvider } from './providers.js'
import { repairDeliveries } from './repair.js'
import { announceAvailability, expireCaches, recordingOffers, recordMisses, usableOffers, type RecordingTarget } from './resolve.js'
import { isMultichannelOffer, jobTier, offerMatchesTier, offerQuality, requestedTier } from './tiers.js'
import { sweepProviderServer } from './server-jobs.js'
import { verifyDelivery } from './verify.js'

export type JobRow = typeof acquisitionJobs.$inferSelect
/** `attempt` counts the times the provider said it was busy, for the backoff. */
export type StartJob = { jobId: string; attempt?: number; upcoming?: readonly RecordingTarget[] }
/** `heard`: an earlier run stopped watching the import once every recording had been announced ready. */
export type FinishJob = { jobId: string; heard?: boolean }

/** Statuses in which the provider may still deliver files. */
export const DELIVERING: AcquisitionJobStatus[] = ['resolving', 'queued', 'downloading']

const timing = {
  /** How often `acquisition.finish` looks at the import; a usable file is announced this soon. */
  pollMs: 250,
  /** A job without uploads or completion for this long has its provider polled. */
  quietMs: 60_000,
  /** A job resolving this long without progress has its start job queued again. */
  stuckMs: 2 * 60_000,
  /** How long a job waiting for a free slot at its provider waits before trying again. */
  slotWaitSeconds: 5,
  /** The longest wait after a provider said it was busy; the waits double up to it. */
  busyWaitMaxSeconds: 60,
  /** How far back the sweep looks for deliveries that are not on their album yet. */
  recentMs: 2 * 60 * 60_000,
  /**
   * Unfinished jobs a member with `canAcquire` may have at once; admins have no limit.
   * Room for a long queue fetched ahead and a few albums fetched track by track, while a
   * script (or a stolen session) asking for every search result is stopped early.
   */
  memberJobLimit: 100,
}

/** Start order of waiting jobs: what is playing first, then what plays next, then the rest. */
const ORIGIN_RANK: Record<AcquisitionOrigin, number> = { play: 0, prefetch: 1, download: 2, library: 3 }
const originRank = (column: SQL | typeof acquisitionJobs.origin) =>
  sql`(case ${column} when 'play' then 0 when 'prefetch' then 1 when 'download' then 2 else 3 end)`

/** Overrides the job timings in tests. */
export function configureAcquisition(options: Partial<typeof timing>) {
  Object.assign(timing, options)
}

function report(error: unknown) {
  if (getConfig().LOG_LEVEL !== 'silent') console.error('[acquisition]', error)
}

export async function loadJob(jobId: string): Promise<JobRow | null> {
  const [row] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.id, jobId))
  return row ?? null
}

/** Sends `acquisition.updated` to whoever asked and to admins. */
async function announce(job: JobRow) {
  const event = { type: 'acquisition.updated' as const, jobId: job.id, trackId: job.recordingId, status: job.status }
  await publish(job.requestedBy ? [{ user: job.requestedBy }, 'admins'] : 'admins', event)
}

/** Updates a job that is in one of `from`, announcing a status change. Null when it was not. */
async function transition(jobId: string, from: AcquisitionJobStatus[], set: PgUpdateSetSource<typeof acquisitionJobs>, also?: SQL): Promise<JobRow | null> {
  const [row] = await db.update(acquisitionJobs).set({ ...set, updatedAt: new Date() })
    .where(and(eq(acquisitionJobs.id, jobId), inArray(acquisitionJobs.status, from), also)).returning()
  if (row && set.status) await announce(row)
  return row ?? null
}

/** Marks a delivering job as still alive, so the sweep does not poll its provider. */
export async function touchJob(jobId: string) {
  await db.update(acquisitionJobs).set({ updatedAt: new Date() }).where(and(eq(acquisitionJobs.id, jobId), isNull(acquisitionJobs.completedAt)))
}

type Ending = {
  status: 'completed' | 'failed' | 'rejected'
  error?: string | null
  /** Requested recordings the delivery satisfied. */
  ready?: string[]
  /** Recordings the provider could not supply; they get a miss. */
  missed?: string[]
  /** The provider is failing (health.ts): sessions waiting on the job pause with a reason. */
  outage?: boolean
  /** Failure attributable to the provider, counted with any provisional misses. */
  providerFailure?: string
  /**
   * Why the recordings that are not ready failed, for the sessions waiting on them. Left
   * out: `outage` with `outage`, else `unavailable` for the missed ones (the provider does
   * not have them) and `error` for the rest.
   */
  cause?: EntryFailure
}

export type HoldingRetryJob = { fileId: string }

/**
 * The `acquisition.holding-retry` job, queued when a failed fetch left a holding alone for a
 * while: tells every client its track plays again. Nothing to say when the holding is gone
 * or failed again since (that failure queued a job of its own).
 */
export async function announceHoldingRetry({ fileId }: HoldingRetryJob): Promise<void> {
  const [holding] = await db.execute<{ recordingId: string | null; waiting: boolean }>(sql`
    select f.recording_id as "recordingId", coalesce(h.retry_after > now(), false) as waiting
    from acquisition_holdings h join media_files f on f.id = h.file_id
    where h.file_id = ${fileId}`)
  if (!holding?.recordingId || holding.waiting) return
  await announceAvailability([holding.recordingId])
}

/**
 * Ends a job once: frees its idempotency key, fails an import still receiving, records
 * misses, and tells the sessions which recordings are ready and which failed (those not
 * ready, unless another job is still working on them).
 */
export async function finishJob(jobId: string, ending: Ending): Promise<JobRow | null> {
  const ended = await db.transaction(async (tx) => {
    // Provider changes serialize the streak with its provisional misses. Lock the provider
    // first, since deleting it locks that row before cascading to the job and its misses.
    const [provider] = await tx.execute(sql`
      select p.id from acquisition_providers p
      join acquisition_jobs j on j.provider_id = p.id
      where j.id = ${jobId} and j.completed_at is null
      for no key update of p`)
    if (!provider) return null
    const [row] = await tx.update(acquisitionJobs).set({
      status: ending.status,
      error: ending.error?.slice(0, 1000) ?? null,
      completedAt: new Date(),
      updatedAt: new Date(),
      idempotencyKey: sql`${acquisitionJobs.idempotencyKey} || ':' || ${acquisitionJobs.id}`,
    }).where(and(eq(acquisitionJobs.id, jobId), isNull(acquisitionJobs.completedAt))).returning()
    if (!row) return null

    const targetTier = requestedTier(row)
    const health = ending.providerFailure && !targetTier
      ? await recordProviderFailure(tx, row.providerId, ending.providerFailure, row.recordingIds)
      : { outage: false, restored: [] }
    const ready = ending.ready ?? []
    if (ending.status === 'completed' && ready.length > 0) await noteProviderDelivered(tx, row.providerId, row.deliveredAt)
    if (targetTier) {
      await announceOutcome({ ready }, tx)
      const notReady = row.recordingIds.filter((id) => !ready.includes(id))
      return { row, ready, missed: [], failed: [], restored: [], tierFallback: notReady, staleHolding: false, backedOff: false }
    }
    // What the provider could not supply. A holding earns no miss for it: its provider
    // listed it, so it is asked again after a short wait rather than hidden for a day.
    const lacking = health.outage ? [] : ending.missed ?? []
    const missed = row.holdingFileId ? [] : lacking
    await recordMisses(tx, row.providerId, 'recording', missed, ending.error ?? 'Not delivered')
    const notReady = row.recordingIds.filter((id) => !ready.includes(id))
    const working = await stillWorking(notReady, null, row.id, tx)
    const unresolved = notReady.filter((id) => !working.has(id))
    // A track that already has another file on disk (e.g. Dolby Atmos) falls back to playing it
    // instead of failing when a default stereo fetch could not supply a stereo copy.
    const existingFallback = await ownedRecordings(unresolved, null, { executor: tx })
    const readyWithFallback = [...ready, ...unresolved.filter((id) => existingFallback.has(id))]
    const failed = unresolved.filter((id) => !existingFallback.has(id))
    const cause = health.outage || ending.outage ? 'outage' : ending.cause
    let staleHolding = false
    let backedOff = false
    if (row.holdingFileId && ending.status !== 'completed' && cause !== 'outage') {
      staleHolding = ending.status === 'rejected' || lacking.length > 0
      await backOffHolding(tx, row.holdingFileId)
      backedOff = true
    }
    if (cause) await announceOutcome({ ready: readyWithFallback, failed, cause }, tx)
    else {
      await announceOutcome({ ready: readyWithFallback, failed: failed.filter((id) => lacking.includes(id)), cause: 'unavailable' }, tx)
      await announceOutcome({ failed: failed.filter((id) => !lacking.includes(id)), cause: 'error' }, tx)
    }
    return { row, ready: readyWithFallback, missed, failed, restored: health.restored, tierFallback: [] as string[], staleHolding, backedOff }
  })
  if (!ended) return null
  const { row, ready, missed, failed, restored, tierFallback, staleHolding, backedOff } = ended
  const targetTier = requestedTier(row)
  if (targetTier && ending.providerFailure) await noteProviderError(row.providerId, ending.providerFailure).catch(report)
  if (row.importId && ending.status !== 'completed') {
    await failImport(row.importId, ending.error ?? 'The acquisition ended').catch((error: unknown) => {
      if (!(error instanceof AppError)) throw error
    })
  }
  if (targetTier && tierFallback.length > 0) {
    await settleTierFallback(row, tierFallback, ending.cause ?? (ending.outage ? 'outage' : 'unavailable')).catch(report)
  }
  // Every list showing these learns their availability now, whatever it turned out to be: a
  // song the provider lacks (`unavailable`, with a miss stored by this job or by the resolve
  // that looked for an offer) turns gray where it is; one that failed for an outage or an
  // error stays as it was.
  await announceAvailability([...ready, ...missed, ...failed, ...restored])
  await announce(row)
  // The provider did not deliver what it listed: what changed in its listing is read, which
  // writes the item anew when its version changed or removes it when it is gone. An item
  // listed as before keeps its wait.
  if (staleHolding) await requestHoldingsSync(row.providerId).catch(report)
  // Its track was just announced as not playable; once the wait is over it is again, and
  // nothing else would say so.
  if (backedOff && row.holdingFileId) {
    await enqueue('acquisition.holding-retry', { fileId: row.holdingFileId } satisfies HoldingRetryJob, { startAfter: Math.ceil(HOLDING_RETRY_MS / 1000) + 1 }).catch(report)
  }
  if (targetTier && row.albumId) await invalidate('all', [queryKeys.album(row.albumId)])
  // Its slot is free: the job first in line takes it now rather than at its next poll.
  await wakeWaiting(row.providerId).catch(report)
  if (ending.status === 'completed') {
    await evictWhenOver().catch(report)
    if (targetTier !== 'dolby_atmos') await fetchAtmosCompanion(row).catch(report)
  }
  return row
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/** The unfinished job covering a recording, if any. */
async function activeJobFor(recordingId: string, targetTier: AudioTier | null, excludeJobId?: string): Promise<JobRow | null> {
  const [row] = await db.select().from(acquisitionJobs)
    .where(and(
      isNull(acquisitionJobs.completedAt),
      jobMatchesTier(targetTier),
      excludeJobId ? sql`${acquisitionJobs.id} <> ${excludeJobId}` : undefined,
      sql`${acquisitionJobs.recordingIds} @> array[${recordingId}]::uuid[]`,
    ))
    .orderBy(acquisitionJobs.id).limit(1)
  return row ?? null
}

/** `fetches`: an admin or a member with `canAcquire`, who may have providers asked for music the operator does not hold. */
type Requester = { id: string; admin: boolean; fetches: boolean; providers: ActiveProvider[] }

/**
 * Checks that a user may fetch. Starting a job also needs an active provider and a root
 * to file it in. Listing formats can show an empty list and needs no import root.
 * Runs before anything about other users' jobs is looked at, so a member who may not fetch
 * learns nothing about who is fetching what. With `holding` the fetch is of a file a provider
 * keeps for the operator, which is part of the collection: any enabled user may start it.
 */
export async function checkRequest(userId: string, { listFormats = false, holding = false } = {}): Promise<Requester> {
  const [user] = await db.select({ role: users.role, canAcquire: users.canAcquire, disabledAt: users.disabledAt }).from(users).where(eq(users.id, userId))
  if (!user || user.disabledAt || !(holding || user.canAcquire || user.role === 'admin')) {
    throw forbidden('Fetching music on demand is not enabled for your account', 'acquire_not_allowed')
  }
  const providers = await activeProviders()
  if (!listFormats) {
    if (providers.length === 0) throw notFound('No acquisition provider is set up', 'not_available')
    await resolveImportRoot((await getAcquisitionPolicy()).targetRootId)
  }
  return { id: userId, admin: user.role === 'admin', fetches: user.canAcquire || user.role === 'admin', providers }
}

/**
 * Fails with `acquire_limit_reached` (429) when a member already has `memberJobLimit`
 * unfinished jobs. Joining a job already in flight costs nothing and is never refused.
 */
async function checkJobLimit(requester: Requester) {
  if (requester.admin) return
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(acquisitionJobs)
    .where(and(eq(acquisitionJobs.requestedBy, requester.id), isNull(acquisitionJobs.completedAt)))
  if ((row?.count ?? 0) >= timing.memberJobLimit) {
    throw new AppError(429, 'acquire_limit_reached', 'Too many fetches are running for your account. Try again when some have finished.')
  }
}

/**
 * Moves an unfinished job up to `origin` when that starts sooner: pressing play on a track
 * that is being fetched for a library save makes it the next to start.
 */
async function promote(job: JobRow, origin: AcquisitionOrigin): Promise<JobRow> {
  if (ORIGIN_RANK[origin] >= ORIGIN_RANK[job.origin]) return (await loadJob(job.id)) ?? job
  const [row] = await db.update(acquisitionJobs).set({ origin })
    .where(and(eq(acquisitionJobs.id, job.id), isNull(acquisitionJobs.completedAt), sql`${originRank(acquisitionJobs.origin)} > ${ORIGIN_RANK[origin]}`))
    .returning()
  return row ?? (await loadJob(job.id)) ?? job
}

/** Providers without a miss that counts (misses.ts) for at least one of the recordings, in priority order. */
async function candidates(providers: readonly ActiveProvider[], recordingIds: readonly string[], targetTier: AudioTier | null): Promise<ActiveProvider[]> {
  if (targetTier) return providers.filter((provider) => providerSupportsTier(provider, targetTier))
  const misses = await currentMisses(recordingIds)
  return providers.filter((provider) => recordingIds.some((id) => !misses.some((miss) => miss.providerId === provider.id && miss.id === id)))
}

type NewJob = {
  userId: string | null
  peerKeyId?: string | null
  peerChain?: { origins: string[]; remainingHops: number } | null
  providerId: string
  recordingId: string | null
  albumId: string | null
  recordingIds: string[]
  origin: AcquisitionOrigin
  tier: AudioTier | null
  /** A holding job: the holding's file row and the offer stored with it. */
  holding?: { fileId: string; offer: ProviderOffer }
}

const jobMatchesTier = (tier: AudioTier | null) => sql`${jobTier('acquisition_jobs')} is not distinct from ${tier}`
const tierSuffix = (tier: AudioTier | null) => tier ? `:${tier}` : ''

/**
 * Inserts a job and queues its start in one transaction, or returns the job already in
 * flight for the same target.
 */
async function createJob(input: NewJob, upcoming?: readonly RecordingTarget[]): Promise<JobRow> {
  const target = input.recordingId ? `recording:${input.recordingId}` : `album:${input.albumId}`
  const key = target + tierSuffix(input.tier)
  for (;;) {
    const created = await db.transaction(async (tx) => {
      const id = newId()
      const [row] = await tx.insert(acquisitionJobs).values({
        id, providerId: input.providerId, requestedBy: input.userId, peerKeyId: input.peerKeyId ?? null, peerChain: input.peerChain ?? null,
        recordingId: input.recordingId, albumId: input.albumId,
        recordingIds: input.recordingIds, status: 'resolving', idempotencyKey: key, origin: input.origin,
        tier: input.tier, spatial: input.tier === 'dolby_atmos' ? 'dolby_atmos' : null,
        holdingFileId: input.holding?.fileId ?? null, offer: input.holding?.offer ?? null,
      }).onConflictDoNothing({ target: acquisitionJobs.idempotencyKey }).returning()
      if (!row) return undefined
      if (input.holding) {
        // Revalidate after taking the unique key: a concurrent finishJob that just backed
        // off this holding committed before our insert could succeed.
        const covered = input.recordingId !== null
          && await isHoldingCovered(tx, { fileId: input.holding.fileId, providerId: input.providerId, recordingId: input.recordingId })
        if (!covered) throw notFound('No provider can supply this track right now', 'not_available')
      }
      await enqueue<StartJob>('acquisition.start', { jobId: id, upcoming }, { singletonKey: id, tx })
      return row
    })
    if (created) {
      await announce(created)
      return created
    }
    const [existing] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.idempotencyKey, key))
    if (existing) return promote(existing, input.origin)
    // The other job finished between the insert and the read, freeing the key again.
  }
}

/**
 * When a playback/prefetch fetch for a specific tier ends without delivering some recordings:
 * wait if another job is still working on that same tier (e.g. an album-level Atmos fallback),
 * otherwise notify sessions of the tier-specific failure so they walk the user's remaining
 * `audioFormats` priority rules (falling back to the next acquirable tier or an owned copy
 * before failing the entry).
 */
async function settleTierFallback(row: JobRow, recordingIds: readonly string[], cause: EntryFailure) {
  const targetTier = requestedTier(row)
  if (!targetTier) return
  const stillFetchingTier = await stillWorking(recordingIds, targetTier, row.id)
  const unresolved = recordingIds.filter((id) => !stillFetchingTier.has(id))
  if (unresolved.length === 0) return
  await announceOutcome({ failed: unresolved, cause, tier: targetTier })
}

/**
 * Starts fetching a recording for a user, or returns the job already fetching it (moved up
 * to `origin` when that starts sooner). `origin` defaults to `library`, an explicit request;
 * playback passes `play` or `prefetch`. The cache limit never refuses a request: delivered
 * files beyond it are evicted (evict.ts). Fails with `track_not_found`, `already_available`,
 * `acquire_not_allowed`, `not_available` or `acquire_limit_reached`.
 *
 * A recording with a covered holding, asked for in no particular format, becomes a holding
 * job, for any enabled user.
 */
export async function requestTrack(
  userId: string,
  recordingId: string,
  albumId: string | null,
  origin: AcquisitionOrigin = 'library',
  upcoming?: readonly RecordingTarget[],
  targetTier: AudioTier | null = null,
  options: { stereoOnly?: boolean; excludeJobId?: string } = {},
): Promise<JobRow> {
  const target = await resolveOne('recordings', recordingId)
  if (!target) throw notFound('No such track', 'track_not_found')
  if ((await ownedRecordings([target], targetTier, { stereoOnly: !targetTier && Boolean(options.stereoOnly) })).size > 0) {
    throw conflict('The server already has this track', 'already_available')
  }
  const album = albumId ? await resolveOne('albums', albumId) : null
  // A request for a particular format is an ordinary fetch, which may bring another copy.
  const holding = targetTier ? undefined : (await coveredHoldings([target], { albumId: album })).get(target)
  const requester = await checkRequest(userId, { holding: holding !== undefined })
  const existing = await activeJobFor(target, targetTier, options.excludeJobId)
  if (existing) return promote(existing, origin)
  await checkJobLimit(requester)
  if (holding) {
    // On the holding's own album, so the delivered file is placed where the holding is (place.ts).
    return createJob({
      userId, providerId: holding.providerId, recordingId: target, albumId: holding.albumId ?? album, recordingIds: [target], origin, tier: null,
      holding: { fileId: holding.fileId, offer: holding.offer },
    }, upcoming)
  }
  const providers = (await candidates(requester.providers, [target], targetTier))
    .filter((provider) => !targetTier || provider.capabilities.kinds.includes('recording'))
  if (providers.length === 0) throw notFound('No provider can supply this track right now', 'not_available')
  return createJob({ userId, providerId: providers[0]!.id, recordingId: target, albumId: album, recordingIds: [target], origin, tier: targetTier }, upcoming)
}

/**
 * Starts or joins a recording fetch on behalf of a downstream peer Squirmy instance
 * (passthrough). Runs without a user account, requires an active provider and managed root,
 * and propagates `chain` headers to upstream providers for loop prevention.
 */
export async function requestTrackForPeer(input: {
  peerKeyId: string
  recordingId: string
  albumId?: string | null
  preferredProviderId?: string | null
  chain: { origins: string[]; remainingHops: number }
}): Promise<JobRow> {
  const target = await resolveOne('recordings', input.recordingId)
  if (!target) throw notFound('No such track', 'track_not_found')
  if ((await ownedRecordings([target])).size > 0) throw conflict('The server already has this track', 'already_available')
  const providers = await activeProviders()
  if (providers.length === 0) throw notFound('No acquisition provider is set up', 'not_available')
  await resolveImportRoot((await getAcquisitionPolicy()).targetRootId)
  const existing = await activeJobFor(target, null)
  if (existing) return promote(existing, 'play')
  const available = await candidates(providers, [target], null)
  if (available.length === 0) throw notFound('No provider can supply this track right now', 'not_available')
  const chosen = available.find((provider) => provider.id === input.preferredProviderId) ?? available[0]!
  const album = input.albumId ? await resolveOne('albums', input.albumId) : null
  return createJob({
    userId: null,
    peerKeyId: input.peerKeyId,
    peerChain: input.chain,
    providerId: chosen.id,
    recordingId: target,
    albumId: album,
    recordingIds: [target],
    origin: 'play',
    tier: null,
  })
}

/**
 * Starts fetching an album's missing tracks: one job when a provider takes albums whole,
 * else one per track (tracks no provider can supply are skipped). Tracks another job is
 * already fetching are left out, so playing an album and then saving it does not fetch the
 * playing tracks twice. Fails like `requestTrack`; a member who reaches the job limit part
 * way through keeps the jobs already made. Tracks with a covered holding each get a holding
 * job, for any enabled user; a user who may not fetch gets those and nothing else.
 */
export async function requestAlbum(
  userId: string,
  albumId: string,
  origin: AcquisitionOrigin = 'library',
  targetTier: AudioTier | null = null,
  options: { excludeJobId?: string; wholeOnly?: boolean } = {},
): Promise<JobRow[]> {
  const target = await resolveOne('albums', albumId)
  const found = target ? await albumWithTracks(target, targetTier) : null
  if (!found) throw notFound('No such album', 'album_not_found')
  const everyUnowned = found.tracks.filter((track) => !track.owned).map((track) => track.recordingId)
  if (everyUnowned.length === 0) throw conflict('The server already has this album', 'already_available')
  // Tracks a provider keeps as holdings are fetched from it one by one, as the files it
  // holds, for any user; only the rest is asked of providers, for a user who may fetch.
  const held = targetTier || options.wholeOnly ? new Map<string, unknown>() : await coveredHoldings(everyUnowned, { albumId: found.album.id })
  const requester = await checkRequest(userId, { holding: held.size > 0 })
  const jobs: JobRow[] = []
  for (const recordingId of everyUnowned.filter((id) => held.has(id))) {
    try {
      jobs.push(await requestTrack(userId, recordingId, found.album.id, origin))
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      if (error.code === 'acquire_limit_reached' && jobs.length > 0) return jobs
      if (error.code !== 'not_available' && error.code !== 'already_available') throw error
    }
  }
  const unowned = everyUnowned.filter((id) => !held.has(id))
  if (unowned.length === 0 || !requester.fetches) {
    if (jobs.length > 0) return jobs
    throw notFound('No provider can supply this album right now', 'not_available')
  }
  const [existing] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.idempotencyKey, `album:${found.album.id}${tierSuffix(targetTier)}`))
  if (existing) return [...jobs, await promote(existing, origin)]
  const inFlight = await stillWorking(unowned, targetTier, options.excludeJobId)
  let missing = unowned.filter((id) => !inFlight.has(id))
  if (missing.length === 0) {
    const active = await db.select().from(acquisitionJobs).where(and(isNull(acquisitionJobs.completedAt), jobMatchesTier(targetTier), sql`${acquisitionJobs.recordingIds} && ${uuidArray(unowned)}`))
      .orderBy(acquisitionJobs.id)
    if (active.length > 0) return [...jobs, ...await Promise.all(active.map((job) => promote(job, origin)))]
    const ownedNow = await ownedRecordings(unowned, targetTier)
    missing = unowned.filter((id) => !ownedNow.has(id))
    if (missing.length === 0) {
      if (jobs.length > 0) return jobs
      throw conflict('The server already has this album', 'already_available')
    }
  }
  const providers = await candidates(requester.providers, missing, targetTier)
  if (providers.length === 0) {
    if (jobs.length > 0) return jobs
    throw notFound('No provider can supply this album right now', 'not_available')
  }
  await checkJobLimit(requester)
  const whole = providers.find((provider) => provider.capabilities.kinds.includes('album'))
  if (whole) return [...jobs, await createJob({ userId, providerId: whole.id, recordingId: null, albumId: found.album.id, recordingIds: missing, origin, tier: targetTier })]
  if (options.wholeOnly) throw notFound('No provider can supply this album right now', 'not_available')
  for (const recordingId of missing) {
    try {
      jobs.push(await requestTrack(userId, recordingId, found.album.id, origin, undefined, targetTier))
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      if (error.code === 'acquire_limit_reached' && jobs.length > 0) break
      if (error.code !== 'not_available') throw error
    }
  }
  if (jobs.length === 0) throw notFound('No provider can supply this album right now', 'not_available')
  return jobs
}

/** A successful stereo fetch can ask for an additional copy at library priority. */
async function fetchAtmosCompanion(job: JobRow) {
  if (!job.requestedBy || !(await getAcquisitionPolicy()).fetchDolbyAtmos) return
  try {
    if (job.recordingId) await requestTrack(job.requestedBy, job.recordingId, job.albumId, 'library', undefined, 'dolby_atmos')
    else if (job.albumId) await requestAlbum(job.requestedBy, job.albumId, 'library', 'dolby_atmos')
  } catch (error) {
    if (!(error instanceof AppError)) throw error
  }
}

// ---------------------------------------------------------------------------
// Starting: choosing an offer and handing it to the provider
// ---------------------------------------------------------------------------

/**
 * The offer to take: priced and expired offers never; stereo (<= 2 channels) before
 * multichannel unless Dolby Atmos was explicitly requested; then lossless first when the
 * policy prefers it (lossy first otherwise, to keep files small); then the highest quality
 * (sample rate × bit depth for lossless, bitrate for lossy).
 */
export function chooseOffer(offers: readonly ProviderOffer[], preferLossless: boolean, targetTier: AudioTier | null = null): ProviderOffer | null {
  const matching = usableOffers(offers).filter((offer) => offerMatchesTier(offer, targetTier))
  if (targetTier) {
    return matching.sort((a, b) =>
      (targetTier === 'dolby_atmos' ? 0 : Number(isMultichannelOffer(a)) - Number(isMultichannelOffer(b)))
      || offerQuality(b, targetTier) - offerQuality(a, targetTier))[0] ?? null
  }
  const quality = (offer: ProviderOffer) => offer.lossless ? (offer.sampleRate ?? 44_100) * (offer.bitDepth ?? 16) : offer.bitrate ?? 0
  const ranked = matching.sort((a, b) =>
    Number(isMultichannelOffer(a)) - Number(isMultichannelOffer(b))
    || (a.lossless === b.lossless ? 0 : (a.lossless === preferLossless ? -1 : 1))
    || quality(b) - quality(a))
  return ranked[0] ?? null
}

/**
 * The album as a provider is asked for it: the whole track list, so it can tell the edition
 * apart, with the tracks the job does not need (the server has them, or another job is
 * fetching them) marked `wanted: false`.
 */
async function albumQuery(albumId: string, recordingIds: readonly string[], targetTier: AudioTier | null): Promise<ProviderAlbumQuery | null> {
  const found = await albumWithTracks(albumId, targetTier)
  if (!found) return null
  const resolved = await resolveMerged('recordings', recordingIds)
  const needed = new Set(recordingIds.map((id) => resolved.get(id) ?? id))
  return providerAlbumQuery(found, (track) => !track.owned && needed.has(track.recordingId) ? undefined : false)
}

type NoChoice = {
  reason: string
  outage?: boolean
  /** `unavailable`: every provider asked answered without an offer; `outage`: one could not be asked. */
  cause?: EntryFailure
  /** A provider was too busy to answer and none had an offer: ask again later. */
  busy?: { retryAfterSeconds: number | null }
}

/**
 * Asks providers in priority order for the job's offers; the first with a usable one wins.
 * A provider too busy to answer is skipped without counting against it; when no other has
 * an offer, the job waits for it (`busy`) rather than failing.
 */
async function chooseProvider(job: JobRow, upcoming?: readonly RecordingTarget[]): Promise<{ provider: ActiveProvider; offer: ProviderOffer } | NoChoice> {
  const { preferLossless } = await getAcquisitionPolicy()
  const isAlbum = job.recordingId === null
  const targetTier = requestedTier(job)
  const trace: ProviderTrace | undefined = job.peerChain ?? undefined
  const providers = (await candidates(await activeProviders(), job.recordingIds, targetTier))
    .filter((provider) => isAlbum ? provider.capabilities.kinds.includes('album') : !targetTier || provider.capabilities.kinds.includes('recording'))
  let reason = 'No provider has a free offer for it'
  let outage = false
  let unreachable = false
  let busy: NoChoice['busy']
  for (const provider of providers) {
    let offers: ProviderOffer[]
    try {
      if (isAlbum) {
        const album = await albumQuery(job.albumId!, job.recordingIds, targetTier)
        if (!album) return { reason: 'The album no longer exists' }
        const response = await resolveItems(provider, { items: [{ ref: 'album', kind: 'album', album }] }, undefined, trace)
        offers = usableOffers(response.items.find((item) => item.ref === 'album')?.offers ?? [])
      } else {
        offers = await recordingOffers(provider, job.recordingId!, job.albumId, upcoming, targetTier, trace)
      }
    } catch (error) {
      if (!(error instanceof ProviderCallError)) throw error
      if (error.busy) {
        busy = { retryAfterSeconds: Math.max(busy?.retryAfterSeconds ?? 0, error.retryAfterSeconds ?? 0) || null }
        continue
      }
      if (targetTier) await noteProviderError(provider.id, error.message)
      else outage = await noteProviderFailure(provider.id, error.message, job.recordingIds)
      unreachable = true
      reason = `${provider.name}: ${error.message}`
      continue
    }
    const offer = chooseOffer(offers, preferLossless, targetTier)
    if (offer) return { provider, offer }
    outage = false
  }
  // A provider that could not be asked may have it: the listener is told fetching is down
  // rather than that the song is missing.
  return { reason, outage, busy, cause: outage || unreachable ? 'outage' : 'unavailable' }
}

/**
 * `acquisition.start`: picks an offer (once; it is kept on the job), waits for a slot at the
 * provider, and calls `POST /acquire` with a fresh job token. Only the token's hash is
 * stored. A run that finds the job past `resolving` does nothing, and a concurrent duplicate
 * loses the claim on the token.
 */
export async function startJob(jobId: string, attempt = 0, upcoming?: readonly RecordingTarget[]) {
  let job = await loadJob(jobId)
  if (!job || job.status !== 'resolving') return
  const providers = await activeProviders()
  const targetTier = requestedTier(job)
  let provider = job.offer ? providers.find((candidate) => candidate.id === job!.providerId && (!targetTier || providerSupportsTier(candidate, targetTier))) : undefined
  let offer = provider ? ProviderOffer.safeParse(job.offer).data : undefined
  if (job.holdingFileId && (!provider || !offer)) {
    // Only the provider that keeps the file can deliver it; no other is asked in its place.
    await finishJob(jobId, { status: 'failed', error: 'The provider that holds this track is not available', cause: 'outage' })
    return
  }
  if (!provider || !offer || (!job.holdingFileId && !offerMatchesTier(offer, targetTier))) {
    const choice = await chooseProvider(job, job.origin === 'prefetch' ? upcoming : undefined)
    if ('reason' in choice && choice.busy) {
      await retryWhenFree(jobId, attempt, choice.busy.retryAfterSeconds, upcoming)
      return
    }
    if ('reason' in choice) {
      if (job.recordingId === null) {
        if (job.origin === 'library' || job.origin === 'download') {
          await fetchTracksInstead(job, choice.reason)
        } else {
          await finishJob(jobId, { status: 'failed', error: choice.reason, outage: choice.outage, cause: choice.cause })
        }
      } else {
        // When a playback/prefetch per-recording tier resolve had no matching offer, try an
        // album-level job if an album-capable provider supports that tier (some providers only
        // offer Atmos or specific tiers at album scope) before falling back to an existing file.
        if (targetTier && job.albumId && job.requestedBy && !choice.outage && (job.origin === 'play' || job.origin === 'prefetch')) {
          const since = new Date(Date.now() - 10 * 60_000)
          const [recentAlbum] = await db.execute<{ ok: boolean }>(sql`
            select true as ok from acquisition_jobs
            where album_id = ${job.albumId} and recording_id is null and ${jobTier('acquisition_jobs')} = ${targetTier}
              and (completed_at is null or completed_at > ${since.toISOString()})
            limit 1`)
          if (!recentAlbum?.ok) {
            const albumCapable = (await candidates(providers, job.recordingIds, targetTier))
              .some((candidate) => candidate.capabilities.kinds.includes('album'))
            if (albumCapable) {
              await requestAlbum(job.requestedBy, job.albumId, job.origin, targetTier, { excludeJobId: job.id, wholeOnly: true }).catch(() => {})
            }
          }
        }
        await finishJob(jobId, { status: 'failed', error: choice.reason, outage: choice.outage, cause: choice.cause })
      }
      return
    }
    ;({ provider, offer } = choice)
    job = await transition(jobId, ['resolving'], { providerId: provider.id, offer })
    if (!job) return
  }

  const token = randomToken()
  const claim = await claimSlot(job, provider, token)
  if (claim === 'full') {
    await enqueue<StartJob>('acquisition.start', { jobId, attempt }, { singletonKey: `${jobId}:${Date.now()}`, startAfter: timing.slotWaitSeconds })
    return
  }
  if (claim === 'taken') return

  let response
  try {
    response = await acquire(provider, { jobId, offerId: offer.offerId, delivery: { ...await deliveryUrls(jobId, provider), token } }, job.peerChain ?? undefined)
  } catch (error) {
    if (!(error instanceof ProviderCallError)) throw error
    if (error.busy) {
      await retryWhenFree(jobId, attempt, error.retryAfterSeconds)
      return
    }
    // It could not be reached or refused the call: the tracks are not what is known to be wrong.
    await finishJob(jobId, { status: 'failed', error: `The provider could not start: ${error.message}`, missed: job.recordingIds, providerFailure: error.message, cause: 'outage' })
    return
  }
  if (!response.accepted) {
    if (saysBusy(response)) {
      await retryWhenFree(jobId, attempt)
      return
    }
    const error = `The provider declined: ${response.error ?? 'no reason given'}`
    if (job.recordingId === null && (job.origin === 'library' || job.origin === 'download')) await fetchTracksInstead(job, error)
    else await finishJob(jobId, { status: 'rejected', error, missed: job.recordingIds })
    return
  }
  // Only while the job still holds the slot this start claimed: a provider can take a job
  // and hand it back as busy (`busyAfterAccepting`, which gives the slot up) before this
  // answer is recorded, and the job must then stay waiting for its next start.
  await transition(jobId, ['resolving'], { status: 'queued', ...(response.providerJobId ? { providerJobId: response.providerJobId.slice(0, 500) } : {}) },
    eq(acquisitionJobs.uploadTokenHash, hashToken(token)))
}

/** Jobs that chose this provider and wait for a slot at it: no claim, or a claim gone stale. */
function waitingAt(providerId: string, stale: Date): SQL {
  return and(
    eq(acquisitionJobs.providerId, providerId), eq(acquisitionJobs.status, 'resolving'), isNotNull(acquisitionJobs.offer),
    or(isNull(acquisitionJobs.uploadTokenHash), lt(acquisitionJobs.updatedAt, stale)),
  )!
}

/**
 * Takes one of the provider's `maxConcurrent` slots for the job by storing its token's hash.
 * Counting and claiming happen under a lock per provider, so jobs starting at the same time
 * cannot all see a free slot and overshoot: the provider would decline the extra ones. A
 * job that claimed a slot and is still waiting for the provider's answer holds it too.
 * Free slots go to waiting jobs in start order (`ORIGIN_RANK`, then oldest): a job leaves
 * a slot to the waiting jobs ahead of it, so a prefetch or a library save created earlier
 * never takes the slot the playing track needs. `taken`: another run of this start claimed
 * the job first.
 */
async function claimSlot(job: JobRow, provider: ActiveProvider, token: string): Promise<'claimed' | 'full' | 'taken'> {
  const stale = new Date(Date.now() - timing.stuckMs)
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`squirmy.acquisition.slot:${provider.id}`}))`)
    const [busy] = await tx.select({ count: sql<number>`count(*)::int` }).from(acquisitionJobs).where(and(
      eq(acquisitionJobs.providerId, provider.id),
      sql`${acquisitionJobs.id} <> ${job.id}`,
      or(
        inArray(acquisitionJobs.status, ['queued', 'downloading']),
        and(eq(acquisitionJobs.status, 'resolving'), sql`${acquisitionJobs.uploadTokenHash} is not null`, gt(acquisitionJobs.updatedAt, stale)),
      ),
    ))
    const rank = ORIGIN_RANK[job.origin]
    const [ahead] = await tx.select({ count: sql<number>`count(*)::int` }).from(acquisitionJobs).where(and(
      waitingAt(provider.id, stale),
      sql`${acquisitionJobs.id} <> ${job.id}`,
      sql`(${originRank(acquisitionJobs.origin)} < ${rank} or (${originRank(acquisitionJobs.origin)} = ${rank} and ${acquisitionJobs.id} < ${job.id}))`,
    ))
    if ((busy?.count ?? 0) + (ahead?.count ?? 0) >= provider.capabilities.maxConcurrent) return 'full'
    const [claimed] = await tx.update(acquisitionJobs).set({ uploadTokenHash: hashToken(token), updatedAt: new Date() }).where(and(
      eq(acquisitionJobs.id, job.id), eq(acquisitionJobs.status, 'resolving'),
      or(isNull(acquisitionJobs.uploadTokenHash), lt(acquisitionJobs.updatedAt, stale)),
    )).returning({ id: acquisitionJobs.id })
    return claimed ? 'claimed' : 'taken'
  })
}

/**
 * Queues the start of the jobs first in line at a provider, so a freed slot is taken at
 * once instead of at the next poll. Each still checks its place in line (`claimSlot`).
 */
async function wakeWaiting(providerId: string) {
  const provider = (await activeProviders()).find((candidate) => candidate.id === providerId)
  if (!provider) return
  const next = await db.select({ id: acquisitionJobs.id }).from(acquisitionJobs)
    .where(waitingAt(providerId, new Date(Date.now() - timing.stuckMs)))
    .orderBy(originRank(acquisitionJobs.origin), asc(acquisitionJobs.id)).limit(provider.capabilities.maxConcurrent)
  for (const row of next) await enqueue<StartJob>('acquisition.start', { jobId: row.id }, { singletonKey: row.id })
}

/**
 * Gives the job's slot back and asks again later, waiting twice as long each time up to
 * `busyWaitMaxSeconds`, or as long as the provider asked (`Retry-After`). No miss is
 * recorded and nothing counts against the provider's health: it did not say it lacks the
 * tracks, and a miss would gray them out for a day. A job the provider never takes ends at
 * the policy's timeout, also without a miss.
 */
async function retryWhenFree(jobId: string, attempt: number, retryAfterSeconds: number | null = null, upcoming?: readonly RecordingTarget[]) {
  await db.update(acquisitionJobs).set({ uploadTokenHash: null, updatedAt: new Date() })
    .where(and(eq(acquisitionJobs.id, jobId), eq(acquisitionJobs.status, 'resolving')))
  const wait = busyWaitSeconds(attempt, retryAfterSeconds, { firstSeconds: timing.slotWaitSeconds, maxSeconds: timing.busyWaitMaxSeconds })
  await enqueue<StartJob>('acquisition.start', { jobId, attempt: attempt + 1, upcoming }, { singletonKey: `${jobId}:${Date.now()}`, startAfter: wait })
}

/**
 * A provider that took a job and then gave it up as busy (its source rate limited it).
 * Before any file arrived, the job goes back to waiting and is handed over again later,
 * keeping its offer. The attempt count is not kept on the job, so the wait is its age:
 * each wait about doubles it. With files already in, it fails, but without misses.
 */
async function busyAfterAccepting(job: JobRow, error: string) {
  if (!job.importId) {
    // Still `resolving` when the provider fails it before the server has recorded that it
    // took the job (a fast provider rate limited at once).
    const waiting = await transition(job.id, ['resolving', 'queued'], { status: 'resolving', providerJobId: null, uploadTokenHash: null, error: error.slice(0, 1000) })
    if (waiting) {
      const ageSeconds = Math.ceil((Date.now() - job.createdAt.getTime()) / 1000)
      const wait = Math.min(timing.busyWaitMaxSeconds, Math.max(timing.slotWaitSeconds, ageSeconds))
      await enqueue<StartJob>('acquisition.start', { jobId: job.id }, { singletonKey: `${job.id}:${Date.now()}`, startAfter: wait })
      await wakeWaiting(job.providerId).catch(report)
      return
    }
  }
  await finishJob(job.id, { status: 'failed', error })
}

/**
 * Ends a job the provider gave up on. A busy failure (`reason: "busy"` or rate-limit
 * wording) is not the end: see `busyAfterAccepting`. An album job that delivered nothing is
 * fetched track by track instead (see `fetchTracksInstead`); anything else fails with
 * misses, unless the provider is failing (health.ts): then the tracks are not what is wrong.
 */
export async function providerFailed(job: JobRow, error: string, answer: { reason?: string | null; error?: string | null } = {}) {
  if (saysBusy(answer)) {
    await busyAfterAccepting(job, error)
    return
  }
  if (job.recordingId === null && !job.importId && (job.origin === 'library' || job.origin === 'download')) {
    if (requestedTier(job)) await noteProviderError(job.providerId, error)
    else await noteProviderFailure(job.providerId, error, job.recordingIds)
    await fetchTracksInstead(job, error)
  } else {
    await finishJob(job.id, { status: 'failed', error, missed: job.recordingIds, providerFailure: error })
  }
}

/**
 * An album no provider will fetch whole: each of its tracks the server still lacks is asked
 * for on its own before the parent album job finishes, so `stillWorking` sees the replacement
 * per-track jobs and never fails waiting sessions or tiers prematurely. Tracks no provider
 * can supply are skipped; they get their misses from their own resolve.
 */
async function fetchTracksInstead(job: JobRow, reason: string) {
  if (!job.requestedBy) {
    await finishJob(job.id, { status: 'failed', error: reason, missed: job.recordingIds })
    return
  }
  const current = await loadJob(job.id)
  if (!current || current.completedAt !== null) return
  const targetTier = requestedTier(current)
  const owned = await ownedRecordings(current.recordingIds, targetTier)
  const recentlyFailed = targetTier
    ? new Set((await db.execute<{ id: string }>(sql`
      select distinct recording_id as id from acquisition_jobs
      where recording_id = any(${uuidArray(current.recordingIds)}) and ${jobTier('acquisition_jobs')} = ${targetTier}
        and status in ('failed', 'rejected') and completed_at > ${new Date(Date.now() - 10 * 60_000).toISOString()}`)).map((row) => row.id))
    : new Set<string>()
  for (const recordingId of current.recordingIds.filter((id) => !owned.has(id) && !recentlyFailed.has(id))) {
    try {
      await requestTrack(current.requestedBy!, recordingId, current.albumId, current.origin, undefined, targetTier, { excludeJobId: current.id })
    } catch (error) {
      if (!(error instanceof AppError)) throw error
    }
  }
  await finishJob(current.id, { status: 'failed', error: `${reason}; fetching its tracks one at a time` })
}

// ---------------------------------------------------------------------------
// Delivery and import
// ---------------------------------------------------------------------------

/**
 * The job's import, created on its first upload. Two uploads racing create one import each
 * and keep the one recorded first. When no import can be created (the target root is gone)
 * the job fails.
 */
export async function ensureImport(job: JobRow): Promise<string> {
  if (job.importId) return job.importId
  const { targetRootId } = await getAcquisitionPolicy()
  const label = await jobTitle(job)
  let created
  try {
    created = await createImport({ kind: 'acquisition', userId: job.requestedBy, acquisitionJobId: job.id, label, rootId: targetRootId })
  } catch (error) {
    // No root to file into any more: nothing this provider sends can land.
    if (error instanceof AppError) await finishJob(job.id, { status: 'failed', error: error.message })
    throw error
  }
  const [won] = await db.update(acquisitionJobs).set({ importId: created.id, updatedAt: new Date() })
    .where(and(eq(acquisitionJobs.id, job.id), isNull(acquisitionJobs.importId))).returning({ importId: acquisitionJobs.importId })
  if (won) return created.id
  await failImport(created.id, 'Superseded by another upload of the same delivery')
  return (await loadJob(job.id))!.importId!
}

/** The first upload moves a job to `downloading`. */
export async function markDownloading(jobId: string) {
  await transition(jobId, ['resolving', 'queued'], { status: 'downloading' })
}

/**
 * The provider says it delivered everything: commits the import and queues
 * `acquisition.finish`. A delivery with no accepted file fails the job.
 */
export async function completeDelivery(jobId: string) {
  const job = await loadJob(jobId)
  if (!job || !DELIVERING.includes(job.status as AcquisitionJobStatus)) return
  const received = job.importId ? await getImport(job.importId) : null
  if (!received || (received.status === 'receiving' && received.counts.filesReceived === 0)) {
    await finishJob(jobId, { status: 'failed', error: 'The provider finished without delivering a usable file', missed: job.recordingIds })
    return
  }
  if (received.status === 'receiving') {
    await commitImport(received.id).catch((error: unknown) => {
      if (!(error instanceof AppError && error.code === 'import_not_receiving')) throw error
    })
  }
  // On the database's clock, as the provider's failing streak is (health.ts).
  await transition(jobId, DELIVERING, { status: 'importing', deliveredAt: sql`clock_timestamp()` })
  await enqueue<FinishJob>('acquisition.finish', { jobId }, { singletonKey: jobId })
}

/**
 * `acquisition.finish`: follows the job's import. While it identifies, delivered files
 * that are already usable are checked (verify.ts, `early`) and the recordings they satisfy
 * are announced ready, so playback starts without waiting for matching and filing; a
 * delivery of one file is also placed on its album then (place.ts), and any other when the
 * import settles it (delivery.ts). Once the import ends, the delivery is checked again and
 * the job ends: `completed` when it satisfied at least one requested recording, `failed`
 * otherwise. Only a delivery that the import could check can earn misses. What could not
 * be placed while the import ran is placed then and filed. Unrequested files are deleted
 * (`discardUnrequested`): a delivery is never left for review.
 *
 * A recording announced early that the final check no longer finds (matching linked its
 * file to a recording with another MusicBrainz id) fails like any other: it gets a miss and
 * its entries are marked failed, which skips them in future. Its file is deleted with the
 * rest of what was not asked for, so a current entry already playing it stops when the
 * device next reads the stream and is skipped.
 *
 * With `leaveOnceReady` it stops when every recording was announced and the import still
 * waits (for matching, which can take minutes while a metadata service is down): the import
 * queues the job again when it ends (`deliveryEnded`). Watching on would keep one of the few
 * places at this queue, and the next delivery could not be announced. That later run is told so
 * with `heard`, to say why a job failed whose recordings were already announced.
 */
export async function finishDelivery(jobId: string, signal?: AbortSignal, { leaveOnceReady = false, heard = false } = {}) {
  const announced = new Set<string>()
  const seen = new Set<string>()
  let pollDelay = timing.pollMs
  let lastStep: string | null | undefined
  let lastAudioFiles: number | undefined
  let readySince: number | undefined
  for (;;) {
    if (signal?.aborted) return
    const maxPollMs = Math.max(timing.pollMs, Math.min(2000, timing.pollMs * 8))
    const prevAnnounced = announced.size
    const prevSeen = seen.size
    const job = await loadJob(jobId)
    if (job?.status !== 'importing') return
    const done = job.importId ? await getImport(job.importId).catch((error: unknown) => {
      if (error instanceof AppError && error.code === 'import_not_found') return null
      throw error
    }) : null
    if (signal?.aborted) return
    if (!done) {
      await finishJob(jobId, { status: 'failed', error: 'The import of the delivery is gone', cause: 'error' })
      return
    }
    if (done.status === 'failed') {
      await finishJob(jobId, { status: 'failed', error: `The import failed: ${done.error ?? 'no reason given'}`, cause: 'error' })
      await discardUnrequested(job).catch(report)
      return
    }
    if (done.status === 'completed') {
      const ready = await verifyDelivery(job, { copies: await importCopies(job.importId!) })
      if (signal?.aborted) return
      const unmatched = job.recordingIds.filter((id) => !ready.includes(id))
      // Import counts cannot distinguish a damaged file from an I/O or analysis failure.
      // Only a fully checked delivery can tell us the provider omitted a recording.
      const importError = done.timedOut ? 'The import timed out while identifying the delivery'
        : done.counts.unreadable > 0 ? 'The import could not read every delivered audio file' : null
      const failure = importError ? { cause: 'error' as const } : { missed: unmatched }
      if (ready.length === 0) {
        // Ready is announced for prefetches too, so nothing may have played it yet.
        const error = importError ?? (unmatched.some((id) => heard || announced.has(id))
          ? 'Identification found the delivery is a different recording after it was reported ready'
          : 'The delivered files are not what was asked for')
        await finishJob(jobId, { status: 'failed', error, ...failure })
      } else {
        // Place files on the requested album before announcing ready so `selectFile` sees the
        // new format on that album immediately instead of falling back to an older copy.
        await placeLate(job, signal)
        if (signal?.aborted) return
        const error = unmatched.length > 0 ? importError ?? `${unmatched.length} of ${job.recordingIds.length} tracks were not in the delivery` : null
        await finishJob(jobId, { status: 'completed', error, ready, ...failure })
      }
      await discardUnrequested(job).catch(report)
      return
    }
    const early = (await verifyDelivery(job, { early: true })).filter((id) => !announced.has(id))
    if (early.length > 0) {
      // When adding a format alongside existing files on the album (or fetching an explicit tier),
      // place the delivered files on the album before announcing ready so `selectFile` immediately
      // picks the new format instead of falling back to an older file on that album. Multi-file
      // deliveries defer placement until the import finishes, so wait for `completed` there too.
      const needsPlacement = Boolean(job.albumId && (requestedTier(job) || await hasCompetingAlbumFile(job, early)))
      let readyNow = true
      if (needsPlacement) {
        if ((done.counts?.audioFiles ?? 0) !== 1) {
          readyNow = false
        } else {
          const outcome = await placeDelivery(job, { early: true, seen }).catch((error) => {
            report(error)
            return { placed: [], deferred: [] }
          })
          if (outcome.deferred.length > 0) readyNow = false
        }
      }
      if (readyNow) {
        for (const id of early) announced.add(id)
        await announceOutcome({ ready: early })
        await announceAvailability(early)
      }
    }
    // After the announcement: placing may wait a few seconds for the album's track list.
    const placement = await placeDelivery(job, { early: true, seen }).catch((error) => {
      report(error)
      return { placed: [], deferred: [] }
    })
    const progressed = early.length > 0
      || announced.size > prevAnnounced
      || seen.size > prevSeen
      || placement.placed.length > 0
      || done.step !== lastStep
      || done.counts?.audioFiles !== lastAudioFiles
    if (leaveOnceReady && !progressed && done.step === 'identifying' && job.recordingIds.every((id) => announced.has(id))) {
      readySince ??= Date.now()
      if (Date.now() - readySince >= 1000) return
    } else {
      readySince = undefined
    }
    lastStep = done.step
    lastAudioFiles = done.counts?.audioFiles
    pollDelay = progressed ? timing.pollMs : Math.min(maxPollMs, pollDelay * 2)
    try {
      await sleep(pollDelay, undefined, { signal })
    } catch (error) {
      if (signal?.aborted) return
      throw error
    }
  }
}

async function hasCompetingAlbumFile(job: JobRow, recordingIds: readonly string[]): Promise<boolean> {
  if (!job.albumId || recordingIds.length === 0) return false
  const [row] = await db.execute<{ ok: boolean }>(sql`
    select true as ok from media_files
    where album_id = ${job.albumId} and missing_since is null
      and recording_id = any(${uuidArray(recordingIds)})
      and (${job.importId}::uuid is null or import_id is distinct from ${job.importId})
    limit 1`)
  return Boolean(row?.ok)
}

async function hasUnfiledMatched(importId: string): Promise<boolean> {
  const folder = `${incomingFolder(importId)}/`
  const [row] = await db.execute<{ ok: boolean }>(sql`
    select exists (
      select 1 from media_files
      where import_id = ${importId} and missing_since is null
        and match_status = 'matched' and album_id is not null and release_track_id is not null
        and starts_with(rel_path, ${folder})
    ) as ok`)
  return Boolean(row?.ok)
}

/**
 * Places what the import finished without placing (its album's track list arrived late, or
 * the import ran out of time) and files it. A failure here is only reported; the repair
 * looks at the delivery again.
 */
async function placeLate(job: JobRow, signal?: AbortSignal) {
  if (signal?.aborted) return
  try {
    const { placed } = await placeDelivery(job)
    if (signal?.aborted || !job.importId) return
    if (placed.length > 0 || await hasUnfiledMatched(job.importId)) {
      await refileImport(job.importId, { signal })
    }
  } catch (error) {
    if (signal?.aborted) return
    report(error)
  }
}

// ---------------------------------------------------------------------------
// Sweep
// ---------------------------------------------------------------------------

/** Asks the provider about a job that went quiet and acts on the answer. */
async function pollProvider(job: JobRow) {
  const provider = await providerEndpoint(job.providerId)
  let status
  try {
    status = await jobStatus(provider, job.providerJobId!)
  } catch (error) {
    if (!(error instanceof ProviderCallError)) throw error
    if (!error.busy) {
      if (requestedTier(job)) await noteProviderError(provider.id, error.message)
      else await noteProviderFailure(provider.id, error.message, job.recordingIds)
    }
    await touchJob(job.id)
    return
  }
  if (status.status === 'failed') await providerFailed(job, `The provider failed: ${status.error ?? 'no reason given'}`, status)
  else if (status.status === 'completed') await completeDelivery(job.id)
  else await touchJob(job.id)
}

/**
 * `acquisition.sweep` (every minute and at worker start): expires old misses and offers,
 * fails jobs whose provider has not delivered within the policy's timeout, polls providers
 * of jobs that went quiet, and re-queues the start or finish step of jobs whose pg-boss job
 * was lost in a restart. Then it looks again at recent deliveries that are not yet on their
 * album (repair.ts): those that were waiting for the album's track list, and deletes what
 * recently ended jobs' imports brought that was not asked for.
 */
export async function sweepJobs(now = Date.now()) {
  await expireCaches(now)
  await sweepProviderServer(now).catch(report)
  const { timeoutSeconds } = await getAcquisitionPolicy()
  const open = await db.select().from(acquisitionJobs).where(isNull(acquisitionJobs.completedAt))
  for (const job of open) {
    try {
      const status = job.status as AcquisitionJobStatus
      if (DELIVERING.includes(status) && job.createdAt.getTime() < now - timeoutSeconds * 1000) {
        // A job the provider never took (it kept saying it was busy) is no sign it lacks the tracks.
        const error = `Nothing was delivered within ${timeoutSeconds} seconds`
        const providerFailure = status === 'resolving' ? undefined : error
        // Nothing came, for no reason anyone gave: unknown, unless the provider is failing.
        await finishJob(job.id, { status: 'failed', error, missed: providerFailure ? job.recordingIds : [], providerFailure, cause: 'error' })
      } else if (status === 'importing') {
        const current = job.importId ? await getImport(job.importId).catch((error: unknown) => {
          if (error instanceof AppError && error.code === 'import_not_found') return null
          throw error
        }) : null
        // Once every requested recording already has a present file from the delivery while the
        // import is still processing (waiting on matching), `finishDelivery` intentionally left
        // early and `deliveryEnded` will re-queue it when the import ends. Only re-queue here if
        // the import is gone or finished, or if any recording still needs early verification.
        const stillProcessing = current?.status === 'processing'
        if (!stillProcessing || !await allRecordingsPresent(job)) {
          await enqueue<FinishJob>('acquisition.finish', { jobId: job.id, heard: !stillProcessing }, { singletonKey: job.id, priority: -5 })
        }
      } else if (status === 'resolving') {
        if (job.updatedAt.getTime() < now - timing.stuckMs) await enqueue<StartJob>('acquisition.start', { jobId: job.id }, { singletonKey: job.id })
      } else if (job.providerJobId && job.updatedAt.getTime() < now - timing.quietMs) {
        await pollProvider(job)
      }
    } catch (error) {
      report(error)
    }
  }
  await repairDeliveries({ since: new Date(now - timing.recentMs), limit: 50, budgetMs: 20_000 }).catch(report)
  // Jobs that ended while their import was still running: what it filed after that and was
  // not asked for goes too.
  const ended = await db.select().from(acquisitionJobs).where(and(
    isNotNull(acquisitionJobs.importId), gt(acquisitionJobs.completedAt, new Date(now - timing.recentMs)),
  )).orderBy(asc(acquisitionJobs.completedAt)).limit(100)
  for (const job of ended) await discardUnrequested(job).catch(report)
}

async function allRecordingsPresent(job: JobRow): Promise<boolean> {
  if (!job.importId || job.recordingIds.length === 0) return false
  const filter = requestedTier(job)
    ? sql`import_id = ${job.importId} and missing_since is null`
    : sql`missing_since is null`
  const [row] = await db.execute<{ count: number }>(sql`
    select count(distinct recording_id)::int as count from media_files
    where ${filter} and recording_id = any(${uuidArray(job.recordingIds)})`)
  return (row?.count ?? 0) >= job.recordingIds.length
}

/** What a job is for, in words: the track or album title. */
export async function jobTitle(job: Pick<JobRow, 'recordingId' | 'albumId'>): Promise<string> {
  const [row] = await db.execute<{ title: string }>(job.recordingId
    ? sql`select title || ' — ' || artist_credit as title from recordings where id = ${job.recordingId}`
    : sql`select title || ' — ' || artist_credit as title from albums where id = ${job.albumId}`)
  return row?.title ?? 'Unknown'
}
