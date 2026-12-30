/** Stable identities for each listener's artist lists. Only the reference is stored. */
import { artistSongTitles, type ArtistSongKind } from '@squirmy/client-core'
import type { MixDetail } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { artistSongMixes } from '../../database/schema.js'
import { notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { artistSongIds, mostListenedTrackIdsByArtist, topTrackIdsByArtist } from '../catalog/artist-songs.js'
import { blockedArtistIds } from '../catalog/blocked.js'
import { resolveOne } from '../catalog/redirects.js'
import { completedPlay, uuidArray } from '../catalog/sql.js'
import { trackSummaries } from '../catalog/summaries.js'
import { mosaicArtworks } from './home-mixes.js'

const descriptions: Record<ArtistSongKind, string> = {
  top: 'Updates with the artist’s top songs',
  'most-listened': 'Updates as you listen',
  liked: 'Updates as you like songs',
}

function timestampMs(value: Date | string | null | undefined): number {
  if (!value) return 0
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isFinite(time) ? time : 0
}

function maxTimestamp(ids: readonly string[], byId: ReadonlyMap<string, number>): number {
  let latest = 0
  for (const id of ids) {
    const time = byId.get(id) ?? 0
    if (time > latest) latest = time
  }
  return latest
}

export async function openArtistMix(userId: string, id: string, kind: ArtistSongKind): Promise<MixDetail> {
  const artistId = await resolveOne('artists', id)
  if (!artistId) throw notFound('No such artist', 'artist_not_found')
  const [existing] = await db.execute<{ id: string }>(sql`
    select id from artist_song_mixes where user_id = ${userId} and artist_id = ${artistId} and kind = ${kind}`)
  // Two devices can open the same list for the first time concurrently.
  const mix = existing ?? (await db.insert(artistSongMixes).values({ id: newId(), userId, artistId, kind })
    .onConflictDoUpdate({ target: [artistSongMixes.userId, artistSongMixes.artistId, artistSongMixes.kind], set: { artistId } })
    .returning({ id: artistSongMixes.id }))[0]!
  const [detail] = await artistMixDetails(userId, [mix.id])
  if (!detail) throw notFound('No such mix')
  return detail
}

/** Library needs only the sort keys until it knows which page of mixes to display. */
export async function artistMixRows(userId: string, ids: readonly string[]) {
  if (!ids.length) return []
  const rows = await db.execute<{
    id: string
    artistId: string
    name: string
    kind: ArtistSongKind
    liked: boolean
    artistUpdatedAt: Date | string
  }>(sql`
    select m.id, m.artist_id as "artistId", a.name, m.kind, l.entity_id is not null as liked,
      greatest(a.updated_at, a.fetched_at) as "artistUpdatedAt"
    from artist_song_mixes m join artists a on a.id = m.artist_id
    left join likes l on l.user_id = m.user_id and l.entity_type = 'mix' and l.entity_id = m.id
    where m.user_id = ${userId} and m.id = any(${uuidArray(ids)})`)
  return rows.map(row => ({
    id: row.id, name: `${row.name} · ${artistSongTitles[row.kind]}`, description: descriptions[row.kind],
    liked: row.liked, artistSongs: { artistId: row.artistId, kind: row.kind },
    artistUpdatedAt: new Date(row.artistUpdatedAt),
  }))
}

export type ArtistMixRow = Awaited<ReturnType<typeof artistMixRows>>[number]

/** Hydrates already-loaded artist mix rows. */
export async function hydrateArtistMixRows(userId: string, rows: readonly ArtistMixRow[], wanted?: ReadonlySet<string>): Promise<MixDetail[]> {
  if (!rows.length) return []
  const topIds = [...new Set(rows.flatMap((row) => (row.artistSongs.kind === 'top' ? [row.artistSongs.artistId] : [])))]
  const mostListenedArtistIds = [...new Set(rows.flatMap((row) => (row.artistSongs.kind === 'most-listened' ? [row.artistSongs.artistId] : [])))]
  const likedArtistIds = [...new Set(rows.flatMap((row) => (row.artistSongs.kind === 'liked' ? [row.artistSongs.artistId] : [])))]
  let lists: string[][]
  if (rows.length === 1) {
    const single = rows[0]!.artistSongs
    lists = [await artistSongIds(userId, single.artistId, single.kind)]
  } else {
    const [topByArtist, mostListenedByArtist, likedEntries] = await Promise.all([
      topIds.length ? topTrackIdsByArtist(topIds) : Promise.resolve(new Map<string, string[]>()),
      mostListenedArtistIds.length ? mostListenedTrackIdsByArtist(userId, mostListenedArtistIds) : Promise.resolve(new Map<string, string[]>()),
      Promise.all(likedArtistIds.map(async (artistId) => [artistId, await artistSongIds(userId, artistId, 'liked')] as const)),
    ])
    const likedByArtist = new Map(likedEntries)
    lists = rows.map(({ artistSongs }) => (
      artistSongs.kind === 'top'
        ? topByArtist.get(artistSongs.artistId) ?? []
        : artistSongs.kind === 'liked'
          ? likedByArtist.get(artistSongs.artistId) ?? []
          : mostListenedByArtist.get(artistSongs.artistId) ?? []
    ))
  }
  const refs = [...new Set(lists.flat())].filter(id => !wanted || wanted.has(id)).map(id => ({ id }))
  if (wanted && !refs.length) return []

  const likedTrackIds = wanted ? [] : [...new Set(rows.flatMap((row, i) => (row.artistSongs.kind === 'liked' ? lists[i]! : [])))]
  const playedTrackIds = wanted ? [] : [...new Set(rows.flatMap((row, i) => (row.artistSongs.kind === 'most-listened' ? lists[i]! : [])))]
  const topArtistIds = wanted ? [] : topIds
  const topTrackIds = wanted ? [] : [...new Set(rows.flatMap((row, i) => (row.artistSongs.kind === 'top' ? lists[i]! : [])))]

  const [songs, blocked, likedRows, playedRows, topFetchedRows, topPlayRows] = await Promise.all([
    trackSummaries(userId, refs),
    blockedArtistIds(userId),
    likedTrackIds.length
      ? db.execute<{ id: string; at: Date | string }>(sql`
          select entity_id as id, created_at as at
          from likes
          where user_id = ${userId} and entity_type = 'recording' and entity_id = any(${uuidArray(likedTrackIds)})`)
      : [],
    playedTrackIds.length
      ? db.execute<{ id: string; at: Date | string }>(sql`
          select recording_id as id, max(started_at) as at
          from plays
          where user_id = ${userId} and ${completedPlay('plays')} and recording_id = any(${uuidArray(playedTrackIds)})
          group by recording_id`)
      : [],
    topArtistIds.length
      ? db.execute<{ artistId: string; at: Date | string }>(sql`
          select case when t.artist_id = any(${uuidArray(topArtistIds)}) then t.artist_id else a.merged_into_id end as "artistId",
            max(t.fetched_at) as at
          from artist_top_tracks t
          join artists a on a.id = t.artist_id
          where t.artist_id = any(${uuidArray(topArtistIds)}) or a.merged_into_id = any(${uuidArray(topArtistIds)})
          group by 1`)
      : [],
    topTrackIds.length
      ? db.execute<{ id: string; at: Date | string }>(sql`
          select recording_id as id, max(started_at) as at
          from plays
          where completed and recording_id = any(${uuidArray(topTrackIds)})
          group by recording_id`)
      : [],
  ])

  const byId = new Map(songs.map(song => [song.id, song]))
  const blockedArtists = new Set(blocked)
  const likedAt = new Map(likedRows.map(row => [row.id, timestampMs(row.at)]))
  const playedAt = new Map(playedRows.map(row => [row.id, timestampMs(row.at)]))
  const topFetchedAt = new Map(topFetchedRows.map(row => [row.artistId, timestampMs(row.at)]))
  const topPlayedAt = new Map(topPlayRows.map(row => [row.id, timestampMs(row.at)]))

  return rows.map((row, index) => {
    const { artistUpdatedAt, ...mix } = row
    const trackIds = lists[index]!
    const tracks = trackIds.flatMap(id => byId.get(id) ?? [])
    let latest = 0
    if (!wanted) {
      if (mix.artistSongs.kind === 'liked') {
        latest = maxTimestamp(trackIds, likedAt)
      } else if (mix.artistSongs.kind === 'most-listened') {
        latest = maxTimestamp(trackIds, playedAt)
      } else {
        const fetched = topFetchedAt.get(mix.artistSongs.artistId) ?? 0
        latest = fetched > 0 ? fetched : maxTimestamp(trackIds, topPlayedAt)
      }
    }
    const generatedAt = new Date(latest > 0 ? latest : timestampMs(artistUpdatedAt)).toISOString()
    return {
      ...mix, seed: null, custom: false, generatedAt,
      artworks: mosaicArtworks(tracks, blockedArtists), trackCount: tracks.length,
      durationMs: tracks.reduce((sum, track) => sum + track.durationMs, 0), tracks,
    }
  })
}

/** Resolve each track once across the requested lists. Sync deltas need only the changed tracks. */
export async function artistMixDetails(userId: string, ids: readonly string[], wanted?: ReadonlySet<string>): Promise<MixDetail[]> {
  return hydrateArtistMixRows(userId, await artistMixRows(userId, ids), wanted)
}

/** Notify sync clients only about saved lists whose membership or order can change. */
export async function savedArtistMixIds(userId: string, recordingId: string, change: 'play' | 'like'): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`
    select m.id from artist_song_mixes m
    join likes l on l.user_id = m.user_id and l.entity_type = 'mix' and l.entity_id = m.id
    where m.user_id = ${userId} and ${change === 'like' ? sql`m.kind = 'liked'` : sql`m.kind in ('most-listened', 'top')`}
      and m.artist_id in (select primary_artist_id from recordings where id = ${recordingId}
        union select artist_id from recording_artists where recording_id = ${recordingId})`)
  return rows.map(row => row.id)
}
