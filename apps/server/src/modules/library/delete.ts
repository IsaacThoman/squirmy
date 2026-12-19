/**
 * Deleting a file from the server for good: from disk, its `media_files` row, then the
 * local-only catalog rows it leaves unused (`removeOrphans`), exactly as a purge of a
 * missing file would. Catalog albums and recordings with a MusicBrainz id, or that someone
 * saved, stay. Used by the provider cache's eviction (acquisition/evict.ts) and by deleting
 * uploads (imports/uploads.ts).
 *
 * Only files in a managed root are ever deleted: a read-only root is never written to.
 *
 * Folders: inside `_Fetched/` or `_Incoming/` (and anywhere in the root with `tidy:
 * 'anywhere'`, for uploads filed under the root's template), the file takes its sidecars
 * (cover, lyrics) and then its folder with it once no other file is there, and then the
 * empty folders above it. A folder holding anything but sidecars is left as it is.
 */
import { readdir, rmdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { FETCHED_FOLDER, INCOMING_FOLDER } from '@squirmy/contracts'
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { getConfig } from '../../config.js'
import { db, type Transaction } from '../../database/client.js'
import { libraryRoots, mediaFiles } from '../../database/schema.js'
import { fileKind } from '../imports/paths.js'
import { invalidateLibraryMedianGain } from '../loudness/normalization.js'
import { lockCatalog, removeOrphans } from './cleanup.js'
import { openLibraryRoot } from './root-availability.js'

export type DeletedFile = typeof mediaFiles.$inferSelect

export type DeleteOptions = {
  /** Further conditions the file must meet, checked under the row lock (on `media_files`). */
  where?: SQL
  /** Validates a file under the same catalog lock before touching disk. */
  beforeUnlink?: (tx: Transaction, file: DeletedFile) => Promise<void>
  /** Runs in the transaction after the row is deleted and before orphans are removed. */
  beforeOrphans?: (tx: Transaction, file: DeletedFile) => Promise<void>
  /** Where the file's folder is tidied: only under `_Fetched/` and `_Incoming/` (the default), or anywhere in the root. */
  tidy?: 'staging' | 'anywhere' | false
}

export type DeleteBatchOptions = DeleteOptions & {
  /** Called when one file fails to unlink or validate; when provided, other files in the batch still proceed. */
  onError?: (file: DeletedFile, error: unknown) => void
}

function report(error: unknown) {
  if (getConfig().LOG_LEVEL !== 'silent') console.error('[library]', error)
}

type RemovedRow = { file: DeletedFile; rootPath: string }

/**
 * Runs one catalog-locked deletion pass for `fileIds`. Any `ENOENT` on a root not in
 * `verifiedRoots` is deferred so `openLibraryRoot()` runs outside `lockCatalog`.
 */
async function deletePass(
  fileIds: readonly string[],
  options: DeleteBatchOptions,
  verifiedRoots: ReadonlySet<string>,
): Promise<{ removed: RemovedRow[]; deferred: { fileId: string; rootPath: string }[] }> {
  return db.transaction(async (tx) => {
    // Ingest, matching and the purge relink and delete the same rows; take their lock first.
    await lockCatalog(tx)
    const rows = await tx.select({ file: mediaFiles, rootPath: libraryRoots.path }).from(mediaFiles)
      .innerJoin(libraryRoots, eq(libraryRoots.id, mediaFiles.rootId))
      .where(and(inArray(mediaFiles.id, fileIds), sql`${mediaFiles.missingSince} is null`, eq(libraryRoots.mode, 'managed'), options.where))
      .for('update', { of: mediaFiles })
    if (rows.length === 0) return { removed: [], deferred: [] }

    const removed: RemovedRow[] = []
    const deferred: { fileId: string; rootPath: string }[] = []
    for (const row of rows) {
      try {
        await options.beforeUnlink?.(tx, row.file)
        try {
          await unlink(path.join(row.rootPath, row.file.relPath))
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          if (!verifiedRoots.has(row.rootPath)) {
            deferred.push({ fileId: row.file.id, rootPath: row.rootPath })
            continue
          }
        }
        removed.push(row)
      } catch (error) {
        if (!options.onError) throw error
        options.onError(row.file, error)
      }
    }

    if (removed.length > 0) {
      await tx.delete(mediaFiles).where(inArray(mediaFiles.id, removed.map((row) => row.file.id)))
      for (const row of removed) await options.beforeOrphans?.(tx, row.file)
      await removeOrphans(tx, {
        albumIds: removed.map((row) => row.file.albumId),
        releaseIds: removed.map((row) => row.file.releaseId),
        recordingIds: removed.map((row) => row.file.recordingId),
      })
    }
    return { removed, deferred }
  })
}

async function finishRemovals(removed: readonly RemovedRow[], tidy: DeleteOptions['tidy']) {
  if (removed.length === 0) return
  if (removed.some((row) => !row.file.cached)) invalidateLibraryMedianGain()
  if (tidy === false) return
  const seen = new Set<string>()
  for (const row of removed) {
    const key = `${row.file.rootId}\0${path.posix.dirname(row.file.relPath)}`
    if (seen.has(key)) continue
    seen.add(key)
    await tidyFolder(row.file.rootId, row.rootPath, row.file.relPath, tidy ?? 'staging').catch(report)
  }
}

/**
 * Deletes present files in managed roots from disk and the database in a single catalog-locked
 * batch (plus a second pass outside the lock only for any `ENOENT` whose root availability
 * needs verification).
 */
export async function deleteLibraryFiles(fileIds: readonly string[], options: DeleteBatchOptions = {}): Promise<DeletedFile[]> {
  const uniqueIds = [...new Set(fileIds)]
  if (uniqueIds.length === 0) return []
  const verifiedRoots = new Set<string>()
  const first = await deletePass(uniqueIds, options, verifiedRoots)
  const removed = [...first.removed]

  if (first.deferred.length > 0) {
    const roots = [...new Set(first.deferred.map((item) => item.rootPath))]
    await Promise.all(roots.map(async (rootPath) => {
      if (await openLibraryRoot(rootPath, true)) verifiedRoots.add(rootPath)
    }))
    const retryIds = first.deferred.filter((item) => verifiedRoots.has(item.rootPath)).map((item) => item.fileId)
    if (retryIds.length > 0) {
      const second = await deletePass(retryIds, options, verifiedRoots)
      removed.push(...second.removed)
    }
  }

  await finishRemovals(removed, options.tidy)
  return removed.map((row) => row.file)
}

/**
 * Deletes one present file in a managed root from disk and the database. Returns null
 * for an ineligible row or an unavailable root. On other disk errors it keeps the row
 * and throws.
 */
export async function deleteLibraryFile(fileId: string, options: DeleteOptions = {}): Promise<DeletedFile | null> {
  const [deleted] = await deleteLibraryFiles([fileId], options)
  return deleted ?? null
}

/**
 * After deleting `relPath`: removes the folder's sidecars and the folder once no other file
 * of the root is there (by row or on disk), then empty parents up to the top folder
 * (`_Fetched` or `_Incoming`, or the root itself with `anywhere`). Elsewhere it changes nothing more.
 */
async function tidyFolder(rootId: string, rootPath: string, relPath: string, tidy: 'staging' | 'anywhere') {
  const first = relPath.split('/')[0]!
  const staged = first === FETCHED_FOLDER || first === INCOMING_FOLDER
  if (!staged && tidy !== 'anywhere') return
  const top = staged ? first : '.'
  let folder = path.posix.dirname(relPath)
  if (folder === top) return
  const [other] = await db.select({ id: mediaFiles.id }).from(mediaFiles)
    .where(and(eq(mediaFiles.rootId, rootId), sql`starts_with(${mediaFiles.relPath}, ${`${folder}/`})`)).limit(1)
  if (other) return
  const absolute = path.join(rootPath, folder)
  const entries = await readdir(absolute, { withFileTypes: true }).catch(() => null)
  if (!entries) return
  // Only plain sidecars go: a folder holding audio, other files or subfolders is left as it is.
  if (entries.some((entry) => !entry.isFile() || fileKind(entry.name) !== 'sidecar')) return
  for (const entry of entries) await unlink(path.join(absolute, entry.name)).catch(() => {})
  while (folder !== top && folder !== '.') {
    try {
      await rmdir(path.join(rootPath, folder))
    } catch {
      return
    }
    folder = path.posix.dirname(folder)
  }
}
