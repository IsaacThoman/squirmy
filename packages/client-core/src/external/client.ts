import {
  EqualizerProfileInput, parseUserSettings,
  LibraryItem, UpdateUserSettings, type EqualizerProfileChange, type LibraryPinKind, type UserSettings,
} from '@squirmy/contracts'
import { changeEqualizerProfiles, LIBRARY_PIN_LIMIT, LIKED_SONGS_ID } from '@squirmy/contracts/runtime'
import { ApiError, createUnvalidatedApiClient, type ApiClient, type FetchLike } from '../api/unvalidated.js'
import { externalIds, externalUser, type ExternalStorage } from './identity.js'
import { createEmby, loginEmby } from './emby.js'
import { createPlex, loginPlex } from './plex.js'
import { createJellyfin, loginJellyfin } from './jellyfin.js'
import { createSubsonic, loginSubsonic } from './subsonic.js'
import type { ExternalAuth, ExternalBackend, ExternalKind, ExternalLogin } from './types.js'
export { externalUser, type ExternalStorage }

export function loginExternal(kind: ExternalKind, input: ExternalLogin): Promise<ExternalAuth> {
  return { subsonic: loginSubsonic, jellyfin: loginJellyfin, emby: loginEmby, plex: loginPlex }[kind](input)
}

type Options = ExternalAuth & {
  baseUrl: string
  fetch: FetchLike
  randomUUID: () => string
  onUnauthorized?: () => void
  storage: ExternalStorage
}

function itemId(item: LibraryItem): string {
  switch (item.kind) {
    case 'album': return item.album.id
    case 'artist': return item.artist.id
    case 'playlist': return item.playlist.id
    case 'mix': return item.mix.id
    case 'liked': return LIKED_SONGS_ID
  }
}

const empty = async () => ({ items: [], nextCursor: null })

/**
 * The combined view reads albums in server order. Page the other sections independently so
 * a listener can start browsing before a large library has been indexed on the device.
 */
function library(api: ApiClient, storage: ExternalStorage, backend: ExternalBackend) {
  const pins = new Set((storage.get('pins') ?? '').split(',').filter(Boolean))
  const keyOf = (row: LibraryItem) => row.kind + ':' + itemId(row)
  const previews = new Map<string, LibraryItem>()
  try {
    for (const row of LibraryItem.array().parse(JSON.parse(storage.get('pinPreviews') ?? '[]'))) {
      if (pins.has(keyOf(row))) previews.set(keyOf(row), row)
    }
  } catch {
    // Old summaries can be replaced when their page is read again.
  }
  const save = () => storage.set('pinPreviews', JSON.stringify([...previews.values()]))
  backend.rememberPin = row => {
    if (!pins.has(keyOf(row))) return
    previews.set(keyOf(row), { ...row, pinned: true })
    save()
  }
  const pin = async (kind: LibraryPinKind, id: string, value: boolean) => {
    const key = kind + ':' + id
    if (value && !pins.has(key) && pins.size >= LIBRARY_PIN_LIMIT) throw new ApiError(409, 'too_many_pins', 'Unpin an item first.')
    pins.delete(key)
    if (value) pins.add(key)
    else if (previews.delete(key)) save()
    storage.set('pins', [...pins].join(','))
    return { ok: true as const }
  }

  const items: ApiClient['catalog']['items'] = async ({ sort = 'played', cursor, limit = 50, genre } = {}) => {
    const offset = cursor ? JSON.parse(cursor) as [string | null, string | null, string | null, string[]?] : undefined
    const albums = !offset || offset[0] !== null
    const artists = !genre && (!offset || offset[1] !== null)
    const playlists = !genre && (!offset || offset[2] !== null)
    const order = sort === 'played' ? 'recent' : sort
    const count = Math.max(1, Math.floor(limit / 4))
    const query = { cursor: offset?.[0] ?? undefined, limit: Math.max(1, limit - (artists ? count : 0) - (playlists ? count : 0)), genre }
    const albumPage: ReturnType<NonNullable<ExternalBackend['libraryAlbums']>> = !albums ? empty()
      : sort === 'played' && backend.libraryAlbums ? backend.libraryAlbums(query) : api.catalog.albums({ ...query, sort: order })
    const [a, b, c] = await Promise.all([
      albumPage,
      artists ? api.catalog.artists({ cursor: offset?.[1] ?? undefined, sort: order, limit: count }) : empty(),
      playlists ? api.userdata.playlists({ cursor: offset?.[2] ?? undefined, limit: count }) : empty(),
    ])
    const rows: LibraryItem[] = []
    const details = { pinned: false, playedAt: null }
    if (!cursor && !genre) rows.push({ kind: 'liked', ...details })
    for (const playlist of c.items) rows.push({ kind: 'playlist', playlist, ...details })
    for (const { playedAt = null, ...album } of a.items) rows.push({ kind: 'album', album, pinned: false, playedAt })
    for (const artist of b.items) rows.push({ kind: 'artist', artist, ...details })
    const promoted: LibraryItem[] = []
    if (!genre) {
      let changed = false
      for (const row of rows) {
        const key = keyOf(row)
        if (!pins.has(key)) continue
        row.pinned = true
        previews.set(key, row)
        changed = true
      }
      if (changed) save()
      if (!cursor) {
        for (const key of [...pins].reverse()) {
          const row = previews.get(key)
          if (row) promoted.push(row)
        }
      }
    } else {
      for (const row of rows) row.pinned = pins.has(keyOf(row))
    }
    rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.playedAt ?? '').localeCompare(a.playedAt ?? ''))
    const more = [a.nextCursor, b.nextCursor, c.nextCursor]
    // A browser reload can retain a pin without its preview. Only skip rows already shown.
    const shown = new Set(offset?.[3] ?? promoted.map(keyOf))
    const page = [...promoted, ...rows.filter(row => !shown.has(keyOf(row)))]
    return { items: page, nextCursor: more.some(Boolean) ? JSON.stringify([...more, [...shown]]) : null }
  }
  return { items, pin }
}

/** Shared music operations. Unsupported native operations fail locally, including uploads. */
export function createExternalClient(options: Options): ApiClient & { external: ExternalBackend } {
  const { account, storage } = options
  const user = externalUser(options.baseUrl, account)
  const backend = { subsonic: createSubsonic, jellyfin: createJellyfin, emby: createEmby, plex: createPlex }[account.kind]({
    ...options, localUserId: user.id, ...externalIds(user.id, storage),
  })
  const unsupported = (): never => { throw new ApiError(501, 'unsupported', 'This feature needs a Squirmy server.') }
  const api = createUnvalidatedApiClient({
    baseUrl: '', xhr: unsupported, formData: unsupported,
    fetch: async () => ({ ok: false, status: 501, statusText: 'This feature needs a Squirmy server.', text: async () => '' }),
  })
  const settings = (): UserSettings => {
    const saved = storage.get('settings')
    try {
      return parseUserSettings(saved ? JSON.parse(saved) : { libraryIncludesServerMusic: true })
    } catch {
      return parseUserSettings({ libraryIncludesServerMusic: true })
    }
  }
  const saveSettings = (value: UserSettings) => {
    storage.set('settings', JSON.stringify(value))
    return value
  }
  const editProfile = (change: EqualizerProfileChange) => {
    const current = settings()
    const result = changeEqualizerProfiles(current.equalizerProfiles ?? [], change, options.randomUUID)
    if ('status' in result) throw new ApiError(result.status, result.code, result.message)
    return saveSettings({ ...current, ...result })
  }
  api.auth.me = async () => { await backend.check(); return user }
  api.auth.logout = async () => { await backend.logout?.(); return { ok: true } }
  api.auth.setupStatus = async () => ({
    needsSetup: false, serverName: account.serverName, version: account.version, newAccounts: 'off', pendingMessage: '',
    wantlistEnabled: false, sharingEnabled: false, cachePinsEnabled: false, fileDownloads: account.canDownload ? 'all' : 'off',
    passkeysAvailable: false, ssoName: null, passwordLoginEnabled: true, supervised: false,
  })
  const { items, pin } = library(api, storage, backend)
  api.userdata = {
    ...api.userdata, settings: async () => settings(),
    updateSettings: async changes => saveSettings(parseUserSettings({ ...settings(), ...UpdateUserSettings.parse(changes) })),
    createEqualizerProfile: async input => editProfile({ kind: 'create', input: EqualizerProfileInput.parse(input) }),
    updateEqualizerProfile: async (id, input) => editProfile({ kind: 'update', id, input: EqualizerProfileInput.parse(input) }),
    deleteEqualizerProfile: async id => editProfile({ kind: 'delete', id }),
    pin: (kind, id) => pin(kind, id, true), unpin: (kind, id) => pin(kind, id, false),
    playlistFolders: async () => [], playlistCollaborators: async () => [], activity: async () => ({ items: [] }),
    cachePins: async () => ({ albumIds: [], playlistIds: [], trackIds: [] }),
    history: empty, blockedArtists: empty, wants: empty, ...backend.userdata,
  }
  const removePlaylist = backend.userdata.deletePlaylist
  if (removePlaylist) api.userdata.deletePlaylist = async id => {
    const result = await removePlaylist(id)
    await pin('playlist', id, false)
    return result
  }
  api.catalog = {
    ...api.catalog, items,
    trackVersions: async trackId => ({ trackId, versions: [], versionId: null, albumVersionId: null }),
    genreRecommendations: async () => ({ albums: [] }),
    artistRecommendations: async () => ({ artists: [] }),
    collectionAlbums: query => api.catalog.albums(query),
    collectionArtists: query => api.catalog.artists(query),
    collectionTracks: query => api.catalog.tracks(query),
    ...backend.catalog,
  }
  api.scrobble.status = async () => ({ services: [] })
  api.radio = { ...api.radio, mixes: empty, ...backend.radio }
  api.streaming = backend.streaming
  api.search = backend.search
  return { ...api, external: backend }
}
