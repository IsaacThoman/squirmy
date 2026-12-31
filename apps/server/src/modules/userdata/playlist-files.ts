import { posix } from 'node:path'
import { PLAYLIST_ITEM_LIMIT, PLAYLIST_NAME_MAX_LENGTH, PlaylistFolderRequest, type PlaylistExportFormat, type PlaylistImportResult } from '@squirmy/contracts'
import { parse } from 'csv-parse/sync'
import { sql, type SQL } from 'drizzle-orm'
import type { FastifyRequest } from 'fastify'
import { SaxesParser } from 'saxes'
import { db } from '../../database/client.js'
import { AppError, badRequest, notFound } from '../../lib/errors.js'
import { creditKey, matchKey } from '../../lib/text.js'
import { uuidArray } from '../catalog/sql.js'
import { albumForTrackWhen } from '../catalog/summaries.js'
import { pickedBy } from '../catalog/versions.js'
import { editionFreeKey, editionFreeTitle, textArray } from '../search/keys.js'
import { playlistVisibleTo } from './playlist-access.js'
import { createPlaylist, playlistFull } from './playlists.js'

export async function readPlaylistFile(request: FastifyRequest, limit: number) {
  if (!request.isMultipart()) throw badRequest('Choose one file', 'invalid_playlist_upload')
  let file: { name: string; bytes: Buffer } | undefined
  try {
    for await (const part of request.parts({ limits: { fileSize: limit + 1, files: 1, fields: 0, parts: 2 } })) {
      if (part.type !== 'file' || part.fieldname !== 'file') throw badRequest('Choose one file', 'invalid_playlist_upload')
      const bytes = await part.toBuffer()
      if (bytes.length > limit) throw new AppError(413, 'playlist_file_too_large', 'This file is too large')
      file = { name: part.filename, bytes }
    }
  } catch (error) {
    if (error instanceof request.server.multipartErrors.RequestFileTooLargeError) {
      throw new AppError(413, 'playlist_file_too_large', 'This file is too large')
    }
    throw error
  }
  if (!file?.bytes.length) throw badRequest('Choose a non-empty file', 'invalid_playlist_upload')
  return file
}

type Entry = { line: number; text: string; artist?: string; title?: string; album?: string; paths?: string[] }

const invalidFile = () => badRequest('This playlist file could not be read', 'invalid_playlist_file')

function fromLabel(label: string) {
  const split = /\s+[–—-]\s+/.exec(label)
  if (!split) return {}
  return { artist: label.slice(0, split.index), title: label.slice(split.index + split[0].length) }
}

function lineEntries(text: string, m3u: boolean): Entry[] {
  let label = ''
  const entries: Entry[] = []
  const lines = text.split(/\r\n?|\n/)
  for (const [index, line] of lines.entries()) {
    const value = line.trim()
    if (!value) continue
    const number = index + 1
    if (m3u && value.startsWith('#')) {
      if (/^#EXTINF:[^,]*,/i.test(value)) label = value.slice(value.indexOf(',') + 1).trim()
      if (!/^#SQUIRMY-MISSING:/i.test(value)) continue
      const missing = label || value.slice(value.indexOf(':') + 1).trim()
      entries.push({ line: number, text: missing, ...fromLabel(missing) })
    } else if (m3u) entries.push({ line: number, text: label || value, paths: [value], ...fromLabel(label) })
    else entries.push({ line: number, text: value, ...fromLabel(value) })
    label = ''
    if (entries.length > PLAYLIST_ITEM_LIMIT) throw playlistFull()
  }
  return entries
}

function csvEntries(text: string): Entry[] {
  let rows: { record: string[]; info: { lines: number } }[]
  try {
    // The sync overload types only the bare record, even when info wraps it.
    rows = parse(text, { bom: true, skip_empty_lines: true, info: true, to: PLAYLIST_ITEM_LIMIT + 2 }) as unknown as typeof rows
  } catch {
    throw invalidFile()
  }
  const header = rows.shift()?.record.map(matchKey) ?? []
  const titleColumn = header.indexOf('track name')
  const artistColumn = header.indexOf('artist name s')
  const albumColumn = header.indexOf('album name')
  if (titleColumn < 0 || artistColumn < 0) throw invalidFile()
  return rows.map(({ record, info }) => {
    const title = record[titleColumn]
    const artist = record[artistColumn]
    return { line: info.lines, text: [artist, title].filter(Boolean).join(' - ') || '(empty track)', title, artist, album: record[albumColumn] }
  })
}

function xspfEntries(text: string): Entry[] {
  const parser = new SaxesParser({ xmlns: true })
  const entries: Entry[] = []
  const ns = 'http://xspf.org/ns/0/'
  const path: string[] = []
  let current: Entry | undefined
  let value = ''
  let validRoot = false
  parser.on('doctype', () => { throw invalidFile() })
  parser.on('opentag', (tag) => {
    path.push(tag.uri === ns || tag.uri === '' ? tag.local : '')
    if (path.length === 1) validRoot = path[0] === 'playlist'
    if (validRoot && path.length === 3 && path[1] === 'trackList' && path[2] === 'track') current = { line: parser.line, text: '', paths: [] }
    if (current && path.length === 4) value = ''
  })
  const append = (chunk: string) => { if (current && path.length === 4) value += chunk }
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', () => {
    const field = path.pop()
    if (!current) return
    if (path.length === 3) {
      const text = value.trim()
      if (field === 'title') current.title = text
      if (field === 'creator') current.artist = text
      if (field === 'album') current.album = text
      if (field === 'location' && text) {
        // XSPF locations are URI references. Only a relative URI needs decoding here.
        try {
          const location = /^[a-z][\w+.-]*:/i.test(text) ? text : decodeURIComponent(text)
          current.paths!.push(location)
        } catch {
          // Another location or the metadata can still identify the track.
        }
      }
    }
    if (path.length === 2 && field === 'track') {
      current.text = [current.artist, current.title].filter(Boolean).join(' - ') || current.paths?.[0] || '(empty track)'
      entries.push(current)
      if (entries.length > PLAYLIST_ITEM_LIMIT) throw playlistFull()
      current = undefined
    }
  })
  try {
    parser.write(text).close()
  } catch (error) {
    if (error instanceof AppError) throw error
    throw invalidFile()
  }
  if (!validRoot) throw invalidFile()
  return entries
}

/** Location strings are matched against indexed paths, never used to read a file or fetch a URL. */
function libraryPath(value: string): string | null {
  if (/^file:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      if (url.hostname) return null
      value = decodeURIComponent(url.pathname)
    } catch {
      return null
    }
  } else if (/^[a-z][\w+.-]+:/i.test(value)) return null
  return posix.normalize(value.replaceAll('\\', '/'))
}

type Candidate = { trackId: string; albumId: string | null; title: string; key: string; relPath: string; absolute: string; album: string | null; owned: boolean }

/**
 * The key of a song whichever edition its title names: "Low Tide - Remastered 2009" is "Low Tide".
 * A clean edit is a different recording, so it stays apart, as live takes and remixes do, while
 * still matching across remasters ("Low Tide (Clean) - 2011 Remaster" matches "Low Tide (Clean)").
 */
function songBaseKey(artistKey: string, title: string) {
  return `${artistKey}|${matchKey(editionFreeTitle(title))}`
}

function songKey(artistKey: string, title: string) {
  const plain = editionFreeTitle(title)
  const edited = /\b(clean|edited)\b/i.test(title.slice(plain.length))
  return `${artistKey}|${matchKey(plain)}${edited ? '|clean' : ''}`
}

async function matchEntries(entries: Entry[]) {
  const keyFor = (entry: Entry) => entry.artist && entry.title ? songKey(matchKey(entry.artist), entry.title) : ''
  const baseKeyFor = (entry: Entry) => entry.artist && entry.title ? songBaseKey(matchKey(entry.artist), entry.title) : ''
  const pathsFor = (entry: Entry) => (entry.paths ?? []).flatMap((path) => libraryPath(path) ?? [])
  const keys = [...new Set(entries.map(baseKeyFor).filter((key) => key && !key.startsWith('|') && !key.endsWith('|')))]
  const paths = [...new Set(entries.flatMap(pathsFor))]
  const relative = paths.filter((path) => !path.startsWith('/'))
  const absolute = paths.filter((path) => path.startsWith('/'))
  let pathRows: Candidate[] = []
  if (paths.length) {
    // Strip matching root prefixes into (root_id, rel_path) pairs so lookups hit media_files_path.
    const roots = await db.execute<{ id: string; path: string }>(sql`select id, path from library_roots`)
    const absRootIds: string[] = []
    const absRelPaths: string[] = []
    if (absolute.length && roots.length) {
      const prefixes = roots.map((root) => ({ id: root.id, prefix: `${root.path.replace(/\/+$/, '')}/` }))
      const seen = new Set<string>()
      for (const abs of absolute) {
        for (const { id, prefix } of prefixes) {
          if (!abs.startsWith(prefix)) continue
          const rel = abs.slice(prefix.length)
          const pairKey = `${id}\0${rel}`
          if (seen.has(pairKey)) continue
          seen.add(pairKey)
          absRootIds.push(id)
          absRelPaths.push(rel)
        }
      }
    }
    const branches: SQL[] = []
    if (absRootIds.length) {
      branches.push(sql`select q.root_id, q.rel_path from unnest(${uuidArray(absRootIds)}, ${textArray(absRelPaths)}) as q(root_id, rel_path)`)
    }
    if (relative.length) {
      branches.push(sql`select root.id as root_id, rel.path as rel_path from library_roots root cross join unnest(${textArray(relative)}) as rel(path)`)
    }
    if (branches.length) {
      pathRows = await db.execute<Candidate>(sql`
        with wanted(root_id, rel_path) as (${sql.join(branches, sql` union `)})
        select r.id as "trackId", f.album_id as "albumId", r.title, r.match_key as key, f.rel_path as "relPath",
          rtrim(root.path, '/') || '/' || f.rel_path as absolute, a.title as album, true as owned
        from wanted q
        join media_files f on f.root_id = q.root_id and f.rel_path = q.rel_path
        join library_roots root on root.id = f.root_id
        join recordings r on r.id = f.recording_id
        left join albums a on a.id = f.album_id
        where not f.cached and f.missing_since is null and r.merged_into_id is null
        order by r.id, f.id`)
    }
  }
  const nameRows = keys.length ? await db.execute<Candidate>(sql`
    select r.id as "trackId", coalesce(placement.album_id, r.album_hint_id) as "albumId",
      r.title, r.match_key as key, a.title as album, coalesce(placement.owned, false) as owned
    from unnest(${textArray(keys)}, ${textArray(keys.map((key) => key.split('|')[1]!))}) as wanted(key, title)
    -- The title and the titles that go on from it (its editions), from recordings_title_key_prefix: '!' follows ' '.
    join recordings r on (r.title_key collate "C" = wanted.title
        or (r.title_key collate "C" >= wanted.title || ' ' and r.title_key collate "C" < wanted.title || '!'))
      and (r.match_key = wanted.key or starts_with(r.match_key, wanted.key || ' '))
    left join lateral (
      select distinct f.album_id, true as owned from media_files f
      where f.recording_id = r.id and f.missing_since is null and not f.cached
      union
      select distinct rel.album_id, false as owned from release_tracks rt join releases rel on rel.id = rt.release_id
      where rt.recording_id = r.id
    ) placement on true
    left join albums a on a.id = coalesce(placement.album_id, r.album_hint_id)
    where r.merged_into_id is null
    order by r.id, placement.album_id`) : []
  const byPath = new Map<string, Candidate[]>()
  for (const row of pathRows) {
    for (const path of [row.relPath, row.absolute]) {
      const candidates = byPath.get(path) ?? []
      candidates.push(row)
      byPath.set(path, candidates)
    }
  }
  const candidateKey = (row: Candidate) => songKey(row.key.split('|')[0]!, row.title)
  const byKey = new Map<string, Candidate[]>()
  for (const row of nameRows) {
    const key = candidateKey(row)
    const candidates = byKey.get(key) ?? []
    candidates.push(row)
    byKey.set(key, candidates)
  }
  const tracks: { trackId: string; albumId: string | null }[] = []
  const unmatched: PlaylistImportResult['unmatched'] = []
  for (const entry of entries) {
    const key = keyFor(entry)
    const exactKey = key && creditKey(entry.artist!, entry.title!)
    const albumKey = entry.album ? matchKey(entry.album) : null
    const albumSongKey = entry.album ? editionFreeKey(entry.album) : null
    const pathMatches = pathsFor(entry).flatMap((path) => byPath.get(path) ?? [])
    const pathCandidates = key ? pathMatches.filter((row) => candidateKey(row) === key) : pathMatches
    const candidates = pathCandidates.length ? pathCandidates : byKey.get(key) ?? []
    let best: Candidate | undefined
    let bestScore = -1
    let tied = false
    for (const candidate of candidates) {
      // The album named in the file, then a song on the server, then the edition named in the file.
      const sameAlbum = albumSongKey && candidate.album && editionFreeKey(candidate.album) === albumSongKey
      const score = (sameAlbum ? 8 : 0) + (candidate.owned ? 4 : 0)
        + (sameAlbum && matchKey(candidate.album!) === albumKey ? 2 : 0) + (candidate.key === exactKey ? 1 : 0)
      if (score > bestScore) {
        best = candidate
        bestScore = score
        tied = false
      } else if (score === bestScore && best?.trackId !== candidate.trackId) tied = true
    }
    if (best && !tied) tracks.push({ trackId: best.trackId, albumId: best.albumId })
    else unmatched.push({ line: entry.line, text: entry.text.slice(0, 500) })
  }
  return { tracks, unmatched }
}

export async function importPlaylist(userId: string, name: string, bytes: Uint8Array): Promise<PlaylistImportResult> {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw badRequest('Save the playlist as UTF-8 and try again', 'invalid_playlist_encoding')
  }
  const extension = posix.extname(name).toLowerCase()
  const entries = extension === '.xspf' ? xspfEntries(text)
    : extension === '.csv' ? csvEntries(text)
    : lineEntries(text, extension === '.m3u' || extension === '.m3u8' || /^\s*#EXTM3U/i.test(text))
  if (entries.length > PLAYLIST_ITEM_LIMIT) throw playlistFull()
  if (!entries.length) throw badRequest('This file has no songs', 'empty_playlist_file')
  const { tracks, unmatched } = await matchEntries(entries)
  const rawName = posix.basename(name, posix.extname(name)).trim()
  const { name: playlistName } = PlaylistFolderRequest.parse({ name: rawName.slice(0, PLAYLIST_NAME_MAX_LENGTH) || 'Imported playlist' })
  const playlist = await createPlaylist(userId, { name: playlistName }, tracks)
  return { playlist, matched: tracks.length, unmatched }
}

const oneLine = (text: string) => text.replace(/[\r\n]/g, ' ')
// XML 1.0 forbids most control characters, including in text nodes.
// eslint-disable-next-line no-control-regex
const xml = (text: string) => text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export async function exportPlaylist(userId: string, id: string, format: PlaylistExportFormat): Promise<string> {
  const [[playlist], [picksRow]] = await Promise.all([
    db.execute<{ name: string; description: string | null }>(sql`
      select p.name, p.description from playlists p
      where p.id = ${id} and ${playlistVisibleTo(userId)}`),
    db.execute<{ has: boolean }>(sql`
      select exists (select 1 from version_picks where user_id = ${userId}) as has`),
  ])
  if (!playlist) throw notFound('No such playlist', 'playlist_not_found')
  const hasPicks = Boolean(picksRow?.has)
  const albumIdExpr = sql`coalesce(a_merged.id, a_raw.id, a_chosen.id)`
  const canonicalExpr = sql`coalesce(a_merged.canonical_release_id, a_raw.canonical_release_id, a_chosen.canonical_release_id)`
  const fileOrder = hasPicks
    ? sql`${pickedBy(userId, 'recording', 'f', sql`r.id`)} desc, (f.album_id = ${albumIdExpr}) is true desc,
        ${pickedBy(userId, 'album', 'f')} desc, f.lossless desc, f.bitrate desc nulls last, f.added_at desc, f.id`
    : sql`(f.album_id = ${albumIdExpr}) is true desc, f.lossless desc, f.bitrate desc nulls last, f.added_at desc, f.id`
  // Slim direct read instead of full getPlaylist() summary hydration; file selection mirrors
  // streaming/select.ts less the device's part: the user's picks, then the album, then quality.
  const tracks = await db.execute<{
    id: string; artist: string; title: string; album: string | null; durationMs: number; path: string | null
  }>(sql`
    select r.id, r.artist_credit as artist, r.title,
      coalesce(a_merged.title, a_raw.title, a_chosen.title) as album,
      coalesce(r.duration_ms, (
        select rt.duration_ms from release_tracks rt join releases rl on rl.id = rt.release_id
        where r.duration_ms is null and rt.recording_id = r.id and rl.album_id = ${albumIdExpr}
        order by (rl.id = ${canonicalExpr}) is true desc, rt.id limit 1
      ), 0)::int as "durationMs",
      best.rel_path as path
    from playlist_items i
    join recordings r_raw on r_raw.id = i.recording_id
    left join recordings r_merged on r_merged.id = r_raw.merged_into_id
    cross join lateral (
      select coalesce(r_merged.id, r_raw.id) as id,
        coalesce(r_merged.title, r_raw.title) as title,
        coalesce(r_merged.artist_credit, r_raw.artist_credit) as artist_credit,
        coalesce(r_merged.primary_artist_id, r_raw.primary_artist_id) as primary_artist_id,
        coalesce(r_merged.duration_ms, r_raw.duration_ms) as duration_ms,
        coalesce(r_merged.album_hint_id, r_raw.album_hint_id) as album_hint_id
    ) r
    left join albums a_raw on a_raw.id = i.album_id
    left join albums a_merged on a_merged.id = a_raw.merged_into_id
    left join lateral (${albumForTrackWhen(sql`coalesce(a_merged.id, a_raw.id) is null`)}) chosen on true
    left join albums a_chosen on a_chosen.id = chosen.album_id
    left join lateral (
      select f.rel_path from media_files f
      where f.recording_id = r.id and f.missing_since is null and not f.cached
      order by ${fileOrder} limit 1
    ) best on true
    where i.playlist_id = ${id}
    order by i.position, i.id`)
  if (format === 'json') return JSON.stringify({ name: playlist.name, description: playlist.description, tracks: [...tracks] }, null, 2) + '\n'
  if (format === 'm3u8') {
    const lines = tracks.flatMap((track) => {
      const label = oneLine(`${track.artist} - ${track.title}`)
      const path = track.path && !/[\r\n]/.test(track.path) ? `./${track.path}` : `#SQUIRMY-MISSING:${label}`
      return [`#EXTINF:${track.durationMs === null ? -1 : Math.round(track.durationMs / 1000)},${label}`, path]
    })
    return ['#EXTM3U', ...lines, ''].join('\n')
  }
  const nodes = tracks.map((track) => {
    const location = track.path ? `<location>./${xml(track.path.split('/').map(encodeURIComponent).join('/'))}</location>` : ''
    return `    <track>${location}<title>${xml(track.title)}</title><creator>${xml(track.artist)}</creator>${track.album ? `<album>${xml(track.album)}</album>` : ''}${track.durationMs === null ? '' : `<duration>${track.durationMs}</duration>`}</track>`
  })
  return ['<?xml version="1.0" encoding="UTF-8"?>', '<playlist version="1" xmlns="http://xspf.org/ns/0/">',
    `  <title>${xml(playlist.name)}</title>`, '  <trackList>', ...nodes, '  </trackList>', '</playlist>', ''].join('\n')
}
