import { HomeResponse, Lyrics, PlaybackDescriptor, PlaylistDetail, SearchResponse } from '@squirmy/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { FetchLike } from '../api/client.js'
import { createEmby, loginEmby } from './emby.js'
import { externalIds, externalUser } from './identity.js'
import type { ExternalAuth, ExternalLogin, ExternalPlay } from './types.js'

// Shapes from Emby Server 4.9.3.0. IDs are local to that server.
const baseUrl = 'https://music.test/proxy'
const user = { Id: 'u', Name: 'Sam', ServerId: 'server', Policy: { EnableContentDownloading: true } }
const auth: ExternalAuth = {
  account: {
    kind: 'emby', username: user.Name, userId: user.Id, deviceId: 'phone', serverId: 'server', serverName: 'Library',
    version: '4.9.3.0', libraryId: '3', canDownload: true,
  },
  token: 'session-token',
}
const album = { Id: '18', Type: 'MusicAlbum', Name: 'Prism', ChildCount: 1, ImageTags: { Primary: 'tag' } }
const lyrics = { Type: 'Subtitle', Index: 2, IsTextSubtitleStream: true, Codec: 'lrc', DeliveryUrl: 'https://elsewhere.invalid/' }
const source = {
  Id: 'mediasource_12', Container: 'flac', Size: 1495311, SupportsDirectPlay: true, SupportsTranscoding: true,
  MediaStreams: [{ Type: 'Audio', Codec: 'flac', BitDepth: 24, Channels: 2, BitRate: 122066, SampleRate: 44100 }, lyrics],
}
const song = {
  Id: '12', Type: 'Audio', Name: 'Moonlit', AlbumId: album.Id, Album: album.Name, AlbumPrimaryImageTag: 'tag',
  CanDownload: true, AlbumArtists: [{ Name: 'Solstice', Id: '17' }], RunTimeTicks: 980000000, MediaSources: [source],
  UserData: { LastPlayedDate: '2026-12-15T15:59:21.0000000Z', PlayCount: 2, IsFavorite: true },
}
const playlist = {
  Id: '31', Name: 'Sunrise', Type: 'Playlist', CanDelete: true, CanEditItems: true, CanManageAccess: true,
  ChildCount: 3, TagItems: [{ Id: 1, Name: 'Bright' }], Overview: 'Morning songs',
}
const slots = ['4', '5', '6'].map(PlaylistItemId => ({ ...song, PlaylistItemId }))
const play: ExternalPlay = {
  entryId: 'entry', trackId: '', state: 'playing', positionMs: 0, listenedMs: 0,
  durationMs: 98000, startedAt: Date.parse('2026-12-15T15:59:21.123Z'),
}
const rows = (...Items: unknown[]) => ({ Items, TotalRecordCount: Items.length })
type Call = { path: string; url: URL; init: Parameters<FetchLike>[1] }
type Reply = { status?: number; data?: unknown; rawText?: string }
function setup(handle: (call: Call) => Reply | undefined = () => undefined, credentials = auth) {
  const calls: Call[] = []
  const defaults: Record<string, unknown> = {
    '/System/Info/Public': { ServerName: 'Library', Id: 'server', Version: '4.9.3.0' },
    '/Users/AuthenticateByName': { User: user, AccessToken: auth.token, ServerId: 'server' },
    '/Users/u': user, '/Users/u/Views': rows({ Id: '3', Name: 'Music', CollectionType: 'music' }, { Id: '5', Name: 'Movies', CollectionType: 'movies' }),
    '/Users/u/Items/12': song, '/Users/u/Items/31': playlist, '/Playlists': { Id: '31' },
    '/Playlists/31/Items': rows(...slots),
    '/Items/12/PlaybackInfo': { MediaSources: [source], PlaySessionId: 'session' },
    '/Items/12/mediasource_12/Subtitles/2/Stream.js': { TrackEvents: [
      { Text: 'Bright moon', StartPositionTicks: 5000000 }, { Text: 'Lights the way', StartPositionTicks: 52000000 },
    ] },
    '/Artists': rows(), '/MusicGenres': rows({ Id: '19', Name: 'Pop', Type: 'MusicGenre' }),
  }
  const fetch: FetchLike = async (raw, init) => {
    const url = new URL(raw)
    const path = url.pathname.slice('/proxy/emby'.length)
    const call = { path, init, url }
    calls.push(call)
    const kind = url.searchParams.get('includeItemTypes')
    const reply = path === '/Items' ? rows(kind === 'Playlist' ? playlist : kind === 'MusicAlbum' ? album : song) : defaults[path]
    const { status = 200, data, rawText } = handle(call) ?? { data: reply }
    return { ok: status >= 200 && status < 300, status, statusText: '', text: async () => rawText ?? JSON.stringify(data) ?? '' }
  }
  const input: ExternalLogin = { baseUrl, username: user.Name, password: '', deviceId: 'phone', fetch, randomUUID: () => 'uuid' }
  const localUserId = externalUser(baseUrl, credentials.account).id
  const db = new Map<string, string>()
  const ids = externalIds(localUserId, { get: key => db.get(key) ?? null, set: (key, value) => db.set(key, value) })
  const onUnauthorized = vi.fn()
  const api = createEmby({ ...input, ...credentials, ...ids, onUnauthorized, localUserId })
  return { ...api, input, calls, onUnauthorized, localUserId, db, trackId: ids.id('track', song.Id), listId: ids.id('playlist', playlist.Id) }
}

describe('Emby music accounts', () => {
  it('supports empty passwords and a reverse proxy with or without /emby', async () => {
    const { input, calls, check, logout } = setup()
    expect(await loginEmby({ ...input, baseUrl: baseUrl + '/emby/' })).toMatchObject(auth)
    await check()
    await logout!()
    expect(calls.map(c => c.path)).toEqual(['/System/Info/Public', '/Users/AuthenticateByName', '/Users/u/Views', '/Users/u', '/Sessions/Logout'])
    expect(calls.every(c => c.url.href.startsWith(baseUrl + '/emby/') && !c.url.href.includes(auth.token))).toBe(true)
    expect(calls[1]!.init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' })
    expect(JSON.parse(calls[1]!.init.body!)).toEqual({ Username: 'Sam', Pw: '' })
    expect(calls[2]!.init.headers.Authorization).toContain('Token="session-token"')
  })

  it('rejects disabled playback, releases the new session, and detects changed identities', async () => {
    const { input, calls, check, onUnauthorized } = setup(({ path }) => {
      if (path === '/Users/AuthenticateByName') return { data: { User: { ...user, Policy: { EnableMediaPlayback: false } }, AccessToken: 'session' } }
      if (path === '/Users/u') return { data: { ...user, Id: 'different' } }
    })
    await expect(loginEmby(input)).rejects.toMatchObject({ status: 403 })
    expect(calls.at(-1)!.path).toBe('/Sessions/Logout')
    await expect(check()).rejects.toMatchObject({ status: 401 })
    expect(onUnauthorized).toHaveBeenCalledOnce()
  })

  it('uses Emby history and playlist fields, keeps the selected music view, and returns public artwork', async () => {
    const { catalog, search, userdata, artwork, calls } = setup()
    const home = HomeResponse.parse(await catalog.home!())
    expect(home.sections.map(s => s.id)).toContain('jump-back-in')
    const found = SearchResponse.parse(await search.find({ q: 'Moonlit', offset: 10 }))
    expect(found.library.tracks[0]?.title).toBe('Moonlit')
    const cover = found.library.tracks[0]!.album!.artwork!
    expect(artwork(cover.id, 160)).toBe(baseUrl + '/emby/Items/18/Images/Primary?tag=tag&maxWidth=160&maxHeight=160&format=jpg')
    expect((await catalog.genres!()).items[0]?.name).toBe('Pop')
    expect((await userdata.history!()).items[0]?.playedAt).toBe(song.UserData.LastPlayedDate)
    const audios = calls.filter(c => c.url.searchParams.get('includeItemTypes') === 'Audio')
    expect(audios.every(c => c.url.searchParams.get('fields')?.includes('UserDataLastPlayedDate'))).toBe(true)
    expect(audios.every(c => c.url.searchParams.get('parentId') === '3')).toBe(true)
    expect(audios.some(c => c.url.searchParams.get('startIndex') === '10')).toBe(true)
    const playlists = calls.filter(c => c.url.searchParams.get('includeItemTypes') === 'Playlist')
    expect(playlists.length).toBeGreaterThan(0)
    expect(playlists.every(c => !c.url.searchParams.has('mediaTypes') && c.url.searchParams.get('fields')?.includes('ShareLevel'))).toBe(true)
  })
})

describe('Emby media', () => {
  it('uses server-provided text subtitle cues for synced lyrics and ignores external delivery URLs', async () => {
    const { catalog, trackId, calls } = setup()
    const result = Lyrics.parse(await catalog.lyrics!(trackId))
    expect(result.lines).toEqual([{ startMs: 500, text: 'Bright moon' }, { startMs: 5200, text: 'Lights the way' }])
    expect(result.plain).toBe('Bright moon\nLights the way')
    expect(calls.map(c => c.path)).toEqual(['/Users/u/Items/12', '/Items/12/mediasource_12/Subtitles/2/Stream.js'])
    expect(calls.every(c => c.url.origin === 'https://music.test')).toBe(true)
  })

  it('reads the byte order mark preserved by iOS on Emby subtitle responses', async () => {
    const { catalog, trackId } = setup(({ path }) => path.endsWith('/Stream.js')
      ? { rawText: '\uFEFF' + JSON.stringify({ TrackEvents: [{ Text: 'Beginning', StartPositionTicks: 0 }] }) }
      : undefined)
    expect((await catalog.lyrics!(trackId)).lines).toEqual([{ startMs: 0, text: 'Beginning' }])
  })

  it('reads embedded plain lyrics without a stream request and treats absent lyrics as missing', async () => {
    const embedded = setup(() => ({ data: { MediaStreams: [{ Type: 'Subtitle', Codec: 'text', Extradata: 'One\nTwo' }] } }))
    expect(await embedded.catalog.lyrics!(embedded.trackId)).toMatchObject({ plain: 'One\nTwo', synced: null, lines: [] })
    expect(embedded.calls).toHaveLength(1)
    const none = setup(() => ({ data: { MediaStreams: [{ Type: 'Audio' }] } }))
    await expect(none.catalog.lyrics!(none.trackId)).rejects.toMatchObject({ status: 404 })
  })

  it('uses api_key for streams, transcodes and downloads and never stores media credentials as IDs', async () => {
    const { trackId, streaming, downloadFile, db } = setup()
    const direct = PlaybackDescriptor.parse(await streaming.playback(trackId))
    const mp3 = PlaybackDescriptor.parse(await streaming.playback(trackId, { codecs: 'mp3', quality: 'data_saver' }))
    const offline = PlaybackDescriptor.parse(await streaming.playback(trackId, { intent: 'download' }))
    const file = PlaybackDescriptor.parse(await downloadFile!(trackId))
    expect([direct, mp3, offline, file].map(d => new URL(d.url).pathname)).toEqual(
      ['Audio/12/stream', 'Audio/12/stream.mp3', 'Items/12/Download', 'Items/12/Download'].map(p => '/proxy/emby/' + p),
    )
    for (const d of [direct, mp3, offline, file]) expect(new URL(d.url).searchParams.get('api_key')).toBe(auth.token)
    expect(mp3).toMatchObject({ transcoded: true, codec: 'mp3', bitrate: 192000 })
    expect([...db.values()].join()).not.toContain(auth.token)
  })

  it('enforces download permissions before issuing requests and again on the specific file', async () => {
    const blocked = setup(undefined, { ...auth, account: { ...auth.account, canDownload: false } })
    await expect(blocked.streaming.playback(blocked.trackId, { intent: 'download' })).rejects.toMatchObject({ status: 403 })
    await expect(blocked.downloadFile!(blocked.trackId)).rejects.toMatchObject({ status: 403 })
    expect(blocked.calls).toHaveLength(0)
    const denied = setup(({ path }) => path === '/Users/u/Items/12' ? { data: { ...song, CanDownload: false } } : undefined)
    await expect(denied.downloadFile!(denied.trackId)).rejects.toMatchObject({ status: 403 })
  })

  it('reports live playback and favorites and replays offline listens in Emby UTC format', async () => {
    const { report, userdata, trackId, calls } = setup()
    await report({ ...play, trackId })
    await userdata.like!('track', trackId)
    await report({ ...play, trackId, state: 'paused' })
    await report({ ...play, trackId, state: 'stopped' })
    await userdata.unlike!('track', trackId)
    await report({ ...play, trackId, entryId: 'offline', state: 'stopped', listenedMs: 51000 })
    expect(calls.map(c => c.path)).toEqual([
      '/Sessions/Playing', '/Users/u/FavoriteItems/12', '/Sessions/Playing/Progress', '/Sessions/Playing/Stopped',
      '/Users/u/FavoriteItems/12', '/Users/u/PlayedItems/12',
    ])
    expect(calls[4]!.init.method).toBe('DELETE')
    expect(calls.at(-1)!.url.searchParams.get('datePlayed')).toBe('20261215155921')
  })
})

describe('Emby playlist operations', () => {
  it('applies and clears Emby playlist descriptions through the item metadata endpoint', async () => {
    const { userdata, calls, listId } = setup()
    await userdata.createPlaylist!({ name: 'Sunrise', description: 'Quiet mornings' })
    await userdata.updatePlaylist!(listId, { description: null })
    const edits = calls.filter(c => c.path === '/Items/31').map(c => JSON.parse(c.init.body!))
    expect(edits).toMatchObject([
      { Name: 'Sunrise', Overview: 'Quiet mornings', TagItems: playlist.TagItems },
      { Name: 'Sunrise', Overview: null, TagItems: playlist.TagItems },
    ])
  })

  it('creates, renames preserving metadata, appends and deletes a playlist', async () => {
    const { userdata, trackId, listId, calls, localUserId } = setup()
    expect(await userdata.createPlaylist!({ name: 'A & B' })).toMatchObject({ id: listId, ownerId: localUserId })
    expect(calls[0]!.url.searchParams.get('name')).toBe('A & B')
    expect(calls[0]!.init.body).toBeUndefined()
    await userdata.updatePlaylist!(listId, { name: 'New' })
    const edit = calls.find(c => c.path === '/Items/31')!
    expect(JSON.parse(edit.init.body!)).toMatchObject({ Name: 'New', Overview: playlist.Overview, TagItems: playlist.TagItems })
    await userdata.addPlaylistItems!(listId, { tracks: [{ trackId }, { trackId }] })
    expect(calls.find(c => c.path === '/Playlists/31/Items' && c.init.method === 'POST')!.url.searchParams.get('ids')).toBe('12,12')
    await userdata.deletePlaylist!(listId)
    expect(calls.at(-1)).toMatchObject({ path: '/Items/31', init: { method: 'DELETE' } })
  })

  it('edits duplicate entries by their unique slot and sends one batch removal', async () => {
    const { userdata, listId, calls, removePlaylistItems, db } = setup()
    const list = PlaylistDetail.parse(await userdata.playlist!(listId))
    const ids = list.items.map(i => i.itemId)
    expect(new Set(ids).size).toBe(3)
    // Emby keeps slot IDs in memory per playlist read instead of writing them to persistent storage.
    for (const itemId of ids) expect(db.has('id.' + itemId)).toBe(false)
    await userdata.movePlaylistItem!(listId, { itemId: ids[2]!, toIndex: 0 })
    await removePlaylistItems!(listId, [ids[1]!, ids[2]!])
    const mutations = calls.filter(c => c.init.method !== 'GET')
    expect(mutations.map(c => c.path)).toEqual(['/Playlists/31/Items/6/Move/0', '/Playlists/31/Items'])
    expect(mutations[1]!.url.searchParams.get('entryIds')).toBe('5,6')
    await expect(removePlaylistItems!(listId, ['unknown'])).rejects.toMatchObject({ code: 'playlist_changed' })
  })

  it('allows an editor to add songs but prevents owner actions, and protects read-only playlists', async () => {
    const limited = (edit: boolean) => setup(({ path }) => path === '/Users/u/Items/31'
      ? { data: { ...playlist, CanDelete: false, CanManageAccess: false, CanEditItems: edit } } : undefined)
    const editor = limited(true)
    await editor.userdata.addPlaylistItems!(editor.listId, { tracks: [{ trackId: editor.trackId }] })
    await expect(editor.userdata.deletePlaylist!(editor.listId)).rejects.toMatchObject({ status: 403 })
    const reader = limited(false)
    await expect(reader.userdata.addPlaylistItems!(reader.listId, { tracks: [{ trackId: reader.trackId }] })).rejects.toMatchObject({ status: 403 })
    expect(reader.calls.every(c => c.init.method === 'GET')).toBe(true)
  })
})
