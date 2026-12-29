import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseBuffer } from 'music-metadata'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { createMockProvider, type MockProvider, tonePitch } from './index.js'

const shQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`
const pathExists = (target: string) => stat(target).then(() => true, () => false)
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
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
    Object.assign(mock.settings, { delayMs: 0, fail: false, wrongFile: false, priced: false })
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

  it.skipIf(process.platform === 'win32')('cancels in-flight tone synthesis on close, exits the subprocess, stops remaining album tracks, and removes partial temp dirs', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'squirmy-mock-cancel-'))
    const invocations: { pid: number; folder: string; outputPath: string }[] = []
    const held: ServerResponse[] = []
    let released = false
    let markStarted: ((entry: { pid: number; folder: string; outputPath: string }) => void) | undefined
    const firstStarted = new Promise<{ pid: number; folder: string; outputPath: string }>((resolve) => { markStarted = resolve })

    const barrier = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        if (req.url === '/started') {
          const entry = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { pid: number; folder: string; outputPath: string }
          invocations.push(entry)
          res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
          markStarted?.(entry)
          markStarted = undefined
          return
        }
        held.push(res)
      })
    })
    await new Promise<void>((resolve) => barrier.listen(0, '127.0.0.1', resolve))
    const barrierUrl = `http://127.0.0.1:${(barrier.address() as AddressInfo).port}`

    const scriptPath = path.join(workDir, 'fake-ffmpeg.mjs')
    const wrapperPath = path.join(workDir, 'fake-ffmpeg')
    await writeFile(scriptPath, `
import { writeFileSync } from 'node:fs'
import path from 'node:path'
const outputPath = process.argv.at(-1)
writeFileSync(outputPath, 'partial')
await fetch(${JSON.stringify(`${barrierUrl}/started`)}, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ pid: process.pid, folder: path.dirname(outputPath), outputPath }),
})
await fetch(${JSON.stringify(`${barrierUrl}/hold`)})
`, 'utf8')
    await writeFile(wrapperPath, `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(scriptPath)} "$@"\n`, 'utf8')
    await chmod(wrapperPath, 0o755)

    const cancelMock = createMockProvider({ secret: 'mock-cancel-secret', ffmpegPath: wrapperPath, onError: () => {} })
    const cancelBase = await cancelMock.listen()
    let cleaned = false
    const cleanup = async () => {
      if (cleaned) return
      cleaned = true
      released = true
      for (const res of held.splice(0)) {
        if (!res.writableEnded) res.writeHead(200).end()
      }
      barrier.closeAllConnections()
      await new Promise<void>((resolve) => barrier.close(() => resolve()))
      for (const entry of invocations) {
        try { process.kill(entry.pid, 'SIGKILL') } catch {}
      }
      await cancelMock.close()
      for (const entry of invocations) await rm(entry.folder, { recursive: true, force: true }).catch(() => {})
      await rm(workDir, { recursive: true, force: true })
    }
    onTestFinished(cleanup)

    try {
      const resolved = await (await fetch(`${cancelBase}/resolve`, {
        method: 'POST',
        headers: { authorization: 'Bearer mock-cancel-secret', 'content-type': 'application/json' },
        body: JSON.stringify({
          items: [{
            ref: '1',
            kind: 'album',
            album: {
              mbid: null, title: 'Sines', artist: 'Tone Generator', year: 2024, barcode: null,
              tracks: [1, 2, 3].map((position) => ({
                disc: 1, position, title: `Track ${position}`, durationMs: 2000, recordingMbid: null, isrcs: [],
              })),
            },
          }],
        }),
      })).json() as { items: { offers: { offerId: string }[] }[] }

      const jobId = '01937f0e-0000-7000-8000-000000000601'
      const acquired = await fetch(`${cancelBase}/acquire`, {
        method: 'POST',
        headers: { authorization: 'Bearer mock-cancel-secret', 'content-type': 'application/json' },
        body: JSON.stringify({
          jobId,
          offerId: resolved.items[0]!.offers[0]!.offerId,
          delivery: { uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token: 'token' },
        }),
      })
      expect(acquired.status).toBe(200)

      const first = await firstStarted
      expect(isProcessAlive(first.pid)).toBe(true)
      expect(await pathExists(first.folder)).toBe(true)
      expect(await pathExists(first.outputPath)).toBe(true)

      await cancelMock.close()
      expect(released).toBe(false)
      expect(isProcessAlive(first.pid)).toBe(false)
      expect(await pathExists(first.folder)).toBe(false)
      expect(invocations).toHaveLength(1)
    } finally {
      await cleanup()
    }
  })

  it.skipIf(process.platform === 'win32')('removes partial temp directories and reports failure when tone synthesis errors mid-album', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'squirmy-mock-error-'))
    const invocations: { pid: number; folder: string; outputPath: string }[] = []

    const barrier = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const entry = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { pid: number; folder: string; outputPath: string }
        invocations.push(entry)
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ index: invocations.length }))
      })
    })
    await new Promise<void>((resolve) => barrier.listen(0, '127.0.0.1', resolve))
    const barrierUrl = `http://127.0.0.1:${(barrier.address() as AddressInfo).port}`

    const scriptPath = path.join(workDir, 'fail-second-ffmpeg.mjs')
    const wrapperPath = path.join(workDir, 'fail-second-ffmpeg')
    await writeFile(scriptPath, `
import { writeFileSync } from 'node:fs'
import path from 'node:path'
const outputPath = process.argv.at(-1)
const response = await fetch(${JSON.stringify(`${barrierUrl}/started`)}, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ pid: process.pid, folder: path.dirname(outputPath), outputPath }),
})
const { index } = await response.json()
if (index === 1) {
  writeFileSync(outputPath, 'track-1')
  process.exit(0)
}
process.stderr.write('synthetic tone failure\\n')
process.exit(1)
`, 'utf8')
    await writeFile(wrapperPath, `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(scriptPath)} "$@"\n`, 'utf8')
    await chmod(wrapperPath, 0o755)

    const errorMock = createMockProvider({ secret: 'mock-error-secret', ffmpegPath: wrapperPath, onError: () => {} })
    const errorBase = await errorMock.listen()
    let cleaned = false
    const cleanup = async () => {
      if (cleaned) return
      cleaned = true
      barrier.closeAllConnections()
      await new Promise<void>((resolve) => barrier.close(() => resolve()))
      for (const entry of invocations) {
        try { process.kill(entry.pid, 'SIGKILL') } catch {}
      }
      await errorMock.close()
      for (const entry of invocations) await rm(entry.folder, { recursive: true, force: true }).catch(() => {})
      await rm(workDir, { recursive: true, force: true })
    }
    onTestFinished(cleanup)

    try {
      const resolved = await (await fetch(`${errorBase}/resolve`, {
        method: 'POST',
        headers: { authorization: 'Bearer mock-error-secret', 'content-type': 'application/json' },
        body: JSON.stringify({
          items: [{
            ref: '1',
            kind: 'album',
            album: {
              mbid: null, title: 'Broken', artist: 'Tone Generator', year: 2024, barcode: null,
              tracks: [1, 2].map((position) => ({
                disc: 1, position, title: `Track ${position}`, durationMs: 2000, recordingMbid: null, isrcs: [],
              })),
            },
          }],
        }),
      })).json() as { items: { offers: { offerId: string }[] }[] }

      const jobId = '01937f0e-0000-7000-8000-000000000602'
      await fetch(`${errorBase}/acquire`, {
        method: 'POST',
        headers: { authorization: 'Bearer mock-error-secret', 'content-type': 'application/json' },
        body: JSON.stringify({
          jobId,
          offerId: resolved.items[0]!.offers[0]!.offerId,
          delivery: { uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token: 'token' },
        }),
      })
      await errorMock.jobs.get(jobId)!.done
      const job = errorMock.jobs.get(jobId)!
      expect(invocations).toHaveLength(2)
      expect(job.status).toBe('failed')
      expect(job.error).toContain('synthetic tone failure')
      expect(completions.at(-1)).toEqual({ status: 'failed', error: expect.stringContaining('synthetic tone failure') })
      expect(await pathExists(invocations[0]!.folder)).toBe(false)
      for (const entry of invocations) expect(isProcessAlive(entry.pid)).toBe(false)
    } finally {
      await cleanup()
    }
  })

  it('reports failure cleanly when ffmpeg cannot be spawned', async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), 'squirmy-mock-missing-'))
    const missingMock = createMockProvider({
      secret: 'mock-missing-secret',
      ffmpegPath: path.join(workDir, 'missing-ffmpeg'),
      onError: () => {},
    })
    const missingBase = await missingMock.listen()
    onTestFinished(async () => {
      await missingMock.close()
      await rm(workDir, { recursive: true, force: true })
    })

    const resolved = await (await fetch(`${missingBase}/resolve`, {
      method: 'POST',
      headers: { authorization: 'Bearer mock-missing-secret', 'content-type': 'application/json' },
      body: JSON.stringify({ items: [{ ref: '1', kind: 'recording', recording }] }),
    })).json() as { items: { offers: { offerId: string }[] }[] }
    const jobId = '01937f0e-0000-7000-8000-000000000603'
    await fetch(`${missingBase}/acquire`, {
      method: 'POST',
      headers: { authorization: 'Bearer mock-missing-secret', 'content-type': 'application/json' },
      body: JSON.stringify({
        jobId,
        offerId: resolved.items[0]!.offers[0]!.offerId,
        delivery: { uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token: 'token' },
      }),
    })
    await missingMock.jobs.get(jobId)!.done
    expect(missingMock.jobs.get(jobId)?.status).toBe('failed')
    expect(completions.at(-1)).toEqual({ status: 'failed', error: expect.any(String) })
  })
})
