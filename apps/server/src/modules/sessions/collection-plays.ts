import { LIKED_SONGS_ID, queryKeys, type PlaybackContext } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '../../database/client.js'
import { prepareInvalidation } from '../../realtime/index.js'
import { resolveOne, type MergeableTable } from '../catalog/redirects.js'

/**
 * Places the user started playback from (`collection_plays`), newest first, for the Library's
 * "Recently played" (`catalog/library-items.ts`: albums, artists, playlists and Liked Songs)
 * and Home's Jump back in (`catalog/home.ts`: every kind). A place is played when the user
 * starts playback from it: a `playTracks` or `continueFrom` command whose context is an album,
 * playlist or artist with its id, Liked Songs, or a mix with its id. Pages send their own
 * context for Play, Shuffle and their song rows, so a song started on an album page counts
 * for the album, and one started from Search, a song row on Home, the history or the queue
 * counts for nothing. Nothing else counts: `play` after a pause, `next`, `previous`, a song
 * ending, autoplay, a transfer, and the server's own commands (Subsonic's saved queue) leave
 * the order as it is.
 *
 * It is recorded here, where every client's commands arrive, so a web tab, the iOS app
 * and one device controlling another all count the same way.
 *
 * Adding a collection to the library counts as well (`recordCollectionAdd`), so what the user
 * just hearted or created heads Recently played until they play something else.
 */

export type Played = {
  type: 'album' | 'playlist' | 'artist' | 'liked' | 'mix'
  id: string
}

const uuid = z.uuid()

/** The place a `playTracks` context names, or null when it names none. */
export function playedCollection(context: PlaybackContext | null | undefined): Played | null {
  if (!context) return null
  if (context.type === 'liked') return { type: 'liked', id: LIKED_SONGS_ID }
  if (!context.id) return null
  if (context.type !== 'album' && context.type !== 'playlist' && context.type !== 'artist' && context.type !== 'mix') return null
  return uuid.safeParse(context.id).success ? { type: context.type, id: context.id } : null
}

const mergeable: Partial<Record<Played['type'], MergeableTable>> = { album: 'albums', artist: 'artists' }

/**
 * Records that the user started playback from `context` at `at` (epoch milliseconds).
 * Returns the notification for the user's open Libraries and Homes when the order moved.
 * Album and artist ids follow merges.
 */
export async function recordCollectionPlay(userId: string, context: PlaybackContext | null | undefined, at: number) {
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
  if (row?.wasLatest) {
    // A repeat start only changes the timestamp. Make it available to the issuing device's
    // reads and sync without asking every open Home and Library to refresh.
    await prepareInvalidation({ user: userId }, [queryKeys.libraryItems()])
    return
  }
  return prepareInvalidation({ user: userId }, [queryKeys.libraryItems(), queryKeys.home()])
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
