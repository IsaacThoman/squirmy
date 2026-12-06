import type { AcquirableFormat, AlbumDetail, AlbumVersion, AudioTier, TrackVersion, VersionQuality } from '@squirmy/contracts'
import { plural } from './format.js'
import { audioFormat, audioQualityLabel, codecLabel, formatBitrate, formatSampleRate, type AudioFormat } from './signal.js'

/**
 * Labels for the versions of an album or a song the server holds (an edition in one quality
 * tier, `AlbumVersion`), worded alike on every client: the Versions control of an album page
 * and the versions in Track info.
 */

const tierRank: Record<AudioTier, number> = { lossy: 0, dolby_atmos: 1, lossless: 2, hi_res_lossless: 3 }

/**
 * The format line of an album's header ("FLAC", "MP3 320kbps"): the format of the version that
 * plays. A picked version says its own. Automatic plays each song from its best copy, so it says
 * the best version that has every song, or the best held at all when none has. The bitrate is
 * the version's mean, in the familiar step it rounds to. Null when the server holds no files.
 */
export function albumFormat(album: Pick<AlbumDetail, 'ownedVersions' | 'versionId'>): AudioFormat | null {
  const versions = album.ownedVersions
  const picked = album.versionId ? versions.find(version => version.id === album.versionId) : undefined
  const complete = versions.filter(version => version.trackCount > 0 && version.ownedTrackCount >= version.trackCount)
  const candidates = picked ? [picked] : complete.length > 0 ? complete : versions.filter(version => version.ownedTrackCount > 0)
  const best = candidates.reduce<AlbumVersion | null>((best, version) => !best || better(version.quality, best.quality) ? version : best, null)
  return best ? audioFormat({ codec: best.quality.codec, lossless: best.quality.tier === 'lossless' || best.quality.tier === 'hi_res_lossless', bitrate: best.quality.bitrate, tier: best.quality.tier }) : null
}

const better = (a: VersionQuality, b: VersionQuality) =>
  tierRank[a.tier] !== tierRank[b.tier] ? tierRank[a.tier] > tierRank[b.tier] : (a.bitrate ?? 0) > (b.bitrate ?? 0)

/** Whether the album page shows a Versions control: the server holds two versions or more. */
export function hasVersions(album: Pick<AlbumDetail, 'ownedVersions'>): boolean {
  return album.ownedVersions.length > 1
}

type Edition = Pick<AlbumVersion, 'disambiguation' | 'releaseDate' | 'format' | 'country' | 'label' | 'catalogNumber' | 'identified'>

const capitalized = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1)

/**
 * What tells the edition apart, in a few words: MusicBrainz's note ("2011 remaster"), else
 * its year and media ("1973 · 12″ Vinyl"). A copy no one matched to an edition is
 * "Unidentified edition".
 */
export function versionTitle(version: Edition): string {
  if (!version.identified) return 'Unidentified edition'
  if (version.disambiguation) return capitalized(version.disambiguation)
  const year = version.releaseDate?.slice(0, 4)
  return [year, version.format].filter(Boolean).join(' · ') || 'Edition'
}

/** The label, catalogue number and country, for the line under the title; null when none is known. */
export function versionDetail(version: Edition): string | null {
  if (!version.identified) return null
  const parts = [
    version.disambiguation ? [version.releaseDate?.slice(0, 4), version.format].filter(Boolean).join(' ') : null,
    version.label, version.catalogNumber, version.country,
  ]
  return parts.filter(Boolean).join(' · ') || null
}

/**
 * The files' quality: "Hi-Res Lossless · FLAC 24-bit/96 kHz", "Lossless · ALAC 16-bit/44.1 kHz",
 * "MP3 · 320 kbps".
 */
export function versionQuality(quality: VersionQuality): string {
  const codec = codecLabel(quality.codec)
  if (quality.tier === 'dolby_atmos') return quality.bitrate ? `Dolby Atmos · ${codec} · ${formatBitrate(quality.bitrate)}` : `Dolby Atmos · ${codec}`
  if (quality.tier === 'lossy') return quality.bitrate ? `${codec} · ${formatBitrate(quality.bitrate)}` : codec
  const resolution = [quality.bitDepth ? `${quality.bitDepth}-bit` : null, quality.sampleRate ? formatSampleRate(quality.sampleRate) : null].filter(Boolean).join('/')
  return `${audioQualityLabel(quality.tier)} · ${resolution ? `${codec} ${resolution}` : codec}`
}

/** "12 songs", or "9 of 12 songs" for a version that lacks some. */
export function versionSongs(version: Pick<AlbumVersion, 'trackCount' | 'ownedTrackCount'>): string {
  return version.ownedTrackCount < version.trackCount
    ? `${version.ownedTrackCount.toLocaleString()} of ${plural(version.trackCount, 'song')}`
    : plural(version.trackCount, 'song')
}

/** One line for a version in a menu: its title, then its quality. */
export function versionLabel(version: AlbumVersion | TrackVersion): string {
  return `${versionTitle(version)} — ${versionQuality(version.quality)}`
}

/** Display label for an acquirable format option: provider's label when set, else `versionQuality`. */
export function acquirableFormatLabel(format: Pick<AcquirableFormat, 'label' | 'quality'>): string {
  return format.label?.trim() || versionQuality(format.quality)
}

/** Secondary status line for an acquirable format option. */
export function acquirableFormatDetail(format: Pick<AcquirableFormat, 'ownedTrackCount' | 'missingTrackCount' | 'inFlight'>): string {
  if (format.inFlight) return 'Fetching…'
  if (format.missingTrackCount === 0) return 'On server'
  return format.ownedTrackCount > 0 ? `${plural(format.missingTrackCount, 'song')} to fetch` : plural(format.missingTrackCount, 'song')
}

const tierNames: Record<AudioTier, string> = {
  hi_res_lossless: 'Hi-Res Lossless',
  lossless: 'Lossless',
  dolby_atmos: 'Dolby Atmos',
  lossy: 'Lossy',
}

/** Short human-readable label for a quality tier (for job badges and status notices). */
export function audioTierLabel(tier: AudioTier): string {
  return tierNames[tier]
}
