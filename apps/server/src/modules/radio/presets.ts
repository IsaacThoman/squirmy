import { radioMoods, type RadioPreset, type RadioPresetRequest, type RadioPresets, type RadioResponse, type StationSummary } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { AppError } from '../../lib/errors.js'
import { matchKey } from '../../lib/text.js'
import { onDemandRecordings } from '../acquisition/coverage.js'
import { recordingOwned } from '../catalog/availability.js'
import { blockedRecordingsFor, recordingByBlockedArtist } from '../catalog/blocked.js'
import { explicitAllowed, recordingExplicit } from '../catalog/explicit.js'
import { alignedTrackSummaries } from '../catalog/summaries.js'
import { sonicPoints, type SonicPoint } from '../sonic/index.js'
import { albumOf, isRequester, pickPresetTracks } from './ranking.js'
import { RADIO_LENGTH } from './radio.js'

type Mood = keyof typeof radioMoods

const moods = {
  chill: { energy: 0.25, danceability: 0.45, bpm: 80, tags: ['chill', 'chillout', 'relaxed', 'calm', 'mellow'] },
  focus: { energy: 0.35, danceability: 0.25, bpm: 90, tags: ['focus', 'ambient', 'instrumental', 'meditative'] },
  energetic: { energy: 0.9, danceability: 0.7, bpm: 145, tags: ['energetic', 'intense', 'powerful', 'workout'] },
  late_night: { energy: 0.3, danceability: 0.5, bpm: 95, tags: ['late night', 'dreamy', 'nocturnal', 'moody'] },
  upbeat: { energy: 0.7, danceability: 0.85, bpm: 120, tags: ['upbeat', 'happy', 'joyful', 'dance', 'feel good'] },
} satisfies Record<Mood, { energy: number; danceability: number; bpm: number; tags: string[] }>

function moodFit(point: SonicPoint | undefined, mood: Mood, owned: boolean): number | null {
  if (!point) return null
  const target = moods[mood]
  // Unowned tracks qualify by a Deezer hint in the station's tempo band.
  if (!owned && (!point.bpm || point.bpm < target.bpm * 0.88 || point.bpm > target.bpm * 1.12)) return null
  const ratio = point.bpm ? point.bpm / target.bpm : null
  const tempo = ratio === null ? 0.5 : Math.max(0, 1 - Math.abs(ratio - 1) / 0.4)
  const tagged = point.moods.some(tag => target.tags.includes(matchKey(tag)))
  if (point.energy === null && point.danceability === null) {
    // Tempo alone is a weaker signal than a mood tag or measured sound.
    return tagged ? 1 : tempo >= 0.7 ? 0.4 * tempo : null
  }
  const energy = point.energy === null ? 0.5 : 1 - Math.abs(point.energy - target.energy)
  const dance = point.danceability === null ? 0.5 : 1 - Math.abs(point.danceability - target.danceability)
  const fit = 0.65 * energy + 0.25 * dance + 0.1 * tempo
  return tagged ? 1 + fit : fit >= 0.55 ? fit : null
}

export async function radioPresets(userId: string): Promise<RadioPresets> {
  const allowed = await explicitAllowed(userId)
  const rows = await db.execute<{ decade: number }>(sql`
    select distinct (a.year / 10) * 10 as decade
    from albums a
    join media_files f on f.album_id = a.id and f.missing_since is null
    join recordings r on r.id = f.recording_id and r.merged_into_id is null
    where a.merged_into_id is null and a.year between 1000 and 9999
      ${allowedRecordings(allowed)}
      and not ${recordingByBlockedArtist(sql`r.id`, sql`r.primary_artist_id`, userId)}
    order by decade desc`)
  return { decades: rows.map(row => row.decade) }
}

type PresetTrack = {
  id: string
  albumId: string | null
  primaryArtistId: string | null
  durationMs: number
  owned: boolean
  affinity: number
  recentPlays: number
  artistPlays: number
  popularity: number
}

const allowedRecordings = (allowed: boolean) => allowed ? sql`` : sql`and not ${recordingExplicit(sql`r.id`, sql`r.explicit`)}`
const deepCuts = { type: 'deep-cuts' } as const
const moodTempo = (mood: Mood) => sql`deezer_bpm between ${moods[mood].bpm * 0.88} and ${moods[mood].bpm * 1.12}`
const recentPlaysOf = (userId: string) => sql`
  select recording_id, count(*)::int as plays from plays
  where user_id = ${userId} and not skipped and started_at > now() - interval '30 days'
  group by recording_id`

// A file gives the album and duration for tags-only tracks. Decade radio takes a file from the requested decade.
const localFiles = (decade?: number, restriction = sql``) => sql`
  select distinct on (f.recording_id) f.recording_id, f.album_id, f.duration_ms
  from media_files f
  ${decade === undefined ? sql`` : sql`join albums a on a.id = f.album_id and a.merged_into_id is null
    and a.year >= ${decade} and a.year < ${decade + 10}`}
  where f.missing_since is null and f.recording_id is not null ${restriction}
  order by f.recording_id, f.album_id is null, f.added_at, f.id`

type Opener = { id: string; albumId: string | null }
type MoodCandidate = Opener & { owned: boolean; primaryArtistId: string | null }

async function withCoverage<T extends { id: string; owned: boolean }>(rows: T[]): Promise<T[]> {
  const unowned = rows.flatMap(row => row.owned ? [] : [row.id])
  if (!unowned.length) return rows
  const playable = await onDemandRecordings(unowned)
  return rows.filter(row => row.owned || playable.has(row.id))
}

async function candidates(userId: string, preset: RadioPreset): Promise<PresetTrack[]> {
  const [allowed, requester] = await Promise.all([explicitAllowed(userId), preset.type !== 'decade' && isRequester(userId)])
  const local = localFiles(preset.type === 'decade' ? preset.decade : undefined)
  const deepCutsMatch = sql`(
    r.id in (select entity_id from saved where entity_type = 'recording')
    or r.primary_artist_id in (select entity_id from saved where entity_type = 'artist')
    or r.id in (select recording_id from saved_credits)
  )`
  const catalogMatch = preset.type === 'mood'
    ? sql`r.id in (select recording_id from sonic_hints where ${moodTempo(preset.mood)})`
    : deepCutsMatch
  const rows = await db.execute<PresetTrack>(sql`
    with saved as (
      select entity_type, entity_id from likes where user_id = ${userId}
    ), saved_credits as (
      select distinct ra.recording_id from recording_artists ra
      join saved s on s.entity_type = 'artist' and s.entity_id = ra.artist_id
    ), local as (${local}), recent as (${recentPlaysOf(userId)}), artists_played as (
      select r.primary_artist_id, sum(p.plays)::int as plays from recent p
      join recordings r on r.id = p.recording_id group by r.primary_artist_id
    ), pool as (
      select recording_id, album_id, duration_ms, true as owned from local
      ${requester ? sql`union all
        select r.id, ${albumOf('r.id')}, r.duration_ms, false from recordings r
        where not ${recordingOwned('r.id')} and r.merged_into_id is null and ${catalogMatch}` : sql``}
    )
    select r.id, p.album_id as "albumId", r.primary_artist_id as "primaryArtistId",
      coalesce(r.duration_ms, p.duration_ms, 0) as "durationMs", p.owned,
      coalesce(recent.plays, 0) as "recentPlays", coalesce(ap.plays, 0) as "artistPlays",
      coalesce(r.popularity, 0.5) as popularity,
      (case when saved_track.entity_id is not null then 3 else 0 end
      + case when saved_artist.entity_id is not null or credited.recording_id is not null then 2 else 0 end
      + case when saved_album.entity_id is not null then 1 else 0 end) as affinity
    from pool p join recordings r on r.id = p.recording_id and r.merged_into_id is null
    left join recent on recent.recording_id = r.id
    left join artists_played ap on ap.primary_artist_id = r.primary_artist_id
    left join saved saved_track on saved_track.entity_type = 'recording' and saved_track.entity_id = r.id
    left join saved saved_album on saved_album.entity_type = 'album' and saved_album.entity_id = p.album_id
    left join saved saved_artist on saved_artist.entity_type = 'artist' and saved_artist.entity_id = r.primary_artist_id
    left join saved_credits credited on credited.recording_id = r.id
    where true
      ${preset.type === 'deep-cuts' ? sql`and coalesce(recent.plays, 0) <= 1` : sql``}
      ${allowedRecordings(allowed)}
    order by r.id`)
  return withCoverage(rows)
}

function rankPreset(rows: PresetTrack[], preset: RadioPresetRequest, points: Map<string, SonicPoint>, random: () => number, blocked: ReadonlySet<string> = new Set()) {
  return rows.flatMap(row => {
    const affinity = row.affinity * 0.2 + Math.min(0.5, Math.log1p(row.artistPlays) / 8)
    const freshness = Math.log1p(row.recentPlays)
    let preference = affinity - freshness
    if (preset.type === 'mood') {
      const fit = moodFit(points.get(row.id), preset.mood, row.owned)
      if (fit === null) return []
      preference += 5 * fit
    }
    if (preset.type === 'deep-cuts') preference -= 3 * row.popularity + 4 * row.recentPlays
    // Give the illustrated opener first pick unless its artist is now blocked.
    return [{ ...row, score: row.id === preset.startTrackId && !blocked.has(row.id) ? Infinity : preference + random() * 0.4 }]
  })
}

function presetContext(preset: RadioPreset) {
  const title = preset.type === 'mood' ? radioMoods[preset.mood] : preset.type === 'decade' ? `${preset.decade}s` : 'Deep cuts'
  const id = preset.type === 'mood' ? `mood:${preset.mood}` : preset.type === 'decade' ? `decade:${preset.decade}` : preset.type
  return { type: 'radio' as const, id: `preset:${id}`, title }
}

/** A single opener per decade, without building and ranking a separate radio for each one. Excludes blocked artists so their covers never appear on station cards. */
async function decadeOpeners(userId: string, allowed: boolean) {
  return db.execute<{ decade: number; id: string; albumId: string }>(sql`
    select distinct on (decade) (a.year / 10) * 10 as decade, r.id, f.album_id as "albumId"
    from media_files f
    join albums a on a.id = f.album_id and a.merged_into_id is null
    join recordings r on r.id = f.recording_id and r.merged_into_id is null
    where f.missing_since is null and a.year between 1000 and 9999
      ${allowedRecordings(allowed)}
      and not ${recordingByBlockedArtist(sql`r.id`, sql`r.primary_artist_id`, userId)}
    order by decade desc, uuid_hash_extended(r.id, (now() at time zone 'UTC')::date - date '2000-01-01'),
      r.id, f.added_at, f.id`)
}

/** Look up only recordings that could have a mood, once for all five stations. Excludes blocked artists from station artwork. */
async function moodCandidates(userId: string, allowed: boolean, requester: boolean): Promise<MoodCandidate[]> {
  const rows = await db.execute<MoodCandidate>(sql`
    with signals as (
      select recording_id from sonic_hints where deezer_bpm is not null
      union all
      select recording_id from media_files where missing_since is null and (tags ? 'bpm' or tags ? 'moods')
      union all
      select f.recording_id from sonic_analyses s join media_files f on f.id = s.file_id
      where f.missing_since is null and s.error is null and s.version is not null
        and (s.bpm is not null or s.energy is not null or s.danceability is not null)
    ), local as (${localFiles(undefined, sql`and f.recording_id in (select recording_id from signals)`)}), pool as (
      select recording_id, album_id, true as owned from local
      ${requester ? sql`union all
        select sh.recording_id, ${albumOf('sh.recording_id')}, false from sonic_hints sh
        where (${sql.join((Object.keys(moods) as Mood[]).map(moodTempo), sql` or `)})
          and not ${recordingOwned('sh.recording_id')}` : sql``}
    )
    select r.id, p.album_id as "albumId", r.primary_artist_id as "primaryArtistId", p.owned
    from pool p join recordings r on r.id = p.recording_id and r.merged_into_id is null
    where true ${allowedRecordings(allowed)}
      and not ${recordingByBlockedArtist(sql`r.id`, sql`r.primary_artist_id`, userId)}
    order by r.id`)
  return withCoverage(rows)
}

async function deepCutsOpener(userId: string, allowed: boolean, requester: boolean): Promise<Opener | undefined> {
  const [owned] = await db.execute<Opener>(sql`
    with recent as (${recentPlaysOf(userId)})
    select r.id, f.album_id as "albumId"
    from media_files f join recordings r on r.id = f.recording_id and r.merged_into_id is null
    left join recent on recent.recording_id = r.id
    where f.missing_since is null and coalesce(recent.plays, 0) <= 1 ${allowedRecordings(allowed)}
      and not ${recordingByBlockedArtist(sql`r.id`, sql`r.primary_artist_id`, userId)}
    order by coalesce(recent.plays, 0), coalesce(r.popularity, 0.5), r.id, f.album_id is null, f.added_at, f.id
    limit 1`)
  if (owned || !requester) return owned
  // A streaming-only user may have qualifying tracks from their saved artists or songs.
  const rows = await candidates(userId, deepCuts)
  const blocked = await blockedRecordingsFor(userId, rows.map(row => row.id))
  const unblocked = rows.filter(row => !blocked.has(row.id))
  const points = new Map<string, SonicPoint>()
  return pickPresetTracks(rankPreset(unblocked, deepCuts, points, () => 0), points, 1)[0]
}

/** Home only picks the opener and resolves its cover. The rest of the queue is made on demand. */
export async function listStations(userId: string, allowed: boolean, requester: boolean, evening: boolean): Promise<StationSummary[]> {
  const order: Mood[] = evening ? ['chill', 'late_night', 'focus', 'upbeat', 'energetic'] : ['focus', 'upbeat', 'energetic', 'chill', 'late_night']
  const [rows, deep, decades] = await Promise.all([moodCandidates(userId, allowed, requester), deepCutsOpener(userId, allowed, requester), decadeOpeners(userId, allowed)])
  const points = await sonicPoints(rows.map(row => row.id))
  const openers: (Opener & { preset: RadioPreset })[] = order.flatMap(mood => {
    const ranked = rows.flatMap(row => {
      const fit = moodFit(points.get(row.id), mood, row.owned)
      return fit === null ? [] : [{ ...row, score: fit * 5 }]
    })
    const [first] = pickPresetTracks(ranked, points, 1)
    return first ? [{ preset: { type: 'mood', mood }, id: first.id, albumId: first.albumId }] : []
  })
  if (deep) openers.push({ ...deep, preset: deepCuts })
  for (const { decade, id, albumId } of decades) openers.push({ preset: { type: 'decade', decade }, id, albumId })
  const tracks = await alignedTrackSummaries(userId, openers)
  return openers.map(({ preset, id }, index) => {
    const context = presetContext(preset)
    return { id: context.id, title: context.title, preset, startTrackId: id, artwork: tracks[index]?.album?.artwork ?? null }
  })
}

export async function presetRadio(userId: string, preset: RadioPresetRequest, random = Math.random): Promise<RadioResponse> {
  const rows = await candidates(userId, preset)
  const [points, blocked] = await Promise.all([
    preset.type === 'mood' ? sonicPoints(rows.map(row => row.id)) : Promise.resolve(new Map<string, SonicPoint>()),
    blockedRecordingsFor(userId, rows.map(row => row.id)),
  ])
  const tracks = pickPresetTracks(rankPreset(rows, preset, points, random, blocked), points, RADIO_LENGTH, { blocked, requirePlayableFirst: true }).map(row => ({
    trackId: row.id,
    albumId: row.albumId,
    durationMs: row.durationMs,
    state: row.owned ? 'ready' as const : 'preparing' as const,
    ...(blocked.has(row.id) ? { blocked: true } : {}),
  }))
  if (!tracks.some(track => !track.blocked)) throw new AppError(409, 'nothing_playable', 'There are no playable songs for this radio preset')
  return { context: presetContext(preset), tracks }
}
