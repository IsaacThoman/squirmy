import { emitWebhook } from '../integrations/webhooks.js'
/**
 * `imports.process`: takes a committed import from staging into the library.
 *
 *   extracting   zip archives in staging are checked and extracted beside themselves
 *   moving       staged files move to `<root>/_Incoming/<importId>/`; scans leave that
 *                folder alone until this step is done
 *   identifying  a scan of the folder hands the files to the library pipeline (probe,
 *                ingest, analyze, match); this step watches the rows until every file is
 *                read and hashed, then decides once which are duplicates and removes them,
 *                and waits until the rest is matched, or until the time limit leaves it for
 *                review. Matching holds off the import's files until duplicates are decided
 *   filing       an organize batch moves the identified albums to their place in the root
 *
 * Each step is idempotent and records its outcome before the import moves to the next, so
 * after a crash the job (retried by pg-boss, or re-queued by `imports.sweep`) runs the
 * current step again and carries on. The job uses the same to leave an import that only
 * waits for matching and look again later, so a metadata service that is slow or down
 * never fills the few imports that run at once and keeps new files from being read.
 */
import { createHash } from 'node:crypto'
import { lstat, mkdir, rename, rm, rmdir } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { INCOMING_FOLDER, queryKeys, type ImportStep } from '@squirmy/contracts'
import { and, eq, sql, type SQL } from 'drizzle-orm'
import { db, type Transaction } from '../../database/client.js'
import { withSessionLock } from '../../database/locks.js'
import { imports, libraryRoots, mediaFiles, organizeBatches } from '../../database/schema.js'
import { enqueue, enqueueMany } from '../../jobs/index.js'
import { AppError } from '../../lib/errors.js'
import { getServerSettings } from '../../lib/settings.js'
import { invalidate } from '../../realtime/index.js'
import { deliveryEnded, settleDelivery } from '../acquisition/delivery.js'
import { lockCatalog, removeOrphans } from '../library/cleanup.js'
import { hasPresentFiles, openLibraryRoot } from '../library/root-availability.js'
import { matchJobKey } from '../matching/index.js'
import { applyBatch } from '../organize/apply.js'
import { errorCode, moveFile, realFileOps, type FileOps } from '../organize/files.js'
import { planOrganize } from '../organize/plan.js'
import { refreshWants } from '../userdata/wants.js'
import { extractArchive, inspectArchive } from './archive.js'
import { fileKind, numbered } from './paths.js'
import { hasRoomFor } from './space.js'
import { saveUploadedAlbums } from './uploads.js'
import { announceImport, incomingFolder, releaseStaging, type ImportRow, type ImportWork } from './service.js'
import { TEMP_PREFIX, treeFiles } from './staging.js'

/** `turn` counts the times this import gave up its place while its files waited for matching. */
export type ImportProcessJob = { importId: string; turn?: number }

export type ProcessOptions = {
  /** How long identification may run before what is still pending is left for review. */
  identifyTimeoutMs?: number
  /** How often identification looks at the database. */
  pollMs?: number
  /** How long filing waits for another organize batch in the root to finish. */
  organizeWaitMs?: number
  /** File operations for the move into the root. Tests force `EXDEV` with them. */
  ops?: FileOps
  /**
   * Stop once the files are read and have waited this long for nothing but matching, for the
   * caller to run the import again later. By default identification waits as long as it may.
   */
  leaveMatchingAfterMs?: number
  /** Aborted when the worker is shutting down so polling loops stop cleanly for resume. */
  signal?: AbortSignal
}

const defaults = { identifyTimeoutMs: 60 * 60_000, pollMs: 250, organizeWaitMs: 30 * 60_000, leaveMatchingAfterMs: Infinity }
type ResolvedProcessOptions = typeof defaults & ProcessOptions

async function sleepUnlessAborted(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false
  try {
    await sleep(ms, undefined, { signal })
    return !signal?.aborted
  } catch (error) {
    if (signal?.aborted) return false
    throw error
  }
}
/** Archives with more entries than this are refused outright. */
const maxArchiveEntries = 10_000

/** An import that cannot go on. It fails without being retried. */
export class ImportFailure extends Error {}

type Root = typeof libraryRoots.$inferSelect & { realPath: string }
type Stats = Record<string, number>

const next: Record<ImportStep, ImportStep | null> = { extracting: 'moving', moving: 'identifying', identifying: 'filing', filing: null }
const shortHash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16)
const exists = (file: string) => lstat(file).then(() => true, () => false)

async function load(importId: string): Promise<ImportRow | undefined> {
  const [row] = await db.select().from(imports).where(eq(imports.id, importId))
  return row
}

/**
 * Runs every remaining step of a processing import. Another run of the same import in any
 * process holds a lock and makes this one return at once. Returns `matching` when it stopped
 * early because the files only wait for matching (`leaveMatchingAfterMs`).
 */
export async function processImport(importId: string, options: ProcessOptions = {}): Promise<'matching' | void> {
  // On the lock connection: identification waits for other jobs' queries, so holding a
  // pooled connection here would let a few imports take the pool those jobs need.
  const run = await withSessionLock(importLockKey(importId), async () => {
    for (;;) {
      if (options.signal?.aborted) return
      const row = await runStep(importId, options)
      if (row === 'matching') return row
      if (row?.status !== 'processing') return
    }
  })
  return run.locked ? run.value : undefined
}

const importLockKey = (importId: string) => `squirmy.import:${importId}`

/**
 * Runs the import's current step and moves it on to the next (or to `completed`). Returns
 * the row afterwards, null when the import is not processing, or `matching` when the step was
 * left unfinished (`leaveMatchingAfterMs`). Exported so tests can stop
 * between steps, which is what a crash looks like to the next run.
 */
export async function runStep(importId: string, options: ProcessOptions = {}): Promise<ImportRow | 'matching' | null> {
  if (options.signal?.aborted) return null
  const row = await load(importId)
  if (row?.status !== 'processing' || !row.step) return null
  const root = await targetRoot(row)
  const settings: ResolvedProcessOptions = { ...defaults, ...options }
  const stats: Stats = { ...row.stats }
  const work: ImportWork = { ...(row.work as ImportWork | null) }
  switch (row.step) {
    case 'extracting':
      await extract(row, stats, work)
      break
    case 'moving':
      await moveIn(row, root, stats, settings.ops ?? realFileOps)
      break
    case 'identifying':
      if (await identify(row, root, stats, work, settings) === 'matching') return 'matching'
      break
    case 'filing':
      await file(row, root, stats, work, settings)
      break
  }
  if (options.signal?.aborted) return null
  return advance(row, stats, work)
}

/** Records the step's outcome and starts the next one. Only the run that finished the step moves the import on. */
async function advance(row: ImportRow, stats: Stats, work: ImportWork): Promise<ImportRow | null> {
  const step = next[row.step!]
  const now = new Date()
  const [updated] = await db.update(imports).set({
    stats, work, updatedAt: now,
    ...(step ? { step, stepStartedAt: now } : { status: 'completed' as const, step: null, completedAt: now }),
  }).where(and(eq(imports.id, row.id), eq(imports.status, 'processing'), eq(imports.step, row.step!))).returning()
  if (!updated) return null
  await announceImport(updated)
  // A provider's delivery is cache, in no library; placing it announces what it changed.
  if (!step && updated.kind !== 'acquisition') {
    // The uploader's own uploads join their library, which need not include the collection.
    if (updated.kind === 'upload') await saveUploadedAlbums(updated.id)
    await invalidate('all', [queryKeys.library(), queryKeys.home()])
    await announceUploads(updated)
  }
  // Owned by the acquisition module: the delivery's job may have stopped watching meanwhile.
  if (!step && updated.kind === 'acquisition') await deliveryEnded(updated.id)
  if (!step) await emitWebhook('import.finished', { importId: updated.id, status: updated.status, kind: updated.kind }, updated.userId, updated.id)
  return updated
}

/** Fails a processing import, keeping whatever already reached the library root. */
export async function markFailed(importId: string, reason: string) {
  const [row] = await db.update(imports).set({ status: 'failed', step: null, error: reason, updatedAt: new Date(), completedAt: new Date() })
    .where(and(eq(imports.id, importId), eq(imports.status, 'processing'))).returning()
  if (!row) return
  await releaseStaging(row)
  await announceImport(row)
  if (row.kind === 'acquisition') await deliveryEnded(row.id)
  await emitWebhook('import.finished', { importId: row.id, status: row.status, kind: row.kind }, row.userId, row.id)
  // What already reached the root is listed among the uploads, to be deleted.
  if (row.kind !== 'acquisition') await announceUploads(row)
}

/** A finished import's files are now listed among the uploads (`imports/uploads.ts`). */
async function announceUploads(row: ImportRow) {
  if (row.userId) await invalidate({ user: row.userId }, [queryKeys.uploads()])
  await invalidate('admins', [queryKeys.adminUploads()])
}

async function targetRoot(row: ImportRow): Promise<Root> {
  const [root] = row.targetRootId ? await db.select().from(libraryRoots).where(eq(libraryRoots.id, row.targetRootId)) : []
  if (!root || root.mode !== 'managed' || !root.enabled) throw new ImportFailure('The library root this import was going to is no longer an enabled managed root')
  const directory = await openLibraryRoot(root.path, await hasPresentFiles(root.id))
  if (!directory) throw new Error(`The library root ${root.path} is not available`)
  return { ...root, realPath: directory.path }
}

async function saveWork(importId: string, work: ImportWork) {
  await db.update(imports).set({ work, updatedAt: new Date() }).where(eq(imports.id, importId))
}

// ---------------------------------------------------------------------------
// extracting
// ---------------------------------------------------------------------------

/**
 * Extracts each staged archive into a folder beside it and deletes the archive. Where an
 * archive goes is recorded before anything is written, and it is extracted into a
 * temporary folder renamed into place at the end, so a crash leaves either nothing (the
 * archive is extracted again) or the finished folder (only the archive is left to delete).
 */
async function extract(row: ImportRow, stats: Stats, work: ImportWork) {
  const { importMaxFileBytes, importMaxBytes } = await getServerSettings()
  const staged = []
  for await (const entry of treeFiles(row.stagingPath)) staged.push(entry)
  const archives = (work.archives ??= {})
  let budget = importMaxBytes - staged.filter((entry) => fileKind(entry.relPath) !== 'archive').reduce((sum, entry) => sum + entry.size, 0)

  for (const archive of staged.filter((entry) => fileKind(entry.relPath) === 'archive')) {
    const record = archives[archive.relPath] ?? {}
    const parent = path.posix.dirname(archive.relPath) === '.' ? '' : path.posix.dirname(archive.relPath)
    if (!record.done && !(record.target && await exists(path.join(row.stagingPath, record.target)))) {
      const plan = await inspectArchive(archive.absolute, { maxEntries: maxArchiveEntries, maxEntryBytes: importMaxFileBytes, maxTotalBytes: budget })
      if (!plan.ok) {
        archives[archive.relPath] = { rejected: plan.reason, done: true }
      } else {
        if (!record.target) {
          const taken = new Set(Object.values(archives).map((other) => other.target))
          for (let n = 1; ; n++) {
            const candidate = parent ? `${parent}/${numbered(plan.folder, n)}` : numbered(plan.folder, n)
            if (!taken.has(candidate) && !await exists(path.join(row.stagingPath, candidate))) {
              record.target = candidate
              break
            }
          }
          archives[archive.relPath] = record
          await saveWork(row.id, work)
        }
        const temp = path.join(row.stagingPath, parent, `${TEMP_PREFIX}extract-${shortHash(archive.relPath)}`)
        await rm(temp, { recursive: true, force: true })
        if (!(await hasRoomFor(row.stagingPath, plan.bytes))) {
          throw new ImportFailure(`There is not enough free disk space to extract ${archive.relPath}`)
        }
        const result = await extractArchive(archive.absolute, plan, temp)
        if (result.ok) {
          archives[archive.relPath] = { target: record.target, extracted: result.extracted, skipped: plan.skipped + result.duplicates }
          await saveWork(row.id, work)
          await rename(temp, path.join(row.stagingPath, record.target!))
          budget -= plan.bytes
        } else {
          await rm(temp, { recursive: true, force: true })
          archives[archive.relPath] = { rejected: result.reason, done: true }
        }
      }
    }
    archives[archive.relPath] = { ...archives[archive.relPath], done: true }
    await saveWork(row.id, work)
    await rm(archive.absolute, { force: true })
  }

  const records = Object.values(archives)
  stats.filesExtracted = records.reduce((sum, record) => sum + (record.extracted ?? 0), 0)
  stats.archivesRejected = records.filter((record) => record.rejected).length
  stats.filesRejected = (work.rejectedOnReceipt ?? 0) + records.reduce((sum, record) => sum + (record.skipped ?? 0), 0)
}

// ---------------------------------------------------------------------------
// moving
// ---------------------------------------------------------------------------

/** Creates a directory, refusing one that is a symbolic link or not a directory. */
async function realDirectory(directory: string) {
  await mkdir(directory, { recursive: true })
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink()) throw new ImportFailure(`${directory} is not a folder the server can import into`)
}

/**
 * Moves every staged file to `_Incoming/<importId>/` in the root with organize's mover:
 * a rename within one file system, else copy, verify and delete. Run again after a crash,
 * it finishes or redoes each interrupted move. Counts the audio files that arrived and
 * removes the staging folder.
 */
async function moveIn(row: ImportRow, root: Root, stats: Stats, ops: FileOps) {
  const incoming = path.join(root.realPath, INCOMING_FOLDER)
  const destination = path.join(incoming, row.id)
  await realDirectory(incoming)
  await realDirectory(destination)
  for await (const staged of treeFiles(row.stagingPath)) {
    const to = path.join(destination, staged.relPath)
    await moveFile(staged.absolute, to, {
      temp: path.join(path.dirname(to), `${TEMP_PREFIX}move-${shortHash(staged.relPath)}.tmp`),
      ops,
      ensureDirectory: async (directory) => {
        await mkdir(directory, { recursive: true })
      },
      // Nothing but this import writes into its folder, so a file already there is the one that moved.
      isMovedFile: async (_to, info) => info.isFile(),
    })
  }
  let audio = 0
  for await (const arrived of treeFiles(destination)) if (fileKind(arrived.relPath) === 'audio') audio += 1
  stats.audioFiles = audio
  await rm(row.stagingPath, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// identifying
// ---------------------------------------------------------------------------

/** Rows of the import's files, wherever they are now. */
const ofImport = (row: ImportRow) => and(eq(mediaFiles.importId, row.id), sql`${mediaFiles.missingSince} is null`)

/**
 * Waits for the library pipeline to finish with the import's files, judging only by
 * database state. Each pass marks new rows with the import and, until it is decided,
 * decides which files are duplicates (see {@link decideDuplicates}); then it waits until
 * every remaining file is ingested and matched one way or another, queueing a scan of the
 * folder whenever rows are missing and no scan of the root is queued. The time limit
 * counts from the step's start, so a resumed run does not start the clock again; when it
 * runs out, duplicates are decided from the hashes known by then and the rest is left
 * for review. With `leaveMatchingAfterMs` it returns `matching`, the step unfinished, once
 * every file is read and has waited that long for matching alone.
 */
async function identify(row: ImportRow, root: Root, stats: Stats, work: ImportWork, options: ResolvedProcessOptions): Promise<'matching' | void> {
  const deadline = (row.stepStartedAt ?? new Date()).getTime() + options.identifyTimeoutMs
  const folder = incomingFolder(row.id)
  let decided = row.duplicatesDecidedAt !== null
  // A run that died after deciding may not have removed every file yet.
  if (decided) await removeDuplicateFiles(row, root, work.duplicates ?? [])
  const maxPollMs = Math.max(options.pollMs, Math.min(2000, options.pollMs * 8))
  let pollDelay = options.pollMs
  let lastRows: number | undefined
  let lastPending: number | undefined
  let matchingSince: number | undefined
  for (;;) {
    if (options.signal?.aborted) return
    const timeUp = Date.now() >= deadline
    // Only take lockCatalog when unclaimed files arrived or duplicate decision is ready.
    const [ready] = await db.execute<{ unclaimed: boolean; canDecide: boolean }>(sql`
      select
        exists (
          select 1 from media_files
          where root_id = ${root.id}
            and starts_with(rel_path, ${`${folder}/`})
            and import_id is distinct from ${row.id}
        ) as unclaimed,
        ${decided ? sql`false` : sql`${timeUp} or (
          (select count(*)::int from media_files where import_id = ${row.id} and missing_since is null) >= ${stats.audioFiles ?? 0}
          and not exists (
            select 1 from media_files
            where import_id = ${row.id} and missing_since is null and probe_error is null and probe_stage < 2
          )
        )`} as "canDecide"`)
    const paths = ready?.unclaimed || (!decided && ready?.canDecide)
      ? await db.transaction(async (tx) => {
          // Ingest and matching update these rows too, under the catalog lock.
          await lockCatalog(tx)
          if (ready?.unclaimed) {
            await tx.update(mediaFiles).set({ source: row.source, importId: row.id, updatedAt: new Date() }).where(and(
              eq(mediaFiles.rootId, root.id),
              sql`starts_with(${mediaFiles.relPath}, ${`${folder}/`})`,
              sql`${mediaFiles.importId} is distinct from ${row.id}`,
            ))
          }
          return decided ? null : decideDuplicates(tx, row, root, stats, work, timeUp)
        })
      : null
    if (paths) decided = true
    // Owned by the acquisition module: a delivery is checked against its request, and what
    // fits is placed on the requested album, before matching is awaited and anything is
    // filed. Before the duplicates' groups are ingested again, so ingest finds them identified.
    if (decided && row.kind === 'acquisition') await settleDelivery(row.id, work.copies ?? [])
    if (paths) await removeDuplicateFiles(row, root, paths)

    const { musicBrainzEnabled } = await getServerSettings()
    const [state] = await db.select({
      rows: sql<number>`count(*)::int`,
      pending: sql<number>`(count(*) filter (where ${mediaFiles.probeError} is null and (
        ${mediaFiles.probeStage} < 2 or ${mediaFiles.recordingId} is null
        or (${mediaFiles.matchStatus} = 'pending' and ${musicBrainzEnabled})
      )))::int`,
      unread: sql<number>`(count(*) filter (where ${mediaFiles.probeError} is null and (
        ${mediaFiles.probeStage} < 2 or ${mediaFiles.recordingId} is null
      )))::int`,
    }).from(mediaFiles).where(ofImport(row))
    const expected = (stats.audioFiles ?? 0) - (stats.duplicatesSkipped ?? 0)
    if (decided && state!.rows >= expected && state!.pending === 0) return
    if (decided && musicBrainzEnabled) await queueMatches(row, root)
    if (state!.rows < expected && !await scanQueued(root.id)) {
      // Owned by the library module; one scan per root at a time, so this may need a retry.
      await enqueue('library.scan', { rootId: root.id, paths: [folder] }, { singletonKey: root.id })
    }
    if (timeUp) {
      work.timedOut = true
      return
    }
    if (decided && state!.rows >= expected && state!.unread === 0) {
      matchingSince ??= Date.now()
      if (Date.now() - matchingSince >= options.leaveMatchingAfterMs) return 'matching'
    } else {
      matchingSince = undefined
    }
    const progressed = Boolean(ready?.unclaimed) || Boolean(paths)
      || state!.rows !== lastRows || state!.pending !== lastPending
    lastRows = state!.rows
    lastPending = state!.pending
    pollDelay = progressed ? options.pollMs : Math.min(maxPollMs, pollDelay * 2)
    if (!await sleepUnlessAborted(pollDelay, options.signal)) return
  }
}

/**
 * Queues matching for the import's ingested groups still waiting for it. Their match jobs
 * did nothing while duplicates were undecided, and one that is still finishing makes a new
 * one with its key a no-op, so this looks again on every pass. A group whose job failed
 * after its retries is left to the matching sweep, as anywhere else in the library.
 */
async function queueMatches(row: ImportRow, root: Root) {
  const groups = await db.selectDistinct({ groupKey: mediaFiles.groupKey }).from(mediaFiles).where(and(
    ofImport(row), eq(mediaFiles.rootId, root.id), eq(mediaFiles.matchStatus, 'pending'), eq(mediaFiles.matchLocked, false),
    sql`${mediaFiles.groupKey} is not null and ${mediaFiles.recordingId} is not null`,
  ))
  const keys = new Map(groups.map(({ groupKey }) => [matchJobKey(root.id, groupKey!), groupKey!]))
  if (keys.size === 0) return
  const queued = await db.execute<{ key: string }>(sql`
    select singleton_key as key from pgboss.job
    where name = 'matching.match-album' and singleton_key in ${[...keys.keys()]} and state in ('created', 'retry', 'active', 'failed')`)
  for (const { key } of queued) keys.delete(key)
  // Owned by the matching module.
  await enqueueMany('matching.match-album', [...keys].map(([key, groupKey]) => ({ data: { rootId: root.id, groupKey }, singletonKey: key })))
}

async function scanQueued(rootId: string): Promise<boolean> {
  const [row] = await db.execute<{ queued: boolean }>(sql`
    select exists (select 1 from pgboss.job where name = 'library.scan' and singleton_key = ${rootId} and state in ('created', 'retry', 'active')) as queued`)
  return Boolean(row?.queued)
}

/**
 * Decides, once and for all of the import's files, which are duplicates, and deletes their
 * rows. It waits until every file has a row and a hash (or an error), unless `force`; the
 * caller holds the catalog lock, so no hash arrives while it decides.
 *
 * A file is a duplicate when another present file has its audio hash and is kept: the
 * library's own file (not part of an import still processing), the file of an older import
 * still processing, or a copy within this import with an earlier path. So the library's
 * file always wins, then the older import, then the first path, whatever order the hashes
 * arrived in. A provider delivery (cache, which eviction may delete) never wins over an
 * upload or an inbox file: the owner's own copy is kept beside it.
 *
 * The decision, its paths, the count and the rows' deletion commit together, and matching
 * starts on the import's files once it is recorded. Returns the paths whose files are to be
 * deleted, or null when it is too early to decide.
 */
async function decideDuplicates(tx: Transaction, row: ImportRow, root: Root, stats: Stats, work: ImportWork, force: boolean): Promise<string[] | null> {
  const [state] = await tx.select({
    rows: sql<number>`count(*)::int`,
    unhashed: sql<number>`(count(*) filter (where ${mediaFiles.probeError} is null and ${mediaFiles.probeStage} < 2))::int`,
  }).from(mediaFiles).where(ofImport(row))
  if (!force && (state!.rows < (stats.audioFiles ?? 0) || state!.unhashed > 0)) return null

  // The kept files outside this import that its duplicates copy, before those rows go. Only
  // files a provider delivered earlier, not locked by "Fix match": an acquisition checks its
  // request against them and may merge their recording into the requested one, which must
  // never touch a recording the owner's own files or a fixed match stand for.
  const copies = await tx.execute<{ id: string }>(sql`
    select distinct other.id from media_files f
    join media_files other on other.audio_hash = f.audio_hash and other.id <> f.id and other.missing_since is null
      and starts_with(other.source, 'provider:') and other.match_locked = false
    where f.import_id = ${row.id} and f.missing_since is null and f.root_id = ${root.id} and f.audio_hash is not null
      and other.import_id is distinct from ${row.id}
      and (other.import_id is null or other.import_id < ${row.id}
        or not exists (select 1 from imports i where i.id = other.import_id and i.status = 'processing'))`)
  work.copies = copies.map((copy) => copy.id)
  const paths = await deleteRows(tx, and(
    ofImport(row),
    eq(mediaFiles.rootId, root.id),
    sql`${mediaFiles.audioHash} is not null`,
    sql`exists (
      select 1 from media_files other
      where other.audio_hash = ${mediaFiles.audioHash} and other.id <> ${mediaFiles.id} and other.missing_since is null
        ${row.kind === 'acquisition' ? sql`` : sql`and not other.cached`}
        and case when other.import_id = ${row.id} then other.rel_path collate "C" < ${mediaFiles.relPath} collate "C"
          else other.import_id is null or other.import_id < ${row.id}
            or not exists (select 1 from imports i where i.id = other.import_id and i.status = 'processing') end
    )`,
  ))
  stats.duplicatesSkipped = paths.length
  work.duplicates = paths
  await tx.update(imports).set({ stats, work, duplicatesDecidedAt: new Date(), updatedAt: new Date() }).where(eq(imports.id, row.id))
  return paths
}

/** Deletes file rows and the catalog rows only they used. Returns the deleted rows' paths. */
async function deleteRows(tx: Transaction, where: SQL | undefined): Promise<string[]> {
  const gone = await tx.delete(mediaFiles).where(where)
    .returning({ relPath: mediaFiles.relPath, albumId: mediaFiles.albumId, releaseId: mediaFiles.releaseId, recordingId: mediaFiles.recordingId })
  if (gone.length > 0) {
    await removeOrphans(tx, { albumIds: gone.map((file) => file.albumId), releaseIds: gone.map((file) => file.releaseId), recordingIds: gone.map((file) => file.recordingId) })
  }
  return gone.map((file) => file.relPath)
}

/**
 * Deletes the decided duplicates' files and queues ingest (and with it matching) for the
 * import's groups. Run again after a crash, it finishes the job: rows a scan brought back
 * for files not yet deleted go first, since analysis takes a row whose file has vanished for
 * a moved file.
 */
async function removeDuplicateFiles(row: ImportRow, root: Root, paths: string[]) {
  if (paths.length > 0) {
    await db.transaction(async (tx) => {
      await lockCatalog(tx)
      // By path: a row a scan brought back is not marked with the import yet.
      await deleteRows(tx, and(
        eq(mediaFiles.rootId, root.id),
        // One parameter, however many paths.
        sql`${mediaFiles.relPath} in (select jsonb_array_elements_text(${JSON.stringify(paths)}::jsonb))`,
      ))
    })
  }
  for (const relPath of paths) await rm(path.join(root.realPath, relPath), { force: true })
  // Owned by the library module: groups that lost files need ingesting again. Which ones did
  // is not known after a crash, and ingesting a group twice changes nothing.
  const groups = await db.selectDistinct({ groupKey: mediaFiles.groupKey }).from(mediaFiles).where(and(ofImport(row), eq(mediaFiles.rootId, root.id)))
  for (const { groupKey } of groups) {
    if (groupKey) await enqueue('library.ingest', { rootId: root.id, groupKey }, { singletonKey: groupKey })
  }
}

// ---------------------------------------------------------------------------
// filing
// ---------------------------------------------------------------------------

/**
 * Files the import's files that were identified with confidence (by the matcher, or placed
 * on the album they were requested from): plans one organize batch restricted to them
 * (remembered, so a rerun applies the same batch) and applies it. What was not identified
 * stays in `_Incoming/<importId>/`; the folder is removed once no audio is left in it. Then
 * the counts are taken and, while the wantlist is on, wants are refreshed.
 */
async function file(
  row: ImportRow, root: Root, stats: Stats, work: ImportWork, options: ResolvedProcessOptions,
  { reconcileOnAbort = false }: { reconcileOnAbort?: boolean } = {},
): Promise<{ applied: boolean }> {
  const folder = incomingFolder(row.id)
  if (!work.batchId) {
    const albums = await db.selectDistinct({ albumId: mediaFiles.albumId }).from(mediaFiles).where(and(
      ofImport(row), eq(mediaFiles.matchStatus, 'matched'), sql`${mediaFiles.albumId} is not null`,
      sql`starts_with(${mediaFiles.relPath}, ${`${folder}/`})`,
    ))
    if (albums.length > 0) {
      if (options.signal?.aborted) return { applied: false }
      work.batchId = await planOrganize({ rootId: root.id, albumIds: albums.map((album) => album.albumId!), importId: row.id, includeIncoming: true, userId: row.userId })
      await saveWork(row.id, work)
    }
  }
  const applied = work.batchId ? await applyWhenFree(work.batchId, options) : false
  if (options.signal?.aborted && !(reconcileOnAbort && applied)) return { applied }

  const destination = path.join(root.realPath, INCOMING_FOLDER, row.id)
  // Counted on disk: when identification ran out of time, some files may have no row yet.
  // The delivery's finisher can discard extras between the directory listing and lstat.
  let audioLeft = 0
  for await (const left of treeFiles(destination, { ignoreMissing: row.kind === 'acquisition' })) if (fileKind(left.relPath) === 'audio') audioLeft += 1
  if (audioLeft === 0) {
    await rm(destination, { recursive: true, force: true })
    await rmdir(path.join(root.realPath, INCOMING_FOLDER)).catch(() => {})
  }

  const [counts] = await db.select({
    albumsIdentified: sql<number>`(count(distinct ${mediaFiles.albumId}) filter (where ${mediaFiles.matchStatus} = 'matched'))::int`,
    filesFiled: sql<number>`(count(*) filter (where not starts_with(${mediaFiles.relPath}, ${`${folder}/`})))::int`,
    albumsFiled: sql<number>`(count(distinct ${mediaFiles.albumId}) filter (where not starts_with(${mediaFiles.relPath}, ${`${folder}/`})))::int`,
    unreadable: sql<number>`(count(*) filter (where ${mediaFiles.probeError} is not null))::int`,
  }).from(mediaFiles).where(ofImport(row))
  Object.assign(stats, counts, { filesLeftForReview: audioLeft })
  // A switched-off wantlist is left as it was; listing wants catches up once it is back on.
  if (!options.signal?.aborted && (await getServerSettings()).wantlistEnabled) await refreshWants()
  return { applied }
}

/**
 * Files what a finished import left in `_Incoming/<importId>/` and was identified since:
 * the filing step again, with a new organize batch, and the counts brought up to date. An
 * acquisition delivery is placed late when its album's track list arrived late, and
 * deliveries made before they were placed at all are placed by a repair. Does nothing for
 * an import that is not completed or whose root is gone; a second call at the same time
 * returns at once.
 */
export async function refileImport(importId: string, options: ProcessOptions = {}): Promise<void> {
  if (options.signal?.aborted) return
  await withSessionLock(importLockKey(importId), async () => {
    if (options.signal?.aborted) return
    const row = await load(importId)
    if (row?.status !== 'completed') return
    const root = await targetRoot(row).catch(() => null)
    if (!root || options.signal?.aborted) return
    const stats: Stats = { ...row.stats }
    const work: ImportWork = { ...(row.work as ImportWork | null) }
    const previousBatchId = work.batchId
    delete work.batchId
    // The caller is a sweep or a job that just ended: neither waits half an hour for a busy root.
    const { applied } = await file(row, root, stats, work, { ...defaults, organizeWaitMs: 60_000, ...options }, { reconcileOnAbort: true })
    if (options.signal?.aborted) {
      if (applied) {
        await db.update(imports).set({ stats, work, updatedAt: new Date() })
          .where(and(eq(imports.id, importId), eq(imports.status, 'completed')))
      } else if (work.batchId) {
        // Dispose only the never-applied plan created by this invocation, leaving prior history intact.
        const [deleted] = await db.delete(organizeBatches)
          .where(and(eq(organizeBatches.id, work.batchId), eq(organizeBatches.status, 'planned')))
          .returning({ id: organizeBatches.id })
        if (deleted) {
          if (previousBatchId) work.batchId = previousBatchId
          else delete work.batchId
          await saveWork(row.id, work)
        }
      }
      return
    }
    work.refiledAt = new Date().toISOString()
    const [updated] = await db.update(imports).set({ stats, work, updatedAt: new Date() })
      .where(and(eq(imports.id, importId), eq(imports.status, 'completed'))).returning()
    if (!updated) return
    await announceImport(updated)
    if (updated.kind !== 'acquisition') await invalidate('all', [queryKeys.library(), queryKeys.home()])
  })
}

/** Applies a batch, waiting while another batch holds the root. Gives up quietly after `organizeWaitMs`. */
async function applyWhenFree(batchId: string, options: ResolvedProcessOptions): Promise<boolean> {
  const deadline = Date.now() + options.organizeWaitMs
  const maxPollMs = Math.max(options.pollMs, Math.min(2000, options.pollMs * 8))
  let pollDelay = options.pollMs
  for (;;) {
    if (options.signal?.aborted) return false
    try {
      await applyBatch(batchId)
      return true
    } catch (error) {
      if (!(error instanceof AppError && error.code === 'organize_busy')) throw error
      if (Date.now() >= deadline) return false
    }
    if (!await sleepUnlessAborted(pollDelay, options.signal)) return false
    pollDelay = Math.min(maxPollMs, pollDelay * 2)
  }
}

/** Describes a failure for the import's `error`. */
export function failureMessage(error: unknown): string {
  const code = errorCode(error)
  if (code === 'ENOSPC') return 'The disk is full'
  if (code === 'EROFS') return 'The destination is on a read-only filesystem'
  if (code === 'EACCES' || code === 'EPERM') return 'The server does not have permission to write there'
  return (error instanceof Error ? error.message : String(error)).slice(0, 500)
}
