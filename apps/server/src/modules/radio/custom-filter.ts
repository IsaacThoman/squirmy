/**
 * Batched candidate filtering for custom mixes (`MixFilters`): enforces playability, explicit
 * content, blocked artists/tracks, availability, genres, era, likes, ratings, play history,
 * skips, lossless files, duration and sonic bounds.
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

export type FilteredCandidate = {
  track: TrackSummary
  year: number | null
  releaseDate: string | null
  playCount: number
  addedAt: Date | null
  sonic: SonicPoint | undefined
}

export function hasSonicFilter(filters: MixFilters): boolean {
  return filters.bpmMin != null
    || filters.bpmMax != null
    || filters.energyMin != null
    || filters.energyMax != null
    || filters.danceabilityMin != null
    || filters.danceabilityMax != null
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

/**
 * Hydrates and filters candidate tracks in batched queries, returning a map from recording id
 * to the surviving `FilteredCandidate` (with metadata needed for ordering).
 */
export async function filterMixCandidates(
  userId: string,
  refs: readonly { id: string; albumId: string | null }[],
  filters: MixFilters,
  options: { requester: boolean; allowsExplicit: boolean },
): Promise<Map<string, FilteredCandidate>> {
  if (refs.length === 0) return new Map()

  const [summaries, blockedArtists] = await Promise.all([
    trackSummaries(userId, refs),
    blockedArtistIds(userId).then((ids) => new Set(ids)),
  ])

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
    baseTracks.push(track)
  }

  if (baseTracks.length === 0) return new Map()

  const trackIds = baseTracks.map((track) => track.id)
  const albumIds = [...new Set(baseTracks.flatMap((track) => (track.album ? [track.album.id] : [])))]
  const artistIds = [...new Set(baseTracks.flatMap((track) => track.artists.map((artist) => artist.id)))]
  const needSonic = hasSonicFilter(filters)

  const [albumRows, artistRows, playRows, fileRows, points] = await Promise.all([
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

    if (filters.includeGenres.length > 0 || filters.excludeGenres.length > 0) {
      const genres = [
        ...(album?.genres ?? []),
        ...track.artists.flatMap((artist) => artistGenresById.get(artist.id) ?? []),
      ]
      if (filters.includeGenres.length > 0 && !genreMatchesAny(genres, filters.includeGenres)) continue
      if (filters.excludeGenres.length > 0 && genreMatchesAny(genres, filters.excludeGenres)) continue
    }

    if (filters.yearFrom != null && (year == null || year < filters.yearFrom)) continue
    if (filters.yearTo != null && (year == null || year > filters.yearTo)) continue

    if (filters.unplayedOnly && play?.everPlayed) continue
    if (notPlayedCutoffMs != null && play?.lastPlayedAt) {
      if (new Date(play.lastPlayedAt).getTime() > notPlayedCutoffMs) continue
    }
    if (filters.excludeSkipped && (play?.skippedRecently ?? 0) >= 2) continue
    if (filters.losslessOnly && !file?.hasLossless) continue

    const sonic = needSonic ? points.get(track.id) : undefined
    if (needSonic) {
      if (filters.bpmMin != null && (sonic?.bpm == null || sonic.bpm < filters.bpmMin)) continue
      if (filters.bpmMax != null && (sonic?.bpm == null || sonic.bpm > filters.bpmMax)) continue
      if (filters.energyMin != null && (sonic?.energy == null || sonic.energy < filters.energyMin)) continue
      if (filters.energyMax != null && (sonic?.energy == null || sonic.energy > filters.energyMax)) continue
      if (filters.danceabilityMin != null && (sonic?.danceability == null || sonic.danceability < filters.danceabilityMin)) continue
      if (filters.danceabilityMax != null && (sonic?.danceability == null || sonic.danceability > filters.danceabilityMax)) continue
    }

    result.set(track.id, {
      track,
      year,
      releaseDate: album?.releaseDate ?? null,
      playCount: play?.playCount ?? 0,
      addedAt: file?.addedAt ? new Date(file.addedAt) : null,
      sonic,
    })
  }

  return result
}
