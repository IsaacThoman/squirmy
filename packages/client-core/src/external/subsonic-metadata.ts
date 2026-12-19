import { AlbumType, CreditRole, type AlbumSummary, type ArtistRef, type ArtistSummary, type Artwork, type TrackSummary } from '@squirmy/contracts'
import { z } from 'zod'
import { ApiError, type CallOptions } from '../api/unvalidated.js'
import { trackAlbums } from './helpers.js'
import { optional, read, type SubsonicApi } from './subsonic-api.js'
import type { ExternalOptions } from './types.js'

// Classic servers sometimes send numeric IDs and omit empty arrays altogether.
export const identifier = z.union([z.string().min(1), z.number().int()]).transform(String)
const optionalId = identifier.nullish().catch(null)
export const list = <T extends z.ZodType>(schema: T) => z.array(schema).nullish().transform(items => items ?? [])
const text = z.string().nullish()
const number = z.number().nullish()
const ref = z.object({ id: identifier, name: z.string() })
const nameOnly = z.object({ name: z.string() })
const shared = z.object({
  id: identifier, musicBrainzId: text, coverArt: optionalId, starred: text, sortName: text,
})
const credited = shared.extend({
  artist: text, artistId: optionalId, displayArtist: text, artists: list(ref),
  genre: text, genres: list(nameOnly), year: number, duration: number, played: text, created: text,
})
export const artistSchema = shared.extend({ name: z.string() })
const itemDate = z.object({ year: number, month: number, day: number })
export const albumSchema = credited.extend({
  name: z.string(), songCount: number, releaseTypes: list(z.string()), isCompilation: z.boolean().nullish(),
  releaseDate: itemDate.nullish(), originalReleaseDate: itemDate.nullish(), recordLabels: list(nameOnly),
  discTitles: list(z.object({ disc: z.number(), title: z.string(), coverArt: optionalId })),
})
export const songSchema = credited.extend({
  title: z.string(), album: text, albumId: optionalId, albumArtists: list(ref), track: number, discNumber: number,
  userRating: number, playCount: number, explicitStatus: text, bpm: number, moods: list(z.string()),
  size: number, suffix: text, contentType: text, bitRate: number, samplingRate: number,
  bitDepth: number, channelCount: number, isVideo: z.boolean().nullish(), mediaType: text,
  replayGain: z.object({ trackGain: number, albumGain: number, trackPeak: number, albumPeak: number }).nullish(),
  contributors: list(z.object({ role: z.string(), subRole: text, artist: ref })),
  works: list(nameOnly.extend({ musicBrainzId: text })),
  movements: list(nameOnly.extend({ number, count: number })),
})
export type Song = z.output<typeof songSchema>
type Album = z.output<typeof albumSchema>
type Artist = z.output<typeof artistSchema>

export const durationMs = (item: { duration?: number | null }) => Math.max(0, Math.round((item.duration ?? 0) * 1000))
export const genres = (item: Album | Song) => item.genres.length ? item.genres.map(g => g.name) : item.genre ? [item.genre] : []
export const releaseDate = (album: Album) => {
  const date = album.releaseDate ?? album.originalReleaseDate
  if (!date?.year) return album.year ? String(album.year) : null
  return [date.year, date.month, date.day].filter(Boolean).map(value => String(value).padStart(2, '0')).join('-')
}

function albumType(value: Album): AlbumType {
  if (value.isCompilation) return 'compilation'
  const types = value.releaseTypes.map(type => AlbumType.safeParse(type.toLowerCase()).data)
  return types.find(type => type && type !== 'album') ?? 'album'
}

export function metadata({ id, remote }: ExternalOptions, { call, folder, supports }: SubsonicApi) {
  const art = (cover?: string | null): Artwork | null => cover ? { id: id('artwork', cover), color: null, thumbhash: null } : null
  const refOf = (value: z.output<typeof ref>): ArtistRef => ({ id: id('artist', value.id), name: value.name })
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
      const parsed = CreditRole.safeParse(subRole === 'ensemble' ? subRole : role.toLowerCase())
      return parsed.success ? [{ artist: refOf(artist), role: parsed.data, instrument: subRole || undefined }] : []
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
  function song(trackId: string, refresh = false): Promise<Song> {
    const cached = songs.get(trackId)
    if (cached && !refresh) return Promise.resolve(cached)
    const pending = fetching.get(trackId)
    if (pending) return pending
    const request = call('getSong', { id: remote(trackId) }).then(result => {
      if (!result.song) throw new ApiError(404, 'not_found', 'This song is no longer on the server.')
      const value = read(songSchema, result.song)
      track(value)
      return value
    }).finally(() => fetching.delete(trackId))
    fetching.set(trackId, request)
    return request
  }
  async function artistSongs(artist: Artist & { album: Album[] }, count: number, options?: CallOptions): Promise<Song[]> {
    const page = z.object({ song: list(songSchema) })
    const top = await call('getTopSongs', {
      artist: artist.name, id: supports('topSongsByArtistId') ? artist.id : undefined, count, ...folder,
    }, options).catch(optional)
    const ranked = page.safeParse(top?.topSongs).data?.song
    if (ranked?.length) return ranked

    // Many servers only provide top songs when a separate metadata service is
    // configured. Keep the artist's Play and Shuffle usable on a local-only server.
    const search = await call('search3', {
      query: artist.name, songCount: 50, artistCount: 0, albumCount: 0, ...folder,
    }, options).catch(optional)
    const matches = page.safeParse(search?.searchResult3).data?.song.filter(song =>
      !song.isVideo && (song.artistId === artist.id || song.artists.some(a => a.id === artist.id)
        || song.albumArtists.some(a => a.id === artist.id))) ?? []
    if (matches.length) return matches.sort((a, b) =>
      (b.playCount ?? 0) - (a.playCount ?? 0) || Number(Boolean(b.starred)) - Number(Boolean(a.starred))
      || (b.userRating ?? 0) - (a.userRating ?? 0)).slice(0, count)
    const first = artist.album[0]
    if (!first) return []
    const detail = await call('getAlbum', { id: first.id }, options).catch(optional)
    return page.safeParse(detail?.album).data?.song.filter(song => !song.isVideo).slice(0, count) ?? []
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
