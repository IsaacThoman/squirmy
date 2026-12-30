import {
  AlbumDetail, ArtistDetail, GenrePage, HomeResponse, Lyrics, MixDetail, PlaybackDescriptor,
  PlaylistDetail, SearchResponse, TrackSummariesResponse,
} from '@squirmy/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { FetchLike } from '../api/client.js'
import { externalIds } from './identity.js'
import { createSubsonic, loginSubsonic } from './subsonic.js'
import type { ExternalAuth, ExternalLogin, ExternalPlay } from './types.js'

const song = {
  id: 'song /&?', title: 'Waves', duration: 99.5, artistId: '7', artist: 'Isla',
  albumId: '7', album: 'Blue', coverArt: 'art-a', track: 1, discNumber: 2,
  suffix: 'flac', contentType: 'audio/flac', size: 2048, bitRate: 801, bitDepth: 24, samplingRate: 48000,
  starred: '2025-01-01T00:00:00Z', userRating: 4, replayGain: { trackGain: -6, albumPeak: 0.93 },
  contributors: [{ role: 'composer', artist: { id: '7', name: 'Isla' } }],
}
const album = { id: '7', name: 'Blue', artist: 'Isla', artistId: '7', songCount: 1, coverArt: 'art-a', genre: 'Indie', year: 2024 }
const artist = { id: '7', name: 'Isla', album: [album] }
const playlist = { id: 123, owner: 'River', name: 'Loop', duration: 199, songCount: 2, entry: [song, song] }
const extensions = ['formPost', 'songLyrics', 'playbackReport', 'transcoding', 'topSongsByArtistId', 'sonicSimilarity']
const auth: ExternalAuth = {
  token: 'pwd:secret', account: {
    kind: 'subsonic', userId: 'River', username: 'River', serverName: 'Subsonic', version: '1.16.1',
    extensions: [...extensions, 'songLyrics:2'], deviceId: 'device', canDownload: true, libraryId: '11',
  },
}

type Responses = Record<string, object | ((params: URLSearchParams) => object)>
function server(replies: Responses = {}) {
  const endpoints: Responses = {
    getSong: { song }, getAlbum: { album: { ...album, discTitles: [{ disc: 2, title: 'Sea', coverArt: 'disc-art' }], song: [song] } },
    getAlbumList2: { albumList2: { album: [album] } }, getArtists: { artists: { index: [{ artist: [artist] }] } },
    getArtist: { artist }, getPlaylists: { playlists: { playlist: [playlist] } }, getPlaylist: { playlist },
    getTopSongs: { topSongs: { song: [song] } }, getGenres: { genres: { genre: [{ value: 'Indie', albumCount: 1 }] } },
    search3: { searchResult3: { song: [song], artist: [artist], album: [album] } },
    ...replies,
  }
  const calls: { method: string; url: string; params: URLSearchParams; init: Parameters<FetchLike>[1] }[] = []
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    const target = new URL(url)
    const method = target.pathname.split('/').at(-1)!.replace('.view', '')
    const params = init.headers['Content-Type'] === 'application/x-www-form-urlencoded' ? new URLSearchParams(init.body) : target.searchParams
    calls.push({ method, url, params, init })
    const handler = endpoints[method]
    const result = typeof handler === 'function' ? handler(params) : handler
    const envelope = { status: 'ok', version: '1.16.1', ...result }
    return { ok: true, status: 200, statusText: '', text: async () => JSON.stringify({ 'subsonic-response': envelope }) }
  })
  const input: ExternalLogin = {
    baseUrl: 'https://music.test/proxy/rest/', username: 'River', password: 'páss &/word', deviceId: 'device', fetch,
    randomUUID: () => '12345678-9012-4123-8901-123456789012',
  }
  const db = new Map<string, string>()
  const localUserId = '00000000-0000-4000-8000-000000000001'
  const identity = externalIds(localUserId, { get: key => db.get(key) ?? null, set: (key, value) => db.set(key, value) })
  const onUnauthorized = vi.fn()
  const connect = (credentials: ExternalAuth) => createSubsonic({ ...input, ...credentials, ...identity, localUserId, onUnauthorized })
  const api = connect(auth)
  return { ...api, ...identity, input, fetch, connect, calls, onUnauthorized, db }
}

describe('Subsonic and OpenSubsonic accounts', () => {
  it('carries cancellation through track, favorites and playlist reads', async () => {
    const { catalog, userdata, calls, id } = server({ getStarred2: { starred2: { song: [song, { ...song, id: 'second' }] } } })
    const signal = new AbortController().signal
    const lists = await userdata.playlists!({}, { signal })
    await userdata.playlist!(lists.items[0]!.id, { signal })
    await catalog.track!(id('track', song.id), {}, { signal })
    const first = await userdata.likes!('track', { limit: 1 }, { signal })
    if (first.nextCursor) await userdata.likes!('track', { cursor: first.nextCursor }, { signal })
    for (const call of calls) expect(call.init.signal).toBe(signal)
    expect(calls.filter(call => call.method === 'getStarred2')).toHaveLength(1)
    await userdata.likes!('track')
    expect(calls.at(-1)?.init.signal).toBeUndefined()
  })

  it('uses salted UTF-8 token auth, preserves a proxy prefix and learns permissions and libraries', async () => {
    const { input, calls } = server({
      getOpenSubsonicExtensions: { openSubsonicExtensions: [{ name: 'songLyrics', versions: [1, 2] }] },
      getMusicFolders: { musicFolders: { musicFolder: [{ id: 7, name: 'Shelf' }] } },
      getUser: { user: { username: 'River', downloadRole: false } },
    })
    const result = await loginSubsonic(input)
    expect(calls[0]?.url).toMatch(/^https:\/\/music.test\/proxy\/rest\/ping\.view\?/)
    expect(calls[0]?.params.get('t')).toBe('f9f477a1bdebb21ff767871352eaa504')
    expect(calls.every(call => call.params.get('u') === 'River' && !call.params.has('p'))).toBe(true)
    expect(result.account).toMatchObject({ libraries: [{ id: '7', name: 'Shelf' }], canDownload: false, extensions: ['songLyrics', 'songLyrics:1', 'songLyrics:2'] })
    expect(JSON.stringify(result.account)).not.toContain(input.password)
  })

  it('sends an API key alone and obtains the real account identity', async () => {
    const { input, calls, connect } = server({ tokenInfo: { tokenInfo: { username: 'Api user' } } })
    const result = await loginSubsonic({ ...input, apiKey: true, username: '', password: 'k+/&' })
    expect(result.account.userId).toBe('Api user')
    await connect(result).check()
    for (const { params } of calls) {
      expect(params.get('apiKey')).toBe('k+/&')
      for (const key of ['u', 'p', 't', 's']) expect(params.has(key)).toBe(false)
    }
  })

  it('accepts a server with no extension endpoint, uses GET and retries older API versions without raw passwords', async () => {
    const { input, calls, connect, id } = server({
      ping: params => params.get('v') === '1.13.0' ? {} : { status: 'failed', error: { code: 30 } },
      getOpenSubsonicExtensions: { status: 'failed', error: { code: 0 } },
    })
    const api = connect(await loginSubsonic(input))
    await api.catalog.track!(id('track', song.id))
    expect(calls.at(-1)!.init.method).toBe('GET')
    expect(calls.at(-1)!.params.get('v')).toBe('1.13.0')
    expect(calls.at(-1)!.params.get('id')).toBe(song.id)
  })

  it('handles 200 failures, never echoes secrets and distinguishes denied operations from expired credentials', async () => {
    const { check, onUnauthorized, catalog, id, fetch } = server({
      ping: { status: 'failed', error: { code: 44, message: 'key:secret' } },
      getSong: { status: 'failed', error: { code: 50 } },
    })
    await expect(catalog.track!(id('track', song.id))).rejects.toMatchObject({ status: 403 })
    expect(onUnauthorized).not.toHaveBeenCalled()
    await expect(check()).rejects.toMatchObject({ status: 401, code: 'invalid_credentials' })
    expect(onUnauthorized).toHaveBeenCalledOnce()
    fetch.mockRejectedValueOnce(new Error('apiKey=secret'))
    await expect(check()).rejects.toMatchObject({ status: 0, message: 'Couldn’t reach the music server.' })
    fetch.mockResolvedValueOnce({ ok: true, status: 200, statusText: '', text: async () => '<html>Sign in</html>' })
    await expect(check()).rejects.toMatchObject({ code: 'invalid_response' })
    const badSong = server({ getPlaylist: { playlist: { ...playlist, entry: [{ id: '', title: 'Bad' }] } } })
    await expect(badSong.userdata.playlist!(badSong.id('playlist', '123'))).rejects.toMatchObject({ code: 'invalid_response' })
    const stripped = server({ getPlaylist: { playlist: { ...playlist, entry: [{ ...song, path: '/srv/private/waves.flac' }] } } })
    expect(JSON.stringify(await stripped.userdata.playlist!(stripped.id('playlist', '123')))).not.toContain('/srv/private/')
  })
})

describe('Subsonic catalog', () => {
  it('maps opaque IDs, song positions, Unicode metadata and cached summaries to Squirmy types', async () => {
    const { catalog, id, calls, artwork } = server()
    const albumId = id('album', '7')
    const artistId = id('artist', '7')
    expect(artistId).not.toBe(albumId)
    const detail = AlbumDetail.parse(await catalog.album!(albumId))
    const track = detail.discs[0]!.tracks[0]!
    expect(detail.discs[0]).toMatchObject({ disc: 2, title: 'Sea' })
    expect(track).toMatchObject({
      durationMs: 99500, position: 1, rating: 4, liked: true, availability: 'server',
      album: { id: albumId }, credits: [{ role: 'composer', artist: { id: artistId } }],
    })
    expect(artwork(detail.artwork!.id, 600)).toContain('&id=art-a&size=600')
    expect(artwork(track.album!.artwork!.id, 160)).toContain('&id=disc-art&size=160')
    const summaries = TrackSummariesResponse.parse(await catalog.trackSummaries!({ tracks: [track, track] }))
    expect(summaries.requestedIds).toEqual([track.id, track.id])
    expect(summaries.tracks[0]?.album).toEqual(track.album)
    expect(calls.map(c => c.method)).not.toContain('getSong')
    expect(ArtistDetail.parse(await catalog.artist!(artistId)).sections[0]?.items[0]?.id).toBe(albumId)
    expect(GenrePage.parse(await catalog.genres!()).items[0]?.name).toBe('Indie')
    expect(HomeResponse.parse(await catalog.home!()).sections.map(s => s.id)).toContain('recently-added')
  })

  it('keeps track covers and fills in sparse album data across queue and metadata refreshes', async () => {
    const sparse = { ...song, coverArt: undefined, albumId: undefined, album: undefined }
    const single = { ...song, id: 'single', coverArt: 'single-art' }
    const { catalog, id, artwork } = server({
      getAlbum: { album: { ...album, song: [sparse, single] } }, getSong: { song: sparse },
    })
    const detail = await catalog.album!(id('album', album.id))
    const [first, second] = detail.discs[0]!.tracks
    expect(first!.album).toMatchObject({ title: album.name, artwork: detail.artwork })
    expect(artwork(second!.album!.artwork!.id, 300)).toContain('id=single-art')
    expect((await catalog.track!(first!.id)).album).toEqual(first!.album)
    const { tracks } = await catalog.trackSummaries!({ tracks: [first!, second!] })
    expect(tracks.map(t => t.album)).toEqual([first!.album, second!.album])
  })

  it('uses the first available song cover on an album without art', async () => {
    const { catalog, id, artwork } = server({ getAlbum: { album: { ...album, coverArt: null, song: [song] } } })
    const detail = await catalog.album!(id('album', album.id))
    expect(artwork(detail.artwork!.id, 300)).toContain('id=art-a')
  })

  it('keeps artwork during a sparse refresh but discards it when the song moves to another album', async () => {
    let albumId = song.albumId
    const { catalog, id } = server({ getSong: () => ({ song: { ...song, albumId, coverArt: null } }) })
    const initial = (await catalog.tracks!()).items[0]!
    expect((await catalog.track!(initial.id)).album?.artwork).toEqual(initial.album?.artwork)
    albumId = 'other'
    expect((await catalog.track!(initial.id)).album).toMatchObject({ id: id('album', 'other'), artwork: null })
  })

  it('omits musicFolderId only for server searches, including pages of a single kind', async () => {
    const { search, calls } = server()
    await search.find({ q: 'Waves', scope: 'server' })
    await search.find({ q: 'Waves', scope: 'server', type: 'track', offset: 30 })
    await search.library({ q: 'Waves' })
    await search.find({ q: 'Waves', scope: 'library' })
    const searches = calls.filter(call => call.method === 'search3').map(call => call.params)
    expect(searches.map(params => params.get('musicFolderId'))).toEqual([null, null, '11', '11'])
    expect(searches[1]!.get('songOffset')).toEqual('30')
  })

  it('paginates by server offset and keeps the selected folder for library searches', async () => {
    const { catalog, search, calls } = server({
      getAlbumList2: params => ({ albumList2: { album: params.get('offset') === '0' ? [album, { ...album, id: 8 }] : [{ ...album, id: 8 }] } }),
    })
    const first = await catalog.albums!({ limit: 1, sort: 'year' })
    const last = await catalog.albums!({ limit: 1, cursor: first.nextCursor!, sort: 'year' })
    expect(first.nextCursor).toBe('1')
    expect(last.nextCursor).toBeNull()
    expect(calls[0]!.params.get('type')).toBe('byYear')
    const found = SearchResponse.parse(await search.find({ q: 'Waves', type: 'track', offset: 2 }))
    expect(found.library.top?.score).toBe(3)
    expect(calls.at(-1)!.params.get('songOffset')).toBe('2')
    for (const call of calls) {
      expect(call.params.get('musicFolderId')).toBe('11')
      expect(call.init.method).toBe('POST')
      expect(call.url).not.toContain('?')
    }
  })

  it('pages played albums ahead of new ones and retains undated albums on year sort', async () => {
    const library = [
      { ...album, id: 'undated', year: undefined }, { ...album, id: 'older', year: 2020 },
      { ...album, id: 'recent', played: '2026-09-10T14:00:00.826192Z' }, { ...album, id: 'never' },
    ]
    const { libraryAlbums, catalog, remote, calls } = server({
      getAlbumList2: params => {
        const type = params.get('type')
        const offset = Number(params.get('offset'))
        const values = type === 'recent' ? [library[2], library[1]]
          : type === 'byYear' ? [library[2], library[3], library[1]] : library
        return { albumList2: { album: values.slice(offset, offset + Number(params.get('size'))) } }
      },
    })
    const first = await libraryAlbums!({ limit: 1 })
    expect(first.items[0]?.playedAt).toBe('2026-09-10T14:00:00.826Z')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.params.get('size')).toBe('2')
    for (const sort of ['played', 'year'] as const) {
      for (const limit of [1, 2, 3, 4, 100]) {
        const ids: string[] = []
        let cursor: string | undefined
        do {
          const query = { cursor, limit }
          const part = sort === 'played' ? await libraryAlbums!(query) : await catalog.albums!({ ...query, sort })
          expect(part.items.length).toBeLessThanOrEqual(limit)
          ids.push(...part.items.map(value => remote(value.id)))
          expect(ids.length).toBeLessThanOrEqual(library.length)
          cursor = part.nextCursor ?? undefined
        } while (cursor)
        expect(ids).toEqual(sort === 'played' ? ['recent', 'older', 'undated', 'never'] : ['recent', 'never', 'older', 'undated'])
      }
    }
  })

  it('keeps large libraries paged within the server limits, including a long run of previously played albums', async () => {
    const library = Array.from({ length: 1301 }, (_, id) => ({ ...album, id }))
    const { calls, libraryAlbums, catalog, remote } = server({
      getAlbumList2: params => {
        const count = Number(params.get('size'))
        const offset = Number(params.get('offset'))
        const rows = params.get('type') === 'recent' ? library.slice(0, 1234) : library
        return { albumList2: { album: rows.slice(offset, offset + count) } }
      },
    })
    const ids: string[] = []
    let cursor: string | undefined
    do {
      const part = await libraryAlbums!({ limit: 200, cursor })
      ids.push(...part.items.map(value => remote(value.id)))
      expect(ids.length).toBeLessThanOrEqual(library.length)
      cursor = part.nextCursor ?? undefined
    } while (cursor)
    expect(ids).toEqual(library.map(value => String(value.id)))
    await catalog.albums!({ limit: 500 })
    await catalog.tracks!({ limit: 500 })
    expect(calls.every(({ params }) => Number(params.get('size') ?? params.get('songCount')) <= 500)).toBe(true)
  })

  it('retries classic quoted-empty search and handles local sorting for a complete song list', async () => {
    const { catalog } = server({
      search3: params => params.get('query') === '""'
        ? { searchResult3: { song: [song, { ...song, id: 'b', title: 'Blue' }] } }
        : { status: 'failed', error: { code: 10 } },
    })
    expect((await catalog.tracks!({ sort: 'title' })).items.map(value => value.title)).toEqual(['Blue', 'Waves'])
  })

  it('uses sonic matches for mixes without duplicating the seed', async () => {
    const { radio, id, calls } = server({
      getSonicSimilarTracks: { sonicMatch: [{ entry: song }, { entry: { ...song, id: 'B' } }] },
      createPlaylist: { playlist },
    })
    const mix = MixDetail.parse(await radio!.trackMix!(id('track', song.id)))
    expect(mix.tracks).toHaveLength(2)
    expect((await radio!.mix!(mix.id)).tracks).toEqual(mix.tracks)
    const snapshot = await radio!.snapshotMix!(mix.id, { name: 'Loop' })
    expect(snapshot.name).toBe('Loop')
    expect(calls.at(-1)!.params.getAll('songId')).toEqual([song.id, 'B'])
    expect(calls.filter(c => c.method === 'getSonicSimilarTracks')).toHaveLength(1)
  })

  it('retains seed art in mixes when another song on that album omits the image', async () => {
    const { radio, id } = server({
      getSonicSimilarTracks: { sonicMatch: [{ entry: { ...song, id: 'B', coverArt: undefined } }] },
    })
    const mix = await radio!.trackMix!(id('track', song.id))
    expect(mix.artworks).toEqual([mix.tracks[0]!.album!.artwork])
  })

  it('keeps local-only artists playable when the server has no top-song rankings', async () => {
    const { catalog, id } = server({
      getTopSongs: { topSongs: {} },
      search3: { searchResult3: { song: [
        song, { ...song, id: 2, title: 'Played', playCount: 4, artistId: undefined, albumArtists: [artist] },
        { ...song, id: 3, title: 'Name collision', artistId: 'other' },
      ] } },
    })
    const detail = ArtistDetail.parse(await catalog.artist!(id('artist', artist.id)))
    expect(detail.topTracks.map(row => row.title)).toEqual(['Played', song.title])
  })
})

describe('Subsonic audio and lyrics', () => {
  it('plays an original with ReplayGain, downloads the original and negotiates a compatible transcode', async () => {
    const { streaming, calls, id, connect, db } = server({
      getTranscodeDecision: { transcodeDecision: {
        canTranscode: true, transcodeParams: 'token+/&', transcodeStream: { protocol: 'http', codec: 'mp3', audioBitrate: 192000 },
      } },
    })
    const trackId = id('track', song.id)
    const original = PlaybackDescriptor.parse(await streaming.playback(trackId, { quality: 'original', codecs: 'mp3,flac' }))
    expect(original.normalization).toMatchObject({ trackGainDb: -6, albumPeak: 0.93 })
    expect(original.url).toContain('format=raw')
    expect(original.bitrate).toBe(801000)
    const download = await streaming.playback(trackId, { download: true })
    expect(download.url).toContain('/download.view?')
    const transcode = PlaybackDescriptor.parse(await streaming.playback(trackId, { codecs: 'mp3' }))
    expect(transcode.transcodeReason).toBe('codec')
    expect(transcode.url).toContain('/getTranscodeStream.view?')
    expect(transcode.url).toContain('transcodeParams=token%2B%2F%26')
    expect(calls.at(-1)!.init.headers['Content-Type']).toBe('application/json')
    expect(Array.from(db.values()).join()).not.toContain('token')
    const denied = connect({ ...auth, account: { ...auth.account, canDownload: false } })
    await expect(denied.streaming.playback(trackId, { download: true })).rejects.toMatchObject({ status: 403 })
  })

  it('transcodes unsupported codecs on a basic server and never submits a play while preloading', async () => {
    const { connect, calls, id } = server()
    const plain = connect({ ...auth, account: { ...auth.account, extensions: [] } })
    const stream = await plain.streaming.playback(id('track', song.id), { codecs: 'mp3', quality: 'data_saver' })
    expect(stream.url).toContain('format=mp3&maxBitRate=192')
    expect(calls.map(c => c.method)).toEqual(['getSong'])
  })

  it('honors enhanced lyrics, independent offsets, UTF-8 bytes, line end timing and translation layers', async () => {
    const { id, catalog, calls } = server({
      getLyricsBySongId: { lyricsList: { structuredLyrics: [
        { synced: false, line: [{ value: 'fallback' }] },
        { kind: 'main', synced: true, offset: 200, line: [{ start: 1000, end: 2200, value: '海, blue' }],
          cueLine: [{ index: 0, value: '海, blue', cue: [
            { start: 1000, end: 1300, value: '海', byteStart: 0, byteEnd: 2 },
            { start: 1500, value: 'blue', byteStart: 5, byteEnd: 8 },
          ] }],
        },
        { kind: 'translation', synced: true, offset: -100, line: [{ start: 700, value: 'The sea' }] },
        { kind: 'pronunciation', synced: true, line: [{ start: 800, value: 'Umi' }] },
      ] } },
    })
    const result = Lyrics.parse(await catalog.lyrics!(id('track', song.id)))
    expect(calls[0]!.params.get('enhanced')).toBe('true')
    expect(result.lines).toEqual([{
      startMs: 800, text: '海, blue', translation: 'The sea', romanized: 'Umi',
      words: [{ startMs: 800, endMs: 1100, text: '海, ' }, { startMs: 1300, endMs: 2000, text: 'blue' }],
    }])
  })

  it('handles classic LRC and reports a missing lyric as a 404', async () => {
    const { catalog, id } = server({ getLyrics: { lyrics: { value: '[00:01.40]At sea' } } })
    expect((await catalog.lyrics!(id('track', song.id))).lines).toEqual([{ startMs: 1400, text: 'At sea' }])
    const empty = server({ getLyricsBySongId: { lyricsList: {} } })
    await expect(empty.catalog.lyrics!(empty.id('track', song.id))).rejects.toMatchObject({ status: 404 })
  })

  it('keeps inline translations and word timestamps in legacy structured lyrics with offsets', async () => {
    const { catalog, id } = server({ getLyricsBySongId: { lyricsList: { structuredLyrics: [
      { synced: true, offset: 200, line: [
        { start: 1200, value: '<00:01.20>City <00:01.80>lights<00:02.60>' },
        { start: 1200, value: 'Lumières de la ville' },
        { start: 2900, value: 'At night' },
      ] },
    ] } } })
    const result = Lyrics.parse(await catalog.lyrics!(id('track', song.id)))
    expect(result.lines).toEqual([
      { startMs: 1000, text: 'City lights', translation: 'Lumières de la ville', words: [
        { startMs: 1000, endMs: 1600, text: 'City ' }, { startMs: 1600, endMs: 2400, text: 'lights' },
      ] },
      { startMs: 2700, text: 'At night' },
    ])
    expect(result.plain).not.toContain('<00:')
  })

  it('shows valid lyrics even if the server also returns an unsupported or malformed layer', async () => {
    const { catalog, id } = server({ getLyricsBySongId: { lyricsList: { structuredLyrics: [
      { synced: true, line: [{ start: 2000, value: 'Night' }] },
      { kind: 'translation', line: [{ value: 'Nuit' }] },
    ] } } })
    expect((await catalog.lyrics!(id('track', song.id))).lines).toEqual([{ text: 'Night', startMs: 2000 }])
  })
})

describe('Subsonic writes', () => {
  function editablePlaylist(order: string[]) {
    const { id, userdata, calls, db, fetch } = server({
      getPlaylist: params => ({ playlist: { ...playlist, id: params.get('id'), songCount: order.length, entry: order.map(id => ({ id, title: id })) } }),
      createPlaylist: params => {
        order.splice(0, order.length, ...params.getAll('songId'))
        return {}
      },
      updatePlaylist: params => {
        for (const index of params.getAll('songIndexToRemove')) order.splice(Number(index), 1)
        order.push(...params.getAll('songIdToAdd'))
        return {}
      },
    })
    const key = id('playlist', '123')
    const readIds = async () => (await userdata.playlist!(key)).items.map(item => item.itemId)
    return { key, userdata, calls, db, order, readIds, id, fetch }
  }

  it('keeps the original item and anchor IDs through a saved move, a refresh and its undo', async () => {
    const { key, userdata, order, readIds } = editablePlaylist(['A', 'B', 'C'])
    const [a, b, c] = await readIds()
    const moved = await userdata.movePlaylistItem!(key, { itemId: a!, toIndex: 2, anchor: { itemId: c!, side: 'after' } })
    expect(order).toEqual(['B', 'C', 'A'])
    expect(moved.items.map(item => item.itemId)).toEqual([b, c, a])
    expect(await readIds()).toEqual([b, c, a])
    await userdata.movePlaylistItem!(key, {
      itemId: a!, toIndex: 0, anchor: { itemId: b!, side: 'before' }, expectedSource: { previousId: c },
    })
    expect(order).toEqual(['A', 'B', 'C'])
    expect(await readIds()).toEqual([a, b, c])
  })

  it('targets the queued occurrence across a move and successive removals without persisting slot IDs', async () => {
    const { key, userdata, order, db, readIds } = editablePlaylist(['A', 'B', 'A', 'C', 'A'])
    const before = await readIds()
    const [first, b, middle, c, last] = before
    await userdata.movePlaylistItem!(key, { itemId: first!, toIndex: 4 })
    await userdata.removePlaylistItem!(key, b!)
    await userdata.removePlaylistItem!(key, middle!)
    expect(order).toEqual(['C', 'A', 'A'])
    expect(await readIds()).toEqual([c, last, first])
    await expect(userdata.removePlaylistItem!(key, middle!)).rejects.toMatchObject({ code: 'playlist_changed' })
    for (const id of before) expect(db.has('id.' + id)).toBe(false)
  })

  it('gives a re-added duplicate a fresh ID and keeps the first copy when deduplicating', async () => {
    const { key, userdata, id, readIds } = editablePlaylist(['A', 'A'])
    const [first, second] = await readIds()
    await userdata.removePlaylistItem!(key, first!)
    const added = await userdata.addPlaylistItems!(key, { tracks: [{ trackId: id('track', 'A') }] })
    expect(added.items[0]!.itemId).toBe(second)
    expect([first, second]).not.toContain(added.items[1]!.itemId)
    await userdata.dedupePlaylist!(key, false)
    expect(await readIds()).toEqual([second])
  })

  it('does not revive stale slot IDs when an edited playlist leaves the cache', async () => {
    const { key, userdata, calls, id, readIds } = editablePlaylist(['A', 'A', 'B'])
    const [first, second] = await readIds()
    await userdata.movePlaylistItem!(key, { itemId: first!, toIndex: 1 })
    expect((await readIds())[0]).toBe(second)
    for (let i = 0; i < 20; i++) await userdata.playlist!(id('playlist', String(i)))
    await expect(userdata.removePlaylistItem!(key, first!)).rejects.toMatchObject({ code: 'playlist_changed' })
    expect(calls.some(call => call.method === 'updatePlaylist')).toBe(false)
  })

  it('ignores a delayed pre-move refresh before applying the next queued edit', async () => {
    const { key, userdata, order, readIds, fetch } = editablePlaylist(['A', 'B', 'C'])
    const [a, b] = await readIds()
    let release!: () => void
    const delay = new Promise<void>(resolve => { release = resolve })
    const respond = fetch.getMockImplementation()!
    fetch.mockImplementationOnce(async (...args) => {
      const response = await respond(...args)
      await delay
      return response
    })
    const pending = readIds()
    await userdata.movePlaylistItem!(key, { itemId: a!, toIndex: 2 })
    release()
    await expect(pending).rejects.toMatchObject({ code: 'playlist_changed' })
    await userdata.removePlaylistItem!(key, b!)
    expect(order).toEqual(['C', 'A'])
  })

  it('rejects stale undo neighbors and discards saved IDs after an external reorder, even back to the initial songs', async () => {
    const { key, userdata, order, calls, readIds } = editablePlaylist(['A', 'B', 'A', 'C'])
    const [first, b, second, c] = await readIds()
    await userdata.movePlaylistItem!(key, { itemId: first!, toIndex: 3 })
    await expect(userdata.movePlaylistItem!(key, {
      itemId: first!, toIndex: 0, anchor: { itemId: b!, side: 'before' }, expectedSource: { previousId: second },
    })).rejects.toMatchObject({ code: 'playlist_changed' })
    order.splice(0, order.length, 'A', 'B', 'A', 'C')
    await expect(userdata.removePlaylistItem!(key, second!)).rejects.toMatchObject({ code: 'playlist_changed' })
    await expect(userdata.movePlaylistItem!(key, { itemId: c!, toIndex: 1 })).rejects.toMatchObject({ code: 'playlist_changed' })
    expect(calls.filter(call => call.method !== 'getPlaylist')).toHaveLength(1)
  })

  it('does not attach a proposed order to a different sequence returned after the write', async () => {
    let order = ['A', 'B', 'C']
    const { id, userdata, calls } = server({
      getPlaylist: () => ({ playlist: { ...playlist, entry: order.map(id => ({ id, title: id })) } }),
      createPlaylist: () => { order = ['C', 'B', 'A']; return {} },
    })
    const key = id('playlist', '123')
    const [a, b] = (await userdata.playlist!(key)).items
    const actual = await userdata.movePlaylistItem!(key, { itemId: a!.itemId, toIndex: 2 })
    expect(actual.items.map(item => item.track.title)).toEqual(order)
    expect(actual.items.map(item => item.itemId)).not.toContain(b!.itemId)
    await expect(userdata.removePlaylistItem!(key, b!.itemId)).rejects.toMatchObject({ code: 'playlist_changed' })
    expect(calls.some(call => call.method === 'updatePlaylist')).toBe(false)
  })

  it('accepts empty playlist cover IDs in browse, search and playlist detail, using track covers when possible', async () => {
    const empty = { ...playlist, coverArt: '' }
    const { userdata, catalog, search, id } = server({
      getPlaylist: { playlist: empty }, getPlaylists: { playlists: { playlist: [empty, { ...playlist, id: 'ok', coverArt: 'ok' }] } },
    })
    expect((await userdata.playlists!()).items.map(row => row.artworks.length)).toEqual([0, 1])
    expect((await catalog.home!()).sections.some(section => section.kind === 'playlists')).toBe(true)
    expect((await search.library({ q: 'Loop', type: 'playlist' })).playlists).toHaveLength(2)
    expect((await userdata.playlist!(id('playlist', '123'))).artworks).toHaveLength(1)
  })

  it('removes multiple playlist entries in a single update and refuses a stale selection atomically', async () => {
    const { userdata, id, removePlaylistItems, calls } = server()
    const key = id('playlist', '123')
    const [a, b] = (await userdata.playlist!(key)).items
    await expect(removePlaylistItems!(key, [a!.itemId, 'gone'])).rejects.toMatchObject({ status: 409 })
    await removePlaylistItems!(key, [a!.itemId, b!.itemId, a!.itemId])
    const updates = calls.filter(c => c.method === 'updatePlaylist')
    expect(updates).toHaveLength(1)
    expect(updates[0]!.params.getAll('songIndexToRemove')).toEqual(['1', '0'])
  })

  it('passes a private favorite read its signal and pages the successful result locally', async () => {
    const { calls, userdata } = server({ getStarred2: { starred2: { song: [song, { ...song, id: 'another' }] } } })
    const signal = { aborted: false }
    const first = await userdata.likes!('track', { limit: 1 }, { signal })
    await userdata.likes!('track', { cursor: first.nextCursor! }, { signal })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.init.signal).toBe(signal)
  })

  it('shares in-flight favorite reads and only stores IDs for the requested pages', async () => {
    const { userdata, db, calls } = server({
      getStarred2: { starred2: { artist: [artist], song: [song, { ...song, id: 'unseen-song' }] } },
    })
    const [first, artists] = await Promise.all([userdata.likes!('track', { limit: 1 }), userdata.likes!('artist')])
    expect(artists.items[0]?.name).toBe('Isla')
    expect(first.nextCursor).toBe('1')
    expect(Array.from(db.values())).not.toContain('unseen-song')
    await userdata.likes!('track', { cursor: first.nextCursor! })
    expect(Array.from(db.values())).toContain('unseen-song')
    expect(calls.map(c => c.method)).toEqual(['getStarred2'])
  })

  it('uses separate song, artist and album star identifiers and the rating endpoint', async () => {
    const { calls, id, userdata } = server({ getStarred2: { starred2: { song: [song] } } })
    const trackId = id('track', song.id)
    expect((await userdata.likes!('track')).items[0]!.id).toBe(trackId)
    await userdata.like!('artist', id('artist', '7'))
    await userdata.unlike!('album', id('album', '7'))
    await userdata.rate!('track', trackId, 5)
    expect(calls[1]!.params.get('artistId')).toBe('7')
    expect(calls[2]!.params.get('albumId')).toBe('7')
    expect(calls[3]!.params.get('rating')).toBe('5')
  })

  it('preserves playlist duplicates on append and refuses a stale slot after a concurrent edit', async () => {
    const { id, userdata, calls } = server()
    const playlistId = id('playlist', '123')
    const trackId = id('track', song.id)
    const detail = PlaylistDetail.parse(await userdata.playlist!(playlistId))
    expect(detail.items[0]!.itemId).not.toBe(detail.items[1]!.itemId)
    await userdata.addPlaylistItems!(playlistId, { tracks: [{ trackId }, { trackId }] })
    expect(calls[1]!.params.getAll('songIdToAdd')).toEqual([song.id, song.id])
    await userdata.removePlaylistItem!(playlistId, detail.items[1]!.itemId)
    expect(calls.find(c => c.params.has('songIndexToRemove'))?.params.get('songIndexToRemove')).toBe('1')
    const other = server({ getPlaylist: { playlist: { ...playlist, entry: [song, { ...song, id: 'changed' }] } } })
    await expect(other.userdata.removePlaylistItem!(other.id('playlist', '123'), detail.items[1]!.itemId)).rejects.toMatchObject({ status: 409 })
    expect(other.calls.map(c => c.method)).toEqual(['getPlaylist'])
  })

  it('reports playback without double submission, ignores seeks and sends completed offline plays at the heard time', async () => {
    const { report, calls, id } = server()
    const play: ExternalPlay = { entryId: 'A', trackId: id('track', song.id), durationMs: 90000, positionMs: 0, startedAt: 1200, listenedMs: 0, state: 'playing' }
    await report(play)
    await report({ ...play, state: 'paused', positionMs: 89000, listenedMs: 5000 })
    await report({ ...play, state: 'stopped', positionMs: 90000, listenedMs: 6000 })
    expect(calls.map(c => c.params.get('state'))).toEqual(['starting', 'playing', 'paused', 'stopped'])
    expect(calls.every(c => c.params.get('ignoreScrobble') === 'true')).toBe(true)
    await report({ ...play, entryId: 'B', state: 'stopped', positionMs: 60000, listenedMs: 60000 })
    expect(calls.at(-1)!.method).toBe('scrobble')
    expect(calls.at(-1)!.params.get('time')).toBe('1200')
    expect(calls.filter(c => c.method === 'scrobble')).toHaveLength(1)
  })
})
