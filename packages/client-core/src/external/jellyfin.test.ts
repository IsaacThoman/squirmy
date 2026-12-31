import {
  AlbumDetail, ArtistDetail, HomeResponse, Lyrics, MixDetail, PlaybackDescriptor, PlaylistDetail, SearchResponse, TrackSummariesResponse,
} from '@squirmy/contracts'
import { describe, expect, it, vi } from 'vitest'
import type { FetchLike } from '../api/client.js'
import { externalIds, externalUser } from './identity.js'
import { createJellyfin, loginJellyfin, startJellyfinConnect } from './jellyfin.js'
import type { ExternalAuth, ExternalLogin, ExternalPlay } from './types.js'

const user = { Id: 'user', Name: 'Alex', ServerId: 'server', Policy: { EnableContentDownloading: true } }
const login = { User: user, AccessToken: 'secret-token', ServerId: 'server' }
const artist = { Id: 'artist', Type: 'MusicArtist', Name: 'River' }
const album = {
  Id: 'album', Name: 'Blue', Type: 'MusicAlbum', AlbumArtists: [artist], ProductionYear: 2024, ChildCount: 2,
  ImageTags: { Primary: 'cover&size' }, ProviderIds: { MusicBrainzReleaseGroup: 'release' },
}
const song = {
  Id: 'song', Name: 'Morning', Type: 'Audio', ArtistItems: [artist], Album: album.Name, AlbumId: album.Id, AlbumPrimaryImageTag: 'cover&size',
  RunTimeTicks: 400_000_000, IndexNumber: 2, ParentIndexNumber: 1, HasLyrics: true, CanDownload: true,
  NormalizationGain: -3.5, UserData: { IsFavorite: true, PlayCount: 2, LastPlayedDate: '2026-10-12T11:10:08.000Z' },
}
const other = { ...song, Name: 'Evening', Id: 'other', IndexNumber: 1 }
const playlist = { Id: 'list', Name: 'Daily', Type: 'Playlist', CanDelete: true, ChildCount: 3 }
const media = {
  Id: 'source', Container: 'flac', RunTimeTicks: song.RunTimeTicks, Size: 10_900_000, ETag: 'tag', SupportsDirectPlay: true,
  SupportsTranscoding: true, MediaStreams: [{ Type: 'Audio', Codec: 'flac', BitDepth: 24, SampleRate: 48000, BitRate: 980_000, Channels: 2 }],
}
const auth: ExternalAuth = {
  account: {
    kind: 'jellyfin', serverName: 'Server', serverId: 'server', userId: user.Id, username: user.Name,
    version: '12.4.0', deviceId: 'squirmy-device', libraryId: 'music', canDownload: true,
  }, token: login.AccessToken,
}
const baseUrl = 'https://music.test/proxy'
type Call = { path: string; url: URL; init: Parameters<FetchLike>[1] }
type Reply = { status?: number; data?: unknown }
type Handler = (call: Call) => Reply | undefined

function fixture(handle: Handler = () => undefined, credentials = auth) {
  const calls: Call[] = []
  const defaults: Record<string, unknown> = {
    '/System/Info/Public': { ServerName: 'Server', Id: 'server', Version: '12.4.0' },
    '/Users/AuthenticateByName': login, '/Users/AuthenticateWithQuickConnect': login,
    '/UserViews': { Items: [{ Name: 'Music', Id: 'music', CollectionType: 'music' }, { Name: 'Movies', Id: 'films', CollectionType: 'movies' }] },
    '/Users/Me': user, '/QuickConnect/Enabled': true, '/QuickConnect/Initiate': { Code: '045817', Secret: 'long & secret' },
    '/Items/song': song, '/Items/album': album, '/Items/artist': artist, '/Items/list': playlist,
    '/Items/song/PlaybackInfo': { MediaSources: [media], PlaySessionId: 'play-1' },
    '/Playlists/list': { OpenAccess: false, ItemIds: ['song', 'other', 'song'] },
    '/Playlists/list/Users/user': { CanEdit: true },
    '/Playlists/list/Items': { Items: [song, other, song].map(row => ({ ...row, PlaylistItemId: row.Id })) },
    '/Artists': { Items: [artist], TotalRecordCount: 1 }, '/Artists/artist/Similar': { Items: [] },
    '/Items/song/InstantMix': { Items: [song, other] },
    '/Genres': { Items: [{ Id: 'genre', Name: 'Pop', Type: 'MusicGenre', AlbumCount: 3 }] },
  }
  const fetch: FetchLike = async (raw, init) => {
    const url = new URL(raw)
    const path = url.pathname.slice('/proxy'.length)
    const call = { path, init, url }
    calls.push(call)
    let defaultReply = defaults[path]
    if (path === '/Items') {
      const kind = url.searchParams.get('includeItemTypes')
      const Items = kind === 'Audio' ? [song, other] : kind === 'MusicAlbum' ? [album] : [playlist]
      defaultReply = { Items, TotalRecordCount: Items.length }
    }
    const { status = 200, data } = handle(call) ?? { data: defaultReply }
    return { ok: status >= 200 && status < 300, status, statusText: '', text: async () => JSON.stringify(data) ?? '' }
  }
  const input: ExternalLogin = { baseUrl, fetch, username: user.Name, password: 'secret password', deviceId: auth.account.deviceId, randomUUID: () => 'uuid' }
  const onUnauthorized = vi.fn()
  const localUserId = externalUser(baseUrl, credentials.account).id
  const db = new Map<string, string>()
  const ids = externalIds(localUserId, { get: key => db.get(key) ?? null, set: (key, value) => db.set(key, value) })
  const api = createJellyfin({ ...input, ...credentials, ...ids, onUnauthorized, localUserId })
  return { ...api, ...ids, onUnauthorized, calls, input, localUserId, db }
}

describe('Jellyfin accounts', () => {
  it('carries cancellation through track, favorites and playlist reads', async () => {
    const { catalog, userdata, calls, id } = fixture()
    const signal = new AbortController().signal
    const lists = await userdata.playlists!({}, { signal })
    await userdata.playlist!(lists.items[0]!.id, { signal })
    await catalog.track!(id('track', song.Id), {}, { signal })
    const first = await userdata.likes!('track', { limit: 1 }, { signal })
    if (first.nextCursor) await userdata.likes!('track', { cursor: first.nextCursor }, { signal })
    for (const call of calls) expect(call.init.signal).toBe(signal)
  })

  it('discovers only music libraries and keeps credentials out of URLs and account records', async () => {
    const { input, calls } = fixture()
    const result = await loginJellyfin(input)
    expect(result).toMatchObject(auth)
    expect(result.account.libraries).toEqual([{ name: 'Music', id: 'music' }])
    expect(JSON.stringify(result.account)).not.toContain('secret')
    expect(calls.map(c => c.path)).toEqual(['/System/Info/Public', '/Users/AuthenticateByName', '/UserViews'])
    expect(calls.every(c => c.url.href.startsWith(baseUrl + '/') && !c.url.href.includes('secret'))).toBe(true)
    expect(calls[1]!.init).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'omit' })
    expect(JSON.parse(calls[1]!.init.body!)).toEqual({ Username: 'Alex', Pw: input.password })
    expect(calls[2]!.init.headers.Authorization).toContain('Token="secret-token"')
  })

  it('leaves the choice of multiple libraries to the listener', async () => {
    const { input } = fixture(({ path }) => path === '/UserViews' ? { data: { Items: [
      { Name: 'Kids', Id: 'kids', CollectionType: 'music' }, { Name: 'Family', Id: 'family', CollectionType: 'music' },
    ] } } : undefined)
    const { account } = await loginJellyfin(input)
    expect(account.libraryId).toBeUndefined()
    expect(account.libraries).toHaveLength(2)
  })

  it('handles Quick Connect, concurrent polls and one redemption without storing its secret', async () => {
    let approved = false
    const { input, calls } = fixture(({ path }) => path === '/QuickConnect/Connect' ? { data: { Authenticated: approved } } : undefined)
    const flow = await startJellyfinConnect(input)
    expect(JSON.stringify(flow)).toBe('{"code":"045817"}')
    expect(await flow.poll()).toBeNull()
    approved = true
    const [first, second] = await Promise.all([flow.poll(), flow.poll()])
    expect(first).toMatchObject(auth)
    expect(second).toBe(first)
    expect(await flow.poll()).toBeNull()
    const exchanges = calls.filter(call => call.path === '/Users/AuthenticateWithQuickConnect')
    expect(exchanges).toHaveLength(1)
    expect(JSON.parse(exchanges[0]!.init.body!)).toEqual({ Secret: 'long & secret' })
    expect(calls.find(call => call.path === '/QuickConnect/Connect')!.url.searchParams.get('secret')).toBe('long & secret')
  })

  it('distinguishes disabled and expired codes, without replaying a password', async () => {
    const disabled = fixture(({ path }) => path === '/QuickConnect/Enabled' ? { data: false } : undefined)
    await expect(startJellyfinConnect(disabled.input)).rejects.toMatchObject({ code: 'quick_connect_disabled' })
    const expired = fixture(({ path }) => path === '/QuickConnect/Connect' ? { status: 404 } : undefined)
    await expect((await startJellyfinConnect(expired.input)).poll()).rejects.toMatchObject({ code: 'quick_connect_expired' })
    expect(expired.calls.some(call => call.path.includes('Authenticate'))).toBe(false)
  })

  it('signs out a rejected login, a revoked token or a different identity', async () => {
    const refused = fixture(({ path }) => path === '/Users/AuthenticateByName' ? { data: { ...login, User: { ...user, Policy: { EnableMediaPlayback: false } } } } : undefined)
    await expect(loginJellyfin(refused.input)).rejects.toMatchObject({ status: 403 })
    expect(refused.calls.at(-1)?.path).toBe('/Sessions/Logout')
    for (const result of [{ status: 401 }, { data: { ...user, ServerId: 'changed' } }, { data: { ...user, Id: 'another' } }]) {
      const api = fixture(() => result)
      await expect(api.check()).rejects.toMatchObject({ status: 401 })
      expect(api.onUnauthorized).toHaveBeenCalledOnce()
    }
  })

  it('rejects a sign-in page, malformed items and network failures without returning raw credentials', async () => {
    const malformed = fixture(() => ({ data: 'Invalid password: secret' }))
    await expect(loginJellyfin(malformed.input)).rejects.toMatchObject({ code: 'invalid_response' })
    await expect(malformed.catalog.albums!()).rejects.toMatchObject({ code: 'invalid_response' })
    const badField = fixture(() => ({ data: { Items: [{ ...album, ProductionYear: 'not-a-number' }] } }))
    await expect(badField.catalog.albums!()).rejects.toMatchObject({ code: 'invalid_response' })
    const withPath = fixture(() => ({ data: { Items: [{ ...song, Path: '/srv/private/track.flac', ExtraSecret: 'nope' }] } }))
    expect(JSON.stringify(await withPath.catalog.tracks!())).not.toContain('/srv/private/')
    const offline = fixture(() => { throw new Error('secret-token') })
    await expect(offline.check()).rejects.toMatchObject({ code: 'network_error', message: expect.not.stringContaining('secret-token') })
  })
})

describe('Jellyfin library', () => {
  it('maps scoped catalog pages, artwork, history and favorites using the shared contracts', async () => {
    const api = fixture()
    const { catalog, calls } = api
    const { sections } = HomeResponse.parse(await catalog.home!())
    expect(sections.map(s => s.id)).toEqual(['jump-back-in', 'recently-added', 'most-played', 'favorites', 'playlists'])
    const parentIds = calls.filter(c => c.path === '/Items' && c.url.searchParams.get('includeItemTypes') !== 'Playlist')
    expect(parentIds.every(c => c.url.searchParams.get('parentId') === 'music')).toBe(true)
    const { library } = SearchResponse.parse(await api.search.find({ q: 'Morning' }))
    expect(library.top).toMatchObject({ type: 'track', id: api.id('track', song.Id) })
    const detail = AlbumDetail.parse(await catalog.album!(api.id('album', album.Id)))
    expect(detail.discs[0]!.tracks.map(t => t.title)).toEqual(['Evening', 'Morning'])
    expect(detail.artistCredit).toBe('River')
    expect(detail.artwork).toEqual(library.tracks[0]!.album?.artwork)
    const url = new URL(api.artwork(detail.artwork!.id, 600))
    expect(url.pathname).toEqual('/proxy/Items/album/Images/Primary')
    expect(url.searchParams.get('tag')).toBe('cover&size')
    expect(url.searchParams.get('maxWidth')).toBe('600')
    expect(url.href).not.toContain(login.AccessToken)
    const person = ArtistDetail.parse(await catalog.artist!(api.id('artist', artist.Id)))
    expect(person.releaseCount).toBe(1)
    expect(person.topTracks).toHaveLength(2)
    expect(await catalog.genres!()).toMatchObject({ items: [{ name: 'Pop', albumCount: 3 }] })
    const trackId = api.id('track', song.Id)
    expect((await api.userdata.history!()).items[0]!.playedAt).toBe(song.UserData.LastPlayedDate)
    const signal = { aborted: false }
    expect((await api.userdata.likes!('track', {}, { signal })).items[0]!.id).toBe(trackId)
    expect(calls.at(-1)!.init.signal).toBe(signal)
    await api.userdata.like!('track', trackId)
    await api.userdata.unlike!('track', trackId)
    expect(calls.slice(-2).map(c => [c.path, c.init.method])).toEqual([['/UserFavoriteItems/song', 'POST'], ['/UserFavoriteItems/song', 'DELETE']])
    const mix = MixDetail.parse(await api.radio!.trackMix!(trackId))
    expect(mix.tracks).toHaveLength(2)
    expect((await api.radio!.mix!(mix.id)).seed).toEqual({ id: trackId, type: 'track' })
  })

  it('keeps result order and repeated entries when hydrating a queue', async () => {
    const { id, catalog } = fixture()
    const tracks = ['other', 'song', 'gone', 'other'].map(key => ({ id: id('track', key) }))
    const answer = TrackSummariesResponse.parse(await catalog.trackSummaries!({ tracks }))
    expect(answer.requestedIds).toEqual([tracks[0]!.id, tracks[1]!.id, tracks[0]!.id])
    expect(answer.tracks.map(row => row.durationMs)).toEqual([40_000, 40_000, 40_000])
  })

  it('skips lost local IDs without losing neighboring tracks or making an unfiltered request', async () => {
    const { catalog, calls, id } = fixture()
    const valid = id('track', song.Id)
    const missing = { id: '00000000-0000-8000-8000-000000000000' }
    expect(await catalog.trackSummaries!({ tracks: [missing] })).toEqual({ tracks: [], requestedIds: [] })
    expect(calls).toHaveLength(0)
    const rows = await catalog.trackSummaries!({ tracks: [{ id: valid }, missing, { id: valid }] })
    expect(rows.requestedIds).toEqual([valid, valid])
    expect(calls[0]?.url.searchParams.get('ids')).toBe(song.Id)
  })

  it('keeps the parent cover for sparse Jellyfin songs and prefers individual covers during playback', async () => {
    const sparse = { ...song, AlbumId: undefined, Album: undefined, AlbumPrimaryImageTag: undefined }
    const distinct = { ...other, ImageTags: { Primary: 'exclusive' } }
    const { id, catalog, artwork } = fixture(({ path, url }) => {
      if (path === '/Items' && url.searchParams.get('includeItemTypes') === 'Audio') return { data: { Items: [sparse, distinct] } }
      if (path === '/Items/song') return { data: sparse }
    })
    const detail = await catalog.album!(id('album', album.Id))
    const [first, second] = detail.discs[0]!.tracks
    expect(second!.album).toMatchObject({ title: album.Name, artwork: detail.artwork })
    expect(new URL(artwork(first!.album!.artwork!.id, 300)).pathname).toBe('/proxy/Items/other/Images/Primary')
    expect((await catalog.track!(second!.id)).album).toEqual(second!.album)
    const { tracks } = await catalog.trackSummaries!({ tracks: [first!, second!] })
    expect(tracks.map(t => t.album)).toEqual([first!.album, second!.album])
  })

  it('uses song art on a Jellyfin album that has no primary image', async () => {
    const { id, catalog, artwork } = fixture(({ path }) => {
      if (path === '/Items/album') return { data: { ...album, ImageTags: {} } }
    })
    const detail = await catalog.album!(id('album', album.Id))
    expect(new URL(artwork(detail.artwork!.id, 300)).searchParams.get('tag')).toBe('cover&size')
  })

  it('uses one cached artwork ID when the item repeats its album image tag', async () => {
    const { id, catalog } = fixture(({ path }) => {
      if (path === '/Items/song') return { data: { ...song, ImageTags: album.ImageTags } }
    })
    const row = await catalog.track!(id('track', song.Id))
    expect(row.album?.artwork).toEqual((await catalog.albums!()).items[0]!.artwork)
  })

  it('restores a randomized mix and saves its displayed order in a single private playlist creation', async () => {
    const last = { ...song, Id: 'last', Name: 'Night' }
    const api = fixture(({ path }) => {
      if (path === '/Items/song/InstantMix') return { data: { Items: [last, other, song, last] } }
      if (path === '/Items') return { data: { Items: [other, song, last] } }
      if (path === '/Playlists') return { data: { Id: 'list' } }
    })
    const mix = await api.radio!.trackMix!(api.id('track', song.Id))
    expect(mix.tracks.map(t => t.title)).toEqual(['Morning', 'Night', 'Evening'])
    expect(await api.radio!.mix!(mix.id)).toEqual(mix)
    const snapshot = await api.radio!.snapshotMix!(mix.id, { name: 'Daily' })
    expect(snapshot.name).toBe('Daily')
    expect(api.calls.filter(c => c.path.endsWith('/InstantMix'))).toHaveLength(1)
    const writes = api.calls.filter(c => c.init.method === 'POST')
    expect(writes).toHaveLength(1)
    expect(JSON.parse(writes[0]!.init.body!)).toEqual({
      Name: 'Daily', UserId: 'user', MediaType: 'Audio', IsPublic: false, Ids: ['song', 'last', 'other'],
    })
  })

  it('pages albums using Jellyfin offsets with a stable selected view and genre', async () => {
    const { catalog, calls } = fixture(() => ({ data: { Items: [album], TotalRecordCount: 2 } }))
    const page = await catalog.albums!({ genre: 'R&B', sort: 'artist', limit: 1 })
    expect(page.nextCursor).toBe('1')
    expect((await catalog.albums!({ genre: 'R&B', limit: 1, cursor: '1' })).nextCursor).toBeNull()
    expect(calls[0]!.url.searchParams.get('genres')).toBe('R&B')
    expect(calls[1]!.url.searchParams.get('startIndex')).toBe('1')
  })

  it('pages albums by their latest song play, then appends unplayed albums in date-added order', async () => {
    const recent = { ...album, Name: 'Red', Id: 'red' }
    const older = { ...album, Name: 'Green', Id: 'green' }
    const earlier = '2025-10-12T11:10:08Z'
    const { libraryAlbums, calls } = fixture(({ path, url }) => {
      if (path !== '/Items') return
      const params = url.searchParams
      if (params.get('includeItemTypes') === 'Audio') {
        expect(params.get('sortBy')).toBe('DatePlayed')
        expect(params.get('isPlayed')).toBe('true')
        const Items = params.get('startIndex') === '0' ? [song] : [
          { ...other, UserData: { LastPlayedDate: earlier } },
          { ...song, AlbumId: older.Id, UserData: { LastPlayedDate: earlier } },
        ]
        return { data: { Items, TotalRecordCount: 3 } }
      }
      expect(params.get('genres')).toBe('Pop')
      const ids = params.get('ids')
      const Items = [recent, older, album].filter(row => !ids || ids.split(',').includes(row.Id))
      return { data: { Items, TotalRecordCount: Items.length } }
    })
    const first = await libraryAlbums!({ limit: 1, genre: 'Pop' })
    expect(first.items).toMatchObject([{ title: 'Blue', playedAt: song.UserData.LastPlayedDate }])
    const second = await libraryAlbums!({ limit: 2, genre: 'Pop', cursor: first.nextCursor! })
    expect(second.items).toMatchObject([{ title: 'Green', playedAt: earlier }, { title: 'Red', playedAt: null }])
    expect(second.nextCursor).toBeNull()
    expect(calls.filter(c => c.url.searchParams.get('isPlayed'))).toHaveLength(2)
    expect(await libraryAlbums!({ limit: 2, genre: 'Pop', cursor: first.nextCursor! })).toEqual(second)
  })

  it('bounds initial library requests when the listener plays many songs from the same album', async () => {
    const { calls, libraryAlbums } = fixture(({ url }) => {
      if (url.searchParams.get('includeItemTypes') !== 'Audio') return
      return { data: { Items: Array(64).fill(song), TotalRecordCount: 100_000 } }
    })
    const page = await libraryAlbums!()
    expect(page.items).toMatchObject([{ title: 'Blue' }])
    expect(page.nextCursor).toBeTruthy()
    expect(calls.filter(c => c.url.searchParams.get('isPlayed'))).toHaveLength(3)
    expect(calls.filter(c => c.url.searchParams.get('ids'))).toHaveLength(1)
  })

  function repeatedSongs() {
    const order = ['A', 'B', 'A', 'C', 'A']
    const { id, userdata, calls } = fixture(({ path, init }) => {
      if (path === '/Playlists/list/Items') {
        return { data: { Items: order.map(Id => ({ ...song, Id, PlaylistItemId: Id })) } }
      }
      if (path === '/Playlists/list') {
        if (init.method === 'POST') order.splice(0, order.length, ...JSON.parse(init.body!).Ids)
        return { data: { OpenAccess: false, ItemIds: order } }
      }
    })
    const key = id('playlist', playlist.Id)
    const readIds = async () => (await userdata.playlist!(key)).items.map(item => item.itemId)
    return { key, userdata, calls, order, readIds }
  }

  it('keeps the last copy when removals of the first two copies were queued by their original IDs', async () => {
    const { key, userdata, order, readIds } = repeatedSongs()
    const [first, b, middle, c, last] = await readIds()
    await userdata.removePlaylistItem!(key, first!)
    await userdata.removePlaylistItem!(key, middle!)
    expect(order).toEqual(['B', 'C', 'A'])
    expect(await readIds()).toEqual([b, c, last])
  })

  it('can undo a move across copies with the same PlaylistItemId and refuses stale removals after a remote change', async () => {
    const { key, userdata, calls, order, readIds } = repeatedSongs()
    const [first, b, middle, c, last] = await readIds()
    const saved = await userdata.movePlaylistItem!(key, { itemId: first!, toIndex: 4, anchor: { itemId: last!, side: 'after' } })
    expect(saved.items.map(item => item.itemId)).toEqual([b, middle, c, last, first])
    await userdata.movePlaylistItem!(key, {
      itemId: first!, toIndex: 0, anchor: { itemId: b!, side: 'before' }, expectedSource: { previousId: last },
    })
    expect(order).toEqual(['A', 'B', 'A', 'C', 'A'])
    order.shift()
    await expect(userdata.removePlaylistItem!(key, middle!)).rejects.toMatchObject({ code: 'playlist_changed' })
    expect(calls.filter(call => call.init.method === 'POST')).toHaveLength(2)
  })

  it('follows genuine Jellyfin entry IDs when two copies trade places remotely', async () => {
    const rows = [song, other, song].map((row, index) => ({ ...row, PlaylistItemId: String(index) }))
    const { id, userdata } = fixture(({ path }) => path === '/Playlists/list/Items' ? { data: { Items: rows } } : undefined)
    const key = id('playlist', playlist.Id)
    const before = await userdata.playlist!(key)
    rows.reverse()
    const after = await userdata.playlist!(key)
    expect(after.items.map(item => item.itemId)).toEqual(before.items.map(item => item.itemId).reverse())
  })

  it('orders rapid edits to the same Jellyfin playlist without delaying other playlists or reads', async () => {
    vi.useFakeTimers()
    try {
      const names = new Map([['list', 'Daily'], ['second', 'Weekly']])
      const writes: string[] = []
      const { id, userdata, calls } = fixture(({ path, init }) => {
        const key = path.split('/')[2]!
        if (!names.has(key)) return
        if (path === '/Items/' + key) return { data: { ...playlist, Id: key, Name: names.get(key) } }
        if (path === '/Playlists/' + key && init.method === 'POST') {
          const { Name } = JSON.parse(init.body!)
          writes.push(Name)
          names.set(key, Name)
          return { data: {} }
        }
        if (path === '/Playlists/second') return { data: { OpenAccess: false } }
        if (path === '/Playlists/second/Users/user') return { data: { CanEdit: true } }
      })
      const key = id('playlist', 'list')
      const first = userdata.updatePlaylist!(key, { name: 'First' })
      const second = userdata.updatePlaylist!(key, { name: 'Second' })
      await expect(first).resolves.toHaveProperty('name', 'First')
      await expect(userdata.updatePlaylist!(id('playlist', 'second'), { name: 'Other' })).resolves.toHaveProperty('name', 'Other')
      await expect(userdata.playlist!(key)).resolves.toHaveProperty('name', 'First')
      const reads = calls.length
      await vi.advanceTimersByTimeAsync(299)
      expect(calls).toHaveLength(reads)
      expect(writes).toEqual(['First', 'Other'])
      await vi.advanceTimersByTimeAsync(1)
      await expect(second).resolves.toHaveProperty('name', 'Second')
      expect(writes).toEqual(['First', 'Other', 'Second'])
    } finally { vi.useRealTimers() }
  })

  it('paces the first Jellyfin edit after creation and each chunk of a large append', async () => {
    vi.useFakeTimers()
    try {
      const { id, userdata, calls } = fixture(({ path }) => path === '/Playlists' ? { data: { Id: 'list' } } : undefined)
      const created = await userdata.createPlaylist!({ name: 'Daily' })
      const chunks = () => calls.filter(c => c.path === '/Playlists/list/Items' && c.init.method === 'POST')
        .map(c => c.url.searchParams.get('ids')!.split(',').length)
      const tracks = Array.from({ length: 81 }, (_, n) => ({ trackId: id('track', 'row-' + n) }))
      const adding = userdata.addPlaylistItems!(created.id, { tracks })
      await vi.advanceTimersByTimeAsync(299)
      expect(chunks()).toEqual([])
      await vi.advanceTimersByTimeAsync(300)
      expect(chunks()).toEqual([80])
      await vi.advanceTimersByTimeAsync(1)
      await adding
      expect(chunks()).toEqual([80, 1])
    } finally { vi.useRealTimers() }
  })

  it('reports a discarded Jellyfin rename and still lets the next edit proceed', async () => {
    vi.useFakeTimers()
    try {
      const { id, userdata } = fixture()
      const key = id('playlist', playlist.Id)
      await expect(userdata.updatePlaylist!(key, { name: 'Changed' })).rejects.toMatchObject({ code: 'playlist_changed' })
      const next = userdata.updatePlaylist!(key, { name: playlist.Name })
      await vi.advanceTimersByTimeAsync(300)
      await expect(next).resolves.toHaveProperty('name', playlist.Name)
    } finally { vi.useRealTimers() }
  })

  it('changes a single occurrence of a repeated playlist song and leaves visibility alone', async () => {
    const { id, userdata, calls, db } = fixture()
    const key = id('playlist', playlist.Id)
    const data = PlaylistDetail.parse(await userdata.playlist!(key))
    expect(data.artworks).toHaveLength(1)
    const ids = data.items.map(i => i.itemId)
    expect(new Set(ids).size).toBe(3)
    // Ephemeral playlist-entry IDs are computed locally without persisting to account storage.
    for (const itemId of ids) expect(db.has('id.' + itemId)).toBe(false)
    await userdata.movePlaylistItem!(key, { itemId: ids[2]!, toIndex: 1, anchor: { itemId: ids[1]!, side: 'before' } })
    await userdata.removePlaylistItem!(key, ids[2]!)
    const writes = calls.filter(c => c.init.method === 'POST')
    expect(writes.map(c => JSON.parse(c.init.body!))).toEqual([{ Ids: ['song', 'song', 'other'] }, { Ids: ['song', 'other'] }])
    await userdata.addPlaylistItems!(key, { tracks: [{ trackId: id('track', song.Id) }], skipDuplicates: true })
    expect(calls.filter(c => c.init.method === 'POST')).toHaveLength(2)
  })

  it('does not overwrite changed playlists or delete arbitrary library items', async () => {
    const changed = fixture(({ path }) => path === '/Playlists/list' ? { data: { OpenAccess: false, ItemIds: ['song', 'hidden'] } } : undefined)
    const key = changed.id('playlist', playlist.Id)
    const data = await changed.userdata.playlist!(key)
    await expect(changed.userdata.removePlaylistItem!(key, data.items[0]!.itemId)).rejects.toMatchObject({ code: 'playlist_changed' })
    await expect(changed.userdata.deletePlaylist!(changed.id('track', song.Id))).rejects.toMatchObject({ status: 404 })
    expect(changed.calls.every(c => c.init.method === 'GET')).toBe(true)
  })

  it('removes a batch of selected playlist occurrences with a single validated write', async () => {
    const { id, userdata, calls, removePlaylistItems } = fixture()
    const key = id('playlist', playlist.Id)
    const [first, , last] = (await userdata.playlist!(key)).items
    await expect(removePlaylistItems!(key, [first!.itemId, 'gone'])).rejects.toMatchObject({ code: 'playlist_changed' })
    await removePlaylistItems!(key, [last!.itemId, first!.itemId])
    const writes = calls.filter(call => call.init.method === 'POST')
    expect(writes.map(call => JSON.parse(call.init.body!))).toEqual([{ Ids: ['other'] }])
  })

  it('preserves collaborator permissions even when the playlist list reports CanDelete', async () => {
    const { id, userdata, calls, localUserId } = fixture(({ path }) => {
      if (path === '/Items/list') return { data: { ...playlist, CanDelete: false } }
      if (path === '/Playlists/list') return { data: { OpenAccess: true } }
    })
    const key = id('playlist', playlist.Id)
    expect(await userdata.playlist!(key)).toMatchObject({ isPublic: true, collaboratorRole: 'edit' })
    const summary = (await userdata.playlists!()).items[0]!
    expect(summary).toMatchObject({ isPublic: true, collaboratorRole: 'edit' })
    expect(summary.ownerId).not.toBe(localUserId)
    await expect(userdata.deletePlaylist!(key)).rejects.toMatchObject({ status: 403 })
    expect(calls.every(c => c.init.method === 'GET')).toBe(true)
  })
})

describe('Jellyfin media', () => {
  it('preserves lyric cues, offsets, pauses between words and translation lines', async () => {
    const api = fixture(() => ({ data: {
      Metadata: { Offset: 1_000_000 }, Lyrics: [
        { Text: 'Blue skies', Start: 20_000_000, Cues: [
          { Position: 0, EndPosition: 5, Start: 20_000_000, End: 26_000_000 },
          { Position: 5, EndPosition: 10, Start: 29_000_000, End: 34_000_000 },
        ] },
        { Text: 'Cielos azules', Start: 20_000_000, Cues: [] },
        { Text: 'Now the rain', Start: 100_000_000 },
      ],
    } }))
    const lyrics = Lyrics.parse(await api.catalog.lyrics!(api.id('track', 'song')))
    expect(lyrics.lines).toEqual([
      { text: 'Blue skies', startMs: 1900, translation: 'Cielos azules', words: [
        { text: 'Blue ', startMs: 1900, endMs: 2500 }, { text: 'skies', startMs: 2800, endMs: 3300 },
      ] },
      { text: 'Now the rain', startMs: 9900 },
    ])
    expect(lyrics.synced).toBe('[00:01.900]Blue skies\n[00:09.900]Now the rain')
  })

  it('distinguishes plain lyrics, no lyrics, and an unavailable server', async () => {
    const plain = fixture(() => ({ data: { Lyrics: [{ Text: 'One' }, { Text: 'Two' }] } }))
    const answer = Lyrics.parse(await plain.catalog.lyrics!(plain.id('track', 'song')))
    expect(answer).toMatchObject({ plain: 'One\nTwo', synced: null, lines: [] })
    for (const status of [404, 503]) {
      const missing = fixture(() => ({ status }))
      await expect(missing.catalog.lyrics!(missing.id('track', 'song'))).rejects.toMatchObject({ status })
    }
  })

  it('keeps a timed line even when its optional word metadata is incomplete', async () => {
    const api = fixture(() => ({ data: { Lyrics: [{ Text: 'Soft light', Start: 20_000_000, Cues: [{ Position: 0 }] }] } }))
    expect((await api.catalog.lyrics!(api.id('track', 'song'))).lines).toEqual([{ text: 'Soft light', startMs: 2000 }])
  })

  it('uses a direct stream for originals, a protected download for offline copies and real media metadata', async () => {
    const api = fixture()
    const trackId = api.id('track', 'song')
    const descriptor = PlaybackDescriptor.parse(await api.streaming.playback(trackId, { codecs: 'flac,mp3' }))
    expect(descriptor).toMatchObject({
      trackId, codec: 'flac', mime: 'audio/flac', sampleRate: 48000, lossless: true, durationMs: 40_000,
      bytes: media.Size, source: { channels: 2 }, normalization: { trackGainDb: -3.5 },
    })
    const target = new URL(descriptor.url)
    expect(target.pathname).toBe('/proxy/Audio/song/stream')
    expect(target.searchParams.get('Static')).toBe('true')
    expect(target.searchParams.get('ApiKey')).toBe(login.AccessToken)
    const download = PlaybackDescriptor.parse(await api.streaming.playback(trackId, { download: true }))
    expect(new URL(download.url).pathname).toBe('/proxy/Items/song/Download')
    expect(download.fileId).toBe(descriptor.fileId)
    expect(JSON.stringify([...api.db.entries()])).not.toContain(login.AccessToken)
  })

  it('keeps AAC in an MP4 container through download and converts an unsupported container', async () => {
    let Container = 'mov,mp4,m4a,3gp,3g2,mj2'
    const api = fixture(({ path }) => path.endsWith('/PlaybackInfo') ? { data: {
      MediaSources: [{ ...media, Container, MediaStreams: [{ Type: 'Audio', Codec: 'aac' }] }],
    } } : undefined)
    const trackId = api.id('track', 'song')
    expect(await api.streaming.playback(trackId, { download: true })).toMatchObject({ mime: 'audio/mp4', codec: 'aac', transcoded: false })
    Container = 'matroska,webm'
    expect(await api.streaming.playback(trackId)).toMatchObject({ mime: 'audio/mpeg', codec: 'mp3', transcoded: true })
  })

  it('requests a progressive transcode under the configured origin for unsupported codecs and bitrate caps', async () => {
    const api = fixture(({ path }) => path.endsWith('/PlaybackInfo') ? { data: {
      MediaSources: [{ ...media, TranscodingUrl: 'https://elsewhere.test/?ApiKey=old' }],
    } } : undefined)
    const trackId = api.id('track', 'song')
    const compressed = PlaybackDescriptor.parse(await api.streaming.playback(trackId, { quality: 'data_saver' }))
    expect(compressed).toMatchObject({
      codec: 'mp3', profile: 'mp3_192', transcodeReason: 'quality', bytes: null, bitrate: 192_000, source: { codec: 'flac' },
    })
    const fallback = await api.streaming.playback(trackId, { codecs: 'mp3', download: true })
    expect(fallback.transcodeReason).toBe('codec')
    expect(new URL(fallback.url).pathname).toBe('/proxy/Audio/song/stream.mp3')
    expect(fallback.url).not.toContain('elsewhere')
    expect(fallback.url).toContain('EnableAutoStreamCopy=false')
  })

  it('enforces download and transcode restrictions', async () => {
    const restricted = fixture(undefined, { ...auth, account: { ...auth.account, canDownload: false } })
    await expect(restricted.streaming.playback(restricted.id('track', 'song'), { download: true })).rejects.toMatchObject({ status: 403 })
    await expect(restricted.downloadFile!(restricted.id('track', 'song'))).rejects.toMatchObject({ status: 403 })
    expect(restricted.calls).toHaveLength(0)
    const api = fixture(({ path }) => path.endsWith('/PlaybackInfo')
      ? { data: { MediaSources: [{ ...media, SupportsTranscoding: false }] } }
      : { data: { ...song, CanDownload: false } })
    const trackId = api.id('track', 'song')
    await expect(api.streaming.playback(trackId, { intent: 'download' })).rejects.toMatchObject({ status: 403 })
    await expect(api.downloadFile!(trackId)).rejects.toMatchObject({ status: 403 })
    await expect(api.streaming.playback(trackId, { codecs: 'mp3' })).rejects.toMatchObject({ code: 'not_playable' })
  })

  it('downloads the original file even for codecs the player must transcode', async () => {
    const unsupported = { ...media, Container: 'ogg', MediaStreams: [{ Type: 'Audio', Codec: 'vorbis' }] }
    const api = fixture(({ path }) => {
      if (path === '/Items/song') return { data: { ...song, MediaSources: [unsupported] } }
      if (path.endsWith('/PlaybackInfo')) return { data: { MediaSources: [unsupported] } }
    })
    const id = api.id('track', song.Id)
    const file = PlaybackDescriptor.parse(await api.downloadFile!(id))
    expect(file).toMatchObject({ transcoded: false, codec: 'vorbis', profile: 'original', bytes: media.Size })
    expect(new URL(file.url).pathname).toBe('/proxy/Items/song/Download')
    expect(api.calls.map(call => call.path)).toEqual(['/Items/song'])
    expect(await api.streaming.playback(id, { download: true, codecs: 'mp3' })).toMatchObject({ transcoded: true, codec: 'mp3' })
  })

  it.each([true, false])('preserves a favorite changed to %s during playback across progress, pause and stop retries', async liked => {
    let value = !liked
    let fail = false
    const api = fixture(({ path, init }) => {
      if (path.startsWith('/Sessions/Playing/')) value = !liked
      if (path === '/UserFavoriteItems/song') {
        if (fail) return { status: 503 }
        value = init.method === 'POST'
      }
    })
    const trackId = api.id('track', 'song')
    const play: ExternalPlay = {
      entryId: 'entry', trackId, durationMs: 40_000, positionMs: 1000, listenedMs: 1000, startedAt: 100, state: 'playing',
    }
    const edit = liked ? api.userdata.like! : api.userdata.unlike!
    await Promise.all([api.report(play), edit('track', trackId), api.report({ ...play, state: 'paused' })])
    expect(value).toBe(liked)
    await api.report({ ...play, positionMs: 2000 })
    expect(value).toBe(liked)
    const stop = { ...play, state: 'stopped' as const }
    fail = true
    await expect(api.report(stop)).rejects.toMatchObject({ status: 503 })
    fail = false
    await api.report(stop)
    expect(value).toBe(liked)
    expect(api.calls.filter(c => c.path.endsWith('/Stopped'))).toHaveLength(1)
    const before = api.calls.length
    await api.report({ ...play, entryId: 'another' })
    await api.report({ ...stop, entryId: 'another' })
    expect(api.calls.slice(before).map(c => c.path)).toEqual(['/Sessions/Playing', '/Sessions/Playing/Stopped'])
  })

  it('correlates playback reports across a preload, a pause and a stop, and submits qualified offline plays once', async () => {
    let session = 0
    const api = fixture(({ path }) => path.endsWith('/PlaybackInfo')
      ? { data: { PlaySessionId: 'play-' + ++session, MediaSources: [media] } } : undefined)
    const trackId = api.id('track', 'song')
    const play: ExternalPlay = {
      entryId: 'entry1', trackId, durationMs: 40_000, positionMs: 0, listenedMs: 0,
      startedAt: Date.parse('2026-10-12T11:10:08.000Z'), state: 'playing',
    }
    await api.streaming.playback(trackId)
    await api.report(play)
    await api.streaming.playback(trackId, { intent: 'next' })
    await api.streaming.playback(trackId, { intent: 'cache' })
    await api.streaming.playback(trackId, { download: true })
    await api.report({ ...play, state: 'paused', positionMs: 8100 })
    await api.report({ ...play, state: 'stopped', positionMs: 38_000, listenedMs: 38_000 })
    await api.report({ ...play, entryId: 'entry2' })
    await api.report({ ...play, entryId: 'offline1', state: 'stopped', listenedMs: 12_000 })
    await api.report({ ...play, entryId: 'offline2', state: 'stopped', listenedMs: 24_000 })
    const calls = api.calls.filter(c => c.path.startsWith('/Sessions/') || c.path.startsWith('/UserPlayedItems/'))
    expect(calls.map(c => c.path)).toEqual([
      '/Sessions/Playing', '/Sessions/Playing/Progress', '/Sessions/Playing/Stopped', '/Sessions/Playing', '/UserPlayedItems/song',
    ])
    expect(calls.slice(0, 4).map(c => JSON.parse(c.init.body!).PlaySessionId)).toEqual(['play-1', 'play-1', 'play-1', 'play-2'])
    expect(JSON.parse(calls[1]!.init.body!)).toMatchObject({ PositionTicks: 81_000_000, IsPaused: true })
    expect(calls.at(-1)!.url.searchParams.get('datePlayed')).toBe('2026-10-12T11:10:08.000Z')
  })
})
