import { open, realpath } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import path from 'node:path'
import type { Readable } from 'node:stream'
import type { StreamIntent } from '@squirmy/contracts'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { fileMoves, libraryRoots, mediaFiles, organizeBatches } from '../../database/schema.js'
import { AppError, forbidden, notFound } from '../../lib/errors.js'
import { openLibraryRoot } from '../library/root-availability.js'
import { invalidateLibraryMedianGain } from '../loudness/normalization.js'
import type { MediaFile } from './profiles.js'

/** A response ready to send: status, headers and a body (null for HEAD, 416 and similar). */
export type StreamResponse = { status: number; headers: Record<string, string>; body: Readable | null }

/** What the client sent that affects the response. */
export type StreamRequest = { range?: string; ifRange?: string; head?: boolean; startMs?: number; intent?: StreamIntent; userId?: string; signal?: AbortSignal; rootPath?: string | null }

/** The response can close before the encoder has sent even its first byte. */
export function streamSignal(response: ServerResponse): AbortSignal {
  const controller = new AbortController()
  const disconnect = () => controller.abort(new AppError(499, 'stream_closed', 'The client closed the stream'))
  if (response.destroyed) disconnect()
  else response.once('close', disconnect)
  return controller.signal
}

const REAL_BASE_TTL_MS = 30_000
const REAL_BASE_MAX = 256
const realBaseCache = new Map<string, { value: string; expiresAt: number }>()

async function realBaseOf(base: string, fresh = false): Promise<{ value: string; fromCache: boolean }> {
  const now = Date.now()
  if (!fresh) {
    const cached = realBaseCache.get(base)
    if (cached && cached.expiresAt > now) return { value: cached.value, fromCache: true }
  }
  const value = await realpath(base)
  if (!realBaseCache.has(base) && realBaseCache.size >= REAL_BASE_MAX) {
    realBaseCache.delete(realBaseCache.keys().next().value!)
  }
  realBaseCache.set(base, { value, expiresAt: now + REAL_BASE_TTL_MS })
  return { value, fromCache: false }
}

async function resolveLibraryPath(file: Pick<MediaFile, 'rootId' | 'relPath'>, rootPath?: string | null): Promise<string> {
  let rootLocation = rootPath
  if (rootLocation === undefined) {
    const [root] = await db.select({ path: libraryRoots.path }).from(libraryRoots).where(eq(libraryRoots.id, file.rootId))
    rootLocation = root?.path ?? null
  }
  // A provider's holdings hang from a stand-in root (`holding:<provider id>`) that is no
  // folder: a holding is never on this disk, so it is not looked for relative to anything.
  if (!rootLocation || !path.isAbsolute(rootLocation)) throw notFound('The file is not available', 'not_available')
  const base = path.resolve(rootLocation)
  const full = path.resolve(base, file.relPath)
  if (!full.startsWith(base + path.sep)) throw forbidden('The file is outside its library root', 'path_outside_root')
  const real = await realpath(full).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  })
  if (real === null) return full
  let { value: realBase, fromCache } = await realBaseOf(base)
  if (!real.startsWith(realBase + path.sep)) {
    // Re-verify once if the cached root realpath may have gone stale after a symlink change.
    if (fromCache) ({ value: realBase } = await realBaseOf(base, true))
    if (!real.startsWith(realBase + path.sep)) throw forbidden('The file is outside its library root', 'path_outside_root')
  }
  return real
}

/**
 * Absolute path of a library file, with its links resolved. `rel_path` comes from the
 * scanner, but a value that climbs out of its root is refused rather than trusted, and so
 * is a file whose real path is outside the root's: whoever can write in a library folder
 * could otherwise link a file there to anything the server can read, after the scan. Links
 * that stay inside the root are followed. A file that does not exist keeps its lexical path,
 * so callers report it missing as before.
 */
export async function libraryPath(file: Pick<MediaFile, 'rootId' | 'relPath'>): Promise<string> {
  return resolveLibraryPath(file)
}

/**
 * Records that a file has vanished from disk; the scanner clears it if the file returns.
 * Only while its row still has the path that was tried: a row that moved on was not missing.
 */
async function markMissing(file: Pick<MediaFile, 'id' | 'rootId' | 'relPath'>) {
  const [marked] = await db.update(mediaFiles).set({ missingSince: new Date(), updatedAt: new Date() })
    .where(and(eq(mediaFiles.id, file.id), eq(mediaFiles.rootId, file.rootId), eq(mediaFiles.relPath, file.relPath), isNull(mediaFiles.missingSince)))
    .returning({ cached: mediaFiles.cached })
  if (marked && !marked.cached) invalidateLibraryMedianGain()
}

/**
 * Paths a file that is not at `file.relPath` may be at now. Organize moves a file on disk
 * before it updates the row, and a revert does the same the other way, so a request that
 * lands in between finds it at the other end of a move that is running; and the row may
 * have changed since the caller read it.
 */
async function otherPaths(file: Pick<MediaFile, 'id' | 'relPath'>): Promise<string[]> {
  const [row] = await db.select({ relPath: mediaFiles.relPath }).from(mediaFiles).where(eq(mediaFiles.id, file.id))
  const moves = await db.select({ from: fileMoves.fromRelPath, to: fileMoves.toRelPath }).from(fileMoves)
    .innerJoin(organizeBatches, eq(organizeBatches.id, fileMoves.batchId))
    .where(and(
      eq(fileMoves.fileId, file.id), inArray(organizeBatches.status, ['applying', 'reverting']),
      or(eq(fileMoves.fromRelPath, file.relPath), eq(fileMoves.toRelPath, file.relPath)),
    ))
  const paths = [row?.relPath, ...moves.flatMap((move) => [move.from, move.to])]
  return [...new Set(paths)].filter((relPath): relPath is string => Boolean(relPath) && relPath !== file.relPath)
}

/**
 * The file came from a populated library root. If the drive or share is unavailable,
 * keep its catalog entries so playback can resume as soon as it comes back.
 */
async function rootAvailable(rootId: string): Promise<boolean> {
  const [root] = await db.select({ path: libraryRoots.path }).from(libraryRoots).where(eq(libraryRoots.id, rootId))
  return !!root && !!await openLibraryRoot(root.path, true)
}

/**
 * Calls `attempt` with the file's absolute path, and again at the other paths it may have
 * moved to while `attempt` answers null (not found). A stream URL handed out before
 * organize filed the file keeps working through the move. Throws 404 `file_missing`, and
 * marks the file missing, when it is nowhere; 503 `root_unavailable`, marking nothing,
 * when its library folder is missing, unreadable or has no scannable audio.
 */
export async function withLibraryFile<T>(
  file: MediaFile,
  attempt: (absolutePath: string, file: MediaFile) => Promise<T | null>,
  rootPath?: string | null,
): Promise<T> {
  const found = await attempt(await resolveLibraryPath(file, rootPath), file)
  if (found !== null) return found
  for (const relPath of await otherPaths(file)) {
    const moved = { ...file, relPath }
    const result = await attempt(await resolveLibraryPath(moved, rootPath), moved)
    if (result !== null) return result
  }
  if (!await rootAvailable(file.rootId)) throw new AppError(503, 'root_unavailable', 'The library folder holding this file is not available')
  await markMissing(file)
  throw notFound('The file is missing from disk', 'file_missing')
}

type ByteRange = { start: number; end: number }

/**
 * Parses a single `bytes=` range against a file of `size` bytes. Returns null when the
 * header should be ignored (absent, malformed, or several ranges, which RFC 9110 lets a
 * server answer with the whole file) and 'unsatisfiable' for a 416.
 */
export function parseRange(header: string | undefined, size: number): ByteRange | 'unsatisfiable' | null {
  const match = header ? /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header) : null
  if (!match) return null
  const [, first = '', last = ''] = match
  if (first === '' && last === '') return null
  if (first === '') {
    const suffix = Number(last)
    if (suffix === 0 || size === 0) return 'unsatisfiable'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(first)
  if (last !== '' && Number(last) < start) return null
  if (start >= size) return 'unsatisfiable'
  return { start, end: last === '' ? size - 1 : Math.min(Number(last), size - 1) }
}

/**
 * Serves a file from disk with single-range support, ETag and If-Range. The file is
 * opened once, so the headers and the bytes describe the same inode even if it is
 * replaced meanwhile. Returns null when the file does not exist.
 */
export async function serveFile(file: string, mime: string, request: StreamRequest, extraHeaders: Record<string, string> = {}): Promise<StreamResponse | null> {
  let handle
  try {
    handle = await open(file, 'r')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw error
  }
  try {
    const stats = await handle.stat()
    const size = stats.size
    const etag = `"${size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`
    const lastModified = stats.mtime.toUTCString()
    const headers: Record<string, string> = {
      'content-type': mime,
      'accept-ranges': 'bytes',
      'cache-control': 'private',
      etag,
      'last-modified': lastModified,
      ...extraHeaders,
    }
    const rangeApplies = request.ifRange === undefined || request.ifRange === etag || request.ifRange === lastModified
    const range = rangeApplies ? parseRange(request.range, size) : null
    if (range === 'unsatisfiable') {
      await handle.close()
      return { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` }, body: null }
    }
    const { start, end } = range ?? { start: 0, end: size - 1 }
    headers['content-length'] = String(Math.max(0, end - start + 1))
    if (range) headers['content-range'] = `bytes ${start}-${end}/${size}`
    const status = range ? 206 : 200
    if (request.head || size === 0) {
      await handle.close()
      return { status, headers, body: null }
    }
    return { status, headers, body: handle.createReadStream({ start, end }) }
  } catch (error) {
    await handle.close()
    throw error
  }
}
