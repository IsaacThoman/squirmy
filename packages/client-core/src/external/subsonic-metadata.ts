import { AlbumType, CreditRole, type AlbumSummary, type ArtistRef, type ArtistSummary, type Artwork, type TrackSummary } from '@squirmy/contracts'
import { z } from 'zod'
import { ApiError, type CallOptions } from '../api/unvalidated.js'
import { trackAlbums } from './helpers.js'
import { optional, read, type SubsonicApi, type SubsonicParser } from './subsonic-api.js'
import type { ExternalOptions } from './types.js'

// Classic servers sometimes send numeric IDs and omit empty arrays altogether.
export const identifier = z.union([z.string().min(1), z.number().int()]).transform(String)
export const list = <T extends z.ZodType>(schema: T) => z.array(schema).nullish().transform(items => items ?? [])

type Obj = Record<string, unknown>
type SubsonicRef = { id: string; name: string }
type NameOnly = { name: string }
type ItemDate = { year?: number | null; month?: number | null; day?: number | null }
type SharedFields = {
  id: string
  musicBrainzId?: string | null
  coverArt?: string | null
  starred?: string | null
  sortName?: string | null
}
type CreditedFields = SharedFields & {
  artist?: string | null
  artistId?: string | null
  displayArtist?: string | null
  artists: SubsonicRef[]
  genre?: string | null
  genres: NameOnly[]
  year?: number | null
  duration?: number | null
  played?: string | null
  created?: string | null
}
export type Artist = SharedFields & { name: string }
export type Album = CreditedFields & {
  name: string
  songCount?: number | null
  releaseTypes: string[]
  isCompilation?: boolean | null
  releaseDate?: ItemDate | null
  originalReleaseDate?: ItemDate | null
  recordLabels: NameOnly[]
  discTitles: { disc: number; title: string; coverArt?: string | null }[]
}
export type Song = CreditedFields & {
  title: string
  album?: string | null
  albumId?: string | null
  albumArtists: SubsonicRef[]
  track?: number | null
  discNumber?: number | null
  userRating?: number | null
  playCount?: number | null
  explicitStatus?: string | null
  bpm?: number | null
  moods: string[]
  size?: number | null
  suffix?: string | null
  contentType?: string | null
  bitRate?: number | null
  samplingRate?: number | null
  bitDepth?: number | null
  channelCount?: number | null
  isVideo?: boolean | null
  mediaType?: string | null
  replayGain?: { trackGain?: number | null; albumGain?: number | null; trackPeak?: number | null; albumPeak?: number | null } | null
  contributors: { role: string; subRole?: string | null; artist: SubsonicRef }[]
  works: { name: string; musicBrainzId?: string | null }[]
  movements: { name: string; number?: number | null; count?: number | null }[]
}

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const INVALID = Symbol('invalid')
type Parsed<T> = T | typeof INVALID

function asId(v: unknown): Parsed<string> {
  if (typeof v === 'string') return v.length > 0 ? v : INVALID
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : INVALID
  return INVALID
}

function asOptionalId(v: unknown): string | null | undefined {
  if (v === undefined) return undefined
  if (typeof v === 'string') return v.length > 0 ? v : null
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : null
  return null
}

function asText(v: unknown): Parsed<string | null | undefined> {
  return v === undefined || v === null || typeof v === 'string' ? v : INVALID
}

function asNumber(v: unknown): Parsed<number | null | undefined> {
  if (v === undefined || v === null) return v
  return typeof v === 'number' && Number.isFinite(v) ? v : INVALID
}

function asBool(v: unknown): Parsed<boolean | null | undefined> {
  return v === undefined || v === null || typeof v === 'boolean' ? v : INVALID
}

function asList<T>(v: unknown, parseItem: (item: unknown) => Parsed<T>): Parsed<T[]> {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v)) return INVALID
  const out = new Array<T>(v.length)
  for (let i = 0; i < v.length; i += 1) {
    const item = parseItem(v[i])
    if (item === INVALID) return INVALID
    out[i] = item
  }
  return out
}

const asString = (v: unknown): Parsed<string> => typeof v === 'string' ? v : INVALID

function parseRef(v: unknown): Parsed<SubsonicRef> {
  if (!isObj(v) || typeof v.name !== 'string') return INVALID
  const id = asId(v.id)
  return id === INVALID ? INVALID : { id, name: v.name }
}

function parseNameOnly(v: unknown): Parsed<NameOnly> {
  if (!isObj(v) || typeof v.name !== 'string') return INVALID
  return { name: v.name }
}

function parseItemDate(v: unknown): Parsed<ItemDate | null | undefined> {
  if (v === undefined || v === null) return v
  if (!isObj(v)) return INVALID
  const year = asNumber(v.year)
  const month = asNumber(v.month)
  const day = asNumber(v.day)
  if (year === INVALID || month === INVALID || day === INVALID) return INVALID
  return { year, month, day }
}

function parseDiscTitle(v: unknown): Parsed<{ disc: number; title: string; coverArt?: string | null }> {
  if (!isObj(v) || typeof v.disc !== 'number' || !Number.isFinite(v.disc) || typeof v.title !== 'string') return INVALID
  return { disc: v.disc, title: v.title, coverArt: asOptionalId(v.coverArt) }
}

function parseReplayGain(v: unknown): Parsed<Song['replayGain']> {
  if (v === undefined || v === null) return v
  if (!isObj(v)) return INVALID
  const trackGain = asNumber(v.trackGain)
  const albumGain = asNumber(v.albumGain)
  const trackPeak = asNumber(v.trackPeak)
  const albumPeak = asNumber(v.albumPeak)
  if (trackGain === INVALID || albumGain === INVALID || trackPeak === INVALID || albumPeak === INVALID) return INVALID
  return { trackGain, albumGain, trackPeak, albumPeak }
}

function parseContributor(v: unknown): Parsed<Song['contributors'][number]> {
  if (!isObj(v) || typeof v.role !== 'string') return INVALID
  const subRole = asText(v.subRole)
  const artist = parseRef(v.artist)
  if (subRole === INVALID || artist === INVALID) return INVALID
  return { role: v.role, subRole, artist }
}

function parseWork(v: unknown): Parsed<Song['works'][number]> {
  if (!isObj(v) || typeof v.name !== 'string') return INVALID
  const musicBrainzId = asText(v.musicBrainzId)
  return musicBrainzId === INVALID ? INVALID : { name: v.name, musicBrainzId }
}

function parseMovement(v: unknown): Parsed<Song['movements'][number]> {
  if (!isObj(v) || typeof v.name !== 'string') return INVALID
  const number = asNumber(v.number)
  const count = asNumber(v.count)
  if (number === INVALID || count === INVALID) return INVALID
  return { name: v.name, number, count }
}

function parseShared(raw: Obj): Parsed<SharedFields> {
  const id = asId(raw.id)
  const musicBrainzId = asText(raw.musicBrainzId)
  const starred = asText(raw.starred)
  const sortName = asText(raw.sortName)
  if (id === INVALID || musicBrainzId === INVALID || starred === INVALID || sortName === INVALID) return INVALID
  return { id, musicBrainzId, coverArt: asOptionalId(raw.coverArt), starred, sortName }
}

function parseCredited(raw: Obj): Parsed<CreditedFields> {
  const shared = parseShared(raw)
  if (shared === INVALID) return INVALID
  const artist = asText(raw.artist)
  const displayArtist = asText(raw.displayArtist)
  const artists = asList(raw.artists, parseRef)
  const genre = asText(raw.genre)
  const genres = asList(raw.genres, parseNameOnly)
  const year = asNumber(raw.year)
  const duration = asNumber(raw.duration)
  const played = asText(raw.played)
  const created = asText(raw.created)
  if (
    artist === INVALID || displayArtist === INVALID || artists === INVALID || genre === INVALID
    || genres === INVALID || year === INVALID || duration === INVALID || played === INVALID || created === INVALID
  ) return INVALID
  return { ...shared, artist, artistId: asOptionalId(raw.artistId), displayArtist, artists, genre, genres, year, duration, played, created }
}

export function parseArtist(raw: unknown): Parsed<Artist> {
  if (!isObj(raw) || typeof raw.name !== 'string') return INVALID
  const shared = parseShared(raw)
  return shared === INVALID ? INVALID : { ...shared, name: raw.name }
}

export function parseAlbum(raw: unknown): Parsed<Album> {
  if (!isObj(raw) || typeof raw.name !== 'string') return INVALID
  const credited = parseCredited(raw)
  if (credited === INVALID) return INVALID
  const songCount = asNumber(raw.songCount)
  const releaseTypes = asList(raw.releaseTypes, asString)
  const isCompilation = asBool(raw.isCompilation)
  const releaseDate = parseItemDate(raw.releaseDate)
  const originalReleaseDate = parseItemDate(raw.originalReleaseDate)
  const recordLabels = asList(raw.recordLabels, parseNameOnly)
  const discTitles = asList(raw.discTitles, parseDiscTitle)
  if (
    songCount === INVALID || releaseTypes === INVALID || isCompilation === INVALID || releaseDate === INVALID
    || originalReleaseDate === INVALID || recordLabels === INVALID || discTitles === INVALID
  ) return INVALID
  return { ...credited, name: raw.name, songCount, releaseTypes, isCompilation, releaseDate, originalReleaseDate, recordLabels, discTitles }
}

export function parseSong(raw: unknown): Parsed<Song> {
  if (!isObj(raw) || typeof raw.title !== 'string') return INVALID
  const id = asId(raw.id)
  if (id === INVALID) return INVALID
  const musicBrainzId = asText(raw.musicBrainzId)
  const starred = asText(raw.starred)
  const sortName = asText(raw.sortName)
  const artist = asText(raw.artist)
  const displayArtist = asText(raw.displayArtist)
  const artists = asList(raw.artists, parseRef)
  const genre = asText(raw.genre)
  const genres = asList(raw.genres, parseNameOnly)
  const year = asNumber(raw.year)
  const duration = asNumber(raw.duration)
  const played = asText(raw.played)
  const created = asText(raw.created)
  const album = asText(raw.album)
  const albumArtists = asList(raw.albumArtists, parseRef)
  const track = asNumber(raw.track)
  const discNumber = asNumber(raw.discNumber)
  const userRating = asNumber(raw.userRating)
  const playCount = asNumber(raw.playCount)
  const explicitStatus = asText(raw.explicitStatus)
  const bpm = asNumber(raw.bpm)
  const moods = asList(raw.moods, asString)
  const size = asNumber(raw.size)
  const suffix = asText(raw.suffix)
  const contentType = asText(raw.contentType)
  const bitRate = asNumber(raw.bitRate)
  const samplingRate = asNumber(raw.samplingRate)
  const bitDepth = asNumber(raw.bitDepth)
  const channelCount = asNumber(raw.channelCount)
  const isVideo = asBool(raw.isVideo)
  const mediaType = asText(raw.mediaType)
  const replayGain = parseReplayGain(raw.replayGain)
  const contributors = asList(raw.contributors, parseContributor)
  const works = asList(raw.works, parseWork)
  const movements = asList(raw.movements, parseMovement)
  if (
    musicBrainzId === INVALID || starred === INVALID || sortName === INVALID
    || artist === INVALID || displayArtist === INVALID || artists === INVALID || genre === INVALID
    || genres === INVALID || year === INVALID || duration === INVALID || played === INVALID || created === INVALID
    || album === INVALID || albumArtists === INVALID || track === INVALID || discNumber === INVALID
    || userRating === INVALID || playCount === INVALID || explicitStatus === INVALID || bpm === INVALID
    || moods === INVALID || size === INVALID || suffix === INVALID || contentType === INVALID
    || bitRate === INVALID || samplingRate === INVALID || bitDepth === INVALID || channelCount === INVALID
    || isVideo === INVALID || mediaType === INVALID || replayGain === INVALID || contributors === INVALID
    || works === INVALID || movements === INVALID
  ) return INVALID
  return {
    id, musicBrainzId, coverArt: asOptionalId(raw.coverArt), starred, sortName,
    artist, artistId: asOptionalId(raw.artistId), displayArtist, artists, genre, genres, year, duration, played, created,
    title: raw.title, album, albumId: asOptionalId(raw.albumId), albumArtists, track, discNumber,
    userRating, playCount, explicitStatus, bpm, moods, size, suffix, contentType, bitRate,
    samplingRate, bitDepth, channelCount, isVideo, mediaType, replayGain, contributors, works, movements,
  }
}

export function parseSubsonicSongs(raw: unknown): Song[] | null {
  const parsed = asList(raw, parseSong)
  return parsed === INVALID ? null : parsed
}

function makeParser<T>(fn: (raw: unknown) => Parsed<T>): SubsonicParser<T> & { parse(raw: unknown): T } {
  return {
    safeParse(raw: unknown) {
      const data = fn(raw)
      return data === INVALID ? { success: false } : { success: true, data }
    },
    parse(raw: unknown) {
      const data = fn(raw)
      if (data === INVALID) throw new TypeError('Invalid Subsonic payload')
      return data
    },
  }
}

export const artistSchema = makeParser(parseArtist)
export const albumSchema = makeParser(parseAlbum)
export const songSchema = makeParser(parseSong)

export const songListParser = makeParser<{ song: Song[] }>(raw => {
  if (!isObj(raw)) return INVALID
  const song = asList(raw.song, parseSong)
  return song === INVALID ? INVALID : { song }
})

export const albumListParser = makeParser<{ album: Album[] }>(raw => {
  if (!isObj(raw)) return INVALID
  const album = asList(raw.album, parseAlbum)
  return album === INVALID ? INVALID : { album }
})

export const artistIndexParser = makeParser<{ index: { artist: Artist[] }[] }>(raw => {
  if (!isObj(raw)) return INVALID
  const index = asList(raw.index, entry => {
    if (!isObj(entry)) return INVALID
    const artist = asList(entry.artist, parseArtist)
    return artist === INVALID ? INVALID : { artist }
  })
  return index === INVALID ? INVALID : { index }
})

export const albumDetailParser = makeParser<Album & { song: Song[] }>(raw => {
  const album = parseAlbum(raw)
  if (album === INVALID) return INVALID
  const song = asList((raw as Obj).song, parseSong)
  return song === INVALID ? INVALID : { ...album, song }
})

export const artistDetailParser = makeParser<Artist & { album: Album[] }>(raw => {
  const artist = parseArtist(raw)
  if (artist === INVALID) return INVALID
  const album = asList((raw as Obj).album, parseAlbum)
  return album === INVALID ? INVALID : { ...artist, album }
})

export const byKindParser = makeParser<{ song: Song[]; album: Album[]; artist: Artist[] }>(raw => {
  if (!isObj(raw)) return INVALID
  const song = asList(raw.song, parseSong)
  const album = asList(raw.album, parseAlbum)
  const artist = asList(raw.artist, parseArtist)
  if (song === INVALID || album === INVALID || artist === INVALID) return INVALID
  return { song, album, artist }
})

export const artistInfoParser = makeParser<{ biography?: string | null; similarArtist: Artist[] }>(raw => {
  if (!isObj(raw)) return INVALID
  const biography = asText(raw.biography)
  const similarArtist = asList(raw.similarArtist, parseArtist)
  if (biography === INVALID || similarArtist === INVALID) return INVALID
  return { biography, similarArtist }
})

export const sonicMatchParser = makeParser<{ entry: Song }[]>(raw => asList(raw, item => {
  if (!isObj(item)) return INVALID
  const entry = parseSong(item.entry)
  return entry === INVALID ? INVALID : { entry }
}))

const ALBUM_TYPES: ReadonlySet<string> = new Set(AlbumType.options)
const CREDIT_ROLES: ReadonlySet<string> = new Set(CreditRole.options)

export const durationMs = (item: { duration?: number | null }) => Math.max(0, Math.round((item.duration ?? 0) * 1000))
export const genres = (item: Album | Song) => item.genres.length ? item.genres.map(g => g.name) : item.genre ? [item.genre] : []
export const releaseDate = (album: Album) => {
  const date = album.releaseDate ?? album.originalReleaseDate
  if (!date?.year) return album.year ? String(album.year) : null
  return [date.year, date.month, date.day].filter(Boolean).map(value => String(value).padStart(2, '0')).join('-')
}

function albumType(value: Album): AlbumType {
  if (value.isCompilation) return 'compilation'
  for (let i = 0; i < value.releaseTypes.length; i += 1) {
    const type = value.releaseTypes[i]!.toLowerCase()
    if (type !== 'album' && ALBUM_TYPES.has(type)) return type as AlbumType
  }
  return 'album'
}

export function metadata({ id, remote }: ExternalOptions, { call, folder, supports }: SubsonicApi) {
  const art = (cover?: string | null): Artwork | null => cover ? { id: id('artwork', cover), color: null, thumbhash: null } : null
  const refOf = (value: SubsonicRef): ArtistRef => ({ id: id('artist', value.id), name: value.name })
  const artist = (value: Artist): ArtistSummary => ({
    ...refOf(value), mbid: value.musicBrainzId || null, image: art(value.coverArt),
    inLibrary: true, liked: !!value.starred, blocked: false,
  })
  const credit = (value: Album | Song) => {
    const artists = value.artists.length ? value.artists.map(refOf)
      : value.artistId && value.artist ? [refOf({ id: value.artistId, name: value.artist })] : []
    return { artists, artistCredit: value.displayArtist || value.artist || artists.map(a => a.name).join(', ') }
  }
  const album = (value: Album): AlbumSummary => ({
    id: id('album', value.id), mbid: value.musicBrainzId || null, title: value.name, ...credit(value),
    year: value.year || value.originalReleaseDate?.year || null, type: albumType(value), artwork: art(value.coverArt),
    availability: 'full', trackCount: value.songCount ?? 0, ownedTrackCount: value.songCount ?? 0, liked: !!value.starred,
  })

  // Browsing already delivers playable song metadata. Keep a bounded cache to avoid a
  // getSong before every preload or download, and join simultaneous lookups after restore.
  const songs = new Map<string, Song>()
  const fetching = new Map<string, Promise<Song>>()
  const albumOf = trackAlbums()
  function track(value: Song, context?: AlbumSummary, discCover?: Artwork | null): TrackSummary {
    const trackId = id('track', value.id)
    songs.delete(trackId)
    songs.set(trackId, value)
    if (songs.size > 1000) songs.delete(songs.keys().next().value!)
    const credits = value.contributors.flatMap(({ artist, role, subRole }) => {
      const candidate = subRole === 'ensemble' ? subRole : role.toLowerCase()
      return CREDIT_ROLES.has(candidate) ? [{ artist: refOf(artist), role: candidate as CreditRole, instrument: subRole || undefined }] : []
    })
    const works = value.works.map((work, index) => {
      const movement = value.movements[index]
      return {
        id: id('work', work.musicBrainzId || work.name), mbid: work.musicBrainzId || null, title: work.name,
        movementName: movement?.name, movementNumber: movement?.number || undefined, movementTotal: movement?.count || undefined,
      }
    })
    return {
      id: trackId, title: value.title, mbid: value.musicBrainzId || null, ...credit(value), durationMs: durationMs(value),
      album: albumOf(trackId, value.albumId ? id('album', value.albumId) : undefined, value.album, art(value.coverArt), context, discCover),
      disc: value.discNumber ?? null, position: value.track ?? null,
      availability: value.isVideo ? 'none' : 'server', inLibrary: true, liked: !!value.starred, blocked: false, hasLyrics: null,
      explicit: value.explicitStatus === 'explicit' ? true : value.explicitStatus === 'clean' ? false : null,
      rating: value.userRating && value.userRating >= 1 && value.userRating <= 5 ? value.userRating : null,
      ...(credits.length ? { credits } : {}), ...(works.length ? { works } : {}),
    }
  }
  function song(trackId: string, refresh = false, opts?: CallOptions): Promise<Song> {
    const cached = songs.get(trackId)
    if (cached && !refresh) return Promise.resolve(cached)
    const pending = !opts?.signal && fetching.get(trackId)
    if (pending) return pending
    const request = call('getSong', { id: remote(trackId) }, opts).then(result => {
      if (!result.song) throw new ApiError(404, 'not_found', 'This song is no longer on the server.')
      const value = read(songSchema, result.song)
      track(value)
      return value
    }).finally(() => { if (!opts?.signal) fetching.delete(trackId) })
    if (!opts?.signal) fetching.set(trackId, request)
    return request
  }
  async function artistSongs(artist: Artist & { album: Album[] }, count: number, options?: CallOptions): Promise<Song[]> {
    const top = await call('getTopSongs', {
      artist: artist.name, id: supports('topSongsByArtistId') ? artist.id : undefined, count, ...folder,
    }, options).catch(optional)
    const rankedResult = songListParser.safeParse(top?.topSongs)
    const ranked = rankedResult.success ? rankedResult.data.song : undefined
    if (ranked?.length) return ranked

    // Many servers only provide top songs when a separate metadata service is
    // configured. Keep the artist's Play and Shuffle usable on a local-only server.
    const search = await call('search3', {
      query: artist.name, songCount: 50, artistCount: 0, albumCount: 0, ...folder,
    }, options).catch(optional)
    const searchResult = songListParser.safeParse(search?.searchResult3)
    const matches = searchResult.success ? searchResult.data.song.filter(song =>
      !song.isVideo && (song.artistId === artist.id || song.artists.some(a => a.id === artist.id)
        || song.albumArtists.some(a => a.id === artist.id))) : []
    if (matches.length) return matches.sort((a, b) =>
      (b.playCount ?? 0) - (a.playCount ?? 0) || Number(Boolean(b.starred)) - Number(Boolean(a.starred))
      || (b.userRating ?? 0) - (a.userRating ?? 0)).slice(0, count)
    const first = artist.album[0]
    if (!first) return []
    const detail = await call('getAlbum', { id: first.id }, options).catch(optional)
    const detailResult = songListParser.safeParse(detail?.album)
    return detailResult.success ? detailResult.data.song.filter(song => !song.isVideo).slice(0, count) : []
  }

  async function summaries(ids: string[]) {
    const found: TrackSummary[] = []
    const requestedIds: string[] = []
    for (let offset = 0; offset < ids.length; offset += 6) {
      const batch = ids.slice(offset, offset + 6)
      const resolved = await Promise.all(batch.map(id => song(id).catch(error => {
        if (error instanceof ApiError && [403, 404].includes(error.status)) return null
        throw error
      })))
      resolved.forEach((value, index) => {
        if (value) { found.push(track(value)); requestedIds.push(batch[index]!) }
      })
    }
    return { tracks: found, requestedIds }
  }
  return { artist, album, art, track, song, artistSongs, summaries, forget: (trackId: string) => songs.delete(trackId) }
}
export type Metadata = ReturnType<typeof metadata>
