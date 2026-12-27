/**
 * Browsing, by ID3 tags (getArtists, getArtist, getAlbum, getSong…) and by folders for
 * older clients (getIndexes, getMusicDirectory), both over the same ids: an artist is a
 * folder of albums, an album a folder of songs. Lists are the user's library (sql.ts);
 * `getSong` finds any song with a present file, as streams do.
 */
import { sql } from 'drizzle-orm'
import { db } from '../../../database/client.js'
import { matchKey } from '../../../lib/text.js'
import { ensureAlbumDetail, ensureArtistDetail } from '../../enrichment/detail.js'
import { queueAlbumResolve } from '../../acquisition/coverage.js'
import { onDemandPolicy } from '../on-demand.js'
import { collectionFile } from '../../catalog/availability.js'
import { recordingNotBlocked } from '../../catalog/blocked.js'
import { explicitAllowed, recordingExplicit } from '../../catalog/explicit.js'
import { albumTrackList, discography } from '../../catalog/pages.js'
import { shownVersion } from '../../catalog/versions.js'
import { resolveOne, type MergeableTable } from '../../catalog/redirects.js'
import { uuidArray } from '../../catalog/sql.js'
import { similarArtists } from '../../radio/index.js'
import { suggestAutoplay } from '../../radio/suggest.js'
import { albumAsChild, albums } from '../albums.js'
import { allLibraryArtists, artistID3, artistRows, artUrl, IGNORED_ARTICLES, indexArtist, indexByLetter } from '../artists.js'
import { rootParam } from '../folders.js'
import { artistId, expectId, trackId, type IdKind } from '../ids.js'
import { sonicNeighbours } from '../../sonic/index.js'
import { ErrorCode, SubsonicError, notFound, type Context, type Handler, type Payload } from '../protocol.js'
import { songs } from '../songs.js'
import { libraryAlbum, libraryFile, libraryRecording, presentFiles, servableArt } from '../sql.js'

const tables: Partial<Record<IdKind, MergeableTable>> = { artist: 'artists', album: 'albums', track: 'recordings' }
const nouns: Partial<Record<IdKind, string>> = { artist: 'Artist', album: 'Album', track: 'Song' }

/** The current id of a parsed id after merges; error 70 when it does not exist. */
export async function resolve(kind: 'artist' | 'album' | 'track', id: string): Promise<string> {
  const resolved = await resolveOne(tables[kind]!, id)
  if (!resolved) throw notFound(nouns[kind]!)
  return resolved
}

/**
 * Albums the artist is an album artist of, oldest first: in the user's library or the
 * server's collection, as a lookup by id reaches (`server`).
 */
async function artistAlbumIds(userId: string, artist: string, rootId?: string): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`
    select a.id from albums a
    where a.id in (select aa.album_id from album_artists aa where aa.artist_id = ${artist}) and ${libraryAlbum('a.id', userId, rootId, 'server')}
    order by a.year nulls last, a.release_date nulls last, a.title_key, a.id`)
  return rows.map((row) => row.id)
}

/**
 * Library and collection songs filed under an album, in the order of the catalog's track list
 * (of the edition the user picked, as the album page lists it). Songs the release does
 * not number (bonus tracks) are numbered after the last track of their disc, so clients that
 * sort by number put them last and no two songs share one.
 */
async function albumSongs(userId: string, album: string, editionId: string | null, includeOnDemand: boolean): Promise<Payload[]> {
  const [listed, filed] = await Promise.all([
    albumTrackList(album, editionId),
    db.execute<{ id: string }>(sql`
      select distinct f.recording_id as id from media_files f
      where f.album_id = ${album} and f.recording_id is not null and ${libraryFile('f', userId, undefined, 'server')}`),
  ])
  // The songs whose files are filed under this album.
  const own = new Set(filed.map((row) => row.id))
  const tracks = includeOnDemand ? listed : listed.filter((track) => own.has(track.recordingId))
  const list = await songs(userId, tracks.map((track) => ({ id: track.recordingId, albumId: album })), includeOnDemand)
  const byId = new Map(list.map((song) => [song.id, song]))
  if (includeOnDemand) {
    const unknown = tracks.filter((track) => !own.has(track.recordingId) && byId.has(trackId(track.recordingId)))
    await queueAlbumResolve(unknown.map((track) => track.recordingId), album)
  }
  const last = new Map<number, number>()
  for (const track of tracks) if (track.position !== null) last.set(track.disc, Math.max(last.get(track.disc) ?? 0, track.position))
  return tracks.flatMap((track) => {
    const song = byId.get(trackId(track.recordingId))
    if (!song) return []
    const position = track.position ?? (last.get(track.disc) ?? 0) + 1
    last.set(track.disc, Math.max(last.get(track.disc) ?? 0, position))
    return [{ ...song, discNumber: track.disc, track: position }]
  })
}

async function getArtistPayload({ user, params, baseUrl }: Context) {
  let artist = await resolve('artist', expectId(params.required('id'), 'artist').id)
  const includeOnDemand = !!await onDemandPolicy(user)
  if (includeOnDemand) {
    await ensureArtistDetail(artist)
    artist = await resolve('artist', artist)
  }
  const [row] = await artistRows(user.id, [artist], undefined, 'server', includeOnDemand)
  if (!row) throw notFound('Artist')
  const ids = includeOnDemand ? (await discography(artist)).rows.map((album) => album.id) : await artistAlbumIds(user.id, artist)
  const list = await albums(user.id, ids, { reach: 'server', includeOnDemand })
  return { row: includeOnDemand ? { ...row, albumCount: list.length } : row, albums: list, baseUrl }
}

async function albumPayload({ user, params }: Context) {
  let album = await resolve('album', expectId(params.required('id'), 'album').id)
  const includeOnDemand = !!await onDemandPolicy(user)
  if (includeOnDemand) {
    await ensureAlbumDetail(album)
    album = await resolve('album', album)
  }
  const { editionId } = await shownVersion(user.id, album)
  const [summary] = await albums(user.id, [album], { reach: 'server', includeOnDemand, editionId })
  if (!summary) throw notFound('Album')
  const song = await albumSongs(user.id, album, editionId, includeOnDemand)
  return { ...summary, ...(includeOnDemand ? { songCount: song.length, duration: song.reduce((sum, item) => sum + Number(item.duration ?? 0), 0) } : {}), song }
}

async function getMusicDirectory(context: Context): Promise<Payload> {
  const { params } = context
  const parsed = expectId(params.required('id'), 'artist', 'album')
  if (parsed.kind === 'artist') {
    const { row, albums: list } = await getArtistPayload(context)
    return { directory: { id: artistId(row.id), name: row.name, starred: row.starred ?? undefined, userRating: row.rating ?? undefined, child: list.map(albumAsChild) } }
  }
  const summary: Payload = await albumPayload(context)
  return {
    directory: {
      id: summary.id,
      parent: (summary.artists as { id: string }[])[0]?.id,
      name: summary.name,
      starred: summary.starred,
      userRating: summary.userRating,
      playCount: summary.playCount,
      child: summary.song,
    },
  }
}

async function getIndexes({ user, params, baseUrl }: Context): Promise<Payload> {
  const rootId = await rootParam(params)
  // A save changes the index as much as a scanned file does.
  const [changed] = await db.execute<{ at: string | null }>(sql`
    select (extract(epoch from greatest(
      (select max(f.updated_at) from media_files f where ${libraryFile('f', user.id, rootId)}),
      (select max(kept.created_at) from likes kept where kept.user_id = ${user.id} and kept.entity_type in ('recording', 'album', 'artist'))
    )) * 1000)::int8::text as at`)
  const lastModified = Number(changed?.at ?? 0)
  const since = params.int('ifModifiedSince')
  if (since !== undefined && since >= lastModified) return { indexes: { lastModified, ignoredArticles: IGNORED_ARTICLES } }
  const rows = await allLibraryArtists(user.id, rootId)
  return { indexes: { lastModified, ignoredArticles: IGNORED_ARTICLES, index: indexByLetter(rows, (row) => indexArtist(row, baseUrl)) } }
}

/** The artist an artist, album or song id leads to: itself, or the primary artist. */
async function artistOf(value: string): Promise<string> {
  const parsed = expectId(value, 'artist', 'album', 'track')
  const id = await resolve(parsed.kind, parsed.id)
  if (parsed.kind === 'artist') return id
  const table = parsed.kind === 'album' ? sql.raw('albums') : sql.raw('recordings')
  const [row] = await db.execute<{ artistId: string | null }>(sql`select primary_artist_id as "artistId" from ${table} where id = ${id}`)
  if (!row?.artistId) throw notFound('Artist')
  return row.artistId
}

/**
 * Biography, images and similar artists. Similar artists come from sonic analysis and
 * radio, and are always library artists: `includeNotPresent` is ignored, as nothing catalog-only is shown.
 */
async function artistInfo({ user, params, baseUrl }: Context, id3: boolean): Promise<Payload> {
  const artist = await artistOf(params.required('id'))
  const count = params.int('count', 20, { min: 0, max: 100 })
  const [[row], sonic] = await Promise.all([
    db.execute<{ bio: string | null; bioUrl: string | null; mbid: string | null; imageId: string | null }>(sql`
      select bio, bio_url as "bioUrl", mbid, ${servableArt('image_asset_id')} as "imageId" from artists where id = ${artist}`),
    count > 0 ? sonicArtists(user.id, artist, count) : [],
  ])
  if (!row) throw notFound('Artist')
  const fallback = sonic.length < count ? await similarArtists(artist, { limit: count * 2 }) : []
  const owned = [...sonic, ...(await artistRows(user.id, fallback.map((one) => one.artistId)))
    .filter((one) => !sonic.some((match) => match.id === one.id))].slice(0, count)
  return {
    biography: row.bio ?? undefined,
    musicBrainzId: row.mbid ?? undefined,
    lastFmUrl: row.bioUrl?.includes('last.fm') ? row.bioUrl : undefined,
    smallImageUrl: row.imageId ? artUrl(baseUrl, row.imageId, 300) : undefined,
    mediumImageUrl: row.imageId ? artUrl(baseUrl, row.imageId, 600) : undefined,
    largeImageUrl: row.imageId ? artUrl(baseUrl, row.imageId, 1200) : undefined,
    similarArtist: owned.map((one) => id3 ? artistID3(one, baseUrl) : indexArtist(one, baseUrl)),
  }
}

async function albumInfo({ user, params, baseUrl }: Context): Promise<Payload> {
  const parsed = expectId(params.required('id'), 'album', 'track')
  const id = await resolve(parsed.kind, parsed.id)
  let album = parsed.kind === 'album' ? id : null
  if (!album && await onDemandPolicy(user)) {
    const [song] = await songs(user.id, [{ id }], true)
    if (!song?.albumId) throw notFound('Album')
    album = expectId(String(song.albumId), 'album').id
  }
  const [row] = await db.execute<{ description: string | null; mbid: string | null; artworkId: string | null }>(album
    ? sql`select description, mbid, ${servableArt('artwork_asset_id')} as "artworkId" from albums where id = ${album}`
    : sql`select a.description, a.mbid, ${servableArt('a.artwork_asset_id')} as "artworkId" from media_files f join albums a on a.id = f.album_id
        where f.recording_id = ${id} and ${presentFiles('f')} order by f.added_at desc limit 1`)
  if (!row) throw notFound('Album')
  return {
    notes: row.description ?? undefined,
    musicBrainzId: row.mbid ?? undefined,
    smallImageUrl: row.artworkId ? artUrl(baseUrl, row.artworkId, 300) : undefined,
    mediumImageUrl: row.artworkId ? artUrl(baseUrl, row.artworkId, 600) : undefined,
    largeImageUrl: row.artworkId ? artUrl(baseUrl, row.artworkId, 1200) : undefined,
  }
}

/** Library tracks credited to the artist, most played on this server first, then most popular. */
async function topTrackIds(userId: string, artist: string, limit: number, includeOnDemand = false, offset = 0): Promise<string[]> {
  const rows = await db.execute<{ id: string }>(sql`
    select r.id from recordings r
    where r.id in (
        select ra.recording_id from recording_artists ra where ra.artist_id = ${artist}
        union select led.id from recordings led where led.primary_artist_id = ${artist}
      )
      and r.merged_into_id is null ${includeOnDemand ? sql`` : sql`and ${libraryRecording('r.id', userId)}`}
    order by (select count(*) from plays p where p.recording_id = r.id and p.completed) desc,
      r.popularity desc nulls last, r.title_key, r.id
    limit ${limit} offset ${offset}`)
  return rows.map((row) => row.id)
}

/** Rank artists by the closest playable track to the source artist's seed tracks. */
async function sonicArtists(userId: string, artist: string, count: number) {
  const seeds = await topTrackIds(userId, artist, 10)
  const visible = await songs(userId, seeds.map((id) => ({ id })))
  const neighbours = await sonicNeighbours(visible.map((entry) => expectId(String(entry.id), 'track').id), { limit: count * 5 })
  if (!neighbours.length) return []
  const rows = await db.execute<{ id: string; artist: string }>(sql`
    select r.id, r.primary_artist_id as artist from recordings r
    where r.id = any(${uuidArray(neighbours.map((match) => match.id))})
      and r.primary_artist_id <> ${artist} and ${libraryRecording('r.id', userId)}`)
  const artists = new Map(rows.map((row) => [row.id, row.artist]))
  const eligible = await songs(userId, neighbours.filter(({ id }) => artists.has(id)))
  const ranked = new Set(eligible.map((entry) => artists.get(expectId(String(entry.id), 'track').id)!))
  return (await artistRows(userId, [...ranked])).slice(0, count)
}

async function getTopSongs({ user, params }: Context): Promise<Payload> {
  const count = params.int('count', 50, { min: 0, max: 500 })
  let artist: string | undefined
  if (params.has('id')) {
    artist = await resolve('artist', expectId(params.required('id'), 'artist').id)
  } else {
    // By name: the artist with that name, preferring one with library albums.
    const [row] = await db.execute<{ id: string }>(sql`
      select ar.id from artists ar where ar.name_key = ${matchKey(params.required('artist'))} and ar.merged_into_id is null
      order by exists (select 1 from album_artists aa where aa.artist_id = ar.id and ${libraryAlbum('aa.album_id', user.id)}) desc, ar.id
      limit 1`)
    artist = row?.id
  }
  const includeOnDemand = !!await onDemandPolicy(user)
  if (!artist || count === 0) return { topSongs: { song: [] } }
  if (includeOnDemand) {
    await ensureArtistDetail(artist)
    artist = await resolve('artist', artist)
  }
  // A missed or restricted recording never uses up one of the requested slots.
  const list: Payload[] = []
  const batch = includeOnDemand ? Math.max(32, count) : count
  for (let offset = 0; list.length < count; offset += batch) {
    const ids = await topTrackIds(user.id, artist, batch, includeOnDemand, offset)
    list.push(...await songs(user.id, ids.map((id) => ({ id })), includeOnDemand))
    if (!includeOnDemand || ids.length < batch) break
  }
  return { topSongs: { song: list.slice(0, count) } }
}

/**
 * Songs like the given artist, album or song: the radio module's suggestions from its
 * tracks that are in the library, or, while there are none, random library tracks by the
 * same artist.
 */
export async function similarSongs({ user, params }: Context): Promise<Payload[]> {
  const parsed = expectId(params.required('id'), 'artist', 'album', 'track')
  const count = params.int('count', 50, { min: 0, max: 500 })
  const id = await resolve(parsed.kind, parsed.id)
  const artist = await artistOf(params.required('id')).catch((error: unknown) => {
    if (parsed.kind === 'track' && error instanceof SubsonicError && error.code === ErrorCode.notFound) return null
    throw error
  })
  const seeds = parsed.kind === 'track' ? [id]
    : parsed.kind === 'album' ? (await db.execute<{ id: string }>(sql`
        select distinct f.recording_id as id from media_files f where f.album_id = ${id} and f.recording_id is not null and ${presentFiles('f')}`)).map((row) => row.id)
    : await topTrackIds(user.id, id, 10)
  // Like a song or an album means other songs; like an artist may include its own.
  const exclude = parsed.kind === 'artist' ? [] : seeds
  const suggested = count > 0 ? await suggestAutoplay({ userId: user.id, seeds, exclude, limit: count }) : []
  const unblocked = suggested.filter((seed) => !seed.blocked)
  // Radio suggests what this user can play, which can be music to fetch or cached files.
  const kept = unblocked.length === 0 ? new Set<string>() : new Set((await db.execute<{ id: string }>(sql`
    select r.id from recordings r where r.id = any(${uuidArray(unblocked.map((seed) => seed.trackId))})
      and ${libraryRecording('r.id', user.id)}
      and ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, user.id)}`)).map((row) => row.id))
  const inLibrary = unblocked.filter((seed) => kept.has(seed.trackId))
  if (inLibrary.length > 0) return songs(user.id, inLibrary.map((seed) => ({ id: seed.trackId, albumId: seed.albumId })))
  if (!artist) return []
  const allowed = await explicitAllowed(user.id)
  const rows = await db.execute<{ id: string }>(sql`
    select r.id from recordings r
    where r.id in (select ra.recording_id from recording_artists ra where ra.artist_id = ${artist})
      and r.id <> all(${`{${exclude.join(',')}}`}::uuid[]) and ${libraryRecording('r.id', user.id)}
      and ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, user.id)}
      ${allowed ? sql`` : sql`and not ${recordingExplicit(sql`r.id`, sql`r.explicit`)}`}
    order by random() limit ${count}`)
  return songs(user.id, rows.map((row) => ({ id: row.id })))
}

/** Genres of library albums. A song counts once per album it is on. */
async function getGenres({ user }: Context): Promise<Payload> {
  const [pref] = await db.execute<{ includesServer: boolean }>(sql`
    select (settings @> '{"libraryIncludesServerMusic": true}'::jsonb) as "includesServer"
    from users where id = ${user.id}`)
  const includesServer = pref?.includesServer ?? false
  const rows = includesServer
    ? await db.execute<{ value: string; songCount: number; albumCount: number }>(sql`
        with saved_albums as materialized (
          select entity_id as album_id from likes where user_id = ${user.id} and entity_type = 'album'
        ),
        saved_tracks as materialized (
          select entity_id as recording_id from likes where user_id = ${user.id} and entity_type = 'recording'
        ),
        pairs as (
          select f.album_id, f.recording_id,
            bool_or(${collectionFile('f')} or sa.album_id is not null) as in_library_album
          from media_files f
          left join saved_albums sa on sa.album_id = f.album_id
          left join saved_tracks st on st.recording_id = f.recording_id
          where f.album_id is not null and ${presentFiles('f')}
            and (${collectionFile('f')} or sa.album_id is not null or st.recording_id is not null)
          group by f.album_id, f.recording_id
        ),
        owned as (
          select album_id, count(recording_id)::int as songs
          from pairs
          group by album_id
          having bool_or(in_library_album)
        )
        select mode() within group (order by genre) as value, sum(owned.songs)::int as "songCount", count(*)::int as "albumCount"
        from owned join albums a on a.id = owned.album_id cross join unnest(a.genres) as genre
        group by lower(genre) order by lower(genre)`)
    : await db.execute<{ value: string; songCount: number; albumCount: number }>(sql`
        with owned as (
          select f.album_id, count(distinct f.recording_id)::int as songs
          from likes saved
          join media_files f on f.album_id = saved.entity_id
          where saved.user_id = ${user.id} and saved.entity_type = 'album' and ${presentFiles('f')}
          group by f.album_id
        )
        select mode() within group (order by genre) as value, sum(owned.songs)::int as "songCount", count(*)::int as "albumCount"
        from owned join albums a on a.id = owned.album_id cross join unnest(a.genres) as genre
        group by lower(genre) order by lower(genre)`)
  return { genres: { genre: rows } }
}

export const browsingEndpoints: Record<string, Handler> = {
  getArtists: async ({ user, params, baseUrl }) => {
    const rows = await allLibraryArtists(user.id, await rootParam(params))
    return { artists: { ignoredArticles: IGNORED_ARTICLES, index: indexByLetter(rows, (row) => artistID3(row, baseUrl)) } }
  },
  getArtist: async (context) => {
    const { row, albums: list, baseUrl } = await getArtistPayload(context)
    return { artist: { ...artistID3(row, baseUrl), album: list } }
  },
  getAlbum: async (context) => ({ album: await albumPayload(context) }),
  getSong: async ({ user, params }) => {
    const [song] = await songs(user.id, [{ id: await resolve('track', expectId(params.required('id'), 'track').id) }], !!await onDemandPolicy(user))
    if (!song) throw notFound('Song')
    return { song }
  },
  getGenres,
  getArtistInfo: async (context) => ({ artistInfo: await artistInfo(context, false) }),
  getArtistInfo2: async (context) => ({ artistInfo2: await artistInfo(context, true) }),
  getAlbumInfo: async (context) => ({ albumInfo: await albumInfo(context) }),
  getAlbumInfo2: async (context) => ({ albumInfo: await albumInfo(context) }),
  getTopSongs,
  getSimilarSongs: async (context) => ({ similarSongs: { song: await similarSongs(context) } }),
  getSimilarSongs2: async (context) => ({ similarSongs2: { song: await similarSongs(context) } }),
  getIndexes,
  getMusicDirectory,
}
