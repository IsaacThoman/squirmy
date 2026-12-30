/**
 * The Library's All (`GET /library/items`): the user's library albums and artists, the
 * playlists they can see and Liked Songs, in one keyset-paginated list.
 *
 * Every kind is its own branch, ordered by the same keys and cut to `limit + 1` after the
 * cursor; the branches are merged and cut again, so a page reads about `limit` rows per
 * kind whatever the library's size. Albums reuse the album list's queries (library.ts);
 * artists walk the same indexes; playlists and Liked Songs are few and are listed whole.
 *
 * `played` (the default) lists what the user started playback from, newest first
 * (`collection_plays`, written by the sessions module), then everything else in the
 * `recent` order. An item's `recent` time is when it entered the library: an album's is
 * its save or, when the collection counts for the user, its newest collection file (library.ts), an artist's the later of its
 * own save and (when the collection counts) its collection albums' newest file, a playlist's its creation, Liked Songs' the latest
 * liked song. Under `played` a played item's second key is `-infinity` and a never-played
 * item's first, so the cursor says which part of the list it is in.
 *
 * Pinned items (`library_pins`, written by the userdata module) head the first page, most
 * recently pinned first, and every page leaves them out of the list after them. Each branch
 * reads as many rows more as the user has pins, so a page still fills once they are left out.
 */
import { playlistVisibleTo } from '../userdata/playlist-access.js'
import { LIKED_SONGS_ID, type LibraryItem, type LibraryItemPage, LibraryItemsSort, type LibraryItemListQuery, type LibraryShow } from '@squirmy/contracts'
import { sql, type SQL } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { sortKey } from '../../lib/text.js'
import { mixOwnedByUser, mixSummaries, savedMixCollectionRows } from '../radio/index.js'
import { playlistSummaries } from '../userdata/playlists.js'
import { collectionCounts, collectionFile } from './availability.js'
import { albumIsMember, artistIsMember, hasGenre, libraryAlbumsQuery, libraryArtistIds, libraryShape, neverPlayed, type LibraryShape } from './library.js'
import { after, cursorKeys, decode, encode, leadingBound, orderBy, toPage, type Ordering, type SortKey } from './pagination.js'
import { isoTime, sortKeys, uuidArray } from './sql.js'
import { albumSummaries, artistSummaries } from './summaries.js'

/** Liked Songs has no row of its own; this id stands for it in the list, in `collection_plays` and in `library_pins`. */
export { LIKED_SONGS_ID }

type Kind = LibraryItem['kind']
type ItemsQuery = LibraryItemListQuery & { kind?: Exclude<Kind, 'liked'> }

/** The Playlists filter includes Liked Songs, even with no songs saved. */
function inCategory(kind: ItemsQuery['kind'], item: Kind) {
  return !kind || item === kind || (kind === 'playlist' && item === 'liked')
}
type KeyShape = Omit<SortKey, 'expression'>

/** Each order's name (carried by its cursors) and key types; each branch gives its own expressions. */
const orders: Record<LibraryItemsSort, { name: string; keys: KeyShape[] }> = {
  played: {
    name: 'items:played',
    keys: [{ type: 'timestamptz', descending: true }, { type: 'timestamptz', descending: true }, { type: 'uuid', descending: true }],
  },
  recent: { name: 'items:recent', keys: [{ type: 'timestamptz', descending: true }, { type: 'uuid', descending: true }] },
  title: { name: 'items:title', keys: [{ type: 'text' }, { type: 'uuid' }] },
  artist: { name: 'items:artist', keys: [{ type: 'text' }, { type: 'text' }, { type: 'uuid' }] },
  year: { name: 'items:year', keys: [{ type: 'int', descending: true }, { type: 'text' }, { type: 'uuid' }] },
}

function ordering(sort: LibraryItemsSort, expressions: (string | SQL)[]): Ordering {
  const { name, keys } = orders[sort]
  return { name, keys: keys.map((key, index) => ({ ...key, expression: asSql(expressions[index] ?? 'null') })) }
}

const asSql = (expression: string | SQL) => (typeof expression === 'string' ? sql.raw(expression) : expression)

/** The merged list's order, over the typed key columns of `typed`. */
const mergedOrdering = (sort: LibraryItemsSort) => ordering(sort, orders[sort].keys.map((_, index) => `u.k${index + 1}`))

/**
 * A branch as typed key columns `k1..kn` beside `kind` and `id`, from a query that returns
 * `id` and `cursorKeys` (and `kind` when `kind` is not given). `prefix` keys come first,
 * for the never-played part of `played`, which is listed in the `recent` order.
 */
function typed(branch: SQL, types: KeyShape[], options: { kind?: Kind; prefix?: string[] } = {}): SQL {
  const prefix = options.prefix ?? []
  const columns = types.map((key, index) => index < prefix.length
    ? sql.raw(`${prefix[index]}::${key.type} as k${index + 1}`)
    : sql.raw(`(b."cursorKeys"->>${index - prefix.length})::${key.type} as k${index + 1}`))
  const kind = options.kind ? sql`${options.kind}::text` : sql`b.kind`
  return sql`select ${kind} as kind, b.id, ${sql.join(columns, sql`, `)} from (${branch}) b`
}

/** Condition: the user may see the playlist (expression). */
function playlistIsVisible(playlist: string, userId: string): SQL {
  return sql`exists (select 1 from playlists visible where visible.id = ${sql.raw(playlist)} and ${playlistVisibleTo(userId, 'visible')})`
}

function mixIsSaved(id: string, userId: string): SQL {
  const idSql = sql.raw(id)
  return sql`(
    exists (select 1 from custom_mixes cm where cm.id = ${idSql} and cm.user_id = ${userId})
    or (
      exists (
        select 1 from likes saved where saved.user_id = ${userId} and saved.entity_type = 'mix' and saved.entity_id = ${idSql}
      ) and ${mixOwnedByUser(idSql, userId)}
    )
  )`
}

/** Artists by name (`title`), as creators (`artist`, ahead of their albums) or without a year (`year`). */
function artistsByName(userId: string, sort: 'title' | 'artist' | 'year', cursor: string | undefined, limit: number, shape: LibraryShape, show?: LibraryShow): SQL {
  const name = sortKeys.name('ar')
  const member = shape === 'small' ? sql`ar.id = any(array(${libraryArtistIds(userId, show)}))` : artistIsMember('ar.id', userId, show)
  let order = ordering(sort, sort === 'title' ? [name, 'ar.id'] : [name, "''::text", 'ar.id'])
  if (sort === 'year') {
    // Every artist's year is 0, so the branch is in name order: after an album with a year
    // every artist follows, after an item of year 0 only those past it by name.
    order = { name: orders.year.name, keys: [{ expression: name, type: 'text' }, { expression: sql.raw('ar.id'), type: 'uuid' }] }
    if (cursor) {
      const [year, title, id] = decode(ordering('year', []), cursor)
      cursor = Number(year) > 0 ? undefined : encode(order, [title!, id!])
    }
  }
  const branch = sql`
    select ar.id, ${cursorKeys(order)} from artists ar
    where ${member} and ${leadingBound(order, cursor)} and ${after(order, cursor)}
    order by ${orderBy(order)} limit ${limit}`
  return typed(branch, orders[sort].keys, { kind: 'artist', prefix: sort === 'year' ? ['0'] : [] })
}

/**
 * Artists by when they entered the library, newest first: the later of their own save (the
 * heart) and, when the collection counts for the user, the newest collection file on an
 * album crediting them. A saved album does not bring its artists in, so its time is not
 * theirs. One walk per way in, each keeping the artists whose time it holds (the collection
 * on a tie), so every artist appears once. `unplayed` leaves out the artists the user
 * played from.
 */
function artistsByRecency(userId: string, cursor: string | undefined, limit: number, unplayed: boolean, show?: LibraryShow): SQL {
  const played = (artist: string) => (unplayed ? neverPlayed('artist', artist, userId) : sql`true`)
  const files = ordering('recent', ['f.added_at', 'credit.artist_id'])
  const ownSaves = ordering('recent', ['s.created_at', 's.entity_id'])
  const counts = collectionCounts(userId, show)
  /** Condition: a collection file on an album crediting the artist, added at or after `than`. */
  const fileSince = (artist: string, than: string) => sql`(${counts} and exists (
    select 1 from album_artists other join media_files newer on newer.album_id = other.album_id
    where other.artist_id = ${sql.raw(artist)} and ${collectionFile('newer')} and newer.added_at >= ${sql.raw(than)}
  ))`
  const ownSavedAfter = (artist: string, than: string) => sql`exists (
    select 1 from likes own where own.user_id = ${userId} and own.entity_type = 'artist' and own.entity_id = ${sql.raw(artist)} and own.created_at > ${sql.raw(than)}
  )`
  const branch = sql`
    (select credit.artist_id as id, ${cursorKeys(files)}
    from media_files f join album_artists credit on credit.album_id = f.album_id
    where ${collectionFile('f')} and ${counts} and ${leadingBound(files, cursor)}
      -- The artist's newest collection file, by the same tie-break as the album list.
      and not exists (
        select 1 from album_artists other join media_files newer on newer.album_id = other.album_id
        where other.artist_id = credit.artist_id and ${collectionFile('newer')} and (newer.added_at, newer.id) > (f.added_at, f.id)
      )
      and not ${ownSavedAfter('credit.artist_id', 'f.added_at')}
      and ${played('credit.artist_id')}
      and ${after(files, cursor)}
    order by ${orderBy(files)} limit ${limit})
    union all
    (select s.entity_id, ${cursorKeys(ownSaves)}
    from likes s
    where s.user_id = ${userId} and s.entity_type = 'artist' and ${leadingBound(ownSaves, cursor)}
      and not ${fileSince('s.entity_id', 's.created_at')}
      and ${played('s.entity_id')}
      and ${after(ownSaves, cursor)}
    order by ${orderBy(ownSaves)} limit ${limit})`
  return branch
}

type Collection = { kind: 'playlist' | 'liked' | 'mix'; id: string; title: string; creator: string; at: string | null }

/** The playlists the user can see, their saved mixes and Liked Songs, with what each order needs. */
async function collections(userId: string, includeCreator = true, kind?: ItemsQuery['kind']): Promise<Collection[]> {
  if (kind === 'album' || kind === 'artist') return []
  const [playlists, liked, savedMixes] = await Promise.all([
    kind === 'mix' ? [] : db.execute<{ id: string; name: string; owner: string; at: string }>(sql`
      select p.id, p.name, coalesce(u.display_name, u.username) as owner, ${isoTime('p.created_at')} as at
      from playlists p join users u on u.id = p.owner_id
      where ${playlistVisibleTo(userId)}`),
    kind === 'mix' ? [] : db.execute<{ owner: string; at: string | null }>(sql`
      select coalesce(u.display_name, u.username) as owner, (
        select (s.created_at)::text from likes s where s.user_id = u.id and s.entity_type = 'recording' order by s.created_at desc limit 1
      ) as at
      from users u where u.id = ${userId}`),
    kind === 'playlist' ? [] : savedMixCollectionRows(userId, { includeDescription: includeCreator }),
  ])
  return [
    ...liked.map(row => ({ kind: 'liked' as const, id: LIKED_SONGS_ID, title: 'Liked Songs', creator: row.owner, at: row.at })),
    ...playlists.map((row) => ({ kind: 'playlist' as const, id: row.id, title: row.name, creator: row.owner, at: row.at })),
    ...savedMixes.map((row) => ({ kind: 'mix' as const, id: row.id, title: row.name, creator: row.description, at: row.savedAt })),
  ]
}

/** The playlists and Liked Songs as a branch in `sort`'s keys (`recent` keys for the never-played part of `played`). */
function collectionsBranch(userId: string, list: Collection[], sort: LibraryItemsSort, cursor: string | undefined, limit: number): SQL {
  const keys: Record<Exclude<LibraryItemsSort, 'played'>, string[]> = {
    recent: ['v.at', 'v.id'],
    title: ['v.title', 'v.id'],
    artist: ['v.creator', 'v.title', 'v.id'],
    // Cast, as a bare 0 in `order by` would name a column.
    year: ['0::int', 'v.title', 'v.id'],
  }
  const listed = sort === 'played' ? 'recent' : sort
  const order = ordering(listed, keys[listed])
  const rows = sql.join(list.map((item) =>
    sql`(${item.kind}::text, ${item.id}::uuid, ${sortKey(item.title)}::text, ${sortKey(item.creator)}::text, ${item.at ?? '-infinity'}::timestamptz)`), sql`, `)
  const branch = sql`
    select v.kind, v.id, ${cursorKeys(order)} from (values ${rows}) v(kind, id, title, creator, at)
    where ${sort === 'played' ? sql`not exists (
      select 1 from collection_plays played where played.user_id = ${userId} and played.entity_type = v.kind and played.entity_id = v.id
    )` : sql`true`}
      and ${after(order, cursor)}
    order by ${orderBy(order)} limit ${limit}`
  return typed(branch, orders[sort].keys, { prefix: sort === 'played' ? ["'-infinity'"] : [] })
}

/**
 * Condition: the row `alias` (with `entity_type` and `entity_id`, as in `collection_plays` and
 * `library_pins`) names an item the list holds: a library album or artist, a playlist the user
 * can see, a mix they saved, or Liked Songs. Under a genre, only a library album of that genre.
 */
export function listsEntry(alias: string, userId: string, genre?: string, show?: LibraryShow): SQL {
  const type = sql.raw(`${alias}.entity_type`)
  const id = `${alias}.entity_id`
  return genre
    ? sql`${type} = 'album' and ${albumIsMember(id, userId, show)}
      and exists (select 1 from albums a where a.id = ${sql.raw(id)} and ${hasGenre('a', genre)})`
    : sql`case ${type}
        when 'album' then ${albumIsMember(id, userId, show)}
        when 'artist' then ${artistIsMember(id, userId, show)}
        when 'playlist' then ${playlistIsVisible(id, userId)}
        when 'mix' then ${mixIsSaved(id, userId)}
        else ${type} = 'liked'
      end`
}

/** What the user played from and is still in their library (or a playlist they can see), newest first. */
function playedBranch(userId: string, { cursor, genre, kind, show }: ItemsQuery, limit: number): SQL {
  const order = ordering('played', ['p.played_at', "'-infinity'::timestamptz", 'p.entity_id'])
  const category = kind === 'playlist' ? sql`and p.entity_type in ('playlist', 'liked')` : kind ? sql`and p.entity_type = ${kind}` : sql``
  return typed(sql`
    select p.entity_type as kind, p.entity_id as id, ${cursorKeys(order)} from collection_plays p
    where p.user_id = ${userId} ${category}
      and ${leadingBound(order, cursor)} and ${listsEntry('p', userId, genre, show)} and ${after(order, cursor)}
    order by ${orderBy(order)} limit ${limit}`, orders.played.keys)
}

type Pin = { kind: Kind; id: string; shows: boolean }

/** The user's pins, most recently pinned first; `shows` when the list holds the item (`listsEntry`). */
async function pins(userId: string, genre: string | undefined, show?: LibraryShow): Promise<Pin[]> {
  return db.execute<Pin>(sql`
    select pin.entity_type as kind, pin.entity_id as id, ${listsEntry('pin', userId, genre, show)} as shows
    from library_pins pin where pin.user_id = ${userId}
    order by pin.pinned_at desc, pin.entity_id desc`)
}

/**
 * The query behind `GET /library/items`, returning `kind`, `id` and `cursorKeys` for `limit + 1`
 * rows, the user's pins left out. `pinCount` is how many pins they have: each branch reads that
 * many rows more, since that many of its rows may be left out. Exported for EXPLAIN in tests.
 */
export async function libraryItemsQuery(userId: string, query: LibraryItemListQuery, pinCount = 0): Promise<SQL> {
  const needsShape = query.sort !== 'played' && query.sort !== 'recent'
  const [list, shape] = await Promise.all([
    query.genre ? [] : collections(userId, query.sort === 'artist'),
    needsShape ? libraryShape(userId, 'albums', query.show) : 'large' as LibraryShape,
  ])
  return itemsQuery(userId, query, pinCount, list, shape)
}

function itemsQuery(userId: string, query: ItemsQuery, pinCount: number, list: Collection[], shape: LibraryShape): SQL {
  const { sort, genre, kind, show } = query
  const albums = inCategory(kind, 'album')
  const artists = !genre && inCategory(kind, 'artist')
  const other = list.length > 0
  const limit = query.limit + 1 + pinCount
  const albumLimit = query.limit + pinCount
  const branches: SQL[] = []
  if (sort === 'played') {
    const values = query.cursor ? decode(ordering('played', []), query.cursor) : undefined
    const neverPart = values?.[0] === '-infinity'
    if (!neverPart) branches.push(playedBranch(userId, query, limit))
    // The never-played part is the `recent` order; a cursor inside it carries on there.
    const cursor = neverPart ? encode(ordering('recent', []), [values![1]!, values![2]!]) : undefined
    const recent = orders.recent.name
    if (albums) branches.push(typed(libraryAlbumsQuery(userId, { sort: 'recent', limit: albumLimit, cursor, genre, show }, 'large', { name: recent, unplayed: true }),
      orders.played.keys, { kind: 'album', prefix: ["'-infinity'"] }))
    if (artists) branches.push(typed(artistsByRecency(userId, cursor, limit, true, show), orders.played.keys, { kind: 'artist', prefix: ["'-infinity'"] }))
    if (other) branches.push(collectionsBranch(userId, list, 'played', cursor, limit))
  } else if (sort === 'recent') {
    if (albums) branches.push(typed(libraryAlbumsQuery(userId, { sort, limit: albumLimit, cursor: query.cursor, genre, show }, 'large', { name: orders.recent.name }),
      orders.recent.keys, { kind: 'album' }))
    if (artists) branches.push(typed(artistsByRecency(userId, query.cursor, limit, false, show), orders.recent.keys, { kind: 'artist' }))
    if (other) branches.push(collectionsBranch(userId, list, sort, query.cursor, limit))
  } else {
    if (albums) branches.push(typed(libraryAlbumsQuery(userId, { sort, limit: albumLimit, cursor: query.cursor, genre, show }, shape, { name: orders[sort].name }),
      orders[sort].keys, { kind: 'album' }))
    if (artists) branches.push(artistsByName(userId, sort, query.cursor, limit, shape, show))
    if (other) branches.push(collectionsBranch(userId, list, sort, query.cursor, limit))
  }
  const merged = mergedOrdering(sort)
  const unpinned = pinCount === 0 ? sql`true` : sql`not exists (
    select 1 from library_pins pin where pin.user_id = ${userId} and pin.entity_type = u.kind and pin.entity_id = u.id
  )`
  return sql`
    select u.kind, u.id, ${cursorKeys(merged)}
    from (${sql.join(branches.map((branch) => sql`(${branch})`), sql` union all `)}) u
    where ${unpinned}
    order by ${orderBy(merged)} limit ${query.limit + 1}`
}

/**
 * The Library's All orders without hydrating their items.
 *
 * Computes membership and sort keys once in a single query and sorts the materialized
 * item set five ways, avoiding five separate passes over `media_files` and `albums`.
 */
export async function libraryItemOrders(userId: string) {
  const [countsRow, list] = await Promise.all([
    db.execute<{ counts: boolean }>(sql`select ${collectionCounts(userId)} as counts`),
    collections(userId),
  ])
  const counts = Boolean(countsRow[0]?.counts)
  const collectionRows = sql.join(list.map((item) =>
    sql`(${item.kind}::text, ${item.id}::uuid, ${sortKey(item.title)}::text, ${sortKey(item.creator)}::text, ${item.at ?? '-infinity'}::timestamptz)`), sql`, `)
  const colAlbumsCte = counts
    ? sql`col_albums as materialized (
        select distinct on (f.album_id) f.album_id as id, f.added_at as at
        from media_files f
        where f.album_id is not null and ${collectionFile('f')}
        order by f.album_id desc, f.added_at desc
      ),`
    : sql``
  const memberAlbumsBody = counts
    ? sql`select id, at from col_albums
        union all
        select s.entity_id as id, s.created_at as at from likes s
        where s.user_id = ${userId} and s.entity_type = 'album'`
    : sql`select s.entity_id as id, s.created_at as at from likes s
        where s.user_id = ${userId} and s.entity_type = 'album'`
  const memberArtistsBody = counts
    ? sql`select aa.artist_id as id, max(ca.at) as at
        from col_albums ca join album_artists aa on aa.album_id = ca.id
        group by aa.artist_id
        union all
        select s.entity_id as id, s.created_at as at from likes s
        where s.user_id = ${userId} and s.entity_type = 'artist'`
    : sql`select s.entity_id as id, s.created_at as at from likes s
        where s.user_id = ${userId} and s.entity_type = 'artist'`
  const [row] = await db.execute<{
    played: string[]
    recent: string[]
    title: string[]
    artist: string[]
    year: string[]
    playedAt: Record<string, string>
    pins: string[]
  }>(sql`
    with
      ${colAlbumsCte}
      member_albums as (
        select id, max(at) as at from (${memberAlbumsBody}) m group by id
      ),
      member_artists as (
        select id, max(at) as at from (${memberArtistsBody}) m group by id
      ),
      items as materialized (
        select 'album'::text as kind, a.id, m.at as recent_at,
          ${sortKeys.title('a')} as k_title, ${sortKeys.credit('a')} as k_artist,
          ${sortKeys.title('a')} as k_artist_sub, coalesce(a.year, 0) as k_year
        from member_albums m join albums a on a.id = m.id and a.merged_into_id is null
        union all
        select 'artist'::text, ar.id, m.at,
          ${sortKeys.name('ar')}, ${sortKeys.name('ar')}, ''::text, 0
        from member_artists m join artists ar on ar.id = m.id and ar.merged_into_id is null
        union all
        select v.kind, v.id, v.at, v.title, v.creator, v.title, 0
        from (values ${collectionRows}) v(kind, id, title, creator, at)
      ),
      item_plays as materialized (
        select i.kind, i.id, p.played_at,
          case when i.kind = 'mix' then ${mixIsSaved('i.id', userId)} else true end as listed
        from items i join collection_plays p on p.user_id = ${userId} and p.entity_type = i.kind and p.entity_id = i.id
      ),
      unpinned as materialized (
        select i.id,
          coalesce(p.played_at, '-infinity'::timestamptz) as played_at,
          case when p.played_at is not null then '-infinity'::timestamptz else i.recent_at end as played_recent_at,
          coalesce(p.listed, true) as shows_in_played,
          i.recent_at, i.k_title, i.k_artist, i.k_artist_sub, i.k_year
        from items i
        left join item_plays p on p.kind = i.kind and p.id = i.id
        left join library_pins pin on pin.user_id = ${userId} and pin.entity_type = i.kind and pin.entity_id = i.id
        where pin.entity_id is null
      )
    select
      array(select id from unpinned where shows_in_played order by played_at desc, played_recent_at desc, id desc) as played,
      array(select id from unpinned order by recent_at desc, id desc) as recent,
      array(select id from unpinned order by k_title asc, id asc) as title,
      array(select id from unpinned order by k_artist asc, k_artist_sub asc, id asc) as artist,
      array(select id from unpinned order by k_year desc, k_title asc, id asc) as year,
      coalesce((
        select json_object_agg(p.id, ${isoTime('p.played_at')} order by p.id) from item_plays p where p.listed
      ), '{}'::json) as "playedAt",
      array(
        select pin.entity_id from library_pins pin
        where pin.user_id = ${userId} and exists (select 1 from items i where i.kind = pin.entity_type and i.id = pin.entity_id)
          and case when pin.entity_type = 'mix' then ${mixIsSaved('pin.entity_id', userId)} else true end
        order by pin.pinned_at desc, pin.entity_id desc
      ) as pins`)
  return {
    pins: row!.pins,
    order: {
      played: row!.played,
      recent: row!.recent,
      title: row!.title,
      artist: row!.artist,
      year: row!.year,
    },
    playedAt: row!.playedAt,
  }
}

/** One page of the Library's All; the first starts with the pinned items. */
export async function listLibraryItems(userId: string, query: ItemsQuery): Promise<LibraryItemPage> {
  let pinned: Pin[]
  let rows: { kind: Kind; id: string; cursorKeys: string[] }[]
  const playedCursor = query.sort === 'played' && query.cursor ? decode(ordering('played', []), query.cursor) : undefined
  const canShortCircuitPlayed = query.sort === 'played' && playedCursor?.[0] !== '-infinity'
  if (canShortCircuitPlayed) {
    // Fast path for Recently played: when the indexed `collection_plays` branch alone fills the page,
    // skip `collections()`, unplayed album scans, and `artistsByRecency`.
    const playedLimit = query.limit + 1
    const [fetchedPins, playedRows] = await Promise.all([
      pins(userId, query.genre, query.show),
      db.execute<{ kind: Kind; id: string; cursorKeys: string[] }>(sql`
        select u.kind, u.id, ${cursorKeys(mergedOrdering('played'))}
        from (${playedBranch(userId, query, playedLimit + 50)}) u
        where not exists (
          select 1 from library_pins pin where pin.user_id = ${userId} and pin.entity_type = u.kind and pin.entity_id = u.id
        )
        order by ${orderBy(mergedOrdering('played'))} limit ${playedLimit}`),
    ])
    pinned = fetchedPins
    if (playedRows.length >= playedLimit) {
      rows = playedRows
    } else {
      const list = query.genre ? [] : await collections(userId, false, query.kind)
      if (query.kind === 'mix' && list.length === 0) return { items: [], nextCursor: null }
      rows = await db.execute<{ kind: Kind; id: string; cursorKeys: string[] }>(itemsQuery(userId, query, pinned.length, list, 'large'))
    }
  } else {
    const needsShape = query.sort !== 'played' && query.sort !== 'recent' && query.kind !== 'playlist' && query.kind !== 'mix'
    const [fetchedPins, list, shape] = await Promise.all([
      pins(userId, query.genre, query.show),
      query.genre ? [] : collections(userId, query.sort === 'artist', query.kind),
      needsShape ? libraryShape(userId, 'albums', query.show) : 'large' as LibraryShape,
    ])
    pinned = fetchedPins
    if (query.kind === 'mix' && list.length === 0) return { items: [], nextCursor: null }
    rows = await db.execute<{ kind: Kind; id: string; cursorKeys: string[] }>(itemsQuery(userId, query, pinned.length, list, shape))
  }
  const pinnedKeys = new Set(pinned.map((pin) => `${pin.kind}:${pin.id}`))
  const shown = [...(query.cursor ? [] : pinned.filter(pin => pin.shows && inCategory(query.kind, pin.kind))), ...rows.slice(0, query.limit)]
  const ids = (kind: Kind) => shown.filter((row) => row.kind === kind).map((row) => row.id)
  const [albums, artists, playlists, mixes, played] = await Promise.all([
    albumSummaries(ids('album')),
    artistSummaries(ids('artist'), userId),
    playlistSummaries(ids('playlist'), userId),
    mixSummaries(userId, ids('mix')),
    shown.length === 0 ? [] : db.execute<{ kind: Kind; id: string; at: string }>(sql`
      select entity_type as kind, entity_id as id, ${isoTime('played_at')} as at from collection_plays
      where user_id = ${userId} and entity_id = any(${uuidArray(shown.map((row) => row.id))})`),
  ])
  const byKind = {
    album: new Map(albums.map((album) => [album.id, album])),
    artist: new Map(artists.map((artist) => [artist.id, artist])),
    playlist: new Map(playlists.map((playlist) => [playlist.id, playlist])),
    mix: new Map(mixes.map((mix) => [mix.id, mix])),
  }
  const playedAt = new Map(played.map((row) => [`${row.kind}:${row.id}`, row.at]))
  const items = shown.flatMap((row): LibraryItem[] => {
    const key = `${row.kind}:${row.id}`
    const at = playedAt.get(key) ?? null
    const pin = pinnedKeys.has(key)
    switch (row.kind) {
      case 'liked': return [{ kind: 'liked', playedAt: at, pinned: pin }]
      case 'album': {
        const album = byKind.album.get(row.id)
        return album ? [{ kind: 'album', album, playedAt: at, pinned: pin }] : []
      }
      case 'artist': {
        const artist = byKind.artist.get(row.id)
        return artist ? [{ kind: 'artist', artist, playedAt: at, pinned: pin }] : []
      }
      case 'playlist': {
        const playlist = byKind.playlist.get(row.id)
        return playlist ? [{ kind: 'playlist', playlist, playedAt: at, pinned: pin }] : []
      }
      case 'mix': {
        const mix = byKind.mix.get(row.id)
        return mix ? [{ kind: 'mix', mix, playedAt: at, pinned: pin }] : []
      }
    }
  })
  // The pins are on top of the page's `limit`, which the cursor is cut at.
  return { items, nextCursor: toPage(mergedOrdering(query.sort), rows, query.limit, []).nextCursor }
}
