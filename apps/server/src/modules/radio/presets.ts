import { radioMoods, type RadioPreset, type RadioPresets, type RadioResponse } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { AppError } from '../../lib/errors.js'
import { matchKey } from '../../lib/text.js'
import { onDemandRecordings } from '../acquisition/coverage.js'
import { recordingOwned } from '../catalog/availability.js'
import { explicitAllowed, recordingExplicit } from '../catalog/explicit.js'
import { sonicPoints, type SonicPoint } from '../sonic/index.js'
import { albumOf, isRequester, pickPresetTracks } from './ranking.js'
import { RADIO_LENGTH } from './radio.js'

const moods = {
  chill: { energy: 0.25, danceability: 0.45, bpm: 80, tags: ['chill', 'chillout', 'relaxed', 'calm', 'mellow'] },
  focus: { energy: 0.35, danceability: 0.25, bpm: 90, tags: ['focus', 'ambient', 'instrumental', 'meditative'] },
  energetic: { energy: 0.9, danceability: 0.7, bpm: 145, tags: ['energetic', 'intense', 'powerful', 'workout'] },
  late_night: { energy: 0.3, danceability: 0.5, bpm: 95, tags: ['late night', 'dreamy', 'nocturnal', 'moody'] },
  upbeat: { energy: 0.7, danceability: 0.85, bpm: 120, tags: ['upbeat', 'happy', 'joyful', 'dance', 'feel good'] },
} satisfies Record<keyof typeof radioMoods, { energy: number; danceability: number; bpm: number; tags: string[] }>

function moodFit(point: SonicPoint | undefined, mood: keyof typeof moods): number | null {
  if (!point) return null
  const target = moods[mood]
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
      ${allowed ? sql`` : sql`and not ${recordingExplicit(sql`r.id`, sql`r.explicit`)}`}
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

async function candidates(userId: string, preset: RadioPreset): Promise<PresetTrack[]> {
  const [allowed, requester] = await Promise.all([explicitAllowed(userId), preset.type !== 'decade' && isRequester(userId)])
  // The local file also gives the album and duration for tags-only tracks. In decade
  // radio, use a file from the requested decade if the same recording has several editions.
  const local = sql`
    select distinct on (f.recording_id) f.recording_id, f.album_id, f.duration_ms
    from media_files f
    ${preset.type === 'decade' ? sql`join albums a on a.id = f.album_id and a.merged_into_id is null
      and a.year >= ${preset.decade} and a.year < ${preset.decade + 10}` : sql``}
    where f.missing_since is null and f.recording_id is not null
    order by f.recording_id, f.album_id is null, f.added_at, f.id`
  const catalogMatch = preset.type === 'mood'
    ? sql`r.id in (
        select recording_id from sonic_hints
        where deezer_bpm between ${moods[preset.mood].bpm * 0.88} and ${moods[preset.mood].bpm * 1.12}
      )`
    : sql`(
        r.id in (select entity_id from saved where entity_type = 'recording')
        or r.primary_artist_id in (select entity_id from saved where entity_type = 'artist')
        or exists (
          select 1 from recording_artists ra join saved s on s.entity_type = 'artist' and s.entity_id = ra.artist_id
          where ra.recording_id = r.id
        )
      )`
  const rows = await db.execute<PresetTrack>(sql`
    with saved as (
      select entity_type, entity_id from likes where user_id = ${userId}
    ), local as (${local}), recent as (
      select recording_id, count(*)::int as plays from plays
      where user_id = ${userId} and not skipped and started_at > now() - interval '30 days'
      group by recording_id
    ), artists_played as (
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
      (case when exists (select 1 from saved where entity_type = 'recording' and entity_id = r.id) then 3 else 0 end
      + case when exists (
        select 1 from saved s where s.entity_type = 'artist' and (s.entity_id = r.primary_artist_id or exists (
          select 1 from recording_artists ra where ra.recording_id = r.id and ra.artist_id = s.entity_id
        ))
      ) then 2 else 0 end
      + case when exists (select 1 from saved where entity_type = 'album' and entity_id = p.album_id) then 1 else 0 end) as affinity
    from pool p join recordings r on r.id = p.recording_id and r.merged_into_id is null
    left join recent on recent.recording_id = r.id
    left join artists_played ap on ap.primary_artist_id = r.primary_artist_id
    where true
      ${preset.type === 'deep-cuts' ? sql`and coalesce(recent.plays, 0) <= 1` : sql``}
      ${allowed ? sql`` : sql`and not ${recordingExplicit(sql`r.id`, sql`r.explicit`)}`}
    order by r.id`)
  const unowned = rows.filter(row => !row.owned)
  const playable = unowned.length ? await onDemandRecordings(unowned.map(row => row.id)) : new Set<string>()
  return rows.filter(row => row.owned || playable.has(row.id))
}

export async function presetRadio(userId: string, preset: RadioPreset, random = Math.random): Promise<RadioResponse> {
  const rows = await candidates(userId, preset)
  const points = preset.type === 'mood' ? await sonicPoints(rows.map(row => row.id)) : new Map<string, SonicPoint>()
  const ranked = rows.flatMap(row => {
    const affinity = row.affinity * 0.2 + Math.min(0.5, Math.log1p(row.artistPlays) / 8)
    const freshness = Math.log1p(row.recentPlays)
    let preference = affinity - freshness
    if (preset.type === 'mood') {
      const fit = moodFit(points.get(row.id), preset.mood)
      if (fit === null) return []
      preference += 5 * fit
    }
    if (preset.type === 'deep-cuts') preference -= 3 * row.popularity + 4 * row.recentPlays
    return [{ ...row, score: preference + random() * 0.4 }]
  })
  const tracks = pickPresetTracks(ranked, points, RADIO_LENGTH).map(row => ({
    trackId: row.id, albumId: row.albumId, durationMs: row.durationMs, state: row.owned ? 'ready' as const : 'preparing' as const,
  }))
  if (!tracks.length) throw new AppError(409, 'nothing_playable', 'There are no playable songs for this radio preset')
  const title = preset.type === 'mood' ? radioMoods[preset.mood] : preset.type === 'decade' ? `${preset.decade}s` : 'Deep cuts'
  const id = preset.type === 'mood' ? `mood:${preset.mood}` : preset.type === 'decade' ? `decade:${preset.decade}` : preset.type
  return { context: { type: 'radio', id: `preset:${id}`, title }, tracks }
}
