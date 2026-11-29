/**
 * search3 and search2 (sql.ts). A query goes to the search module's library search, so
 * Subsonic apps get the ranking and typo tolerance of Squirmy's own apps; it ranks every
 * track with a present file, and what it finds is kept to the user's library and the
 * server's collection here (the `server` reach), so a search finds all of the server's
 * music as Squirmy's own does, but not music only fetched for playing. An empty query (or `""`, which several clients send) returns
 * everything, which sync clients page through with the offsets: artists and albums in
 * name order, songs in id order straight off the present-file index.
 */
import { sql, type SQL } from 'drizzle-orm'
import { db } from '../../../database/client.js'
import { matchKey } from '../../../lib/text.js'
import { resolveSearchRecordings } from '../../acquisition/coverage.js'
import { after, cursorKeys, orderBy, toPage, type Ordering } from '../../catalog/pagination.js'
import { sortKeys, uuidArray } from '../../catalog/sql.js'
import type { StubIds } from '../../search/materialize.js'
import type { SearchKind, SearchResults } from '@squirmy/contracts'
import { catalogPage, tooShort } from '../../search/catalog.js'
import { onDemandPolicy } from '../on-demand.js'
import { searchLibrary } from '../../search/library.js'
import { albumAsChild, albums } from '../albums.js'
import { artistID3, artistRows, indexArtist } from '../artists.js'
import { rootParam } from '../folders.js'
import type { Context, Handler, Params, Payload } from '../protocol.js'
import { songs } from '../songs.js'
import { libraryAlbum, libraryFile, libraryRecording } from '../sql.js'

type Page = { count: number; offset: number }
type Kind = 'artist' | 'album' | 'song'

const page = (params: Params, kind: Kind): Page => ({
  count: params.int(`${kind}Count`, 20, { min: 0, max: 500 }),
  offset: params.int(`${kind}Offset`, 0, { min: 0 }),
})

/** Everything of a kind, as `from … where …`, and its order. The last key of each order is unique. */
function listing(kind: Kind, userId: string, rootId?: string): { source: SQL; id: SQL; ordering: Ordering } {
  switch (kind) {
    case 'artist':
      return {
        id: sql`ar.id`,
        source: sql`from artists ar where exists (select 1 from album_artists aa where aa.artist_id = ar.id and ${libraryAlbum('aa.album_id', userId, rootId)})`,
        ordering: { name: 'subsonic:artists', keys: [{ expression: sortKeys.name('ar'), type: 'text' }, { expression: sql.raw('ar.id'), type: 'uuid' }] },
      }
    case 'album':
      return {
        id: sql`a.id`,
        source: sql`from albums a where ${libraryAlbum('a.id', userId, rootId)}`,
        ordering: { name: 'subsonic:albums', keys: [{ expression: sortKeys.title('a'), type: 'text' }, { expression: sql.raw('a.id'), type: 'uuid' }] },
      }
    case 'song':
      return {
        id: sql`f.recording_id`,
        source: sql`from (
          select distinct present.recording_id from media_files present
          where present.recording_id is not null and ${libraryFile('present', userId, rootId)}
        ) f where true`,
        ordering: { name: 'subsonic:songs', keys: [{ expression: sql.raw('f.recording_id'), type: 'uuid' }] },
      }
  }
}

/** Of `ids`, in order, those in the user's library or the server's collection (and the root, when given). */
async function inLibrary(kind: Kind, ids: string[], userId: string, rootId?: string): Promise<string[]> {
  if (ids.length === 0) return []
  const rows = await db.execute<{ id: string }>(kind === 'artist'
    ? sql`select ar.id from artists ar where ar.id = any(${uuidArray(ids)})
        and exists (select 1 from album_artists aa where aa.artist_id = ar.id and ${libraryAlbum('aa.album_id', userId, rootId, 'server')})`
    : kind === 'album'
      ? sql`select t.id from albums t where t.id = any(${uuidArray(ids)}) and ${libraryAlbum('t.id', userId, rootId, 'server')}`
      : sql`select t.id from recordings t where t.id = any(${uuidArray(ids)}) and ${libraryRecording('t.id', userId, rootId, 'server')}`)
  const kept = new Set(rows.map((row) => row.id))
  return ids.filter((id) => kept.has(id))
}

/** One page of each kind for a query, from the search module's ranking. */
async function searchPages(userId: string, key: string, pages: Record<Kind, Page>, rootId?: string): Promise<Record<Kind, string[]>> {
  const limit = Math.max(...Object.values(pages).map(({ count, offset }) => (count === 0 ? 0 : offset + count)))
  if (limit === 0) return { artist: [], album: [], song: [] }
  const found = await searchLibrary(userId, key, limit, { scope: 'server' })
  const pick = async (kind: Kind, ids: string[]) => {
    const { count, offset } = pages[kind]
    if (count === 0) return []
    return (await inLibrary(kind, ids, userId, rootId)).slice(offset, offset + count)
  }
  const [artist, album, song] = await Promise.all([pick('artist', found.artists), pick('album', found.albums), pick('song', found.tracks)])
  return { artist, album, song }
}

/**
 * Where each user's last page of everything ended. Sync clients ask for offset 0, 500,
 * 1000… in turn; the page that starts where the last one ended continues from its last
 * key instead of counting past every earlier row, so deep pages cost what the first does.
 */
const continuations = new Map<string, { offset: number; cursor: string }>()

async function pageIds(userId: string, kind: Kind, { count, offset }: Page, rootId?: string): Promise<string[]> {
  if (count === 0) return []
  const { source, id, ordering } = listing(kind, userId, rootId)
  const slot = `${userId}|${kind}|${rootId ?? ''}`
  const continued = continuations.get(slot)
  const cursor = continued?.offset === offset ? continued.cursor : undefined
  const rows = await db.execute<{ id: string; cursorKeys: string[] }>(sql`
    select ${id} as id, ${cursorKeys(ordering)} ${source} and ${after(ordering, cursor)}
    order by ${orderBy(ordering)} ${cursor ? sql`` : sql`offset ${offset}`} limit ${count + 1}`)
  const next = toPage(ordering, rows, count, rows).nextCursor
  if (continuations.size > 1000) continuations.clear()
  if (next) continuations.set(slot, { offset: offset + count, cursor: next })
  else continuations.delete(slot)
  return rows.slice(0, count).map((row) => row.id)
}

async function everything(userId: string, pages: Record<Kind, Page>, rootId?: string): Promise<Record<Kind, string[]>> {
  const [artist, album, song] = await Promise.all([
    pageIds(userId, 'artist', pages.artist, rootId),
    pageIds(userId, 'album', pages.album, rootId),
    pageIds(userId, 'song', pages.song, rootId),
  ])
  return { artist, album, song }
}

type Results = { artists: Awaited<ReturnType<typeof artistRows>>; albums: Payload[]; songs: Payload[] }

/** The provider window matches native catalog search (50 results per page, offsets through 450).
 * Rank fixed pages so changing a client's page size or individual kind's offset cannot reorder them.
 * Read another provider page only when filtering or deduplication left a requested page short. */
async function searchOnDemand({ user, request }: Context, query: string, key: string, pages: Record<Kind, Page>): Promise<Results> {
  const wanted = (kind: Kind) => pages[kind].count ? pages[kind].offset + pages[kind].count : 0
  const types: SearchKind[] = []
  if (pages.artist.count) types.push('artist')
  if (pages.album.count) types.push('album')
  if (pages.song.count) types.push('track')
  if (!types.length) return { artists: [], albums: [], songs: [] }

  // The library search has bounded candidates of its own. Read the ids once so the
  // provider can deduplicate against local matches even when an early local hit is hidden.
  const localIds = key ? searchLibrary(user.id, key, Number.MAX_SAFE_INTEGER, { scope: 'server', types })
    : Promise.resolve({ artists: [], albums: [], tracks: [] })
  const local = localIds.then(async (found) => {
    const [artists, albums, tracks] = await Promise.all([
      inLibrary('artist', found.artists, user.id), inLibrary('album', found.albums, user.id), inLibrary('song', found.tracks, user.id),
    ])
    return { artists, albums, tracks }
  })
  const provider = async (offset: number, types: SearchKind[]) => {
    try {
      return await catalogPage(user.id, { q: query, limit: 50, offset, scope: 'server' }, { shown: local, types })
    } catch (err) {
      request.log.warn({ err }, 'Subsonic catalog search failed')
      return null
    }
  }
  const found: Results = { artists: [], albums: [], songs: [] }
  const append = async (ids: StubIds) => {
    async function add<T extends { id?: unknown }>(rows: T[], candidates: string[], kind: Kind, build: (batch: string[]) => Promise<T[]>) {
      const seen = new Set(rows.map((row) => row.id))
      for (let start = 0; start < candidates.length && rows.length < wanted(kind); start += 50) {
        for (const row of await build(candidates.slice(start, start + 50))) {
          if (!seen.has(row.id)) rows.push(row)
          seen.add(row.id)
        }
      }
    }
    await Promise.all([
      add(found.artists, ids.artists, 'artist', (batch) => artistRows(user.id, batch, undefined, 'server', true)),
      add(found.albums, ids.albums, 'album', (batch) => albums(user.id, batch, { reach: 'server', includeOnDemand: true })),
      add(found.songs, ids.tracks, 'song', (batch) => songs(user.id, batch.map((id) => ({ id })), true)),
    ])
  }
  const remoteIds = (result: SearchResults, kind: SearchKind, hits: { id: string }[]) => {
    const ids = new Set(hits.map(({ id }) => id))
    return (result.ranked ?? []).filter((item) => item.type === kind && ids.has(item.id)).map((item) => item.id)
  }
  const [, first] = await Promise.all([local.then(append), provider(0, types)])
  let current = first
  for (let offset = 50; current; offset += 50) {
    const { result, more } = current
    if (offset === 50 && found.songs.length < wanted('song')) {
      await resolveSearchRecordings(result.tracks.filter((track) => track.availability === 'none')
        .map((track) => ({ recordingId: track.id, albumId: track.album?.id ?? null })))
    }
    await append({
      artists: remoteIds(result, 'artist', result.artists),
      albums: remoteIds(result, 'album', result.albums),
      tracks: remoteIds(result, 'track', result.tracks),
    })
    const remaining = more.filter((kind) => {
      if (kind === 'artist') return found.artists.length < wanted('artist')
      if (kind === 'album') return found.albums.length < wanted('album')
      return found.songs.length < wanted('song')
    })
    if (!remaining.length || offset > 450) break
    current = await provider(offset, remaining)
  }
  const slice = <T>(kind: Kind, items: T[]) => items.slice(pages[kind].offset, wanted(kind))
  return { artists: slice('artist', found.artists), albums: slice('album', found.albums), songs: slice('song', found.songs) }
}

async function search(context: Context) {
  const { params, user } = context
  const query = (params.string('query') ?? '').trim().replace(/^"(.*)"$/, '$1').replace(/\*/g, ' ').trim()
  const key = matchKey(query)
  const rootId = await rootParam(params)
  const pages = { artist: page(params, 'artist'), album: page(params, 'album'), song: page(params, 'song') }
  if (!rootId && !tooShort(query, key) && query.length <= 200 && await onDemandPolicy(user)) {
    return searchOnDemand(context, query, key, pages)
  }
  const ids = key ? await searchPages(user.id, key, pages, rootId) : await everything(user.id, pages, rootId)
  const reach = key ? 'server' : 'library'
  const [artistList, albumList, songList] = await Promise.all([
    artistRows(user.id, ids.artist, rootId, reach),
    albums(user.id, ids.album, { rootId, reach }),
    songs(user.id, ids.song.map((id) => ({ id }))),
  ])
  return { artists: artistList, albums: albumList, songs: songList }
}

export const searchEndpoints: Record<string, Handler> = {
  search3: async (context): Promise<Payload> => {
    const found = await search(context)
    return { searchResult3: { artist: found.artists.map((row) => artistID3(row, context.baseUrl)), album: found.albums, song: found.songs } }
  },
  search2: async (context): Promise<Payload> => {
    const found = await search(context)
    return { searchResult2: { artist: found.artists.map((row) => indexArtist(row, context.baseUrl)), album: found.albums.map(albumAsChild), song: found.songs } }
  },
}
