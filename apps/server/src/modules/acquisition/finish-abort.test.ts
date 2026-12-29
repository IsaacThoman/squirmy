import { lstat, mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { FETCHED_FOLDER, INCOMING_FOLDER } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { db } from '../../database/client.js'
import { trySessionLock } from '../../database/locks.js'
import {
  acquisitionJobs, acquisitionProviders, imports, mediaFiles, organizeBatches,
} from '../../database/schema.js'
import { drainJobs, jobs, startJobs, stopJobs } from '../../jobs/index.js'
import { AppError } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import * as realtime from '../../realtime/index.js'
import { makeTone } from '../../test/audio.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist, createUser } from '../../test/factories.js'
import type { ImportWork } from '../imports/service.js'
import { insertRoot } from '../library/roots.js'
import * as organizeApply from '../organize/apply.js'
import { acquisitionModule } from './index.js'
import { finishDelivery, sweepJobs } from './jobs.js'
import * as placeModule from './place.js'
import { repairDeliveries } from './repair.js'
import { sealSecret } from './settings.js'

const exists = (file: string) => lstat(file).then(() => true, () => false)

describe('finishDelivery late placement and refile shutdown cancellation', () => {
  useTestDatabase()
  let tempDir = ''
  let userId = ''
  let providerId = ''

  beforeAll(async () => {
    await updateServerSettings({
      musicBrainzEnabled: false,
      deezerEnabled: false,
      coverArtArchiveEnabled: false,
      wikidataEnabled: false,
      lrclibEnabled: false,
      wantlistEnabled: false,
    })
    await acquisitionModule.jobs!(jobs)
    await startJobs({ work: true })
    tempDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-finish-abort-')))
    userId = (await createUser({ role: 'admin', canAcquire: true })).id
    providerId = newId()
    await db.insert(acquisitionProviders).values({
      id: providerId,
      name: 'Test Provider',
      baseUrl: 'http://127.0.0.1:9',
      secretEncrypted: sealSecret('finish-abort-secret'),
      enabled: true,
      capabilities: { protocol: 1, name: 'Test Provider', coverage: 'must_resolve', kinds: ['recording'], formats: ['flac'], maxConcurrent: 2 },
    })
  })

  afterAll(async () => {
    await stopJobs()
    await rm(tempDir, { recursive: true, force: true })
  })

  /**
   * Holds the real root organize lock, aborts on the first `organize_busy`, and always
   * releases the lock and restores the spy even when an assertion fails.
   */
  async function holdOrganizeAndAbort(rootId: string) {
    const lock = await trySessionLock(`squirmy.organize:${rootId}`)
    expect(lock).not.toBeNull()
    const controller = new AbortController()
    const realApply = organizeApply.applyBatch
    let attempts = 0
    let attemptsAfterAbort = 0
    const spy = vi.spyOn(organizeApply, 'applyBatch').mockImplementation(async (batchId, options) => {
      attempts += 1
      if (controller.signal.aborted) {
        attemptsAfterAbort += 1
        // Release the lock on a buggy post-abort retry so a red run terminates quickly
        // instead of waiting out the 60s organizeWaitMs deadline.
        if (attemptsAfterAbort >= 2) await lock!.release()
      }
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
      attemptsAfterAbort: () => attemptsAfterAbort,
      release: async () => {
        spy.mockRestore()
        await lock!.release()
      },
    }
  }

  async function seedLateDelivery(label: string) {
    const rootDir = await realpath(await mkdtemp(path.join(tempDir, 'root-')))
    const root = await insertRoot({ name: path.basename(rootDir), path: rootDir, mode: 'managed', watch: false })
    const artist = await createArtist({ name: `Artist ${label}` })
    const targetAlbum = await createAlbum({
      title: `Target Album ${label}`,
      artist,
      year: 2024,
      tracks: [{ title: `Wanted Song ${label}`, durationMs: 2000 }],
    })
    const wantedTrack = targetAlbum.tracks[0]!

    // Tags-built local album where the unplaced delivery file currently sits after import completed.
    const localAlbum = await createAlbum({
      title: `Local Copy ${label}`,
      artist,
      year: 2024,
      tracks: [
        { title: `Wanted Song ${label}`, durationMs: 2000 },
        { title: `Unrequested Extra ${label}`, durationMs: 2000 },
      ],
    })

    const jobId = newId()
    const importId = newId()
    await db.insert(acquisitionJobs).values({
      id: jobId,
      providerId,
      requestedBy: userId,
      recordingId: wantedTrack.recordingId,
      albumId: targetAlbum.albumId,
      recordingIds: [wantedTrack.recordingId],
      status: 'importing',
      idempotencyKey: `recording:${wantedTrack.recordingId}`,
      origin: 'play',
      deliveredAt: new Date(),
    })
    await db.insert(imports).values({
      id: importId,
      kind: 'acquisition',
      source: `provider:${providerId}`,
      userId,
      acquisitionJobId: jobId,
      status: 'completed',
      targetRootId: root.id,
      stagingPath: path.join(tempDir, 'staging', importId),
      stats: { audioFiles: 2, filesFiled: 0, filesLeftForReview: 2 },
      work: {},
      completedAt: new Date(),
    })
    await db.update(acquisitionJobs).set({ importId }).where(eq(acquisitionJobs.id, jobId))

    await mkdir(path.join(rootDir, INCOMING_FOLDER, importId), { recursive: true })
    const wantedRelPath = `${INCOMING_FOLDER}/${importId}/01 Wanted.flac`
    const extraRelPath = `${INCOMING_FOLDER}/${importId}/02 Extra.flac`
    const wantedDisk = await makeTone(rootDir, {
      path: wantedRelPath,
      durationSec: 2,
      frequency: 440,
      tags: { title: `Wanted Song ${label}`, artist: artist.name, album: targetAlbum.title, track: 1, date: 2024 },
    })
    const extraDisk = await makeTone(rootDir, {
      path: extraRelPath,
      durationSec: 2,
      frequency: 520,
      tags: { title: `Unrequested Extra ${label}`, artist: artist.name, album: 'Wrong Album', track: 2, date: 2024 },
    })
    const [wantedStat, extraStat] = await Promise.all([stat(wantedDisk), stat(extraDisk)])

    const wantedFileId = newId()
    const extraFileId = newId()
    await db.insert(mediaFiles).values([
      {
        id: wantedFileId,
        rootId: root.id,
        relPath: wantedRelPath,
        size: wantedStat.size,
        mtime: wantedStat.mtime,
        container: 'flac',
        codec: 'flac',
        lossless: true,
        bitrate: 300_000,
        sampleRate: 44_100,
        bitDepth: 16,
        channels: 2,
        durationMs: 2000,
        tags: { title: `Wanted Song ${label}`, artist: artist.name, album: targetAlbum.title, track: 1, year: 2024 },
        recordingId: localAlbum.tracks[0]!.recordingId,
        releaseTrackId: localAlbum.tracks[0]!.releaseTrackId,
        releaseId: localAlbum.releaseId,
        albumId: localAlbum.albumId,
        importId,
        matchStatus: 'unmatched',
        matchSource: 'tags',
        probeStage: 2,
        source: `provider:${providerId}`,
      },
      {
        id: extraFileId,
        rootId: root.id,
        relPath: extraRelPath,
        size: extraStat.size,
        mtime: extraStat.mtime,
        container: 'flac',
        codec: 'flac',
        lossless: true,
        bitrate: 300_000,
        sampleRate: 44_100,
        bitDepth: 16,
        channels: 2,
        durationMs: 2000,
        tags: { title: `Unrequested Extra ${label}`, artist: artist.name, album: 'Wrong Album', track: 2, year: 2024 },
        recordingId: localAlbum.tracks[1]!.recordingId,
        releaseTrackId: localAlbum.tracks[1]!.releaseTrackId,
        releaseId: localAlbum.releaseId,
        albumId: localAlbum.albumId,
        importId,
        matchStatus: 'unmatched',
        matchSource: 'tags',
        probeStage: 2,
        source: `provider:${providerId}`,
      },
    ])

    return { root, rootDir, targetAlbum, wantedTrack, jobId, importId, wantedFileId, extraFileId, wantedRelPath, extraRelPath }
  }

  it('forwards shutdown signal through placeLate to refileImport, skips finishJob/discardUnrequested on abort, and recovers on restart without duplicate side effects', async () => {
    const seeded = await seedLateDelivery('Restart')
    const busy = await holdOrganizeAndAbort(seeded.root.id)

    await finishDelivery(seeded.jobId, busy.signal)

    // 1. No retries after abort.
    expect(busy.attempts()).toBe(1)
    expect(busy.attemptsAfterAbort()).toBe(0)

    // 2. Job was NOT finalized after abort.
    const [jobAfterAbort] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.id, seeded.jobId))
    expect(jobAfterAbort).toMatchObject({
      status: 'importing',
      completedAt: null,
      idempotencyKey: `recording:${seeded.wantedTrack.recordingId}`,
    })

    // 3. Unrequested extra file was NOT discarded after abort.
    const [extraAfterAbort] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.extraFileId))
    expect(extraAfterAbort).toBeDefined()
    expect(await exists(path.join(seeded.rootDir, seeded.extraRelPath))).toBe(true)

    // 4. Import work.refiledAt was NOT stamped and unapplied plan was disposed; wanted file is still in _Incoming.
    const [importAfterAbort] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect((importAfterAbort!.work as ImportWork).refiledAt).toBeUndefined()
    expect((importAfterAbort!.work as ImportWork).batchId).toBeUndefined()
    expect(await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))).toEqual([])
    expect(await exists(path.join(seeded.rootDir, seeded.wantedRelPath))).toBe(true)

    // 5. Release the lock and recover via the real restart sweep (`sweepJobs` re-enqueues `acquisition.finish`).
    await busy.release()
    await sweepJobs()
    await drainJobs()

    const [jobRecovered] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.id, seeded.jobId))
    expect(jobRecovered).toMatchObject({
      status: 'completed',
      idempotencyKey: `recording:${seeded.wantedTrack.recordingId}:${seeded.jobId}`,
    })
    expect(jobRecovered!.completedAt).not.toBeNull()

    const [wantedRecovered] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.wantedFileId))
    expect(wantedRecovered).toMatchObject({
      albumId: seeded.targetAlbum.albumId,
      recordingId: seeded.wantedTrack.recordingId,
      releaseTrackId: seeded.wantedTrack.releaseTrackId,
      matchStatus: 'matched',
      matchSource: 'request',
    })
    expect(wantedRecovered!.relPath.startsWith(`${FETCHED_FOLDER}/`)).toBe(true)
    expect(await exists(path.join(seeded.rootDir, wantedRecovered!.relPath))).toBe(true)

    // Unrequested file is now discarded cleanly, and _Incoming/<importId> is removed.
    const [extraRecovered] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.extraFileId))
    expect(extraRecovered).toBeUndefined()
    expect(await exists(path.join(seeded.rootDir, seeded.extraRelPath))).toBe(false)
    expect(await exists(path.join(seeded.rootDir, INCOMING_FOLDER, seeded.importId))).toBe(false)

    // Import now has refiledAt stamped and accurate counts.
    const [importRecovered] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect((importRecovered!.work as ImportWork).refiledAt).toEqual(expect.any(String))
    expect(importRecovered!.stats).toMatchObject({ filesFiled: 1 })

    // Only one organize batch was applied across the interrupted attempt and recovery.
    const batches = await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))
    expect(batches).toHaveLength(1)
    expect(batches[0]!.status).toBe('applied')

    // Re-running finishDelivery and repairDeliveries is a complete no-op.
    await finishDelivery(seeded.jobId)
    expect(await repairDeliveries()).toMatchObject({ placed: 0, refiled: 0 })
    expect(await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))).toHaveLength(1)
  })

  it('keeps interrupted late refile eligible for repairDeliveries without 24h suppression', async () => {
    const seeded = await seedLateDelivery('Repair')
    const busy = await holdOrganizeAndAbort(seeded.root.id)

    await finishDelivery(seeded.jobId, busy.signal)

    expect(busy.attemptsAfterAbort()).toBe(0)
    await busy.release()

    // Even if repair runs before finishDelivery retries, missing refiledAt lets repair file it immediately.
    const repaired = await repairDeliveries()
    expect(repaired.refiled).toBe(1)

    const [wantedFile] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.wantedFileId))
    expect(wantedFile!.relPath.startsWith(`${FETCHED_FOLDER}/`)).toBe(true)
    expect(await exists(path.join(seeded.rootDir, wantedFile!.relPath))).toBe(true)

    // Resuming finishDelivery afterwards still finishes the job and discards unrequested extras without re-filing.
    await finishDelivery(seeded.jobId)
    const [jobDone] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.id, seeded.jobId))
    expect(jobDone!.status).toBe('completed')
    expect(await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.extraFileId))).toEqual([])
    expect(await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))).toHaveLength(1)
  })

  it('skips refiling, finalizing, and discarding when aborted during late placement and finishes cleanly on retry', async () => {
    const seeded = await seedLateDelivery('MidPlace')
    const controller = new AbortController()
    const realPlace = placeModule.placeDelivery
    const placeSpy = vi.spyOn(placeModule, 'placeDelivery').mockImplementation(async (job, options) => {
      const result = await realPlace(job, options)
      controller.abort()
      return result
    })
    const applySpy = vi.spyOn(organizeApply, 'applyBatch')
    onTestFinished(() => {
      placeSpy.mockRestore()
      applySpy.mockRestore()
    })

    await finishDelivery(seeded.jobId, controller.signal)

    expect(applySpy).not.toHaveBeenCalled()
    placeSpy.mockRestore()
    applySpy.mockRestore()

    const [jobAfterAbort] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.id, seeded.jobId))
    expect(jobAfterAbort).toMatchObject({ status: 'importing', completedAt: null })
    expect(await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))).toEqual([])
    expect(await exists(path.join(seeded.rootDir, seeded.wantedRelPath))).toBe(true)
    expect(await exists(path.join(seeded.rootDir, seeded.extraRelPath))).toBe(true)

    // Retry resumes with the already-placed file still in _Incoming and refiles + finishes it cleanly.
    await finishDelivery(seeded.jobId)

    const [jobDone] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.id, seeded.jobId))
    expect(jobDone!.status).toBe('completed')
    const [wantedFile] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.wantedFileId))
    expect(wantedFile!.relPath.startsWith(`${FETCHED_FOLDER}/`)).toBe(true)
    expect(await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.extraFileId))).toEqual([])
    expect(await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))).toHaveLength(1)
  })

  it('reconciles stats and finishes cleanly on retry when aborted inside applyBatch after files leave _Incoming', async () => {
    const seeded = await seedLateDelivery('MidApply')
    const controller = new AbortController()
    const realApply = organizeApply.applyBatch
    const spy = vi.spyOn(organizeApply, 'applyBatch').mockImplementation(async (batchId, options) => {
      await realApply(batchId, options)
      controller.abort()
    })
    onTestFinished(() => spy.mockRestore())

    await finishDelivery(seeded.jobId, controller.signal)
    spy.mockRestore()

    // Wanted file moved out of _Incoming and stats reflect it, while job and unrequested extra wait for retry.
    const [wantedAfterAbort] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.wantedFileId))
    expect(wantedAfterAbort!.relPath.startsWith(`${FETCHED_FOLDER}/`)).toBe(true)
    const [importAfterAbort] = await db.select().from(imports).where(eq(imports.id, seeded.importId))
    expect(importAfterAbort!.stats).toMatchObject({ filesFiled: 1, filesLeftForReview: 1 })
    expect((importAfterAbort!.work as ImportWork).refiledAt).toBeUndefined()
    const [jobAfterAbort] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.id, seeded.jobId))
    expect(jobAfterAbort).toMatchObject({ status: 'importing', completedAt: null })
    expect(await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.extraFileId))).toHaveLength(1)

    // Retry finishes the job and discards the extra without creating a duplicate organize batch.
    await finishDelivery(seeded.jobId)

    const [jobDone] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.id, seeded.jobId))
    expect(jobDone!.status).toBe('completed')
    expect(await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.extraFileId))).toEqual([])
    expect(await exists(path.join(seeded.rootDir, seeded.extraRelPath))).toBe(false)
    expect(await db.select().from(organizeBatches).where(eq(organizeBatches.rootId, seeded.root.id))).toHaveLength(1)
  })

  it('still runs paired discardUnrequested cleanup when shutdown aborts inside finishJob after commit', async () => {
    const seeded = await seedLateDelivery('PostFinishAbort')
    const controller = new AbortController()
    const realPublish = realtime.publish
    const pubSpy = vi.spyOn(realtime, 'publish').mockImplementation(async (target, event) => {
      // Runs inside finishJob after the terminal job transaction has already committed.
      if (event.type === 'acquisition.updated' && event.jobId === seeded.jobId && event.status === 'completed') {
        controller.abort()
      }
      return realPublish(target, event)
    })
    onTestFinished(() => pubSpy.mockRestore())

    await finishDelivery(seeded.jobId, controller.signal)

    expect(controller.signal.aborted).toBe(true)
    const [jobDone] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.id, seeded.jobId))
    expect(jobDone!.status).toBe('completed')
    expect(jobDone!.completedAt).not.toBeNull()

    // Wanted file was filed cleanly and unrequested extra was discarded immediately despite post-commit abort.
    const [wantedFile] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.wantedFileId))
    expect(wantedFile!.relPath.startsWith(`${FETCHED_FOLDER}/`)).toBe(true)
    expect(await exists(path.join(seeded.rootDir, wantedFile!.relPath))).toBe(true)
    expect(await db.select().from(mediaFiles).where(eq(mediaFiles.id, seeded.extraFileId))).toEqual([])
    expect(await exists(path.join(seeded.rootDir, seeded.extraRelPath))).toBe(false)
  })
})
