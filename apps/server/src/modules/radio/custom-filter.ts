/**
 * Batched candidate filtering for custom and preset mixes (`MixFilters`): enforces playability,
 * explicit content, blocked artists/tracks, availability, genres, era, likes, ratings, play
 * history, skips, lossless files, duration and sonic bounds (strict for explicit user sliders,
 * soft + artist/genre-aware for mood/activity presets so on-demand tracks stay eligible).
 */
import type { MixFilters, TrackSummary } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { blockedArtistIds } from '../catalog/blocked.js'
import { tastePlay, uuidArray } from '../catalog/sql.js'
import { trackSummaries } from '../catalog/summaries.js'
import { sonicPoints, type SonicPoint } from '../sonic/index.js'
import { genreKey } from './mix-shared.js'
import { playable } from './ranking.js'
import { artistSonicSummary, type ArtistSonicProfile, type SonicBounds } from './sonic.js'

export type FilteredCandidate = {
  track: TrackSummary
  year: number | null
  releaseDate: string | null
  playCount: number
  addedAt: Date | null
  sonic: SonicPoint | undefined
  /** Extra relevance score from soft sonic & topic genre alignment (0 in strict mode). */
  scoreBonus: number
}

export type FilterMixOptions = {
  requester: boolean
  allowsExplicit: boolean
  /** `strict` (default): drop unanalyzed or out-of-range tracks. `soft`: score & guardrails, keeping genre/artist/trusted on-demand tracks. */
  sonicMode?: 'strict' | 'soft'
  /** Calibrated sonic bounds (defaults to raw bounds from `filters`). */
  sonicBounds?: SonicBounds | null
  /** Preset topic genres used in soft mode to prioritize on-theme tracks and qualify unanalyzed on-demand tracks. */
  topicGenres?: readonly string[]
  /** Candidates from topic-seeded sources or genre charts whose genre-less on-demand stubs stay eligible. */
  trustedTopicIds?: ReadonlySet<string>
  /** Filter out short interludes (< 60s when no durationMaxSec) and isolated-vocal / commentary / skit stems. */
  excludeNonSongs?: boolean
  /** Allow `(instrumental)` stems when `excludeNonSongs` is true (e.g. ambient, classical, focus, sleep presets). */
  allowInstrumental?: boolean
}

const NON_SONG_STEM = /(?:(?:\(|\[)\s*(?:isolated\s+vocals?|a\s*capp?ella|vocals?\s+only|commentary|skit|interview|spoken\s+word|dialogue|intro\s+skit|outro\s+skit|track\s+commentary)\b|\s-\s+(?:isolated\s+vocals?|a\s*capp?ella|vocals?\s+only|commentary|skit|interview)\s*$)/i
const INSTRUMENTAL_STEM = /(?:(?:\(|\[)\s*(?:instrumental|karaoke)\b|\s-\s+(?:instrumental|karaoke)\s*$)/i
const MIN_PRESET_SONG_MS = 60_000

const ENERGY_GUARDRAIL = 0.2
const BPM_GUARDRAIL = 20
const DANCE_GUARDRAIL = 0.25

export function sonicBoundsOf(filters: MixFilters): SonicBounds | null {
  if (!hasSonicFilter(filters)) return null
  return {
    bpmMin: filters.bpmMin ?? null,
    bpmMax: filters.bpmMax ?? null,
    energyMin: filters.energyMin ?? null,
    energyMax: filters.energyMax ?? null,
    danceabilityMin: filters.danceabilityMin ?? null,
    danceabilityMax: filters.danceabilityMax ?? null,
  }
}

export function hasSonicFilter(filters: MixFilters): boolean {
  return filters.bpmMin != null
    || filters.bpmMax != null
    || filters.energyMin != null
    || filters.energyMax != null
    || filters.danceabilityMin != null
    || filters.danceabilityMax != null
}

function hasAnySonicBound(bounds: SonicBounds | null | undefined): bounds is SonicBounds {
  if (!bounds) return false
  return bounds.bpmMin != null
    || bounds.bpmMax != null
    || bounds.energyMin != null
    || bounds.energyMax != null
    || bounds.danceabilityMin != null
    || bounds.danceabilityMax != null
}

function genreMatchesAny(trackGenres: readonly string[], filterGenres: readonly string[]): boolean {
  if (trackGenres.length === 0 || filterGenres.length === 0) return false
  const needles = filterGenres.map(genreKey).filter(Boolean)
  if (needles.length === 0) return false
  for (const raw of trackGenres) {
    const key = genreKey(raw)
    if (!key) continue
    for (const needle of needles) {
      if (key === needle || key.includes(needle)) return true
    }
  }
  return false
}

function yearOf(year: number | null, releaseDate: string | null): number | null {
  if (year != null) return year
  if (!releaseDate) return null
  const match = /^(\d{4})/.exec(releaseDate)
  return match ? Number(match[1]) : null
}

export function isNonSong(
  track: Pick<TrackSummary, 'durationMs' | 'title'>,
  filters: Pick<MixFilters, 'durationMaxSec'>,
  allowInstrumental: boolean,
): boolean {
  if (filters.durationMaxSec == null && track.durationMs > 0 && track.durationMs < MIN_PRESET_SONG_MS) return true
  if (NON_SONG_STEM.test(track.title)) return true
  if (!allowInstrumental && INSTRUMENTAL_STEM.test(track.title)) return true
  return false
}

/** Picks the octave equivalent (`bpm`, `2*bpm`, `bpm/2`) closest to `[min, max]`, as radio's tempo continuity does. */
function foldedBpm(bpm: number, min: number | null | undefined, max: number | null | undefined): number {
  let best = bpm
  let bestErr = Infinity
  for (const candidate of [bpm, bpm * 2, bpm / 2]) {
    const err = (min != null && candidate < min ? min - candidate : 0)
      + (max != null && candidate > max ? candidate - max : 0)
    if (err < bestErr) {
      bestErr = err
      best = candidate
    }
  }
  return best
}

function checkMeasuredSoftSonic(
  bounds: SonicBounds,
  measured: { energy: number | null; bpm: number | null; danceability: number | null },
): { allowed: boolean; inRange: boolean; fit: number; checked: number } {
  let checked = 0
  let inRange = true
  let fitSum = 0

  if (bounds.energyMin != null || bounds.energyMax != null) {
    if (measured.energy != null) {
      checked += 1
      const lo = bounds.energyMin ?? -Infinity
      const hi = bounds.energyMax ?? Infinity
      const over = measured.energy > hi ? measured.energy - hi : measured.energy < lo ? lo - measured.energy : 0
      if (over > ENERGY_GUARDRAIL) return { allowed: false, inRange: false, fit: 0, checked }
      if (over > 0) inRange = false
      fitSum += 1 - over / ENERGY_GUARDRAIL
    }
  }

  if (bounds.bpmMin != null || bounds.bpmMax != null) {
    if (measured.bpm != null) {
      checked += 1
      const bpm = foldedBpm(measured.bpm, bounds.bpmMin, bounds.bpmMax)
      const lo = bounds.bpmMin ?? -Infinity
      const hi = bounds.bpmMax ?? Infinity
      const over = bpm > hi ? bpm - hi : bpm < lo ? lo - bpm : 0
      if (over > BPM_GUARDRAIL) return { allowed: false, inRange: false, fit: 0, checked }
      if (over > 0) inRange = false
      fitSum += 1 - over / BPM_GUARDRAIL
    }
  }

  if (bounds.danceabilityMin != null || bounds.danceabilityMax != null) {
    if (measured.danceability != null) {
      checked += 1
      const lo = bounds.danceabilityMin ?? -Infinity
      const hi = bounds.danceabilityMax ?? Infinity
      const over = measured.danceability > hi ? measured.danceability - hi : measured.danceability < lo ? lo - measured.danceability : 0
      if (over > DANCE_GUARDRAIL) return { allowed: false, inRange: false, fit: 0, checked }
      if (over > 0) inRange = false
      fitSum += 1 - over / DANCE_GUARDRAIL
    }
  }

  return { allowed: true, inRange: checked > 0 && inRange, fit: checked > 0 ? fitSum / checked : 0, checked }
}

/**
 * Hydrates and filters candidate tracks in batched queries, returning a map from recording id
 * to the surviving `FilteredCandidate` (with metadata needed for ordering).
 */
export async function filterMixCandidates(
  userId: string,
  refs: readonly { id: string; albumId: string | null }[],
  filters: MixFilters,
  options: FilterMixOptions,
): Promise<Map<string, FilteredCandidate>> {
  if (refs.length === 0) return new Map()

  const [summaries, blockedArtists] = await Promise.all([
    trackSummaries(userId, refs),
    blockedArtistIds(userId).then((ids) => new Set(ids)),
  ])

  const excludeNonSongs = options.excludeNonSongs === true
  const allowInstrumental = options.allowInstrumental === true

  // Base invariant filter first so metadata queries stay tight.
  const baseTracks: TrackSummary[] = []
  const seen = new Set<string>()
  for (const track of summaries) {
    if (seen.has(track.id)) continue
    seen.add(track.id)
    if (!playable(track, options.requester, options.allowsExplicit)) continue
    if (track.blocked) continue
    if (track.artists.some((artist) => blockedArtists.has(artist.id))) continue
    if (filters.availability === 'owned' && track.availability !== 'server' && track.availability !== 'remote') continue
    if (filters.likedOnly && !track.liked) continue
    if (filters.minRating != null && (track.rating == null || track.rating < filters.minRating)) continue
    if (filters.durationMinSec != null && (track.durationMs <= 0 || track.durationMs < filters.durationMinSec * 1000)) continue
    if (filters.durationMaxSec != null && (track.durationMs <= 0 || track.durationMs > filters.durationMaxSec * 1000)) continue
    if (excludeNonSongs && isNonSong(track, filters, allowInstrumental)) continue
    baseTracks.push(track)
  }

  if (baseTracks.length === 0) return new Map()

  const trackIds = baseTracks.map((track) => track.id)
  const albumIds = [...new Set(baseTracks.flatMap((track) => (track.album ? [track.album.id] : [])))]
  const artistIds = [...new Set(baseTracks.flatMap((track) => track.artists.map((artist) => artist.id)))]
  const activeBounds = options.sonicBounds !== undefined ? options.sonicBounds : sonicBoundsOf(filters)
  const needSonic = hasAnySonicBound(activeBounds)
  const softSonic = options.sonicMode === 'soft' && needSonic
  const topicGenres = options.topicGenres ?? []
  const trustedTopicIds = options.trustedTopicIds

  const [albumRows, artistRows, playRows, fileRows, points, artistSonic] = await Promise.all([
    albumIds.length > 0
      ? db.execute<{ id: string; year: number | null; releaseDate: string | null; genres: string[] }>(sql`
          select id, year, release_date as "releaseDate", coalesce(genres, '{}') as genres
          from albums where id = any(${uuidArray(albumIds)})`)
      : [],
    artistIds.length > 0
      ? db.execute<{ id: string; genres: string[] }>(sql`
          select id, coalesce(genres, '{}') as genres
          from artists where id = any(${uuidArray(artistIds)})`)
      : [],
    db.execute<{
      recordingId: string
      playCount: number
      everPlayed: boolean
      lastPlayedAt: Date | string | null
      skippedRecently: number
    }>(sql`
      select p.recording_id as "recordingId",
        count(*) filter (where ${tastePlay('p')})::int as "playCount",
        bool_or(not p.skipped) as "everPlayed",
        max(p.started_at) filter (where not p.skipped) as "lastPlayedAt",
        count(*) filter (where p.skipped and p.started_at > now() - interval '30 days')::int as "skippedRecently"
      from plays p
      where p.user_id = ${userId} and p.recording_id = any(${uuidArray(trackIds)})
      group by p.recording_id`),
    db.execute<{ recordingId: string; hasLossless: boolean; addedAt: Date | string | null }>(sql`
      select mf.recording_id as "recordingId",
        bool_or(mf.lossless) as "hasLossless",
        max(mf.added_at) as "addedAt"
      from media_files mf
      where mf.recording_id = any(${uuidArray(trackIds)}) and (mf.missing_since is null or mf.remote)
      group by mf.recording_id`),
    needSonic ? sonicPoints(trackIds) : Promise.resolve(new Map<string, SonicPoint>()),
    softSonic ? artistSonicSummary(artistIds) : Promise.resolve(new Map<string, ArtistSonicProfile>()),
  ])

  const albumById = new Map(albumRows.map((row) => [row.id, row]))
  const artistGenresById = new Map(artistRows.map((row) => [row.id, row.genres]))
  const playById = new Map(playRows.map((row) => [row.recordingId, row]))
  const fileById = new Map(fileRows.map((row) => [row.recordingId, row]))

  const notPlayedCutoffMs = filters.notPlayedInDays != null
    ? Date.now() - filters.notPlayedInDays * 86_400_000
    : null

  const result = new Map<string, FilteredCandidate>()

  for (const track of baseTracks) {
    const album = track.album ? albumById.get(track.album.id) : undefined
    const play = playById.get(track.id)
    const file = fileById.get(track.id)
    const year = yearOf(album?.year ?? null, album?.releaseDate ?? null)
    const trusted = trustedTopicIds?.has(track.id) ?? false
    const needGenres = filters.includeGenres.length > 0 || filters.excludeGenres.length > 0 || topicGenres.length > 0
    const genres = needGenres
      ? [
          ...(album?.genres ?? []),
          ...track.artists.flatMap((artist) => artistGenresById.get(artist.id) ?? []),
        ]
      : []

    if (filters.includeGenres.length > 0) {
      // Fresh on-demand stubs from a genre chart or genre-seeded artist radio can lack genre tags until enriched.
      const matched = genres.length > 0
        ? genreMatchesAny(genres, filters.includeGenres)
        : trusted
      if (!matched) continue
    }
    if (filters.excludeGenres.length > 0 && genreMatchesAny(genres, filters.excludeGenres)) continue

    if (filters.yearFrom != null && (year == null || year < filters.yearFrom)) continue
    if (filters.yearTo != null && (year == null || year > filters.yearTo)) continue

    if (filters.unplayedOnly && play?.everPlayed) continue
    if (notPlayedCutoffMs != null && play?.lastPlayedAt) {
      if (new Date(play.lastPlayedAt).getTime() > notPlayedCutoffMs) continue
    }
    if (filters.excludeSkipped && (play?.skippedRecently ?? 0) >= 2) continue
    if (filters.losslessOnly && !file?.hasLossless) continue

    const sonic = needSonic ? points.get(track.id) : undefined
    let scoreBonus = 0

    if (needSonic && !softSonic) {
      if (activeBounds.bpmMin != null && (sonic?.bpm == null || sonic.bpm < activeBounds.bpmMin)) continue
      if (activeBounds.bpmMax != null && (sonic?.bpm == null || sonic.bpm > activeBounds.bpmMax)) continue
      if (activeBounds.energyMin != null && (sonic?.energy == null || sonic.energy < activeBounds.energyMin)) continue
      if (activeBounds.energyMax != null && (sonic?.energy == null || sonic.energy > activeBounds.energyMax)) continue
      if (activeBounds.danceabilityMin != null && (sonic?.danceability == null || sonic.danceability < activeBounds.danceabilityMin)) continue
      if (activeBounds.danceabilityMax != null && (sonic?.danceability == null || sonic.danceability > activeBounds.danceabilityMax)) continue
    } else if (softSonic) {
      const topicMatch = topicGenres.length > 0 && genreMatchesAny(genres, topicGenres)
      const knownOffTopic = topicGenres.length > 0 && genres.length > 0 && !topicMatch
      const measured = sonic
        ? checkMeasuredSoftSonic(activeBounds, sonic)
        : { allowed: true, inRange: false, fit: 0, checked: 0 }

      if (measured.checked > 0) {
        if (!measured.allowed) continue
        // Off-genre tracks stay only if they fit squarely inside the sonic target window.
        if (knownOffTopic && !measured.inRange) continue
        scoreBonus += (measured.inRange ? 1.0 : 0.35 * measured.fit) + (topicMatch ? 0.9 : 0)
      } else {
        // Unanalysed or on-demand track: check artist-level sonic profile, genre match, or trusted seed provenance.
        const leadArtistId = track.artists[0]?.id
        const artistProfile = leadArtistId ? artistSonic.get(leadArtistId) : undefined
        const artistCheck = artistProfile
          ? checkMeasuredSoftSonic(activeBounds, artistProfile)
          : { allowed: true, inRange: false, fit: 0, checked: 0 }
        if (artistCheck.checked > 0 && !artistCheck.allowed) continue

        if (topicMatch) {
          scoreBonus += 0.85 + (artistCheck.inRange ? 0.45 : 0.15 * artistCheck.fit)
        } else if (artistCheck.inRange) {
          if (knownOffTopic) continue
          scoreBonus += 0.65
        } else if (trusted && !knownOffTopic) {
          scoreBonus += 0.35
        } else if (topicGenres.length === 0 && trusted) {
          scoreBonus += 0.25
        } else {
          continue
        }
      }
    } else if (topicGenres.length > 0 && genreMatchesAny(genres, topicGenres)) {
      scoreBonus += 0.7
    }

    result.set(track.id, {
      track,
      year,
      releaseDate: album?.releaseDate ?? null,
      playCount: play?.playCount ?? 0,
      addedAt: file?.addedAt ? new Date(file.addedAt) : null,
      sonic,
      scoreBonus,
    })
  }

  return result
}
