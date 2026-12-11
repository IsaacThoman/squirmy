import { type AlbumAcquirableFormats, type AudioTier, type ProviderOffer } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { notFound } from '../../lib/errors.js'
import { resolveOne } from '../catalog/redirects.js'
import { uuidArray } from '../catalog/sql.js'
import { versionId } from '../catalog/versions.js'
import { albumWithTracks, ownedTiersByRecording, providerAlbumQuery } from './catalog.js'
import { ProviderCallError, resolveItems } from './client.js'
import { activeProviders, providerSupportsTier, type ActiveProvider } from './providers.js'
import { cachedOffers, FRESH_OFFER_MS, RESOLVE_BATCH, resolveRecordings, usableOffers } from './resolve.js'
import { FORMAT_TIER_ORDER, isMultichannelOffer, jobTier, offerCodec, offerMatchesTier, offerQuality, offerTier } from './tiers.js'

async function inFlightTiers(albumId: string, ids: readonly string[]): Promise<Set<AudioTier>> {
  const rows = await db.execute<{ tier: AudioTier }>(sql`
    select distinct ${jobTier('j')} as tier from acquisition_jobs j
    where j.completed_at is null and ${jobTier('j')} is not null
      and (j.album_id = ${albumId} or j.recording_ids && ${uuidArray(ids)})`)
  return new Set(rows.map((row) => row.tier))
}

async function recordingFormats(provider: ActiveProvider, albumId: string, ids: readonly string[]): Promise<ProviderOffer[]> {
  const cached = await cachedOffers([provider.id], ids, FRESH_OFFER_MS)
  const offers = usableOffers(cached.flatMap((row) => row.offers))
  if (offers.length > 0 || cached.some((row) => row.offers.length === 0)) return offers
  // A cold picker sends at most one batch to each recording-only provider.
  const targets = new Map(ids.slice(0, RESOLVE_BATCH).map((id) => [id, albumId]))
  const answers = await resolveRecordings(provider, targets, { updateStereoAvailability: false })
  return [...answers.values()].flat()
}

export async function albumAcquirableFormats(id: string, providers: readonly ActiveProvider[]): Promise<AlbumAcquirableFormats> {
  const albumId = await resolveOne('albums', id)
  const found = albumId ? await albumWithTracks(albumId) : null
  if (!found) throw notFound('No such album', 'album_not_found')
  const trackCount = found.tracks.length
  if (trackCount === 0 || providers.length === 0) return { albumId: found.album.id, items: [] }

  const ids = [...new Set(found.tracks.map((track) => track.recordingId))]
  const album = providerAlbumQuery(found, () => true)
  const providerOffers: ProviderOffer[][] = []
  for (const provider of providers) {
    try {
      if (provider.capabilities.kinds.includes('album')) {
        const response = await resolveItems(provider, { items: [{ ref: 'album', kind: 'album', album }] })
        providerOffers.push(response.items.find((item) => item.ref === 'album')?.offers ?? [])
      } else if (provider.capabilities.kinds.includes('recording')) {
        providerOffers.push(await recordingFormats(provider, found.album.id, ids))
      }
    } catch (error) {
      if (!(error instanceof ProviderCallError)) throw error
    }
  }
  const best = new Map<AudioTier, ProviderOffer>()
  for (const offer of usableOffers(providerOffers.flat())) {
    const tier = offerTier(offer)
    const current = best.get(tier)
    const stereoBetter = tier !== 'dolby_atmos' && current && isMultichannelOffer(current) !== isMultichannelOffer(offer)
    if (!current || (stereoBetter ? !isMultichannelOffer(offer) : offerQuality(offer, tier) > offerQuality(current, tier))) best.set(tier, offer)
  }
  if (best.size === 0) return { albumId: found.album.id, items: [] }

  const [owned, inFlight] = await Promise.all([ownedTiersByRecording(ids), inFlightTiers(found.album.id, ids)])
  const items = FORMAT_TIER_ORDER.flatMap((tier) => {
    const offer = best.get(tier)
    if (!offer) return []
    const ownedTrackCount = found.tracks.filter((track) => owned.get(track.recordingId)?.has(tier)).length
    return [{
      tier,
      ...(found.releaseId ? { versionId: versionId(found.releaseId, tier) } : {}),
      label: offer.label ?? null,
      quality: { tier, codec: offerCodec(offer), sampleRate: offer.sampleRate ?? null, bitDepth: offer.bitDepth ?? null, bitrate: offer.bitrate ?? null },
      trackCount, ownedTrackCount, missingTrackCount: trackCount - ownedTrackCount, inFlight: inFlight.has(tier),
    }]
  })
  return { albumId: found.album.id, items }
}

/** Cooldown after a failed tier-specific playback fetch before retrying the same tier on demand. */
const TIER_FAILURE_COOLDOWN_MS = 10 * 60_000

/**
 * Of the given `(recordingId, tier)` pairs, the ones that can be attempted on demand: an
 * active provider supports that tier, no job for that recording and tier failed recently
 * (ignoring failures from before `pickedAt`, so explicitly picking a format always tries it),
 * and for non-picked stereo tiers, cached fresh offers have not already ruled out every
 * supporting provider.
 */
export async function acquirableRecordingTiers(pairs: readonly { recordingId: string; tier: AudioTier; pickedAt?: Date }[]): Promise<Set<string>> {
  if (pairs.length === 0) return new Set()
  const providers = await activeProviders()
  if (providers.length === 0) return new Set()
  const supportingByTier = new Map<AudioTier, ActiveProvider[]>()
  for (const tier of FORMAT_TIER_ORDER) {
    supportingByTier.set(tier, providers.filter((provider) => providerSupportsTier(provider, tier)))
  }
  const supported = pairs.filter(({ tier }) => (supportingByTier.get(tier)?.length ?? 0) > 0)
  if (supported.length === 0) return new Set()
  const ids = [...new Set(supported.map((pair) => pair.recordingId))]
  const since = new Date(Date.now() - TIER_FAILURE_COOLDOWN_MS)
  const checkOffers = supported.some(({ tier, pickedAt }) => tier !== 'dolby_atmos' && !pickedAt)
  const [failed, cached] = await Promise.all([
    db.execute<{ id: string; tier: AudioTier; completedAt: Date }>(sql`
      select unnest(j.recording_ids) as id, ${jobTier('j')} as tier, max(j.completed_at) as "completedAt"
      from acquisition_jobs j
      where j.status in ('failed', 'rejected') and j.completed_at > ${since.toISOString()}
        and ${jobTier('j')} is not null and j.recording_ids && ${uuidArray(ids)}
      group by 1, 2`),
    checkOffers ? cachedOffers(providers.map((provider) => provider.id), ids, FRESH_OFFER_MS) : Promise.resolve([]),
  ])
  const latestFailure = new Map(failed.map((row) => [`${row.id}:${row.tier}`, new Date(row.completedAt).getTime()]))
  const offersByProviderRecording = new Map(cached.map((row) => [`${row.providerId}:${row.recordingId}`, usableOffers(row.offers)]))
  return new Set(supported.flatMap(({ recordingId, tier, pickedAt }) => {
    const key = `${recordingId}:${tier}`
    const failedAt = latestFailure.get(key)
    const cutoff = pickedAt ? Math.max(since.getTime(), pickedAt.getTime()) : since.getTime()
    if (failedAt !== undefined && failedAt > cutoff) return []
    if (tier !== 'dolby_atmos' && !pickedAt) {
      const supporting = supportingByTier.get(tier) ?? []
      const allCached = supporting.every((provider) => offersByProviderRecording.has(`${provider.id}:${recordingId}`))
      if (allCached && !supporting.some((provider) => offersByProviderRecording.get(`${provider.id}:${recordingId}`)!.some((offer) => offerMatchesTier(offer, tier)))) {
        return []
      }
    }
    return [key]
  }))
}
