import { z } from 'zod'
import type { Lyrics } from '@squirmy/contracts'
import { ApiError, type ApiClient } from '../api/unvalidated.js'
import { parseLrc } from '../lyrics.js'
import { embyLyrics } from './emby-lyrics.js'
import { externalPlayback } from './helpers.js'
import { jellyfinItem, queryString, ticksMs, type JellyfinClient } from './jellyfin-client.js'
import type { ExternalPlay } from './types.js'

const cue = z.object({ Position: z.number().int(), Start: z.number(), End: z.number().nullish() })
const lyricsResult = z.object({
  Metadata: z.object({ Offset: z.number().nullish(), IsSynced: z.boolean().nullish() }).nullish(),
  Lyrics: z.array(z.object({ Text: z.string(), Start: z.number().nullish(), Cues: z.array(cue).nullish().catch(null) })),
})
const number = z.number().nullish()
const audioStream = z.object({
  Type: z.string(), Codec: z.string().nullish(), Channels: number, SampleRate: number, BitDepth: number, BitRate: number,
})
const playbackInfo = z.object({
  PlaySessionId: z.string().nullish(), ErrorCode: z.string().nullish(),
  MediaSources: z.array(z.object({
    Id: z.string(), Container: z.string().nullish(), ETag: z.string().nullish(), RunTimeTicks: number, Size: number, Bitrate: number,
    SupportsDirectPlay: z.boolean().nullish(), SupportsDirectStream: z.boolean().nullish(), SupportsTranscoding: z.boolean().nullish(),
    MediaStreams: z.array(audioStream).nullish(),
  })).nullish(),
})
const downloadItem = {
  parse(raw: unknown) {
    const item = jellyfinItem.parse(raw)
    const MediaSources = playbackInfo.shape.MediaSources.parse((raw as Record<string, unknown>).MediaSources)
    return { ...item, MediaSources }
  },
}
const directContainers = ['aac', 'mp3', 'flac', 'wav', 'm4a', 'mp4', 'aiff', 'ogg', 'opus', 'oga', 'alac', 'eac3', 'ac3']

function stamp(ms: number) {
  return String(Math.floor(ms / 60_000)).padStart(2, '0') + ':' + ((ms % 60_000) / 1000).toFixed(3).padStart(6, '0')
}

/** Rebuild word timing from character offsets. Jellyfin measures both cue and line times in ticks. */
function toLyrics(trackId: string, result: z.infer<typeof lyricsResult>): Lyrics {
  const offset = result.Metadata?.Offset ?? 0
  const timed = result.Metadata?.IsSynced === false ? [] : result.Lyrics.flatMap(line => {
    if (line.Start == null) return []
    const startMs = ticksMs(line.Start - offset)
    const cues = line.Cues?.filter(c => c.Position >= 0 && c.Position < line.Text.length) ?? []
    const enhanced = cues.map((c, i) => {
      const text = line.Text.slice(c.Position, cues[i + 1]?.Position)
      return '<' + stamp(ticksMs(c.Start - offset)) + '>' + text
    }).join('')
    const end = cues.at(-1)?.End
    const words = cues.length ? line.Text.slice(0, cues[0]!.Position) + enhanced + (end == null ? '' : '<' + stamp(ticksMs(end - offset)) + '>') : line.Text
    return ['[' + stamp(startMs) + ']' + words]
  })
  const lines = parseLrc(timed.join('\n'))
  // Preserve a cue that ended before the next one began (e.g. a rest).
  const byTime = new Map(lines.map(line => [line.startMs, line]))
  for (const row of result.Lyrics) {
    if (!row.Cues?.length || row.Start == null) continue
    const line = byTime.get(ticksMs(row.Start - offset))
    if (!line?.words || line.words.length !== row.Cues.length || line.text !== row.Text.trim()) continue
    for (const [index, word] of line.words.entries()) {
      const end = row.Cues[index]?.End
      if (end != null) word.endMs = Math.max(word.startMs, ticksMs(end - offset))
    }
  }
  const plain = result.Lyrics.map(line => line.Text).join('\n').trim()
  if (!plain) throw new ApiError(404, 'not_found', 'No lyrics found.')
  return {
    trackId, source: 'Jellyfin', instrumental: false, plain: plain || null,
    synced: lines.map(line => '[' + stamp(line.startMs) + ']' + line.text).join('\n') || null, lines,
  }
}

type PlaySource = { PlaySessionId: string; MediaSourceId: string; PlayMethod: 'Transcode' | 'DirectPlay' }
type ActivePlay = { source: PlaySource; trackId: string; favorite?: boolean; stopSent?: boolean }

export function jellyfinMedia(client: JellyfinClient) {
  const { account, remote, request, baseUrl, randomUUID, emby, name, userPath } = client
  const { deviceId, userId } = account
  const pending = new Map<string, PlaySource>()
  const playing = new Map<string, ActivePlay>()
  const updates = new Map<string, Promise<void>>()

  const lyrics: ApiClient['catalog']['lyrics'] = emby ? embyLyrics(client) : async (trackId, _, opts) =>
    toLyrics(trackId, await request('/Audio/' + encodeURIComponent(remote(trackId)) + '/Lyrics', lyricsResult, opts))

  const blocked = () => new ApiError(403, 'forbidden', name + ' doesn’t allow this download.')
  // Emby rejects Jellyfin's ApiKey spelling on media requests.
  const mediaAuth = { [emby ? 'api_key' : 'ApiKey']: client.token }
  const downloadUrl = (itemId: string) => baseUrl + '/Items/' + itemId + '/Download' + queryString(mediaAuth)

  // Saving an attachment does not require a compatible decoder or a playback session.
  // The /Download endpoint returns the original file, regardless of the device profile.
  async function downloadFile(trackId: string) {
    if (!account.canDownload) throw blocked()
    const itemId = encodeURIComponent(remote(trackId))
    const item = await request(client.itemPath(itemId), downloadItem, { query: { userId, fields: 'MediaSources,PlayAccess' } })
    if (item.Type !== 'Audio' || item.CanDownload === false || item.PlayAccess === 'None') throw blocked()
    const source = item.MediaSources?.find(row => row.Id === item.Id) ?? item.MediaSources?.[0]
    const stream = source?.MediaStreams?.find(row => row.Type === 'Audio')
    const codec = stream?.Codec?.toLowerCase() || source?.Container?.split(',')[0]?.toLowerCase() || 'unknown'
    return externalPlayback({
      url: downloadUrl(itemId), trackId, albumId: item.AlbumId ? client.id('album', item.AlbumId) : null,
      fileId: client.id('file', (source?.Id ?? item.Id) + '/' + (source?.ETag ?? '')),
      codec, bitrate: stream?.BitRate ?? source?.Bitrate ?? null, bytes: source?.Size ?? null,
      sampleRate: stream?.SampleRate ?? null, bitDepth: stream?.BitDepth ?? null,
      durationMs: ticksMs(source?.RunTimeTicks ?? item.RunTimeTicks),
    })
  }

  const playback: ApiClient['streaming']['playback'] = async (trackId, query = {}) => {
    const download = query.download || query.intent === 'download'
    if (download && !account.canDownload) throw blocked()
    const itemId = encodeURIComponent(remote(trackId))
    const supported = (query.codecs || 'flac,aac,alac,mp3,wav,aiff').split(',').map(c => c.toLowerCase())
    const bitrate = query.quality === 'data_saver' ? 192_000 : 320_000
    const max = query.quality === 'original' || !query.quality ? 100_000_000 : bitrate
    const deviceProfile = {
      Name: 'Squirmy', MaxStreamingBitrate: max, MaxStaticBitrate: max, MusicStreamingTranscodingBitrate: bitrate,
      DirectPlayProfiles: [{
        Type: 'Audio', Container: directContainers.join(','), AudioCodec: supported.join(','),
      }],
      TranscodingProfiles: [{ Type: 'Audio', Context: 'Streaming', Protocol: 'http', Container: 'mp3', AudioCodec: 'mp3', MaxAudioChannels: '2' }],
    }
    const [info, item] = await Promise.all([
      request('/Items/' + itemId + '/PlaybackInfo', playbackInfo, {
        method: 'POST', query: { userId }, body: { UserId: userId, DeviceProfile: deviceProfile, MaxStreamingBitrate: max },
      }),
      client.item(trackId),
    ])
    if (download && item.CanDownload === false) throw blocked()
    if (info.ErrorCode === 'NotAllowed' || item.PlayAccess === 'None') throw new ApiError(403, 'forbidden', name + ' has disabled playback for this song.')
    const source = info.MediaSources?.find(s => s.SupportsDirectPlay || s.SupportsDirectStream) ?? info.MediaSources?.[0]
    if (!source || info.ErrorCode) throw new ApiError(409, 'not_playable', name + ' couldn’t find a playable audio file.')
    const stream = source.MediaStreams?.find(s => s.Type === 'Audio')
    // Jellyfin may use FFmpeg's full alias list, e.g. "mov,mp4,m4a,3gp,3g2,mj2".
    // Preserve the MP4 hint so offline AAC files are saved as .m4a, not raw ADTS.
    const containers = source.Container?.toLowerCase().split(',').map(c => c.trim()) ?? []
    const container = containers.find(c => directContainers.includes(c))
    const rawCodec = stream?.Codec?.toLowerCase() || container || ''
    const codec = rawCodec.startsWith('pcm_') ? (container === 'aiff' ? 'aiff' : 'wav') : rawCodec
    const sourceBitrate = stream?.BitRate ?? source.Bitrate ?? null
    const compatible = supported.includes(codec)
    const transcode = !compatible || (!!source.Container && !container) || (!source.SupportsDirectPlay && !source.SupportsDirectStream) ||
      (!!source.SupportsTranscoding && sourceBitrate != null && sourceBitrate > max)
    if (transcode && !source.SupportsTranscoding) throw new ApiError(409, 'not_playable', name + ' can’t transcode this format for this device.')
    const playSessionId = info.PlaySessionId || randomUUID().replaceAll('-', '')
    const media = { MediaSourceId: source.Id, PlaySessionId: playSessionId, DeviceId: deviceId, ...mediaAuth }
    // Construct the path under the configured origin and proxy prefix. Never attach
    // credentials to a transcoding URL returned by a remote server.
    const url = transcode
      ? baseUrl + '/Audio/' + itemId + '/stream.mp3' + queryString({
        ...media, AudioCodec: 'mp3', AudioBitRate: bitrate, Static: false, EnableAutoStreamCopy: false, AllowAudioStreamCopy: false, MaxAudioChannels: 2,
      })
      : download ? downloadUrl(itemId)
        : baseUrl + '/Audio/' + itemId + '/stream' + queryString({ ...media, Static: true })
    if (!download && query.intent !== 'cache') {
      pending.set(trackId, { MediaSourceId: source.Id, PlaySessionId: playSessionId, PlayMethod: transcode ? 'Transcode' : 'DirectPlay' })
      if (pending.size > 16) pending.delete(pending.keys().next().value!)
    }
    const original = externalPlayback({
      url, trackId, albumId: query.albumId ?? (item.AlbumId ? client.id('album', item.AlbumId) : null),
      fileId: client.id('file', source.Id + '/' + (source.ETag ?? '')), codec, bitrate: sourceBitrate,
      bytes: source.Size ?? null, sampleRate: stream?.SampleRate ?? null, bitDepth: stream?.BitDepth ?? null,
      durationMs: ticksMs(source.RunTimeTicks ?? item.RunTimeTicks),
      ...(['mp4', 'm4a'].includes(container ?? '') && { mime: 'audio/mp4' }),
      ...((container === 'ac3' || container === 'eac3') && { mime: 'audio/' + container }),
      normalization: item.NormalizationGain != null || item.AlbumNormalizationGain != null ? {
        trackGainDb: item.NormalizationGain ?? null, albumGainDb: item.AlbumNormalizationGain ?? null,
        trackPeak: null, albumPeak: null,
      } : null,
    })
    original.source.channels = stream?.Channels ?? null
    if (!transcode) return original
    return {
      ...original, profile: bitrate === 320_000 ? 'mp3_320' : 'mp3_192', codec: 'mp3',
      mime: 'audio/mpeg', lossless: false, bitrate, bytes: null, bitDepth: null, sampleRate: null,
      transcoded: true, transcodeReason: compatible ? 'quality' : 'codec',
    }
  }

  // A progress update and a tap on the heart can overlap. Serialize changes only
  // for the same item so a late progress response can't undo a newer edit.
  async function update(id: string, send: () => Promise<void>) {
    const work = (updates.get(id) ?? Promise.resolve()).catch(() => {}).then(send)
    updates.set(id, work)
    try {
      await work
    } finally {
      if (updates.get(id) === work) updates.delete(id)
    }
  }

  async function writeFavorite(localId: string, liked: boolean) {
    await request((emby ? userPath + '/FavoriteItems/' : '/UserFavoriteItems/') + encodeURIComponent(remote(localId)), z.unknown(), { method: liked ? 'POST' : 'DELETE', query: { userId } })
  }

  async function favorite(type: string, localId: string, liked: boolean) {
    if (type === 'mix') throw new ApiError(400, 'unsupported', name + ' Instant Mixes can’t be saved as favorites.')
    await update(localId, async () => {
      await writeFavorite(localId, liked)
      if (!emby) for (const entry of playing.values()) if (entry.trackId === localId) entry.favorite = liked
    })
    return { ok: true as const, savedAt: null }
  }

  async function sendReport(play: ExternalPlay) {
    const item = remote(play.trackId)
    const current = playing.get(play.entryId)
    const stopped = play.state === 'stopped'
    if (!current && stopped) {
      // Offline playback is replayed as a single final report. Never create a fake live session.
      if (play.listenedMs >= Math.min(play.durationMs > 0 ? play.durationMs / 2 : Infinity, 240_000)) {
        // Emby accepts a UTC yyyyMMddHHmmss value and rejects ISO separators.
        const date = new Date(play.startedAt).toISOString()
        await request((emby ? userPath + '/PlayedItems/' : '/UserPlayedItems/') + encodeURIComponent(item), z.unknown(), {
          method: 'POST', query: { userId, datePlayed: emby ? date.slice(0, 19).replace(/[-:T]/g, '') : date },
        })
      }
      return
    }
    const source = current?.source ?? pending.get(play.trackId) ?? {
      PlaySessionId: randomUUID().replaceAll('-', ''), MediaSourceId: item, PlayMethod: 'DirectPlay' as const,
    }
    if (!current?.stopSent) {
      await request('/Sessions/Playing' + (stopped ? '/Stopped' : current ? '/Progress' : ''), z.unknown(), {
        method: 'POST', body: {
          ...source, ItemId: item, PositionTicks: Math.round(play.positionMs * 10_000), IsPaused: play.state === 'paused',
          CanSeek: true, IsMuted: false,
        },
      })
      if (current && stopped) current.stopSent = true
    }
    // Jellyfin 12.4 writes the favorite flag cached at playback start on every
    // Progress and Stopped call. Reassert only a heart changed during this play.
    // If that fails, the retry must not submit the same stop a second time.
    if (current?.favorite !== undefined) await writeFavorite(play.trackId, current.favorite)
    if (stopped) playing.delete(play.entryId)
    else if (!current) {
      pending.delete(play.trackId)
      playing.set(play.entryId, { source, trackId: play.trackId })
    }
  }
  return { lyrics, playback, downloadFile, favorite, report: (play: ExternalPlay) => update(play.trackId, () => sendReport(play)) }
}
