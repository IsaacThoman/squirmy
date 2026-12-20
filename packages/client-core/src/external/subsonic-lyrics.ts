import { utf8ToBytes } from '@noble/hashes/utils.js'
import type { LyricLine, Lyrics } from '@squirmy/contracts'
import { z } from 'zod'
import { ApiError, type ApiClient } from '../api/unvalidated.js'
import { parseLrc, stripWordStamps, withLyricAlternates } from '../lyrics.js'
import { optional, read, type SubsonicApi } from './subsonic-api.js'
import { list, type Metadata } from './subsonic-metadata.js'
import type { ExternalOptions } from './types.js'

const time = z.number().nullish()
const cueLine = z.object({
  index: z.number(), value: z.string(), agentId: z.string().nullish(),
  cue: list(z.object({ start: z.number(), end: time, value: z.string(), byteStart: time })),
})
const layer = z.object({
  kind: z.string().nullish(), synced: z.boolean(), offset: time,
  line: list(z.object({ start: time, end: time, value: z.string() })),
  cueLine: list(cueLine).catch([]), agents: list(z.object({ id: z.string(), role: z.string() })).catch([]),
})
type Layer = z.output<typeof layer>
const adjust = (start: number, offset = 0) => Math.max(0, Math.round(start - offset))

/** Byte offsets in v2 refer to the UTF-8 cue line, not JavaScript string indices.
 * Keep punctuation and spaces between cues as part of the preceding word. */
function words(line: z.output<typeof cueLine>, offset: number, end: number | undefined) {
  if (!line.cue.length) return undefined
  const offsets = new Map<number, number>()
  let byte = 0
  let index = 0
  for (const char of line.value) {
    offsets.set(byte, index)
    byte += utf8ToBytes(char).length
    index += char.length
  }
  let cursor = 0
  const starts: number[] = []
  for (const cue of line.cue) {
    const start = cue.byteStart != null ? offsets.get(cue.byteStart) : line.value.indexOf(cue.value, cursor)
    if (start == null || start < cursor || !line.value.startsWith(cue.value, start)) return undefined
    starts.push(start)
    cursor = start + cue.value.length
  }
  return line.cue.map((cue, index) => {
    const next = line.cue[index + 1]
    const stop = cue.end ?? next?.start ?? Math.min(end ?? Infinity, cue.start + 1000)
    return {
      startMs: adjust(cue.start, offset), endMs: adjust(Math.max(cue.start, stop), offset),
      text: line.value.slice(index === 0 ? 0 : starts[index], starts[index + 1]),
    }
  })
}

function timed(layer: Layer): LyricLine[] {
  if (!layer.synced) return []
  const offset = layer.offset ?? 0
  // Legacy responses can carry inline word stamps and same-time translations in the
  // ordinary line values. Shift both the lines and their individual words exactly once.
  if (!layer.cueLine.length) {
    const source = lrc(layer.line.flatMap(line => line.start == null ? [] : [{ startMs: Math.round(line.start), text: line.value }]))
    return source ? parseLrc('[offset:' + Math.round(offset) + ']\n' + source) : []
  }
  const main = layer.agents.find(agent => agent.role === 'main')?.id
  const cues = new Map<number, z.output<typeof cueLine>>()
  for (const line of layer.cueLine) {
    if (!cues.has(line.index) || main && line.agentId === main) cues.set(line.index, line)
  }
  return layer.line.flatMap((line, index) => {
    if (line.start == null) return []
    const cue = cues.get(index)
    const timing = cue && cue.value === line.value ? words(cue, offset, line.end ?? layer.line[index + 1]?.start ?? undefined) : undefined
    return [{ startMs: adjust(line.start, offset), text: line.value, ...(timing && { words: timing }) }]
  }).sort((a, b) => a.startMs - b.startMs)
}

function lrc(lines: LyricLine[]) {
  return lines.map(({ startMs, text }) => {
    const minutes = String(Math.floor(startMs / 60000)).padStart(2, '0')
    const seconds = ((startMs % 60000) / 1000).toFixed(3).padStart(6, '0')
    return `[${minutes}:${seconds}]${text}`
  }).join('\n') || null
}

function structured(trackId: string, layers: Layer[]): Lyrics | undefined {
  const available = layers.filter(x => x.line.some(line => line.value.trim()))
  const originals = available.filter(x => !x.kind || x.kind === 'main')
  const main = originals.find(x => x.synced && x.cueLine.length) ?? originals.find(x => x.synced) ?? originals[0] ?? available[0]
  if (!main) return
  const alternate = (kinds: string[]) => {
    const layer = available.find(x => x !== main && kinds.includes(x.kind ?? ''))
    return layer ? lrc(timed(layer)) : null
  }
  const translation = alternate(['translation'])
  const romanized = alternate(['pronunciation', 'romanization', 'romanized', 'transliteration'])
  const lines = withLyricAlternates(timed(main), { translation, romanized })
  return {
    trackId, lines, synced: lrc(lines), plain: stripWordStamps(main.line.map(line => line.value).join('\n')),
    translation, romanized, instrumental: false, source: 'OpenSubsonic',
  }
}

export function lyrics({ remote }: ExternalOptions, { call, supports }: SubsonicApi, { song }: Metadata): ApiClient['catalog']['lyrics'] {
  return async (trackId, _query, options) => {
    if (supports('songLyrics')) {
      const result = await call('getLyricsBySongId', { id: remote(trackId), enhanced: supports('songLyrics:2') || undefined }, options)
        .catch(error => {
          if (error instanceof ApiError && [400, 404].includes(error.status)) return optional(error)
          throw error
        })
      if (result) {
        const layers = read(z.object({ structuredLyrics: list(layer.nullable().catch(null)) }), result.lyricsList ?? {}).structuredLyrics
        const answer = structured(trackId, layers.filter(value => value != null))
        if (answer) return answer
      }
    }
    const { artist, title } = await song(trackId)
    const result = await call('getLyrics', { artist, title }, options)
    const text = z.object({ value: z.string() }).safeParse(result.lyrics).data?.value
    if (!text?.trim()) throw new ApiError(404, 'not_found', 'There are no lyrics for this song.')
    const lines = parseLrc(text)
    return {
      trackId, lines, synced: lrc(lines), plain: lines.length ? lines.map(line => line.text).join('\n') : text,
      instrumental: false, source: 'Subsonic',
    }
  }
}
