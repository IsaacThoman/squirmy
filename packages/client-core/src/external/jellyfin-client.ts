import { z } from 'zod'
import type { AlbumSummary, ArtistSummary, Artwork, Page, PageQuery, TrackSummary } from '@squirmy/contracts'
import { ApiError, type CallOptions, type FetchLike } from '../api/unvalidated.js'
import { trackAlbums } from './helpers.js'
import type { ExternalAuth, ExternalLogin, ExternalOptions } from './types.js'

type Query = Record<string, string | number | boolean | undefined>
type Request = CallOptions & { method?: 'POST' | 'DELETE'; body?: unknown; query?: Query }

export function queryString(query: Query) {
  const parts = Object.entries(query).flatMap(([key, value]) => value === undefined ? [] : [key + '=' + encodeURIComponent(value)])
  return parts.length ? '?' + parts.join('&') : ''
}

const text = z.string().nullish()
const bool = z.boolean().nullish()
const user = z.object({
  Id: z.string().min(1), Name: z.string(), ServerId: text,
  Policy: z.object({ EnableContentDownloading: bool, EnableMediaPlayback: bool }).nullish(),
})
const loginResponse = z.object({ AccessToken: z.string().min(1), User: user, ServerId: text })
const server = z.object({ Id: text, ServerName: text, Version: z.string().min(1) })
const views = z.object({ Items: z.array(z.object({ Id: z.string(), Name: z.string(), CollectionType: text })) })
const quickConnect = z.object({ Code: z.string().min(1), Secret: z.string().min(1) })
const connection = z.object({ Authenticated: z.boolean() })

// Jellyfin uses nullable, case-sensitive fields. Strip server filesystem paths, media URLs and
// the rest of the raw item before it reaches any client state.
type Obj = Record<string, unknown>
type JellyfinRef = { Id: string; Name: string }

export type JellyfinItem = {
  Id: string; Name: string; Type: string
  Album?: string | null; AlbumId?: string | null; AlbumArtist?: string | null
  Artists?: string[] | null; AlbumArtists?: JellyfinRef[] | null; ArtistItems?: JellyfinRef[] | null
  ImageTags?: { Primary?: string | null } | null; AlbumPrimaryImageTag?: string | null
  ProviderIds?: Record<string, string | null | undefined> | null
  Genres?: string[] | null; Studios?: { Name?: string | null }[] | null
  ChildCount?: number | null; AlbumCount?: number | null; Overview?: string | null
  PremiereDate?: string | null; ProductionYear?: number | null; SortName?: string | null
  RunTimeTicks?: number | null; IndexNumber?: number | null; ParentIndexNumber?: number | null
  HasLyrics?: boolean | null; OfficialRating?: string | null
  DateCreated?: string | null; DateLastMediaAdded?: string | null; PlaylistItemId?: string | null
  CanDelete?: boolean | null; CanEditItems?: boolean | null; CanManageAccess?: boolean | null
  CanDownload?: boolean | null; PlayAccess?: string | null
  NormalizationGain?: number | null; AlbumNormalizationGain?: number | null
  UserData?: { IsFavorite?: boolean | null; LastPlayedDate?: string | null; PlayCount?: number | null } | null
}

export type JellyfinItemResult = { Items: JellyfinItem[]; TotalRecordCount?: number | null }

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const fail = (): never => { throw new TypeError('Invalid Jellyfin response') }

function nullishString(v: unknown): string | null | undefined {
  if (v === undefined || v === null || typeof v === 'string') return v
  return fail()
}

function nullishNumber(v: unknown): number | null | undefined {
  if (v === undefined || v === null) return v
  if (typeof v === 'number' && Number.isFinite(v)) return v
  return fail()
}

function nullishBool(v: unknown): boolean | null | undefined {
  if (v === undefined || v === null || typeof v === 'boolean') return v
  return fail()
}

function nullishStrings(v: unknown): string[] | null | undefined {
  if (v === undefined || v === null) return v
  if (!Array.isArray(v)) return fail()
  const out = new Array<string>(v.length)
  for (let i = 0; i < v.length; i += 1) {
    const item = v[i]
    if (typeof item !== 'string') return fail()
    out[i] = item
  }
  return out
}

function nullishRefs(v: unknown): JellyfinRef[] | null | undefined {
  if (v === undefined || v === null) return v
  if (!Array.isArray(v)) return fail()
  const out = new Array<JellyfinRef>(v.length)
  for (let i = 0; i < v.length; i += 1) {
    const item = v[i]
    if (!isObj(item) || typeof item.Id !== 'string' || item.Id.length === 0 || typeof item.Name !== 'string') return fail()
    out[i] = { Id: item.Id, Name: item.Name }
  }
  return out
}

function nullishImageTags(v: unknown): { Primary?: string | null } | null | undefined {
  if (v === undefined || v === null) return v
  if (!isObj(v)) return fail()
  return { Primary: nullishString(v.Primary) }
}

function nullishProviderIds(v: unknown): Record<string, string | null | undefined> | null | undefined {
  if (v === undefined || v === null) return v
  if (!isObj(v)) return fail()
  const out: Record<string, string | null | undefined> = {}
  for (const key in v) {
    if (Object.prototype.hasOwnProperty.call(v, key)) out[key] = nullishString(v[key])
  }
  return out
}

function nullishStudios(v: unknown): { Name?: string | null }[] | null | undefined {
  if (v === undefined || v === null) return v
  if (!Array.isArray(v)) return fail()
  const out = new Array<{ Name?: string | null }>(v.length)
  for (let i = 0; i < v.length; i += 1) {
    const item = v[i]
    if (!isObj(item)) return fail()
    out[i] = { Name: nullishString(item.Name) }
  }
  return out
}

function nullishUserData(v: unknown): JellyfinItem['UserData'] {
  if (v === undefined || v === null) return v
  if (!isObj(v)) return fail()
  return {
    IsFavorite: nullishBool(v.IsFavorite),
    LastPlayedDate: nullishString(v.LastPlayedDate),
    PlayCount: nullishNumber(v.PlayCount),
  }
}

export function parseJellyfinItem(raw: unknown): JellyfinItem {
  if (!isObj(raw)) return fail()
  if (typeof raw.Id !== 'string' || raw.Id.length === 0 || typeof raw.Name !== 'string' || typeof raw.Type !== 'string') return fail()
  return {
    Id: raw.Id, Name: raw.Name, Type: raw.Type,
    Album: nullishString(raw.Album), AlbumId: nullishString(raw.AlbumId), AlbumArtist: nullishString(raw.AlbumArtist),
    Artists: nullishStrings(raw.Artists), AlbumArtists: nullishRefs(raw.AlbumArtists), ArtistItems: nullishRefs(raw.ArtistItems),
    ImageTags: nullishImageTags(raw.ImageTags), AlbumPrimaryImageTag: nullishString(raw.AlbumPrimaryImageTag),
    ProviderIds: nullishProviderIds(raw.ProviderIds),
    Genres: nullishStrings(raw.Genres), Studios: nullishStudios(raw.Studios),
    ChildCount: nullishNumber(raw.ChildCount), AlbumCount: nullishNumber(raw.AlbumCount),
    Overview: nullishString(raw.Overview), PremiereDate: nullishString(raw.PremiereDate),
    ProductionYear: nullishNumber(raw.ProductionYear), SortName: nullishString(raw.SortName),
    RunTimeTicks: nullishNumber(raw.RunTimeTicks), IndexNumber: nullishNumber(raw.IndexNumber),
    ParentIndexNumber: nullishNumber(raw.ParentIndexNumber), HasLyrics: nullishBool(raw.HasLyrics),
    OfficialRating: nullishString(raw.OfficialRating), DateCreated: nullishString(raw.DateCreated),
    DateLastMediaAdded: nullishString(raw.DateLastMediaAdded), PlaylistItemId: nullishString(raw.PlaylistItemId),
    CanDelete: nullishBool(raw.CanDelete), CanEditItems: nullishBool(raw.CanEditItems),
    CanManageAccess: nullishBool(raw.CanManageAccess), CanDownload: nullishBool(raw.CanDownload),
    PlayAccess: nullishString(raw.PlayAccess), NormalizationGain: nullishNumber(raw.NormalizationGain),
    AlbumNormalizationGain: nullishNumber(raw.AlbumNormalizationGain), UserData: nullishUserData(raw.UserData),
  }
}

function parseJellyfinItemLoose(raw: unknown): JellyfinItem & Record<string, unknown> {
  const parsed = parseJellyfinItem(raw)
  return { ...(raw as Obj), ...parsed }
}

export function parseJellyfinItemResult(raw: unknown): JellyfinItemResult {
  if (!isObj(raw) || !Array.isArray(raw.Items)) return fail()
  const src = raw.Items
  const Items = new Array<JellyfinItem>(src.length)
  for (let i = 0; i < src.length; i += 1) Items[i] = parseJellyfinItem(src[i])
  return { Items, TotalRecordCount: nullishNumber(raw.TotalRecordCount) }
}

export const jellyfinItem = {
  parse: parseJellyfinItem,
  loose: () => ({ parse: parseJellyfinItemLoose }),
}

export const itemResult = {
  parse: parseJellyfinItemResult,
}
const fields = 'Genres,ChildCount,ProviderIds,PlayAccess,DateCreated,CanDelete'
export const ticksMs = (ticks?: number | null) => Math.max(0, Math.round((ticks ?? 0) / 10_000))

type Connection = Pick<ExternalLogin, 'baseUrl' | 'deviceId' | 'fetch'>
type Kind = 'emby' | 'jellyfin'
const service = (kind: Kind) => kind === 'emby' ? 'Emby' : 'Jellyfin'

function client(input: Connection & { token?: string; onUnauthorized?: () => void }, kind: Kind = 'jellyfin') {
  const name = service(kind)
  const baseUrl = input.baseUrl.replace(/\/+$/, '')
  const authorized = input.token ? ', Token="' + encodeURIComponent(input.token) + '"' : ''
  const authorization = 'MediaBrowser Client="Squirmy", Device="Squirmy", DeviceId="' + encodeURIComponent(input.deviceId) + '", Version="1.0"' + authorized
  return async function request<T>(path: string, schema: { parse(data: unknown): T }, options: Request = {}): Promise<T> {
    const { method = 'GET', query = {}, body, signal } = options
    let response: Awaited<ReturnType<FetchLike>>, raw: string
    try {
      // A 307 redirect can repeat the password or a Quick Connect secret at a new origin.
      const init: Parameters<FetchLike>[1] = {
        method, credentials: 'omit', signal, redirect: 'error',
        headers: { Accept: 'application/json', Authorization: authorization, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }
      response = await input.fetch(baseUrl + path + queryString(query), init)
      // Emby's subtitle JSON starts with a UTF-8 BOM. React Native preserves it
      // in response.text(), unlike browser and Node fetch, and JSON.parse rejects it.
      raw = (await response.text()).replace(/^\uFEFF/, '')
    } catch {
      throw new ApiError(0, 'network_error', 'Couldn’t reach the ' + name + ' server.')
    }
    if (response.status === 401) {
      if (input.token) input.onUnauthorized?.()
      throw new ApiError(401, input.token ? 'unauthorized' : 'invalid_credentials', input.token ? 'Sign in to ' + name + ' again.' : 'Check your ' + name + ' username and password.')
    }
    if (response.status === 403) throw new ApiError(403, 'forbidden', 'Your ' + name + ' account doesn’t have permission to do that.')
    if (response.status === 404) throw new ApiError(404, 'not_found', 'This item isn’t available on ' + name + '.')
    if (!response.ok) throw new ApiError(response.status, 'http_' + response.status, name + ' couldn’t complete the request (HTTP ' + response.status + ').')
    try {
      return schema.parse(raw ? JSON.parse(raw) : null)
    } catch {
      throw new ApiError(502, 'invalid_response', 'The server didn’t return a valid ' + name + ' response.')
    }
  }
}

export const loginJellyfin = (input: ExternalLogin) => loginMediaBrowser(input, 'jellyfin')

export async function loginMediaBrowser(input: ExternalLogin, kind: Kind): Promise<ExternalAuth> {
  const request = client(input, kind)
  const info = await request('/System/Info/Public', server)
  const auth = await request('/Users/AuthenticateByName', loginResponse, {
    method: 'POST', body: { Username: input.username, Pw: input.password },
  })
  return accountFrom(input, info, auth, kind)
}

/** The short code is for display. Only the requesting client holds the longer secret. */
export async function startJellyfinConnect(input: Omit<ExternalLogin, 'username' | 'password'>) {
  const request = client(input)
  const info = await request('/System/Info/Public', server)
  if (!await request('/QuickConnect/Enabled', z.boolean())) {
    throw new ApiError(403, 'quick_connect_disabled', 'Quick Connect is turned off on this Jellyfin server.')
  }
  const { Code: code, Secret } = await request('/QuickConnect/Initiate', quickConnect, { method: 'POST' })
  let pending: Promise<ExternalAuth | null> | undefined
  let redeemed = false
  async function check() {
    if (redeemed) return null
    const state = await request('/QuickConnect/Connect', connection, { query: { secret: Secret } }).catch(error => {
      if (error instanceof ApiError && error.status === 404) throw new ApiError(404, 'quick_connect_expired', 'This code expired. Request a new one.')
      throw error
    })
    if (!state.Authenticated) return null
    const auth = await request('/Users/AuthenticateWithQuickConnect', loginResponse, { method: 'POST', body: { Secret } })
    redeemed = true
    return accountFrom(input, info, auth)
  }
  return { code, poll: () => pending ??= check().finally(() => { pending = undefined }) }
}

async function accountFrom(input: Connection, info: z.infer<typeof server>, auth: z.infer<typeof loginResponse>, kind: Kind = 'jellyfin'): Promise<ExternalAuth> {
  const { User: person, AccessToken: token } = auth
  const name = service(kind)
  const signedIn = client({ ...input, token }, kind)
  try {
    const serverId = auth.ServerId ?? person.ServerId ?? info.Id ?? undefined
    if (info.Id && info.Id !== serverId) throw new ApiError(401, 'unauthorized', 'The ' + name + ' server changed during sign-in.')
    if (person.Policy?.EnableMediaPlayback === false) throw new ApiError(403, 'forbidden', 'Playback is disabled for this ' + name + ' account.')
    const { Items } = kind === 'emby'
      ? await signedIn('/Users/' + encodeURIComponent(person.Id) + '/Views', views)
      : await signedIn('/UserViews', views, { query: { userId: person.Id } })
    const libraries = Items.filter(item => item.CollectionType?.toLowerCase() === 'music').map(({ Id: id, Name: name }) => ({ id, name }))
    return {
      account: {
        kind, username: person.Name, userId: person.Id, deviceId: input.deviceId, version: info.Version,
        serverName: info.ServerName || name, serverId,
        canDownload: person.Policy?.EnableContentDownloading === true, libraries,
        libraryId: libraries.length === 1 ? libraries[0]!.id : undefined,
      },
      token,
    }
  } catch (error) {
    await signedIn('/Sessions/Logout', z.unknown(), { method: 'POST' }).catch(() => {})
    throw error
  }
}

export function jellyfinClient(options: ExternalOptions) {
  const { account, id, remote } = options
  const { userId, libraryId } = account
  const emby = account.kind === 'emby'
  const name = service(emby ? 'emby' : 'jellyfin')
  const userPath = '/Users/' + encodeURIComponent(userId)
  const itemPath = (encodedId: string) => (emby ? userPath : '') + '/Items/' + encodedId
  const request = client({ ...options, deviceId: account.deviceId }, emby ? 'emby' : 'jellyfin')
  async function check() {
    const current = await request(emby ? userPath : '/Users/Me', user)
    if (current.Id !== userId || (current.ServerId && account.serverId && current.ServerId !== account.serverId)) {
      options.onUnauthorized?.()
      throw new ApiError(401, 'unauthorized', 'Sign in to the original ' + name + ' account again.')
    }
  }

  function cover(itemId: string, tag?: string | null): Artwork | null {
    return tag ? { id: id('artwork', JSON.stringify([itemId, tag])), color: null, thumbhash: null } : null
  }
  function artwork(localId: string, size: number) {
    const [itemId, tag] = JSON.parse(remote(localId)) as [string, string]
    // Jellyfin serves item images without authorization. Never put a user token in an image cache.
    return options.baseUrl + '/Items/' + encodeURIComponent(itemId) + '/Images/Primary' + queryString({ tag, maxWidth: size, maxHeight: size, format: 'jpg' })
  }
  function artist(item: JellyfinItem): ArtistSummary {
    return {
      id: id('artist', item.Id), name: item.Name, mbid: item.ProviderIds?.MusicBrainzArtist ?? null,
      liked: !!item.UserData?.IsFavorite, inLibrary: true, blocked: false, image: cover(item.Id, item.ImageTags?.Primary),
    }
  }
  function credit(item: JellyfinItem, album: boolean) {
    const refs = album && item.AlbumArtists?.length ? item.AlbumArtists : item.ArtistItems?.length ? item.ArtistItems : item.AlbumArtists
    const artists = (refs ?? []).map(artist => ({ id: id('artist', artist.Id), name: artist.Name }))
    const artistCredit = (album && item.AlbumArtist) || item.Artists?.join(', ') || artists.map(a => a.name).join(', ') || item.AlbumArtist || ''
    return { artists, artistCredit }
  }
  function album(item: JellyfinItem): AlbumSummary {
    const count = item.ChildCount ?? 0
    return {
      id: id('album', item.Id), title: item.Name, ...credit(item, true), year: item.ProductionYear ?? null,
      type: 'album', artwork: cover(item.Id, item.ImageTags?.Primary), availability: 'full',
      mbid: item.ProviderIds?.MusicBrainzReleaseGroup ?? null, liked: !!item.UserData?.IsFavorite, trackCount: count, ownedTrackCount: count,
    }
  }
  const albumOf = trackAlbums()
  function track(item: JellyfinItem, parent?: AlbumSummary): TrackSummary {
    const trackId = id('track', item.Id)
    const primary = item.ImageTags?.Primary
    const art = item.AlbumId && (!primary || primary === item.AlbumPrimaryImageTag)
      ? cover(item.AlbumId, item.AlbumPrimaryImageTag) : cover(item.Id, primary)
    return {
      id: trackId, title: item.Name, ...credit(item, false), mbid: item.ProviderIds?.MusicBrainzTrack ?? null,
      album: albumOf(trackId, item.AlbumId ? id('album', item.AlbumId) : undefined, item.Album, art, parent),
      durationMs: ticksMs(item.RunTimeTicks), disc: item.ParentIndexNumber ?? null, position: item.IndexNumber ?? null,
      availability: item.PlayAccess === 'None' ? 'none' : 'server', hasLyrics: item.HasLyrics ?? null, inLibrary: true,
      explicit: item.OfficialRating?.toLowerCase() === 'explicit' ? true : null, liked: !!item.UserData?.IsFavorite, rating: null, blocked: false,
    }
  }
  const item = (localId: string, opts?: CallOptions) => request(
    itemPath(encodeURIComponent(remote(localId))), jellyfinItem, { ...opts, query: emby ? { fields: 'ShareLevel,CanDelete' } : { userId } },
  )

  // The music view scopes artists, albums, genres and tracks. Playlists live in a separate
  // virtual folder and Jellyfin applies the user's visibility rules there.
  async function list<T>(
    kind: 'Audio' | 'MusicArtist' | 'MusicAlbum' | 'MusicGenre' | 'Playlist', map: (row: JellyfinItem) => T,
    query: Query, { cursor, limit = 50 }: Partial<PageQuery> = {}, opts?: CallOptions,
  ): Promise<Page<T>> {
    const startIndex = Number(cursor ?? 0)
    // The generic Items route returns an empty genre list on Jellyfin 10.11.
    // MusicGenres was removed in 12. Genres infers the type from the selected view.
    const endpoint = kind === 'MusicArtist' ? '/Artists'
      : kind === 'MusicGenre' && libraryId && !emby ? '/Genres'
        : kind === 'MusicGenre' && (emby || account.version.startsWith('10.')) ? '/MusicGenres' : '/Items'
    // Emby only supplies play history and playlist ownership with these extra
    // fields. Combining MediaTypes and IncludeItemTypes can return the entire
    // library on Emby, including folders and video items.
    const extra = emby && kind === 'Audio' ? 'UserDataLastPlayedDate,UserDataPlayCount'
      : emby && kind === 'Playlist' ? 'ShareLevel' : null
    const result = await request(endpoint, itemResult, {
      ...opts, query: {
        userId, startIndex, limit, fields, enableUserData: true, enableTotalRecordCount: true,
        ...(kind === 'Playlist' ? { mediaTypes: emby ? undefined : 'Audio' } : { parentId: libraryId }),
        ...(endpoint === '/Items' && { includeItemTypes: kind, recursive: true }), ...query,
        ...(extra && { fields: [query.fields ?? fields, extra].join(',') }),
      },
    })
    const items = result.Items.map(map)
    const end = startIndex + items.length
    const hasMore = result.TotalRecordCount == null ? items.length === limit : end < result.TotalRecordCount
    return { items, nextCursor: items.length && hasMore ? String(end) : null }
  }

  return { ...options, emby, name, userPath, itemPath, request, check, item, list, artwork, cover, artist, album, track }
}

export type JellyfinClient = ReturnType<typeof jellyfinClient>
