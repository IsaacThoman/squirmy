import { DEFAULT_AUDIO_FORMATS, type AudioTier, type PlaybackQuery, type StreamProfile, type StreamQuality, type UserSettings } from '@squirmy/contracts'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { mediaFiles } from '../../database/schema.js'
import { filePreferences } from '../catalog/versions.js'
import { getUserSettings } from '../userdata/settings.js'
import { codecFamily, outputBitDepth, outputSampleRate, parseCodecs, profiles, type LegacyProfile, type MediaFile } from './profiles.js'

/** Transcode profiles in order of preference for each quality; the first the client decodes wins. */
const preference: Record<StreamQuality, LegacyProfile[]> = {
  original: ['opus_192', 'aac_256', 'mp3_320', 'opus_128', 'mp3_192'],
  high: ['opus_192', 'aac_256', 'mp3_320', 'opus_128', 'mp3_192'],
  data_saver: ['opus_96', 'opus_128', 'mp3_192', 'aac_256', 'mp3_320'],
}

/**
 * What to serve for `file` at `quality` to a client that decodes `codecs`.
 *
 * - `original` serves the file when the client decodes its codec.
 * - Otherwise the target is the first profile in the quality's preference list the client
 *   decodes: Opus 192k (or else AAC 256k) for `original` and `high`, Opus 96k (or else MP3 192k)
 *   for `data_saver`.
 * - A lossy file the client decodes at or below the target bitrate is served as is.
 * - A lossy file below the target that still needs a transcode gets the smallest playable
 *   profile at or above its own bitrate, so no bits are spent that the source never had.
 */
type Source = Pick<MediaFile, 'codec' | 'container' | 'relPath' | 'lossless' | 'bitrate'>
type Delivery = Pick<PlaybackQuery, 'containers' | 'engine'>

export function chooseProfile(file: Source, quality: StreamQuality, codecs: ReadonlySet<string>, delivery: Delivery = {}): StreamProfile {
  if (delivery.containers === 'fmp4') return chooseFragmentedProfile(file, quality, codecs, delivery.engine)
  const plays = codecs.has(codecFamily(file))
  if (plays && quality === 'original') return 'original'
  const ranked = preference[quality]
  const playable = ranked.filter((profile) => codecs.has(profiles[profile].codec))
  const target = playable[0] ?? ranked[0]!
  const targetBitrate = profiles[target].bitrate
  if (file.lossless || !file.bitrate || file.bitrate > targetBitrate) return target
  if (plays) return 'original'
  const source = file.bitrate
  const enough = playable.filter((profile) => profiles[profile].bitrate >= source && profiles[profile].bitrate <= targetBitrate)
  return enough.sort((a, b) => profiles[a].bitrate - profiles[b].bitrate)[0] ?? target
}

function chooseFragmentedProfile(file: Source, quality: StreamQuality, codecs: ReadonlySet<string>, engine: Delivery['engine']): StreamProfile {
  const opus = codecs.has('opus')
  const mse = engine === 'mse' || (engine === undefined && !opus && !codecs.has('eac3'))
  const family = codecFamily(file)
  let direct: StreamProfile | undefined
  if (!mse && codecs.has(family)) direct = 'original'
  if (mse) {
    if (family === 'mp3' && codecs.has('mp3_mp4')) direct = 'copy_mp4'
    else if (family === 'mp3' && codecs.has('mp3')) direct = 'original'
    else if ((family === 'aac' || family === 'flac') && codecs.has(family)) direct = 'copy_mp4'
  }
  if (quality === 'original') {
    if (direct) return direct
    if (file.lossless && codecs.has('flac')) return 'flac_mp4'
  }
  const target = mse || !opus
    ? (quality === 'data_saver' ? 'aac_mp4_160' : 'aac_mp4_256')
    : (quality === 'data_saver' ? 'opus_mp4_96' : 'opus_mp4_192')
  if (direct && !file.lossless && file.bitrate && file.bitrate <= profiles[target].bitrate) return direct
  // Some MSE clients only advertise FLAC and an MPEG byte stream.
  if (codecs.has(profiles[target].codec)) return target
  if (codecs.has('flac')) return 'flac_mp4'
  if (direct) return direct
  return target
}

export type FileSelection = {
  file: MediaFile
  profile: StreamProfile
  /** The version the file is of (`catalog/versions.ts`), when it is on an album. */
  versionId: string | null
}

/** What reaches the client from `file` as `profile`: lossless or not, and how fine. */
function delivered(file: MediaFile, profile: StreamProfile) {
  if (profile === 'original') return { lossless: file.lossless, fineness: file.lossless ? (file.sampleRate ?? 0) * (file.bitDepth ?? 16) : file.bitrate ?? 0 }
  const lossless = profile === 'flac_mp4' || (profile === 'copy_mp4' && file.lossless)
  if (lossless) return { lossless, fineness: (outputSampleRate(file, profile) ?? 0) * (outputBitDepth(file, profile) ?? 16) }
  const spec = profiles[profile]
  return { lossless, fineness: 'bitrate' in spec && spec.bitrate ? spec.bitrate : file.bitrate ?? 0 }
}

/** Matches `tierOf` in `catalog/versions.ts`. */
function fileTier(file: MediaFile): AudioTier {
  if (file.lossless) {
    return (file.sampleRate ?? 0) > 48_000 || (file.bitDepth ?? 0) > 16 ? 'hi_res_lossless' : 'lossless'
  }
  if (codecFamily(file) === 'eac3' && (file.channels ?? 0) > 2) return 'dolby_atmos'
  return 'lossy'
}

/** The tier that actually reaches the client after applying `profile`. */
function deliveredTier(file: MediaFile, profile: StreamProfile): AudioTier {
  if (profile === 'original') return fileTier(file)
  const lossless = profile === 'flac_mp4' || (profile === 'copy_mp4' && file.lossless)
  if (!lossless) return 'lossy'
  const sampleRate = outputSampleRate(file, profile) ?? file.sampleRate ?? 0
  const bitDepth = outputBitDepth(file, profile) ?? file.bitDepth ?? 16
  return sampleRate > 48_000 || bitDepth > 16 ? 'hi_res_lossless' : 'lossless'
}

/**
 * Picks the file to play for a recording and the profile to serve it with. Among present
 * files, in order: the one in the user's pick for the song; the user's pick for `albumId`
 * (exact edition+tier on `albumId`, matching tier on `albumId`, then matching tier on another
 * album); eligible stereo/Atmos copies ahead of non-Atmos multichannel and ineligible Atmos;
 * when `albumId` only holds eligible Dolby Atmos for the recording (no stereo copy on it),
 * higher-priority stereo copies from another album ahead of that Atmos copy; those on `albumId`;
 * those in the user's pick for their own album; the user's ordered `audioFormats` priority (with
 * `dolby_atmos` eligible only when the client decodes E-AC-3 at original quality); the best
 * the client receives (lossless first, then finer, then the file as it is over a transcode);
 * then lossless, higher bitrate, newest.
 * The album comes before stereo quality so a hi-res single never takes over a song mid-album,
 * while an album that only holds Dolby Atmos never forces Atmos over a higher-priority stereo
 * copy living on another release (such as a pre-release single).
 * See docs/architecture.md, "Editions and versions". Null when the recording has no
 * present file.
 */
export async function selectFile(
  recordingId: string,
  options: { albumId?: string; codecs?: string; quality: StreamQuality; originalOnly?: boolean; userId?: string; userSettings?: UserSettings } & Delivery,
): Promise<FileSelection | null> {
  const files = await db.select().from(mediaFiles)
    .where(and(eq(mediaFiles.recordingId, recordingId), isNull(mediaFiles.missingSince)))
    .orderBy(desc(mediaFiles.lossless), sql`${mediaFiles.bitrate} desc nulls last`, desc(mediaFiles.addedAt), mediaFiles.id)
  if (files.length === 0) return null
  const codecs = parseCodecs(options.codecs)
  const [preferences, settings] = await Promise.all([
    filePreferences(options.userId, recordingId, files.map((file) => file.id), options.albumId),
    options.userSettings ?? (options.userId ? getUserSettings(options.userId).catch(() => undefined) : undefined),
  ])
  const formats = settings?.audioFormats ?? DEFAULT_AUDIO_FORMATS
  const tierOrder = new Map(formats.map((rule, index) => [rule.tier, index]))
  const ineligibleRank = formats.length
  const atmosRank = tierOrder.get('dolby_atmos') ?? ineligibleRank
  const candidates = files.map((file, order) => {
    const profile = options.originalOnly ? 'original' : chooseProfile(file, options.quality, codecs, options)
    const preference = preferences.get(file.id)
    const reaches = delivered(file, profile)
    const tier = fileTier(file)
    const multichannel = (file.channels ?? 0) > 2
    const atmos = tier === 'dolby_atmos'
    const atmosEligible = atmos && codecs.has('eac3') && options.quality === 'original' && profile === 'original'
    // Stereo (<= 2 channels) and eligible Dolby Atmos rank by the user's `audioFormats` order.
    // Non-Atmos multichannel (e.g. 5.1 FLAC) and ineligible Atmos (non-E-AC-3 device or
    // transcoded quality) rank behind them so they never override an eligible copy.
    // A transcode that downgrades a source to a lower-priority tier drops to its delivered rank
    // (so a direct lossless ALAC beats a hi-res FLAC transcoded to lossy), while never promoting
    // a transcoded lossless source above its own tier when a user prefers lossy files.
    const channelGroup = (!multichannel || atmosEligible) ? 0 : 1
    const sourceRank = atmos && !atmosEligible ? ineligibleRank : (tierOrder.get(tier) ?? ineligibleRank)
    const deliveredRank = atmos && !atmosEligible ? ineligibleRank : (tierOrder.get(deliveredTier(file, profile)) ?? ineligibleRank)
    const formatRank = Math.max(sourceRank, deliveredRank)
    const onAlbum = Boolean(options.albumId && file.albumId === options.albumId)
    return { file, profile, preference, reaches, atmos, channelGroup, sourceRank, formatRank, onAlbum, order }
  })
  // When the requested album only holds Dolby Atmos (no eligible stereo copy on it — e.g. its
  // stereo copy lives on a pre-release single), don't let the album match force Atmos ahead of
  // a higher-priority stereo copy from another album.
  const albumHasOnlyAtmos = Boolean(options.albumId)
    && candidates.some((item) => item.onAlbum && item.channelGroup === 0 && item.atmos)
    && !candidates.some((item) => item.onAlbum && item.channelGroup === 0 && !item.atmos)
  const ranked = candidates.map(({ file, profile, preference, reaches, atmos, channelGroup, sourceRank, formatRank, onAlbum, order }) => {
    const albumPickRank = options.albumId
      ? (onAlbum && preference?.albumPick ? 0
        : onAlbum && preference?.albumTierPick ? 1
          : preference?.requestedAlbumTierPick ? 2 : 3)
      : (preference?.albumPick ? 0 : preference?.albumTierPick ? 1 : 3)
    const stereoAheadOfAlbumAtmos = albumHasOnlyAtmos && channelGroup === 0 && !atmos && formatRank < atmosRank ? 0 : 1
    const key = [
      preference?.songPick ? 0 : 1,
      albumPickRank,
      channelGroup,
      stereoAheadOfAlbumAtmos,
      options.albumId && !onAlbum ? 1 : 0,
      preference?.albumPick ? 0 : preference?.albumTierPick ? 1 : 2,
      formatRank,
      sourceRank,
      reaches.lossless ? 0 : 1,
      -reaches.fineness,
      profile === 'original' ? 0 : 1,
      // The query's order: lossless, higher bitrate, newest.
      order,
    ]
    return { file, profile, key, versionId: preference?.versionId ?? null }
  })
  ranked.sort((a, b) => {
    for (let index = 0; index < a.key.length; index++) if (a.key[index] !== b.key[index]) return a.key[index]! - b.key[index]!
    return 0
  })
  const { file, profile, versionId } = ranked[0]!
  return { file, profile, versionId }
}
