/**
 * The cold-storage index: every audio file under a folder with the tags that identify it,
 * and the rules that match a request to a file.
 *
 * A recording is matched, most specific first, by:
 * 1. its MusicBrainz recording id (`MUSICBRAINZ_TRACKID` and friends);
 * 2. one of its ISRCs;
 * 3. artist and title (compared without case, accents, punctuation or edition suffixes
 *    such as "(Remastered 2009)"; "Artist feat. Other" matches "Artist") with a length
 *    within {@link DURATION_TOLERANCE_MS}. Without a
 *    requested length, the album title must match too, or the match must be the only one.
 *
 * An album is matched by its MusicBrainz release group id, else by album artist and title.
 * Among several matching files the closest length wins, then lossless, then the higher bitrate.
 */
import { createHash } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { ProviderAlbumQuery, ProviderHoldingTags, ProviderRecordingQuery } from '@squirmy/contracts'
import { textKey, titleKey } from '@squirmy/provider-kit'
import { parseFile, type ICommonTagsResult } from 'music-metadata'

export const DURATION_TOLERANCE_MS = 3000
const SCAN_CONCURRENCY = 8
const audioExtensions = new Set(['.flac', '.mp3', '.m4a', '.mp4', '.aac', '.ogg', '.oga', '.opus', '.wav', '.aif', '.aiff', '.wv', '.ape', '.alac'])

export type ColdFile = {
  /** Stable for a path: the offer id is derived from it. */
  id: string
  path: string
  /** Path inside the folder, with forward slashes. */
  relPath: string
  size: number
  mtimeMs: number
  title: string
  artist: string
  albumArtist: string
  album: string | null
  recordingMbid: string | null
  releaseGroupMbid: string | null
  isrcs: string[]
  disc: number
  track: number | null
  durationMs: number | null
  format: string
  lossless: boolean
  sampleRate: number | null
  bitDepth: number | null
  bitrate: number | null
  channels: number | null
  /** What the file's own tags say, as the holdings listing carries it. */
  tags: ProviderHoldingTags
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 24)
const lower = (value: string | null | undefined) => value?.trim().toLowerCase() || null
/** One credit is the other with more names after it. */
const sameArtist = (a: string, b: string) => a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `)
const albumNameKey = (artist: string, title: string) => `name:${textKey(artist)}|${title}`

/** The key an album's files share: release group id, else album artist and title. */
export function albumKey(file: Pick<ColdFile, 'releaseGroupMbid' | 'albumArtist' | 'album'>): string | null {
  if (file.releaseGroupMbid) return `mbid:${file.releaseGroupMbid}`
  return file.album ? albumNameKey(file.albumArtist, titleKey(file.album)) : null
}

/** A short stable id for the album a file is on, used in offer ids. Null for a file without an album. */
export function albumId(file: Pick<ColdFile, 'releaseGroupMbid' | 'albumArtist' | 'album'>): string | null {
  const key = albumKey(file)
  return key ? hash(key) : null
}

/** Stable artwork id for a folder inside the root (forward slashes). */
export const artworkId = (relDir: string) => `folder:${hash(relDir)}`

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const text = (value: string | null | undefined, max: number) => value?.trim().slice(0, max) || undefined
const texts = (values: readonly string[] | undefined, max: number, most: number) => {
  const list = (values ?? []).flatMap((value) => text(value, max) ?? []).slice(0, most)
  return list.length > 0 ? list : undefined
}
const count = (value: number | null | undefined, max = 32_000) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : undefined)
const mbid = (value: string | null | undefined) => {
  const id = lower(value)
  return id && uuid.test(id) ? id : undefined
}
const mbids = (values: readonly string[] | undefined) => {
  const list = (values ?? []).flatMap((value) => mbid(value) ?? []).slice(0, 100)
  return list.length > 0 ? list : undefined
}

/** The tags a holding is listed with: only what the file says, nothing guessed from its name. */
function holdingTags(common: ICommonTagsResult): ProviderHoldingTags {
  const tags: ProviderHoldingTags = {
    title: text(common.title, 1000), artist: text(common.artist, 1000), artists: texts(common.artists, 1000, 100),
    album: text(common.album, 1000), albumArtist: text(common.albumartist, 1000),
    date: text(common.date, 40), year: count(common.year, 9999),
    track: count(common.track.no), trackTotal: count(common.track.of), disc: count(common.disk.no), discTotal: count(common.disk.of),
    genres: texts(common.genre, 200, 100), compilation: common.compilation === true ? true : undefined,
    isrcs: texts(common.isrc, 40, 50), barcode: text(common.barcode, 40),
    label: text(common.label?.[0], 500), catalogNumber: text(common.catalognumber?.[0], 200),
    mbRecordingId: mbid(common.musicbrainz_recordingid), mbTrackId: mbid(common.musicbrainz_trackid),
    mbReleaseId: mbid(common.musicbrainz_albumid), mbReleaseGroupId: mbid(common.musicbrainz_releasegroupid),
    mbArtistIds: mbids(common.musicbrainz_artistid), mbAlbumArtistIds: mbids(common.musicbrainz_albumartistid),
  }
  return Object.fromEntries(Object.entries(tags).filter(([, value]) => value !== undefined))
}

/** Reads one file's tags. Null for files nothing can read. */
async function readFile(absolute: string, relPath: string, size: number, mtimeMs: number): Promise<ColdFile | null> {
  try {
    const { common, format } = await parseFile(absolute, { duration: true, skipCovers: true })
    const artist = common.artist ?? common.albumartist ?? ''
    const title = common.title ?? path.basename(relPath, path.extname(relPath))
    return {
      id: hash(relPath), path: absolute, relPath, size, mtimeMs,
      title, artist, albumArtist: common.albumartist ?? artist, album: common.album ?? null,
      recordingMbid: lower(common.musicbrainz_recordingid), releaseGroupMbid: lower(common.musicbrainz_releasegroupid),
      isrcs: (common.isrc ?? []).map((isrc) => isrc.trim().toUpperCase()),
      disc: common.disk.no ?? 1, track: common.track.no ?? null,
      durationMs: format.duration ? Math.round(format.duration * 1000) : null,
      format: path.extname(relPath).slice(1).toLowerCase(), lossless: format.lossless ?? false,
      sampleRate: format.sampleRate ?? null, bitDepth: format.bitsPerSample ?? null,
      bitrate: format.bitrate ? Math.round(format.bitrate) : null,
      channels: format.numberOfChannels ?? null,
      tags: holdingTags(common),
    }
  } catch {
    return null
  }
}

/** An error that says the path is not there, as opposed to one that says it cannot be read now. */
const isGone = (error: unknown) => {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * Yields the audio files under `root`. A folder inside that cannot be read for any reason
 * other than not being there is put in `unreadable`: its files are not gone, it only cannot
 * be read now (EACCES, EIO, a share that dropped). The root itself not being there is the
 * caller's to notice (`ColdIndex.readable`).
 */
async function* walk(root: string, unreadable: string[], relDir = ''): AsyncGenerator<{ absolute: string; relPath: string }> {
  let entries: Dirent[]
  try {
    entries = await readdir(path.join(root, relDir), { withFileTypes: true })
  } catch (error) {
    if (!isGone(error)) unreadable.push(relDir)
    return
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const relPath = relDir ? `${relDir}/${entry.name}` : entry.name
    if (entry.isDirectory()) yield* walk(root, unreadable, relPath)
    else if (entry.isFile() && audioExtensions.has(path.extname(entry.name).toLowerCase())) yield { absolute: path.join(root, relPath), relPath }
  }
}

/** The root's device and inode, or null when it cannot be read: a disk swapped or unmounted under the walk changes them. */
async function rootIdentity(root: string): Promise<string | null> {
  try {
    await readdir(root)
    const info = await stat(root)
    return `${info.dev}:${info.ino}`
  } catch {
    return null
  }
}

type IndexedFile = { file: ColdFile; artist: string; album: string | null; order: number }
type ScanResult = { files: number; read: number }

function addToIndex<T>(index: Map<string, T[]>, key: string, value: T): void {
  const bucket = index.get(key)
  if (bucket) bucket.push(value)
  else index.set(key, [value])
}

/** Lookup buckets hold the files from one scan, in the same order as its path index. */
function lookups(files: Iterable<ColdFile>) {
  const recordings = new Map<string, IndexedFile[]>()
  const isrcs = new Map<string, IndexedFile[]>()
  const titles = new Map<string, IndexedFile[]>()
  const albums = new Map<string, ColdFile[]>()
  const albumIds = new Map<string, ColdFile[]>()
  const ids = new Map<string, string>()
  const byFolder = new Map<string, ColdFile[]>()
  const artworkDirs = new Map<string, string>()
  const formatSet = new Set<string>()
  let order = 0
  for (const file of files) {
    const album = file.album ? titleKey(file.album) : null
    const indexed = { file, artist: textKey(file.artist), album, order: order++ }
    if (file.recordingMbid) addToIndex(recordings, file.recordingMbid, indexed)
    for (const isrc of file.isrcs) addToIndex(isrcs, isrc, indexed)
    addToIndex(titles, titleKey(file.title), indexed)

    const group = file.releaseGroupMbid ? `mbid:${file.releaseGroupMbid}` : null
    const name = album === null ? null : albumNameKey(file.albumArtist, album)
    if (group) addToIndex(albums, group, file)
    if (name) addToIndex(albums, name, file)
    const key = group ?? name
    if (key) {
      let id = ids.get(key)
      if (!id) {
        id = hash(key)
        ids.set(key, id)
      }
      addToIndex(albumIds, id, file)
    }

    const relDir = path.posix.dirname(file.relPath)
    let folder = byFolder.get(relDir)
    if (!folder) {
      folder = []
      byFolder.set(relDir, folder)
      artworkDirs.set(artworkId(relDir), relDir)
    }
    folder.push(file)
    formatSet.add(file.format)
  }
  for (const folder of byFolder.values()) folder.sort(compareAlbumOrder)
  const formats: readonly string[] = [...formatSet].sort()
  return { recordings, isrcs, titles, albums, albumIds, byFolder, artworkDirs, formats }
}

export class ColdIndex {
  private files = new Map<string, ColdFile>()
  private lookup = lookups([])
  private scanning: Promise<ScanResult> | null = null
  private changes = 0
  private rootReadable = true
  private readonly scanConcurrency: number

  constructor(readonly root: string, options: { concurrency?: number } = {}) {
    this.scanConcurrency = Math.max(1, Math.floor(options.concurrency ?? SCAN_CONCURRENCY))
  }

  /** Every indexed file. */
  all(): ColdFile[] {
    return [...this.files.values()]
  }

  byId(id: string): ColdFile | undefined {
    return this.files.get(id)
  }

  /** Goes up whenever a scan changed what is indexed. */
  get generation(): number {
    return this.changes
  }

  /** False when the last scan could not read the folder at all (a disk that is not attached). */
  get readable(): boolean {
    return this.rootReadable
  }

  /** Sorted unique formats of the indexed files. */
  get formats(): readonly string[] {
    return this.lookup.formats
  }

  /** The folder inside the root (forward slashes) whose artwork id this is, or undefined. */
  artworkDir(id: string): string | undefined {
    return this.lookup.artworkDirs.get(id)
  }

  /** The indexed files directly in one folder (a path inside the root, forward slashes), in track order. */
  inFolder(relDir: string): ColdFile[] {
    return this.lookup.byFolder.get(relDir) ?? []
  }

  /**
   * Walks the folder, reading tags of new and changed files and forgetting vanished ones.
   * Unchanged files (same size and modification time) are not read again.
   */
  scan(): Promise<ScanResult> {
    this.scanning ??= this.scanFolder().finally(() => { this.scanning = null })
    return this.scanning
  }

  private async scanFolder(): Promise<ScanResult> {
    const identity = await rootIdentity(this.root)
    this.rootReadable = identity !== null
    const files = new Map(this.files)
    const seen = new Set<string>()
    const unreadable: string[] = []
    let read = 0
    const iterator = walk(this.root, unreadable)
    const worker = async () => {
      for (;;) {
        const next = await iterator.next()
        if (next.done) return
        const { absolute, relPath } = next.value
        const id = hash(relPath)
        let info: Awaited<ReturnType<typeof stat>>
        try {
          info = await stat(absolute)
        } catch (error) {
          // Not there any more is gone; cannot be read now keeps what the last scan read.
          if (!isGone(error)) seen.add(id)
          continue
        }
        seen.add(id)
        const known = files.get(id)
        if (known && known.size === info.size && known.mtimeMs === info.mtimeMs) continue
        const file = await readFile(absolute, relPath, info.size, info.mtimeMs)
        read += 1
        if (file) files.set(id, file)
        else files.delete(id)
      }
    }
    await Promise.all(Array.from({ length: this.scanConcurrency }, worker))
    // A disk ejected or a share dropped partway makes every folder after it read as missing:
    // nothing this walk found or did not find can be trusted then, so the last scan stands.
    if (identity !== null && await rootIdentity(this.root) !== identity) {
      this.rootReadable = false
      return { files: this.files.size, read: 0 }
    }
    const kept = (relPath: string) => unreadable.some((dir) => dir === '' || relPath.startsWith(`${dir}/`))
    for (const [id, file] of files) if (!seen.has(id) && !kept(file.relPath)) files.delete(id)
    if (read > 0 || files.size !== this.files.size) {
      // Deterministic path order regardless of worker completion timing.
      const ordered = [...files.values()].sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
      const next = new Map<string, ColdFile>()
      for (const file of ordered) next.set(file.id, file)
      // While I/O is in flight, resolve and fetch keep using the last complete scan.
      const lookup = lookups(next.values())
      this.files = next
      this.lookup = lookup
      this.changes += 1
    }
    return { files: files.size, read }
  }

  /** The file that is this recording, by the rules at the top of this file. */
  matchRecording(query: ProviderRecordingQuery): ColdFile | null {
    const mbid = lower(query.mbid)
    if (mbid) {
      const found = best(this.lookup.recordings.get(mbid) ?? [], query.durationMs)
      if (found) return found
    }
    if (query.isrcs.length > 0) {
      const matches = new Set(query.isrcs.flatMap((isrc) => this.lookup.isrcs.get(isrc.trim().toUpperCase()) ?? []))
      const found = best(matches, query.durationMs)
      if (found) return found
    }
    const title = titleKey(query.title)
    const artist = textKey(query.artist)
    if (!title || !artist) return null
    const named = (this.lookup.titles.get(title) ?? []).filter((entry) => sameArtist(entry.artist, artist))
    const duration = query.durationMs
    if (duration !== null) {
      return best(named.filter(({ file }) => file.durationMs !== null && Math.abs(file.durationMs - duration) <= DURATION_TOLERANCE_MS), duration)
    }
    const album = query.album ? titleKey(query.album.title) : null
    const onAlbum = album ? named.filter((entry) => entry.album === album) : []
    if (onAlbum.length > 0) return best(onAlbum, null)
    return named.length === 1 ? named[0]!.file : null
  }

  /** The files of an album, in disc and track order. Empty when it is not here. */
  matchAlbum(query: ProviderAlbumQuery): ColdFile[] {
    const mbid = lower(query.mbid)
    const group = mbid ? this.lookup.albums.get(`mbid:${mbid}`) : undefined
    return albumOrder(group ?? this.lookup.albums.get(albumNameKey(query.artist, titleKey(query.title))))
  }

  /** The files of the album with this {@link albumId}, in the order `matchAlbum` gives. */
  albumFiles(id: string): ColdFile[] {
    return albumOrder(this.lookup.albumIds.get(id))
  }
}

const compareAlbumOrder = (a: ColdFile, b: ColdFile) => a.disc - b.disc || (a.track ?? 0) - (b.track ?? 0) || a.relPath.localeCompare(b.relPath)

function albumOrder(files: readonly ColdFile[] = []): ColdFile[] {
  return [...files].sort(compareAlbumOrder)
}

/** Closest length first, then lossless, then the higher bitrate. */
function best(files: Iterable<IndexedFile>, durationMs: number | null): ColdFile | null {
  const distance = (file: ColdFile) => durationMs === null || file.durationMs === null ? 0 : Math.abs(file.durationMs - durationMs)
  const compare = (a: IndexedFile, b: IndexedFile) => distance(a.file) - distance(b.file)
    || Number(b.file.lossless) - Number(a.file.lossless) || (b.file.bitrate ?? 0) - (a.file.bitrate ?? 0) || a.order - b.order
  let chosen: IndexedFile | undefined
  for (const file of files) if (!chosen || compare(file, chosen) < 0) chosen = file
  return chosen?.file ?? null
}
