import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseBuffer } from 'music-metadata'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { createMockProvider, type MockProvider, tonePitch } from './index.js'

const shQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Temporarily redirects `os.tmpdir()` into an isolated folder owned by the test. */
function scopeTmpDir(dir: string): () => void {
  const keys = ['TMPDIR', 'TMP', 'TEMP'] as const
  const previous = keys.map((key) => [key, process.env[key]] as const)
  for (const key of keys) process.env[key] = dir
  let restored = false
  return () => {
    if (restored) return
    restored = true
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

type Upload = { name: string; audio: Buffer }

/** Pulls the file parts out of a multipart body. */
function files(body: Buffer, contentType: string): Upload[] {
  const boundary = `--${/boundary=(.+)$/.exec(contentType)![1]}`
  const parts: Upload[] = []
  let start = body.indexOf(boundary)
  while (start >= 0) {
    const next = body.indexOf(boundary, start + boundary.length)
    if (next < 0) break
    const part = body.subarray(start + boundary.length + 2, next - 2)
    const split = part.indexOf('\r\n\r\n')
    const headers = part.subarray(0, split).toString()
    const name = /filename="([^"]+)"/.exec(headers)?.[1]
    if (name) parts.push({ name, audio: part.subarray(split + 4) })
    start = next
  }
  return parts
}

describe('mock provider', () => {
  let mock: MockProvider
  let base = ''
  let sink: Server
  let sinkUrl = ''
  let uploads: Upload[] = []
  let completions: unknown[] = []

  beforeAll(async () => {
    mock = createMockProvider({ secret: 'mock-test-secret', onError: () => {} })
    base = await mock.listen()
    sink = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        const body = Buffer.concat(chunks)
        if (request.url === '/files') uploads.push(...files(body, request.headers['content-type']!))
        else completions.push(JSON.parse(body.toString()))
        response.end('{}')
      })
    })
    await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', resolve))
    sinkUrl = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`
  })
  beforeEach(() => {
    uploads = []
    completions = []
    Object.assign(mock.settings, { beforeFetch: undefined, delayMs: 0, fail: false, wrongFile: false, priced: false })
  })
  afterAll(async () => {
    await mock.close()
    sink.closeAllConnections()
    await new Promise((resolve) => sink.close(resolve))
  })

  const post = async (route: string, body: unknown) => (await fetch(`${base}${route}`, {
    method: 'POST', headers: { authorization: 'Bearer mock-test-secret', 'content-type': 'application/json' }, body: JSON.stringify(body),
  })).json() as Promise<Record<string, unknown>>
  const recording = { mbid: '5b11f4ce-a62d-471e-81fc-a69a8278c7da', isrcs: ['QZAAA2400009'], title: 'Hum', artist: 'Tone Generator', durationMs: 2400, album: { title: 'Sines', mbid: null, year: 2024, disc: 1, position: 3 } }
  const offerFor = async () => {
    const resolved = await post('/resolve', { items: [{ ref: '1', kind: 'recording', recording }] }) as { items: { offers: { offerId: string; price?: unknown }[] }[] }
    return resolved.items[0]!.offers[0]!
  }
  let serial = 0
  const acquire = async (offerId: string) => {
    const jobId = `01937f0e-0000-7000-8000-${String(++serial).padStart(12, '0')}`
    await post('/acquire', { jobId, offerId, delivery: { uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token: 'token' } })
    await mock.jobs.get(jobId)!.done
    return mock.jobs.get(jobId)!
  }

  it('delivers a quiet tone of the requested length with the requested tags', async () => {
    const job = await acquire((await offerFor()).offerId)
    expect(job.status).toBe('completed')
    expect(uploads.map((upload) => upload.name)).toEqual(['03 Hum.flac'])
    const { common, format } = await parseBuffer(uploads[0]!.audio, { mimeType: 'audio/flac' })
    expect(common).toMatchObject({ title: 'Hum', artist: 'Tone Generator', album: 'Sines', year: 2024, musicbrainz_recordingid: recording.mbid, isrc: ['QZAAA2400009'] })
    expect(common.track.no).toBe(3)
    expect(format.duration).toBeCloseTo(2, 0)
    expect(completions).toEqual([{ status: 'completed' }])
  })

  it('gives each song a pitch of its own, so no two songs deliver the same audio', () => {
    expect(tonePitch('Tone Generator', 'Hum')).toBe(tonePitch('Tone Generator', 'Hum'))
    // Two songs of one test run that used to share 540 Hz, and so one audio hash.
    expect(tonePitch('Artist 13', 'Here 01a20d6f-49eb-758d-ac29-d6b6e2b4bdc5')).not.toBe(tonePitch('Artist 4', 'Far 7'))
    const pitches = Array.from({ length: 300 }, (_, index) => tonePitch('Artist', `Track ${index}`))
    expect(new Set(pitches).size).toBe(pitches.length)
    for (const pitch of pitches) expect(Number(pitch)).toBeGreaterThanOrEqual(200)
  })

  it('can deliver the wrong file, fail, or put a price on its offers', async () => {
    mock.settings.wrongFile = true
    await acquire((await offerFor()).offerId)
    const { common, format } = await parseBuffer(uploads[0]!.audio, { mimeType: 'audio/flac' })
    expect(common.title).toBe('Hum (Something Else)')
    expect(format.duration).toBeGreaterThan(60)

    mock.settings.wrongFile = false
    mock.settings.fail = true
    expect((await acquire((await offerFor()).offerId)).status).toBe('failed')
    expect(completions.at(-1)).toEqual({ status: 'failed', error: 'The mock provider was told to fail' })

    mock.settings.priced = true
    expect((await offerFor()).price).toEqual({ amount: '0.99', currency: 'USD' })
  })

  it('reports what it has for must_resolve coverage', async () => {
    mock.settings.has = (item) => item.kind === 'recording' && item.recording.title !== 'Hum'
    const resolved = await post('/resolve', { items: [{ ref: '1', kind: 'recording', recording }, { ref: '2', kind: 'recording', recording: { ...recording, title: 'Buzz' } }] }) as { items: { ref: string; offers: unknown[] }[] }
    expect(resolved.items.map((item) => item.offers.length)).toEqual([0, 1])
    mock.settings.has = () => true
  })

  /**
   * Isolated fixture with its own private temp root (scoped into `os.tmpdir()`) and optional
   * fake-ffmpeg Node child controlled through a localhost barrier server. Teardown only releases
   * the barrier, closes the provider, restores env, and removes the test-owned root directory.
   */
  async function startIsolatedMock(options: { ffmpegPath?: string; script?: (barrierUrl: string) => string } = {}) {
    const workDir = await mkdtemp(path.join(tmpdir(), 'squirmy-mock-test-'))
    const providerTmp = path.join(workDir, 'tmp')
    await mkdir(providerTmp)
    const restoreTmp = scopeTmpDir(providerTmp)

    const invocations: { pid: number }[] = []
    const held: ServerResponse[] = []
    let released = false
    let markStarted: ((entry: { pid: number }) => void) | undefined
    const firstStarted = new Promise<{ pid: number }>((resolve) => { markStarted = resolve })
    let barrier: Server | undefined
    let isolated: MockProvider | undefined

    let cleaned = false
    const cleanup = async () => {
      if (cleaned) return
      cleaned = true
      released = true
      for (const res of held.splice(0)) {
        if (!res.writableEnded) res.writeHead(200).end()
      }
      if (barrier) {
        barrier.closeAllConnections()
        await new Promise<void>((resolve) => barrier!.close(() => resolve()))
      }
      try {
        await isolated?.close()
      } finally {
        restoreTmp()
        await rm(workDir, { recursive: true, force: true })
      }
    }
    onTestFinished(cleanup)

    let ffmpegPath = options.ffmpegPath
    if (options.script) {
      barrier = createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          if (req.url === '/started') {
            const entry = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { pid: number }
            invocations.push(entry)
            res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ index: invocations.length }))
            markStarted?.(entry)
            markStarted = undefined
            return
          }
          held.push(res)
        })
      })
      await new Promise<void>((resolve) => barrier!.listen(0, '127.0.0.1', resolve))
      const barrierUrl = `http://127.0.0.1:${(barrier.address() as AddressInfo).port}`
      const scriptPath = path.join(workDir, 'fake-ffmpeg.mjs')
      const wrapperPath = path.join(workDir, 'fake-ffmpeg')
      await writeFile(scriptPath, options.script(barrierUrl), 'utf8')
      await writeFile(wrapperPath, `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(scriptPath)} "$@"\n`, 'utf8')
      await chmod(wrapperPath, 0o755)
      ffmpegPath = wrapperPath
    }

    const secret = 'mock-isolated-secret'
    isolated = createMockProvider({ secret, ...(ffmpegPath ? { ffmpegPath } : {}), onError: () => {} })
    const isolatedBase = await isolated.listen()

    const call = async (route: string, body: unknown) => {
      const response = await fetch(`${isolatedBase}${route}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      expect(response.status).toBe(200)
      return response.json() as Promise<Record<string, unknown>>
    }
    const acquireAlbum = async (jobId: string, trackCount: number) => {
      const resolved = await call('/resolve', {
        items: [{
          ref: '1',
          kind: 'album',
          album: {
            mbid: null, title: 'Sines', artist: 'Tone Generator', year: 2024, barcode: null,
            tracks: Array.from({ length: trackCount }, (_, i) => ({
              disc: 1, position: i + 1, title: `Track ${i + 1}`, durationMs: 2000, recordingMbid: null, isrcs: [],
            })),
          },
        }],
      }) as { items: { offers: { offerId: string }[] }[] }
      await call('/acquire', {
        jobId,
        offerId: resolved.items[0]!.offers[0]!.offerId,
        delivery: { uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token: 'token' },
      })
    }
    return {
      isolated, workDir, providerTmp, invocations, firstStarted, call, acquireAlbum, cleanup,
      get released() { return released },
    }
  }

  it('waits on beforeFetch until released without leaking held jobs on failure', async () => {
    let entered!: () => void
    let releaseGate!: () => void
    let abortGate!: (error: Error) => void
    const reached = new Promise<void>((resolve) => { entered = resolve })
    const gate = new Promise<void>((resolve, reject) => {
      releaseGate = resolve
      abortGate = reject
    })
    gate.catch(() => {})
    let jobId: string | undefined
    let released = false
    mock.settings.beforeFetch = async (_item, { signal }) => {
      entered()
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new Error('aborted'))
        if (signal.aborted) return onAbort()
        signal.addEventListener('abort', onAbort, { once: true })
        gate.then(
          () => {
            signal.removeEventListener('abort', onAbort)
            resolve()
          },
          (error) => {
            signal.removeEventListener('abort', onAbort)
            reject(error)
          },
        )
      })
    }
    try {
      const offer = await offerFor()
      jobId = `01937f0e-0000-7000-8000-${String(++serial).padStart(12, '0')}`
      await post('/acquire', { jobId, offerId: offer.offerId, delivery: { uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token: 'token' } })
      await reached
      expect(mock.jobs.get(jobId)?.status).toBe('running')
      expect(uploads).toEqual([])
      releaseGate()
      released = true
      await mock.jobs.get(jobId)!.done
      expect(mock.jobs.get(jobId)?.status).toBe('completed')
      expect(uploads).toHaveLength(1)
    } finally {
      mock.settings.beforeFetch = undefined
      if (!released) abortGate(new Error('beforeFetch test aborted on cleanup'))
      if (jobId) await mock.jobs.get(jobId)?.done
    }
  })

  it.skipIf(process.platform === 'win32')('stops before tone synthesis and temp creation when closed during a beforeFetch hook that resolves cleanly on abort', async () => {
    const fixture = await startIsolatedMock({
      script: (barrierUrl) => `
await fetch(${JSON.stringify(`${barrierUrl}/started`)}, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ pid: process.pid }),
})
process.exit(0)
`,
    })
    let entered!: () => void
    let abortObserved = false
    const reached = new Promise<void>((resolve) => { entered = resolve })
    fixture.isolated.settings.beforeFetch = (_item, { signal }) => new Promise<void>((resolve) => {
      entered()
      if (signal.aborted) {
        abortObserved = true
        resolve()
        return
      }
      signal.addEventListener('abort', () => {
        abortObserved = true
        resolve()
      }, { once: true })
    })
    try {
      const resolved = await fixture.call('/resolve', { items: [{ ref: '1', kind: 'recording', recording }] }) as { items: { offers: { offerId: string }[] }[] }
      const closeJobId = `01937f0e-0000-7000-8000-${String(++serial).padStart(12, '0')}`
      await fixture.call('/acquire', {
        jobId: closeJobId,
        offerId: resolved.items[0]!.offers[0]!.offerId,
        delivery: { uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token: 'token' },
      })
      await reached
      await fixture.isolated.close()
      expect(abortObserved).toBe(true)
      expect(fixture.isolated.jobs.get(closeJobId)?.status).toBe('failed')
      expect(fixture.invocations).toEqual([])
      expect(await readdir(fixture.providerTmp)).toEqual([])
      expect(uploads).toEqual([])
    } finally {
      await fixture.cleanup()
    }
  })

  it.skipIf(process.platform === 'win32')('cancels in-flight tone synthesis on close, exits the subprocess, stops remaining album tracks, and removes partial temp dirs', async () => {
    const fixture = await startIsolatedMock({
      script: (barrierUrl) => `
import { writeFileSync } from 'node:fs'
writeFileSync(process.argv.at(-1), 'partial')
await fetch(${JSON.stringify(`${barrierUrl}/started`)}, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ pid: process.pid }),
})
try { await fetch(${JSON.stringify(`${barrierUrl}/hold`)}) } catch {}
`,
    })
    try {
      await fixture.acquireAlbum('01937f0e-0000-7000-8000-000000000601', 3)
      const first = await fixture.firstStarted
      expect(isProcessAlive(first.pid)).toBe(true)
      expect(await readdir(fixture.providerTmp)).toHaveLength(1)

      await fixture.isolated.close()
      expect(fixture.released).toBe(false)
      expect(isProcessAlive(first.pid)).toBe(false)
      expect(await readdir(fixture.providerTmp)).toEqual([])
      expect(fixture.invocations).toHaveLength(1)
    } finally {
      await fixture.cleanup()
    }
  })

  it.skipIf(process.platform === 'win32')('removes partial temp directories and reports failure when tone synthesis errors mid-album', async () => {
    const fixture = await startIsolatedMock({
      script: (barrierUrl) => `
import { writeFileSync } from 'node:fs'
const response = await fetch(${JSON.stringify(`${barrierUrl}/started`)}, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ pid: process.pid }),
})
const { index } = await response.json()
if (index === 1) {
  writeFileSync(process.argv.at(-1), 'track-1')
  process.exit(0)
}
process.stderr.write('synthetic tone failure\\n')
process.exit(1)
`,
    })
    try {
      const jobId = '01937f0e-0000-7000-8000-000000000602'
      await fixture.acquireAlbum(jobId, 2)
      await fixture.isolated.jobs.get(jobId)!.done

      const job = fixture.isolated.jobs.get(jobId)!
      expect(fixture.invocations).toHaveLength(2)
      expect(job.status).toBe('failed')
      expect(job.error).toContain('synthetic tone failure')
      expect(completions.at(-1)).toEqual({ status: 'failed', error: expect.stringContaining('synthetic tone failure') })
      expect(await readdir(fixture.providerTmp)).toEqual([])
      for (const entry of fixture.invocations) expect(isProcessAlive(entry.pid)).toBe(false)
    } finally {
      await fixture.cleanup()
    }
  })

  it('reports failure cleanly and removes its temp dir when ffmpeg cannot be spawned', async () => {
    const fixture = await startIsolatedMock()
    try {
      fixture.isolated.settings.ffmpegPath = path.join(fixture.workDir, 'missing-ffmpeg')
      const resolved = await fixture.call('/resolve', { items: [{ ref: '1', kind: 'recording', recording }] }) as { items: { offers: { offerId: string }[] }[] }
      const jobId = '01937f0e-0000-7000-8000-000000000603'
      await fixture.call('/acquire', {
        jobId,
        offerId: resolved.items[0]!.offers[0]!.offerId,
        delivery: { uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token: 'token' },
      })
      await fixture.isolated.jobs.get(jobId)!.done
      expect(fixture.isolated.jobs.get(jobId)?.status).toBe('failed')
      expect(completions.at(-1)).toEqual({ status: 'failed', error: expect.any(String) })
      expect(await readdir(fixture.providerTmp)).toEqual([])
    } finally {
      await fixture.cleanup()
    }
  })
})
