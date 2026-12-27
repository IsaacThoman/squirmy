import { MixSeed, type MixDetail, type PlaylistSummary, type TrackSummary } from '@squirmy/contracts'
import { PLAYLIST_NAME_MAX_LENGTH } from '@squirmy/contracts/runtime'
import { z } from 'zod'
import { ApiError } from '../api/unvalidated.js'
import { collectionArt } from './helpers.js'
import { optional, read, type SubsonicApi } from './subsonic-api.js'
import { albumDetailParser, artistDetailParser, genres, songListParser, sonicMatchParser, type Metadata, type Song } from './subsonic-metadata.js'
import type { ExternalBackend, ExternalOptions } from './types.js'

const songs = songListParser
const matches = sonicMatchParser
const sequence = z.object({ seed: MixSeed, name: z.string(), ids: z.array(z.uuid()) })

export function subsonicRadio(
  { id, remote }: ExternalOptions, { call, folder, supports }: SubsonicApi, meta: Metadata,
  createPlaylist: (name: string, trackIds: string[]) => Promise<PlaylistSummary>,
): ExternalBackend['radio'] {
  async function start(seed: MixSeed) {
    const key = remote(seed.id)
    if (seed.type === 'track') {
      const opener = await meta.song(seed.id)
      return { opener, title: opener.title }
    }
    if (seed.type === 'album') {
      const album = read(albumDetailParser, (await call('getAlbum', { id: key })).album)
      return { opener: album.song[0], title: album.name }
    }
    const artist = read(artistDetailParser, (await call('getArtist', { id: key, ...folder })).artist)
    const [opener] = await meta.artistSongs(artist, 1)
    return { opener, title: artist.name }
  }

  async function related(opener: Song, seed: MixSeed): Promise<Song[]> {
    if (supports('sonicSimilarity')) {
      const result = await call('getSonicSimilarTracks', { id: opener.id, count: 40 }).catch(optional)
      const parsed = matches.safeParse(result?.sonicMatch)
      if (parsed.success && parsed.data.length) return parsed.data.map(match => match.entry)
    }
    const similar = await call('getSimilarSongs2', { id: remote(seed.id), count: 40, ...folder }).catch(optional)
    const foundResult = songs.safeParse(similar?.similarSongs2)
    if (foundResult.success && foundResult.data.song.length) return foundResult.data.song
    // Several servers rely on optional metadata lookups for song radio. Use the
    // server's own library in the seed genre when none of those lookups hit.
    const genre = genres(opener)[0]
    if (!genre) return []
    const random = await call('getRandomSongs', { size: 40, genre, ...folder })
    return read(songs, random.randomSongs ?? {}).song
  }

  async function mix(seed: MixSeed): Promise<MixDetail> {
    const { opener, title } = await start(seed)
    if (!opener) throw new ApiError(409, 'not_playable', 'This server has no songs to start a mix with.')
    const tracks: TrackSummary[] = []
    const seen = new Set<string>()
    for (const song of [opener, ...await related(opener, seed)]) {
      if (seen.has(song.id) || song.isVideo) continue
      seen.add(song.id)
      tracks.push(meta.track(song))
    }
    if (tracks.length < 2) throw new ApiError(404, 'not_found', 'No similar songs found on this server.')
    // Random and similarity results can change on every request. Keep the exact order
    // with the mix ID so a playlist snapshot saves what was on screen.
    const name = 'Similar to ' + title
    const mixId = id('mix', JSON.stringify({ seed, name, ids: tracks.map(t => t.id) }))
    return detail(mixId, seed, name, tracks)
  }

  function detail(mixId: string, seed: MixSeed, name: string, tracks: TrackSummary[]): MixDetail {
    return {
      id: mixId, seed, name,
      description: [...new Set(tracks.map(t => t.artistCredit))].slice(0, 3).join(', '),
      artworks: collectionArt(tracks),
      trackCount: tracks.length, durationMs: tracks.reduce((sum, t) => sum + t.durationMs, 0),
      generatedAt: new Date().toISOString(), liked: false, custom: false, tracks,
    }
  }
  const saved = (mixId: string) => read(sequence, JSON.parse(remote(mixId)))
  return {
    async mix(mixId) {
      const { seed, name, ids } = saved(mixId)
      return detail(mixId, seed, name, (await meta.summaries(ids)).tracks)
    },
    async snapshotMix(mixId, body = {}) {
      const { name, ids } = saved(mixId)
      return createPlaylist(body.name ?? name.slice(0, PLAYLIST_NAME_MAX_LENGTH), ids)
    },
    trackMix: id => mix({ type: 'track', id }), artistMix: id => mix({ type: 'artist', id }), albumMix: id => mix({ type: 'album', id }),
  }
}
