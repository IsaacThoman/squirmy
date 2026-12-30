/**
 * The library lists, keyset-paginated, as one user sees them, and the same lists of the
 * server's music (`/collection/*`).
 *
 * A user's library is what they saved (`inLibraryAlbum` and `inLibraryRecording` in
 * availability.ts, docs/architecture.md "Availability"), plus the server's collection when
 * they turned on `libraryIncludesServerMusic` (`collectionCounts`). An album is in it when
 * the user saved it, or a collection file is linked to it and the collection counts; a
 * track when the user saved it, a present file of it belongs to an album the user saved,
 * or a collection file links it and the collection counts; an artist when the user hearted
 * it, or the collection counts and it is credited on a collection album (a saved album or
 * liked song never brings its artists in). Saving is the heart (`likes`). Every query here
 * takes `userId: null` for the server's music: the collection alone, nobody's saves. Genres
 * match case-insensitively; a track has the genres of its present files' albums.
 *
 * The title, artist and year orders read the membership set first (collection files by
 * album or recording, the user's saves) and only then the albums or recordings it names,
 * so a catalog full of search stubs costs nothing (performance.test.ts measures both a
 * large collection and a small library in a large catalog). `recent` merges the newest
 * collection file of each item with the user's saves, each walked newest first on its own
 * index. Tracks by year sort the library's files and so read all of them. Each query
 * returns ids and cursor keys; the summary builders hydrate them.
 */
import type { AlbumPage, ArtistPage, GenrePage, GenreSummary, LibraryListQuery, LibraryShow, LibrarySort, PageQuery, TrackPage } from '@squirmy/contracts'
import { sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { collectionCounts, collectionFile } from './availability.js'
import { after, cursorKeys, leadingBound, orderBy, toPage, type Ordering } from './pagination.js'
import { sortKeys } from './sql.js'
import { albumSummaries, artistSummaries, trackSummaries } from './summaries.js'

type IdRow = { id: string; cursorKeys: string[] }

/**
 * Whose music a list holds: a user's library (their saves, and the collection when it
 * counts for them), or with null the server's music (the collection alone).
 */
export type Members = string | null

/** Condition: the album (alias) carries the genre, ignoring case; `true` without one. */
export function hasGenre(album: string, genre: string | undefined): SQL {
  return genre ? sql`lower_text_array(${sql.raw(album)}.genres) @> array[lower(${genre})]` : sql`true`
}

/**
 * How a title, artist or year page finds its rows. A `small` library (fewer than
 * `SMALL_LIBRARY` albums or tracks) is read from its members, sorted, and cut to a page:
 * cheap however many search stubs the catalog holds. A `large` one walks the catalog's
 * sort index and keeps members, which reads about `limit` rows when most of the catalog
 * is library and stays bounded down to a library of `SMALL_LIBRARY` items. A `genre`
 * shape drives from the matching albums via `albums_genres_lower_gin` when a genre filter
 * matches fewer than `SMALL_LIBRARY` albums (or files on them for tracks), avoiding a full
 * index walk on rare or empty genres.
 */
export type LibraryShape = 'small' | 'large' | 'genre'
const SMALL_LIBRARY = 2000

/**
 * `union all` and the query when there is a user to read saves of, else nothing: the
 * server's music has no saves.
 */
const withSaves = (userId: Members, query: (userId: string) => SQL): SQL => (userId ? sql`union all ${query(userId)}` : sql``)

/** Ids of the albums linked to a collection file, when the collection counts (duplicates possible). */
function collectionAlbumIds(userId: Members, show?: LibraryShow): SQL {
  return sql`
    select collected.album_id from media_files collected
    where collected.album_id is not null and ${collectionFile('collected')} and ${collectionCounts(userId, show)}`
}

/** Ids of the albums in the library: saved, or linked to a collection file that counts (duplicates possible). */
export function libraryAlbumIds(userId: Members, show?: LibraryShow): SQL {
  return sql`
    ${collectionAlbumIds(userId, show)}
    ${withSaves(userId, (user) => sql`select saved.entity_id from likes saved where saved.user_id = ${user} and saved.entity_type = 'album'`)}`
}

/** Ids of the recordings in the library, by decision 10's three ways in (duplicates possible). */
function libraryRecordingIds(userId: Members, show?: LibraryShow): SQL {
  return sql`
    select collected.recording_id from media_files collected
    where collected.recording_id is not null and ${collectionFile('collected')} and ${collectionCounts(userId, show)}
    ${withSaves(userId, (user) => sql`
      select saved.entity_id from likes saved where saved.user_id = ${user} and saved.entity_type = 'recording'
      union all
      select present.recording_id from likes saved
        join media_files present on present.album_id = saved.entity_id and (present.missing_since is null or present.remote)
      where saved.user_id = ${user} and saved.entity_type = 'album' and present.recording_id is not null`)}`
}

/**
 * Condition: the album (expression) is in the library. Written as one EXISTS over a
 * union so the planner probes the indexes row by row: an OR of two EXISTS is planned as
 * hashed subplans that read every collection file before the first row.
 */
export function albumIsMember(album: string, userId: Members, show?: LibraryShow): SQL {
  return sql`exists (
    select 1 from media_files collected
    where collected.album_id = ${sql.raw(album)} and ${collectionFile('collected')} and ${collectionCounts(userId, show)}
    ${withSaves(userId, (user) => sql`
      select 1 from likes saved where saved.user_id = ${user} and saved.entity_type = 'album' and saved.entity_id = ${sql.raw(album)}`)}
  )`
}

/**
 * Condition: the artist is in the library: hearted, or credited on a collection album when
 * the collection counts. A saved album or a liked song does not bring its artists in. See
 * `albumIsMember` for the shape.
 */
export function artistIsMember(artist: string, userId: Members, show?: LibraryShow): SQL {
  return sql`exists (
    select 1 from album_artists aa join media_files collected on collected.album_id = aa.album_id
    where aa.artist_id = ${sql.raw(artist)} and ${collectionFile('collected')} and ${collectionCounts(userId, show)}
    ${withSaves(userId, (user) => sql`
      select 1 from likes own where own.user_id = ${user} and own.entity_type = 'artist' and own.entity_id = ${sql.raw(artist)}`)}
  )`
}

/** Condition: the recording (expression) is in the library; see `albumIsMember`. */
export function recordingIsMember(recording: string, userId: Members, show?: LibraryShow): SQL {
  return sql`exists (
    select 1 from media_files collected
    where collected.recording_id = ${sql.raw(recording)} and ${collectionFile('collected')} and ${collectionCounts(userId, show)}
    ${withSaves(userId, (user) => sql`
      select 1 from likes saved where saved.user_id = ${user} and saved.entity_type = 'recording' and saved.entity_id = ${sql.raw(recording)}
      union all
      select 1 from media_files present join likes saved
        on saved.user_id = ${user} and saved.entity_type = 'album' and saved.entity_id = present.album_id
      where present.recording_id = ${sql.raw(recording)} and (present.missing_since is null or present.remote)`)}
  )`
}

/** The query behind `libraryShape`: counts members up to the threshold, each source on its own index. Exported for EXPLAIN in tests. */
export function libraryShapeQuery(userId: Members, kind: 'albums' | 'tracks', show?: LibraryShow): SQL {
  const column = sql.raw(kind === 'albums' ? 'album_id' : 'recording_id')
  const saves = (user: string) => kind === 'albums'
    ? sql`(select saved.entity_id from likes saved where saved.user_id = ${user} and saved.entity_type = 'album' limit ${SMALL_LIBRARY})`
    : sql`(select saved.entity_id from likes saved where saved.user_id = ${user} and saved.entity_type = 'recording' limit ${SMALL_LIBRARY})
        union all
        (select present.recording_id from likes saved
          join media_files present on present.album_id = saved.entity_id and (present.missing_since is null or present.remote)
        where saved.user_id = ${user} and saved.entity_type = 'album' limit ${SMALL_LIBRARY})`
  return sql`
    select count(*)::int as count from (
      (select distinct collected.${column} from media_files collected
      where collected.${column} is not null and ${collectionFile('collected')} and ${collectionCounts(userId, show)}
      order by collected.${column} limit ${SMALL_LIBRARY})
      ${withSaves(userId, saves)}
    ) members`
}

/** Whether the library lists its albums or tracks from the members or from the catalog's index. */
export async function libraryShape(userId: Members, kind: 'albums' | 'tracks', show?: LibraryShow): Promise<'small' | 'large'> {
  const [row] = await db.execute<{ count: number }>(libraryShapeQuery(userId, kind, show))
  return row!.count < SMALL_LIBRARY ? 'small' : 'large'
}

/** Counts albums (or present/remote files on them for tracks) carrying `genre`, capped at `SMALL_LIBRARY`. Exported for EXPLAIN in tests. */
export function genreSelectivityQuery(kind: 'albums' | 'tracks', genre: string): SQL {
  if (kind === 'albums') {
    return sql`
      select count(*)::int as count from (
        select 1 from albums a where ${hasGenre('a', genre)} limit ${SMALL_LIBRARY}
      ) matched`
  }
  return sql`
    select count(*)::int as count from (
      select 1 from albums a join media_files f on f.album_id = a.id
      where ${hasGenre('a', genre)} and (f.missing_since is null or f.remote) and f.recording_id is not null
      limit ${SMALL_LIBRARY}
    ) matched`
}

/** Chooses `'genre'` when a genre filter is selective enough to drive from `albums_genres_lower_gin`, else the library's own shape. */
export async function libraryListShape(userId: Members, kind: 'albums' | 'tracks', sort: LibrarySort, genre?: string, show?: LibraryShow): Promise<LibraryShape> {
  if (genre) {
    const [row] = await db.execute<{ count: number }>(genreSelectivityQuery(kind, genre))
    if (row!.count < SMALL_LIBRARY) return 'genre'
  }
  return sort === 'recent' ? 'large' : libraryShape(userId, kind, show)
}

/** Newest first, ties by id: the order of `recent`, by when each item entered the library. */
const byRecency = (name: string, at: string, id: string): Ordering => ({
  name,
  keys: [
    { expression: sql.raw(at), type: 'timestamptz', descending: true },
    { expression: sql.raw(id), type: 'uuid', descending: true },
  ],
})

const albumsRecent = byRecency('albums:recent', 'm.at', 'm.id')

export const albumOrderings: Record<LibrarySort, Ordering> = {
  recent: albumsRecent,
  title: {
    name: 'albums:title',
    keys: [
      { expression: sortKeys.title('a'), type: 'text' },
      { expression: sql.raw('a.id'), type: 'uuid' },
    ],
  },
  artist: {
    name: 'albums:artist',
    keys: [
      { expression: sortKeys.credit('a'), type: 'text' },
      { expression: sortKeys.title('a'), type: 'text' },
      { expression: sql.raw('a.id'), type: 'uuid' },
    ],
  },
  year: {
    name: 'albums:year',
    keys: [
      { expression: sql.raw('coalesce(a.year, 0)'), type: 'int', descending: true },
      { expression: sortKeys.title('a'), type: 'text' },
      { expression: sql.raw('a.id'), type: 'uuid' },
    ],
  },
}

/**
 * How the Library's All (`library-items.ts`) reuses the album query: `name` is the ordering
 * its cursors carry, and `unplayed` leaves out the albums the user played from (its
 * "Recently played" lists those first, from `collection_plays`).
 */
export type AlbumBranch = { name?: string; unplayed?: boolean }

/** Condition: the user never started playback from the album (expression). */
export function neverPlayed(type: 'album' | 'artist' | 'playlist' | 'liked', entity: string, userId: string): SQL {
  return sql`not exists (
    select 1 from collection_plays played
    where played.user_id = ${userId} and played.entity_type = ${type} and played.entity_id = ${sql.raw(entity)}
  )`
}

/**
 * The query behind `GET /library/albums`, returning `limit + 1` rows. Exported for EXPLAIN in tests.
 *
 * `recent` places an album at its newest collection file's `added_at` or its save's
 * `created_at`, whichever is later; each branch below keeps only the albums whose time it
 * holds (the collection on a tie), so every album appears once.
 */
export function libraryAlbumsQuery(userId: Members, query: LibraryListQuery, shape: LibraryShape, branch: AlbumBranch = {}): SQL {
  const ordering = { ...albumOrderings[query.sort], name: branch.name ?? albumOrderings[query.sort].name }
  const genre = hasGenre('a', query.genre)
  const limit = query.limit + 1
  if (query.sort === 'recent') {
    const unplayed = (album: string) => (branch.unplayed && userId ? neverPlayed('album', album, userId) : sql`true`)
    const counts = collectionCounts(userId, query.show)
    if (shape === 'genre' && query.genre) {
      return sql`
        with matched as materialized (
          select a.id from albums a where ${genre}
        ),
        dated as (
          select m.id,
            greatest(
              (select f.added_at from media_files f
              where f.album_id = m.id and ${collectionFile('f')} and ${counts}
              order by f.added_at desc, f.id desc limit 1),
              ${userId ? sql`(select s.created_at from likes s where s.user_id = ${userId} and s.entity_type = 'album' and s.entity_id = m.id)` : sql`null::timestamptz`}
            ) as at
          from matched m
        )
        select m.id, ${cursorKeys(ordering)}
        from dated m
        where m.at is not null and ${unplayed('m.id')} and ${after(ordering, query.cursor)}
        order by ${orderBy(ordering)} limit ${limit}`
    }
    const collection = byRecency(ordering.name, 'f.added_at', 'f.album_id')
    const saves = byRecency(ordering.name, 's.created_at', 's.entity_id')
    return sql`
      select m.id, ${cursorKeys(ordering)} from (
        (select f.album_id as id, f.added_at as at
        from media_files f join albums a on a.id = f.album_id
        where ${collectionFile('f')} and ${counts} and ${genre}
          and not exists (
            select 1 from media_files newer
            where newer.album_id = f.album_id and ${collectionFile('newer')} and (newer.added_at, newer.id) > (f.added_at, f.id)
          )
          ${userId ? sql`and not exists (
            select 1 from likes later
            where later.user_id = ${userId} and later.entity_type = 'album' and later.entity_id = f.album_id and later.created_at > f.added_at
          )` : sql``}
          and ${unplayed('f.album_id')}
          and ${after(collection, query.cursor)}
        order by ${orderBy(collection)} limit ${limit})
        ${withSaves(userId, (user) => sql`
        (select s.entity_id, s.created_at
        from likes s join albums a on a.id = s.entity_id
        where s.user_id = ${user} and s.entity_type = 'album' and ${genre}
          and not (${counts} and exists (
            select 1 from media_files later
            where later.album_id = s.entity_id and ${collectionFile('later')} and later.added_at >= s.created_at
          ))
          and ${unplayed('s.entity_id')}
          and ${after(saves, query.cursor)}
        order by ${orderBy(saves)} limit ${limit})`)}
      ) m
      order by ${orderBy(ordering)} limit ${limit}`
  }
  if (shape === 'genre' && query.genre) {
    return sql`
      with matched as materialized (
        select a.id from albums a where ${genre}
      )
      select a.id, ${cursorKeys(ordering)}
      from matched m join albums a on a.id = m.id
      where ${albumIsMember('a.id', userId, query.show)} and ${after(ordering, query.cursor)}
      order by ${orderBy(ordering)} limit ${limit}`
  }
  const member = shape === 'small' ? sql`a.id = any(array(${libraryAlbumIds(userId, query.show)}))` : albumIsMember('a.id', userId, query.show)
  return sql`
    select a.id, ${cursorKeys(ordering)}
    from albums a
    where ${member} and ${genre} and ${after(ordering, query.cursor)}
    order by ${orderBy(ordering)} limit ${limit}`
}

/** One page of the library's albums (with null, the server's albums). */
export async function listLibraryAlbums(userId: Members, query: LibraryListQuery): Promise<AlbumPage> {
  const shape = await libraryListShape(userId, 'albums', query.sort, query.genre, query.show)
  const rows = await db.execute<IdRow>(libraryAlbumsQuery(userId, query, shape))
  const ids = rows.slice(0, query.limit).map((row) => row.id)
  return toPage(albumOrderings[query.sort], rows, query.limit, await albumSummaries(ids))
}

/**
 * Newest first, then in file path order (the track order of every naming template), then
 * by id: songs that entered the library together, a saved album's or one scan's, come in
 * track order rather than in reverse id order.
 */
const byRecencyInTrackOrder = (name: string, at: string, path: string, id: string): Ordering => ({
  name,
  keys: [
    { expression: sql.raw(at), type: 'timestamptz', descending: true },
    { expression: sql.raw(path), type: 'text' },
    { expression: sql.raw(id), type: 'uuid', descending: true },
  ],
})

const tracksRecent = byRecencyInTrackOrder('tracks:recent', 'm.at', 'm.path', 'm.id')

const trackOrderings: Record<LibrarySort, Ordering> = {
  recent: tracksRecent,
  // Recordings carry no year: tracks follow their album in the album list's year order,
  // and its files in path order (the track order of every naming template).
  year: {
    name: 'tracks:year',
    keys: [
      ...albumOrderings.year.keys.slice(0, 2),
      { expression: sql.raw('a.id'), type: 'uuid' },
      { expression: sql.raw('f.rel_path'), type: 'text' },
      { expression: sql.raw('f.id'), type: 'uuid' },
    ],
  },
  title: {
    name: 'tracks:title',
    keys: [
      { expression: sortKeys.title('r'), type: 'text' },
      { expression: sortKeys.credit('r'), type: 'text' },
      { expression: sql.raw('r.id'), type: 'uuid' },
    ],
  },
  artist: {
    name: 'tracks:artist',
    keys: [
      { expression: sortKeys.credit('r'), type: 'text' },
      { expression: sortKeys.title('r'), type: 'text' },
      { expression: sql.raw('r.id'), type: 'uuid' },
    ],
  },
}

/** Condition: a present file of the recording (expression) is on an album with the genre; `true` without one. */
function recordingHasGenre(recording: string, genre: string | undefined): SQL {
  if (!genre) return sql`true`
  return sql`exists (
    select 1 from media_files g join albums ga on ga.id = g.album_id
    where g.recording_id = ${sql.raw(recording)} and (g.missing_since is null or g.remote) and ${hasGenre('ga', genre)}
  )`
}

/**
 * The query behind `GET /library/tracks`, returning `limit + 1` rows. Exported for EXPLAIN in tests.
 *
 * `recent` places a track at the latest of: its newest collection file's `added_at`, its
 * own save, and the save of an album holding a present file of it. Three branches, one
 * per way in, each keep the tracks whose time they hold (on a tie the collection, then
 * the track's own save), so every track appears once. A track is shown in the album of
 * the branch that placed it: the file's, the saved album, or (saved alone) the summary's choice.
 *
 * `year` places each library track by its newest present file (any source), so a saved
 * track whose file has not arrived yet has no album to sort by and waits for it.
 */
export function libraryTracksQuery(userId: Members, query: LibraryListQuery, shape: LibraryShape): SQL {
  const ordering = trackOrderings[query.sort]
  const limit = query.limit + 1
  const genreRecsCte = (genre: string) => sql`
    genre_albums as materialized (
      select a.id from albums a where ${hasGenre('a', genre)}
    ),
    genre_recs as materialized (
      select distinct g.recording_id as id
      from genre_albums ga
      join media_files g on g.album_id = ga.id
      where (g.missing_since is null or g.remote) and g.recording_id is not null
    )`
  if (query.sort === 'year') {
    if (shape === 'genre' && query.genre) {
      return sql`
        with genre_albums as materialized (
          select a.id from albums a where ${hasGenre('a', query.genre)}
        )
        select f.recording_id as id, f.album_id as "albumId", ${cursorKeys(ordering)}
        from genre_albums ga
        join albums a on a.id = ga.id
        join media_files f on f.album_id = a.id
        where (f.missing_since is null or f.remote) and f.recording_id is not null
          and not exists (
            select 1 from media_files newer
            where newer.recording_id = f.recording_id and (newer.missing_since is null or newer.remote) and (newer.added_at, newer.id) > (f.added_at, f.id)
          )
          and ${recordingIsMember('f.recording_id', userId, query.show)} and ${after(ordering, query.cursor)}
        order by ${orderBy(ordering)} limit ${limit}`
    }
    const member = shape === 'small' ? sql`f.recording_id = any(array(${libraryRecordingIds(userId, query.show)}))` : recordingIsMember('f.recording_id', userId, query.show)
    return sql`
      select f.recording_id as id, f.album_id as "albumId", ${cursorKeys(ordering)}
      from media_files f join albums a on a.id = f.album_id
      where (f.missing_since is null or f.remote) and f.recording_id is not null and ${hasGenre('a', query.genre)}
        and not exists (
          select 1 from media_files newer
          where newer.recording_id = f.recording_id and (newer.missing_since is null or newer.remote) and (newer.added_at, newer.id) > (f.added_at, f.id)
        )
        and ${member} and ${after(ordering, query.cursor)}
      order by ${orderBy(ordering)} limit ${limit}`
  }
  if (query.sort === 'recent' && shape === 'genre' && query.genre) {
    if (!userId) {
      return sql`
        with ${genreRecsCte(query.genre)}
        select m.id, m."albumId", ${cursorKeys(ordering)}
        from genre_recs gr
        cross join lateral (
          select f.recording_id as id, f.album_id as "albumId", f.added_at as at, f.rel_path as path
          from media_files f
          where f.recording_id = gr.id and ${collectionFile('f')}
          order by f.added_at desc, f.id desc limit 1
        ) m
        where ${after(ordering, query.cursor)}
        order by ${orderBy(ordering)} limit ${limit}`
    }
    const counts = collectionCounts(userId, query.show)
    return sql`
      with ${genreRecsCte(query.genre)}
      select m.id, m."albumId", ${cursorKeys(ordering)}
      from genre_recs gr
      cross join lateral (
        select id, "albumId", at, path from (
          (select f.recording_id as id, f.album_id as "albumId", f.added_at as at, f.rel_path as path, 3 as priority
          from media_files f
          where f.recording_id = gr.id and ${collectionFile('f')} and ${counts}
          order by f.added_at desc, f.id desc limit 1)
          union all
          (select s.entity_id, null::uuid, s.created_at, ''::text, 2
          from likes s
          where s.user_id = ${userId} and s.entity_type = 'recording' and s.entity_id = gr.id)
          union all
          (select gr.id, s.entity_id, s.created_at, min(f.rel_path), 1
          from media_files f
          join likes s on s.user_id = ${userId} and s.entity_type = 'album' and s.entity_id = f.album_id
          where f.recording_id = gr.id and (f.missing_since is null or f.remote)
          group by s.entity_id, s.created_at
          order by s.created_at desc, s.entity_id desc limit 1)
        ) ways
        order by at desc, priority desc limit 1
      ) m
      where ${after(ordering, query.cursor)}
      order by ${orderBy(ordering)} limit ${limit}`
  }
  if (query.sort === 'recent' && !userId) return collectionTracksByRecency(query)
  if (query.sort === 'recent' && userId) {
    const counts = collectionCounts(userId, query.show)
    const collection = byRecencyInTrackOrder(ordering.name, 'f.added_at', 'f.rel_path', 'f.recording_id')
    // A song saved on its own has no place on an album: it sorts before any path.
    const ownSaves = byRecencyInTrackOrder(ordering.name, 's.created_at', "(''::text)", 's.entity_id')
    const albumSaves = byRecencyInTrackOrder(ordering.name, 's.created_at', 'p.path', 'p.recording_id')
    /** Condition: the user saved an album holding a present file of the recording, later than (or at) `than`. */
    const albumSavedAfter = (recording: string, than: string, orEqual: boolean) => sql`exists (
      select 1 from media_files held join likes album_save
        on album_save.user_id = ${userId} and album_save.entity_type = 'album' and album_save.entity_id = held.album_id
      where held.recording_id = ${sql.raw(recording)} and (held.missing_since is null or held.remote)
        and album_save.created_at ${sql.raw(orEqual ? '>=' : '>')} ${sql.raw(than)}
    )`
    return sql`
      select m.id, m."albumId", ${cursorKeys(ordering)} from (
        (select f.recording_id as id, f.album_id as "albumId", f.added_at as at, f.rel_path as path
        from media_files f
        where ${collectionFile('f')} and ${counts} and f.recording_id is not null
          and not exists (
            select 1 from media_files newer
            where newer.recording_id = f.recording_id and ${collectionFile('newer')} and (newer.added_at, newer.id) > (f.added_at, f.id)
          )
          and not exists (
            select 1 from likes later
            where later.user_id = ${userId} and later.entity_type = 'recording' and later.entity_id = f.recording_id and later.created_at > f.added_at
          )
          and not ${albumSavedAfter('f.recording_id', 'f.added_at', false)}
          and ${recordingHasGenre('f.recording_id', query.genre)}
          and ${after(collection, query.cursor)}
        order by ${orderBy(collection)} limit ${limit})
        union all
        (select s.entity_id, null::uuid, s.created_at, ''::text
        from likes s join recordings r on r.id = s.entity_id
        where s.user_id = ${userId} and s.entity_type = 'recording' and ${leadingBound(ownSaves, query.cursor)}
          and not (${counts} and exists (
            select 1 from media_files later
            where later.recording_id = s.entity_id and ${collectionFile('later')} and later.added_at >= s.created_at
          ))
          and not ${albumSavedAfter('s.entity_id', 's.created_at', false)}
          and ${recordingHasGenre('s.entity_id', query.genre)}
          and ${after(ownSaves, query.cursor)}
        -- Omitting the constant ''::text keeps the sort on likes_user_recent so Postgres stops at limit.
        order by s.created_at desc, s.entity_id desc limit ${limit})
        union all
        (select p.recording_id, s.entity_id, s.created_at, p.path
        -- Lateral, so each save is walked newest first and its files are found by album, never by scanning all files.
        from likes s cross join lateral (
          select file.recording_id, min(file.rel_path) as path from media_files file
          where file.album_id = s.entity_id and (file.missing_since is null or file.remote) and file.recording_id is not null
          group by file.recording_id
        ) p
        where s.user_id = ${userId} and s.entity_type = 'album' and ${leadingBound(albumSaves, query.cursor)}
          -- A recording on several saved albums is placed by the latest save.
          and not exists (
            select 1 from media_files held join likes album_save
              on album_save.user_id = ${userId} and album_save.entity_type = 'album' and album_save.entity_id = held.album_id
            where held.recording_id = p.recording_id and (held.missing_since is null or held.remote)
              and (album_save.created_at, album_save.entity_id) > (s.created_at, s.entity_id)
          )
          and not (${counts} and exists (
            select 1 from media_files later
            where later.recording_id = p.recording_id and ${collectionFile('later')} and later.added_at >= s.created_at
          ))
          and not exists (
            select 1 from likes own
            where own.user_id = ${userId} and own.entity_type = 'recording' and own.entity_id = p.recording_id and own.created_at >= s.created_at
          )
          and ${recordingHasGenre('p.recording_id', query.genre)}
          and ${after(albumSaves, query.cursor)}
        order by ${orderBy(albumSaves)} limit ${limit})
      ) m
      order by ${orderBy(ordering)} limit ${limit}`
  }
  if (shape === 'genre' && query.genre) {
    return sql`
      with ${genreRecsCte(query.genre)}
      select r.id, null::uuid as "albumId", ${cursorKeys(ordering)}
      from genre_recs gr
      join recordings r on r.id = gr.id
      where ${recordingIsMember('r.id', userId, query.show)} and ${after(ordering, query.cursor)}
      order by ${orderBy(ordering)} limit ${limit}`
  }
  const member = shape === 'small' ? sql`r.id = any(array(${libraryRecordingIds(userId, query.show)}))` : recordingIsMember('r.id', userId, query.show)
  return sql`
    select r.id, null::uuid as "albumId", ${cursorKeys(ordering)}
    from recordings r
    where ${member} and ${recordingHasGenre('r.id', query.genre)} and ${after(ordering, query.cursor)}
    order by ${orderBy(ordering)} limit ${limit}`
}

/**
 * The server's songs by `recent`: the collection branch of `libraryTracksQuery` alone, each
 * song at its newest collection file.
 */
function collectionTracksByRecency(query: LibraryListQuery): SQL {
  const ordering = trackOrderings.recent
  const collection = byRecencyInTrackOrder(ordering.name, 'f.added_at', 'f.rel_path', 'f.recording_id')
  return sql`
    select f.recording_id as id, f.album_id as "albumId", ${cursorKeys(collection)}
    from media_files f
    where ${collectionFile('f')} and f.recording_id is not null
      and not exists (
        select 1 from media_files newer
        where newer.recording_id = f.recording_id and ${collectionFile('newer')} and (newer.added_at, newer.id) > (f.added_at, f.id)
      )
      and ${recordingHasGenre('f.recording_id', query.genre)}
      and ${after(collection, query.cursor)}
    order by ${orderBy(collection)} limit ${query.limit + 1}`
}

/**
 * One page of the library's tracks (with null, the server's songs), summarized for the
 * viewer. Sorted by `recent` or `year`, each track is shown in the album that placed it
 * (see `libraryTracksQuery`); otherwise the summary builder picks the album.
 */
export async function listLibraryTracks(userId: Members, query: LibraryListQuery, viewerId?: string): Promise<TrackPage> {
  const viewer = viewerId ?? userId
  if (!viewer) throw new Error('The server\'s songs are summarized for a viewer')
  const ordering = trackOrderings[query.sort]
  const shape = await libraryListShape(userId, 'tracks', query.sort, query.genre, query.show)
  const rows = await db.execute<IdRow & { albumId: string | null }>(libraryTracksQuery(userId, query, shape))
  const refs = rows.slice(0, query.limit).map((row) => ({ id: row.id, albumId: row.albumId }))
  return toPage(ordering, rows, query.limit, await trackSummaries(viewer, refs))
}

/**
 * Ids of the artists in the library (duplicates possible): the user's hearted artists, and
 * those credited on a collection album when the collection counts. For a `small` library,
 * read as a set rather than probed per artist (`artistIsMember`).
 */
export function libraryArtistIds(userId: Members, show?: LibraryShow): SQL {
  return sql`
    select aa.artist_id from album_artists aa where aa.album_id = any(array(${collectionAlbumIds(userId, show)}))
    ${withSaves(userId, (user) => sql`select own.entity_id from likes own where own.user_id = ${user} and own.entity_type = 'artist'`)}`
}

const artistOrdering: Ordering = {
  name: 'artists:name',
  keys: [
    { expression: sortKeys.name('ar'), type: 'text' },
    { expression: sql.raw('ar.id'), type: 'uuid' },
  ],
}

/** The query behind `GET /library/artists`, returning `limit + 1` rows. Exported for EXPLAIN in tests. */
export function libraryArtistsQuery(userId: Members, query: PageQuery & { show?: LibraryShow }, shape: LibraryShape): SQL {
  const member = shape === 'small' ? sql`ar.id = any(array(${libraryArtistIds(userId, query.show)}))` : artistIsMember('ar.id', userId, query.show)
  return sql`
    select ar.id, ${cursorKeys(artistOrdering)}
    from artists ar
    where ${member}
      and ${after(artistOrdering, query.cursor)}
    order by ${orderBy(artistOrdering)} limit ${query.limit + 1}`
}

/**
 * One page of the library's artists, by name ignoring a leading article: the artists the
 * user hearted, and those credited on the server's albums when the collection counts (with
 * null, the artists of the server's albums alone), summarized for the viewer. The list has
 * this one order and no genre filter. Saving an album or liking a song does not add its
 * artists, and artists only featured on a track are never library artists.
 */
export async function listLibraryArtists(userId: Members, query: PageQuery & { show?: LibraryShow }, viewerId: string | null = userId): Promise<ArtistPage> {
  const rows = await db.execute<IdRow>(libraryArtistsQuery(userId, query, await libraryShape(userId, 'albums', query.show)))
  return toPage(artistOrdering, rows, query.limit, await artistSummaries(rows.slice(0, query.limit).map((row) => row.id), viewerId))
}

// Spellings of one genre that differ only in case are counted together; the key is the
// lowercased name and the shown name the most common spelling.
const genreOrdering: Ordering = { name: 'genres:name', keys: [{ expression: sql.raw('g.key'), type: 'text' }] }

/** The query behind `GET /library/genres`, returning `limit + 1` rows. Exported for EXPLAIN in tests. */
export function libraryGenresQuery(userId: Members, query: PageQuery, shape: LibraryShape): SQL {
  // Every library album is read either way, so a large library is joined as a set.
  const member = shape === 'small' ? sql`a.id = any(array(${libraryAlbumIds(userId)}))` : sql`a.id in (${libraryAlbumIds(userId)})`
  return sql`
    select g.name, g."albumCount", ${cursorKeys(genreOrdering)}
    from (
      select lower(genre) as key, mode() within group (order by genre) as name, count(distinct a.id)::int as "albumCount"
      from albums a cross join unnest(a.genres) as genre
      where ${member}
      group by lower(genre)
    ) g
    where ${after(genreOrdering, query.cursor)}
    order by ${orderBy(genreOrdering)} limit ${query.limit + 1}`
}

/** One page of the genres of library albums (with null, the server's) with how many of those albums carry each. */
export async function listLibraryGenres(userId: Members, query: PageQuery): Promise<GenrePage> {
  const rows = await db.execute<GenreSummary & { cursorKeys: string[] }>(libraryGenresQuery(userId, query, await libraryShape(userId, 'albums')))
  return toPage(genreOrdering, rows, query.limit, rows.map((row) => ({ name: row.name, albumCount: row.albumCount })))
}
