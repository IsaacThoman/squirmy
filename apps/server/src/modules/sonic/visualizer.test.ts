import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTimelineSample, VisualizerEnvelope } from '@squirmy/client-core'
import { VISUALIZER_ENVELOPE_HEADER_BYTES, VISUALIZER_ENVELOPE_HOP_MS } from '@squirmy/contracts'
import { and, eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { mediaFiles } from '../../database/schema.js'
import { drainJobs, jobs, startJobs, stopJobs } from '../../jobs/index.js'
import { signIn } from '../../test/api.js'
import { chords, makeBeatTrack } from '../../test/audio.js'
import { useTestDatabase } from '../../test/database.js'
import { libraryModule } from '../library/index.js'
import { stopProgress } from '../library/progress.js'
import { insertRoot } from '../library/roots.js'
import { scanRoot } from '../library/scan.js'
import { sonicModule } from './index.js'

describe('visualizer envelope endpoint', () => {
  useTestDatabase()
  let library = ''
  let rootId = ''
  let app: FastifyInstance
  let headers: Record<string, string>
  const relPath = 'Vis Lab/Signals/01 Pulse.flac'

  beforeAll(async () => {
    library = await mkdtemp(path.join(tmpdir(), 'squirmy-vis-'))
    await makeBeatTrack(library, {
      path: relPath,
      bpm: 120,
      chords: chords.cMajor,
      durationSec: 4,
      tags: { artist: 'Vis Lab', album: 'Signals', title: 'Pulse', track: 1 },
    })
    await libraryModule.jobs!(jobs)
    await sonicModule.jobs!(jobs)
    await startJobs({ work: true })
    rootId = (await insertRoot({ path: library, name: 'Vis', mode: 'read_only', watch: false })).id
    await scanRoot({ rootId })
    await drainJobs({ timeoutMs: 60_000 })
    app = await buildApp()
    headers = (await signIn()).headers
  }, 60_000)

  afterAll(async () => {
    await app?.close()
    await stopJobs()
    stopProgress()
    if (library) await rm(library, { recursive: true, force: true })
  })

  it('streams a valid 50 Hz SVIS v1 envelope on first play and serves the mastered cache with ETag', async () => {
    const [file] = await db.select().from(mediaFiles).where(and(eq(mediaFiles.rootId, rootId), eq(mediaFiles.relPath, relPath)))
    expect(file?.recordingId).toBeTruthy()
    const url = `/api/v1/tracks/${file!.recordingId}/visualizer?fileId=${file!.id}`

    // Unauthenticated request is refused.
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401)

    // Cold request streams progressively.
    const first = await app.inject({ method: 'GET', url, headers })
    expect(first.statusCode).toBe(200)
    expect(first.headers['content-type']).toBe('application/octet-stream')
    const raw = first.rawPayload
    expect(raw.byteLength).toBeGreaterThan(VISUALIZER_ENVELOPE_HEADER_BYTES + 40 * 100)

    const env = new VisualizerEnvelope()
    expect(env.append(new Uint8Array(raw))).toBe(true)
    env.markComplete()
    expect(env.hopMs).toBe(VISUALIZER_ENVELOPE_HOP_MS)
    // 4 second track at 50 Hz -> ~200 frames.
    expect(env.frameCount).toBeGreaterThanOrEqual(180)
    expect(env.frameCount).toBeLessThanOrEqual(220)

    const sample = createTimelineSample()
    expect(env.sampleAt(1000, sample)).toBe(true)
    expect(Math.max(sample.sub, sample.bass, sample.mid, sample.high)).toBeGreaterThan(0.2)

    // Wait briefly for atomic disk cache write, then verify cache hit + 304 revalidation.
    let cached = await app.inject({ method: 'GET', url, headers })
    for (let attempt = 0; attempt < 20 && !cached.headers.etag; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 25))
      cached = await app.inject({ method: 'GET', url, headers })
    }
    expect(cached.statusCode).toBe(200)
    expect(cached.headers.etag).toMatch(/^"vis-/)
    expect(cached.headers['cache-control']).toContain('max-age=86400')

    const revalidated = await app.inject({
      method: 'GET',
      url,
      headers: { ...headers, 'if-none-match': String(cached.headers.etag) },
    })
    expect(revalidated.statusCode).toBe(304)
  })
})
