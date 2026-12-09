import type { AlbumType } from '@squirmy/contracts'
import { cachedFetch, type HttpResult, ProviderError, unexpectedResponse } from '../../lib/http.js'
import { getServerSettings } from '../../lib/settings.js'

/** A Deezer artist. Image URLs are the 1000 px ("xl") rendition, null for Deezer's blank placeholder. */
export type DeezerArtist = {
  id: number
  name: string
  imageUrl: string | null
  /** The deezer.com page; MusicBrainz url relations use this form. */
  link: string
  fans: number | null
  albumCount: number | null
}

export type DeezerAlbumSummary = {
  id: number
  title: string
  artist: { id: number; name: string }
  /**
   * The album's main artists, in Deezer's order, when Deezer lists them (`/album/{id}`
   * does; search and artist album lists do not); else just `artist`.
   */
  artists: { id: number; name: string }[]
  coverUrl: string | null
  type: AlbumType
  explicit: boolean
  /** YYYY-MM-DD, when Deezer gives one. */
  releaseDate: string | null
  trackCount: number | null
  link: string
}

export type DeezerTrack = {
  id: number
  title: string
  durationMs: number
  explicit: boolean
  /**
   * Deezer marks this track as an edited (clean) version of an explicit one, a recording of
   * its own. Unknown when Deezer did not say.
   */
  edited?: boolean
  /** Deezer's popularity score; higher is more played. */
  rank: number | null
  /**
   * Deezer's tempo estimate. Only a single-track lookup (`getTrack`, `getTrackByIsrc`)
   * carries it; absent when Deezer says 0 (unknown). Often double or half the felt tempo.
   */
  bpm?: number
  isrc: string | null
  artist: { id: number; name: string }
  /** Every credited artist (main and featured), when Deezer lists them; else just `artist`. */
  artists: { id: number; name: string }[]
  album: { id: number; title: string; coverUrl: string | null } | null
  discNumber: number | null
  trackNumber: number | null
  link: string
}

export type DeezerAlbum = DeezerAlbumSummary & {
  upc: string | null
  label: string | null
  genres: string[]
  /** In disc and track order, with ISRCs. */
  tracks: DeezerTrack[]
}

export type DeezerSearchType = 'artist' | 'album' | 'track'
export type DeezerSearchResults = { artists: DeezerArtist[]; albums: DeezerAlbumSummary[]; tracks: DeezerTrack[] }

type RawArtist = { id: number; name: string; link?: string; picture_xl?: string; nb_fan?: number; nb_album?: number }
type RawAlbum = {
  id: number
  title: string
  link?: string
  cover_xl?: string
  record_type?: string
  explicit_lyrics?: boolean
  release_date?: string
  nb_tracks?: number
  upc?: string
  label?: string
  genres?: { data: { name: string }[] }
  /** The album's main genre (list and search answers carry only this). */
  genre_id?: number
  artist?: RawArtist
  contributors?: RawContributor[]
}
type RawContributor = RawArtist & { role?: string }
type RawTrack = {
  id: number
  title: string
  link?: string
  duration: number
  explicit_lyrics?: boolean
  /** 0 not explicit, 1 explicit, 2 unknown, 3 edited, 4 partially explicit, 6 no advice. */
  explicit_content_lyrics?: number
  rank?: number
  bpm?: number
  isrc?: string
  track_position?: number
  disk_number?: number
  artist: RawArtist
  contributors?: RawContributor[]
  album?: RawAlbum
}
type RawList<T> = { data: T[]; next?: string; total?: number }
type RawError = { error?: { type?: string; message?: string; code?: number } }

const provider = 'deezer'
const ttl = 86400
/** Deezer's documented quota error code; "no data" is 800. */
const quotaCode = 4
const notFoundCode = 800

/**
 * Deezer reports errors in 200 bodies: quota errors retry, "no data" is a miss, and any
 * other error is not cached, or it would be served as the answer for a day.
 */
function classify(result: HttpResult) {
  const error = (result.json as RawError | undefined)?.error
  if (!error) return undefined
  if (error.code === quotaCode) return 'retry'
  if (error.code === notFoundCode) return 'miss'
  return 'error'
}

/** GETs an API path; null when Deezer is off or has no such object. */
async function get<T>(path: string, params: Record<string, string> = {}): Promise<T | null> {
  const settings = await getServerSettings()
  if (!settings.deezerEnabled) return null
  const url = new URL(path, 'https://api.deezer.com/')
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
  return getUrl<T>(url.toString())
}

async function getUrl<T>(url: string): Promise<T | null> {
  // 50 requests per 5 seconds, spread evenly.
  const result = await cachedFetch(provider, url, { ttlSeconds: ttl, rateLimitKey: provider, rateLimitMs: 100, classify })
  if (result.status === 404) return null
  if (result.status !== 200) throw unexpectedResponse(provider, result)
  const error = (result.json as RawError).error
  if (error?.code === notFoundCode) return null
  if (error) throw new ProviderError(provider, error.message ?? 'unknown error', result.status, error.code)
  return result.json as T
}

/** Fetches every page of a list, following `next`, or the pages holding the first `max` items. */
async function getAll<T>(path: string, params: Record<string, string> = {}, max = Infinity): Promise<T[] | null> {
  const first = await get<RawList<T>>(path, { ...params, limit: '100' })
  if (!first) return null
  const items = [...first.data]
  let next = first.next
  while (next && items.length < max) {
    const page = await getUrl<RawList<T>>(next)
    if (!page) break
    items.push(...page.data)
    next = page.next
  }
  return items
}

/** Deezer serves a blank placeholder (empty hash in the path) for missing images. */
function image(url: string | undefined): string | null {
  return url && !/\/images\/(artist|cover)\/\//.test(url) ? url : null
}

/** Deezer's genre for film and video game music ("Films/Games"). */
export const FILMS_GAMES_GENRE_ID = 173
const soundtrackGenres = new Set(['films/games', 'soundtrack', 'soundtracks', 'film scores'])

/**
 * Words a store puts in a soundtrack's title: "(Original Motion Picture Soundtrack)",
 * "Original Score", "Music from the Motion Picture", "Video Game Soundtrack". Kept to whole
 * phrases a film's music says of itself, so an album merely called "Soundtrack to My Life"
 * stays an album. `migration 0023` repeats it for rows stored before; change both together.
 */
export const SOUNDTRACK_TITLE = /\b(?:original\s+(?:motion\s+picture|film|movie|television|tv|series|video\s+game|game)\s+(?:sound\s?track|score)|original\s+(?:sound\s?track|score)|(?:motion\s+picture|film|movie|video\s+game)\s+(?:sound\s?track|score)|music\s+from\s+(?:and\s+inspired\s+by\s+)?the\s+(?:original\s+)?(?:motion\s+picture|film|movie|(?:television\s+|tv\s+)?series|video\s+game))\b/i

/**
 * Whether a release Deezer types as an album is a soundtrack. Deezer has no soundtrack type;
 * its genre (Films/Games) or the title's own words tell it. Only albums: a single from a film
 * stays a single, as MusicBrainz keeps it. A MusicBrainz type, once a row has one, wins over this.
 */
export function deezerSoundtrack(album: { title: string; genreId?: number | null; genres?: readonly string[] }): boolean {
  return album.genreId === FILMS_GAMES_GENRE_ID
    || (album.genres ?? []).some((genre) => soundtrackGenres.has(genre.trim().toLowerCase()))
    || SOUNDTRACK_TITLE.test(album.title)
}

function albumType(recordType: string | undefined): AlbumType {
  switch (recordType) {
    case 'album': return 'album'
    case 'ep': return 'ep'
    case 'single': return 'single'
    case 'compile': return 'compilation'
    default: return 'other'
  }
}

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' }

/**
 * Deezer's text with HTML entities decoded: some names and titles come encoded, a few
 * twice ("Will Taylor &amp;amp; Strings Attached"), and showed literally.
 */
export function decodeEntities(value: string): string {
  let current = value
  for (let pass = 0; pass < 3 && current.includes('&'); pass++) {
    const next = current.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] === '#') {
        const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))
        return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
      }
      return entities[name.toLowerCase()] ?? whole
    })
    if (next === current) break
    current = next
  }
  return current
}

const text = (value: string) => decodeEntities(value)
const optionalText = (value: string | undefined) => (value === undefined ? undefined : decodeEntities(value))

function artist(raw: RawArtist): DeezerArtist {
  return {
    id: raw.id,
    name: text(raw.name),
    imageUrl: image(raw.picture_xl),
    link: raw.link ?? `https://www.deezer.com/artist/${raw.id}`,
    fans: raw.nb_fan ?? null,
    albumCount: raw.nb_album ?? null,
  }
}

/** Contributors repeat an artist once per role (Main, Featured); keep the first of each, of the wanted roles. */
function contributors(list: readonly RawContributor[], roles?: readonly string[]): { id: number; name: string }[] {
  const seen = new Map<number, string>()
  for (const one of list) {
    if (roles && !roles.includes(one.role ?? 'Main')) continue
    if (!seen.has(one.id)) seen.set(one.id, text(one.name))
  }
  return [...seen].map(([id, name]) => ({ id, name }))
}

function albumSummary(raw: RawAlbum, fallbackArtist?: RawArtist): DeezerAlbumSummary {
  const owner = raw.artist ?? fallbackArtist
  const main = { id: owner?.id ?? 0, name: text(owner?.name ?? '') }
  // A collaboration album ("Watch the Throne") names its other main artists only here.
  const listed = raw.contributors?.length ? contributors(raw.contributors, ['Main']) : []
  return {
    id: raw.id,
    title: text(raw.title),
    artist: main,
    artists: listed.some((one) => one.id === main.id) ? listed : [main, ...listed],
    coverUrl: image(raw.cover_xl),
    type: refinedType(raw),
    explicit: raw.explicit_lyrics ?? false,
    releaseDate: raw.release_date && raw.release_date !== '0000-00-00' ? raw.release_date : null,
    trackCount: raw.nb_tracks ?? null,
    link: raw.link ?? `https://www.deezer.com/album/${raw.id}`,
  }
}

/** Deezer's record type, with an album that is a film's or a game's music typed a soundtrack. */
function refinedType(raw: RawAlbum): AlbumType {
  const type = albumType(raw.record_type)
  const genres = (raw.genres?.data ?? []).map((genre) => text(genre.name))
  return type === 'album' && deezerSoundtrack({ title: text(raw.title), genreId: raw.genre_id, genres }) ? 'soundtrack' : type
}

/** Every credited artist of a track, in Deezer's order (main artists first), once each. */
function credited(raw: RawTrack): { id: number; name: string }[] {
  return contributors(raw.contributors?.length ? raw.contributors : [raw.artist])
}

function track(raw: RawTrack, album?: RawAlbum): DeezerTrack {
  const owner = raw.album ?? album
  return {
    id: raw.id,
    title: text(raw.title),
    durationMs: raw.duration * 1000,
    explicit: raw.explicit_lyrics ?? false,
    ...(raw.explicit_content_lyrics === undefined ? {} : { edited: raw.explicit_content_lyrics === 3 }),
    rank: raw.rank ?? null,
    ...(raw.bpm && raw.bpm > 0 ? { bpm: raw.bpm } : {}),
    isrc: raw.isrc ?? null,
    artist: { id: raw.artist.id, name: text(raw.artist.name) },
    artists: credited(raw),
    album: owner ? { id: owner.id, title: text(owner.title), coverUrl: image(owner.cover_xl) } : null,
    discNumber: raw.disk_number ?? null,
    trackNumber: raw.track_position ?? null,
    link: raw.link ?? `https://www.deezer.com/track/${raw.id}`,
  }
}

/**
 * Catalog search for typeahead: the requested types are fetched in parallel, each
 * ranked by Deezer. Empty lists when Deezer is off.
 */
export async function search(query: string, options: { types?: DeezerSearchType[]; limit?: number; offset?: number } = {}): Promise<DeezerSearchResults> {
  const types = options.types ?? ['artist', 'album', 'track']
  // `index` only past the first page, so the first page's URL (and its cache entry) stays the same.
  const params = { q: query, limit: String(options.limit ?? 10), ...(options.offset ? { index: String(options.offset) } : {}) }
  const [artists, albums, tracks] = await Promise.all([
    types.includes('artist') ? get<RawList<RawArtist>>('search/artist', params) : null,
    types.includes('album') ? get<RawList<RawAlbum>>('search/album', params) : null,
    types.includes('track') ? get<RawList<RawTrack>>('search/track', params) : null,
  ])
  return {
    artists: (artists?.data ?? []).map(artist),
    albums: (albums?.data ?? []).map((raw) => albumSummary(raw)),
    tracks: (tracks?.data ?? []).map((raw) => track(raw)),
  }
}

/** An album with UPC, label, genres and its full track list (with disc numbers and ISRCs). */
export async function getAlbum(id: number): Promise<DeezerAlbum | null> {
  const [raw, tracks] = await Promise.all([get<RawAlbum>(`album/${id}`), getAll<RawTrack>(`album/${id}/tracks`)])
  if (!raw) return null
  return {
    ...albumSummary(raw),
    upc: raw.upc ?? null,
    label: optionalText(raw.label) ?? null,
    genres: (raw.genres?.data ?? []).map((genre) => text(genre.name)),
    tracks: (tracks ?? []).map((one) => track(one, raw)),
  }
}

/** The album with this UPC (barcode), with its track list as `getAlbum` returns it. */
export async function getAlbumByUpc(upc: string): Promise<DeezerAlbum | null> {
  const raw = await get<RawAlbum>(`album/upc:${encodeURIComponent(upc.trim())}`)
  return raw ? getAlbum(raw.id) : null
}

/**
 * One track with every contributing artist. An album's track list (`getAlbum`) names only
 * each track's main artist, so featured artists come from here.
 */
export async function getTrack(id: number): Promise<DeezerTrack | null> {
  const raw = await get<RawTrack>(`track/${id}`)
  return raw ? track(raw) : null
}

/** The track with this ISRC, with its album and every contributing artist. */
export async function getTrackByIsrc(isrc: string): Promise<DeezerTrack | null> {
  const raw = await get<RawTrack>(`track/isrc:${encodeURIComponent(isrc.trim().toUpperCase())}`)
  return raw ? track(raw) : null
}

export async function getArtist(id: number): Promise<DeezerArtist | null> {
  const raw = await get<RawArtist>(`artist/${id}`)
  return raw ? artist(raw) : null
}

/** The artist's most played tracks, most popular first. */
export async function getArtistTopTracks(id: number, options: { limit?: number } = {}): Promise<DeezerTrack[]> {
  const raw = await get<RawList<RawTrack>>(`artist/${id}/top`, { limit: String(options.limit ?? 10) })
  return (raw?.data ?? []).map((one) => track(one))
}

/** Artists Deezer considers similar, most similar first. */
export async function getRelatedArtists(id: number, options: { limit?: number } = {}): Promise<DeezerArtist[]> {
  const raw = await get<RawList<RawArtist>>(`artist/${id}/related`, { limit: String(options.limit ?? 20) })
  return (raw?.data ?? []).map(artist)
}

/**
 * Deezer's radio for an artist: a few of its own tracks mixed with popular tracks of
 * artists like it, in play order. Deezer draws a new mix per request; the cache keeps one
 * for a day.
 */
export async function getArtistRadio(id: number, options: { limit?: number } = {}): Promise<DeezerTrack[]> {
  const raw = await get<RawList<RawTrack>>(`artist/${id}/radio`, { limit: String(options.limit ?? 25) })
  return (raw?.data ?? []).map((one) => track(one))
}

/** Every album, EP, single and compilation Deezer lists for the artist, across all pages. */
export async function getArtistAlbums(id: number, options: { max?: number } = {}): Promise<DeezerAlbumSummary[]> {
  // The album list leaves out the artist, so it is fetched alongside.
  const [owner, raw] = await Promise.all([get<RawArtist>(`artist/${id}`), getAll<RawAlbum>(`artist/${id}/albums`, {}, options.max)])
  return (raw ?? []).slice(0, options.max).map((one) => albumSummary(one, owner ?? { id, name: '' }))
}

/** Deezer's top-level editorial genres (`id: 0` is "All"), cached for a day. */
export async function getGenres(): Promise<{ id: number; name: string }[]> {
  const raw = await get<RawList<{ id: number; name: string }>>('genre')
  return (raw?.data ?? []).map((one) => ({ id: one.id, name: text(one.name) }))
}

/** Deezer's chart tracks globally (`genreId: 0`) or for one genre, in chart order. */
export async function getChartTracks(options: { genreId?: number; limit?: number } = {}): Promise<DeezerTrack[]> {
  const genreId = options.genreId ?? 0
  const raw = await get<RawList<RawTrack>>(`chart/${genreId}/tracks`, { limit: String(options.limit ?? 50) })
  return (raw?.data ?? []).map((one) => track(one))
}
