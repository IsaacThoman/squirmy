import { createHash } from 'node:crypto'
import { LIKED_SONGS_ID, queryKeys, type PlaybackContext } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '../../database/client.js'
import { invalidate } from '../../realtime/index.js'
import { resolveOne, type MergeableTable } from '../catalog/redirects.js'

/**
 * Places the user started playback from (`collection_plays`), newest first, for the Library's
 * "Recently played" (`catalog/library-items.ts`: albums, artists, playlists and Liked Songs)
 * and Home's Jump back in (`catalog/home.ts`: every kind). A place is played when the user
 * starts playback from it: a `playTracks` or `continueFrom` command whose context is an album,
 * playlist or artist with its id, Liked Songs, a mix with its id, or a radio (`track:<id>`,
 * `artist:<id>` or a station's `preset:<id>`). Pages send their own context for Play, Shuffle
 * and their song rows, so a song started on an album page counts for the album, and one
 * started from Search, a song row on Home, the history or the queue counts for nothing.
 * Nothing else counts: `play` after a pause, `next`, `previous`, a song ending, autoplay, a
 * transfer, and the server's own commands (Subsonic's saved queue) leave the order as it is.
 *
 * It is recorded here, where every client's commands arrive, so a web tab, the iOS app
 * and one device controlling another all count the same way.
 *
 * Adding a collection to the library counts as well (`recordCollectionAdd`), so what the user
 * just hearted or created heads Recently played until they play something else.
 */

export type Played = {
  type: 'album' | 'playlist' | 'artist' | 'liked' | 'mix' | 'track-radio' | 'artist-radio' | 'station'
  id: string
}

const uuid = z.uuid()
const radioSeed = /^(track|artist):(.+)$/
const presetId = /^preset:(?:mood:[a-z_]+|decade:\d{4}|deep-cuts)$/

/** A station's row id: `entity_id` is a uuid, so a station's id is kept as its md5, which SQL writes `md5(id)::uuid`. */
export function stationPlayId(stationId: string): string {
  const hex = createHash('md5').update(stationId).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** The place a `playTracks` context names, or null when it names none. */
export function playedCollection(context: PlaybackContext | null | undefined): Played | null {
  if (!context) return null
  if (context.type === 'liked') return { type: 'liked', id: LIKED_SONGS_ID }
  if (!context.id) return null
  if (context.type === 'radio') {
    if (presetId.test(context.id)) return { type: 'station', id: stationPlayId(context.id) }
    const seed = radioSeed.exec(context.id)
    return seed && uuid.safeParse(seed[2]).success ? { type: seed[1] === 'track' ? 'track-radio' : 'artist-radio', id: seed[2]!.toLowerCase() } : null
  }
  if (context.type !== 'album' && context.type !== 'playlist' && context.type !== 'artist' && context.type !== 'mix') return null
  return uuid.safeParse(context.id).success ? { type: context.type, id: context.id } : null
}

const mergeable: Partial<Record<Played['type'], MergeableTable>> = { album: 'albums', artist: 'artists', 'artist-radio': 'artists', 'track-radio': 'recordings' }

/**
 * Records that the user started playback from `context` at `at` (epoch milliseconds). Tells
 * the user's open Libraries and Homes to list it again, unless it was already the latest
 * played and so the order is the same. Album, artist and radio seed ids follow merges.
 */
export async function recordCollectionPlay(userId: string, context: PlaybackContext | null | undefined, at: number): Promise<void> {
  const played = playedCollection(context)
  if (!played) return
  const table = mergeable[played.type]
  const id = table ? await resolveOne(table, played.id) : played.id
  if (!id) return
  const [row] = await db.execute<{ wasLatest: boolean }>(sql`
    with latest as (
      select entity_type, entity_id from collection_plays where user_id = ${userId}
      order by played_at desc, entity_id desc limit 1
    ), upserted as (
      insert into collection_plays (user_id, entity_type, entity_id, played_at)
      values (${userId}, ${played.type}, ${id}, to_timestamp(${at / 1000}))
      on conflict (user_id, entity_type, entity_id) do update set played_at = greatest(collection_plays.played_at, excluded.played_at)
    )
    select exists (select 1 from latest where entity_type = ${played.type} and entity_id = ${id}) as "wasLatest"`)
  if (!row?.wasLatest) await invalidate({ user: userId }, [queryKeys.libraryItems(), queryKeys.home()])
}

/**
 * Records that the user added a collection to their library just now: saved an album or
 * artist, liked a song (Liked Songs), created a playlist, or uploaded an album. It then heads
 * the Library's Recently played, as a play would. `id` is already resolved; the callers
 * invalidate the Library themselves.
 */
export async function recordCollectionAdd(userId: string, added: Played): Promise<void> {
  await db.execute(sql`
    insert into collection_plays (user_id, entity_type, entity_id, played_at)
    values (${userId}, ${added.type}, ${added.id}, now())
    on conflict (user_id, entity_type, entity_id) do update set played_at = greatest(collection_plays.played_at, excluded.played_at)`)
}
