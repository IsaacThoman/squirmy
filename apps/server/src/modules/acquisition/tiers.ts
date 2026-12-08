import type { AudioTier, ProviderOffer, SpatialAudio } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { codecFamily } from '../streaming/profiles.js'

export type TierRequest = { tier?: AudioTier | null; spatial?: SpatialAudio | null }

/** Stereo tiers first, spatial last. */
export const FORMAT_TIER_ORDER: readonly AudioTier[] = ['hi_res_lossless', 'lossless', 'lossy', 'dolby_atmos']

export function isMultichannelOffer(offer: ProviderOffer): boolean {
  return (offer.channels ?? 2) > 2
}

export function requestedTier({ tier, spatial }: TierRequest): AudioTier | null {
  return tier ?? (spatial === 'dolby_atmos' ? 'dolby_atmos' : null)
}

/** SQL equivalent of `requestedTier` on an acquisition job, including legacy rows. */
export function jobTier(job: string) {
  const row = sql.raw(job)
  return sql<AudioTier | null>`coalesce(${row}.tier, case when ${row}.spatial = 'dolby_atmos' then 'dolby_atmos' end)`
}

export function offerTier(offer: ProviderOffer): AudioTier {
  if (offer.spatial === 'dolby_atmos') return 'dolby_atmos'
  if (offer.lossless) return (offer.sampleRate ?? 0) > 48_000 || (offer.bitDepth ?? 0) > 16 ? 'hi_res_lossless' : 'lossless'
  return 'lossy'
}

export function offerCodec(offer: ProviderOffer): string {
  if (offer.format.toLowerCase() === 'm4a') {
    if (offer.spatial === 'dolby_atmos') return 'eac3'
    if (!offer.lossless && !offer.spatial) return 'aac'
  }
  return codecFamily({ codec: offer.format, container: offer.format, relPath: `.${offer.format}` })
}

export function offerMatchesTier(offer: ProviderOffer, targetTier: AudioTier | null): boolean {
  return targetTier ? offerTier(offer) === targetTier : !offer.spatial
}

export function offerQuality(offer: ProviderOffer, tier: AudioTier): number {
  return tier === 'lossless' || tier === 'hi_res_lossless'
    ? (offer.sampleRate ?? 0) * (offer.bitDepth ?? 0)
    : (offer.bitrate ?? 0)
}
