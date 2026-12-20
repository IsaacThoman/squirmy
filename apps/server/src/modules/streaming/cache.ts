import { readdir, rmdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { asc, inArray } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { transcodes } from '../../database/schema.js'
import { getServerSettings } from '../../lib/settings.js'
import { cacheRoot, isTranscoding } from './transcode.js'

/** Files and unfinished rows younger than this may belong to an encoder in another process. */
const GRACE_MS = 60 * 60_000

/**
 * Transcodes used this recently are not evicted, even over the cap: someone is probably
 * listening, and the player's next Range request (a seek, or AVPlayer's next chunk) needs
 * the file. Requests touch `last_used_at` at most once a minute.
 */
const IN_USE_MS = 30 * 60_000
const FS_CONCURRENCY = 24
const DELETE_BATCH = 1000

const exists = (file: string) => stat(file).then(() => true, () => false)

async function mapConcurrent<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index]!)
    }
  })
  await Promise.all(workers)
  return results
}

async function deleteRows(ids: readonly string[]) {
  for (let start = 0; start < ids.length; start += DELETE_BATCH) {
    await db.delete(transcodes).where(inArray(transcodes.id, ids.slice(start, start + DELETE_BATCH)))
  }
}

/**
 * The `streaming.evict` job. Drops rows whose file is gone and abandoned unfinished rows,
 * deletes least-recently-used transcodes until the cache fits `transcodeCacheMaxBytes`
 * (sparing ones used in the last half hour),
 * then deletes files no row points at and empty folders.
 */
export async function evictTranscodes() {
  const root = cacheRoot()
  const cutoff = Date.now() - GRACE_MS
  const rows = await db.select().from(transcodes).orderBy(asc(transcodes.lastUsedAt))

  const readyRows: typeof rows = []
  const staleIds: string[] = []
  for (const row of rows) {
    if (row.status === 'ready') readyRows.push(row)
    else if (!isTranscoding(row.fileId, row.profile) && row.lastUsedAt.getTime() < cutoff) staleIds.push(row.id)
  }

  const present = await mapConcurrent(readyRows, FS_CONCURRENCY, (row) => exists(path.join(root, row.storagePath)))
  const ready: typeof rows = []
  for (let index = 0; index < readyRows.length; index++) {
    if (present[index]) ready.push(readyRows[index]!)
    else staleIds.push(readyRows[index]!.id)
  }
  await deleteRows(staleIds)

  const { transcodeCacheMaxBytes } = await getServerSettings()
  let total = ready.reduce((sum, row) => sum + row.bytes, 0)
  const inUse = Date.now() - IN_USE_MS
  const evicted: typeof rows = []
  // Oldest first, so once the next row is in use, so are the rest.
  while (total > transcodeCacheMaxBytes && ready.length > 0 && ready[0]!.lastUsedAt.getTime() < inUse) {
    const row = ready.shift()!
    evicted.push(row)
    total -= row.bytes
  }
  if (evicted.length > 0) {
    await deleteRows(evicted.map((row) => row.id))
    await mapConcurrent(evicted, FS_CONCURRENCY, (row) => unlink(path.join(root, row.storagePath)).catch(() => {}))
  }

  const known = new Set(ready.map((row) => path.join(root, row.storagePath)))
  const entries = (await readdir(root, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory())
  for (const directory of entries) {
    const folder = path.join(root, directory.name)
    const names = await readdir(folder).catch(() => [])
    const orphans = names.map((name) => path.join(folder, name)).filter((file) => !known.has(file))
    await mapConcurrent(orphans, FS_CONCURRENCY, async (file) => {
      const info = await stat(file).catch(() => null)
      if (info && info.mtimeMs < cutoff) await unlink(file).catch(() => {})
    })
    // Fails while the folder still holds something, which is what we want.
    await rmdir(folder).catch(() => {})
  }
}
