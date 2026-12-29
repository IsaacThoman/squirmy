import { z } from 'zod'
import {
  MixSeed,
  type AlbumDisc, type HomeSection, type LibraryQuery, type MixDetail, type TrackSummary,
} from '@squirmy/contracts'
import { ARTIST_SECTION_PREVIEW, PLAYLIST_NAME_MAX_LENGTH } from '@squirmy/contracts/runtime'
import { ApiError, type ApiClient, type CallOptions } from '../api/unvalidated.js'
import { collectionArt, searchResults } from './helpers.js'
import type { PlexApi } from './plex-api.js'
import { genresOf, liked, plexDate, plexMetadata, ratingKey, type PlexItem } from './plex-metadata.js'
import { optional, plexPages } from './plex-pages.js'
import { plexPlaylists } from './plex-playlists.js'
import type { ExternalBackend, ExternalOptions } from './types.js'

const kinds = { artist: 8, album: 9, track: 10 }
const sequence = z.object({ seed: MixSeed, name: z.string(), ids: z.array(z.uuid()), generatedAt: z.string() })
const played = { 'viewCount>': 1, sort: 'lastViewedAt:desc' }
const favorites = { 'userRating>': 8, sort: 'lastRatedAt:desc' }
const raw = (row: PlexItem) => row
const lossless = 'flac,alac,wav,aiff,pcm'
const hiRes = (item: PlexItem) => item.Media?.some(media => media.Part?.some(part =>
  part.Stream?.some(s => s.streamType === 2 && ((s.bitDepth ?? 0) > 16 || (s.samplingRate ?? 0) > 48_000))))

function order({ sort, genre }: Partial<LibraryQuery>, kind: keyof typeof kinds) {
  const field = sort === 'artist' ? 'artist.titleSort:asc,titleSort:asc'
    : sort === 'title' ? 'titleSort:asc'
      : sort === 'year' ? 'album.year:desc,titleSort:asc' : 'addedAt:desc'
  return { sort: field, 'album.genre': genre, type: kinds[kind] }
}

function discsOf(tracks: TrackSummary[]) {
  const discs = new Map<number, AlbumDisc>()
  for (const track of tracks) {
    const disc = track.disc ?? 1
    if (!discs.has(disc)) discs.set(disc, { disc, title: null, tracks: [] })
    discs.get(disc)!.tracks.push(track)
  }
  for (const disc of discs.values()) disc.tracks.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity))
  return [...discs.values()].sort((a, b) => a.disc - b.disc)
}

export function createPlexCatalog(options: ExternalOptions, api: PlexApi): Pick<ExternalBackend, 'catalog' | 'userdata' | 'search' | 'radio' | 'libraryAlbums' | 'removePlaylistItems'> {
  const { id, remote, account } = options
  const { call } = api
  const pages = plexPages(api)
  const { metadata } = pages
  const meta = plexMetadata(options)
  const { artist, album, track } = meta
  const { playlists, operations, createPlaylist, removePlaylistItems } = plexPlaylists(options, api, pages, meta)
  const section = '/library/sections/' + encodeURIComponent(account.libraryId ?? '')
  const all = section + '/all'
  const path = (localId: string) => '/library/metadata/' + encodeURIComponent(remote(localId))
  const albums: ApiClient['catalog']['albums'] = (query = {}) => pages.page(all, order(query, 'album'), album, query)
  const tracks: ApiClient['catalog']['tracks'] = (query = {}) => pages.page(all, order(query, 'track'), track, query)
  const artists: ApiClient['catalog']['artists'] = (query = {}) => pages.page(all, order(query, 'artist'), artist, query)
  const libraryAlbums: NonNullable<ExternalBackend['libraryAlbums']> = async ({ sort = 'played', ...query } = {}) => {
    if (sort !== 'played') return albums({ ...query, sort })
    return pages.page(all, { type: kinds.album, 'album.genre': query.genre, sort: 'lastViewedAt:desc,addedAt:desc' },
      row => ({ ...album(row), playedAt: row.lastViewedAt ? plexDate(row.lastViewedAt) : null }), query)
  }

  const library: ApiClient['search']['library'] = async ({ q, type, limit = 10, offset = 0, genre, liked: stars, decade, quality }, opts) => {
    const query = { limit, cursor: String(offset) }
    const match = {
      'album.genre': genre, 'userRating>': stars ? 8 : undefined,
      'album.year': decade ? Array.from({ length: 10 }, (_, n) => decade + n).join(',') : undefined,
    }
    // Group the alternative artist-credit match so filters still apply to both
    // branches. The section endpoint keeps independent offsets for each kind.
    const filter = { ...match, push: 1, title: q, or: 1, 'artist.title': q, pop: 1, sort: 'titleSort:asc' }
    const want = (kind: string) => !type || type === kind
    async function songMatches() {
      const filters = { type: kinds.track, ...filter, audioCodec: quality ? lossless : undefined }
      if (quality !== 'hi-res') return (await pages.page(all, filters, track, query, opts)).items
      // Section rows only expose codecs. Page in lossless candidates and check
      // their audio streams before counting matches toward the search offset.
      const matches: TrackSummary[] = []
      let cursor: string | undefined
      do {
        const result = await pages.page(all, filters, ratingKey, { cursor, limit: 80 }, opts)
        const rows = await metadata(result.items, opts)
        const hi = new Map(rows.filter(hiRes).map(row => [ratingKey(row), row]))
        for (const key of result.items) if (hi.has(key)) matches.push(track(hi.get(key)!))
        cursor = result.nextCursor ?? undefined
      } while (cursor && matches.length < offset + limit)
      return matches.slice(offset, offset + limit)
    }
    const [people, releases, songs, lists] = await Promise.all([
      want('artist') ? pages.page(all, { type: kinds.artist, ...match, title: q, sort: 'titleSort:asc' }, artist, query, opts) : undefined,
      want('album') ? pages.page(all, { type: kinds.album, ...filter }, album, query, opts) : undefined,
      want('track') ? songMatches() : undefined,
      want('playlist') && !genre && !stars && !decade && !quality ? playlists(query, q, opts) : undefined,
    ])
    return searchResults(q, { artists: people?.items ?? [], albums: releases?.items ?? [], tracks: songs ?? [], playlists: lists?.items ?? [] })
  }

  const history: ApiClient['userdata']['history'] = async query => {
    const result = await pages.page(all, { type: kinds.track, ...played }, raw, query)
    return { ...result, items: result.items.flatMap(row => row.lastViewedAt ? [{ playedAt: plexDate(row.lastViewedAt), track: track(row) }] : []) }
  }

  const home: ApiClient['catalog']['home'] = async () => {
    const [recent, listened, popular, favoriteAlbums, lists] = await Promise.all([
      albums({ limit: 20 }),
      pages.page(all, { type: kinds.track, ...played }, raw, { limit: 40 }),
      pages.page(all, { type: kinds.track, ...played, sort: 'viewCount:desc' }, track, { limit: 24 }),
      pages.page(all, { type: kinds.album, ...favorites }, album, { limit: 16 }),
      playlists({ limit: 12 }),
    ])
    const sections: HomeSection[] = []
    const ids = [...new Set(listened.items.flatMap(row => row.parentRatingKey || []))].slice(0, 8)
    if (ids.length) {
      const byId = new Map((await metadata(ids)).map(row => [ratingKey(row), row]))
      const items = ids.flatMap(key => byId.has(key) ? [{ kind: 'album' as const, album: album(byId.get(key)!) }] : [])
      if (items.length) sections.push({ kind: 'items', id: 'jump-back-in', title: 'Jump back in', items })
    }
    if (recent.items.length) sections.push({ kind: 'albums', id: 'recently-added', title: 'New on this server', albums: recent.items })
    if (popular.items.length) sections.push({ kind: 'tracks', id: 'most-played', title: 'Most played', tracks: popular.items })
    if (favoriteAlbums.items.length) sections.push({ kind: 'albums', id: 'favorites', title: 'Favorite albums', albums: favoriteAlbums.items })
    if (lists.items.length) sections.push({ kind: 'playlists', id: 'playlists', title: 'Your playlists', playlists: lists.items })
    if (!sections.length) {
      const songs = await tracks({ limit: 24 })
      if (songs.items.length) sections.push({ kind: 'tracks', id: 'recent-tracks', title: 'Recently added songs', tracks: songs.items })
    }
    return { sections }
  }

  async function related(localId: string, opts?: CallOptions) {
    const response = await call(path(localId) + '/similar', { count: 20 }, opts)
    return (response.Metadata ?? []).filter(row => !row.librarySectionID || row.librarySectionID === account.libraryId)
  }
  const artistAlbums = (artistId: string) => ({ type: kinds.album, 'artist.id': remote(artistId), sort: 'year:desc,titleSort:asc' })
  const artistDetails: ApiClient['catalog']['artist'] = async (artistId, _, opts) => {
    const [row, releases, songs, similar] = await Promise.all([
      pages.item(path(artistId), 'artist', opts),
      pages.page(all, artistAlbums(artistId), album, { limit: ARTIST_SECTION_PREVIEW }, opts),
      pages.page(all, { type: kinds.track, 'artist.id': remote(artistId), sort: 'viewCount:desc,userRating:desc' }, track, { limit: 20 }, opts),
      related(artistId, opts).catch(optional),
    ])
    return {
      ...artist(row), liked: liked(row), sortName: row.titleSort || null, bio: row.summary || null, bioUrl: null, disambiguation: null,
      genres: genresOf(row), topTracks: songs.items, similar: similar.filter(item => item.type === 'artist').map(artist),
      sections: releases.total ? [{ key: 'album', title: 'Albums', total: releases.total, items: releases.items }] : [],
      releaseCount: releases.total, ownedReleaseCount: releases.total,
    }
  }

  const albumDetails: ApiClient['catalog']['album'] = async (albumId, _, opts) => {
    const [row, children] = await Promise.all([
      pages.item(path(albumId), 'album', opts),
      pages.all(path(albumId) + '/children', {}, opts),
    ])
    const mapped = album(row)
    if (!mapped.artwork) mapped.artwork = meta.cover(children.find(song => song.parentThumb)?.parentThumb) ?? meta.cover(children.find(song => song.thumb)?.thumb)
    const songs = children.filter(song => song.type === 'track').map(song => track(song, mapped))
    const lead = mapped.artists[0]
    const more = lead ? await pages.page(all, { ...artistAlbums(lead.id), 'album.id!': ratingKey(row) }, album, { limit: 12 }, opts) : null
    const owned = songs.filter(song => song.availability !== 'none').length
    return {
      ...mapped, releaseDate: row.originallyAvailableAt || null, genres: genresOf(row), description: row.summary || null,
      label: row.studio || null, durationMs: songs.reduce((sum, song) => sum + song.durationMs, 0), discs: discsOf(songs),
      trackCount: songs.length, ownedTrackCount: owned, availability: !owned ? 'none' : owned === songs.length ? 'full' : 'partial',
      liked: liked(row), wanted: false, library: 'collection', versions: [], ownedVersions: [], versionId: null,
      moreBy: lead && more?.items.length ? { artist: lead, albums: more.items } : null,
    }
  }

  const trackSummaries: ApiClient['catalog']['trackSummaries'] = async ({ tracks: requested }) => {
    const keys = requested.flatMap(({ id }) => {
      try {
        return [remote(id)]
      } catch (error) {
        if (error instanceof ApiError && error.code === 'unknown_id') return []
        throw error
      }
    })
    const mapped = new Map<string, TrackSummary>()
    for (const row of await metadata(keys)) {
      if (row.type === 'track') mapped.set(ratingKey(row), track(row))
    }
    const tracks = keys.flatMap(key => mapped.get(key) ?? [])
    return { tracks, requestedIds: tracks.map(t => t.id) }
  }

  async function rate(localId: string, value: number) {
    await call('/:/rate', { identifier: 'com.plexapp.plugins.library', key: remote(localId), rating: value ? value * 2 : -1 }, { method: 'PUT' })
    return { ok: true as const }
  }

  const likes = (async (type: string, query = {}, opts?: CallOptions) => {
    if (type === 'album') return pages.page(all, { type: kinds.album, ...favorites }, album, query, opts)
    if (type === 'artist') return pages.page(all, { type: kinds.artist, ...favorites }, artist, query, opts)
    if (type === 'track') return pages.page(all, { type: kinds.track, ...favorites }, track, query, opts)
    return { items: [], nextCursor: null }
  }) as ApiClient['userdata']['likes']

  function mixDetail(mixId: string, data: z.infer<typeof sequence>, tracks: TrackSummary[]): MixDetail {
    return {
      id: mixId, name: data.name, description: 'Similar songs from Plex', seed: data.seed, generatedAt: data.generatedAt,
      artworks: collectionArt(tracks), trackCount: tracks.length, durationMs: tracks.reduce((sum, t) => sum + t.durationMs, 0),
      liked: false, custom: false, tracks,
    }
  }
  const saved = (mixId: string) => sequence.parse(JSON.parse(remote(mixId)))
  async function mix(seed: MixSeed) {
    const row = await pages.item(path(seed.id), seed.type)
    const songs = new Map<string, TrackSummary>()
    const add = (items: PlexItem[]) => {
      for (const item of items) {
        if (item.type !== 'track' || (item.librarySectionID && item.librarySectionID !== account.libraryId)) continue
        const song = track(item)
        if (song.availability !== 'none') songs.set(song.id, song)
      }
    }
    if (seed.type === 'track') {
      add([row])
      const nearest = await call(path(seed.id) + '/nearest', { limit: 50 }).then(r => r.Metadata ?? []).catch(optional)
      add(nearest)
    }
    // Plex can disable sonic analysis. Use related artists, then tracks from
    // the seed's genres or artist when the library has no sonic neighbours.
    if (songs.size < 20) {
      const artistKey = seed.type === 'artist' ? ratingKey(row) : seed.type === 'album' ? row.parentRatingKey : row.grandparentRatingKey
      if (artistKey) {
        const similar = await related(id('artist', artistKey)).catch(optional)
        const keys = similar.filter(item => item.type === 'artist').map(ratingKey)
        if (keys.length) add((await pages.page(all, { type: kinds.track, 'artist.id': keys.join(','), sort: 'random' }, raw)).items)
      }
      const albumRow = seed.type === 'track' && row.parentRatingKey && !genresOf(row).length ? (await metadata([row.parentRatingKey]))[0] : row
      const genre = albumRow && genresOf(albumRow)[0]
      if (genre && songs.size < 50) add((await pages.page(all, { type: kinds.track, 'album.genre': genre, sort: 'random' }, raw)).items)
      if (artistKey && songs.size < 50) add((await pages.page(all, { type: kinds.track, 'artist.id': artistKey, sort: 'random' }, raw)).items)
    }
    if (songs.size <= Number(seed.type === 'track')) throw new ApiError(409, 'not_playable', 'Plex couldn’t find similar songs.')
    const tracks = [...songs.values()].slice(0, 50)
    const data = { seed, name: 'Similar to ' + row.title, ids: tracks.map(t => t.id), generatedAt: new Date().toISOString() }
    return mixDetail(id('mix', JSON.stringify(data)), data, tracks)
  }

  return {
    libraryAlbums, removePlaylistItems,
    catalog: {
      home, albums, artists, tracks, artist: artistDetails, album: albumDetails, trackSummaries,
      track: async (trackId, _query, opts) => track(await pages.item(path(trackId), 'track', opts)),
      artistReleases: (artistId, query) => pages.page(all, artistAlbums(artistId), album, query),
      genres: query => pages.page(section + '/genre', { type: kinds.album }, row => ({ name: row.title || '', albumCount: row.leafCount ?? 0 }), query),
      genreRecommendations: async ({ genre }) => ({ albums: (await pages.page(all, {
        type: kinds.album, genre, unwatched: 1, sort: 'random',
      }, album, { limit: 12 })).items }),
    },
    userdata: {
      ...operations, likes, history, rate: (_, id, value) => rate(id, value), like: (_, id) => rate(id, 5),
      unlike: async (_, id) => ({ ...await rate(id, 0), savedAt: null }),
    },
    search: { library, find: async (query, opts) => ({ library: await library(query, opts), catalog: null, catalogStatus: 'ready' }) },
    radio: {
      trackMix: id => mix({ type: 'track', id }), albumMix: id => mix({ type: 'album', id }), artistMix: id => mix({ type: 'artist', id }),
      async mix(mixId) {
        const data = saved(mixId)
        const { tracks } = await trackSummaries({ tracks: data.ids.map(id => ({ id })) })
        return mixDetail(mixId, data, tracks)
      },
      async snapshotMix(mixId, body = {}) {
        const { name, ids } = saved(mixId)
        return createPlaylist({ name: body.name ?? name.slice(0, PLAYLIST_NAME_MAX_LENGTH) }, ids)
      },
    },
  }
}
