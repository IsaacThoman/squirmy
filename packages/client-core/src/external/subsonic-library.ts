import type { LibraryItemsQuery, LibraryQuery } from '@squirmy/contracts'
import { z } from 'zod'
import { ApiError } from '../api/unvalidated.js'
import { pageOf } from './helpers.js'
import { optional, read, type SubsonicApi } from './subsonic-api.js'
import { albumSchema, artistSchema, list, songSchema, type Metadata, type Song } from './subsonic-metadata.js'

const albums = z.object({ album: list(albumSchema) })
const songs = z.object({ song: list(songSchema) })
const artistIndex = z.object({ index: list(z.object({ artist: list(artistSchema) })) })
type Album = z.output<typeof albumSchema>
type Query = Partial<LibraryQuery>

// Reserve one record for lookahead within the protocol's 500-item limit.
const maxSize = 500
const pageSize = (query: Query) => Math.max(1, Math.min(maxSize - 1, query.limit ?? 50))
function page<T>(items: T[], offset: number, limit: number) {
  return { items: items.slice(0, limit), nextCursor: items.length > limit ? String(offset + limit) : null }
}

function songOrder(sort: LibraryQuery['sort']) {
  const compare = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare
  return (a: Song, b: Song) => {
    if (sort === 'recent') return (b.created ?? '').localeCompare(a.created ?? '')
    if (sort === 'year') return (b.year ?? 0) - (a.year ?? 0)
    const title = compare(a.sortName || a.title, b.sortName || b.title)
    const artist = compare(a.displayArtist || a.artist || '', b.displayArtist || b.artist || '')
    return sort === 'title' ? title || artist : artist || title
  }
}

export function subsonicLibrary({ call, folder }: SubsonicApi, meta: Metadata) {
  async function rows(type: string, offset: number, size: number, genre?: string) {
    const data = await call('getAlbumList2', {
      type, size, offset, ...folder, genre, ...(type === 'byYear' && { fromYear: 9999, toYear: 1 }),
    })
    return read(albums, data.albumList2 ?? {}).album
  }
  async function albumPage(type: string, query: Query = {}) {
    const offset = Number(query.cursor) || 0
    const limit = pageSize(query)
    return page(await rows(type, offset, limit + 1, query.genre), offset, limit)
  }

  // "recent" is only albums with a play; "byYear" similarly omits undated albums.
  // After that prefix continue with the rest in server order. Keep IDs for servers
  // which omit played/year, but never fetch every album just to show the first page.
  function ordered(first: 'recent' | 'byYear', rest: 'newest' | 'alphabeticalByName') {
    const seen = new Set<string>()
    return async (query: Query) => {
      const { cursor } = query
      const limit = pageSize(query)
      const items: Album[] = []
      const tail = /^rest:(\d+):(\d+)$/.exec(cursor ?? '')
      let offset = tail ? Number(tail[1]) : 0
      let count = tail ? Number(tail[2]) : Number(cursor) || 0
      if (!tail) {
        const prefix = await albumPage(first, query).catch(error => {
          if (error instanceof ApiError && (error.status === 400 || error.status === 404)) return optional(error)
          throw error
        })
        if (!prefix) return albumPage(rest, query)
        if (!cursor) seen.clear()
        for (const album of prefix.items) {
          seen.add(album.id)
          items.push(album)
        }
        if (prefix.nextCursor) return prefix
        count += items.length
        // A fully dated or fully played library needs no second pass.
        if (count >= limit && !(await rows(rest, count, 1)).length) return { items, nextCursor: null }
      }
      let size = limit + 1
      let skipped = 0
      for (;;) {
        const batch = await rows(rest, offset, size)
        for (const album of batch) {
          // A cursor can survive the process which produced it.
          const skip = seen.has(album.id) || (seen.size < count && (first === 'recent' ? album.played : album.year))
          if (skip) {
            // Guard against a broken server returning the same page at every offset.
            if (++skipped > count) return { items, nextCursor: null }
          } else {
            if (items.length === limit) return { items, nextCursor: 'rest:' + offset + ':' + count }
            items.push(album)
          }
          offset++
        }
        if (batch.length < size) return { items, nextCursor: null }
        size = Math.min(maxSize, size * 2)
      }
    }
  }
  const played = ordered('recent', 'newest')
  const years = ordered('byYear', 'alphabeticalByName')

  async function artistList() {
    const result = await call('getArtists', folder)
    return read(artistIndex, result.artists ?? {}).index.flatMap(entry => entry.artist)
  }
  let artists: ReturnType<typeof artistList> | undefined
  async function tracks(query: Query = {}) {
    const { cursor, genre, sort } = query
    const offset = Number(cursor) || 0
    const limit = pageSize(query)
    const options = { songOffset: offset, songCount: limit + 1, artistCount: 0, albumCount: 0, ...folder }
    const data = genre ? (await call('getSongsByGenre', { genre, offset, count: limit + 1, ...folder })).songsByGenre
      : (await call('search3', { query: '', ...options }).catch((error: unknown) => {
        // Some classic servers reject an empty query and require a quoted empty string.
        if (!(error instanceof ApiError) || error.status !== 400) throw error
        return call('search3', { query: '""', ...options })
      })).searchResult3
    const result = read(songs, data ?? {}).song
    // search3 has no sort parameter. Sorting separate pages independently breaks
    // ordering and shuffle, so only sort here when we actually have every song.
    if (sort && !offset && result.length <= limit) result.sort(songOrder(sort))
    const part = page(result, offset, limit)
    return { ...part, items: part.items.map(value => meta.track(value)) }
  }

  return {
    albumPage,
    async libraryAlbums({ cursor, limit, genre }: Partial<LibraryItemsQuery> = {}) {
      const result = genre ? await albumPage('byGenre', { cursor, limit, genre }) : await played({ cursor, limit })
      return {
        ...result, items: result.items.map(value => {
          const time = Date.parse(value.played ?? '')
          return { ...meta.album(value), playedAt: Number.isFinite(time) ? new Date(time).toISOString() : null }
        }),
      }
    },
    async albums(query: Query = {}) {
      const sort = { recent: 'newest', title: 'alphabeticalByName', artist: 'alphabeticalByArtist' }
      const result = query.genre ? await albumPage('byGenre', query)
        : query.sort === 'year' ? await years(query) : await albumPage(sort[query.sort ?? 'recent'], query)
      return { ...result, items: result.items.map(meta.album) }
    },
    async artists(query: Query = {}) {
      if (!artists || !query.cursor) artists = artistList()
      const result = pageOf(await artists, query)
      return { ...result, items: result.items.map(meta.artist) }
    },
    forgetArtists() { artists = undefined },
    tracks,
  }
}
