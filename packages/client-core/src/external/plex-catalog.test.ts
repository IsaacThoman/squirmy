import {
  AlbumDetail, ArtistDetail, HomeResponse, MixDetail, PlaylistDetail, SearchResponse, TrackSummariesResponse, TrackSummary,
} from '@squirmy/contracts'
import { describe, expect, it } from 'vitest'
import type { FetchLike } from '../api/client.js'
import { externalIds, externalUser } from './identity.js'
import { plexApi } from './plex-api.js'
import { createPlexCatalog } from './plex-catalog.js'
import { PlexContainer } from './plex-metadata.js'
import type { ExternalAccount } from './types.js'

const account: ExternalAccount = {
  kind: 'plex', username: 'alex', serverName: 'Plex', version: '1.43', userId: 'user', deviceId: 'phone',
  libraryId: '42', serverId: 'machine', canDownload: true,
}
const baseUrl = 'https://music.test/proxy'
const artist = { type: 'artist', ratingKey: '7', title: 'River', summary: 'Artist bio' }
const album = {
  type: 'album', ratingKey: '12', title: 'Tides', parentRatingKey: '7', parentTitle: 'River',
  thumb: '/library/metadata/12/thumb/12345', Genre: [{ tag: 'Ambient' }], year: 2025, leafCount: 2,
}
const song = {
  type: 'track', ratingKey: '23', title: 'Waves', parentTitle: album.title, parentRatingKey: album.ratingKey,
  grandparentTitle: artist.title, grandparentRatingKey: artist.ratingKey, parentThumb: album.thumb,
  index: 1, parentIndex: 1, duration: 58_000, lastViewedAt: 1_720_000_000, userRating: 8,
}
const other = { ...song, title: 'Sunset', ratingKey: '24', index: 2, userRating: 6 }
const list = {
  type: 'playlist', playlistType: 'audio', ratingKey: '50', title: 'Quiet', smart: false,
  addedAt: 1_720_000_000, leafCount: 3, composite: '/playlists/50/composite/12345',
}
const entries = [song, other, song].map((s, i) => ({ ...s, playlistItemID: 100 + i }))
const section = '/library/sections/42'
const all = section + '/all'
type Request = { path: string; method: string; params: URLSearchParams; init: Parameters<FetchLike>[1] }
type Response = { status?: number; data?: unknown }
type Handler = (request: Request) => Response | undefined

function fixture(handle: Handler = () => undefined) {
  const calls: Request[] = []
  const values = new Map<string, string>()
  const localUserId = externalUser(baseUrl, account).id
  const ids = externalIds(localUserId, { get: key => values.get(key) ?? null, set: (key, value) => { values.set(key, value) } })
  const defaults: Record<string, unknown> = {
    [section + '/genre']: { Directory: [{ key: '53', title: 'Ambient' }] },
    '/library/metadata/12/children': { Metadata: [other, song] },
    '/library/metadata/7/similar': { Metadata: [{ ...artist, title: 'Brook', ratingKey: '9' }] },
    '/playlists': { Metadata: [list] },
    '/playlists/50': { Metadata: [list] },
    '/playlists/50/items': { Metadata: entries },
  }
  const fetch: FetchLike = async (raw, init) => {
    const { pathname, searchParams: params } = new URL(raw)
    const path = pathname.slice('/proxy'.length)
    const call = { path, params, method: init.method, init }
    calls.push(call)
    const override = handle(call)
    const status = override?.status ?? 200
    let data = defaults[path]
    if (path === all) data = { Metadata: params.get('type') === '8' ? [artist] : params.get('type') === '9' ? [album] : [song, other] }
    if (/^\/library\/metadata\/[0-9,]+$/.test(path)) {
      const keys = path.split('/').at(-1)!.split(',')
      data = { Metadata: [artist, album, song, other].filter(item => keys.includes(item.ratingKey)) }
    }
    return { ok: status === 200, status, statusText: '', text: async () => JSON.stringify({ MediaContainer: override?.data ?? data ?? {} }) }
  }
  const options = { ...ids, baseUrl, token: 'secret', fetch, localUserId, account, deviceId: 'phone', randomUUID: () => 'fixture' }
  return {
    ...createPlexCatalog(options, plexApi(options)), ...ids, localUserId, calls, values,
    songId: ids.id('track', '23'), albumId: ids.id('album', '12'), artistId: ids.id('artist', '7'), playlistId: ids.id('playlist', '50'),
  }
}

describe('Plex music library', () => {
  it('carries cancellation through track, favorites and playlist reads', async () => {
    const { catalog, userdata, calls, id } = fixture()
    const signal = new AbortController().signal
    const lists = await userdata.playlists!({}, { signal })
    await userdata.playlist!(lists.items[0]!.id, { signal })
    await catalog.track!(id('track', song.ratingKey), {}, { signal })
    const first = await userdata.likes!('track', { limit: 1 }, { signal })
    if (first.nextCursor) await userdata.likes!('track', { cursor: first.nextCursor }, { signal })
    for (const call of calls) expect(call.init.signal).toBe(signal)
  })

  it('normalizes numeric IDs and media fields without retaining server paths', () => {
    const parsed = PlexContainer.parse({
      size: '1', allowSync: '0',
      Metadata: [{ ...song, ratingKey: 23, Media: [{ Part: [{
        file: '/private/library/song.flac', size: '13000', accessible: '1', Stream: [{ streamType: '2', gain: '-2.5', bitDepth: '24' }],
      }] }] }],
    })
    expect(parsed).toMatchObject({
      size: 1, allowSync: false,
      Metadata: [{ ratingKey: '23', Media: [{ Part: [{ size: 13000, accessible: true, Stream: [{ streamType: 2, gain: -2.5, bitDepth: 24 }] }] }] }],
    })
    expect(JSON.stringify(parsed)).not.toContain('/private/')
    expect(PlexContainer.safeParse(null).success).toBe(false)
    expect(PlexContainer.safeParse({ Metadata: 'not-an-array' }).success).toBe(false)
    expect(PlexContainer.safeParse({ Metadata: [null] }).success).toBe(false)
  })

  it('scopes paging and sorts to the selected library and advances by the returned size', async () => {
    const { catalog, calls } = fixture(({ path }) => path === all ? { data: { Metadata: [album], totalSize: 3 } } : undefined)
    const first = await catalog.albums!({ limit: 2, sort: 'title', genre: 'R&B' })
    expect(first.nextCursor).toBe('1')
    expect(calls[0]?.path).toBe(all)
    expect(Object.fromEntries(calls[0]!.params)).toMatchObject({
      type: '9', 'album.genre': 'R&B', sort: 'titleSort:asc', 'X-Plex-Container-Start': '0', 'X-Plex-Container-Size': '2',
    })
    expect((await catalog.albums!({ cursor: '2' })).nextCursor).toBeNull()
  })

  it('fills missing album counts in one request, independently of response order', async () => {
    const { catalog, calls } = fixture(({ path }) => {
      if (path === all) return { data: { Metadata: [
        { ...album, leafCount: undefined }, { ...album, ratingKey: '13', leafCount: undefined },
      ] } }
      if (path === '/library/metadata/12,13') return { data: { Metadata: [{ ...album, ratingKey: '13', leafCount: 10 }, album] } }
    })
    expect((await catalog.albums!()).items.map(row => row.trackCount)).toEqual([2, 10])
    expect(calls).toHaveLength(2)
  })

  it('keeps the server search filter grouped, supports typed pages, and passes through cancellation', async () => {
    const { search, calls } = fixture()
    const signal = new AbortController().signal
    const found = SearchResponse.parse(await search.find({ q: 'Waves', type: 'track', limit: 5, offset: 15, genre: 'Folk', liked: true }, { signal }))
    expect(found.library.top?.score).toBe(3)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.init.signal).toBe(signal)
    expect(Object.fromEntries(calls[0]!.params)).toMatchObject({
      type: '10', title: 'Waves', 'artist.title': 'Waves', or: '1', push: '1', pop: '1',
      'album.genre': 'Folk', 'userRating>': '8', 'X-Plex-Container-Start': '15', 'X-Plex-Container-Size': '5',
    })
    const result = await search.library({ q: 'River' })
    expect(result.albums[0]?.title).toBe('Tides')
    expect(result.artists[0]?.name).toBe('River')
    expect(result.playlists?.[0]?.name).toBe('Quiet')
  })

  it('maps artwork, ratings, explicitness and media availability and rejects signed cover paths', async () => {
    const { catalog, songId, remote, values } = fixture(({ path }) => path === '/library/metadata/23' ? { data: { Metadata: [{
      ...song, originalTitle: 'River & Guest', contentRating: 'Explicit', thumb: '/library/metadata/23/thumb?X-Plex-Token=leak',
      Media: [{ Part: [{ exists: false, Stream: [{ streamType: 4, codec: 'lrc' }] }] }],
    }] } } : undefined)
    const track = TrackSummary.parse(await catalog.track!(songId))
    expect(track).toMatchObject({ artistCredit: 'River & Guest', hasLyrics: true, explicit: true, availability: 'none', liked: true, rating: 4 })
    expect(remote(track.album!.artwork!.id)).toBe(album.thumb)
    expect([...values.values()].join('')).not.toContain('leak')
  })

  it('counts only hi-res matches toward the song offset, in search order', async () => {
    const { search } = fixture(({ path }) => {
      if (path === all) return { data: { Metadata: [song, other, { ...song, ratingKey: '25' }] } }
      if (path === '/library/metadata/23,24,25') return { data: { Metadata: [25, 24, 23].map(n => ({
        ...song, ratingKey: n, title: 'Track ' + n,
        Media: [{ Part: [{ Stream: [{ streamType: 2, bitDepth: n === 23 ? 24 : 16, samplingRate: n === 25 ? 96_000 : 44_100 }] }] }],
      })) } }
    })
    const page = await search.library({ type: 'track', q: 'Track', quality: 'hi-res', limit: 1, offset: 1 })
    expect(page.tracks.map(t => t.title)).toEqual(['Track 25'])
  })

  it('groups discs in playback order, follows all pages and keeps track-specific artwork on sparse updates', async () => {
    const { catalog, albumId, songId } = fixture(({ path, params }) => {
      if (path === '/library/metadata/12/children') return { data: {
        totalSize: 2, Metadata: params.get('X-Plex-Container-Start') === '0' ? [{ ...other, parentIndex: 2 }]
          : [{ ...song, parentRatingKey: undefined, thumb: '/library/metadata/23/thumb/789' }],
      } }
    })
    const detail = AlbumDetail.parse(await catalog.album!(albumId))
    expect(detail.discs.map(d => d.disc)).toEqual([1, 2])
    expect(detail.trackCount).toBe(2)
    const remembered = detail.discs[0]!.tracks[0]!.album
    expect(remembered?.id).toBe(albumId)
    expect(remembered?.artwork?.id).not.toBe(detail.artwork?.id)
    expect((await catalog.track!(songId)).album).toEqual(remembered)
  })

  it('maps artist previews, scoped releases, genres, home and history', async () => {
    const { catalog, artistId, userdata, calls } = fixture()
    const details = ArtistDetail.parse(await catalog.artist!(artistId))
    expect(details).toMatchObject({ releaseCount: 1, bio: 'Artist bio', similar: [{ name: 'Brook' }], topTracks: [{ title: 'Waves' }, { title: 'Sunset' }] })
    expect((await catalog.artistReleases!(artistId, { section: 'album' })).items[0]?.title).toBe('Tides')
    expect(calls.at(-1)!.params.get('artist.id')).toBe('7')
    expect((await catalog.genres!()).items[0]?.name).toBe('Ambient')
    const home = HomeResponse.parse(await catalog.home!())
    expect(home.sections.map(s => s.id)).toEqual(['jump-back-in', 'recently-added', 'most-played', 'favorites', 'playlists'])
    expect((await userdata.history!()).items[0]?.playedAt).toBe(new Date(song.lastViewedAt * 1000).toISOString())
  })

  it('restores summaries in request order with duplicates and skips lost mappings', async () => {
    const { catalog, songId, id, calls } = fixture()
    const keys = [id('track', '24'), 'not-known', songId, id('track', '24'), id('track', '999')]
    const result = TrackSummariesResponse.parse(await catalog.trackSummaries!({ tracks: keys.map(id => ({ id })) }))
    expect(result.requestedIds).toEqual([keys[0], songId, keys[0]])
    expect(result.tracks.map(t => t.title)).toEqual(['Sunset', 'Waves', 'Sunset'])
    expect(calls.map(c => c.path)).toEqual(['/library/metadata/24,23,999'])
  })

  it('treats Plex ratings from 8 up as hearts and clears with -1', async () => {
    const { userdata, songId, catalog, calls } = fixture()
    const songs = (await catalog.tracks!()).items
    expect(songs.map(t => [t.liked, t.rating])).toEqual([[true, 4], [false, 3]])
    const signal = { aborted: false }
    await userdata.likes!('track', {}, { signal })
    expect(calls.at(-1)!.init.signal).toBe(signal)
    expect(calls.at(-1)!.params.get('userRating>')).toBe('8')
    await userdata.rate!('track', songId, 4)
    await userdata.like!('track', songId)
    await userdata.unlike!('track', songId)
    expect(calls.filter(c => c.path === '/:/rate').map(c => [c.method, c.params.get('key'), c.params.get('rating')]))
      .toEqual([['PUT', '23', '8'], ['PUT', '23', '10'], ['PUT', '23', '-1']])
  })

  it('uses sonic neighbours, drops cross-section matches and restores the same sequence', async () => {
    const { radio, songId } = fixture(({ path }) => path.endsWith('/nearest') ? { data: { Metadata: [
      { ...other, ratingKey: '555', librarySectionID: 99 }, other, song,
    ] } } : undefined)
    const mix = MixDetail.parse(await radio!.trackMix!(songId))
    expect(mix.tracks.map(t => t.title)).toEqual(['Waves', 'Sunset'])
    expect((await radio!.mix!(mix.id)).tracks.map(t => t.id)).toEqual(mix.tracks.map(t => t.id))
  })

  it('falls back to album genre and artist when sonic analysis is absent', async () => {
    const { radio, songId, calls } = fixture(({ path }) => path.endsWith('/nearest') || path.endsWith('/similar') ? { status: 404 } : undefined)
    const mix = await radio!.trackMix!(songId)
    expect(mix.trackCount).toBe(2)
    expect(calls.some(c => c.params.get('album.genre') === 'Ambient')).toBe(true)
  })
})

describe('Plex audio playlists', () => {
  it('creates empty playlists with uri= and appends only missing tracks using a scoped Plex URI', async () => {
    const { userdata, id, calls } = fixture()
    const created = await userdata.createPlaylist!({ name: 'Quiet' })
    expect(calls[0]!.params.get('uri')).toBe('')
    await userdata.addPlaylistItems!(created.id, { tracks: ['23', '25', '25'].map(key => ({ trackId: id('track', key) })), skipDuplicates: true })
    const put = calls.find(c => c.method === 'PUT')!
    expect(put.params.get('uri')).toBe('server://machine/com.plexapp.plugins.library/library/metadata/25')
  })

  it('edits the intended slot of duplicates using anchors and stable playlist item IDs', async () => {
    const { userdata, playlistId, calls, removePlaylistItems } = fixture()
    const { items } = PlaylistDetail.parse(await userdata.playlist!(playlistId))
    expect(items[0]?.track.id).toBe(items[2]?.track.id)
    expect(items[0]?.itemId).not.toBe(items[2]?.itemId)
    await userdata.movePlaylistItem!(playlistId, { itemId: items[2]!.itemId, toIndex: 0, anchor: { itemId: items[1]!.itemId, side: 'before' } })
    const move = calls.find(c => c.path.endsWith('/move'))!
    expect(move.path).toBe('/playlists/50/items/102/move')
    expect(move.params.get('after')).toBe('100')
    await userdata.movePlaylistItem!(playlistId, { itemId: items[2]!.itemId, toIndex: 0 })
    expect(calls.filter(c => c.path.endsWith('/move'))[1]!.params.has('after')).toBe(false)
    await expect(removePlaylistItems!(playlistId, [items[1]!.itemId, 'stale'])).rejects.toMatchObject({ code: 'playlist_changed' })
    expect(calls.some(c => c.method === 'DELETE')).toBe(false)
    await removePlaylistItems!(playlistId, [items[1]!.itemId, items[2]!.itemId])
    expect(calls.filter(c => c.method === 'DELETE').map(c => c.path)).toEqual(['/playlists/50/items/101', '/playlists/50/items/102'])
  })

  it('deduplicates by track and edits the playlist title and description', async () => {
    const { userdata, calls, playlistId } = fixture()
    expect((await userdata.dedupePlaylist!(playlistId, false)).removed).toBe(1)
    expect(calls.find(c => c.method === 'DELETE')?.path).toBe('/playlists/50/items/102')
    await userdata.updatePlaylist!(playlistId, { name: 'Evening', description: null })
    expect(Object.fromEntries(calls.find(c => c.method === 'PUT')!.params)).toEqual({ title: 'Evening', summary: '' })
    await userdata.deletePlaylist!(playlistId)
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: '/playlists/50' })
  })

  it('keeps smart playlists readable but guards every edit against replacing the rules', async () => {
    const { userdata, playlistId, songId, calls, localUserId } = fixture(({ path }) =>
      path === '/playlists/50' ? { data: { Metadata: [{ ...list, smart: true }] } } : undefined)
    const detail = await userdata.playlist!(playlistId)
    expect(detail.ownerId).not.toBe(localUserId)
    await expect(userdata.addPlaylistItems!(playlistId, { tracks: [{ trackId: songId }] })).rejects.toMatchObject({ status: 403 })
    await expect(userdata.removePlaylistItem!(playlistId, detail.items[0]!.itemId)).rejects.toMatchObject({ status: 403 })
    await expect(userdata.updatePlaylist!(playlistId, { name: 'x' })).rejects.toMatchObject({ status: 403 })
    await expect(userdata.deletePlaylist!(playlistId)).rejects.toMatchObject({ status: 403 })
    expect(calls.every(c => c.method === 'GET')).toBe(true)
  })
})
