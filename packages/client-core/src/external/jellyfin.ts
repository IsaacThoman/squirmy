import { z } from 'zod'
import {
  MixSeed,
  type AlbumDisc, type AlbumSummary, type HomeSection, type LibraryQuery, type MixDetail, type Page, type TrackSummary,
} from '@squirmy/contracts'
import { ARTIST_SECTION_PREVIEW, PLAYLIST_NAME_MAX_LENGTH } from '@squirmy/contracts/runtime'
import { ApiError, type ApiClient, type CallOptions } from '../api/unvalidated.js'
import { collectionArt, mapWithConcurrency, searchResults } from './helpers.js'
import { itemResult, jellyfinClient } from './jellyfin-client.js'
import { jellyfinMedia } from './jellyfin-media.js'
import { jellyfinPlaylists } from './jellyfin-playlists.js'
import type { ExternalBackend, ExternalOptions } from './types.js'

export { loginJellyfin, startJellyfinConnect } from './jellyfin-client.js'

const sequence = z.object({ seed: MixSeed, name: z.string(), ids: z.array(z.uuid()), generatedAt: z.string() })

function sorting({ genre, sort = 'recent' }: Partial<LibraryQuery>, artistList = false) {
  const sortBy = sort === 'title' ? 'SortName' : sort === 'year' ? 'ProductionYear' : sort === 'artist' ? artistList ? 'SortName' : 'AlbumArtist,SortName' : 'DateCreated'
  return { genres: genre, sortBy, sortOrder: sort === 'recent' || sort === 'year' ? 'Descending' : 'Ascending' }
}

function discs(tracks: TrackSummary[]): AlbumDisc[] {
  const byDisc = new Map<number, AlbumDisc>()
  for (const track of tracks) {
    const disc = track.disc ?? 1
    if (!byDisc.has(disc)) byDisc.set(disc, { disc, title: null, tracks: [] })
    byDisc.get(disc)!.tracks.push(track)
  }
  for (const disc of byDisc.values()) disc.tracks.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity))
  return [...byDisc.values()].sort((a, b) => a.disc - b.disc)
}

export function createJellyfin(options: ExternalOptions): ExternalBackend {
  const client = jellyfinClient(options)
  const { list, request, item, artist, album, track, id, remote, account } = client
  const { userId } = account
  const { lyrics, playback, report, favorite, downloadFile } = jellyfinMedia(client)
  const { playlists, operations, createPlaylist, removePlaylistItems } = jellyfinPlaylists(client)
  const albums: ApiClient['catalog']['albums'] = (query = {}) => list('MusicAlbum', album, sorting(query), query)
  const artists: ApiClient['catalog']['artists'] = (query = {}) => list('MusicArtist', artist, sorting(query, true), query)
  const tracks: ApiClient['catalog']['tracks'] = (query = {}) => list('Audio', track, sorting(query), query)

  const library: ApiClient['search']['library'] = async ({ q, type, offset = 0, limit = 10, genre, liked, decade }, opts) => {
    const page = { cursor: String(offset), limit }
    const query = { searchTerm: q, genres: genre, isFavorite: liked, years: decade ? Array.from({ length: 10 }, (_, i) => decade + i).join(',') : undefined }
    const [artistHits, albumHits, trackHits, playlistHits] = await Promise.all([
      !type || type === 'artist' ? list('MusicArtist', artist, query, page, opts) : undefined,
      !type || type === 'album' ? list('MusicAlbum', album, query, page, opts) : undefined,
      !type || type === 'track' ? list('Audio', track, query, page, opts) : undefined,
      (!type || type === 'playlist') && !genre && !liked && !decade ? playlists(page, q, opts) : undefined,
    ])
    return searchResults(q, {
      artists: artistHits?.items ?? [], albums: albumHits?.items ?? [], tracks: trackHits?.items ?? [], playlists: playlistHits?.items ?? [],
    })
  }

  const played = { isPlayed: true, sortOrder: 'Descending', sortBy: 'DatePlayed' }

  // Jellyfin only updates LastPlayedDate on songs. Stream those in play order,
  // resolving each album once, then continue through the remaining albums by date added.
  type Scan = {
    genre?: string
    offset: number
    songs?: string | null
    albums?: string | null
    seen: Set<string>
    buffer: (AlbumSummary & { playedAt: string | null })[]
  }
  let continuation: Scan | undefined
  const libraryAlbums: NonNullable<ExternalBackend['libraryAlbums']> = async ({ cursor, genre, sort = 'played', limit = 50 } = {}) => {
    if (sort !== 'played') return albums({ cursor, genre, sort, limit })
    const offset = Number(cursor) || 0
    // Only retain the next page. A refresh, skipped cursor or restored query can
    // reconstruct the same result from scratch without a durable local index.
    const scan: Scan = cursor && continuation?.offset === offset && continuation.genre === genre
      ? continuation : { genre, offset: 0, seen: new Set(), buffer: [] }
    continuation = undefined
    const skip = offset - scan.offset
    const end = skip + limit
    let batches = 0
    while (scan.buffer.length <= end && scan.albums !== null) {
      // A few albums can account for thousands of plays. Yield a shorter first
      // page instead of holding up the library while scanning all those songs.
      if (++batches > 3 && (!cursor || scan.buffer.length > skip)) break
      if (scan.songs !== null) {
        const songs = await list('Audio', row => row, { ...played, enableImages: false, fields: undefined }, { cursor: scan.songs, limit: 64 })
        scan.songs = songs.nextCursor
        const dates = new Map<string, string>()
        for (const { AlbumId, UserData } of songs.items) {
          if (!AlbumId || !UserData?.LastPlayedDate || scan.seen.has(AlbumId)) continue
          dates.set(AlbumId, UserData.LastPlayedDate)
          scan.seen.add(AlbumId)
        }
        if (!dates.size) continue
        const matches = await list('MusicAlbum', row => row, { ids: [...dates.keys()].join(','), genres: genre }, { limit: dates.size })
        const byId = new Map(matches.items.map(row => [row.Id, row]))
        for (const [rid, playedAt] of dates) {
          const row = byId.get(rid)
          if (row) scan.buffer.push({ ...album(row), playedAt })
        }
      } else {
        const recent = await list('MusicAlbum', row => row, sorting({ genre }), { cursor: scan.albums, limit: 100 })
        scan.albums = recent.nextCursor
        for (const row of recent.items) if (!scan.seen.has(row.Id)) scan.buffer.push({ ...album(row), playedAt: null })
      }
    }
    const items = scan.buffer.slice(skip, end)
    scan.buffer.splice(0, end)
    scan.offset = offset + items.length
    const more = scan.buffer.length > 0 || scan.albums !== null
    if (more) continuation = scan
    return { items, nextCursor: more ? String(scan.offset) : null }
  }

  const history: ApiClient['userdata']['history'] = async (query = {}) => {
    const page = await list('Audio', row => row, played, query)
    return {
      ...page,
      items: page.items.flatMap(row => row.UserData?.LastPlayedDate ? [{ playedAt: row.UserData.LastPlayedDate, track: track(row) }] : []),
    }
  }

  const home: ApiClient['catalog']['home'] = async () => {
    const [recent, playedTracks, mostPlayed, favorites, lists] = await Promise.all([
      albums({ sort: 'recent', limit: 20 }),
      list('Audio', row => row, played, { limit: 36 }),
      list('Audio', track, { ...played, sortBy: 'PlayCount' }, { limit: 24 }),
      list('MusicAlbum', album, { isFavorite: true, sortBy: 'SortName' }, { limit: 16 }),
      playlists({ limit: 12 }),
    ])
    const sections: HomeSection[] = []
    const albumIds = [...new Set(playedTracks.items.flatMap(row => row.AlbumId ?? []))].slice(0, 8)
    if (albumIds.length) {
      const recents = await list('MusicAlbum', row => row, { ids: albumIds.join(',') })
      const byId = new Map(recents.items.map(row => [row.Id, album(row)]))
      const items = albumIds.flatMap(rid => byId.has(rid) ? [{ kind: 'album' as const, album: byId.get(rid)! }] : [])
      if (items.length) sections.push({ kind: 'items', id: 'jump-back-in', title: 'Jump back in', items })
    }
    if (recent.items.length) sections.push({ kind: 'albums', id: 'recently-added', title: 'New on this server', albums: recent.items })
    if (mostPlayed.items.length) sections.push({ kind: 'tracks', id: 'most-played', title: 'Most played', tracks: mostPlayed.items })
    if (favorites.items.length) sections.push({ kind: 'albums', id: 'favorites', title: 'Favorite albums', albums: favorites.items })
    if (lists.items.length) sections.push({ kind: 'playlists', id: 'playlists', title: 'Your playlists', playlists: lists.items })
    if (!sections.length) {
      const songs = await tracks({ sort: 'recent', limit: 24 })
      if (songs.items.length) sections.push({ kind: 'tracks', id: 'recent-tracks', title: 'Recently added songs', tracks: songs.items })
    }
    return { sections }
  }

  const releaseOrder = { sortBy: 'PremiereDate', sortOrder: 'Descending' }
  const artistReleases: ApiClient['catalog']['artistReleases'] = (artistId, query) =>
    list('MusicAlbum', album, { artistIds: remote(artistId), ...releaseOrder }, query)
  const artistDetails: ApiClient['catalog']['artist'] = async (artistId, _, opts) => {
    const artistIds = remote(artistId)
    const [row, releases, songs, related] = await Promise.all([
      item(artistId, opts),
      request('/Items', itemResult, { ...opts, query: {
        userId, parentId: account.libraryId, artistIds, includeItemTypes: 'MusicAlbum', recursive: true,
        ...releaseOrder, fields: 'ChildCount,ProviderIds', limit: ARTIST_SECTION_PREVIEW,
      } }),
      list('Audio', track, { artistIds, sortBy: 'PlayCount,SortName', sortOrder: 'Descending,Ascending' }, { limit: 20 }, opts),
      request('/Artists/' + encodeURIComponent(artistIds) + '/Similar', itemResult, { ...opts, query: { userId, limit: 12 } })
        .catch(error => { if (error instanceof ApiError && error.status === 404) return { Items: [] }; throw error }),
    ])
    const count = releases.TotalRecordCount ?? releases.Items.length
    return {
      ...artist(row), liked: !!row.UserData?.IsFavorite, sortName: row.SortName ?? null, bio: row.Overview ?? null, bioUrl: null,
      disambiguation: null, genres: row.Genres ?? [], topTracks: songs.items, similar: related.Items.map(artist),
      sections: count ? [{ key: 'album', title: 'Albums', total: count, items: releases.Items.map(album) }] : [],
      releaseCount: count, ownedReleaseCount: count,
    }
  }

  const albumDetails: ApiClient['catalog']['album'] = async (albumId, _, opts) => {
    const [row, songs] = await Promise.all([
      item(albumId, opts),
      request('/Items', itemResult, { ...opts, query: {
        userId, parentId: remote(albumId), recursive: true, includeItemTypes: 'Audio',
        sortBy: 'ParentIndexNumber,IndexNumber', sortOrder: 'Ascending', fields: 'ProviderIds,PlayAccess',
      } }),
    ])
    const mapped = album(row)
    if (!mapped.artwork) {
      const albumTag = songs.Items.find(song => song.AlbumPrimaryImageTag)?.AlbumPrimaryImageTag
      const single = songs.Items.find(song => song.ImageTags?.Primary)
      mapped.artwork = client.cover(row.Id, albumTag) ?? (single ? client.cover(single.Id, single.ImageTags?.Primary) : null)
    }
    const tracks = songs.Items.map(song => track(song, mapped))
    const lead = mapped.artists[0]
    const more = lead ? await list('MusicAlbum', album, {
      ...releaseOrder, artistIds: remote(lead.id), excludeItemIds: row.Id,
    }, { limit: 12 }, opts) : null
    return {
      ...mapped, releaseDate: row.PremiereDate?.slice(0, 10) ?? null, genres: row.Genres ?? [], description: row.Overview ?? null,
      label: row.Studios?.[0]?.Name ?? null, durationMs: tracks.reduce((sum, t) => sum + t.durationMs, 0), discs: discs(tracks),
      trackCount: tracks.length, ownedTrackCount: tracks.filter(t => t.availability !== 'none').length,
      liked: !!row.UserData?.IsFavorite, wanted: false, library: 'collection', versions: [], ownedVersions: [], versionId: null,
      moreBy: lead && more?.items.length ? { artist: lead, albums: more.items } : null,
    }
  }

  const trackSummaries: ApiClient['catalog']['trackSummaries'] = async ({ tracks: requested }) => {
    const ids = requested.flatMap(({ id }) => {
      try {
        return [remote(id)]
      } catch (error) {
        if (error instanceof ApiError && error.code === 'unknown_id') return []
        throw error
      }
    })
    const unique = [...new Set(ids)]
    const batches: string[] = []
    for (let i = 0; i < unique.length; i += 80) {
      batches.push(unique.slice(i, i + 80).join(','))
    }
    const pages = await mapWithConcurrency(batches, 4, batch =>
      list('Audio', row => row, { ids: batch }, { limit: 80 }),
    )
    const mapped = new Map<string, TrackSummary>()
    for (const page of pages) {
      for (const row of page.items) mapped.set(row.Id, track(row))
    }
    const tracks = ids.flatMap(id => mapped.get(id) ?? [])
    return { tracks, requestedIds: tracks.map(t => t.id) }
  }

  async function mix(seed: MixSeed): Promise<MixDetail> {
    const [row, result] = await Promise.all([
      item(seed.id),
      request('/Items/' + encodeURIComponent(remote(seed.id)) + '/InstantMix', itemResult, { query: { userId, limit: 50, fields: 'ProviderIds,PlayAccess' } }),
    ])
    const byId = new Map(result.Items.filter(r => r.Type === 'Audio' && r.Id !== row.Id).map(r => [r.Id, r]))
    const tracks = [...byId.values()].map(song => track(song))
    if (!tracks.length) throw new ApiError(409, 'not_playable', client.name + ' couldn’t find similar songs.')
    if (seed.type === 'track') tracks.unshift(track(row))
    // Instant Mix is randomized on every request. Preserve its order for both
    // restoring the mix and saving the songs as a regular Jellyfin playlist.
    const data = { seed, name: 'Similar to ' + row.Name, ids: tracks.map(t => t.id), generatedAt: new Date().toISOString() }
    return mixDetail(id('mix', JSON.stringify(data)), data, tracks)
  }

  const saved = (mixId: string) => sequence.parse(JSON.parse(remote(mixId)))
  function mixDetail(mixId: string, { seed, name, generatedAt }: z.infer<typeof sequence>, tracks: TrackSummary[]): MixDetail {
    return {
      id: mixId, name, description: client.name + ' Instant Mix', seed, generatedAt,
      artworks: collectionArt(tracks),
      trackCount: tracks.length, durationMs: tracks.reduce((sum, t) => sum + t.durationMs, 0),
      liked: false, custom: false, tracks,
    }
  }

  // The contract relates the requested kind to the result type. Keep the generic cast
  // here where each branch selects its corresponding converter.
  const likes = (async (type: string, query = {}, opts?: CallOptions) => {
    const filter = { isFavorite: true, sortBy: 'DateCreated', sortOrder: 'Descending' }
    if (type === 'track') return list('Audio', track, filter, query, opts)
    if (type === 'album') return list('MusicAlbum', album, filter, query, opts)
    if (type === 'artist') return list('MusicArtist', artist, filter, query, opts)
    return { items: [], nextCursor: null } satisfies Page<never>
  }) as ApiClient['userdata']['likes']

  return {
    check: client.check, logout: async () => { await request('/Sessions/Logout', z.unknown(), { method: 'POST' }) },
    artwork: client.artwork, report, streaming: { playback }, libraryAlbums, downloadFile, removePlaylistItems,
    catalog: {
      home, albums, artists, tracks, lyrics, album: albumDetails, artist: artistDetails, artistReleases,
      track: async (trackId, _query, opts) => track(await item(trackId, opts)), trackSummaries,
      genres: query => list('MusicGenre', row => ({ name: row.Name, albumCount: row.AlbumCount ?? 0 }), { sortBy: 'SortName', fields: 'ItemCounts' }, query),
      genreRecommendations: async ({ genre }) => ({ albums: (await list('MusicAlbum', album, { genres: genre, sortBy: 'Random', isPlayed: false }, { limit: 12 })).items }),
    },
    userdata: { ...operations, likes, like: (type, localId) => favorite(type, localId, true), unlike: (type, localId) => favorite(type, localId, false), history },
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
