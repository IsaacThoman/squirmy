import { lstat, mkdir, mkdtemp, realpath, rm, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { FETCHED_FOLDER, INCOMING_FOLDER } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { db } from '../../database/client.js'
import { trySessionLock } from '../../database/locks.js'
import { imports, mediaFiles, organizeBatches } from '../../database/schema.js'
import { AppError } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { makeTone } from '../../test/audio.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum } from '../../test/factories.js'
import { insertRoot } from '../library/roots.js'
import * as organizeApply from '../organize/apply.js'
import { refileImport } from './process.js'
import type { ImportWork } from './service.js'
import { treeFiles } from './staging.js'

const exists = (file: string) => lstat(file).then(() => true, () => false)

// Run cleanup after the directory listing but before the file is inspected.
const beforeStat = vi.hoisted(() => new Map<string, () => Promise<void>>())
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    async lstat(...args: Parameters<typeof fs.lstat>) {
      const file = String(args[0])
      const hook = beforeStat.get(file)
      if (hook) {
        beforeStat.delete(file)
        await hook()
      }
      return fs.lstat(...args)
    },
  }
})

function beforeNextStat(file: string, work: () => Promise<void>) {
  const hook = vi.fn(work)
  beforeStat.set(file, hook)
  onTestFinished(() => { beforeStat.delete(file) })
  return hook
}

describe('refileImport shutdown cancellation and recovery', () => {
  useTestDatabase()
  let tempDir = ''

  beforeAll(async () => {
    await updateServerSettings({ wantlistEnabled: false })
    tempDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-refile-abort-')))
  })

  afterAll(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  /** Holds the real root organize lock, aborts on the first `organize_busy`, and always cleans up. */
  async function holdOrganizeAndAbort(rootId: string) {
    const lock = await trySessionLock(`squirmy.organize:${rootId}`)
    expect(lock).not.toBeNull()
    const controller = new AbortController()
    const realApply = organizeApply.applyBatch
    let attempts = 0
    const spy = vi.spyOn(organizeApply, 'applyBatch').mockImplementation(async (batchId, options) => {
      attempts += 1
      try {
        return await realApply(batchId, options)
      } catch (error) {
        if (error instanceof AppError && error.code === 'organize_busy' && !controller.signal.aborted) {
          controller.abort()
        }
        throw error
      }
    })
    onTestFinished(async () => {
      spy.mockRestore()
      await lock!.release()
    })
    return {
      signal: controller.signal,
      attempts: () => attempts,
      release: async () => {
        spy.mockRestore()
        await lock!.release()
      },
    }
  }

  async function seedCompletedImport(options: { title: string; tracks?: string[]; matchedCount?: number; work?: ImportWork }) {
    const rootDir = await realpath(await mkdtemp(path.join(tempDir, 'root-')))
    const root = await insertRoot({ name: path.basename(rootDir), path: rootDir, mode: 'managed', watch: false })
    const trackTitles = options.tracks ?? [options.title]
    const matchedCount = options.matchedCount ?? trackTitles.length
    const album = await createAlbum({
      title: `${options.title} Album`,
      year: 2024,
      tracks: trackTitles.map((title) => ({ title, durationMs: 2000 })),
    })
    const importId = newId()
    await mkdir(path.join(rootDir, INCOMING_FOLDER, importId), { recursive: true })
    await db.insert(imports).values({
      id: importId,
      kind: 'acquisition',
      source: 'provider:test',
      status: 'completed',
      targetRootId: root.id,
      stagingPath: path.join(tempDir, 'staging', importId),
      stats: { audioFiles: trackTitles.length, filesFiled: 0, filesLeftForReview: trackTitles.length },
      work: options.work ?? {},
      completedAt: new Date(),
    })

    const files: { fileId: string; relPath: string; track: (typeof album.tracks)[number] }[] = []
    for (const [index, track] of album.tracks.entries()) {
      const relPath = `${INCOMING_FOLDER}/${importId}/${String(index + 1).padStart(2, '0')} ${track.title}.flac`
      const filePath = await makeTone(rootDir, {
        path: relPath,
        durationSec: 2,
        frequency: 440 + index * 60,
        tags: { title: track.title, artist: album.artist.name, album: album.title, track: index + 1, date: 2024 },
      })
      const info = await stat(filePath)
      const fileId = newId()
      const matched = index < matchedCount
      await db.insert(mediaFiles).values({
        id: fileId,
        rootId: root.id,
        relPath,
        size: info.size,
        mtime: info.mtime,
        container: 'flac',
        codec: 'flac',
        lossless: true,
        bitrate: 300_000,
        sampleRate: 44_100,
        bitDepth: 16,
        channels: 2,
        durationMs: 2000,
        tags: { title: track.title, artist: album.artist.name, album: album.title, track: index + 1, year: 2024 },
        recordingId: track.recordingId,
        releaseTrackId: matched ? track.releaseTrackId : null,
        releaseId: matched ? album.releaseId : null,
        albumId: album.albumId,
        importId,
        matchStatus: matched ? 'matched' : 'unmatched',
        matchSource: matched ? 'request' : 'tags',
        probeStage: 2,
        source: 'provider:test',
      })
      files.push({ fileId, relPath, track })
    }
    return { root, rootDir, album, importId, files, fileId: files[0]!.fileId, relPath: files[0]!.relPath }
  }

  it('stops retrying on abort when busy, disposes only the unapplied plan without stamping refiledAt, and preserves prior organize history', async () => {
    const seeded = await seedCompletedImport({ title: 'Interrupted Refile' })
    // Seed an existing applied organize batch in the root (general organize history) that must never be deleted.
    const historyBatchId = newId()
    await db.insert(organizeBatches).values({
      id: historyBatchId,
      rootId: seeded.root.id,
      status: 'applied',
      options: { includeUnmatched: false, writeTags: false, template: '' },
      stats: { unchanged: 0, untrusted: 0 },
      appliedAt: new Date(),
    })
    await db.update(imports).set({ work: { batchId: historyBatchId } }).where(eq(imports.id, seeded.importId))

    const busy = await holdOrganizeAndAbort(seeded.root.id)
    await refileImport(seeded.importId, { signal: busy.signal, pollMs: 10, organizeWaitMs: 5_000 })

    expect(busy.attempts()).toBe(1)
    const [abortedImport] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect((abortedImport!.work as ImportWork).refiledAt).toBeUndefined()
    expect((abortedImport!.work as ImportWork).batchId).toBe(historyBatchId)
    expect(abortedImport!.stats).toMatchObject({ filesFiled: 0, filesLeftForReview: 1 })
    expect(await exists(path.join(seeded.rootDir, seeded.relPath))).toBe(true)

    // The unapplied plan was disposed while prior applied history remained intact.
    expect(await db.select({ id: organizeBatches.id, status: organizeBatches.status }).from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id)))
      .toEqual([{ id: historyBatchId, status: 'applied' }])

    await busy.release()

    // Restart/retry recovery once the organize lock is free.
    await refileImport(seeded.importId)

    const [recoveredImport] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect((recoveredImport!.work as ImportWork).refiledAt).toEqual(expect.any(String))
    expect(recoveredImport!.stats).toMatchObject({ filesFiled: 1, filesLeftForReview: 0 })

    const [file] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.fileId))
    expect(file!.relPath.startsWith(`${FETCHED_FOLDER}/`)).toBe(true)
    expect(await exists(path.join(seeded.rootDir, file!.relPath))).toBe(true)
    expect(await exists(path.join(seeded.rootDir, INCOMING_FOLDER, seeded.importId))).toBe(false)

    const batches = await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))
    expect(batches).toHaveLength(2)
    expect(batches.every((batch) => batch.status === 'applied')).toBe(true)
  })

  it('replans fresh on retry when a second track becomes matched after an interrupted refile', async () => {
    const seeded = await seedCompletedImport({
      title: 'Two Track Refile',
      tracks: ['First Track', 'Later Matched Track'],
      matchedCount: 1,
    })
    const busy = await holdOrganizeAndAbort(seeded.root.id)

    await refileImport(seeded.importId, { signal: busy.signal, pollMs: 10, organizeWaitMs: 5_000 })
    expect(busy.attempts()).toBe(1)
    await busy.release()

    // A second track in the same import becomes matched before the interrupted refile retries.
    const second = seeded.files[1]!
    await db.update(mediaFiles).set({
      matchStatus: 'matched',
      matchSource: 'request',
      releaseId: seeded.album.releaseId,
      releaseTrackId: second.track.releaseTrackId,
    }).where(eq(mediaFiles.id, second.fileId))

    await refileImport(seeded.importId)

    const [recoveredImport] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect((recoveredImport!.work as ImportWork).refiledAt).toEqual(expect.any(String))
    expect(recoveredImport!.stats).toMatchObject({ filesFiled: 2, filesLeftForReview: 0 })

    for (const item of seeded.files) {
      const [file] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, item.fileId))
      expect(file!.relPath.startsWith(`${FETCHED_FOLDER}/`)).toBe(true)
      expect(await exists(path.join(seeded.rootDir, file!.relPath))).toBe(true)
    }
    expect(await exists(path.join(seeded.rootDir, INCOMING_FOLDER, seeded.importId))).toBe(false)

    // One fresh batch applied for both tracks; no frozen planned batch left behind.
    const batches = await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))
    expect(batches).toHaveLength(1)
    expect(batches[0]!.status).toBe('applied')
  })

  it('replans fresh on retry when a file is re-placed onto a canonical album after an interrupted refile', async () => {
    const seeded = await seedCompletedImport({ title: 'Old Stub' })
    const canonical = await createAlbum({
      title: 'Canonical Album',
      year: 2024,
      tracks: [{ title: 'Canonical Song', durationMs: 2000 }],
    })
    const busy = await holdOrganizeAndAbort(seeded.root.id)

    await refileImport(seeded.importId, { signal: busy.signal, pollMs: 10, organizeWaitMs: 5_000 })
    await busy.release()

    // File is re-placed onto the canonical album before retry.
    await db.update(mediaFiles).set({
      recordingId: canonical.tracks[0]!.recordingId,
      releaseTrackId: canonical.tracks[0]!.releaseTrackId,
      releaseId: canonical.releaseId,
      albumId: canonical.albumId,
    }).where(eq(mediaFiles.id, seeded.fileId))

    await refileImport(seeded.importId)

    const [moved] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.fileId))
    expect(moved!.relPath).toContain('Canonical Album')
    expect(moved!.relPath).not.toContain('Old Stub')
    expect(await exists(path.join(seeded.rootDir, moved!.relPath))).toBe(true)

    const batches = await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))
    expect(batches).toHaveLength(1)
    expect(batches[0]!.status).toBe('applied')
  })

  it('replans fresh on retry when a transient destination collision clears after an interrupted refile', async () => {
    const seeded = await seedCompletedImport({ title: 'Collision Song' })
    const destRel = `${FETCHED_FOLDER}/${seeded.album.artist.name}/${seeded.album.title} (2024)/01 Collision Song.flac`
    await mkdir(path.join(seeded.rootDir, path.dirname(destRel)), { recursive: true })
    await makeTone(seeded.rootDir, { path: destRel, durationSec: 2, frequency: 330 })

    const busy = await holdOrganizeAndAbort(seeded.root.id)
    await refileImport(seeded.importId, { signal: busy.signal, pollMs: 10, organizeWaitMs: 5_000 })
    await busy.release()

    // Clear the transient colliding file before retry.
    await rm(path.join(seeded.rootDir, destRel), { force: true })

    await refileImport(seeded.importId)

    const [moved] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.fileId))
    expect(moved!.relPath).toBe(destRel)
    expect(await exists(path.join(seeded.rootDir, destRel))).toBe(true)
    expect(await exists(path.join(seeded.rootDir, INCOMING_FOLDER, seeded.importId))).toBe(false)

    const batches = await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))
    expect(batches).toHaveLength(1)
    expect(batches[0]!.status).toBe('applied')
  })

  it('reconciles stats and removes empty _Incoming without stamping refiledAt when aborted inside applyBatch after files leave _Incoming', async () => {
    const seeded = await seedCompletedImport({ title: 'Abort In Apply' })
    const controller = new AbortController()
    const realApply = organizeApply.applyBatch
    const spy = vi.spyOn(organizeApply, 'applyBatch').mockImplementation(async (batchId, options) => {
      await realApply(batchId, options)
      controller.abort()
    })
    onTestFinished(() => spy.mockRestore())

    await refileImport(seeded.importId, { signal: controller.signal })

    const [file] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.fileId))
    expect(file!.relPath.startsWith(`${FETCHED_FOLDER}/`)).toBe(true)
    expect(await exists(path.join(seeded.rootDir, file!.relPath))).toBe(true)
    expect(await exists(path.join(seeded.rootDir, INCOMING_FOLDER, seeded.importId))).toBe(false)

    const [row] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect(row!.stats).toMatchObject({ filesFiled: 1, filesLeftForReview: 0 })
    expect((row!.work as ImportWork).refiledAt).toBeUndefined()
  })

  it('does not plan a batch or stamp refiledAt when called with an already aborted signal', async () => {
    const seeded = await seedCompletedImport({ title: 'Preaborted Refile' })
    const controller = new AbortController()
    controller.abort()

    await refileImport(seeded.importId, { signal: controller.signal })

    const [row] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect((row!.work as ImportWork).refiledAt).toBeUndefined()
    expect((row!.work as ImportWork).batchId).toBeUndefined()
    expect(await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))).toEqual([])
    expect(await exists(path.join(seeded.rootDir, seeded.relPath))).toBe(true)
  })

  it('preserves an older refiledAt timestamp when aborted mid-refile so repair is not suppressed', async () => {
    const oldRefiledAt = new Date(Date.now() - 48 * 60 * 60_000).toISOString()
    const seeded = await seedCompletedImport({
      title: 'Stale Timestamp Refile',
      work: { refiledAt: oldRefiledAt },
    })
    const busy = await holdOrganizeAndAbort(seeded.root.id)

    await refileImport(seeded.importId, { signal: busy.signal, pollMs: 10, organizeWaitMs: 5_000 })

    const [row] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect((row!.work as ImportWork).refiledAt).toBe(oldRefiledAt)
  })

  it.each([0, 1])('records a refile when an extra vanishes before lstat with %i other files left', async left => {
    const seeded = await seedCompletedImport({
      title: 'Vanishing Extra',
      tracks: ['Wanted', 'Extra', 'Unmatched'].slice(0, 2 + left),
      matchedCount: 1,
    })
    const [wanted, extra, sibling] = seeded.files
    const extraDisk = path.join(seeded.rootDir, extra!.relPath)
    const discard = beforeNextStat(extraDisk, async () => {
      await unlink(extraDisk)
      await db.delete(mediaFiles).where(eq(mediaFiles.id, extra!.fileId))
    })

    await refileImport(seeded.importId)

    expect(discard).toHaveBeenCalledOnce()
    const [row] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect((row!.work as ImportWork).refiledAt).toEqual(expect.any(String))
    expect(row!.stats).toMatchObject({ filesFiled: 1, filesLeftForReview: left })
    const [filed] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, wanted!.fileId))
    expect(filed!.relPath.startsWith(`${FETCHED_FOLDER}/`)).toBe(true)
    expect(await exists(path.join(seeded.rootDir, filed!.relPath))).toBe(true)
    expect(await exists(extraDisk)).toBe(false)
    if (sibling) expect(await exists(path.join(seeded.rootDir, sibling.relPath))).toBe(true)
    expect(await exists(path.join(seeded.rootDir, INCOMING_FOLDER, seeded.importId))).toBe(Boolean(left))
    const batches = await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))
    expect(batches.map(batch => batch.status)).toEqual(['applied'])
  })

  it('does not swallow non-ENOENT lstat errors or delete _Incoming when leftover inspection fails', async () => {
    const seeded = await seedCompletedImport({
      title: 'Permission Error',
      tracks: ['Wanted Track', 'Locked Extra'],
      matchedCount: 1,
    })
    const extraDisk = path.join(seeded.rootDir, seeded.files[1]!.relPath)
    const triggered = beforeNextStat(extraDisk, async () => {
      throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
    })

    await expect(refileImport(seeded.importId)).rejects.toMatchObject({ code: 'EACCES' })

    expect(triggered).toHaveBeenCalledOnce()
    const [row] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect((row!.work as ImportWork).refiledAt).toBeUndefined()
    expect(await exists(extraDisk)).toBe(true)
    expect(await exists(path.join(seeded.rootDir, INCOMING_FOLDER, seeded.importId))).toBe(true)
  })

  it('keeps default treeFiles strict on ENOENT for staging and move paths', async () => {
    const dir = await realpath(await mkdtemp(path.join(tempDir, 'tree-strict-')))
    const file = await makeTone(dir, { path: '01 Staged.flac', durationSec: 1, frequency: 440 })
    const triggered = beforeNextStat(file, () => unlink(file))
    await expect(treeFiles(dir).next()).rejects.toMatchObject({ code: 'ENOENT' })
    expect(triggered).toHaveBeenCalledOnce()
  })
})
