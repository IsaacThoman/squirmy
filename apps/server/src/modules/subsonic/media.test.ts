/**
 * stream, download, getCoverArt and lyrics against real files: quiet generated tones
 * (test/audio.ts), checked with ffprobe.
 */
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import type { Readable } from 'node:stream'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import type { FastifyInstance, LightMyRequestResponse } from 'fastify'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { albums, artists, assets, blockedArtists, blockedTracks, lyrics, mediaFiles, recordings, transcodes } from '../../database/schema.js'
import { startJobs } from '../../jobs/index.js'
import { sign } from '../../lib/crypto.js'
import { runFfprobe } from '../../lib/ffmpeg.js'
import { newPublicId } from '../../lib/ids.js'
import { makeTone, writeHostileInputs } from '../../test/audio.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createLibraryRoot, createUser } from '../../test/factories.js'
import { dataPath, retryFailedAfterMs, storeImage } from '../artwork/store.js'
import { createAppPassword } from '../auth/service.js'
import { updateUserSettings } from '../userdata/settings.js'
import { addPlaylistItems, createPlaylist } from '../userdata/playlists.js'
import { jsonShape, subsonicClient, type SubsonicClient, xmlShape } from '../../test/subsonic-client.js'
import { setTranscodeSlotLimit } from '../streaming/transcode.js'
import { LIVE_ENCODES_PER_USER, liveEncode, planStream } from './transcode.js'

type Probe = { streams: { codec_name: string; sample_rate?: string; channels?: number }[]; format: { duration: string; bit_rate?: string } }

describe('subsonic media', () => {
  useTestDatabase()
  let app: FastifyInstance
  let client: SubsonicClient
  let secret: string
  let root: string
  let scratch: string
  let flac: { id: string; bytes: Buffer; albumId: string }
  let mp3: { id: string; bytes: Buffer }
  let coverId: string
  let artistId: string
  let userId: string

  beforeAll(async () => {
    await startJobs({ work: false })
    app = await buildApp()
    const user = await createUser({ username: 'mira', settings: { libraryIncludesServerMusic: true } })
    userId = user.id
    secret = (await createAppPassword(user.id, 'test')).secret!
    client = subsonicClient(app, { username: 'mira', secret })

    root = await mkdtemp(path.join(tmpdir(), 'squirmy-subsonic-'))
    scratch = await mkdtemp(path.join(tmpdir(), 'squirmy-subsonic-out-'))
    const rootId = (await createLibraryRoot({ path: root })).id
    await makeTone(root, { path: 'Mira Vale/Blue Hour/01 Night.flac', durationSec: 6 })
    await makeTone(root, { path: 'Mira Vale/Blue Hour/02 Day.mp3', durationSec: 6 })
    const album = await createAlbum({ title: 'Blue Hour', owned: true, rootId, tracks: [{ title: 'Night' }, { title: 'Day' }] })
    artistId = album.artist.id
    const flacBytes = await readFile(path.join(root, 'Mira Vale/Blue Hour/01 Night.flac'))
    const mp3Bytes = await readFile(path.join(root, 'Mira Vale/Blue Hour/02 Day.mp3'))
    await db.update(mediaFiles).set({ relPath: 'Mira Vale/Blue Hour/01 Night.flac', size: flacBytes.length, durationMs: 6000 })
      .where(eq(mediaFiles.id, album.tracks[0]!.fileId!))
    await db.update(mediaFiles).set({
      relPath: 'Mira Vale/Blue Hour/02 Day.mp3', size: mp3Bytes.length, durationMs: 6000, codec: 'MPEG 1 Layer 3', container: 'MPEG',
      lossless: false, bitrate: 128_000, bitDepth: null,
    }).where(eq(mediaFiles.id, album.tracks[1]!.fileId!))
    flac = { id: `tr-${album.tracks[0]!.recordingId}`, bytes: flacBytes, albumId: album.albumId }
    mp3 = { id: `tr-${album.tracks[1]!.recordingId}`, bytes: mp3Bytes }

    const png = await sharp({ create: { width: 800, height: 800, channels: 3, background: '#335577' } }).png().toBuffer()
    coverId = (await storeImage(png, { kind: 'cover', source: 'test' })).id
    await db.update(albums).set({ artworkAssetId: coverId }).where(eq(albums.id, album.albumId))

    await db.insert(lyrics).values([
      { recordingId: album.tracks[0]!.recordingId, source: 'sidecar', synced: '[ar:Mira Vale]\n[offset:+250]\n[00:01.50]First line\n[00:00.20][00:03.000]Twice\n', plain: 'First line\nTwice' },
      { recordingId: album.tracks[1]!.recordingId, source: 'lrclib', plain: 'Only words\n\nAnd more' },
    ])
  })
  afterAll(async () => {
    await app.close()
    await rm(root, { recursive: true, force: true })
    await rm(scratch, { recursive: true, force: true })
  })

  async function probe(response: LightMyRequestResponse): Promise<Probe> {
    const file = path.join(scratch, `${Math.random().toString(36).slice(2)}.bin`)
    await writeFile(file, response.rawPayload)
    return await runFfprobe(file) as Probe
  }

  const get = (endpoint: string, params: Record<string, string | number>, headers?: Record<string, string>) =>
    client.raw(endpoint, params, { headers })

  it('streams the original with Range, and HEAD without a body', async () => {
    const whole = await get('stream', { id: flac.id })
    expect(whole.statusCode).toBe(200)
    expect(whole.headers).toMatchObject({ 'content-type': 'audio/flac', 'accept-ranges': 'bytes', 'content-length': String(flac.bytes.length) })
    expect(whole.rawPayload.equals(flac.bytes)).toBe(true)

    const part = await get('stream', { id: flac.id }, { range: 'bytes=100-199' })
    expect(part.statusCode).toBe(206)
    expect(part.headers['content-range']).toBe(`bytes 100-199/${flac.bytes.length}`)
    expect(part.rawPayload.equals(flac.bytes.subarray(100, 200))).toBe(true)

    const head = await app.inject({ method: 'HEAD', url: `/rest/stream.view?${new URLSearchParams({ u: 'mira', p: secret, id: flac.id })}` })
    expect(head.headers['content-length']).toBe(String(flac.bytes.length))
    expect(head.rawPayload.length).toBe(0)

    // format=raw always means the file as it is.
    expect((await get('stream', { id: flac.id, format: 'raw', maxBitRate: 96 })).rawPayload.equals(flac.bytes)).toBe(true)
    // A lossy file under the limit is not transcoded.
    expect((await get('stream', { id: mp3.id, maxBitRate: 320 })).rawPayload.equals(mp3.bytes)).toBe(true)
  })

  it('streams a file a provider delivered, though no list shows it', async () => {
    const [file] = await db.select({ id: mediaFiles.id, source: mediaFiles.source }).from(mediaFiles).where(eq(mediaFiles.relPath, 'Mira Vale/Blue Hour/01 Night.flac'))
    await db.update(mediaFiles).set({ source: 'provider:deezer' }).where(eq(mediaFiles.id, file!.id))
    try {
      const whole = await get('stream', { id: flac.id })
      expect(whole.statusCode).toBe(200)
      expect(whole.rawPayload.equals(flac.bytes)).toBe(true)
      const album = (await client.json('getAlbum', { id: `al-${flac.albumId}` })).album
      expect(album.song.map((song: { id: string }) => song.id)).toEqual([mp3.id])
    } finally {
      await db.update(mediaFiles).set({ source: file!.source }).where(eq(mediaFiles.id, file!.id))
    }
  })

  it('transcodes to the best profile under maxBitRate, then serves the cached copy with Range', async () => {
    const live = await get('stream', { id: flac.id, maxBitRate: 256 })
    expect(live.statusCode).toBe(200)
    expect(live.headers['content-type']).toBe('audio/mpeg')
    const info = await probe(live)
    expect(info.streams[0]!.codec_name).toBe('mp3')
    expect(Number(info.format.bit_rate)).toBeGreaterThan(180_000)
    expect(Number(info.format.bit_rate)).toBeLessThan(200_000)
    expect(Number(info.format.duration)).toBeCloseTo(6, 0)

    for (let attempt = 0; attempt < 50; attempt++) {
      const [row] = await db.select().from(transcodes).where(and(eq(transcodes.profile, 'mp3_192'), eq(transcodes.status, 'ready')))
      if (row) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const cached = await get('stream', { id: flac.id, maxBitRate: 256 }, { range: 'bytes=0-99' })
    expect(cached.statusCode).toBe(206)
    expect(cached.rawPayload.equals(live.rawPayload.subarray(0, 100))).toBe(true)
  })

  it('encodes live below every profile, in the requested format', async () => {
    const low = await get('stream', { id: flac.id, maxBitRate: 96 })
    expect(low.headers['accept-ranges']).toBe('none')
    const lowInfo = await probe(low)
    expect(lowInfo.streams[0]!.codec_name).toBe('mp3')
    expect(Number(lowInfo.format.bit_rate)).toBeLessThan(110_000)

    const opus = await get('stream', { id: mp3.id, format: 'opus' })
    expect(opus.headers['content-type']).toBe('audio/ogg')
    expect((await probe(opus)).streams[0]!.codec_name).toBe('opus')
  })

  it('starts at timeOffset (transcodeOffset)', async () => {
    const response = await get('stream', { id: flac.id, timeOffset: 4 })
    expect(response.headers['content-type']).toBe('audio/mpeg')
    const info = await probe(response)
    expect(Number(info.format.duration)).toBeGreaterThan(1.5)
    expect(Number(info.format.duration)).toBeLessThan(2.5)
  })

  it('sets an estimated Content-Length when asked, and keeps the body to it', async () => {
    const response = await get('stream', { id: flac.id, maxBitRate: 64, estimateContentLength: 'true' })
    const expected = Math.ceil(6 * 64_000 / 8)
    expect(response.headers['content-length']).toBe(String(expected))
    expect(response.rawPayload.length).toBe(expected)
    expect((await probe(response)).streams[0]!.codec_name).toBe('mp3')
  })

  it('sends no audio from a file whose content makes ffmpeg read another file', async () => {
    await makeTone(root, { path: 'hostile/real.flac', durationSec: 2 })
    await writeHostileInputs(path.join(root, 'hostile'), { target: 'real.flac', url: 'http://127.0.0.1:9' })
    const [night] = await db.select().from(mediaFiles).where(eq(mediaFiles.relPath, 'Mira Vale/Blue Hour/01 Night.flac'))
    const album = await createAlbum({ title: 'Hostile', owned: true, rootId: night!.rootId, tracks: [{ title: 'Script' }] })
    await db.update(mediaFiles).set({ relPath: 'hostile/concat.flac', durationMs: 6000 }).where(eq(mediaFiles.id, album.tracks[0]!.fileId!))
    const response = await get('stream', { id: `tr-${album.tracks[0]!.recordingId}`, maxBitRate: 96 })
    expect(response.rawPayload.length).toBe(0)
  })

  it('counts live encodes against the transcode slots and per user, and gives them back', async () => {
    // Long enough that an unread encode stalls on the pipe instead of finishing.
    await makeTone(root, { path: 'long/tone.flac', durationSec: 120 })
    const [night] = await db.select().from(mediaFiles).where(eq(mediaFiles.relPath, 'Mira Vale/Blue Hour/01 Night.flac'))
    const album = await createAlbum({ title: 'Long', owned: true, rootId: night!.rootId, tracks: [{ title: 'Long' }] })
    const [file] = await db.update(mediaFiles).set({ relPath: 'long/tone.flac', durationMs: 120_000 }).where(eq(mediaFiles.id, album.tracks[0]!.fileId!)).returning()
    const plan = planStream(file!, { maxBitRateKbps: 96 })
    if (plan.kind !== 'live') throw new Error('expected a live encode')
    const other = (await createUser({ username: 'noor' })).id
    const open: Readable[] = []
    const close = async () => {
      for (const stream of open.splice(0)) {
        stream.destroy()
        await once(stream, 'close')
      }
    }
    try {
      setTranscodeSlotLimit(2)
      open.push(await liveEncode(file!, plan, userId), await liveEncode(file!, plan, other))
      await expect(liveEncode(file!, plan, userId)).rejects.toMatchObject({ status: 503, code: 'transcoder_busy' })
      const busy = await client.json('stream', { id: `tr-${album.tracks[0]!.recordingId}`, maxBitRate: 96 })
      expect(busy.error).toMatchObject({ code: 0, message: expect.stringMatching(/try again/) })
      await close()
      // The slots came back once the encoders were gone.
      open.push(await liveEncode(file!, plan, userId), await liveEncode(file!, plan, other))
      await close()

      setTranscodeSlotLimit(20)
      for (let count = 0; count < LIVE_ENCODES_PER_USER; count++) open.push(await liveEncode(file!, plan, userId))
      await expect(liveEncode(file!, plan, userId)).rejects.toMatchObject({ status: 429, code: 'too_many_live_encodes' })
      open.push(await liveEncode(file!, plan, other))
      await close()
      open.push(await liveEncode(file!, plan, userId))
    } finally {
      await close()
      setTranscodeSlotLimit(null)
    }
  })

  it('downloads the original as an attachment', async () => {
    const response = await get('download', { id: flac.id })
    expect(response.headers['content-disposition']).toMatch(/^attachment; filename=/)
    expect(response.rawPayload.equals(flac.bytes)).toBe(true)
  })

  it('reports songs it cannot stream as Subsonic errors', async () => {
    const response = await client.json('stream', { id: `tr-${flac.albumId}` })
    expect(response.error.code).toBe(70)
    const [mp3File] = await db.select({ rootId: mediaFiles.rootId }).from(mediaFiles)
      .where(eq(mediaFiles.relPath, 'Mira Vale/Blue Hour/02 Day.mp3'))
    const missing = await createAlbum({ title: 'Missing file', owned: true, rootId: mp3File!.rootId })
    const id = `tr-${missing.tracks[0]!.recordingId}`
    expect((await client.json('stream', { id })).error.code).toBe(70)
    expect((await client.json('stream', { id, timeOffset: 2 })).error).toBeDefined()
  })

  it('serves cover art at the requested size, by cover, album or song id', async () => {
    const original = await get('getCoverArt', { id: `ca-${coverId}` })
    expect(original.headers['content-type']).toBe('image/png')
    expect(original.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect((await sharp(original.rawPayload).metadata()).width).toBe(800)

    for (const [size, width] of [[300, 300], [500, 600], [2000, 1200], [40, 96]] as const) {
      const sized = await get('getCoverArt', { id: `ca-${coverId}`, size })
      expect(sized.headers).toMatchObject({ 'content-type': 'image/jpeg', vary: 'Accept' })
      expect(await sharp(sized.rawPayload).metadata()).toMatchObject({ format: 'jpeg', width, height: width })
      expect(await readFile(dataPath('art', coverId, `${width}.jpeg`))).toEqual(sized.rawPayload)
    }
    for (const id of [`al-${flac.albumId}`, flac.id]) {
      const byEntity = await get('getCoverArt', { id, size: 300 }, { accept: 'image/avif, Image/WebP;q=0.8, */*' })
      expect(byEntity.headers).toMatchObject({ 'content-type': 'image/webp', vary: 'Accept' })
      expect(await sharp(byEntity.rawPayload).metadata()).toMatchObject({ format: 'webp', width: 300 })
      expect(byEntity.headers['cache-control']).toBe('public, max-age=3600')
    }
    expect((await client.json('getCoverArt', { id: `ar-${artistId}` })).error.code).toBe(70)
    await db.update(artists).set({ imageAssetId: coverId }).where(eq(artists.id, artistId))
    expect((await get('getCoverArt', { id: `ar-${artistId}`, size: 96 }, { accept: 'image/webp;q=0, image/*' })).headers['content-type']).toBe('image/jpeg')
    expect((await client.json('getCoverArt', { id: `ca-${flac.albumId}` })).error.code).toBe(70)
    expect((await client.json('getCoverArt', { id: 'nonsense' })).error.code).toBe(70)
  })

  it('serves playlist artwork only to viewers who can see the playlist', async () => {
    const other = await createUser({ username: 'other' })
    const owned = await createAlbum({ title: 'Playlist Album', owned: true })
    await db.update(albums).set({ artworkAssetId: coverId }).where(eq(albums.id, owned.albumId))
    const playlist = await createPlaylist(other.id, { name: 'Private mix' })
    await addPlaylistItems(other.id, playlist.id, [{ trackId: owned.tracks[0]!.recordingId, albumId: owned.albumId }])
    const params = { id: `pl-${playlist.id}`, size: 96 }
    expect(await client.error('getCoverArt', params)).toBe(70)
    const owner = subsonicClient(app, { username: other.username, secret: (await createAppPassword(other.id, 'test')).secret! })
    const cover = await owner.raw('getCoverArt', params)
    expect(cover.headers).toMatchObject({ 'content-type': 'image/jpeg', 'cache-control': 'private, no-store' })
    await owner.call('updatePlaylist', { playlistId: params.id, public: true })
    expect((await get('getCoverArt', params)).headers['content-type']).toBe('image/jpeg')
  })

  it('never hands out a cover id the art route answers 404 for, and falls back to a song\'s own picture', async () => {
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#775533' } }).png().toBuffer()
    const embedded = (await storeImage(png, { kind: 'embedded', source: 'test' })).id
    const album = await createAlbum({ title: 'Grey Hour', owned: true, rootId: (await createLibraryRoot({ path: scratch })).id, tracks: [{ title: 'Dusk' }] })
    const song = `tr-${album.tracks[0]!.recordingId}`
    await db.update(mediaFiles).set({ embeddedArtAssetId: embedded }).where(eq(mediaFiles.id, album.tracks[0]!.fileId!))
    // A lazy remote cover whose download just failed, and an artist image whose file is gone.
    const [failed] = await db.insert(assets).values({ id: newPublicId(), kind: 'cover', source: 'https://example.test/c.jpg', remoteUrl: 'https://example.test/c.jpg', status: 'failed', checkedAt: new Date() }).returning()
    const [missing] = await db.insert(assets).values({ id: newPublicId(), kind: 'artist', source: 'https://example.test/a.jpg', status: 'missing' }).returning()
    await db.update(albums).set({ artworkAssetId: failed!.id }).where(eq(albums.id, album.albumId))
    await db.update(artists).set({ imageAssetId: missing!.id }).where(eq(artists.id, album.artist.id))
    const playlist = await createPlaylist(userId, { name: 'Greys' })
    await addPlaylistItems(userId, playlist.id, [{ trackId: album.tracks[0]!.recordingId, albumId: album.albumId }])

    const covers = async () => {
      const [albumById, songById, artistById, artistList, albumInfo, artistInfo, playlists] = await Promise.all([
        client.json('getAlbum', { id: `al-${album.albumId}` }),
        client.json('getSong', { id: song }),
        client.json('getArtist', { id: `ar-${album.artist.id}` }),
        client.json('getArtists'),
        client.json('getAlbumInfo2', { id: `al-${album.albumId}` }),
        client.json('getArtistInfo2', { id: `ar-${album.artist.id}`, count: 0 }),
        client.json('getPlaylists'),
      ])
      const listed = artistList.artists.index.flatMap((index: { artist: { id: string }[] }) => index.artist).find((one: { id: string }) => one.id === `ar-${album.artist.id}`)
      return {
        album: albumById.album.coverArt, albumSong: albumById.album.song[0].coverArt, song: songById.song.coverArt,
        artist: [artistById.artist.coverArt, artistById.artist.artistImageUrl, listed.coverArt],
        albumInfo: albumInfo.albumInfo.smallImageUrl, artistInfo: artistInfo.artistInfo2.smallImageUrl,
        playlist: playlists.playlists.playlist.find((one: { id: string }) => one.id === `pl-${playlist.id}`).coverArt,
      }
    }
    expect(await covers()).toEqual({
      album: undefined, albumSong: `ca-${embedded}`, song: `ca-${embedded}`, artist: [undefined, undefined, undefined],
      albumInfo: undefined, artistInfo: undefined, playlist: undefined,
    })
    expect((await client.json('getCoverArt', { id: `al-${album.albumId}` })).error.code).toBe(70)
    expect((await client.json('getCoverArt', { id: `ar-${album.artist.id}` })).error.code).toBe(70)
    expect((await client.json('getCoverArt', { id: `pl-${playlist.id}` })).error.code).toBe(70)
    expect((await get('getCoverArt', { id: song, size: 96 })).headers['content-type']).toBe('image/jpeg')

    // Once the retry window has passed, the art route tries the download again: hand it out.
    await db.update(assets).set({ checkedAt: new Date(Date.now() - retryFailedAfterMs - 60_000) }).where(eq(assets.id, failed!.id))
    expect(await covers()).toMatchObject({ album: `ca-${failed!.id}`, albumSong: `ca-${failed!.id}`, song: `ca-${failed!.id}`, playlist: `ca-${failed!.id}` })
    expect((await covers()).albumInfo).toContain(`/api/v1/art/${failed!.id}/300`)
  })

  it('returns synced lyrics by song id, and plain lyrics by artist and title', async () => {
    const synced = (await client.call('getLyricsBySongId', { id: flac.id })).lyricsList.structuredLyrics
    expect(synced).toEqual([{
      displayArtist: expect.any(String), displayTitle: 'Night', lang: 'und', offset: 250, synced: true,
      line: [{ start: 200, value: 'Twice' }, { start: 1500, value: 'First line' }, { start: 3000, value: 'Twice' }],
    }])
    const plain = (await client.call('getLyricsBySongId', { id: mp3.id })).lyricsList.structuredLyrics
    expect(plain).toEqual([expect.objectContaining({ synced: false, line: [{ value: 'Only words' }, { value: '' }, { value: 'And more' }] })])
    const xml = (await client.raw('getLyricsBySongId', { id: flac.id })).body
    expect(xml).toContain('<line start="200">Twice</line>')

    const [artist] = await db.select({ name: artists.name }).from(artists).where(eq(artists.id, artistId))
    const classic = (await client.call('getLyrics', { artist: artist!.name, title: 'night' })).lyrics
    expect(classic).toEqual({ artist: artist!.name, title: 'Night', value: 'First line\nTwice' })
    expect((await client.call('getLyrics', { artist: 'Someone Else', title: 'Night' })).lyrics).toEqual({ artist: 'Someone Else', title: 'Night' })
  })

  it('adds enhanced lyric cues with inclusive UTF-8 ranges, exact cue ends when supplied, and translations', async () => {
    await db.update(lyrics).set({ synced: [
      '[offset:+100]',
      '[00:01.00]<00:01.00>눈을 <00:01.50>뜬<00:01.90>',
      '[00:01.00]I opened my eyes',
      '[00:02.00]<00:02.00>한 <00:02.60>번',
    ].join('\n') }).where(eq(lyrics.recordingId, flac.id.slice(3)))
    const legacy = (await client.call('getLyricsBySongId', { id: flac.id })).lyricsList.structuredLyrics
    expect(legacy[0]).not.toHaveProperty('cueLine')
    expect(legacy[0]).not.toHaveProperty('kind')
    expect(legacy[0].line[0].value).toBe('눈을 뜬')
    const { lyricsList } = await client.call('getLyricsBySongId', { id: flac.id, enhanced: true })
    expect(lyricsList.structuredLyrics).toEqual([
      expect.objectContaining({
        kind: 'main', line: [{ start: 900, value: '눈을 뜬' }, { start: 1900, value: '한 번' }],
        cueLine: [
          { index: 0, start: 900, value: '눈을 뜬', cue: [
            { start: 900, end: 1400, value: '눈을 ', byteStart: 0, byteEnd: 6 },
            { start: 1400, end: 1800, value: '뜬', byteStart: 7, byteEnd: 9 },
          ] },
          { index: 1, start: 1900, value: '한 번', cue: [
            { start: 1900, value: '한 ', byteStart: 0, byteEnd: 3 },
            { start: 2500, value: '번', byteStart: 4, byteEnd: 6 },
          ] },
        ],
      }),
      expect.objectContaining({ kind: 'translation', synced: true, line: [{ start: 900, value: 'I opened my eyes' }] }),
    ])
  })

  it('negotiates JSON client profiles and streams the signed fragmented MP4 target', async () => {
    const params = { mediaId: flac.id, mediaType: 'song' }
    const directPlayProfiles = [{ containers: ['flac'], audioCodecs: ['flac'], protocols: ['http'] }]
    const transcodingProfiles = [
      { container: 'flac', audioCodec: 'flac', protocol: 'hls' },
      { container: 'mp4', audioCodec: 'aac', protocol: 'http' },
      { container: 'mp3', audioCodec: 'mp3', protocol: 'http' },
    ]
    const jsonBody = { name: 'Test', platform: 'Test', directPlayProfiles, transcodingProfiles }
    expect((await client.raw('getTranscodeDecision', params)).statusCode).toBe(405)
    expect((await client.raw('getTranscodeDecision', params, { method: 'POST' })).statusCode).toBe(415)
    const direct = (await client.call('getTranscodeDecision', params, { view: true, jsonBody })).transcodeDecision
    expect(direct).toMatchObject({ canDirectPlay: true, canTranscode: false, sourceStream: { container: 'flac', codec: 'flac' } })

    await updateUserSettings(userId, { qualityWifi: 'data_saver' })
    try {
      const decisionFor = async (body: Record<string, unknown>) => {
        const { transcodeDecision } = await client.json('getTranscodeDecision', params, { jsonBody: body })
        const xml = await client.xml('getTranscodeDecision', params, { jsonBody: body })
        const xmlDecision = xml.children.find(child => child.name === 'transcodeDecision')!
        // The expiry and the signature that covers it can change between HTTP calls.
        const stableTarget = (token: string) => {
          expect(token).toMatch(/^[^.]+\.\d+\.[\da-f-]+\.[^.]+$/)
          const [profile, , file] = token.split('.')
          return `${profile}.${file}`
        }
        expect(xml.attributes.status).toBe('ok')
        expect({
          ...xmlShape(xmlDecision), transcodeParams: stableTarget(xmlDecision.attributes.transcodeParams!),
        }).toEqual(jsonShape({ ...transcodeDecision, transcodeParams: stableTarget(transcodeDecision.transcodeParams) }))
        return transcodeDecision
      }
      const transcodeDecision = await decisionFor(jsonBody)
      expect(transcodeDecision).toMatchObject({
        canDirectPlay: false, canTranscode: true, transcodeReason: ['UserQualityLimit'],
        transcodeStream: { container: 'mp4', codec: 'aac', protocol: 'http', audioBitrate: 160_000 },
      })
      const transcodeParams = transcodeDecision.transcodeParams
      const response = await get('getTranscodeStream', { ...params, transcodeParams, offset: 2.5 })
      expect(response.statusCode, response.body.slice(0, 100)).toBe(200)
      expect(response.headers['content-type']).toBe('audio/mp4')
      const audio = await probe(response)
      expect(audio.streams[0]?.codec_name).toBe('aac')
      expect(Number(audio.format.duration)).toBeCloseTo(3.5, 0)
      expect((await get('getTranscodeStream', { ...params, mediaId: mp3.id, transcodeParams })).statusCode).toBe(400)
      expect((await get('getTranscodeStream', { ...params, transcodeParams: transcodeParams + 'x' })).statusCode).toBe(400)
      // Signed over the file alone, without the recording and the source it was negotiated for.
      const [profile, expires, fileId] = transcodeParams.split('.')
      const fileOnly = `${profile}.${expires}.${fileId}`
      expect((await get('getTranscodeStream', { ...params, transcodeParams: `${fileOnly}.${sign('subsonic-transcode', `${userId}:${fileOnly}`)}` })).statusCode).toBe(400)

      const fallback = await decisionFor({
        ...jsonBody,
        codecProfiles: [{ type: 'AudioCodec', name: 'aac', limitations: [
          { name: 'audioBitrate', comparison: 'LessThanEqual', required: true, values: ['64000'] },
        ] }],
      })
      expect(fallback.transcodeStream).toMatchObject({ container: 'mp3', audioBitrate: 192_000 })
      const legacy = await get('getTranscodeStream', { ...params, transcodeParams: fallback.transcodeParams, offset: 1 })
      expect(legacy.statusCode, legacy.body.slice(0, 100)).toBe(200)
      expect((await probe(legacy)).streams[0]?.codec_name).toBe('mp3')
    } finally {
      await updateUserSettings(userId, { qualityWifi: 'original' })
    }
  })

  it('downmixes a 5.1 E-AC-3 song to stereo, live and negotiated', async () => {
    const relPath = 'Mira Vale/Rooms/01 Room.m4a'
    await makeTone(root, { path: relPath, durationSec: 2, sampleRate: 48_000, eac3: true, layout: '5.1(side)' })
    const { tracks: [track] } = await createAlbum({ title: 'Rooms', owned: true, rootId: (await db.select().from(mediaFiles).limit(1))[0]!.rootId, tracks: [{ title: 'Room' }] })
    await db.update(mediaFiles).set({
      relPath, size: (await stat(path.join(root, relPath))).size, durationMs: 2000, codec: 'eac3', container: 'mp4',
      lossless: false, bitrate: 192_000, sampleRate: 48_000, bitDepth: null, channels: 6,
    }).where(eq(mediaFiles.id, track!.fileId!))
    const id = `tr-${track!.recordingId}`
    for (const params of [{ format: 'opus' }, { format: 'opus', maxBitRate: 48 }, { format: 'aac', timeOffset: 1 }] as Record<string, string | number>[]) {
      const response = await get('stream', { id, ...params })
      expect(response.statusCode).toBe(200)
      expect((await probe(response)).streams[0]).toMatchObject({ codec_name: params.format, channels: 2 })
    }

    const { transcodeDecision } = await client.json('getTranscodeDecision', { mediaId: id, mediaType: 'song' }, { jsonBody: {
      name: 'Test', platform: 'Test', directPlayProfiles: [{ containers: ['mp4'], audioCodecs: ['aac'], protocols: ['http'] }],
      transcodingProfiles: [{ container: 'mp4', audioCodec: 'opus', protocol: 'http', maxAudioChannels: 2 }],
    } })
    expect(transcodeDecision).toMatchObject({
      canTranscode: true, sourceStream: { codec: 'eac3', audioChannels: 6 }, transcodeStream: { codec: 'opus', audioChannels: 2 },
    })
    const response = await get('getTranscodeStream', { mediaId: id, mediaType: 'song', transcodeParams: transcodeDecision.transcodeParams })
    expect(response.statusCode, response.body.slice(0, 100)).toBe(200)
    expect((await probe(response)).streams[0]).toMatchObject({ codec_name: 'opus', channels: 2 })
  })

  it('keeps lyrics for catalog-only songs out of the Subsonic API', async () => {
    const album = await createAlbum({ title: 'Catalog only' })
    const recordingId = album.tracks[0]!.recordingId
    await db.insert(lyrics).values({ recordingId, plain: 'Only in the catalog', source: 'lrclib' })
    expect(await client.error('getLyricsBySongId', { id: `tr-${recordingId}` })).toBe(70)
  })

  it('describes the real file in song objects', async () => {
    const { song } = await client.call('getSong', { id: flac.id })
    expect(song).toMatchObject({ suffix: 'flac', contentType: 'audio/flac', size: flac.bytes.length, duration: 6, path: 'Mira Vale/Blue Hour/01 Night.flac' })
    expect((await stat(path.join(root, song.path))).size).toBe(flac.bytes.length)
  })

  it('enforces explicit and block checks in getLyrics, getLyricsBySongId, and getCoverArt', async () => {
    const restricted = await createUser({ username: 'strict-media', explicitRestricted: true, settings: { libraryIncludesServerMusic: true } })
    const strictClient = subsonicClient(app, { username: 'strict-media', secret: (await createAppPassword(restricted.id, 'test')).secret! })
    const rootId = (await db.select({ rootId: mediaFiles.rootId }).from(mediaFiles).limit(1))[0]!.rootId
    const explicitAlbum = await createAlbum({ title: 'Explicit LP', owned: true, rootId, tracks: [{ title: 'Explicit Tune', explicit: true }, { title: 'Clean Tune', explicit: false }] })
    const explicitRec = explicitAlbum.tracks[0]!.recordingId
    const cleanRec = explicitAlbum.tracks[1]!.recordingId
    await db.update(albums).set({ artworkAssetId: coverId }).where(eq(albums.id, explicitAlbum.albumId))
    await db.update(artists).set({ imageAssetId: coverId }).where(eq(artists.id, explicitAlbum.artist.id))
    await db.insert(lyrics).values([
      { recordingId: explicitRec, plain: 'Explicit words', source: 'lrclib' },
      { recordingId: cleanRec, plain: 'Clean words', source: 'lrclib' },
    ])

    // Explicit track: getLyrics omits value, getLyricsBySongId refuses with 50, getCoverArt hides cover (70).
    expect((await strictClient.call('getLyrics', { artist: explicitAlbum.artist.name, title: 'Explicit Tune' })).lyrics).toEqual({
      artist: explicitAlbum.artist.name, title: 'Explicit Tune',
    })
    expect(await strictClient.error('getLyricsBySongId', { id: `tr-${explicitRec}` })).toBe(50)
    expect(await strictClient.error('getCoverArt', { id: `tr-${explicitRec}` })).toBe(70)
    // Clean track on same album still returns lyrics and cover art.
    expect((await strictClient.call('getLyrics', { artist: explicitAlbum.artist.name, title: 'Clean Tune' })).lyrics.value).toBe('Clean words')
    expect((await strictClient.raw('getCoverArt', { id: `tr-${cleanRec}`, size: 96 })).headers['content-type']).toBe('image/jpeg')

    // Blocking the clean track hides its lyrics, structured lyrics, and track cover art.
    await db.insert(blockedTracks).values({ userId: restricted.id, recordingId: cleanRec })
    expect((await strictClient.call('getLyrics', { artist: explicitAlbum.artist.name, title: 'Clean Tune' })).lyrics).toEqual({
      artist: explicitAlbum.artist.name, title: 'Clean Tune',
    })
    expect(await strictClient.error('getLyricsBySongId', { id: `tr-${cleanRec}` })).toBe(50)
    expect(await strictClient.error('getCoverArt', { id: `tr-${cleanRec}` })).toBe(70)

    // Blocking the artist hides album and artist cover art too.
    await db.insert(blockedArtists).values({ userId: restricted.id, artistId: explicitAlbum.artist.id })
    expect(await strictClient.error('getCoverArt', { id: `al-${explicitAlbum.albumId}` })).toBe(70)
    expect(await strictClient.error('getCoverArt', { id: `ar-${explicitAlbum.artist.id}` })).toBe(70)

    // Playlist fallback cover skips blocked/explicit items instead of leaking them.
    const pl = await createPlaylist(restricted.id, { name: 'Blocked Cover PL' })
    await addPlaylistItems(restricted.id, pl.id, [{ trackId: cleanRec, albumId: explicitAlbum.albumId }])
    expect(await strictClient.error('getCoverArt', { id: `pl-${pl.id}` })).toBe(70)
    void recordings
  })
})
