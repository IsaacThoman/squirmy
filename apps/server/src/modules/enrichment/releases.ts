/** The new-release feed: recent albums by each user's own artists that their library lacks. */
import { queryKeys } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { collectionFile } from '../catalog/availability.js'
import { albumByBlockedArtist } from '../catalog/blocked.js'
import { albumIsMember } from '../catalog/library.js'
import { uuidArray } from '../catalog/sql.js'
import { musicbrainz } from '../metadata/index.js'
import { upsertDiscography } from './artist.js'
import { attempt, changed } from './rows.js'

/** Albums released within this many days count as new. */
const windowDays = 120

/** MusicBrainz's placeholders (Various Artists on every compilation) are no one's new music, and their discographies are huge. */
const notPlaceholder = (artist: string) =>
  sql`(${sql.raw(artist)}.mbid is null or not (${sql.raw(artist)}.mbid = any(${uuidArray([...musicbrainz.specialPurposeArtists])})))`

/**
 * Releases that are another act's take on an artist's songs: karaoke and backing tracks,
 * tributes, "in the style of", string-quartet and lullaby renditions, "… performs …" covers.
 * They are filed under the covered artist's name often enough to fill the feed (live: nine
 * karaoke volumes and a string quartet for one user) and are nobody's new release.
 */
const COVER_ACT = String.raw`karaoke|backing track|tribute|in the style of|made famous by|originally performed|string quartet|lullaby|performs |piano versions|8-bit|cover versions`

/**
 * Artists whose discographies the feed keeps current, across every user: those credited on a
 * collection album or on an album someone saved, and those someone saved (hearted) themselves.
 * Music fetched for playing is cache and adds none, nor does a Various Artists placeholder.
 */
const everyonesArtists = sql`
  select aa.artist_id from album_artists aa join artists ar on ar.id = aa.artist_id
  where ${notPlaceholder('ar')} and (
    exists (select 1 from media_files f where f.album_id = aa.album_id and ${collectionFile('f')})
    or exists (select 1 from likes l where l.entity_type = 'album' and l.entity_id = aa.album_id))
  union
  select l.entity_id from likes l join artists ar on ar.id = l.entity_id where l.entity_type = 'artist' and ${notPlaceholder('ar')}`

/**
 * Browses the (cached) discography of every artist in someone's library with an MBID and
 * upserts albums MusicBrainz lists that the catalog lacks. Returns how many were added.
 */
export async function refreshNewReleases(): Promise<number> {
  const rows = await db.execute<{ mbid: string }>(sql`
    select a.mbid from artists a where a.mbid is not null and a.merged_into_id is null and a.id in (${everyonesArtists}) order by a.id`)
  let added = 0
  for (const row of rows) {
    await attempt('new releases', async () => {
      added += (await upsertDiscography(await musicbrainz.browseReleaseGroups(row.mbid, { officialOnly: true }))).length
    })
  }
  if (added > 0) await changed([queryKeys.home()])
  return added
}

/**
 * The user's new releases: albums whose main artist is one of the user's artists, released in
 * the last 120 days (up to today, with at least a month in the date), newest first. Left out:
 * albums in the user's library and cover acts' releases
 * (`COVER_ACT`, by album title or artist name).
 */
export async function newReleases(userId: string, limit: number): Promise<{ id: string; releaseDate: string }[]> {
  return db.execute<{ id: string; releaseDate: string }>(sql`
    select a.id, a.release_date as "releaseDate" from albums a join artists main on main.id = a.primary_artist_id
    where a.merged_into_id is null
      and length(a.release_date) >= 7
      and a.release_date >= to_char(current_date - ${windowDays}::int, 'YYYY-MM-DD')
      and a.release_date <= to_char(current_date, 'YYYY-MM-DD')
      and ${notPlaceholder('main')}
      and a.title !~* ${COVER_ACT} and main.name !~* ${COVER_ACT}
      and not ${albumIsMember('a.id', userId)}
      and not ${albumByBlockedArtist(sql`a.id`, sql`a.primary_artist_id`, userId)}
      -- Probe per recent candidate instead of materializing every artist in the user's library.
      and exists (
        select 1 from album_artists aa
        where aa.artist_id = a.primary_artist_id and ${albumIsMember('aa.album_id', userId)}
        union all
        select 1 from likes l
        where l.user_id = ${userId} and l.entity_type = 'artist' and l.entity_id = a.primary_artist_id
      )
    order by a.release_date desc, a.id
    limit ${limit}`)
}
