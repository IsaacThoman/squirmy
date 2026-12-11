import { fstatSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, stat, symlink } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Ok, PlaybackDescriptor, UserSettings } from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance, InjectOptions } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { fileMoves, mediaFiles, organizeBatches, recordings, releaseLoudness, sonicAnalyses, users } from '../../database/schema.js'
import { enqueue, startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { makeTone } from '../../test/audio.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createLibraryRoot } from '../../test/factories.js'
import { measureFile } from '../loudness/measure.js'
import { signStreamUrl } from './playback.js'

describe('streaming originals', () => {
  useTestDatabase()
  let app: FastifyInstance
  let root: string
  let rootId: string
  let admin: { authorization: string }
  let adminToken = ''
  let memberId = ''
  let member: { authorization: string }
  let flac: { recordingId: string; fileId: string; bytes: Buffer }
  let unowned: string
  let otherAlbum: Awaited<ReturnType<typeof createAlbum>>

  const call = (options: InjectOptions) => app.inject(options)

  beforeAll(async () => {
    await startJobs({ work: false })
    app = await buildApp()
    const setup = await call({ method: 'POST', url: '/api/v1/setup', payload: { username: 'root', password: 'root password' } })
    adminToken = setup.json().token
    admin = { authorization: `Bearer ${adminToken}` }
    const memberRow = await call({ method: 'POST', url: '/api/v1/admin/users', headers: admin, payload: { username: 'mira', password: 'mira password' } })
    memberId = memberRow.json().id
    const memberLogin = await call({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'mira', password: 'mira password' } })
    member = { authorization: `Bearer ${memberLogin.json().token}` }

    root = await mkdtemp(path.join(tmpdir(), 'squirmy-stream-'))
    rootId = (await createLibraryRoot({ path: root })).id
    const file = await makeTone(root, { path: 'Mira/Blue Hour/01 Night.flac', durationSec: 3, cover: true, tags: { title: 'Night Swimming', artist: 'Mira Vale' } })
    const album = await createAlbum({ owned: true, rootId, tracks: [{ title: 'Night Swimming' }, { title: 'Not On Disk' }] })
    const fileId = album.tracks[0]!.fileId!
    const bytes = await readFile(file)
    await db.update(mediaFiles).set({
      relPath: 'Mira/Blue Hour/01 Night.flac', tags: { title: 'Night Swimming', artist: 'Mira Välé' },
      size: bytes.length, durationMs: 3000, loudnessLufs: -21, truePeakDb: -6,
      decodedFrames: 132300, decodedRate: 44100, primingFrames: 0, paddingFrames: 0,
    })
      .where(eq(mediaFiles.id, fileId))
    await db.insert(releaseLoudness).values({ releaseId: album.releaseId, loudnessLufs: -20, truePeakDb: -3, fileCount: 1 })
    flac = { recordingId: album.tracks[0]!.recordingId, fileId, bytes }
    unowned = (await createAlbum({ tracks: [{ title: 'Gray' }] })).tracks[0]!.recordingId
    otherAlbum = album
  })
  afterAll(async () => {
    await app.close()
    await stopJobs()
    await rm(root, { recursive: true, force: true })
  })

  const descriptor = async (query = '') => {
    const response = await call({ url: `/api/v1/tracks/${flac.recordingId}/playback${query}`, headers: admin })
    expect(response.statusCode).toBe(200)
    return response.json()
  }

  it('describes playback with a signed URL', async () => {
    const body = await descriptor()
    expect(body).toMatchObject({
      trackId: flac.recordingId, fileId: flac.fileId, profile: 'original', transcoded: false, mime: 'audio/flac', codec: 'flac',
      lossless: true, bytes: flac.bytes.length, durationMs: 3000,
      normalization: { trackGainDb: 3, trackPeak: 0.501187, albumGainDb: 2, albumPeak: 0.707946 },
      gapless: { frames: 132300, sampleRate: 44100, primingFrames: 0 },
    })
    expect(body.url).toMatch(new RegExp(`^/api/v1/stream/${flac.fileId}\\?exp=\\d+&uid=[0-9a-f-]+&sig=[\\w-]+$`))
    const hours = (Date.parse(body.expiresAt) - Date.now()) / 3_600_000
    expect(hours).toBeGreaterThan(11.9)
    expect(hours).toBeLessThanOrEqual(12)

    const high = await descriptor('?quality=high')
    expect(high).toMatchObject({ profile: 'opus_192', transcoded: true, mime: 'audio/ogg', codec: 'opus', lossless: false, bitrate: 192_000, bytes: null, gapless: null })
    // The file is described whatever is delivered, and so is why it is a transcode.
    const file = { codec: 'flac', lossless: true, bytes: flac.bytes.length, channels: expect.any(Number), sampleRate: expect.any(Number) }
    expect(body).toMatchObject({ source: file, transcodeReason: null })
    expect(high).toMatchObject({ source: file, transcodeReason: 'quality' })
    expect(await descriptor('?codecs=mp3,aac')).toMatchObject({ profile: 'aac_256', source: file, transcodeReason: 'codec' })
    expect(high.url).toContain(`/stream/${flac.fileId}/opus_192?`)
    expect((await descriptor('?download=1')).url).toContain('&download=1')
    expect((await descriptor('?download=false')).url).not.toContain('download')

    expect((await call({ url: `/api/v1/tracks/${flac.recordingId}/playback` })).statusCode).toBe(401)
    const missing = await call({ url: `/api/v1/tracks/${unowned}/playback`, headers: admin })
    expect(missing.statusCode).toBe(404)
    expect(missing.json().error.code).toBe('not_available')
  })

  it('streams Atmos unchanged for capable clients and honors settings and version picks', async () => {
    const { albumId, releaseId, tracks } = await createAlbum({ owned: true, rootId, tracks: [{ title: 'Room Tone' }] })
    const { recordingId, fileId } = tracks[0]!
    const stereoPath = 'Room Tone/stereo.m4a'
    const atmosPath = 'Room Tone/atmos.m4a'
    const stereoBytes = await readFile(await makeTone(root, { path: stereoPath }))
    const atmosBytes = await readFile(await makeTone(root, { path: atmosPath, eac3: true, layout: '5.1(side)', sampleRate: 48_000 }))
    await db.update(mediaFiles).set({
      relPath: stereoPath, container: 'mp4', codec: 'aac', lossless: false, channels: 2,
      bitrate: 128_000, bitDepth: null, size: stereoBytes.length, durationMs: 2000,
    }).where(eq(mediaFiles.id, fileId!))
    const atmosId = newId()
    await db.insert(mediaFiles).values({
      id: atmosId, rootId, relPath: atmosPath, size: atmosBytes.length, mtime: new Date(), albumId, releaseId,
      recordingId, container: 'mp4', codec: 'ec-3', channels: 6, durationMs: 2000, bitrate: 192_000,
    })

    const playback = async (codecs?: string) => body(await call({
      url: `/api/v1/tracks/${recordingId}/playback?albumId=${albumId}${codecs ? `&containers=fmp4&engine=native&codecs=${codecs}` : ''}`,
      headers: member,
    }), PlaybackDescriptor)
    const settings = '/api/v1/me/settings'
    const native = 'eac3,aac,opus'
    // Default priority ranks Lossy ahead of Dolby Atmos (with dolbyAtmos: 'auto' because Atmos sits ahead of lossless).
    expect(body(await call({ url: settings, headers: member }), UserSettings).dolbyAtmos).toBe('auto')
    expect(await playback(native)).toMatchObject({ fileId, profile: 'original', codec: 'aac' })
    expect(await playback()).toMatchObject({ fileId, profile: 'original', codec: 'aac' })
    expect(await playback('aac,opus')).toMatchObject({ fileId, profile: 'original', codec: 'aac' })

    const patchAuto = await call({ method: 'PATCH', url: settings, headers: member, payload: { dolbyAtmos: 'auto' } })
    expect(body(patchAuto, UserSettings).dolbyAtmos).toBe('auto')
    expect(body(await call({ url: settings, headers: member }), UserSettings).dolbyAtmos).toBe('auto')
    const playable = await playback(native)
    expect(playable).toMatchObject({ fileId: atmosId, codec: 'eac3', profile: 'original', transcoded: false, mime: 'audio/mp4', source: { channels: 6 } })
    const streamed = await call({ url: playable.url })
    expect(streamed.statusCode).toBe(200)
    expect(streamed.rawPayload).toEqual(atmosBytes)
    expect(await playback('aac,opus')).toMatchObject({ fileId, profile: 'original', codec: 'aac' })

    const patchOff = await call({ method: 'PATCH', url: settings, headers: member, payload: { dolbyAtmos: 'off' } })
    expect(body(patchOff, UserSettings).dolbyAtmos).toBe('off')
    expect(await playback(native)).toMatchObject({ fileId, profile: 'original', codec: 'aac' })

    body(await call({ method: 'PUT', url: `/api/v1/me/versions/album/${albumId}`, headers: member, payload: { versionId: `${releaseId}:dolby_atmos` } }), Ok)
    expect(await playback(native)).toMatchObject({ fileId: atmosId, profile: 'original' })
    expect(await playback('aac,opus')).toMatchObject({ fileId: atmosId, profile: 'opus_mp4_192', transcoded: true })
    body(await call({ method: 'PUT', url: `/api/v1/me/versions/track/${recordingId}`, headers: member, payload: { versionId: `${releaseId}:lossy` } }), Ok)
    expect(await playback(native)).toMatchObject({ fileId, profile: 'original' })
  })

  it('gives the file timing from its sonic analysis, for crossfades', async () => {
    expect((await descriptor()).timing).toBeNull()
    await db.insert(sonicAnalyses).values({
      fileId: flac.fileId, version: 1, bpm: 120, bpmConfidence: 0.9, beatOffsetMs: 40,
      audibleStartMs: 120, audibleEndMs: 2800, introEndMs: 400, outroStartMs: 2300,
    })
    const timing = { bpm: 120, beatOffsetMs: 40, audibleStartMs: 120, audibleEndMs: 2800, introEndMs: 400, outroStartMs: 2300 }
    expect((await descriptor()).timing).toEqual(timing)
    // A transcode keeps the file's timeline.
    expect((await descriptor('?quality=high')).timing).toEqual(timing)
    await db.delete(sonicAnalyses).where(eq(sonicAnalyses.fileId, flac.fileId))
  })

  it('estimates an unmeasured gain and raises its singleton measurement on play', async () => {
    const { tracks } = await createAlbum({
      owned: true, rootId, tracks: ['First', 'Second', 'Tagged', 'Missing', 'Cached', 'Silent'].map((title) => ({ title })),
    })
    const [first, second, tagged, missing, cached, silent] = tracks.map((track) => track.fileId!)
    await db.update(mediaFiles).set({ tagTrackGainDb: -3 }).where(eq(mediaFiles.id, tagged!))
    await db.update(mediaFiles).set({ tagTrackGainDb: 90, missingSince: new Date() }).where(eq(mediaFiles.id, missing!))
    await db.update(mediaFiles).set({ tagTrackGainDb: 90, source: 'provider:test' }).where(eq(mediaFiles.id, cached!))
    await db.update(mediaFiles).set({ loudnessLufs: -70, truePeakDb: -144 }).where(eq(mediaFiles.id, silent!))
    for (const [index, fileId] of [first!, second!].entries()) {
      const relPath = `measure-on-play/${index}.flac`
      await makeTone(root, { path: relPath, volumeDb: -30 })
      await db.update(mediaFiles).set({ relPath }).where(eq(mediaFiles.id, fileId))
    }

    const playback = async (index: number, query = '') => (await call({
      url: `/api/v1/tracks/${tracks[index]!.recordingId}/playback${query}`, headers: admin,
    })).json()
    const measurements = (fileId: string) => db.execute<{ id: string; priority: number }>(sql`
      select id, priority from pgboss.job where name = 'loudness.measure' and singleton_key = ${fileId}`)
    const { url, normalization, gapless } = await playback(0)
    // The existing measured +3 dB and the tagged -3 dB give an even-sample median of 0 dB.
    expect(normalization).toEqual({ trackGainDb: 0, trackPeak: null, albumGainDb: null, albumPeak: null, estimated: true })
    expect(gapless).toBeNull()
    expect((await playback(2)).normalization).toMatchObject({ trackGainDb: -3 })
    expect((await playback(2)).normalization.estimated).toBeUndefined()
    expect((await playback(5)).normalization).toBeNull()
    expect((await call({ method: 'HEAD', url })).statusCode).toBe(200)
    expect((await call({ url: (await playback(0, '?download=1')).url })).statusCode).toBe(200)
    expect(await measurements(first!)).toEqual([])

    const id = await enqueue('loudness.measure', { fileId: first }, { singletonKey: first, priority: -20 })
    const responses = await Promise.all([call({ url }), call({ url })])
    expect(responses.map((response) => response.statusCode)).toEqual([200, 200])
    await expect.poll(() => measurements(first!)).toEqual([{ id, priority: 20 }])

    expect((await call({ url: (await playback(1)).url })).statusCode).toBe(200)
    await expect.poll(() => measurements(second!)).toEqual([{ id: expect.any(String), priority: 20 }])
    await measureFile(second!, false)
    const updated = await playback(1)
    expect(updated.normalization).toMatchObject({ trackGainDb: expect.any(Number), trackPeak: expect.any(Number) })
    expect(updated.normalization.estimated).toBeUndefined()
    expect(updated.gapless).toEqual({ frames: 88200, sampleRate: 44100, primingFrames: 0 })
  })

  it('serves byte-exact ranges', async () => {
    const { url } = await descriptor()
    const size = flac.bytes.length
    const full = await call({ url })
    expect(full.statusCode).toBe(200)
    expect(full.rawPayload.equals(flac.bytes)).toBe(true)
    expect(full.headers).toMatchObject({ 'content-type': 'audio/flac', 'accept-ranges': 'bytes', 'cache-control': 'private', 'content-length': String(size) })
    const etag = full.headers.etag as string
    expect(etag).toMatch(/^"[0-9a-f]+-[0-9a-f]+"$/)

    const cases: [string, number, number][] = [
      ['bytes=0-99', 0, 99],
      ['bytes=1000-1999', 1000, 1999],
      ['bytes=-500', size - 500, size - 1],
      [`bytes=${size - 300}-`, size - 300, size - 1],
      [`bytes=10-${size * 10}`, 10, size - 1],
    ]
    for (const [range, start, end] of cases) {
      const response = await call({ url, headers: { range } })
      expect(response.statusCode, range).toBe(206)
      expect(response.headers['content-range']).toBe(`bytes ${start}-${end}/${size}`)
      expect(response.headers['content-length']).toBe(String(end - start + 1))
      expect(response.rawPayload.equals(flac.bytes.subarray(start, end + 1)), range).toBe(true)
    }

    for (const range of [`bytes=${size}-`, 'bytes=-0']) {
      const response = await call({ url, headers: { range } })
      expect(response.statusCode, range).toBe(416)
      expect(response.headers['content-range']).toBe(`bytes */${size}`)
    }
    // Several ranges, or nonsense, are answered with the whole file.
    expect((await call({ url, headers: { range: 'bytes=0-1,5-6' } })).statusCode).toBe(200)
    expect((await call({ url, headers: { range: 'bytes=9-2' } })).statusCode).toBe(200)

    const matching = await call({ url, headers: { range: 'bytes=0-9', 'if-range': etag } })
    expect(matching.statusCode).toBe(206)
    expect(matching.rawPayload.equals(flac.bytes.subarray(0, 10))).toBe(true)
    const byDate = await call({ url, headers: { range: 'bytes=0-9', 'if-range': full.headers['last-modified'] as string } })
    expect(byDate.statusCode).toBe(206)
    const stale = await call({ url, headers: { range: 'bytes=0-9', 'if-range': '"0-0"' } })
    expect(stale.statusCode).toBe(200)
    expect(stale.rawPayload.equals(flac.bytes)).toBe(true)

    const head = await call({ method: 'HEAD', url })
    expect(head.statusCode).toBe(200)
    expect(head.headers['content-length']).toBe(String(size))
    expect(head.rawPayload.length).toBe(0)
    const headRange = await call({ method: 'HEAD', url, headers: { range: 'bytes=0-9' } })
    expect(headRange.statusCode).toBe(206)
    expect(headRange.headers['content-length']).toBe('10')
  })

  it('carries stream intent on a signed URL without binding it to the signature', async () => {
    const { url } = await descriptor('?intent=cache')
    const stream = new URL(url, 'http://localhost')
    expect(stream.searchParams.get('intent')).toBe('cache')
    stream.searchParams.set('intent', 'next')
    expect((await call({ url: stream.pathname + stream.search })).statusCode).toBe(200)
    stream.searchParams.set('intent', 'invalid')
    expect((await call({ url: stream.pathname + stream.search })).statusCode).toBe(400)
  })

  it('checks signatures and falls back to the session', async () => {
    const { url } = await descriptor()
    const signed = new URL(url, 'http://x')
    const with_ = (change: (params: URLSearchParams) => void, pathname = signed.pathname) => {
      const params = new URLSearchParams(signed.search)
      change(params)
      return `${pathname}?${params}`
    }
    const status = async (target: string, headers: Record<string, string> = {}) => (await call({ url: target, headers })).statusCode

    expect(await status(url)).toBe(200)
    const sig = signed.searchParams.get('sig')!
    expect(await status(with_((params) => params.set('sig', `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`)))).toBe(403)
    expect(await status(with_((params) => params.set('uid', memberId)))).toBe(403)
    expect(await status(with_((params) => params.set('exp', String(Number(params.get('exp')) + 60))))).toBe(403)
    expect(await status(with_(() => {}, `${signed.pathname}/mp3_192`))).toBe(403)
    const expired = signStreamUrl(flac.fileId, 'original', memberId, { now: Date.now() - 13 * 3_600_000 })
    expect(await status(expired.url)).toBe(403)
    expect(await status(signStreamUrl(flac.fileId, 'original', memberId).url)).toBe(200)
    expect((await call({ url: signed.pathname })).json().error.code).toBe('unauthorized')

    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, memberId))
    expect(await status(signStreamUrl(flac.fileId, 'original', memberId).url)).toBe(403)
    await db.update(users).set({ disabledAt: null }).where(eq(users.id, memberId))

    expect(await status(signed.pathname, admin)).toBe(200)
    expect(await status(signed.pathname, { cookie: `squirmy_session=${adminToken}` })).toBe(200)
    expect(await status(expired.url, admin)).toBe(200)
    expect(await status(`${signed.pathname}/original`, admin)).toBe(200)
    expect(await status(`${signed.pathname}/flac_9000`, admin)).toBe(404)
  })

  it('honors the approved signer before a pending session', async () => {
    const { headers } = await signIn({ role: 'pending' })
    const { url } = signStreamUrl(flac.fileId, 'original', memberId)
    const response = await call({ url, headers: { ...headers, range: 'bytes=0-9' } })
    expect(response.statusCode).toBe(206)
    expect(response.rawPayload).toEqual(flac.bytes.subarray(0, 10))

    const missing = signStreamUrl(newId(), 'original', memberId)
    expect(errorCode(await call({ url: missing.url, headers }), 404)).toBe('not_available')
    expect(errorCode(await call({ url: `/api/v1/stream/${flac.fileId}`, headers }), 403)).toBe('pending_approval')
  })

  it('marks downloads as attachments', async () => {
    const { url } = await descriptor('?download=1')
    const response = await call({ url })
    expect(response.headers['content-disposition']).toBe(`attachment; filename="Mira Vale - Night Swimming.flac"; filename*=UTF-8''Mira%20V%C3%A4l%C3%A9%20-%20Night%20Swimming.flac`)
  })

  it('enforces the fileDownloads policy on GET and HEAD /tracks/:id/download without blocking offline downloads', async () => {
    const url = `/api/v1/tracks/${flac.recordingId}/download`
    try {
      // Off by default: neither admins nor members may download files, while playback?download=1 still works for offline caching.
      expect((await call({ url })).statusCode).toBe(401)
      for (const headers of [admin, member]) {
        const denied = await call({ url, headers })
        expect(denied.statusCode).toBe(403)
        expect(denied.json().error.code).toBe('file_downloads_disabled')
        expect((await call({ method: 'HEAD', url, headers })).statusCode).toBe(403)
      }
      expect((await call({ url: `/api/v1/tracks/${flac.recordingId}/playback?download=1`, headers: member })).statusCode).toBe(200)

      // Admins only: admins get the original file as an attachment; members stay refused.
      await updateServerSettings({ fileDownloads: 'admins' })
      const adminHead = await call({ method: 'HEAD', url, headers: admin })
      expect(adminHead.statusCode).toBe(200)
      expect(adminHead.headers['content-length']).toBe(String(flac.bytes.length))
      expect(adminHead.headers['content-disposition']).toBe(`attachment; filename="Mira Vale - Night Swimming.flac"; filename*=UTF-8''Mira%20V%C3%A4l%C3%A9%20-%20Night%20Swimming.flac`)
      const adminGet = await call({ url, headers: admin })
      expect(adminGet.statusCode).toBe(200)
      expect(adminGet.rawPayload.equals(flac.bytes)).toBe(true)
      const memberDenied = await call({ url, headers: member })
      expect(memberDenied.statusCode).toBe(403)
      expect(memberDenied.json().error.code).toBe('file_downloads_disabled')

      // Everyone: members can download too; missing recordings are 404, and explicit-restricted users stay blocked.
      await updateServerSettings({ fileDownloads: 'all' })
      const memberGet = await call({ url, headers: member })
      expect(memberGet.statusCode).toBe(200)
      expect(memberGet.rawPayload.equals(flac.bytes)).toBe(true)
      const missing = await call({ url: `/api/v1/tracks/${unowned}/download`, headers: member })
      expect(missing.statusCode).toBe(404)
      expect(missing.json().error.code).toBe('not_available')

      await db.update(recordings).set({ explicit: true }).where(eq(recordings.id, flac.recordingId))
      await db.update(users).set({ explicitRestricted: true }).where(eq(users.id, memberId))
      const explicitDenied = await call({ url, headers: member })
      expect(explicitDenied.statusCode).toBe(403)
      expect(explicitDenied.json().error.code).toBe('explicit_not_allowed')
    } finally {
      await db.update(recordings).set({ explicit: false }).where(eq(recordings.id, flac.recordingId))
      await db.update(users).set({ explicitRestricted: false }).where(eq(users.id, memberId))
      await updateServerSettings({ fileDownloads: 'off' })
    }
  })

  it('refuses paths outside the root and marks vanished files missing', async () => {
    const fileId = otherAlbum.tracks[1]!.fileId!
    const outside = await makeTone(path.dirname(root), { path: `${path.basename(root)}-outside.flac` })
    await db.update(mediaFiles).set({ relPath: `../${path.basename(outside)}` }).where(eq(mediaFiles.id, fileId))
    const escaped = await call({ url: `/api/v1/stream/${fileId}`, headers: admin })
    expect(escaped.statusCode).toBe(403)
    expect(escaped.json().error.code).toBe('path_outside_root')
    await rm(outside)

    await db.update(mediaFiles).set({ relPath: 'Mira/Blue Hour/02 Gone.flac' }).where(eq(mediaFiles.id, fileId))
    const gone = await call({ url: `/api/v1/stream/${fileId}`, headers: admin })
    expect(gone.statusCode).toBe(404)
    expect(gone.json().error.code).toBe('file_missing')
    const [row] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, fileId))
    expect(row!.missingSince).toBeInstanceOf(Date)
  })

  it.each(['absent', 'empty'])('does not mark files missing while their library folder is %s', async (folder) => {
    const mount = await mkdtemp(path.join(tmpdir(), 'squirmy-mount-'))
    const unmountedRoot = (await createLibraryRoot({ path: mount })).id
    await makeTone(mount, { path: 'A/01.flac' })
    const fileId = newId()
    await db.insert(mediaFiles).values({ id: fileId, rootId: unmountedRoot, relPath: 'A/01.flac', size: 1, mtime: new Date(), container: 'FLAC', codec: 'FLAC', lossless: true })
    try {
      await rm(folder === 'empty' ? path.join(mount, 'A') : mount, { recursive: true })
      for (const profile of ['original', 'aac_256'] as const) {
        const response = await call({ url: signStreamUrl(fileId, profile, memberId).url })
        expect(response.statusCode, profile).toBe(503)
        expect(response.json().error.code).toBe('root_unavailable')
      }
      const [row] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, fileId))
      expect(row!.missingSince).toBeNull()
    } finally {
      await rm(mount, { recursive: true, force: true })
    }
  })

  it('refuses a file whose link leads out of the root, and serves one that stays inside', async () => {
    const fileId = otherAlbum.tracks[1]!.fileId!
    const outside = await makeTone(path.dirname(root), { path: `${path.basename(root)}-linked.flac` })
    try {
      await symlink(outside, path.join(root, 'Mira/Blue Hour/02 Out.flac'))
      await db.update(mediaFiles).set({ relPath: 'Mira/Blue Hour/02 Out.flac', missingSince: null }).where(eq(mediaFiles.id, fileId))
      const escaped = await call({ url: `/api/v1/stream/${fileId}`, headers: admin })
      expect(escaped.statusCode).toBe(403)
      expect(escaped.json().error.code).toBe('path_outside_root')

      await symlink('01 Night.flac', path.join(root, 'Mira/Blue Hour/03 Same.flac'))
      await db.update(mediaFiles).set({ relPath: 'Mira/Blue Hour/03 Same.flac' }).where(eq(mediaFiles.id, fileId))
      const inside = await call({ url: `/api/v1/stream/${fileId}`, headers: admin })
      expect(inside.statusCode).toBe(200)
      expect(inside.rawPayload.equals(flac.bytes)).toBe(true)
    } finally {
      await rm(outside, { force: true })
    }
  })

  it('serves the file under the current target of a linked root', async () => {
    const mount = path.join(root, 'current')
    const first = path.join(root, 'first')
    const second = path.join(root, 'second')
    const relPath = 'song.flac'
    await makeTone(first, { path: relPath, frequency: 300 })
    const nextFile = await makeTone(second, { path: relPath, frequency: 400 })
    await symlink(first, mount)
    const library = await createLibraryRoot({ path: mount })
    const fileId = newId()
    await db.insert(mediaFiles).values({ id: fileId, rootId: library.id, relPath, size: 1, mtime: new Date(), container: 'flac', codec: 'flac' })
    const { url } = signStreamUrl(fileId, 'original', memberId, { download: true })
    expect((await call({ method: 'HEAD', url })).statusCode).toBe(200)

    await rm(mount)
    await symlink(second, mount)
    const response = await call({ url })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.rawPayload).toEqual(await readFile(nextFile))
  })

  it('keeps serving a file that organize is moving, at either end of the move', async () => {
    const from = 'Mira/Blue Hour/01 Night.flac'
    const to = 'Mira Vale/Blue Hour (2024)/01 Night Swimming.flac'
    const [batch] = await db.insert(organizeBatches).values({ id: newId(), rootId, status: 'applying' }).returning()
    await db.insert(fileMoves).values({ id: newId(), batchId: batch!.id, fileId: flac.fileId, fromRelPath: from, toRelPath: to })
    // Organize renames on disk first and updates the row after.
    await mkdir(path.dirname(path.join(root, to)), { recursive: true })
    await rename(path.join(root, from), path.join(root, to))
    try {
      const { url } = signStreamUrl(flac.fileId, 'original', memberId)
      const response = await call({ url, headers: { range: 'bytes=0-99' } })
      expect(response.statusCode).toBe(206)
      expect(response.rawPayload).toEqual(flac.bytes.subarray(0, 100))
      const [row] = await db.select().from(mediaFiles).where(eq(mediaFiles.id, flac.fileId))
      expect(row).toMatchObject({ relPath: from, missingSince: null })
    } finally {
      await rename(path.join(root, to), path.join(root, from))
      await db.delete(organizeBatches).where(eq(organizeBatches.id, batch!.id))
    }
  })

  it('closes the file when a client goes away', async () => {
    const big = await makeTone(root, { path: 'Mira/Long/01 Long.wav', durationSec: 60 })
    const fileId = otherAlbum.tracks[1]!.fileId!
    await db.update(mediaFiles).set({ relPath: 'Mira/Long/01 Long.wav', missingSince: null }).where(eq(mediaFiles.id, fileId))
    expect((await stat(big)).size).toBeGreaterThan(5_000_000)
    await app.listen({ port: 0, host: '127.0.0.1' })
    const { port } = app.server.address() as AddressInfo
    const { url } = signStreamUrl(fileId, 'original', memberId)
    // Regular files only: sockets and the database pool come and go on their own.
    const openFiles = () => readdirSync('/dev/fd').filter((fd) => {
      try {
        return fstatSync(Number(fd)).isFile()
      } catch {
        return false
      }
    }).length
    const before = openFiles()
    await Promise.all(Array.from({ length: 5 }, () => new Promise<void>((resolve, reject) => {
      const request = http.get(`http://127.0.0.1:${port}${url}`, (response) => {
        response.once('data', () => {
          request.destroy()
          resolve()
        })
      })
      request.on('error', (error) => (error as NodeJS.ErrnoException).code === 'ECONNRESET' ? resolve() : reject(error))
    })))
    await expect.poll(openFiles, { timeout: 5000 }).toBeLessThanOrEqual(before)
  })
})
