import { lstat, mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { FETCHED_FOLDER, INCOMING_FOLDER } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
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

const exists = (file: string) => lstat(file).then(() => true, () => false)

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

  async function seedCompletedImport(options: { title: string; work?: ImportWork }) {
    const rootDir = await realpath(await mkdtemp(path.join(tempDir, 'root-')))
    const root = await insertRoot({ name: path.basename(rootDir), path: rootDir, mode: 'managed', watch: false })
    const album = await createAlbum({
      title: `${options.title} Album`,
      year: 2024,
      tracks: [{ title: options.title, durationMs: 2000 }],
    })
    const track = album.tracks[0]!
    const importId = newId()
    const relPath = `${INCOMING_FOLDER}/${importId}/01 ${options.title}.flac`
    await mkdir(path.join(rootDir, INCOMING_FOLDER, importId), { recursive: true })
    const filePath = await makeTone(rootDir, {
      path: relPath,
      durationSec: 2,
      frequency: 440,
      tags: { title: options.title, artist: album.artist.name, album: album.title, track: 1, date: 2024 },
    })
    const info = await stat(filePath)
    await db.insert(imports).values({
      id: importId,
      kind: 'acquisition',
      source: 'provider:test',
      status: 'completed',
      targetRootId: root.id,
      stagingPath: path.join(tempDir, 'staging', importId),
      stats: { audioFiles: 1, filesFiled: 0, filesLeftForReview: 1 },
      work: options.work ?? {},
      completedAt: new Date(),
    })
    const fileId = newId()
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
      tags: { title: options.title, artist: album.artist.name, album: album.title, track: 1, year: 2024 },
      recordingId: track.recordingId,
      releaseTrackId: track.releaseTrackId,
      releaseId: album.releaseId,
      albumId: album.albumId,
      importId,
      matchStatus: 'matched',
      matchSource: 'request',
      probeStage: 2,
      source: 'provider:test',
    })
    return { root, rootDir, album, importId, fileId, relPath }
  }

  it('stops retrying on abort when the root organize lock is busy, leaves refiledAt unset, and recovers without duplicate batches', async () => {
    const seeded = await seedCompletedImport({ title: 'Interrupted Refile' })
    const lock = await trySessionLock(`squirmy.organize:${seeded.root.id}`)
    expect(lock).not.toBeNull()

    const controller = new AbortController()
    const realApply = organizeApply.applyBatch
    let attempts = 0
    const spy = vi.spyOn(organizeApply, 'applyBatch').mockImplementation(async (batchId, options) => {
      attempts += 1
      try {
        return await realApply(batchId, options)
      } catch (error) {
        if (error instanceof AppError && error.code === 'organize_busy' && attempts === 1) {
          controller.abort()
        }
        throw error
      }
    })

    try {
      await refileImport(seeded.importId, { signal: controller.signal, pollMs: 10, organizeWaitMs: 5_000 })
    } finally {
      spy.mockRestore()
    }

    expect(attempts).toBe(1)
    const [abortedImport] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect((abortedImport!.work as ImportWork).refiledAt).toBeUndefined()
    expect(abortedImport!.stats).toMatchObject({ filesFiled: 0, filesLeftForReview: 1 })
    expect(await exists(path.join(seeded.rootDir, seeded.relPath))).toBe(true)

    await lock!.release()

    // Restart/retry recovery once the organize lock is free.
    await refileImport(seeded.importId)

    const [recoveredImport] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect((recoveredImport!.work as ImportWork).refiledAt).toEqual(expect.any(String))
    expect(recoveredImport!.stats).toMatchObject({ filesFiled: 1, filesLeftForReview: 0 })

    const [file] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.fileId))
    expect(file!.relPath.startsWith(`${FETCHED_FOLDER}/`)).toBe(true)
    expect(await exists(path.join(seeded.rootDir, file!.relPath))).toBe(true)
    expect(await exists(path.join(seeded.rootDir, INCOMING_FOLDER, seeded.importId))).toBe(false)

    // Reuses the planned batch instead of leaving a duplicate/orphaned organize batch.
    const batches = await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))
    expect(batches).toHaveLength(1)
    expect(batches[0]!.status).toBe('applied')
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
    const lock = await trySessionLock(`squirmy.organize:${seeded.root.id}`)
    expect(lock).not.toBeNull()

    const controller = new AbortController()
    const realApply = organizeApply.applyBatch
    const spy = vi.spyOn(organizeApply, 'applyBatch').mockImplementation(async (batchId, options) => {
      try {
        return await realApply(batchId, options)
      } catch (error) {
        if (error instanceof AppError && error.code === 'organize_busy') controller.abort()
        throw error
      }
    })

    try {
      await refileImport(seeded.importId, { signal: controller.signal, pollMs: 10, organizeWaitMs: 5_000 })
    } finally {
      spy.mockRestore()
      await lock!.release()
    }

    const [row] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect((row!.work as ImportWork).refiledAt).toBe(oldRefiledAt)
  })
})
