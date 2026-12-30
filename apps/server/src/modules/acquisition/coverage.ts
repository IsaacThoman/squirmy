/**
 * Seam between availability, sessions and the acquisition module.
 *
 * With no acquisition provider configured (the default) nothing is on demand and
 * requests are answered as failed.
 */
import type { AcquisitionOrigin, AudioTier, EntryFailure } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db, type Executor } from '../../database/client.js'
import { AppError } from '../../lib/errors.js'
import { uuidArray } from '../catalog/sql.js'
import { ownedRecordings } from './catalog.js'
import { requestAlbum, requestTrack } from './jobs.js'
import { announceOutcome, stillWorking, waitForRecording, type WaitResult } from './outcomes.js'
import { activeProviders, providerSupportsTier, supportsDolbyAtmos } from './providers.js'
import { announceAvailability, cachedOffers, coveredRecordings, FRESH_OFFER_MS, usableOffers, type RecordingTarget } from './resolve.js'
import { jobTier } from './tiers.js'

export { queueAlbumResolve, resolveSearchRecordings } from './resolve.js'

/** Cooldown after a failed tier-specific playback fetch before retrying the same tier on demand. */
const TIER_FAILURE_COOLDOWN_MS = 10 * 60_000

export async function hasActiveAcquisitionProvider(): Promise<boolean> {
  return (await activeProviders()).length > 0
}

/**
 * Of the given `(recordingId, tier)` pairs, the ones that can be attempted on demand: an
 * active provider supports that tier and no job for that recording and tier failed recently.
 */
export async function acquirableRecordingTiers(pairs: readonly { recordingId: string; tier: AudioTier }[]): Promise<Set<string>> {
  if (pairs.length === 0) return new Set()
  const providers = await activeProviders()
  if (providers.length === 0) return new Set()
  const supported = pairs.filter(({ tier }) => providers.some((provider) => providerSupportsTier(provider, tier)))
  if (supported.length === 0) return new Set()
  const ids = [...new Set(supported.map((pair) => pair.recordingId))]
  const since = new Date(Date.now() - TIER_FAILURE_COOLDOWN_MS)
  const failed = await db.execute<{ id: string; tier: AudioTier }>(sql`
    select distinct unnest(j.recording_ids) as id, ${jobTier('j')} as tier
    from acquisition_jobs j
    where j.status in ('failed', 'rejected') and j.completed_at > ${since.toISOString()}
      and ${jobTier('j')} is not null and j.recording_ids && ${uuidArray(ids)}`)
  const blocked = new Set(failed.map((row) => `${row.id}:${row.tier}`))
  return new Set(supported.map(({ recordingId, tier }) => `${recordingId}:${tier}`).filter((key) => !blocked.has(key)))
}

/**
 * Of the given unowned recordings (ids already redirect-resolved), the ones an enabled
 * provider can supply, covered holdings included (`remoteRecordings` in holdings.ts names those alone:
 * they play for everyone, the rest only for users who may fetch). Called by every list, so it reads only the coverage caches; with no
 * enabled provider it returns at once without touching the database.
 */
export async function onDemandRecordings(
  recordingIds: readonly string[],
  options: { executor?: Executor; schedule?: boolean } = {},
): Promise<Set<string>> {
  if (recordingIds.length === 0) return new Set()
  const providers = await activeProviders(options.executor)
  if (providers.length === 0) return new Set()
  return coveredRecordings(providers, [...new Set(recordingIds)], options)
}

/**
 * Whether an album with no track list yet counts as on demand: true while an enabled
 * provider is `assume_available` (declared or set by the admin). Such a provider fetches
 * whatever is asked, so an album found by search is playable before its track list
 * arrives; with `must_resolve` providers only there is nothing to resolve yet, so it is not.
 */
export async function albumCoveredWithoutTracks(): Promise<boolean> {
  return (await activeProviders()).some((provider) => provider.coverage === 'assume_available')
}

/** A fresh Atmos offer, or optimistic coverage from providers with outstanding answers. */
export async function albumDolbyAtmosAvailable(trackIds: readonly string[]): Promise<boolean> {
  if (trackIds.length === 0) return false
  const providers = (await activeProviders()).filter(supportsDolbyAtmos)
  if (providers.length === 0) return false
  const ids = [...new Set(trackIds)]
  const cached = await cachedOffers(providers.map((provider) => provider.id), ids, FRESH_OFFER_MS)
  if (cached.some((row) => usableOffers(row.offers).some((offer) => offer.spatial === 'dolby_atmos'))) return true
  return cached.length < ids.length * providers.length && providers.some((provider) => provider.coverage === 'assume_available')
}

/**
 * Ask providers for a recording because a user is about to play it. Resolves at once;
 * the result arrives later as a `setEntryState` session command and an invalidation.
 * When `tier` is set, tries to acquire that specific tier first (falling back to an album
 * job for album-only providers), and if unavailable falls back to an already-held copy on
 * disk or a default stereo fetch before failing.
 */
export async function requestRecording(request: {
  userId: string
  recordingId: string
  albumId?: string | null
  /**
   * Why it is asked for: `play` (the default) for the entry the user is waiting on,
   * `prefetch` for one further down the queue. Waiting jobs start in this order, so a
   * prefetch never holds up what is playing.
   */
  origin?: Extract<AcquisitionOrigin, 'play' | 'prefetch'>
  /** Other entries nearing playback, with the album context of each entry. */
  upcoming?: readonly RecordingTarget[]
  /** Preferred quality tier from the user's song or album pick, when set. */
  tier?: AudioTier | null
  /** Request a stereo copy even when a multichannel (Dolby Atmos) copy is already held. */
  requireStereo?: boolean
}): Promise<void> {
  const origin = request.origin ?? 'play'
  const albumId = request.albumId ?? null
  const tier = request.tier ?? null
  if (tier) {
    try {
      const job = await requestTrack(request.userId, request.recordingId, albumId, origin, request.upcoming, tier)
      if (job.completedAt === null) return
      if ((await ownedRecordings([request.recordingId], tier)).size > 0) {
        await announceOutcome({ ready: [request.recordingId] })
        return
      }
      if ((await stillWorking([request.recordingId], tier)).size > 0) return
      await announceOutcome({ failed: [request.recordingId], cause: 'unavailable', tier })
      return
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      if (error.code === 'already_available') {
        await announceOutcome({ ready: [request.recordingId] })
        return
      }
      if (error.code === 'not_available' && albumId) {
        try {
          const jobs = await requestAlbum(request.userId, albumId, origin, tier, { wholeOnly: true })
          if (jobs.some((job) => job.completedAt === null)) return
          if ((await ownedRecordings([request.recordingId], tier)).size > 0) {
            await announceOutcome({ ready: [request.recordingId] })
            return
          }
          if ((await stillWorking([request.recordingId], tier)).size > 0) return
          await announceOutcome({ failed: [request.recordingId], cause: 'unavailable', tier })
          return
        } catch (albumError) {
          if (!(albumError instanceof AppError)) throw albumError
          if (albumError.code === 'already_available') {
            await announceOutcome({ ready: [request.recordingId] })
            return
          }
        }
      }
      if ((await stillWorking([request.recordingId], tier)).size > 0) return
      // Tell waiting sessions that this tier could not be started so they can walk the
      // remaining tiers in the user's format priority order (or mark an owned copy ready).
      await announceOutcome({ failed: [request.recordingId], cause: await refusalCause(error.code), tier })
      return
    }
  }
  try {
    const job = await requestTrack(request.userId, request.recordingId, albumId, origin, request.upcoming, null, { stereoOnly: Boolean(request.requireStereo) })
    if (job.completedAt === null) return
    if ((await ownedRecordings([request.recordingId], null, { stereoOnly: Boolean(request.requireStereo) })).size > 0) {
      await announceOutcome({ ready: [request.recordingId] })
      return
    }
    if ((await stillWorking([request.recordingId])).size > 0) return
    if (request.requireStereo && (await ownedRecordings([request.recordingId])).size > 0) {
      await announceOutcome({ ready: [request.recordingId] })
      return
    }
    await announceOutcome({ failed: [request.recordingId], cause: 'error' })
  } catch (error) {
    if (!(error instanceof AppError)) throw error
    if (error.code === 'already_available') {
      await announceOutcome({ ready: [request.recordingId] })
      return
    }
    if ((await stillWorking([request.recordingId])).size > 0) return
    if (request.requireStereo && (await ownedRecordings([request.recordingId])).size > 0) {
      await announceOutcome({ ready: [request.recordingId] })
      return
    }
    await announceOutcome({ failed: [request.recordingId], cause: await refusalCause(error.code) })
    // Nothing covers it (a miss, a provider turned off): lists that still show it as on
    // demand gray it out where it is, for everyone. A refusal of this user changes nothing.
    if (error.code === 'not_available') await announceAvailability([request.recordingId])
  }
}

/**
 * Why a request that could not go ahead failed, for the sessions: the track is not to be had
 * (no provider can supply it, it is gone, or this user may not fetch), or fetching itself is
 * down (no provider is enabled any more). Anything else, such as the job limit or a missing
 * import root, is an `error` the server does not explain to the listener.
 */
async function refusalCause(code: string): Promise<EntryFailure> {
  if (code === 'not_available') return (await activeProviders()).length === 0 ? 'outage' : 'unavailable'
  if (code === 'track_not_found' || code === 'acquire_not_allowed') return 'unavailable'
  return 'error'
}

// The job can finish and release its database key while a second HTTP request is still
// checking coverage. Share admission for identical callers but keep each waiter's own deadline.
const admissions = new Map<string, ReturnType<typeof requestTrack>>()

function admitPlayback(userId: string, id: string, albumId: string | null) {
  const key = `${userId}:${id}:${albumId ?? ''}`
  const pending = admissions.get(key)
  if (pending) return pending
  const admission = requestTrack(userId, id, albumId, 'play').finally(() => admissions.delete(key))
  admissions.set(key, admission)
  return admission
}

/** Start or join a playback fetch. Only the HTTP wait is bounded, the durable job continues. */
export async function acquireAndWait(userId: string, id: string, timeoutMs: number, disconnect: AbortSignal, albumId: string | null = null): Promise<WaitResult> {
  try {
    return await waitForRecording(id, timeoutMs, disconnect, () => admitPlayback(userId, id, albumId))
  } catch (error) {
    if (!(error instanceof AppError)) throw error
    if (error.code === 'already_available') return 'ready'
    if (['not_available', 'track_not_found', 'acquire_not_allowed'].includes(error.code)) return 'unavailable'
    return 'error'
  }
}
