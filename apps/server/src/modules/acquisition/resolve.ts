/**
 * What providers can supply, and the caches that answer it without asking them.
 *
 * - `acquisition_offers` holds the free offers a provider returned for a recording.
 *   A `must_resolve` provider covers recordings with a recent stereo offer. For Atmos
 *   providers an empty answer also tracks which recordings have been checked.
 * - `acquisition_misses` holds what a provider could not supply: an empty resolve, a failed
 *   or mismatched delivery. A miss hides the recording from that provider for a day, then
 *   it is asked again; sooner when the provider changes (misses.ts).
 * - Unanswered recordings for `must_resolve` providers, and album-page checks for
 *   `assume_available` providers, are batched into
 *   `acquisition.resolve` jobs, and the screens showing them are invalidated when the
 *   answer arrives.
 */
import type { AudioTier, ProviderOffer, ProviderRecordingQuery } from '@squirmy/contracts'
import { and, eq, gt, inArray, lt, sql } from 'drizzle-orm'
import { getConfig } from '../../config.js'
import { db, type Executor } from '../../database/client.js'
import { withSessionLock } from '../../database/locks.js'
import { acquisitionMisses, acquisitionOffers, acquisitionProviders } from '../../database/schema.js'
import { enqueue, enqueueMany } from '../../jobs/index.js'
import { publishChanges } from '../../realtime/index.js'
import { albumAvailability, trackAvailability } from '../catalog/availability.js'
import { resolveMerged } from '../catalog/redirects.js'
import { uuidArray } from '../catalog/sql.js'
import { ownedRecordings } from './catalog.js'
import { busyWaitSeconds, ProviderCallError, resolveItems, type ProviderTrace } from './client.js'
import { listedHoldings } from './holdings.js'
import { currentMisses, expireMisses, recordMisses } from './misses.js'
import { activeProviders, noteProviderError, supportsDolbyAtmos, type ActiveProvider } from './providers.js'
import { offerMatchesTier } from './tiers.js'

export { MISS_TTL_MS, recordMisses } from './misses.js'
/** A positive resolve counts for coverage this long. */
export const OFFER_TTL_MS = 30 * 24 * 60 * 60_000
/** Offers younger than this are acquired without resolving again. */
export const FRESH_OFFER_MS = 60 * 60_000
/** Items per `POST /resolve`, the protocol's limit. */
export const RESOLVE_BATCH = 100
export type RecordingTarget = { recordingId: string; albumId: string | null }

const timing = {
  debounceMs: 250,
  reaskMs: 10 * 60_000,
  /** A resolve the provider was too busy for is asked again after this, doubling, a few times. */
  busyWaitSeconds: 5,
  busyRetries: 5,
}
const pending = new Map<string, Map<string, string | null>>()
/** `<provider>:<recording>` → when a resolve was last queued for it, so lists do not queue it again. */
const asked = new Map<string, number>()
const resolving = new Map<string, Promise<unknown>>()
let flushTimer: ReturnType<typeof setTimeout> | null = null

/** Overrides the resolve batching delays in tests. */
export function configureResolve(options: Partial<typeof timing>) {
  Object.assign(timing, options)
}

/** Free offers that have not expired: priced offers are ignored by this version of the server. */
export function usableOffers(offers: readonly ProviderOffer[], now = Date.now()): ProviderOffer[] {
  return offers.filter((offer) => offer.price == null && (!offer.expiresAt || Date.parse(offer.expiresAt) > now))
}

/**
 * Of the given unowned recordings, those some active provider covers: every one with a
 * covered holding, every one without a
 * recent miss for an `assume_available` provider, those with a recent positive resolve for
 * a `must_resolve` provider. Recordings a `must_resolve` provider has not answered for yet
 * are queued for resolving.
 */
export async function coveredRecordings(
  providers: readonly ActiveProvider[],
  allIds: readonly string[],
  { executor = db, schedule = true }: { executor?: Executor; schedule?: boolean } = {},
): Promise<Set<string>> {
  // A covered holding needs no answer from anyone: its provider listed it. No miss counts
  // against it and nothing is resolved for it (holdings.ts).
  const listed = await listedHoldings(allIds, providers.filter((provider) => provider.collection).map((provider) => provider.id), executor)
  const held = new Set(listed.filter((row) => !row.waiting).map((row) => row.id))
  const ids = held.size === 0 ? allIds : allIds.filter((id) => !held.has(id))
  if (ids.length === 0) return held
  const mustResolve = providers.filter((provider) => provider.coverage === 'must_resolve')
  const now = Date.now()
  const fetchOffers = () => (mustResolve.length === 0
    ? Promise.resolve([])
    : executor.select({ providerId: acquisitionOffers.providerId, id: acquisitionOffers.recordingId }).from(acquisitionOffers).where(and(
        sql`${acquisitionOffers.recordingId} = any(${uuidArray(ids)})`,
        inArray(acquisitionOffers.providerId, mustResolve.map((provider) => provider.id)),
        gt(acquisitionOffers.resolvedAt, new Date(now - OFFER_TTL_MS)),
        sql`exists (select 1 from jsonb_array_elements(${acquisitionOffers.offers}) offer where offer->>'spatial' is null)`,
      )))
  const [misses, offers] = executor === db
    ? await Promise.all([currentMisses(ids, executor), fetchOffers()])
    : [await currentMisses(ids, executor), await fetchOffers()]
  const missed = new Set(misses.map((row) => `${row.providerId}:${row.id}`))
  // During backoff, skip only the provider that listed the file. Others may still cover it.
  const waiting = new Set(listed.filter((row) => row.waiting).map((row) => `${row.providerId}:${row.id}`))
  const offered = new Set(offers.map((row) => `${row.providerId}:${row.id}`))
  const covered = new Set<string>(held)
  for (const provider of providers) {
    const unresolved: string[] = []
    for (const id of ids) {
      const key = `${provider.id}:${id}`
      if (missed.has(key) || waiting.has(key)) continue
      if (provider.coverage === 'assume_available' || offered.has(key)) covered.add(id)
      else unresolved.push(id)
    }
    if (schedule && unresolved.length > 0) scheduleResolve(provider.id, unresolved)
  }
  return covered
}

/** Queues recordings for a batched `acquisition.resolve`, at most once per provider every few minutes. */
function scheduleResolve(providerId: string, ids: readonly string[], albumId: string | null = null) {
  const now = Date.now()
  let batch = pending.get(providerId)
  for (const id of ids) {
    const key = `${providerId}:${id}`
    if (now - (asked.get(key) ?? -Infinity) < timing.reaskMs) continue
    asked.set(key, now)
    if (!batch) pending.set(providerId, batch = new Map())
    batch.set(id, albumId)
  }
  if (batch && !flushTimer) {
    flushTimer = setTimeout(() => void flushResolves(), timing.debounceMs)
    flushTimer.unref()
  }
}

/** Checks the optimistic availability of the unowned tracks shown on an album page. */
export async function queueAlbumResolve(ids: readonly string[], albumId: string) {
  if (!ids.length) return
  const providers = (await activeProviders()).filter((provider) => provider.coverage === 'assume_available')
  if (!providers.length) return
  const [misses, offers] = await Promise.all([currentMisses(ids), cachedOffers(providers.map((provider) => provider.id), ids, FRESH_OFFER_MS)])
  const answered = new Set(misses.map(({ providerId, id }) => `${providerId}:${id}`))
  for (const row of offers) if (usableOffers(row.offers).some((offer) => !offer.spatial)) answered.add(`${row.providerId}:${row.recordingId}`)
  for (const { id } of providers) scheduleResolve(id, ids.filter((recordingId) => !answered.has(`${id}:${recordingId}`)), albumId)
}

/** Enqueues what `scheduleResolve` collected, in batches of the protocol's size. */
export async function flushResolves() {
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = null
  const now = Date.now()
  for (const [key, at] of asked) if (now - at >= timing.reaskMs) asked.delete(key)
  const items: { data: ResolveJob }[] = []
  for (const [providerId, recordings] of pending) {
    const list = [...recordings]
    for (let start = 0; start < list.length; start += RESOLVE_BATCH) {
      const batch = list.slice(start, start + RESOLVE_BATCH)
      const albums = Object.fromEntries(batch.filter(([, albumId]) => albumId !== null))
      items.push({ data: { providerId, recordingIds: batch.map(([id]) => id), albums } })
    }
  }
  pending.clear()
  if (items.length === 0) return
  try {
    await enqueueMany('acquisition.resolve', items)
  } catch (error) {
    // Lists must not fail because of this; the recordings are asked for again later.
    for (const { data } of items) for (const id of data.recordingIds) asked.delete(`${data.providerId}:${id}`)
    if (getConfig().LOG_LEVEL !== 'silent') console.error('[acquisition] Could not queue resolves', error)
  }
}

/**
 * Forgets which of a provider's recordings were asked about recently (in this process), so
 * lists queue them again at once: its answers no longer count (misses.ts).
 */
export function forgetAsked(providerId: string) {
  for (const key of asked.keys()) if (key.startsWith(`${providerId}:`)) asked.delete(key)
}

/**
 * Forgets recent resolve asks for specific recordings across all providers (in this
 * process), so cleared cache entries are resolved again right away.
 */
export function forgetAskedRecordings(recordingIds: readonly string[]) {
  if (recordingIds.length === 0) return
  const targets = new Set(recordingIds)
  for (const key of asked.keys()) {
    const sep = key.indexOf(':')
    if (sep !== -1 && targets.has(key.slice(sep + 1))) asked.delete(key)
  }
}

/** Forgets queued and remembered resolves. Called on shutdown and between tests. */
export function resetResolveQueue() {
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = null
  pending.clear()
  asked.clear()
}

/** `attempt` counts the times the provider was too busy to answer, for the backoff. */
export type ResolveJob = { providerId: string; recordingIds: string[]; albums?: Record<string, string | null>; attempt?: number }

/**
 * `acquisition.resolve`: asks a provider about recordings nobody has asked it about.
 * Publishes positive answers for required coverage and misses for optimistic coverage.
 */
export async function runResolveJob({ providerId, recordingIds, albums, attempt = 0 }: ResolveJob) {
  const provider = (await activeProviders()).find((candidate) => candidate.id === providerId)
  if (!provider) return
  const [resolvedRecordings, resolvedAlbums] = await Promise.all([
    resolveMerged('recordings', recordingIds),
    resolveMerged('albums', Object.values(albums ?? {}).filter((id): id is string => Boolean(id))),
  ])
  const targets = new Map<string, string | null>()
  for (const id of recordingIds) {
    const currentId = resolvedRecordings.get(id)
    if (!currentId) continue
    const rawAlbumId = albums?.[id] ?? null
    const currentAlbumId = rawAlbumId ? (resolvedAlbums.get(rawAlbumId) ?? null) : null
    if (!targets.has(currentId) || (targets.get(currentId) === null && currentAlbumId !== null)) {
      targets.set(currentId, currentAlbumId)
    }
  }
  if (targets.size === 0) return
  let answers: Map<string, ProviderOffer[]>
  try {
    const check = () => resolveUncached(provider, targets, provider.coverage === 'assume_available' ? FRESH_OFFER_MS : OFFER_TTL_MS)
    answers = provider.coverage === 'assume_available' ? await withRecordingResolve(provider, check) : await check()
  } catch (error) {
    // Unanswered recordings keep their current availability.
    if (!(error instanceof ProviderCallError)) throw error
    if (error.busy) {
      // Rate limited: not a fault to show the admin, and the answer is wanted soon, not in ten minutes.
      if (attempt < timing.busyRetries) {
        const nextAlbums = Object.fromEntries([...targets].filter(([, albumId]) => albumId !== null))
        await enqueue<ResolveJob>('acquisition.resolve', { providerId, recordingIds: [...targets.keys()], albums: nextAlbums, attempt: attempt + 1 }, {
          startAfter: busyWaitSeconds(attempt, error.retryAfterSeconds, { firstSeconds: timing.busyWaitSeconds }),
        })
      }
      return
    }
    await noteProviderError(provider.id, error.message)
    return
  }
  const changed = [...answers].filter(([, offers]) =>
    offers.some((offer) => !offer.spatial) === (provider.coverage === 'must_resolve')).map(([id]) => id)
  await announceAvailability(changed)
}

/** Serializes optimistic resolves across workers so a later batch can reuse the first answer. */
async function withRecordingResolve<T>(provider: ActiveProvider, work: () => Promise<T>): Promise<T> {
  const previous = resolving.get(provider.id)
  const next = (async () => {
    await previous?.catch(() => {})
    const result = await withSessionLock(`squirmy:acquisition:resolve:${provider.id}`, work)
    if (!result.locked) throw new ProviderCallError('A recording resolve is already running', true)
    return result.value
  })()
  resolving.set(provider.id, next)
  try {
    return await next
  } finally {
    if (resolving.get(provider.id) === next) resolving.delete(provider.id)
  }
}

/** Rechecks the database in the worker, including jobs enqueued before another batch answered. */
async function resolveUncached(provider: ActiveProvider, targets: Map<string, string | null>, ttl: number, requestedId?: string, timeoutMs?: number, trace?: ProviderTrace) {
  const ids = [...targets.keys()]
  const speculative = ids.filter((id) => id !== requestedId)
  const [owned, misses, offers, listed] = await Promise.all([
    ownedRecordings(speculative), currentMisses(ids), cachedOffers([provider.id], ids, ttl),
    provider.collection ? listedHoldings(speculative, [provider.id]) : [],
  ])
  const answered = new Set(misses.filter((miss) => miss.providerId === provider.id).map((miss) => miss.id))
  for (const row of listed) answered.add(row.id)
  for (const row of offers) if (usableOffers(row.offers).some((offer) => !offer.spatial)) answered.add(row.recordingId)
  for (const id of ids) if (owned.has(id) || answered.has(id)) targets.delete(id)
  return resolveRecordings(provider, targets, { timeoutMs, trace })
}

const searchingProviders = new Set<string>()

/** Give a cold catalog page one bounded resolve per provider before hiding unanswered songs. */
export async function resolveSearchRecordings(tracks: readonly RecordingTarget[]) {
  if (!tracks.length) return
  const providers = (await activeProviders()).filter((provider) => provider.coverage === 'must_resolve')
  await Promise.all(providers.map(async (provider) => {
    if (searchingProviders.has(provider.id)) return
    searchingProviders.add(provider.id)
    try {
      await resolveUncached(provider, new Map(tracks.map((track) => [track.recordingId, track.albumId])), OFFER_TTL_MS, undefined, 1500)
    } catch (error) {
      // The regular background resolve can still answer after a busy or slow provider.
      if (!(error instanceof ProviderCallError)) throw error
    } finally {
      searchingProviders.delete(provider.id)
    }
  }))
}

/** Uses the background cache, resolving neighbouring prefetch entries in the same call. */
export async function recordingOffers(provider: ActiveProvider, id: string, albumId: string | null, upcoming: readonly RecordingTarget[] = [], targetTier?: AudioTier | null, trace?: ProviderTrace): Promise<ProviderOffer[]> {
  const cached = await freshOffers(provider.id, id, targetTier)
  if (cached) {
    if (!targetTier && !cached.some((offer) => !offer.spatial)) {
      await recordMisses(db, provider.id, 'recording', [id], 'The provider has no free stereo offer for it', { keepOffers: supportsDolbyAtmos(provider) })
    }
    return cached
  }
  if (targetTier || provider.coverage === 'must_resolve') {
    return (await resolveRecordings(provider, new Map([[id, albumId]]), { updateStereoAvailability: !targetTier, trace })).get(id) ?? []
  }
  const { answers, offers } = await withRecordingResolve(provider, async () => {
    const targets = new Map(upcoming.map((track) => [track.recordingId, track.albumId]))
    targets.set(id, albumId)
    // The current acquisition has already checked ownership. Check again only for speculative entries.
    const answers = await resolveUncached(provider, targets, FRESH_OFFER_MS, id, undefined, trace)
    return { answers, offers: answers.get(id) ?? await freshOffers(provider.id, id) ?? [] }
  })
  await announceAvailability([...answers].filter(([recordingId, offers]) => recordingId !== id && !offers.some((offer) => !offer.spatial)).map(([recordingId]) => recordingId))
  return offers
}

/**
 * Asks a provider about recordings and stores each answer: usable offers in the positive
 * cache, and stereo availability when requested. Returns the usable offers by recording;
 * recordings the provider did not answer for are left out. Throws `ProviderCallError`.
 */
export async function resolveRecordings(provider: ActiveProvider, targets: ReadonlyMap<string, string | null>, { timeoutMs, updateStereoAvailability = true, trace }: {
  timeoutMs?: number; updateStereoAvailability?: boolean; trace?: ProviderTrace
} = {}): Promise<Map<string, ProviderOffer[]>> {
  const queries = await recordingQueries(targets)
  const entries = [...queries]
  const answers = new Map<string, ProviderOffer[]>()
  for (let start = 0; start < entries.length; start += RESOLVE_BATCH) {
    const chunk = entries.slice(start, start + RESOLVE_BATCH)
    const response = await resolveItems(provider, { items: chunk.map(([, recording], index) => ({ ref: String(index), kind: 'recording' as const, recording })) }, timeoutMs, trace)
    const byRef = new Map(response.items.map((item) => [item.ref, item.offers]))
    for (const [index, [id]] of chunk.entries()) {
      const offers = byRef.get(String(index))
      if (offers) answers.set(id, usableOffers(offers))
    }
  }
  await storeAnswers(provider, answers, updateStereoAvailability)
  return answers
}

async function storeAnswers(provider: ActiveProvider, answers: Map<string, ProviderOffer[]>, updateStereoAvailability: boolean) {
  if (answers.size === 0) return
  const { id: providerId, missEpoch } = provider
  const now = new Date()
  const keepEmpty = supportsDolbyAtmos(provider)
  const cache = [...answers].filter(([, offers]) => keepEmpty || offers.length > 0)
  await db.transaction(async (tx) => {
    // An answer from before a provider was reconfigured must not count at its new epoch.
    const [provider] = await tx.select({ missEpoch: acquisitionProviders.missEpoch }).from(acquisitionProviders)
      .where(and(eq(acquisitionProviders.id, providerId), eq(acquisitionProviders.enabled, true))).for('update')
    if (provider?.missEpoch !== missEpoch) throw new ProviderCallError('The provider changed during resolve', true)
    if (cache.length > 0) {
      await tx.insert(acquisitionOffers).values(cache.map(([recordingId, offers]) => ({ providerId, recordingId, offers, resolvedAt: now })))
        .onConflictDoUpdate({ target: [acquisitionOffers.providerId, acquisitionOffers.recordingId], set: { offers: sql`excluded.offers`, resolvedAt: now } })
    }
    if (!updateStereoAvailability) return
    const positive: string[] = []
    const negative: string[] = []
    for (const [id, offers] of answers) (offers.some((offer) => !offer.spatial) ? positive : negative).push(id)
    if (positive.length > 0) {
      await tx.delete(acquisitionMisses).where(and(
        eq(acquisitionMisses.providerId, providerId), eq(acquisitionMisses.entityType, 'recording'),
        inArray(acquisitionMisses.entityId, positive),
      ))
    }
    if (negative.length > 0) await recordMisses(tx, providerId, 'recording', negative, 'The provider has no free offer for it', { keepOffers: keepEmpty })
  })
}

/** Usable offers a provider returned for a recording within the last hour. */
async function freshOffers(providerId: string, recordingId: string, targetTier?: AudioTier | null): Promise<ProviderOffer[] | null> {
  const [row] = await cachedOffers([providerId], [recordingId], FRESH_OFFER_MS)
  if (!row) return null
  const offers = usableOffers(row.offers)
  if (targetTier) {
    return offers.length === row.offers.length && offers.some((offer) => offerMatchesTier(offer, targetTier)) ? offers : null
  }
  return offers.length ? offers : null
}

export function cachedOffers(providerIds: string[], ids: readonly string[], ttl: number) {
  return db.select({
    providerId: acquisitionOffers.providerId, recordingId: acquisitionOffers.recordingId,
    offers: sql<ProviderOffer[]>`${acquisitionOffers.offers}`,
  }).from(acquisitionOffers).where(and(
    inArray(acquisitionOffers.providerId, providerIds), sql`${acquisitionOffers.recordingId} = any(${uuidArray(ids)})`,
    gt(acquisitionOffers.resolvedAt, new Date(Date.now() - ttl)),
  ))
}

/** Deletes misses and offers too old to count. */
export async function expireCaches(now = Date.now()) {
  await expireMisses(now)
  await db.delete(acquisitionOffers).where(lt(acquisitionOffers.resolvedAt, new Date(now - OFFER_TTL_MS)))
}

/**
 * What the server knows about each recording, as a provider is asked about it. The album
 * is a release the recording is on, `albumId`'s when it is one of them, else the album
 * hint of a search stub.
 */
async function recordingQueries(targets: ReadonlyMap<string, string | null>): Promise<Map<string, ProviderRecordingQuery>> {
  if (targets.size === 0) return new Map()
  const rows = await db.execute<{
    id: string; mbid: string | null; isrcs: string[]; title: string; artist: string; durationMs: number | null
    albumTitle: string | null; albumMbid: string | null; year: number | null; disc: number | null; position: number | null
  }>(sql`
    select r.id, r.mbid, r.isrcs, r.title, r.artist_credit as artist, r.duration_ms as "durationMs",
      a.title as "albumTitle", a.mbid as "albumMbid", a.year, t.disc, t.position
    from unnest(${uuidArray([...targets.keys()])}, ${uuidArray([...targets.values()])}) as requested(id, album_id)
    join recordings r on r.id = requested.id
    left join lateral (
      select rel.album_id, rt.disc, rt.position from release_tracks rt join releases rel on rel.id = rt.release_id
      where rt.recording_id = r.id
      order by (rel.album_id = requested.album_id) desc nulls last, rt.id limit 1
    ) t on true
    left join albums a on a.id = coalesce(t.album_id, r.album_hint_id)`)
  return new Map(rows.map((row) => [row.id, {
    mbid: row.mbid,
    isrcs: row.isrcs ?? [],
    title: row.title,
    artist: row.artist,
    durationMs: row.durationMs,
    album: row.albumTitle === null ? null : { title: row.albumTitle, mbid: row.albumMbid, year: row.year, disc: row.disc, position: row.position },
  }]))
}

/**
 * Tells every client how available the recordings are now, and the albums they are on, so
 * rows turn gray or playable where they are. Nothing is refetched: a delivery or a miss
 * changes no list's members (cache is in no library), and searches are never run again
 * for it, which used to send every open search to the providers once per track.
 */
export async function announceAvailability(ids: readonly string[]) {
  const recordingIds = [...new Set(ids)]
  if (recordingIds.length === 0) return
  const albums = await db.execute<{ id: string }>(sql`
    select distinct rel.album_id as id from release_tracks rt join releases rel on rel.id = rt.release_id where rt.recording_id = any(${uuidArray(recordingIds)})
    union
    select album_id from media_files where recording_id = any(${uuidArray(recordingIds)}) and album_id is not null and (missing_since is null or remote)
    union
    select album_hint_id from recordings where id = any(${uuidArray(recordingIds)}) and album_hint_id is not null`)
  const [tracks, albumInfo] = await Promise.all([trackAvailability(recordingIds), albumAvailability(albums.map((album) => album.id))])
  await publishChanges('all', [{
    kind: 'availability',
    tracks: [...tracks].map(([id, availability]) => ({ id, availability })),
    albums: [...albumInfo].map(([id, info]) => ({ id, ...info })),
  }])
}
