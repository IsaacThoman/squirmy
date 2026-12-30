import type {
  AlbumDetail, AlbumSummary, ArtistSection, ArtistSummary,
  HomeSection, MixSummary, Page, PageQuery, TrackSummary,
} from '@squirmy/contracts'
import { ARTIST_SECTION_PREVIEW } from '@squirmy/contracts/runtime'
import { z } from 'zod'
import { ApiError, type ApiClient, type CallOptions } from '../api/unvalidated.js'
import { pageOf, searchResults } from './helpers.js'
import { optional, read, subsonicApi } from './subsonic-api.js'
import { subsonicLibrary } from './subsonic-library.js'
import { lyrics } from './subsonic-lyrics.js'
import {
  albumDetailParser, artistDetailParser, artistInfoParser, byKindParser,
  durationMs, genres, list, metadata, releaseDate, songListParser,
} from './subsonic-metadata.js'
import { reporter, streaming } from './subsonic-playback.js'
import { subsonicPlaylists } from './subsonic-playlists.js'
import { subsonicRadio } from './subsonic-radio.js'
import type { ExternalBackend, ExternalOptions } from './types.js'

export { loginSubsonic } from './subsonic-api.js'

type Likes = { artist: ArtistSummary; album: AlbumSummary; track: TrackSummary; mix: MixSummary }
type Favorites = { [K in keyof Likes]: (query: Partial<PageQuery>) => Page<Likes[K]> }
const byKind = byKindParser
const tracks = songListParser
const artistDetail = artistDetailParser
const artistInfo = artistInfoParser
const albumInfo = z.object({ notes: z.string().nullish() })
const genreList = z.object({ genre: list(z.object({ value: z.string(), albumCount: z.number().nullish() })) })
const sectionTitles = {
  album: 'Albums', ep: 'EPs', single: 'Singles', compilation: 'Compilations', live: 'Live albums', soundtrack: 'Soundtracks', other: 'Other releases',
}
function sections(albums: AlbumSummary[]): ArtistSection[] {
  const sorted = [...albums].sort((a, b) => (b.year ?? 0) - (a.year ?? 0))
  return (Object.keys(sectionTitles) as AlbumSummary['type'][]).flatMap(key => {
    const items = sorted.filter(album => album.type === key)
    return items.length ? [{ key, title: sectionTitles[key], items, total: items.length }] : []
  })
}

export function createSubsonic(options: ExternalOptions): ExternalBackend {
  const { remote, account } = options
  const api = subsonicApi(options)
  const { call, folder } = api
  const meta = metadata(options, api)
  const playlists = subsonicPlaylists(options, api, meta)
  const library = subsonicLibrary(api, meta)
  const { albumPage } = library
  async function getArtist(artistId: string, options?: CallOptions) {
    const data = await call('getArtist', { id: remote(artistId), ...folder }, options)
    return read(artistDetail, data.artist)
  }
  async function getAlbum(albumId: string, options?: CallOptions): Promise<AlbumDetail> {
    const params = { id: remote(albumId) }
    const [data, info] = await Promise.all([call('getAlbum', params, options), call('getAlbumInfo2', params, options).catch(optional)])
    const album = read(albumDetailParser, data.album)
    const summary = meta.album(album)
    summary.artwork ??= meta.art(album.discTitles.find(disc => disc.coverArt)?.coverArt ?? album.song.find(song => song.coverArt)?.coverArt)
    const labels = new Map(album.discTitles.map(value => [value.disc, value]))
    const discs = new Map<number, TrackSummary[]>()
    for (const song of album.song) {
      const number = song.discNumber || 1
      const songs = discs.get(number) ?? []
      const cover = labels.get(number)?.coverArt
      songs.push(meta.track(song, summary, meta.art(cover)))
      discs.set(number, songs)
    }
    return {
      ...summary, trackCount: album.song.length, ownedTrackCount: album.song.length,
      liked: !!album.starred, wanted: false, library: 'collection', genres: genres(album), releaseDate: releaseDate(album),
      description: albumInfo.safeParse(info?.albumInfo).data?.notes || null, label: album.recordLabels[0]?.name ?? null,
      durationMs: durationMs(album) || album.song.reduce((total, song) => total + durationMs(song), 0),
      discs: Array.from(discs, ([disc, tracks]) => ({ disc, title: labels.get(disc)?.title ?? null, tracks })),
      ownedVersions: [], versions: [], versionId: null, moreBy: null,
    }
  }

  const search: ApiClient['search']['library'] = async ({ q, type, limit = 10, offset = 0, scope, genre, liked, decade, quality }, options) => {
    const want = (name: string) => !type || type === name
    const [data, lists] = await Promise.all([
      want('artist') || want('album') || want('track') ? call('search3', {
        // A musicFolderId limits search3 to indexed files, even on a single-folder
        // server. The Search tab also wants matches available on demand.
        ...scope === 'server' ? {} : folder,
        query: q, artistCount: want('artist') ? limit : 0, albumCount: want('album') ? limit : 0,
        songCount: want('track') ? limit : 0, artistOffset: offset, albumOffset: offset, songOffset: offset,
      }, options) : undefined,
      want('playlist') ? playlists.all(options).catch(optional) : undefined,
    ])
    const result = read(byKind, data?.searchResult3 ?? {})
    const accept = (item: (typeof result.song | typeof result.album)[number]) =>
      (!liked || item.starred) && (!decade || item.year && item.year >= decade && item.year < decade + 10)
      && (!genre || genres(item).some(name => name.toLowerCase() === genre.toLowerCase()))
    return searchResults(q, {
      artists: result.artist.filter(a => !liked || a.starred).map(meta.artist),
      albums: result.album.filter(accept).map(meta.album),
      tracks: result.song.filter(item => accept(item) && (!quality || (quality === 'hi-res'
        ? (item.bitDepth ?? 0) > 16 || (item.samplingRate ?? 0) > 48000
        : ['flac', 'alac', 'wav', 'aiff'].includes(item.suffix ?? '')))).map(item => meta.track(item)),
      playlists: lists?.filter(p => p.name.toLowerCase().includes(q.trim().toLowerCase())).slice(offset, offset + limit),
    })
  }

  // getStarred2 always sends all three lists. Only create local IDs and populate
  // the song cache for the requested page, even with thousands of favorites.
  function project<S, T>(rows: S[], convert: (row: S) => T) {
    return (query: Partial<PageQuery>) => {
      const page = pageOf(rows, query)
      return { ...page, items: page.items.map(convert) }
    }
  }
  async function starred(opts?: CallOptions): Promise<Favorites> {
    const result = read(byKind, (await call('getStarred2', folder, opts)).starred2 ?? {})
    return {
      artist: project(result.artist, meta.artist), album: project(result.album, meta.album),
      track: project(result.song, song => meta.track(song)), mix: () => ({ items: [], nextCursor: null }),
    }
  }
  let stars: ReturnType<typeof starred> | undefined
  let loadingStars = false
  // A cancellable request can share pages with itself, never an unrelated library read.
  const requestStars = new WeakMap<NonNullable<CallOptions['signal']>, Promise<Favorites>>()
  const likes: ApiClient['userdata']['likes'] = async (type, query = {}, opts) => {
    if (type === 'mix') return { items: [], nextCursor: null }
    if (opts?.signal) {
      const pending = requestStars.get(opts.signal) ?? starred(opts)
      requestStars.set(opts.signal, pending)
      const favorites = await pending
      return favorites[type](query)
    }
    if (!stars || (!query.cursor && !loadingStars)) {
      loadingStars = true
      const pending = starred().finally(() => { if (stars === pending) loadingStars = false })
      stars = pending
    }
    const favorites = await stars
    return favorites[type](query)
  }
  async function setStar(type: string, localId: string, saved: boolean) {
    if (type === 'mix') throw new ApiError(400, 'unsupported', 'This server cannot save mixes.')
    const key = type === 'track' ? 'id' : type + 'Id'
    await call(saved ? 'star' : 'unstar', { [key]: remote(localId) })
    meta.forget(localId)
    stars = undefined
    library.forgetArtists()
  }

  const catalog: ExternalBackend['catalog'] = {
    async home() {
      const [latest, recent, frequent, lists, random] = await Promise.all([
        albumPage('newest', { limit: 16 }), albumPage('recent', { limit: 8 }).catch(optional),
        albumPage('frequent', { limit: 16 }).catch(optional), playlists.all().catch(optional),
        call('getRandomSongs', { size: 20, ...folder }).catch(optional),
      ])
      const sections: HomeSection[] = []
      if (recent?.items.length) sections.push({
        id: 'jump-back-in', title: 'Jump back in', kind: 'items', items: recent.items.map(value => ({ kind: 'album', album: meta.album(value) })),
      })
      if (latest.items.length) sections.push({ id: 'recently-added', kind: 'albums', title: 'Recently added', albums: latest.items.map(meta.album) })
      if (frequent?.items.length) sections.push({ id: 'frequent', kind: 'albums', title: 'Most played', albums: frequent.items.map(meta.album) })
      if (lists?.length) sections.push({ id: 'playlists', kind: 'playlists', title: 'Your playlists', playlists: lists.slice(0, 16) })
      const songsResult = tracks.safeParse(random?.randomSongs)
      const songs = songsResult.success ? songsResult.data.song : undefined
      if (songs?.length) sections.push({ id: 'random', kind: 'tracks', title: 'From your library', tracks: songs.map(s => meta.track(s)) })
      return { sections }
    },
    albums: library.albums, artists: library.artists, tracks: library.tracks,
    async genres(query) {
      const data = await call('getGenres', folder)
      return pageOf(read(genreList, data.genres ?? {}).genre.map(g => ({ name: g.value, albumCount: g.albumCount ?? 0 })), query)
    },
    async artist(artistId, _query, opts) {
      const id = remote(artistId)
      const artist = getArtist(artistId, opts)
      const [value, extra, top] = await Promise.all([
        artist, call('getArtistInfo2', { id, count: 12, includeNotPresent: false }, opts).catch(optional),
        artist.then(value => meta.artistSongs(value, 12, opts)),
      ])
      const infoResult = artistInfo.safeParse(extra?.artistInfo2)
      const info = infoResult.success ? infoResult.data : undefined
      const releases = sections(value.album.map(meta.album))
      return {
        ...meta.artist(value), sortName: value.sortName ?? null, disambiguation: null, liked: !!value.starred,
        bio: info?.biography || null, bioUrl: null, similar: info?.similarArtist.filter(x => x.id !== '-1').map(meta.artist) ?? [],
        genres: [...new Set(value.album.flatMap(genres))], releaseCount: value.album.length, ownedReleaseCount: value.album.length,
        topTracks: top.map(song => meta.track(song)),
        sections: releases.map(part => ({ ...part, items: part.items.slice(0, ARTIST_SECTION_PREVIEW) })),
      }
    },
    async artistReleases(artistId, query) {
      const value = await getArtist(artistId)
      return pageOf(sections(value.album.map(meta.album)).find(part => part.key === query.section)?.items ?? [], query)
    },
    album: (id, _query, opts) => getAlbum(id, opts),
    track: async (id, _query, opts) => meta.track(await meta.song(id, true, opts)),
    trackSummaries: ({ tracks }) => meta.summaries(tracks.map(track => track.id)),
    lyrics: lyrics(options, api, meta),
    async sonic(trackId) {
      const value = await meta.song(trackId)
      return {
        analyzed: false, bpm: value.bpm || null, bpmSource: value.bpm ? 'tags' : null, moods: value.moods,
        key: null, camelot: null, keySource: null, energy: null, danceability: null, files: [],
      }
    },
  }

  return {
    catalog, libraryAlbums: library.libraryAlbums, removePlaylistItems: playlists.removePlaylistItems,
    async check() {
      await call('ping')
      if (options.token.startsWith('key:')) {
        const profile = read(z.object({ username: z.string() }), (await call('tokenInfo')).tokenInfo)
        if (profile.username !== account.username) {
          options.onUnauthorized?.()
          throw new ApiError(401, 'invalid_credentials', 'This key belongs to a different account.')
        }
      }
    },
    artwork: (id, size) => api.url('getCoverArt', { id: remote(id), size }),
    streaming: streaming(options, api, meta),
    report: reporter(options, api),
    search: { library: search, find: async (query, opts) => ({ library: await search(query, opts), catalog: null, catalogStatus: 'ready' }) },
    userdata: {
      ...playlists.methods, likes,
      async like(type, id) { await setStar(type, id, true); return { ok: true } },
      async unlike(type, id) { await setStar(type, id, false); return { ok: true, savedAt: null } },
      async rate(_type, id, rating) {
        await call('setRating', { id: remote(id), rating })
        meta.forget(id)
        stars = undefined
        return { ok: true }
      },
    },
    radio: subsonicRadio(options, api, meta, playlists.create),
  }
}
