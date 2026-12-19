/** Stable identities for each listener's artist lists. Only the reference is stored. */
import { artistSongTitles, type ArtistSongKind } from '@squirmy/client-core'
import type { MixDetail } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { artistSongMixes } from '../../database/schema.js'
import { notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { artistSongIds } from '../catalog/artist-songs.js'
import { blockedArtistIds } from '../catalog/blocked.js'
import { resolveOne } from '../catalog/redirects.js'
import { uuidArray } from '../catalog/sql.js'
import { trackSummaries } from '../catalog/summaries.js'
import { mosaicArtworks } from './home-mixes.js'

const descriptions: Record<ArtistSongKind, string> = {
  top: 'Updates with the artist’s top songs',
  'most-listened': 'Updates as you listen',
  liked: 'Updates as you like songs',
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
  const rows = await db.execute<{ id: string; artistId: string; name: string; kind: ArtistSongKind; liked: boolean }>(sql`
    select m.id, m.artist_id as "artistId", a.name, m.kind, l.entity_id is not null as liked
    from artist_song_mixes m join artists a on a.id = m.artist_id
    left join likes l on l.user_id = m.user_id and l.entity_type = 'mix' and l.entity_id = m.id
    where m.user_id = ${userId} and m.id = any(${uuidArray(ids)})`)
  return rows.map(row => ({
    id: row.id, name: `${row.name} · ${artistSongTitles[row.kind]}`, description: descriptions[row.kind],
    liked: row.liked, artistSongs: { artistId: row.artistId, kind: row.kind },
  }))
}

export type ArtistMixRow = Awaited<ReturnType<typeof artistMixRows>>[number]

/** Hydrates already-loaded artist mix rows. */
export async function hydrateArtistMixRows(userId: string, rows: readonly ArtistMixRow[], wanted?: ReadonlySet<string>): Promise<MixDetail[]> {
  if (!rows.length) return []
  const lists = await Promise.all(rows.map(({ artistSongs }) => artistSongIds(userId, artistSongs.artistId, artistSongs.kind)))
  const refs = [...new Set(lists.flat())].filter(id => !wanted || wanted.has(id)).map(id => ({ id }))
  if (wanted && !refs.length) return []
  const [songs, blocked] = await Promise.all([trackSummaries(userId, refs), blockedArtistIds(userId)])
  const byId = new Map(songs.map(song => [song.id, song]))
  const blockedArtists = new Set(blocked)
  return rows.map((row, index) => {
    const tracks = lists[index]!.flatMap(id => byId.get(id) ?? [])
    return {
      ...row, seed: null, custom: false, generatedAt: new Date().toISOString(),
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
