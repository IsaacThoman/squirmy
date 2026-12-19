import { playlistVisibleTo } from '../../userdata/playlist-access.js'
/** Media retrieval: stream, download, cover art and lyrics. */
import { parseLrc as parseEnhancedLrc, stripWordStamps } from '@squirmy/client-core'
import { ART_SIZES, type ArtSize } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../../database/client.js'
import { AppError } from '../../../lib/errors.js'
import { matchKey } from '../../../lib/text.js'
import { openOriginal } from '../../artwork/recover.js'
import { rendition } from '../../artwork/renditions.js'
import { albumByBlockedArtist, recordingBlockedFor, recordingNotBlocked } from '../../catalog/blocked.js'
import { trackExplicit } from '../../catalog/credits.js'
import { assertFileAllowed, explicitAllowed, recordingExplicit } from '../../catalog/explicit.js'
import { storedTrackLyrics } from '../../catalog/pages.js'
import { openStream, selectFile } from '../../streaming/index.js'
import { streamSignal } from '../../streaming/files.js'
import { profiles } from '../../streaming/profiles.js'
import { expectId } from '../ids.js'
import { notAuthorized, notFound, sent, type Context, type Handler, type Payload } from '../protocol.js'
import { xmlText } from '../serialize.js'
import { hasPresentFile, presentFiles, servableArt } from '../sql.js'
import { exactLength, liveEncode, liveMime, planStream } from '../transcode.js'
import { playableFile, waitPolicy } from '../on-demand.js'
import { trackSummaries } from '../../catalog/summaries.js'
import type { SubsonicUser } from '../auth.js'
import { resolve } from './browsing.js'

function rangeHeaders(context: Context) {
  const { request } = context
  return { range: request.headers.range, ifRange: [request.headers['if-range']].flat()[0], head: request.method === 'HEAD' }
}

async function stream(context: Context): Promise<typeof sent> {
  const { params, reply } = context
  const recordingId = await resolve('track', expectId(params.required('id'), 'track').id)
  const file = await playableFile(context, recordingId, true)
  if (!file) return sent
  const plan = planStream(file, {
    format: params.string('format'),
    maxBitRateKbps: params.int('maxBitRate', 0, { min: 0 }),
    timeOffsetSeconds: params.int('timeOffset', 0, { min: 0 }),
  })
  const estimate = params.bool('estimateContentLength') === true
  const remainingSeconds = (bitrate: number, offset = 0) => Math.max(0, file.durationMs / 1000 - offset) * bitrate / 8

  if (plan.kind === 'live') {
    const headers: Record<string, string> = { 'content-type': liveMime(plan.codec), 'accept-ranges': 'none', 'cache-control': 'private' }
    const bytes = estimate ? Math.ceil(remainingSeconds(plan.bitrate, plan.offsetSeconds)) : undefined
    if (bytes !== undefined) headers['content-length'] = String(bytes)
    // Started before any header is set, so a refusal (no free encoder) is a Subsonic error.
    const body = context.request.method === 'HEAD' ? null : await liveEncode(file, plan, context.user.id)
    reply.code(200).headers(headers)
    if (!body) await reply.send()
    else await reply.send(bytes === undefined ? body : exactLength(body, bytes))
    return sent
  }

  const profile = plan.kind === 'profile' ? plan.profile : 'original'
  const response = await openStream(file, profile, {
    ...rangeHeaders(context),
    userId: context.user.id,
    signal: profile === 'original' ? undefined : streamSignal(reply.raw),
  })
  let body = response.body
  if (estimate && profile !== 'original' && response.headers['content-length'] === undefined) {
    const bytes = Math.ceil(remainingSeconds(profiles[profile].bitrate))
    response.headers['content-length'] = String(bytes)
    if (body) body = exactLength(body, bytes)
  }
  reply.code(response.status).headers(response.headers)
  await reply.send(body ?? undefined)
  return sent
}

async function download(context: Context): Promise<typeof sent> {
  const { params, reply } = context
  const recordingId = await resolve('track', expectId(params.required('id'), 'track').id)
  const file = await playableFile(context, recordingId)
  if (!file) return sent
  const response = await openStream(file, 'original', { ...rangeHeaders(context), download: true })
  reply.code(response.status).headers(response.headers)
  await reply.send(response.body ?? undefined)
  return sent
}

/**
 * The artwork asset an id leads to. `ca-` ids name an asset; album, artist, song and
 * playlist ids (which older clients send) lead to that entity's picture.
 */
async function artworkAsset(value: string, user: SubsonicUser): Promise<string | null> {
  const parsed = expectId(value, 'cover', 'album', 'artist', 'track', 'playlist')
  const allowsExplicit = await explicitAllowed(user.id)
  let query
  switch (parsed.kind) {
    case 'cover':
      return parsed.id
    case 'album': {
      const id = await resolve('album', parsed.id)
      query = sql`
        select ${servableArt('a.artwork_asset_id')} as id from albums a
        where a.id = ${id}
          and not ${albumByBlockedArtist(sql`a.id`, sql`a.primary_artist_id`, user.id)}`
      break
    }
    case 'artist': {
      const id = await resolve('artist', parsed.id)
      query = sql`
        select ${servableArt('ar.image_asset_id')} as id from artists ar
        where ar.id = ${id}
          and not exists (select 1 from blocked_artists ba where ba.user_id = ${user.id} and ba.artist_id = ar.id)`
      break
    }
    case 'track': {
      const id = await resolve('track', parsed.id)
      if (await recordingBlockedFor(user.id, id)) return null
      query = sql`
        select picture.id from media_files f
        join recordings r on r.id = f.recording_id
        left join albums a on a.id = f.album_id
        cross join lateral (select coalesce(${servableArt('a.artwork_asset_id')}, ${servableArt('f.embedded_art_asset_id')}) as id) picture
        where f.recording_id = ${id} and ${presentFiles('f')}
          ${allowsExplicit ? sql`` : sql`and coalesce((f.tags ->> 'explicit')::boolean, ${trackExplicit(sql`r.id`, sql`r.explicit`, sql`a.id`)}, false) is not true`}
        order by picture.id is null, f.lossless desc, f.added_at desc limit 1`
      break
    }
    case 'playlist':
      query = sql`
        select coalesce(${servableArt('p.artwork_asset_id')}, (
          select ${servableArt('a.artwork_asset_id')} from playlist_items i
          join recordings r on r.id = i.recording_id
          join albums a on a.id = i.album_id
          where i.playlist_id = p.id and ${servableArt('a.artwork_asset_id')} is not null
            and ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, user.id)}
            ${allowsExplicit ? sql`` : sql`and not ${recordingExplicit(sql`r.id`, sql`r.explicit`)}`}
          order by i.position, i.id limit 1
        )) as id
        from playlists p where p.id = ${parsed.id} and ${playlistVisibleTo(user.id)}`
      break
  }
  const [row] = await db.execute<{ id: string | null }>(query)
  if (row?.id || parsed.kind !== 'track') return row?.id ?? null
  return (await catalogTrack(user, parsed.id))?.album?.artwork?.id ?? null
}

/**
 * Metadata-only lookups never enqueue an audio fetch. A song with no file here is described
 * when a stream of it could wait for one: for a user who may fetch, or a provider's holding.
 */
async function catalogTrack(user: SubsonicUser, id: string) {
  if (!await waitPolicy(user, id)) return null
  const [track] = await trackSummaries(user.id, [{ id }])
  if (!track || track.availability === 'none') return null
  if (await recordingBlockedFor(user.id, track.id)) return null
  if (track.explicit && !await explicitAllowed(user.id)) return null
  return track
}

function acceptsWebp(accept: string | undefined): boolean {
  // Wildcards do not tell us whether a legacy client can decode WebP.
  return accept?.split(',').some((entry) => {
    const [type, ...parameters] = entry.toLowerCase().split(';').map((part) => part.trim())
    if (type !== 'image/webp') return false
    const quality = parameters.map((part) => /^q\s*=\s*(.*)$/.exec(part)).find(Boolean)
    return !quality || (Number(quality[1]) > 0 && Number(quality[1]) <= 1)
  }) ?? false
}

async function getCoverArt({ params, reply, request, user }: Context): Promise<typeof sent> {
  const value = params.required('id').trim()
  const assetId = await artworkAsset(value, user)
  if (!assetId) throw notFound('Cover art')
  const size = params.int('size', 0, { min: 0 })
  // A `ca-` id names immutable bytes; other ids may lead to a new picture later. Only an
  // image is cacheable: a missing original may be rebuilt soon.
  const cacheControl = value.startsWith('pl-') ? 'private, no-store'
    : value.startsWith('ca-') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600'
  try {
    if (size === 0) {
      const { asset, body, size: length } = await openOriginal(assetId)
      await reply.header('cache-control', cacheControl).header('content-length', String(length)).type(asset.mime ?? 'application/octet-stream').send(body)
    } else {
      const rendered: ArtSize = ART_SIZES.find((candidate) => candidate >= size) ?? ART_SIZES.at(-1)!
      const format = acceptsWebp(request.headers.accept) ? 'webp' : 'jpeg'
      const image = await rendition(assetId, rendered, format)
      await reply.header('cache-control', cacheControl).header('vary', 'Accept').type(`image/${format}`).send(image)
    }
  } catch (error) {
    if (error instanceof AppError && error.status === 404) throw notFound('Cover art')
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw notFound('Cover art')
    throw error
  }
  return sent
}

/** LRC timestamps (`[mm:ss.xx]`, several per line allowed) as lines in time order, and the `[offset:]` tag. */
export function parseLrc(text: string): { lines: { start: number; value: string }[]; offset: number } {
  const lines: { start: number; value: string }[] = []
  let offset = 0
  for (const raw of text.split(/\r?\n/)) {
    const tag = /^\s*\[offset:\s*([+-]?\d+)\s*\]/i.exec(raw)
    if (tag) offset = Number(tag[1])
    const stamps = [...raw.matchAll(/\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g)]
    if (stamps.length === 0) continue
    const value = raw.replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, '').trim()
    for (const [, minutes, secondsPart, fraction] of stamps) {
      const ms = fraction ? Number(fraction.padEnd(3, '0')) : 0
      lines.push({ start: Number(minutes) * 60_000 + Number(secondsPart) * 1000 + ms, value })
    }
  }
  return { lines: lines.sort((a, b) => a.start - b.start), offset }
}

function enhancedLyrics(synced: string, display: Payload): Payload[] {
  const timed = parseEnhancedLrc(synced, { inferWordEnds: false })
  if (!timed.length) return []
  const cueLine = timed.flatMap(({ words, startMs }, index) => {
    let byteStart = 0
    const cue = (words ?? []).flatMap((word) => {
      const value = xmlText(word.text)
      if (!value) return []
      const start = byteStart
      byteStart += Buffer.byteLength(value)
      return [{ start: word.startMs, end: word.endMs, value, byteStart: start, byteEnd: byteStart - 1 }]
    })
    return cue.length ? [{ index, start: startMs, value: cue.map((word) => word.value).join(''), cue }] : []
  })
  const main = { ...display, kind: 'main', synced: true, line: timed.map(({ startMs, text }) => ({ start: startMs, value: xmlText(text) })), cueLine }
  const translated = timed.flatMap(({ startMs, translation }) => translation ? [{ start: startMs, value: xmlText(translation) }] : [])
  return translated.length ? [main, { ...display, kind: 'translation', synced: true, line: translated }] : [main]
}

async function getLyricsBySongId({ params, user }: Context): Promise<Payload> {
  const recordingId = await resolve('track', expectId(params.required('id'), 'track').id)
  if (await recordingBlockedFor(user.id, recordingId)) throw notAuthorized()
  const enhanced = params.bool('enhanced') === true
  const selection = await selectFile(recordingId, { quality: 'original', userId: user.id })
  if (selection) await assertFileAllowed(user.id, selection.file)
  else if (!await catalogTrack(user, recordingId)) throw notFound('Song')
  const [info] = await db.execute<{ title: string; artistCredit: string }>(sql`
    select title, artist_credit as "artistCredit" from recordings r
    where r.id = ${recordingId}`)
  if (!info) throw notFound('Song')
  const lyrics = await storedTrackLyrics(recordingId).catch((error: unknown) => {
    if (error instanceof AppError && error.status === 404) return null
    throw error
  })
  const display = { displayArtist: info.artistCredit, displayTitle: info.title, lang: 'und' }
  const structured: Payload[] = []
  if (lyrics?.synced) {
    if (enhanced) structured.push(...enhancedLyrics(lyrics.synced, display))
    else {
      const { lines, offset } = parseLrc(stripWordStamps(lyrics.synced))
      if (lines.length > 0) structured.push({ ...display, offset: offset || undefined, synced: true, line: lines })
    }
  }
  if (structured.length === 0 && lyrics?.plain) {
    structured.push({ ...display, kind: enhanced ? 'main' : undefined, synced: false, line: stripWordStamps(lyrics.plain).split(/\r?\n/).map((value) => ({ value })) })
  }
  return { lyricsList: { structuredLyrics: structured } }
}

/** Classic getLyrics: plain lyrics of an owned song found by artist and title. */
async function getLyrics({ params, user }: Context): Promise<Payload> {
  const artist = params.string('artist')
  const title = params.string('title')
  if (!title) return { lyrics: { artist, title } }
  const allowed = await explicitAllowed(user.id)
  const [row] = await db.execute<{ plain: string | null; synced: string | null; artist: string; title: string }>(sql`
    select l.plain, l.synced, r.artist_credit as artist, r.title from recordings r join lyrics l on l.recording_id = r.id
    where r.title_key = ${matchKey(title)} and r.merged_into_id is null and (l.plain is not null or l.synced is not null)
      ${artist ? sql`and split_part(r.match_key, '|', 1) = ${matchKey(artist)}` : sql``}
      and ${hasPresentFile('recording_id', 'r.id')}
      and ${recordingNotBlocked(sql`r.id`, sql`r.primary_artist_id`, user.id)}
      ${allowed ? sql`` : sql`and not ${recordingExplicit(sql`r.id`, sql`r.explicit`)}`}
    limit 1`)
  if (!row) return { lyrics: { artist, title } }
  const value = stripWordStamps(row.plain ?? parseLrc(row.synced!).lines.map((line) => line.value).join('\n'))
  return { lyrics: { artist: row.artist, title: row.title, value } }
}

export const mediaEndpoints: Record<string, Handler> = {
  stream,
  download,
  getCoverArt,
  getLyrics,
  getLyricsBySongId,
}
