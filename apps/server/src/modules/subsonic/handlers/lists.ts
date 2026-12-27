/**
 * Album and song lists. Each query returns ids in list order, `size` rows from `offset`,
 * over the user's library (sql.ts) in the music folder when one is given; the builders
 * then hydrate a page with a fixed number of queries. Starred songs only need a present
 * file: the user picked them, and they play without waiting.
 */
import { randomBytes } from 'node:crypto'
import { sql, type SQL } from 'drizzle-orm'
import { db } from '../../../database/client.js'
import { collectionFile } from '../../catalog/availability.js'
import { recordingNotBlocked } from '../../catalog/blocked.js'
import { trackExplicit } from '../../catalog/credits.js'
import { explicitAllowed } from '../../catalog/explicit.js'
import { completedPlay, listened, sortKeys, uuidArray } from '../../catalog/sql.js'
import { albumAsChild, albums } from '../albums.js'
import { artistID3, artistRows, indexArtist } from '../artists.js'
import { rootParam } from '../folders.js'
import { nowPlaying } from '../now-playing.js'
import { invalidParameter, missingParameter, type Context, type Handler, type Params, type Payload } from '../protocol.js'
import { songs } from '../songs.js'
import { albumHasGenre, hasPresentFile, libraryAlbum, libraryAlbumIds, libraryFile, presentFiles } from '../sql.js'

const ids = async (query: SQL) => (await db.execute<{ id: string }>(query)).map((row) => row.id)

/** The ordered album ids of a getAlbumList(2) page. */
async function albumListIds(userId: string, params: Params, rootId: string | undefined): Promise<string[]> {
  const type = params.required('type')
  const size = params.int('size', 10, { min: 0, max: 500 })
  const offset = params.int('offset', 0, { min: 0 })
  const owned = libraryAlbum('a.id', userId, rootId)
  const page = sql`offset ${offset} limit ${size}`
  switch (type) {
    case 'random':
      return ids(sql`select a.id from albums a where ${owned} order by random() limit ${size}`)
    case 'newest':
      return ids(sql`
        select f.album_id as id from media_files f
        where f.album_id in (${libraryAlbumIds(userId, rootId)}) and ${libraryFile('f', userId, rootId)}
        group by f.album_id order by max(f.added_at) desc, f.album_id desc ${page}`)
    case 'alphabeticalByName':
      return ids(sql`select a.id from albums a where ${owned} order by ${sortKeys.title('a')}, a.id ${page}`)
    case 'alphabeticalByArtist':
      return ids(sql`select a.id from albums a where ${owned} order by ${sortKeys.credit('a')}, ${sortKeys.title('a')}, a.id ${page}`)
    case 'byYear': {
      const from = params.int('fromYear')
      const to = params.int('toYear')
      if (from === undefined) throw missingParameter('fromYear')
      if (to === undefined) throw missingParameter('toYear')
      const direction = sql.raw(from > to ? 'desc' : 'asc')
      return ids(sql`
        select a.id from albums a where a.year between ${Math.min(from, to)} and ${Math.max(from, to)} and ${owned}
        order by a.year ${direction}, ${sortKeys.title('a')}, a.id ${page}`)
    }
    case 'byGenre':
      return ids(sql`
        select a.id from albums a where ${albumHasGenre('a', params.required('genre'))} and ${owned}
        order by ${sortKeys.title('a')}, a.id ${page}`)
    case 'starred':
      return ids(sql`
        select a.id from likes l join albums a on a.id = l.entity_id
        where l.user_id = ${userId} and l.entity_type = 'album' and ${owned}
        order by l.created_at desc, a.id ${page}`)
    case 'highest':
      return ids(sql`
        select a.id from ratings r join albums a on a.id = r.entity_id
        where r.user_id = ${userId} and r.entity_type = 'album' and ${owned}
        order by r.rating desc, r.updated_at desc, a.id ${page}`)
    // Plays count as Home counts them (catalog/sql.ts): `frequent` as Most played, by completed
    // plays; `recent` as the history, by any play but an early skip.
    case 'frequent':
      return ids(sql`
        select a.id from plays p join albums a on a.id = p.album_id
        where p.user_id = ${userId} and ${completedPlay('p')} and ${owned}
        group by a.id order by count(*) desc, max(p.started_at) desc, a.id ${page}`)
    case 'recent':
      return ids(sql`
        select a.id from plays p join albums a on a.id = p.album_id
        where p.user_id = ${userId} and ${listened('p')} and ${owned}
        group by a.id order by max(p.started_at) desc, a.id ${page}`)
    default:
      throw invalidParameter('type')
  }
}

const RANDOM_SLICES = 8

function uuidToBigInt(uuid: string): bigint {
  return BigInt(`0x${uuid.replaceAll('-', '')}`)
}

function bigIntToUuid(value: bigint): string {
  const hex = value.toString(16).padStart(32, '0')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Uniform random UUID pivots within `[minUuid, maxUuid]` so both UUIDv4 and UUIDv7 ranges distribute evenly. */
function randomPivots(minUuid: string, maxUuid: string, count: number): string[] {
  const min = uuidToBigInt(minUuid)
  const span = uuidToBigInt(maxUuid) - min + 1n
  const pivots: string[] = []
  for (let i = 0; i < count; i++) {
    const raw = BigInt(`0x${randomBytes(16).toString('hex')}`)
    pivots.push(bigIntToUuid(min + (raw % span)))
  }
  return pivots
}

async function getRandomSongs({ user, params }: Context): Promise<Payload> {
  const size = params.int('size', 10, { min: 0, max: 500 })
  if (size === 0) return { randomSongs: { song: [] } }
  const genre = params.string('genre')
  const fromYear = params.int('fromYear')
  const toYear = params.int('toYear')
  const rootId = await rootParam(params)
  const filtered = genre !== undefined || fromYear !== undefined || toYear !== undefined
  const [prefs] = await db.execute<{ includesServer: boolean; allowed: boolean }>(sql`
    select
      (settings @> '{"libraryIncludesServerMusic": true}'::jsonb) as "includesServer",
      (not explicit_restricted and coalesce((settings ->> 'allowExplicit')::boolean, true)) as allowed
    from users where id = ${user.id}`)
  const includesServer = prefs?.includesServer ?? false
  const allowed = prefs?.allowed ?? true

  // Unfiltered collection libraries: sample random index slices from `media_files_collection_recording`
  // so `DISTINCT ON`, `trackExplicit` and `recordingNotBlocked` run on ~240–1,500 rows instead of the whole library.
  if (!filtered && includesServer && !rootId) {
    const [bounds] = await db.execute<{ min: string | null; max: string | null }>(sql`
      select
        (select f.recording_id from media_files f where ${collectionFile('f')} and f.recording_id is not null order by f.recording_id asc limit 1) as min,
        (select f.recording_id from media_files f where ${collectionFile('f')} and f.recording_id is not null order by f.recording_id desc limit 1) as max`)
    if (bounds?.min && bounds.max) {
      const pivots = randomPivots(bounds.min, bounds.max, RANDOM_SLICES)
      const perSlice = Math.ceil(Math.max(size * 3, 240) / RANDOM_SLICES)
      const sampled = await db.execute<{ id: string; albumId: string | null }>(sql`
        with pivots(p) as (
          select unnest(${uuidArray(pivots)})
        ),
        sample as (
          select s.id, s."albumId", s.file_id, s.tags
          from pivots
          cross join lateral (
            select f.recording_id as id, f.album_id as "albumId", f.id as file_id, f.tags
            from media_files f
            where ${collectionFile('f')} and f.recording_id >= pivots.p and ${presentFiles('f')}
            order by f.recording_id
            limit ${perSlice}
          ) s
        ),
        dedup as (
          select distinct on (id) id, "albumId", tags
          from sample
          order by id, file_id
        )
        select d.id, d."albumId"
        from dedup d
        join recordings r on r.id = d.id
        where ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, user.id)}
          ${allowed ? sql`` : sql`and coalesce((d.tags ->> 'explicit')::boolean, ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`d."albumId"`)}, false) is not true`}
        order by random()
        limit ${size}`)
      if (sampled.length >= size) return { randomSongs: { song: await songs(user.id, sampled) } }
    }
  }

  // Personal-only libraries can pull directly from `likes` without scanning all `media_files`.
  if (!includesServer) {
    const rows = await db.execute<{ id: string; albumId: string | null }>(sql`
      with saved_files as (
        select f.id, f.recording_id, f.album_id, f.tags
        from likes l
        join media_files f on f.recording_id = l.entity_id
        where l.user_id = ${user.id} and l.entity_type = 'recording' and ${presentFiles('f', rootId)}
        union all
        select f.id, f.recording_id, f.album_id, f.tags
        from likes l
        join media_files f on f.album_id = l.entity_id
        where l.user_id = ${user.id} and l.entity_type = 'album' and f.recording_id is not null and ${presentFiles('f', rootId)}
      )
      select s.id, s."albumId" from (
        select distinct on (f.recording_id) f.recording_id as id, f.album_id as "albumId"
        from saved_files f
        join recordings r on r.id = f.recording_id
        ${filtered ? sql`join albums a on a.id = f.album_id` : sql``}
        where ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, user.id)}
          ${allowed ? sql`` : sql`and coalesce((f.tags ->> 'explicit')::boolean, ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`f.album_id`)}, false) is not true`}
          ${genre ? sql`and ${albumHasGenre('a', genre)}` : sql``}
          ${fromYear !== undefined ? sql`and a.year >= ${fromYear}` : sql``}
          ${toYear !== undefined ? sql`and a.year <= ${toYear}` : sql``}
        order by f.recording_id, f.id
      ) s
      order by random() limit ${size}`)
    return { randomSongs: { song: await songs(user.id, rows) } }
  }

  const rows = await db.execute<{ id: string; albumId: string | null }>(sql`
    select s.id, s."albumId" from (
      select distinct on (f.recording_id) f.recording_id as id, f.album_id as "albumId"
      from media_files f
      join recordings r on r.id = f.recording_id
      ${filtered ? sql`join albums a on a.id = f.album_id` : sql``}
      where f.recording_id is not null and ${libraryFile('f', user.id, rootId)}
        and ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, user.id)}
        ${allowed ? sql`` : sql`and coalesce((f.tags ->> 'explicit')::boolean, ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`f.album_id`)}, false) is not true`}
        ${genre ? sql`and ${albumHasGenre('a', genre)}` : sql``}
        ${fromYear !== undefined ? sql`and a.year >= ${fromYear}` : sql``}
        ${toYear !== undefined ? sql`and a.year <= ${toYear}` : sql``}
      order by f.recording_id, f.id
    ) s
    order by random() limit ${size}`)
  return { randomSongs: { song: await songs(user.id, rows) } }
}

async function getSongsByGenre({ user, params }: Context): Promise<Payload> {
  const genre = params.required('genre')
  const count = params.int('count', 10, { min: 0, max: 500 })
  const offset = params.int('offset', 0, { min: 0 })
  const rootId = await rootParam(params)
  const allowed = await explicitAllowed(user.id)
  const rows = await db.execute<{ id: string; albumId: string }>(sql`
    select s.id, s."albumId" from (
      select distinct on (f.recording_id)
        f.recording_id as id, a.id as "albumId",
        ${sortKeys.title('a')} as album_sort,
        rt.disc, rt.position, f.id as file_id
      from media_files f
      join recordings r on r.id = f.recording_id
      join albums a on a.id = f.album_id
      left join release_tracks rt on rt.id = f.release_track_id
      where f.recording_id is not null and ${libraryFile('f', user.id, rootId)} and ${albumHasGenre('a', genre)}
        and ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, user.id)}
        ${allowed ? sql`` : sql`and coalesce((f.tags ->> 'explicit')::boolean, ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`a.id`)}, false) is not true`}
      order by f.recording_id, ${sortKeys.title('a')}, a.id, rt.disc nulls last, rt.position nulls last, f.id
    ) s
    order by s.album_sort, s."albumId", s.disc nulls last, s.position nulls last, s.id, s.file_id
    offset ${offset} limit ${count}`)
  return { songsByGenre: { song: await songs(user.id, rows) } }
}

/** The user's starred artists and albums that are in their library, and starred songs with a present file, newest first. */
async function starred({ user, params, baseUrl }: Context, id3: boolean): Promise<Payload> {
  const rootId = await rootParam(params)
  const liked = (type: 'artist' | 'album' | 'recording') => ids(sql`
    select entity_id as id from likes where user_id = ${user.id} and entity_type = ${type}
    ${type === 'recording' ? sql`and ${hasPresentFile('recording_id', 'entity_id', rootId)}` : sql``}
    order by created_at desc, entity_id`)
  const [artistIds, albumIds, songIds] = await Promise.all([liked('artist'), liked('album'), liked('recording')])
  const [artists, albumList, songList] = await Promise.all([
    artistRows(user.id, artistIds, rootId),
    albums(user.id, albumIds, { rootId }),
    songs(user.id, songIds.map((id) => ({ id }))),
  ])
  return {
    artist: artists.map((row) => id3 ? artistID3(row, baseUrl) : indexArtist(row, baseUrl)),
    album: id3 ? albumList : albumList.map(albumAsChild),
    song: songList,
  }
}

export const listEndpoints: Record<string, Handler> = {
  getAlbumList2: async ({ user, params }) => {
    const rootId = await rootParam(params)
    return { albumList2: { album: await albums(user.id, await albumListIds(user.id, params, rootId), { rootId }) } }
  },
  getAlbumList: async ({ user, params }) => {
    const rootId = await rootParam(params)
    const list = await albums(user.id, await albumListIds(user.id, params, rootId), { rootId })
    return { albumList: { album: list.map(albumAsChild) } }
  },
  getRandomSongs,
  getSongsByGenre,
  getStarred2: async (context) => ({ starred2: await starred(context, true) }),
  getStarred: async (context) => ({ starred: await starred(context, false) }),
  getNowPlaying: async ({ user, reply }) => {
    reply.header('cache-control', 'private, no-store')
    return { nowPlaying: { entry: await nowPlaying(user.id) } }
  },
}
