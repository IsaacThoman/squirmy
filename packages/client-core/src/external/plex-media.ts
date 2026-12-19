import type { Lyrics } from '@squirmy/contracts'
import { ApiError, type ApiClient, type CallOptions } from '../api/unvalidated.js'
import { parseLrc } from '../lyrics.js'
import { externalPlayback } from './helpers.js'
import type { PlexApi } from './plex-api.js'
import type { ExternalBackend, ExternalOptions } from './types.js'

function parseLyrics(trackId: string, raw: string): Lyrics | null {
  const body = raw.trim()
  if (!body || /^(?:<(!doctype|html|response)|[{])/i.test(body)) return null
  const lines = parseLrc(body)
  const plain = lines.length ? lines.map(line => line.text).join('\n').trim() : body
  if (!plain) return null
  return { trackId, source: 'Plex', instrumental: false, plain, synced: lines.length ? body : null, lines }
}

export function plexMedia({ account, id, remote, randomUUID }: ExternalOptions, api: PlexApi) {
  const path = (trackId: string) => '/library/metadata/' + encodeURIComponent(remote(trackId))
  const blocked = () => new ApiError(403, 'forbidden', 'Plex doesn’t allow this download.')
  async function audio(trackId: string, opts?: CallOptions) {
    const result = await api.call(path(trackId), { includeLyrics: 1 }, opts)
    const track = result.Metadata?.[0]
    const mediaIndex = track?.Media?.findIndex(m => {
      const p = m.Part?.[0]
      return p?.key && p.accessible !== false && p.exists !== false
    }) ?? -1
    const media = track?.Media?.[mediaIndex]
    const part = media?.Part?.[0]
    if (track?.type !== 'track' || !media || !part?.key?.startsWith('/library/parts/')) {
      throw new ApiError(404, 'not_found', 'Plex couldn’t find a playable file for this song.')
    }
    return { track, media, mediaIndex, part, key: part.key, allowSync: result.allowSync }
  }
  const lyrics: ApiClient['catalog']['lyrics'] = async (trackId, _, opts) => {
    const { part } = await audio(trackId, opts)
    const streams = part.Stream?.filter(s => s.streamType === 4 && s.key?.startsWith('/library/streams/')) ?? []
    const priority = (s: typeof streams[number]) => Number(s.timed || s.codec === 'lrc') * 2 + Number(!!s.selected)
    for (const stream of streams.sort((a, b) => priority(b) - priority(a))) {
      try {
        // Plex returns the source LRC or plain text when the client requests */*.
        const found = parseLyrics(trackId, await api.text(stream.key!, opts))
        if (found) return found
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404) throw error
      }
    }
    throw new ApiError(404, 'not_found', 'Plex has no lyrics for this song.')
  }
  const playback: ApiClient['streaming']['playback'] = async (trackId, query = {}) => {
    const download = query.download || query.intent === 'download'
    if (download && !account.canDownload) throw blocked()
    const { track, part, media, key, mediaIndex, allowSync } = await audio(trackId)
    if (download && (allowSync === false || track.allowSync === false)) throw blocked()
    const audioStreams = part.Stream?.filter(s => s.streamType === 2)
    const stream = audioStreams?.find(s => s.selected) ?? audioStreams?.[0]
    const codec = (stream?.codec || media.audioCodec || part.container || media.container || 'unknown').toLowerCase()
    const container = part.container ?? media.container
    const bitrate = stream?.bitrate ?? media.bitrate
    const source = {
      codec, lossless: ['flac', 'alac', 'wav', 'aiff'].includes(codec) || codec.startsWith('pcm_'),
      bitrate: bitrate ? Math.round(bitrate * 1000) : null, sampleRate: stream?.samplingRate ?? null, bitDepth: stream?.bitDepth ?? null,
      channels: stream?.channels ?? media.audioChannels ?? null, bytes: part.size ?? null, versionId: null,
    }
    const common = {
      trackId, albumId: track.parentRatingKey ? id('album', track.parentRatingKey) : query.albumId ?? null,
      fileId: id('file', key), source, durationMs: track.duration ?? media.duration ?? part.duration ?? 0,
      normalization: stream && (stream.gain != null || stream.albumGain != null) ? {
        trackGainDb: stream.gain ?? null, trackPeak: stream.peak ?? null, albumGainDb: stream.albumGain ?? null, albumPeak: stream.albumPeak ?? null,
      } : null,
    }
    const cap = query.quality === 'data_saver' ? 192 : 320
    const incompatible = !!query.codecs && !query.codecs.split(',').includes(codec)
    const overLimit = query.quality && query.quality !== 'original' && (source.lossless || (bitrate ?? 0) > cap)
    if (!incompatible && !overLimit) {
      return externalPlayback({
        ...common, codec, lossless: source.lossless, bitrate: source.bitrate, bytes: source.bytes,
        bitDepth: source.bitDepth, sampleRate: source.sampleRate, url: api.url(key, download ? { download: 1 } : {}),
        ...((container === 'mp4' || container === 'm4a') && { mime: 'audio/mp4' }),
      })
    }
    return externalPlayback({
      ...common, codec: 'mp3', profile: cap === 192 ? 'mp3_192' : 'mp3_320', transcoded: true,
      transcodeReason: incompatible ? 'codec' : 'quality',
      url: api.url('/music/:/transcode/universal/start.mp3', {
        path: path(trackId), session: randomUUID(), protocol: 'http', directPlay: 0, directStream: 0,
        mediaIndex, partIndex: 0, audioCodec: 'mp3', maxAudioBitrate: cap, musicBitrate: cap,
        // PMS needs a base profile before it will apply extra capabilities.
        'X-Plex-Client-Profile-Name': 'Generic',
        'X-Plex-Client-Profile-Extra': 'add-transcode-target(type=musicProfile&context=streaming&protocol=http&container=mp3&audioCodec=mp3)',
      }),
    })
  }
  const downloadFile = (trackId: string) => playback(trackId, { intent: 'download', quality: 'original' })
  // Plex updates play counts from the timeline itself. Only offline plays that arrive
  // as a single stop need an explicit scrobble.
  let current: string | undefined
  const report: ExternalBackend['report'] = async play => {
    const ratingKey = remote(play.trackId)
    if (play.state === 'stopped' && current !== play.entryId) {
      if (play.listenedMs >= Math.min(play.durationMs > 0 ? play.durationMs / 2 : Infinity, 240000)) {
        await api.call('/:/scrobble', { key: ratingKey, identifier: 'com.plexapp.plugins.library' })
      }
      return
    }
    await api.call('/:/timeline', {
      key: path(play.trackId), ratingKey, state: play.state, time: Math.max(0, Math.round(play.positionMs)),
      duration: Math.round(play.durationMs), 'X-Plex-Session-Identifier': play.entryId,
    })
    current = play.state === 'stopped' ? undefined : play.entryId
  }
  return { lyrics, streaming: { playback }, downloadFile, report }
}
