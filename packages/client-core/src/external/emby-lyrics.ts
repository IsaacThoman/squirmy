import { z } from 'zod'
import { ApiError, type ApiClient } from '../api/unvalidated.js'
import { parseLrc } from '../lyrics.js'
import { ticksMs, type JellyfinClient } from './jellyfin-client.js'

const streams = z.array(z.object({
  Type: z.string(), Index: z.number().int().nonnegative().nullish(), Codec: z.string().nullish(),
  Extradata: z.string().nullish(), Title: z.string().nullish(), IsTextSubtitleStream: z.boolean().nullish(),
})).nullish()
const item = z.object({
  MediaStreams: streams,
  MediaSources: z.array(z.object({ Id: z.string(), MediaStreams: streams })).nullish(),
})
const events = z.object({
  TrackEvents: z.array(z.object({ Text: z.string(), StartPositionTicks: z.number().nullish() })).nullish(),
})

function stamp(ticks: number) {
  const ms = ticksMs(ticks)
  return '[' + String(Math.floor(ms / 60_000)).padStart(2, '0') + ':' + ((ms % 60_000) / 1000).toFixed(3).padStart(6, '0') + ']'
}

/** Emby exposes LRC sidecars and embedded lyrics as text subtitle streams.
 * Stream.js is a JSON array of cues wrapped in TrackEvents. Never follow a
 * DeliveryUrl from a remote server or treat the response as executable code. */
export function embyLyrics(client: JellyfinClient): ApiClient['catalog']['lyrics'] {
  return async (trackId, _, opts) => {
    const id = encodeURIComponent(client.remote(trackId))
    const data = await client.request(client.itemPath(id), item, { ...opts, query: { fields: 'MediaSources,MediaStreams' } })
    const sources = data.MediaSources?.length ? data.MediaSources : [{ Id: '', MediaStreams: data.MediaStreams }]
    const candidates = sources.flatMap(source => (source.MediaStreams ?? data.MediaStreams ?? [])
      .filter(stream => stream.Type === 'Subtitle' && (stream.IsTextSubtitleStream || /^(text|lrc|srt|subrip|ass|vtt)$/i.test(stream.Codec ?? '') || stream.Title === 'Lyrics'))
      .map(stream => ({ source: source.Id, stream })))
    candidates.sort((a, b) => Number(b.stream.Codec === 'lrc') - Number(a.stream.Codec === 'lrc'))
    for (const { source, stream } of candidates) {
      let raw = stream.Extradata?.trim()
      if (!raw && source && stream.Index != null) {
        const path = '/Items/' + id + '/' + encodeURIComponent(source) + '/Subtitles/' + stream.Index + '/Stream.js'
        const result = await client.request(path, events, opts).catch(error => {
          if (error instanceof ApiError && error.status === 404) return null
          throw error
        })
        raw = result?.TrackEvents?.map(event => (event.StartPositionTicks == null ? '' : stamp(event.StartPositionTicks)) + event.Text).join('\n')
      }
      if (!raw) continue
      const lines = parseLrc(raw)
      const plain = lines.length ? lines.map(line => line.text).join('\n').trim() : raw.trim()
      if (plain) return { trackId, source: 'Emby', instrumental: false, plain, synced: lines.length ? raw : null, lines }
    }
    throw new ApiError(404, 'not_found', 'No lyrics found.')
  }
}
