import type {
  AcquirableFormat, AlbumDetail, AlbumVersion, AudioFormatRule, AudioTier, TrackVersion, VersionPickRequest, VersionQuality,
} from '@squirmy/contracts'
import { dolbyAtmosFromFormats, isDefaultStereoFormats, normalizeAudioFormats } from '@squirmy/contracts/runtime'
import { canFetch, type Viewer } from './availability.js'
import { plural } from './format.js'
import { audioFormat, audioQualityLabel, codecLabel, formatBitrate, formatSampleRate, type AudioFormat } from './signal.js'

/**
 * Labels and unified choices for the formats and editions of an album or a song (`AlbumVersion`
 * and `AcquirableFormat`), worded alike on every client: the album Format picker and Track info.
 */

/** Automatic ranking: stereo formats always rank ahead of Dolby Atmos. */
const tierRank: Record<AudioTier, number> = { dolby_atmos: 0, lossy: 1, lossless: 2, hi_res_lossless: 3 }
/** Display order inside a format picker: best stereo first, then spatial. */
export const FORMAT_TIER_ORDER: readonly AudioTier[] = ['hi_res_lossless', 'lossless', 'lossy', 'dolby_atmos']
const STEREO_TIERS: readonly AudioTier[] = ['hi_res_lossless', 'lossless', 'lossy']

/** Extracts the tier from a version id (`<releaseId>:<tier>`), or null if malformed. */
export function versionTier(versionId: string | null | undefined): AudioTier | null {
  if (!versionId) return null
  const sep = versionId.lastIndexOf(':')
  if (sep < 0) return null
  const tier = versionId.slice(sep + 1)
  return tier === 'hi_res_lossless' || tier === 'lossless' || tier === 'dolby_atmos' || tier === 'lossy' ? tier : null
}

/** Extracts the release id from a version id (`<releaseId>:<tier>`). */
export function versionReleaseId(versionId: string): string {
  const sep = versionId.lastIndexOf(':')
  return sep < 0 ? versionId : versionId.slice(0, sep)
}

export type FormatPreferenceOptions = {
  /** Legacy Dolby Atmos preference, honored when `audioFormats` is omitted. */
  preferAtmos?: boolean
  /** The user's prioritized audio format list. */
  audioFormats?: readonly AudioFormatRule[]
  /** Whether the playback device can natively decode Dolby Atmos (E-AC-3). Defaults to true. */
  atmosCapable?: boolean
}

function rankMap(options: FormatPreferenceOptions): { ranks: Record<AudioTier, number>; preferStereoPool: boolean } {
  if (options.audioFormats) {
    const normalized = normalizeAudioFormats(options.audioFormats)
    const atmosCapable = options.atmosCapable !== false
    const atmosAhead = atmosCapable && dolbyAtmosFromFormats(normalized) === 'auto'
    const ordered = atmosCapable
      ? normalized.map(rule => rule.tier)
      : [...normalized.filter(rule => rule.tier !== 'dolby_atmos').map(rule => rule.tier), 'dolby_atmos' as const]
    const ranks = {} as Record<AudioTier, number>
    ordered.forEach((tier, index) => { ranks[tier] = ordered.length - index })
    return { ranks, preferStereoPool: !atmosAhead }
  }
  if (options.preferAtmos && options.atmosCapable !== false) {
    return { ranks: { dolby_atmos: 4, hi_res_lossless: 3, lossless: 2, lossy: 1 }, preferStereoPool: false }
  }
  return { ranks: tierRank, preferStereoPool: true }
}

/**
 * The format line of an album's header ("FLAC", "AAC 320kbps", "Dolby Atmos"): the format of
 * the version that plays. A picked version says its own (falling back to the picked tier's
 * name when files have not arrived on the server yet). Automatic follows the user's format
 * priority (stereo by default, or `options.audioFormats` / `options.preferAtmos` when given),
 * preferring a complete version over a partial one. Null when the server holds no files and
 * nothing is picked.
 */
export function albumFormat(
  album: Pick<AlbumDetail, 'ownedVersions' | 'versionId'>,
  options: FormatPreferenceOptions = {},
): AudioFormat | null {
  const versions = album.ownedVersions
  if (album.versionId) {
    const picked = versions.find(version => version.id === album.versionId)
    if (picked) {
      return audioFormat({
        codec: picked.quality.codec,
        lossless: picked.quality.tier === 'lossless' || picked.quality.tier === 'hi_res_lossless',
        bitrate: picked.quality.bitrate,
        tier: picked.quality.tier,
      })
    }
    const tier = versionTier(album.versionId)
    if (tier) {
      const label = audioTierLabel(tier)
      return { label, accessibilityLabel: label }
    }
  }
  const held = versions.filter(version => version.ownedTrackCount > 0)
  const { ranks, preferStereoPool } = rankMap(options)
  const stereo = preferStereoPool ? held.filter(version => version.quality.tier !== 'dolby_atmos') : held
  const pool = stereo.length > 0 ? stereo : held
  const complete = pool.filter(version => version.trackCount > 0 && version.ownedTrackCount >= version.trackCount)
  const candidates = complete.length > 0 ? complete : pool
  const best = candidates.reduce<AlbumVersion | null>((best, version) => !best || better(version.quality, best.quality, ranks) ? version : best, null)
  return best ? audioFormat({ codec: best.quality.codec, lossless: best.quality.tier === 'lossless' || best.quality.tier === 'hi_res_lossless', bitrate: best.quality.bitrate, tier: best.quality.tier }) : null
}

const better = (a: VersionQuality, b: VersionQuality, ranks: Record<AudioTier, number>) =>
  ranks[a.tier] !== ranks[b.tier] ? ranks[a.tier] > ranks[b.tier] : (a.bitrate ?? 0) > (b.bitrate ?? 0)

/** Whether the album holds two versions or more on the server. */
export function hasVersions(album: Pick<AlbumDetail, 'ownedVersions'>): boolean {
  return album.ownedVersions.length > 1
}

/** Whether the album holds files across two or more distinct MusicBrainz editions (releases). */
export function hasMultipleEditions(versions: readonly Pick<AlbumVersion, 'id'>[]): boolean {
  return new Set(versions.map(version => versionReleaseId(version.id))).size > 1
}

/** Whether the viewer can open the unified album format selector. */
export function canChooseAlbumFormat(
  album: Pick<AlbumDetail, 'ownedVersions' | 'canAcquireFormats'> | null | undefined,
  viewer: Viewer | null | undefined,
): boolean {
  if (!album) return false
  return hasVersions(album) || Boolean(album.canAcquireFormats && canFetch(viewer))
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
 * Clean primary title for a format option in the picker: provider's label when set, else
 * "Hi-Res Lossless", "Lossless", "Dolby Atmos", or the lossy codec ("AAC", "MP3", "Opus").
 */
export function formatTitle(quality: VersionQuality, label?: string | null): string {
  const custom = label?.trim()
  if (custom) return custom
  if (quality.tier === 'lossy') return codecLabel(quality.codec)
  return audioTierLabel(quality.tier)
}

/**
 * Concise technical spec under `formatTitle`: "FLAC · 24-bit/96 kHz", "FLAC · 16-bit/44.1 kHz",
 * "E-AC-3 · 773 kbps", or "320 kbps" for lossy (whose codec is already the title).
 */
export function formatSpec(quality: VersionQuality): string | null {
  const codec = codecLabel(quality.codec)
  if (quality.tier === 'dolby_atmos') return quality.bitrate ? `${codec} · ${formatBitrate(quality.bitrate)}` : codec
  if (quality.tier === 'lossy') return quality.bitrate ? formatBitrate(quality.bitrate) : null
  const resolution = [quality.bitDepth ? `${quality.bitDepth}-bit` : null, quality.sampleRate ? formatSampleRate(quality.sampleRate) : null].filter(Boolean).join('/')
  return resolution ? `${codec} · ${resolution}` : codec
}

/**
 * The files' quality in one line: "Hi-Res Lossless · FLAC 24-bit/96 kHz", "Lossless · ALAC 16-bit/44.1 kHz",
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

/** What choosing a format sends to `PUT /me/versions/album/:id`, or null for `DELETE` (Automatic). */
export type AlbumFormatPick = VersionPickRequest | null

/** One selectable row in the unified album format picker. */
export type AlbumFormatChoice = {
  id: string
  pick: AlbumFormatPick
  title: string
  /** Technical detail (e.g. "FLAC · 24-bit/96 kHz", "320 kbps", "Best stereo"). */
  detail: string | null
  /** Short server/fetch status ("On server", "10 of 11 on server", "On demand", "Fetching…"), or null. */
  status: string | null
  /** Single combined subtitle line ("FLAC · 24-bit/96 kHz · On demand") for compact rows. */
  subtitle: string | null
  tier: AudioTier | null
  spatial: boolean
  checked: boolean
  inFlight: boolean
}

/** A grouped section of format choices (e.g. Automatic, Stereo, Spatial, or a specific edition). */
export type AlbumFormatGroup = {
  id: string
  heading: string | null
  subheading: string | null
  choices: AlbumFormatChoice[]
}

const joinSubtitle = (detail: string | null, status: string | null): string | null =>
  [detail, status].filter(Boolean).join(' · ') || null

function ownedStatus(version: Pick<AlbumVersion, 'trackCount' | 'ownedTrackCount'>, inFlight: boolean, showOnServer: boolean): string | null {
  if (inFlight) return 'Fetching…'
  if (version.trackCount > 0 && version.ownedTrackCount < version.trackCount) {
    return `${version.ownedTrackCount.toLocaleString()} of ${version.trackCount.toLocaleString()} on server`
  }
  return showOnServer ? 'On server' : null
}

/**
 * Builds the unified, human-readable format choices for an album page:
 *
 * - Automatic (best stereo by default, or best available when the user opted into Dolby Atmos)
 * - When all held files belong to a single edition (the common case, and all on-demand albums),
 *   merges owned versions and provider-acquirable formats by tier into clean Stereo and Spatial
 *   groups without repeating the release's year, format or label.
 * - When the server holds multiple distinct editions (e.g. a 1973 vinyl rip and a 2011 remaster),
 *   groups choices by edition so the user can tell pressings apart while keeping format names first.
 */
function automaticDetail(options: FormatPreferenceOptions): string {
  if (options.audioFormats) {
    const normalized = normalizeAudioFormats(options.audioFormats)
    const tiers = normalized.map(rule => rule.tier)
    const isDefaultOrder = tiers[0] === 'hi_res_lossless' && tiers[1] === 'lossless' && tiers[2] === 'lossy' && tiers[3] === 'dolby_atmos'
    if (isDefaultOrder) return 'Best stereo'
    const isAtmosFirstDefault = tiers[0] === 'dolby_atmos' && tiers[1] === 'hi_res_lossless' && tiers[2] === 'lossless' && tiers[3] === 'lossy'
    if (isAtmosFirstDefault) return 'Best available'
    return 'Your format order'
  }
  return options.preferAtmos ? 'Best available' : 'Best stereo'
}

export function albumFormatChoices(
  album: Pick<AlbumDetail, 'ownedVersions' | 'versionId'>,
  acquirable?: readonly AcquirableFormat[],
  options: FormatPreferenceOptions = {},
): AlbumFormatGroup[] {
  const owned = album.ownedVersions
  const pickedId = album.versionId
  const pickedTier = versionTier(pickedId)
  const acquirableByTier = new Map((acquirable ?? []).map(format => [format.tier, format]))
  const hasRemote = (acquirable ?? []).some(format => format.missingTrackCount > 0)
  const groups: AlbumFormatGroup[] = []

  const autoDetail = automaticDetail(options)
  groups.push({
    id: 'automatic',
    heading: null,
    subheading: null,
    choices: [{
      id: 'automatic',
      pick: null,
      title: 'Automatic',
      detail: autoDetail,
      status: null,
      subtitle: autoDetail,
      tier: null,
      spatial: false,
      checked: !pickedId,
      inFlight: false,
    }],
  })

  if (!hasMultipleEditions(owned)) {
    const ownedByTier = new Map(owned.map(version => [version.quality.tier, version]))
    const buildSingle = (tier: AudioTier): AlbumFormatChoice | null => {
      const held = ownedByTier.get(tier)
      const remote = acquirableByTier.get(tier)
      if (held) {
        const title = formatTitle(held.quality, remote?.label)
        const detail = formatSpec(held.quality)
        const inFlight = Boolean(remote?.inFlight)
        const status = ownedStatus(held, inFlight, hasRemote)
        return {
          id: held.id,
          pick: { versionId: held.id },
          title,
          detail,
          status,
          subtitle: joinSubtitle(detail, status),
          tier,
          spatial: tier === 'dolby_atmos',
          checked: pickedId === held.id,
          inFlight,
        }
      }
      if (remote) {
        const title = formatTitle(remote.quality, remote.label)
        const detail = formatSpec(remote.quality)
        const status = remote.inFlight ? 'Fetching…' : remote.missingTrackCount === 0 ? 'On server' : 'On demand'
        return {
          id: remote.versionId ?? `tier:${tier}`,
          pick: remote.versionId ? { versionId: remote.versionId } : { tier },
          title,
          detail,
          status,
          subtitle: joinSubtitle(detail, status),
          tier,
          spatial: tier === 'dolby_atmos',
          checked: Boolean(pickedId && (remote.versionId ? pickedId === remote.versionId : pickedTier === tier)),
          inFlight: remote.inFlight,
        }
      }
      if (pickedId && pickedTier === tier) {
        const title = audioTierLabel(tier)
        const status = 'On demand'
        return {
          id: pickedId,
          pick: { versionId: pickedId },
          title,
          detail: null,
          status,
          subtitle: status,
          tier,
          spatial: tier === 'dolby_atmos',
          checked: true,
          inFlight: false,
        }
      }
      return null
    }

    const stereoChoices = STEREO_TIERS.map(buildSingle).filter((choice): choice is AlbumFormatChoice => choice !== null)
    const atmosChoice = buildSingle('dolby_atmos')
    if (stereoChoices.length > 0) {
      groups.push({ id: 'stereo', heading: atmosChoice ? 'Stereo' : 'Format', subheading: null, choices: stereoChoices })
    }
    if (atmosChoice) {
      groups.push({ id: 'spatial', heading: 'Spatial', subheading: null, choices: [atmosChoice] })
    }
    return groups
  }

  // Multiple distinct MusicBrainz editions held on the server: group by edition.
  const byEdition = new Map<string, AlbumVersion[]>()
  for (const version of owned) {
    const releaseId = versionReleaseId(version.id)
    const list = byEdition.get(releaseId)
    if (list) list.push(version)
    else byEdition.set(releaseId, [version])
  }
  const representedTiers = new Set<AudioTier>()
  for (const [releaseId, versions] of byEdition) {
    const sorted = [...versions].sort((a, b) => FORMAT_TIER_ORDER.indexOf(a.quality.tier) - FORMAT_TIER_ORDER.indexOf(b.quality.tier))
    const first = sorted[0]!
    const choices: AlbumFormatChoice[] = sorted.map(version => {
      representedTiers.add(version.quality.tier)
      const remote = acquirableByTier.get(version.quality.tier)
      const sameEditionRemote = remote && (!remote.versionId || versionReleaseId(remote.versionId) === releaseId) ? remote : undefined
      const title = formatTitle(version.quality, sameEditionRemote?.label)
      const detail = formatSpec(version.quality)
      const inFlight = Boolean(sameEditionRemote?.inFlight)
      const status = ownedStatus(version, inFlight, false)
      return {
        id: version.id,
        pick: { versionId: version.id },
        title,
        detail,
        status,
        subtitle: joinSubtitle(detail, status),
        tier: version.quality.tier,
        spatial: version.quality.tier === 'dolby_atmos',
        checked: pickedId === version.id,
        inFlight,
      }
    })
    groups.push({
      id: `edition:${releaseId}`,
      heading: versionTitle(first),
      subheading: versionDetail(first),
      choices,
    })
  }

  // Any acquirable tiers not yet held on any edition (or whose pick is unheld) go in an On demand section.
  const extraChoices: AlbumFormatChoice[] = []
  for (const tier of FORMAT_TIER_ORDER) {
    const remote = acquirableByTier.get(tier)
    const alreadyOnTarget = remote?.versionId ? owned.some(version => version.id === remote.versionId) : representedTiers.has(tier)
    if (remote && !alreadyOnTarget) {
      const title = formatTitle(remote.quality, remote.label)
      const detail = formatSpec(remote.quality)
      const status = remote.inFlight ? 'Fetching…' : 'On demand'
      extraChoices.push({
        id: remote.versionId ?? `tier:${tier}`,
        pick: remote.versionId ? { versionId: remote.versionId } : { tier },
        title,
        detail,
        status,
        subtitle: joinSubtitle(detail, status),
        tier,
        spatial: tier === 'dolby_atmos',
        checked: Boolean(pickedId && (remote.versionId ? pickedId === remote.versionId : pickedTier === tier)),
        inFlight: remote.inFlight,
      })
    } else if (!remote && pickedId && pickedTier === tier && !owned.some(version => version.id === pickedId)) {
      extraChoices.push({
        id: pickedId,
        pick: { versionId: pickedId },
        title: audioTierLabel(tier),
        detail: null,
        status: 'On demand',
        subtitle: 'On demand',
        tier,
        spatial: tier === 'dolby_atmos',
        checked: true,
        inFlight: false,
      })
    }
  }
  if (extraChoices.length > 0) {
    groups.push({ id: 'on-demand', heading: 'On demand', subheading: null, choices: extraChoices })
  }
  return groups
}

/**
 * Whether playing songs from this album should wait for the server's authoritative state
 * (`preparing`) instead of optimistically loading whatever copy happens to be on disk:
 * true when the viewer picked a format that is missing or incomplete on the server, or when
 * the server only holds Dolby Atmos under stereo-by-default while an acquisition provider can
 * fetch stereo.
 */
export function albumNeedsPreparing(
  album: Pick<AlbumDetail, 'ownedVersions' | 'versionId' | 'canAcquireFormats'> | undefined,
  viewer?: Viewer | null,
  options?: FormatPreferenceOptions,
): boolean {
  if (!album?.canAcquireFormats || !canFetch(viewer)) return false
  const owned = album.ownedVersions ?? []
  if (album.versionId) {
    const picked = owned.find(version => version.id === album.versionId)
    return !picked || picked.trackCount === 0 || picked.ownedTrackCount < picked.trackCount
  }
  if (options?.audioFormats) {
    if (owned.length === 0) return false
    const normalized = normalizeAudioFormats(options.audioFormats)
    const atmosCapable = options.atmosCapable !== false
    if (isDefaultStereoFormats(normalized)) {
      if (atmosCapable && dolbyAtmosFromFormats(normalized) === 'auto') return false
      return owned.every(version => version.quality.tier === 'dolby_atmos')
    }
    const effective = atmosCapable ? normalized : normalized.filter(rule => rule.tier !== 'dolby_atmos')
    for (const rule of effective) {
      const complete = owned.some(version =>
        version.quality.tier === rule.tier && version.ownedTrackCount > 0
        && (version.trackCount === 0 || version.ownedTrackCount >= version.trackCount))
      if (complete) return false
      if (rule.acquireOnDemand) return true
    }
    return false
  }
  if (options?.preferAtmos) return false
  return owned.length > 0 && owned.every(version => version.quality.tier === 'dolby_atmos')
}
