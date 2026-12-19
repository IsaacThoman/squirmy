import { execFile, spawn } from 'node:child_process'
import { access, chmod, mkdir, mkdtemp, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { ProviderHoldingsResponse, type ProviderRecordingQuery } from '@squirmy/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { artworkId, ColdIndex } from './catalog.js'
import { createColdStorage, readManifest, type ColdStorageProvider } from './index.js'

const run = promisify(execFile)
let pitch = 300

/** A short, near-silent tagged tone, like the server's test fixtures. */
async function tone(root: string, file: string, seconds: number, tags: Record<string, string | number>) {
  const output = path.join(root, file)
  await mkdir(path.dirname(output), { recursive: true })
  const args = ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${pitch += 20}:duration=${seconds}:sample_rate=44100`, '-af', 'volume=-50dB', '-ac', '2']
  args.push(...(file.endsWith('.mp3') ? ['-c:a', 'libmp3lame', '-b:a', '128k', '-id3v2_version', '3'] : ['-c:a', 'flac']))
  for (const [key, value] of Object.entries(tags)) args.push('-metadata', `${key}=${value}`)
  await run(process.env.FFMPEG_PATH ?? 'ffmpeg', [...args, output])
}

const query = (input: Partial<ProviderRecordingQuery>): ProviderRecordingQuery => ({ mbid: null, isrcs: [], title: '', artist: '', durationMs: null, album: null, ...input })
const recordingMbid = '5b11f4ce-a62d-471e-81fc-a69a8278c7da'
const groupMbid = '0f2c2b1a-0000-4000-8000-000000000001'

type Received = { url: string; authorization: string | undefined; body: string }

describe('cold storage', () => {
  let folder = ''
  let provider: ColdStorageProvider
  let base = ''
  let sink: Server
  let sinkUrl = ''
  const received: Received[] = []

  beforeAll(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'squirmy-cold-'))
    await tone(folder, 'Calm Waters/Still/01 Dawn.flac', 4, {
      title: 'Dawn', artist: 'Calm Waters', album_artist: 'Calm Waters', album: 'Still', track: '1/2', MUSICBRAINZ_TRACKID: recordingMbid, MUSICBRAINZ_RELEASEGROUPID: groupMbid,
    })
    await tone(folder, 'Calm Waters/Still/02 Dusk.flac', 5, { title: 'Dusk', artist: 'Calm Waters', album_artist: 'Calm Waters', album: 'Still', track: '2/2', ISRC: 'QZAAA2400001', MUSICBRAINZ_RELEASEGROUPID: groupMbid })
    await tone(folder, 'Mixed/Cafe.mp3', 6, { title: 'Café Noir', artist: 'Calm Waters feat. Guest', album: 'Mixed Bag' })
    await tone(folder, 'Mixed/Twice A.flac', 3, { title: 'Twice', artist: 'Echo', album: 'First' })
    await tone(folder, 'Mixed/Twice B.flac', 9, { title: 'Twice', artist: 'Echo', album: 'Second' })
    provider = createColdStorage({ folder, secret: 'cold-secret' })
    await provider.index.scan()
    base = await provider.listen()

    sink = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        received.push({ url: request.url ?? '', authorization: request.headers.authorization, body: Buffer.concat(chunks).toString('latin1') })
        // Uploads take a moment, so a repeated acquire lands while a delivery is under way.
        setTimeout(() => {
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end('{"files":[]}')
        }, request.url === '/files' ? 200 : 0)
      })
    })
    await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', resolve))
    sinkUrl = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`
  }, 60_000)

  afterAll(async () => {
    await provider.close()
    sink.closeAllConnections()
    await new Promise((resolve) => sink.close(resolve))
    await rm(folder, { recursive: true, force: true })
  })

  const call = (route: string, body?: unknown, secret = 'cold-secret') => fetch(`${base}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  it('indexes the tags of every audio file', () => {
    const dawn = provider.index.all().find((file) => file.title === 'Dawn')
    expect(dawn).toMatchObject({ artist: 'Calm Waters', album: 'Still', recordingMbid, releaseGroupMbid: groupMbid, track: 1, format: 'flac', lossless: true, relPath: 'Calm Waters/Still/01 Dawn.flac' })
    expect(dawn!.durationMs).toBeGreaterThan(3900)
    expect(provider.index.all()).toHaveLength(5)
  })

  it('matches by MusicBrainz id first, then ISRC, then artist, title and length', () => {
    const index = provider.index
    // The id wins even when nothing else agrees.
    expect(index.matchRecording(query({ mbid: recordingMbid.toUpperCase(), title: 'Something Else', artist: 'Nobody', durationMs: 1000 }))?.title).toBe('Dawn')
    expect(index.matchRecording(query({ isrcs: ['qzaaa2400001'], title: 'Renamed', artist: 'Nobody' }))?.title).toBe('Dusk')
    expect(index.matchRecording(query({ title: 'dusk', artist: 'CALM WATERS', durationMs: 7_000 }))?.title).toBe('Dusk')
    expect(index.matchRecording(query({ title: 'Dusk', artist: 'Calm Waters', durationMs: 8_100 }))).toBeNull()
    // Accents and punctuation do not matter, and a featured credit matches its main artist.
    expect(index.matchRecording(query({ title: 'Cafe Noir!', artist: 'Calm Waters', durationMs: 6_000 }))?.relPath).toBe('Mixed/Cafe.mp3')
    // Edition suffixes are not part of the title; other suffixes are.
    expect(index.matchRecording(query({ title: 'Dusk (Remastered 2009)', artist: 'Calm Waters', durationMs: 5_000 }))?.title).toBe('Dusk')
    expect(index.matchRecording(query({ title: 'Dusk (Live)', artist: 'Calm Waters', durationMs: 5_000 }))).toBeNull()
    // An unknown id falls through to the next rules.
    expect(index.matchRecording(query({ mbid: '00000000-0000-4000-8000-000000000000', title: 'Dusk', artist: 'Calm Waters', durationMs: 5_000 }))?.title).toBe('Dusk')
  })

  it('picks the closest length, and without one needs the album or a single candidate', () => {
    const index = provider.index
    expect(index.matchRecording(query({ title: 'Twice', artist: 'Echo', durationMs: 8_000 }))?.album).toBe('Second')
    expect(index.matchRecording(query({ title: 'Twice', artist: 'Echo' }))).toBeNull()
    expect(index.matchRecording(query({ title: 'Twice', artist: 'Echo', album: { title: 'First', mbid: null, year: null, disc: null, position: null } }))?.album).toBe('First')
    expect(index.matchRecording(query({ title: 'Cafe Noir', artist: 'Calm Waters' }))?.relPath).toBe('Mixed/Cafe.mp3')
  })

  it('matches albums by release group, then by artist and title', () => {
    const tracks: [] = []
    expect(provider.index.matchAlbum({ mbid: groupMbid, title: 'x', artist: 'y', year: null, barcode: null, tracks }).map((file) => file.title)).toEqual(['Dawn', 'Dusk'])
    expect(provider.index.matchAlbum({ mbid: null, title: 'STILL (Deluxe Edition)', artist: 'Calm Waters', year: null, barcode: null, tracks }).map((file) => file.title)).toEqual(['Dawn', 'Dusk'])
    expect(provider.index.matchAlbum({ mbid: null, title: 'Unknown', artist: 'Calm Waters', year: null, barcode: null, tracks })).toEqual([])
  })

  it('rescans only what changed', async () => {
    await tone(folder, 'Later/New.flac', 2, { title: 'New Arrival', artist: 'Echo' })
    await tone(folder, 'Mixed/Twice A.flac', 4, { title: 'Retagged', artist: 'Echo', album: 'Replacements' })
    await unlink(path.join(folder, 'Mixed/Twice B.flac'))
    expect(await provider.index.scan()).toEqual({ files: 5, read: 2 })
    expect(provider.index.all().map((file) => file.title).sort()).toEqual(['Café Noir', 'Dawn', 'Dusk', 'New Arrival', 'Retagged'])
    expect(provider.index.matchRecording(query({ title: 'Twice', artist: 'Echo' }))).toBeNull()
    expect(provider.index.matchRecording(query({ title: 'New Arrival', artist: 'Echo' }))?.relPath).toBe('Later/New.flac')
    expect(provider.index.matchRecording(query({ title: 'Retagged', artist: 'Echo' }))?.relPath).toBe('Mixed/Twice A.flac')
    const album = { mbid: null, title: 'Replacements', artist: 'Echo', year: null, barcode: null, tracks: [] }
    expect(provider.index.matchAlbum(album).map((file) => file.title)).toEqual(['Retagged'])
    expect(provider.index.matchAlbum({ ...album, title: 'First' })).toEqual([])
    expect(provider.index.matchAlbum({ ...album, title: 'Second' })).toEqual([])
  })

  it('speaks the protocol: secret, capabilities, resolve and acquire with delivery', async () => {
    expect((await call('/capabilities', undefined, 'wrong-secret')).status).toBe(401)
    expect(await (await call('/capabilities')).json()).toEqual({
      protocol: 1, name: 'Cold storage', coverage: 'must_resolve', kinds: ['recording', 'album'], formats: ['flac', 'mp3'], maxConcurrent: 2,
      holdings: { revision: expect.any(String) },
    })
    expect((await call('/resolve', { items: [] })).status).toBe(400)

    const resolved = await (await call('/resolve', {
      items: [
        { ref: 'a', kind: 'recording', recording: query({ title: 'Dawn', artist: 'Calm Waters', durationMs: 4000 }) },
        { ref: 'b', kind: 'recording', recording: query({ title: 'Not Here', artist: 'Nobody', durationMs: 4000 }) },
        { ref: 'c', kind: 'album', album: { mbid: groupMbid, title: 'Still', artist: 'Calm Waters', year: null, barcode: null, tracks: [] } },
      ],
    })).json() as { items: { ref: string; offers: { offerId: string; lossless: boolean; format: string }[] }[] }
    expect(resolved.items.map((item) => [item.ref, item.offers.length])).toEqual([['a', 1], ['b', 0], ['c', 1]])
    expect(resolved.items[0]!.offers[0]).toMatchObject({ format: 'flac', lossless: true })

    const delivery = (token: string) => ({ uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token })
    const jobId = '01937f0e-0000-7000-8000-000000000001'
    const album = { jobId, offerId: resolved.items[2]!.offers[0]!.offerId, delivery: delivery('first-token') }
    expect(await (await call('/acquire', album)).json()).toEqual({ accepted: true, providerJobId: jobId })
    // The same job again, with a fresh token: no second delivery, and the new token is used.
    expect(await (await call('/acquire', { ...album, delivery: delivery('second-token') })).json()).toEqual({ accepted: true, providerJobId: jobId })
    await provider.jobs.get(jobId)!.done
    expect(await (await call(`/jobs/${jobId}`)).json()).toEqual({ status: 'completed', error: null })

    expect(received.map((request) => request.url)).toEqual(['/files', '/files', '/complete'])
    expect(received.at(-1)!.authorization).toBe('Bearer second-token')
    const uploads = received.slice(0, 2)
    const dawnUpload = uploads.find((request) => request.body.includes('Still/01 Dawn.flac'))
    const duskUpload = uploads.find((request) => request.body.includes('Still/02 Dusk.flac'))
    expect(dawnUpload?.body).toContain('filename="01 Dawn.flac"')
    expect(dawnUpload?.body).toContain('fLaC')
    expect(duskUpload?.body).toContain('filename="02 Dusk.flac"')
    expect(received[2]!.body).toBe('{"status":"completed"}')

    received.length = 0
    const missing = '01937f0e-0000-7000-8000-000000000002'
    await call('/acquire', { jobId: missing, offerId: 'file:gone', delivery: delivery('third-token') })
    await provider.jobs.get(missing)!.done
    expect(received).toMatchObject([{ url: '/complete', body: '{"status":"failed","error":"That file is no longer in cold storage"}' }])
    expect((await call('/jobs/unknown')).status).toBe(404)
  })

  it('declares no settings when it was given its folder', async () => {
    const capabilities = await (await call('/capabilities')).json() as Record<string, unknown>
    expect(capabilities).toMatchObject({ name: 'Cold storage' })
    expect(capabilities).not.toHaveProperty('settings')
    expect((await fetch(`${base}/settings`, { method: 'PUT', headers: { authorization: 'Bearer cold-secret' }, body: JSON.stringify({ values: { folder } }) })).status).toBe(404)
  })

  describe('without a folder, as the desktop app runs it', () => {
    let managed: ColdStorageProvider
    let url = ''
    let other = ''
    const send = (method: string, route: string, body?: unknown) => fetch(`${url}${route}`, {
      method, headers: { authorization: 'Bearer managed-secret' }, body: body === undefined ? undefined : JSON.stringify(body),
    })
    const dusk = { items: [{ ref: 'a', kind: 'recording', recording: query({ isrcs: ['QZAAA2400001'], title: 'Dusk', artist: 'Calm Waters' }) }] }
    const offers = async () => ((await (await send('POST', '/resolve', dusk)).json()) as { items: { offers: unknown[] }[] }).items[0]!.offers

    beforeAll(async () => {
      managed = createColdStorage({ secret: 'managed-secret', log: () => {} })
      url = await managed.listen()
      other = await mkdtemp(path.join(tmpdir(), 'squirmy-cold-other-'))
      await tone(other, 'Elsewhere.flac', 2, { title: 'Elsewhere', artist: 'Far Away' })
    }, 60_000)
    afterAll(async () => {
      await managed.close()
      await rm(other, { recursive: true, force: true })
    })

    it('declares the settings of adapter.json and starts not configured', async () => {
      const manifest = readManifest()
      expect(manifest).toMatchObject({ id: 'cold-storage', entry: 'dist/main.js' })
      expect(manifest.settings.map((field) => [field.key, field.type, field.required])).toEqual([['folder', 'folder', true], ['rescanMinutes', 'number', false]])
      expect(await (await send('GET', '/capabilities')).json()).toMatchObject({
        name: manifest.name, coverage: 'must_resolve', formats: [], settings: { configured: false, fields: manifest.settings },
      })
      expect((await send('POST', '/resolve', dusk)).status).toBe(503)
      expect(() => managed.index).toThrow()
    })

    it('rejects a folder that is missing, is a file, or is not a full path, against the folder field', async () => {
      for (const [value, message] of [
        [path.join(folder, 'nowhere'), 'This folder does not exist'],
        [path.join(folder, 'Mixed/Cafe.mp3'), 'This is a file, not a folder'],
        ['music', 'Enter the full path of the folder'],
      ] as const) {
        const response = await send('PUT', '/settings', { values: { folder: value } })
        expect(response.status).toBe(422)
        expect(((await response.json()) as { fields: Record<string, string> }).fields).toEqual({ folder: message })
      }
      expect((await send('PUT', '/settings', { values: { folder, rescanMinutes: -1 } })).status).toBe(422)
      expect(managed.configured).toBe(false)
    })

    it('scans the folder when the settings are saved, and scans another folder when it changes', async () => {
      expect(await (await send('PUT', '/settings', { values: { folder } })).json()).toEqual({ configured: true })
      expect(managed.index.all()).toHaveLength(5)
      expect(await (await send('GET', '/capabilities')).json()).toMatchObject({ formats: ['flac', 'mp3'], settings: { configured: true } })
      expect(await offers()).toHaveLength(1)

      expect((await send('PUT', '/settings', { values: { folder: other, rescanMinutes: 0 } })).status).toBe(200)
      expect(managed.index.all().map((file) => file.title)).toEqual(['Elsewhere'])
      expect(await offers()).toEqual([])

      // A rejected save keeps the folder in use.
      expect((await send('PUT', '/settings', { values: { folder: path.join(other, 'nowhere') } })).status).toBe(422)
      expect(managed.index.root).toBe(other)
    })

    it('answers busy, not "nothing", while a large folder is still being read', async () => {
      const slow = createColdStorage({ secret: 'managed-secret', log: () => {}, scanWaitMs: 0 })
      const slowUrl = await slow.listen()
      try {
        const headers = { authorization: 'Bearer managed-secret' }
        expect((await fetch(`${slowUrl}/settings`, { method: 'PUT', headers, body: JSON.stringify({ values: { folder } }) })).status).toBe(200)
        const early = await fetch(`${slowUrl}/resolve`, { method: 'POST', headers, body: JSON.stringify(dusk) })
        expect(early.status).toBe(429)
        await slow.index.scan()
        await new Promise((resolve) => setImmediate(resolve))
        expect((await fetch(`${slowUrl}/resolve`, { method: 'POST', headers, body: JSON.stringify(dusk) })).status).toBe(200)
      } finally {
        await slow.close()
      }
    })
  })

  it('runs under the desktop app: secret from the environment, no folder, and a clean exit when stdin closes', async () => {
    const main = fileURLToPath(new URL('../dist/main.js', import.meta.url))
    await access(main)
    const port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const { port } = probe.address() as AddressInfo
        probe.close(() => resolve(port))
      })
    })
    const child = spawn(process.execPath, [main], {
      // COLD_STORAGE_DIR is set to show that a managed adapter ignores it.
      env: { PATH: process.env.PATH, PORT: String(port), HOST: '127.0.0.1', SQUIRMY_ADAPTER_SECRET: 'managed-process-secret', SQUIRMY_ADAPTER_MANAGED: '1', NODE_ENV: 'production', COLD_STORAGE_DIR: folder },
      stdio: ['pipe', 'ignore', 'inherit'],
    })
    const exited = new Promise<number | null>((resolve) => child.once('exit', resolve))
    try {
      let capabilities: { settings?: { configured: boolean } } | undefined
      for (let attempt = 0; attempt < 100 && !capabilities; attempt += 1) {
        const response = await fetch(`http://127.0.0.1:${port}/capabilities`, { headers: { authorization: 'Bearer managed-process-secret' } }).catch(() => null)
        if (response?.ok) capabilities = await response.json() as typeof capabilities
        else await new Promise((resolve) => setTimeout(resolve, 100))
      }
      expect(capabilities?.settings?.configured).toBe(false)
      child.stdin.end()
      expect(await exited).toBe(0)
    } finally {
      child.kill('SIGKILL')
    }
  }, 30_000)
})

describe('cold storage holdings', () => {
  const secret = 'cold-holdings-secret'
  let folder = ''
  let provider: ColdStorageProvider
  let base = ''
  const releaseMbid = '1c9d3f52-0000-4000-8000-00000000000a'

  const call = (route: string, body?: unknown) => fetch(`${base}${route}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${secret}` }, body: body === undefined ? undefined : JSON.stringify(body),
  })
  const list = async (body: Record<string, unknown> = {}) => {
    const response = await call('/holdings', body)
    expect(response.status, await response.clone().text()).toBe(200)
    return ProviderHoldingsResponse.parse(await response.json())
  }
  const revision = async () => ((await (await call('/capabilities')).json()) as { holdings: { revision: string } }).holdings.revision

  beforeAll(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'squirmy-cold-holdings-'))
    await tone(folder, 'Low Tide/Shore/01 Foam.flac', 3, {
      title: 'Foam', artist: 'Low Tide', album_artist: 'Low Tide', album: 'Shore', track: '1/2', disc: '1/1', date: '2019-05-03', genre: 'Ambient',
      ISRC: 'QZAAA2400002', MUSICBRAINZ_TRACKID: recordingMbid, MUSICBRAINZ_ALBUMID: releaseMbid, MUSICBRAINZ_RELEASEGROUPID: groupMbid,
    })
    await tone(folder, 'Low Tide/Shore/02 Kelp.flac', 4, { title: 'Kelp', artist: 'Low Tide', album_artist: 'Low Tide', album: 'Shore', track: '2/2' })
    await tone(folder, 'Loose/untagged.mp3', 2, {})
    await run(process.env.FFMPEG_PATH ?? 'ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=teal:s=16x16', '-frames:v', '1', path.join(folder, 'Low Tide/Shore/cover.png')])
    provider = createColdStorage({ folder, secret })
    await provider.index.scan()
    base = await provider.listen()
  }, 60_000)

  afterAll(async () => {
    await provider.close()
    await rm(folder, { recursive: true, force: true })
  })

  it('lists every file with its own tags, an offer that fetches it and a cover for its folder', async () => {
    const all = await list()
    expect(all).toMatchObject({ full: true, next: null, removed: [] })
    expect(all.checkpoint).toBe(await revision())
    const byPath = new Map(all.items.map((item) => [item.path, item]))
    expect([...byPath.keys()].sort()).toEqual(['Loose/untagged.mp3', 'Low Tide/Shore/01 Foam.flac', 'Low Tide/Shore/02 Kelp.flac'])

    const foam = byPath.get('Low Tide/Shore/01 Foam.flac')!
    expect(foam).toMatchObject({
      offerId: `file:${foam.id}`, format: 'flac', lossless: true, channels: 2, sampleRate: 44_100, bitrate: null,
      tags: {
        title: 'Foam', artist: 'Low Tide', albumArtist: 'Low Tide', album: 'Shore', track: 1, trackTotal: 2, disc: 1, date: '2019-05-03', year: 2019, genres: ['Ambient'],
        isrcs: ['QZAAA2400002'], mbRecordingId: recordingMbid, mbReleaseId: releaseMbid, mbReleaseGroupId: groupMbid,
      },
    })
    expect(Math.abs(foam.durationMs - 3000)).toBeLessThan(200)
    expect(foam.bytes).toBeGreaterThan(0)
    expect(Date.parse(foam.modifiedAt!)).toBeLessThanOrEqual(Date.now())
    // Tracks of one folder share a cover; a file without tags says nothing it does not know.
    expect(byPath.get('Low Tide/Shore/02 Kelp.flac')!.artwork).toEqual(foam.artwork)
    expect(byPath.get('Loose/untagged.mp3')).toMatchObject({ format: 'mp3', lossless: false, tags: {} })
    expect(byPath.get('Loose/untagged.mp3')!.bitrate).toBeGreaterThan(0)

    // The offer is one `/acquire` takes: the same id `resolve` hands out for the file.
    const resolved = await (await call('/resolve', { items: [{ ref: 'r', kind: 'recording', recording: query({ title: 'Foam', artist: 'Low Tide', durationMs: 3000 }) }] })).json() as { items: { offers: { offerId: string }[] }[] }
    expect(resolved.items[0]!.offers[0]!.offerId).toBe(foam.offerId)
  })

  it('pages the listing', async () => {
    const first = await list({ limit: 2 })
    expect(first.items).toHaveLength(2)
    const second = await list({ cursor: first.next, limit: 2 })
    expect(second).toMatchObject({ next: null, full: true })
    expect(new Set([...first.items, ...second.items].map((item) => item.path)).size).toBe(3)
  })

  it('serves the folder image, else the picture inside the first track', async () => {
    const all = await list()
    const shore = all.items.find((item) => item.path.endsWith('01 Foam.flac'))!
    const image = await call(`/holdings/artwork/${encodeURIComponent(shore.artwork!.id)}`)
    expect(image.status).toBe(200)
    expect(image.headers.get('content-type')).toBe('image/png')
    expect((await image.arrayBuffer()).byteLength).toBeGreaterThan(20)
    // No image file and nothing embedded: there is no cover to give.
    const loose = all.items.find((item) => item.path === 'Loose/untagged.mp3')!
    expect((await call(`/holdings/artwork/${encodeURIComponent(loose.artwork!.id)}`)).status).toBe(404)

    await mkdir(path.join(folder, 'Embedded'), { recursive: true })
    await run(process.env.FFMPEG_PATH ?? 'ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=512:duration=2:sample_rate=44100', '-i', path.join(folder, 'Low Tide/Shore/cover.png'),
      '-map', '0:a', '-map', '1:v', '-af', 'volume=-50dB', '-c:a', 'flac', '-c:v', 'copy', '-disposition:v', 'attached_pic', '-metadata', 'title=Inside', path.join(folder, 'Embedded/01 Inside.flac'),
    ])
    await provider.index.scan()
    const inside = (await list()).items.find((item) => item.path === 'Embedded/01 Inside.flac')!
    const embedded = await call(`/holdings/artwork/${encodeURIComponent(inside.artwork!.id)}`)
    expect(embedded.status).toBe(200)
    expect(embedded.headers.get('content-type')).toBe('image/png')
    await rm(path.join(folder, 'Embedded'), { recursive: true })
    await provider.index.scan()
  })

  it('says what changed since a checkpoint: a new file, a retagged one, a removed one and a moved one', async () => {
    const before = await list()
    const checkpoint = before.checkpoint!
    expect(await list({ since: checkpoint })).toMatchObject({ items: [], removed: [], full: false })
    const kelp = before.items.find((item) => item.path.endsWith('02 Kelp.flac'))!
    const loose = before.items.find((item) => item.path === 'Loose/untagged.mp3')!

    await tone(folder, 'Low Tide/Shore/03 Spray.flac', 2, { title: 'Spray', artist: 'Low Tide', album: 'Shore', track: '3' })
    await tone(folder, 'Low Tide/Shore/02 Kelp.flac', 5, { title: 'Kelp (Long)', artist: 'Low Tide', album_artist: 'Low Tide', album: 'Shore', track: '2/2' })
    await mkdir(path.join(folder, 'Sorted'), { recursive: true })
    await rename(path.join(folder, 'Loose/untagged.mp3'), path.join(folder, 'Sorted/untagged.mp3'))
    await unlink(path.join(folder, 'Low Tide/Shore/01 Foam.flac'))
    // Nothing is told until the folder is read again, and then the revision says so.
    expect(await revision()).toBe(checkpoint)
    await provider.index.scan()
    expect(await revision()).not.toBe(checkpoint)

    const delta = await list({ since: checkpoint })
    expect(delta.full).toBe(false)
    expect(delta.items.map((item) => item.path).sort()).toEqual(['Low Tide/Shore/02 Kelp.flac', 'Low Tide/Shore/03 Spray.flac', 'Sorted/untagged.mp3'])
    const foam = before.items.find((item) => item.path.endsWith('01 Foam.flac'))!
    expect([...delta.removed].sort()).toEqual([foam.id, loose.id].sort())
    // Replaced in place: the same item, a new version and other tags.
    const longer = delta.items.find((item) => item.path.endsWith('02 Kelp.flac'))!
    expect(longer.id).toBe(kelp.id)
    expect(longer.version).not.toBe(kelp.version)
    expect(longer.tags.title).toBe('Kelp (Long)')
    // Moved: another item, the same content.
    const moved = delta.items.find((item) => item.path === 'Sorted/untagged.mp3')!
    expect(moved.id).not.toBe(loose.id)
    expect(moved.contentId).toBe(loose.contentId)
    expect(await list({ since: delta.checkpoint })).toMatchObject({ items: [], removed: [], full: false })
  })

  it('keeps the files of a folder inside that cannot be read for now', async () => {
    const before = await list()
    const shore = path.join(folder, 'Low Tide/Shore')
    const held = before.items.filter((item) => item.path.startsWith('Low Tide/Shore/')).map((item) => item.id).sort()
    expect(held.length).toBeGreaterThan(0)
    await chmod(shore, 0o000)
    try {
      await provider.index.scan()
      expect(await revision()).toBe(before.checkpoint)
      expect(await list({ since: before.checkpoint })).toMatchObject({ items: [], removed: [] })
      expect(provider.index.all().filter((file) => file.relPath.startsWith('Low Tide/Shore/')).map((file) => file.id).sort()).toEqual(held)
    } finally {
      await chmod(shore, 0o755)
    }
  })

  it('keeps what it listed, and answers busy, while the folder is gone or comes up empty', async () => {
    const before = await list()
    expect(before.items.length).toBeGreaterThan(0)
    const away = `${folder}-away`
    await rename(folder, away)
    try {
      await provider.index.scan()
      const gone = await call('/holdings', {})
      expect(gone.status).toBe(429)
      expect(await revision()).toBe(before.checkpoint)
      // The mount point is there but the disk is not: an empty folder is not an emptied library.
      await mkdir(folder)
      await provider.index.scan()
      expect((await call('/holdings', {})).status).toBe(429)
      expect(await revision()).toBe(before.checkpoint)
      await rm(folder, { recursive: true })
    } finally {
      await rename(away, folder)
    }
    await provider.index.scan()
    const back = await list({ since: before.checkpoint })
    expect(back).toMatchObject({ full: false, removed: [] })
    expect((await list()).items.map((item) => item.id).sort()).toEqual(before.items.map((item) => item.id).sort())
  })
})

describe('ColdIndex lookups and concurrent scanning', () => {
  let root = ''

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'squirmy-cold-index-'))
    await tone(root, 'RootTrack.mp3', 2, { title: 'Root Track', artist: 'Solo' })
    await tone(root, 'Band/Album A/02 Second.flac', 3, { title: 'Second', artist: 'Band', album_artist: 'Band', album: 'Album A', disc: '1', track: '2' })
    await tone(root, 'Band/Album A/01 First.flac', 2, { title: 'First', artist: 'Band', album_artist: 'Band', album: 'Album A', disc: '1', track: '1' })
    await tone(root, 'Band/Album A/2-01 Encore.flac', 4, { title: 'Encore', artist: 'Band', album_artist: 'Band', album: 'Album A', disc: '2', track: '1' })
    await tone(root, 'Band/Album B/01 Drift.flac', 3, { title: 'Drift', artist: 'Band', album_artist: 'Band', album: 'Album B', track: '1' })
    await tone(root, 'Band/Album B/02 Glow.flac', 3, { title: 'Glow', artist: 'Band', album_artist: 'Band', album: 'Album B', track: '2' })
    await tone(root, 'Other/Set/01 Pulse.mp3', 2, { title: 'Pulse', artist: 'Other', album: 'Set', track: '1' })
    await tone(root, 'Other/Set/02 Wave.flac', 2, { title: 'Wave', artist: 'Other', album: 'Set', track: '2' })
    // Corrupt audio file should be skipped identically by serial and concurrent scans.
    await writeFile(path.join(root, 'Other/Set/03 Broken.flac'), 'not valid flac audio')
  }, 60_000)

  afterAll(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('precomputes artworkDir, inFolder and formats and keeps them in sync across rescans', async () => {
    const index = new ColdIndex(root)
    expect(index.formats).toEqual([])
    expect(index.inFolder('Band/Album A')).toEqual([])
    expect(index.artworkDir(artworkId('Band/Album A'))).toBeUndefined()

    await index.scan()
    expect(index.formats).toEqual(['flac', 'mp3'])
    // Cached references remain stable while nothing changes.
    expect(index.formats).toBe(index.formats)
    expect(index.inFolder('Band/Album A')).toBe(index.inFolder('Band/Album A'))
    expect(index.inFolder('Band/Album A').map((file) => file.title)).toEqual(['First', 'Second', 'Encore'])
    expect(index.inFolder('.').map((file) => file.title)).toEqual(['Root Track'])
    expect(index.inFolder('No/Such/Folder')).toEqual([])
    expect(index.artworkDir(artworkId('Band/Album A'))).toBe('Band/Album A')
    expect(index.artworkDir(artworkId('Band/Album B'))).toBe('Band/Album B')
    expect(index.artworkDir(artworkId('.'))).toBe('.')
    expect(index.artworkDir('folder:unknown')).toBeUndefined()

    // Removing the only mp3 files updates formats, inFolder and artworkDir.
    const removable = await mkdtemp(path.join(tmpdir(), 'squirmy-cold-cache-'))
    try {
      await tone(removable, 'Mix/01 Track.mp3', 2, { title: 'Track', artist: 'A' })
      await tone(removable, 'Keep/01 Stay.flac', 2, { title: 'Stay', artist: 'A' })
      const local = new ColdIndex(removable)
      await local.scan()
      expect(local.formats).toEqual(['flac', 'mp3'])
      expect(local.artworkDir(artworkId('Mix'))).toBe('Mix')
      expect(local.inFolder('Mix')).toHaveLength(1)

      await rm(path.join(removable, 'Mix'), { recursive: true })
      await local.scan()
      expect(local.formats).toEqual(['flac'])
      expect(local.artworkDir(artworkId('Mix'))).toBeUndefined()
      expect(local.inFolder('Mix')).toEqual([])
      expect(local.artworkDir(artworkId('Keep'))).toBe('Keep')
    } finally {
      await rm(removable, { recursive: true, force: true })
    }
  })

  it('produces identical deterministic results for concurrent and serial scans, reusing unchanged files', async () => {
    const serial = new ColdIndex(root, { concurrency: 1 })
    const concurrent = new ColdIndex(root, { concurrency: 8 })
    const [serialFirst, concurrentFirst] = await Promise.all([serial.scan(), concurrent.scan()])

    // 8 valid files indexed; 9 files read including the corrupt flac that returned null.
    expect(concurrentFirst).toEqual(serialFirst)
    expect(concurrentFirst).toEqual({ files: 8, read: 9 })
    expect(concurrent.all()).toEqual(serial.all())
    expect(concurrent.formats).toEqual(serial.formats)
    for (const dir of ['.', 'Band/Album A', 'Band/Album B', 'Other/Set']) {
      expect(concurrent.inFolder(dir)).toEqual(serial.inFolder(dir))
      expect(concurrent.artworkDir(artworkId(dir))).toBe(serial.artworkDir(artworkId(dir)))
    }
    const albumQuery = { mbid: null, title: 'Album A', artist: 'Band', year: null, barcode: null, tracks: [] }
    expect(concurrent.matchAlbum(albumQuery)).toEqual(serial.matchAlbum(albumQuery))
    expect(concurrent.matchRecording(query({ title: 'Encore', artist: 'Band', durationMs: 4000 }))).toEqual(
      serial.matchRecording(query({ title: 'Encore', artist: 'Band', durationMs: 4000 })),
    )

    // Unchanged files reuse cached entries; only the broken file (not cached) is attempted again.
    await unlink(path.join(root, 'Other/Set/03 Broken.flac'))
    const serialGen = serial.generation
    const concurrentGen = concurrent.generation
    expect(await serial.scan()).toEqual({ files: 8, read: 0 })
    expect(await concurrent.scan()).toEqual({ files: 8, read: 0 })
    expect(serial.generation).toBe(serialGen)
    expect(concurrent.generation).toBe(concurrentGen)

    // After adding, modifying, and removing files, both converge to the exact same state.
    await tone(root, 'Band/Album C/01 Fresh.flac', 2, { title: 'Fresh', artist: 'Band', album: 'Album C', track: '1' })
    await tone(root, 'Band/Album B/02 Glow.flac', 4, { title: 'Glow (Long)', artist: 'Band', album_artist: 'Band', album: 'Album B', track: '2' })
    await unlink(path.join(root, 'Other/Set/01 Pulse.mp3'))
    expect(await concurrent.scan()).toEqual({ files: 8, read: 2 })
    expect(await serial.scan()).toEqual({ files: 8, read: 2 })
    expect(concurrent.all()).toEqual(serial.all())
    expect(concurrent.formats).toEqual(serial.formats)
    expect(concurrent.inFolder('Band/Album C')).toEqual(serial.inFolder('Band/Album C'))
    expect(concurrent.artworkDir(artworkId('Band/Album C'))).toBe('Band/Album C')
  })
})
