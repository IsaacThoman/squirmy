import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { parseBuffer } from 'music-metadata'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createMockProvider, type MockProvider, tonePitch } from './index.js'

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

  it('waits on beforeFetch until released and aborts it on close', async () => {
    let entered!: () => void
    let release!: () => void
    const reached = new Promise<void>((resolve) => { entered = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    mock.settings.beforeFetch = async () => {
      entered()
      await gate
    }
    const offer = await offerFor()
    const jobId = `01937f0e-0000-7000-8000-${String(++serial).padStart(12, '0')}`
    await post('/acquire', { jobId, offerId: offer.offerId, delivery: { uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token: 'token' } })
    await reached
    expect(mock.jobs.get(jobId)?.status).toBe('running')
    expect(uploads).toEqual([])
    release()
    await mock.jobs.get(jobId)!.done
    expect(mock.jobs.get(jobId)?.status).toBe('completed')
    expect(uploads).toHaveLength(1)

    let aborted = false
    const closable = createMockProvider({
      secret: 'mock-close-secret',
      onError: () => {},
      beforeFetch: (_item, { signal }) => new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          aborted = true
          reject(signal.reason)
        }, { once: true })
      }),
    })
    const closableBase = await closable.listen()
    const closablePost = async (route: string, body: unknown) => (await fetch(`${closableBase}${route}`, {
      method: 'POST', headers: { authorization: 'Bearer mock-close-secret', 'content-type': 'application/json' }, body: JSON.stringify(body),
    })).json() as Promise<Record<string, unknown>>
    const resolved = await closablePost('/resolve', { items: [{ ref: '1', kind: 'recording', recording }] }) as { items: { offers: { offerId: string }[] }[] }
    const closeJobId = `01937f0e-0000-7000-8000-${String(++serial).padStart(12, '0')}`
    await closablePost('/acquire', { jobId: closeJobId, offerId: resolved.items[0]!.offers[0]!.offerId, delivery: { uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token: 'token' } })
    await closable.close()
    expect(aborted).toBe(true)
  })
})
