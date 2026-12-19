import { z } from 'zod'
import { ApiError } from '../api/unvalidated.js'
import { localId } from './identity.js'
import { externalPlayback } from './helpers.js'
import { optional, type SubsonicApi } from './subsonic-api.js'
import { durationMs, type Metadata, type Song } from './subsonic-metadata.js'
import type { ExternalBackend, ExternalOptions } from './types.js'

const decision = z.object({
  canTranscode: z.literal(true), transcodeParams: z.string().min(1),
  transcodeStream: z.object({
    protocol: z.literal('http'), codec: z.literal('mp3'), audioBitrate: z.number().nullish(), audioSamplerate: z.number().nullish(),
  }),
})

function codecOf(song: Song) {
  const suffix = (song.suffix || song.contentType?.replace(/^audio\/(x-)?/, '') || '').toLowerCase()
  if (suffix === 'm4a' || suffix === 'mp4') return song.contentType === 'audio/alac' ? 'alac' : 'aac'
  if (suffix === 'ogg' || suffix === 'oga') return 'vorbis'
  if (suffix === 'mpeg') return 'mp3'
  if (suffix === 'aif') return 'aiff'
  return suffix
}

export function streaming({ id, account, localUserId }: ExternalOptions, { supports, url, call }: SubsonicApi, metadata: Metadata): ExternalBackend['streaming'] {
  return {
    async playback(trackId, query = {}) {
      const download = query.download || query.intent === 'download'
      if (download && !account.canDownload) throw new ApiError(403, 'forbidden', 'This account cannot download songs.')
      const song = await metadata.song(trackId)
      const codec = codecOf(song)
      const codecs = query.codecs?.split(',')
      const lossless = ['flac', 'alac', 'wav', 'aiff'].includes(codec)
      const cap = query.quality === 'data_saver' ? 192 : 320
      const overLimit = query.quality && query.quality !== 'original' && (lossless || (song.bitRate ?? 0) > cap)
      const incompatible = codecs?.length && !codecs.includes(codec)
      const transcode = incompatible || overLimit
      const source = {
        codec, lossless, bitrate: song.bitRate ? Math.round(song.bitRate * 1000) : null,
        sampleRate: song.samplingRate || null, bitDepth: song.bitDepth || null, channels: song.channelCount || null,
        bytes: song.size || null, versionId: null,
      }
      const gain = song.replayGain
      const common = {
        trackId, fileId: localId(localUserId, 'file', song.id, String(song.size), String(song.suffix), String(song.duration)),
        albumId: song.albumId ? id('album', song.albumId) : query.albumId ?? null, durationMs: durationMs(song), source,
        normalization: gain && (gain.trackGain != null || gain.albumGain != null) ? {
          trackGainDb: gain.trackGain ?? null, albumGainDb: gain.albumGain ?? null,
          trackPeak: gain.trackPeak ?? null, albumPeak: gain.albumPeak ?? null,
        } : null,
      }
      if (!transcode) {
        return externalPlayback({
          ...common, codec, lossless, bitrate: source.bitrate, sampleRate: source.sampleRate,
          bitDepth: source.bitDepth, bytes: source.bytes, ...(song.contentType && { mime: song.contentType }),
          url: download ? url('download', { id: song.id }) : url('stream', { id: song.id, format: 'raw' }),
        })
      }
      // Request MP3 over HTTP so the native decoder can play even a live stream with no
      // Content-Length. Neither HLS nor the server's default player transcode is assumed.
      const media = { mediaId: song.id, mediaType: 'song' }
      const result = supports('transcoding') && await call('getTranscodeDecision', media, { json: {
        name: 'Squirmy', platform: query.engine ?? 'mobile', maxAudioBitrate: cap * 1000,
        maxTranscodingAudioBitrate: cap * 1000, directPlayProfiles: [], codecProfiles: [],
        transcodingProfiles: [{ container: 'mp3', audioCodec: 'mp3', protocol: 'http', maxAudioChannels: 2 }],
      } }).catch(optional)
      const target = result ? decision.safeParse(result.transcodeDecision).data : null
      const bitrate = target?.transcodeStream.audioBitrate || cap * 1000
      return externalPlayback({
        ...common, codec: 'mp3', bitrate, sampleRate: target?.transcodeStream.audioSamplerate || null,
        profile: bitrate <= 192000 ? 'mp3_192' : 'mp3_320', transcoded: true,
        transcodeReason: incompatible ? 'codec' : 'quality',
        url: target ? url('getTranscodeStream', { ...media, transcodeParams: target.transcodeParams })
          : url('stream', { id: song.id, format: 'mp3', maxBitRate: cap }),
      })
    },
  }
}

export function reporter({ remote }: ExternalOptions, { supports, call }: SubsonicApi): ExternalBackend['report'] {
  let current: string | undefined
  return async play => {
    const id = remote(play.trackId)
    const starting = current !== play.entryId
    const stopped = play.state === 'stopped'
    const qualifies = play.listenedMs >= Math.min(play.durationMs > 0 ? play.durationMs / 2 : Infinity, 240000)
    if (supports('playbackReport') && (!starting || !stopped)) {
      const media = { mediaId: id, mediaType: 'song', positionMs: Math.max(0, Math.round(play.positionMs)), ignoreScrobble: true }
      if (starting) await call('reportPlayback', { ...media, state: 'starting' }).catch(optional)
      await call('reportPlayback', { ...media, state: play.state }).catch(optional)
    } else if (!supports('playbackReport') && starting && play.state === 'playing') {
      await call('scrobble', { id, submission: false })
    }
    if (!stopped) current = play.entryId
    else if (!starting) current = undefined
    // A queued offline play arrives as a single stop. Use the same single submission
    // path for online plays and propagate failures so the client can retry later.
    if (stopped && qualifies) await call('scrobble', { id, time: Math.round(play.startedAt), submission: true })
  }
}
