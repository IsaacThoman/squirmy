import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { AlbumDetail, PlaybackDescriptor, type CommandAck, type SessionCommand } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { blockedTracks, mediaFiles } from '../../database/schema.js'
import { startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { clearReadCache } from '../../lib/read-cache.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { makeTone } from '../../test/audio.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist, createLibraryRoot } from '../../test/factories.js'
import { subsonicClient, type SubsonicClient } from '../../test/subsonic-client.js'
import { createAppPassword } from '../auth/service.js'
import { mergeRecording } from '../matching/merge.js'
import { suggest } from '../radio/ranking.js'
import { trustSeeds } from '../sessions/entries.js'
import { getSnapshot, greet, leave, runCommand } from '../sessions/service.js'
import { signStreamUrl } from '../streaming/playback.js'
import { albumId as subsonicAlbumId, trackId as subsonicTrackId } from '../subsonic/ids.js'
import { trackSummaries } from './summaries.js'

describe('song blocking', () => {
  useTestDatabase()
  let app: FastifyInstance
  let root: string
  let listener: Awaited<ReturnType<typeof signIn>> & { subsonic: SubsonicClient }
  let other: Awaited<ReturnType<typeof signIn>>
  let album: Awaited<ReturnType<typeof createAlbum>>
  let artistId: string

  const get = (user: { headers: Record<string, string> }, url: string) => app.inject({ url: `/api/v1${url}`, headers: user.headers })
  const put = (user: { headers: Record<string, string> }, url: string) => app.inject({ method: 'PUT', url: `/api/v1${url}`, headers: user.headers })
  const del = (user: { headers: Record<string, string> }, url: string) => app.inject({ method: 'DELETE', url: `/api/v1${url}`, headers: user.headers })
  const post = (user: { headers: Record<string, string> }, url: string) => app.inject({ method: 'POST', url: `/api/v1${url}`, headers: user.headers })
  const track = (index: number) => album.tracks[index]!
  const seed = (index: number) => ({ trackId: track(index).recordingId, albumId: album.albumId, durationMs: 1000 })
  const blockedFlags = async (user: { headers: Record<string, string> }) =>
    body(await get(user, `/albums/${album.albumId}`), AlbumDetail).discs.flatMap((disc) => disc.tracks.map((one) => one.blocked))
  const sendCommand = async (userId: string, deviceId: string, command: SessionCommand): Promise<CommandAck> => {
    let ack: CommandAck | undefined
    await runCommand(userId, deviceId, { commandId: newId(), command }, (reply) => { ack = reply })
    return ack!
  }

  beforeAll(async () => {
    await startJobs({ work: false })
    app = await buildApp()
    await updateServerSettings({ deezerEnabled: false })
    const signedIn = await signIn({ username: 'listener', settings: { libraryIncludesServerMusic: true } })
    const { secret } = await createAppPassword(signedIn.id, 'Subsonic')
    listener = { ...signedIn, subsonic: subsonicClient(app, { username: signedIn.username, secret: secret! }) }
    other = await signIn({ username: 'other', settings: { libraryIncludesServerMusic: true } })

    root = await mkdtemp(path.join(tmpdir(), 'squirmy-blocked-tracks-'))
    const rootId = (await createLibraryRoot({ path: root })).id
    const artist = await createArtist({ name: 'Harbor Lights' })
    artistId = artist.id
    album = await createAlbum({
      title: 'Tidewater', artist, owned: true, rootId, year: 2001,
      tracks: [{ title: 'Low Water' }, { title: 'Breakwater' }, { title: 'High Water' }],
    })
    // A real (quiet, short) file behind the song to block, so the stream routes serve or refuse actual bytes.
    const relPath = 'Harbor Lights/Tidewater/02 Breakwater.flac'
    await makeTone(root, { path: relPath, durationSec: 1, tags: { title: 'Breakwater', artist: 'Harbor Lights' } })
    const bytes = await readFile(path.join(root, relPath))
    await db.update(mediaFiles).set({ relPath, size: bytes.length, durationMs: 1000 }).where(eq(mediaFiles.id, track(1).fileId!))
  })

  afterAll(async () => {
    await app.close()
    await stopJobs()
    await rm(root, { recursive: true, force: true })
  })

  beforeEach(async () => {
    clearReadCache()
    await db.delete(blockedTracks)
    await del(listener, `/me/blocked-artists/${artistId}`)
  })

  describe('block and unblock endpoints', () => {
    it('blocks a song for one user, flags it on their summaries only, and unblocks it', async () => {
      expect(await blockedFlags(listener)).toEqual([false, false, false])

      expect((await put(listener, `/me/blocked-tracks/${track(1).recordingId}`)).statusCode).toBe(200)
      // Idempotent.
      expect((await put(listener, `/me/blocked-tracks/${track(1).recordingId}`)).statusCode).toBe(200)

      expect(await blockedFlags(listener)).toEqual([false, true, false])
      expect(await blockedFlags(other)).toEqual([false, false, false])
      const [summary] = await trackSummaries(listener.id, [{ id: track(1).recordingId }])
      expect(summary).toMatchObject({ id: track(1).recordingId, blocked: true })

      expect((await del(listener, `/me/blocked-tracks/${track(1).recordingId}`)).statusCode).toBe(200)
      expect((await del(listener, `/me/blocked-tracks/${track(1).recordingId}`)).statusCode).toBe(200)
      expect(await blockedFlags(listener)).toEqual([false, false, false])
    })

    it('leaves the song’s own flag off when only its artist is blocked', async () => {
      await put(listener, `/me/blocked-artists/${artistId}`)
      expect(await blockedFlags(listener)).toEqual([false, false, false])
    })

    it('rejects blocking an unknown song', async () => {
      expect(errorCode(await put(listener, '/me/blocked-tracks/00000000-0000-4000-8000-000000000000'), 404)).toBe('track_not_found')
    })

    it('keeps a block through a merge of the song into another', async () => {
      const pair = await createAlbum({ title: 'Duplicates', artist: { id: artistId, name: 'Harbor Lights' }, tracks: [{ title: 'Breakwater' }, { title: 'Breakwater' }] })
      const [alias, winner] = pair.tracks.map((one) => one.recordingId)
      expect((await put(listener, `/me/blocked-tracks/${alias}`)).statusCode).toBe(200)
      await mergeRecording(alias!, winner!)
      const rows = await db.select().from(blockedTracks).where(eq(blockedTracks.userId, listener.id))
      expect(rows.map((row) => row.recordingId)).toEqual([winner])
      // Unblocking by the old id follows the redirect.
      await del(listener, `/me/blocked-tracks/${alias}`)
      expect(await db.select().from(blockedTracks).where(eq(blockedTracks.userId, listener.id))).toEqual([])
    })
  })

  describe('playback', () => {
    it('refuses the descriptor, streams and signed links of a blocked song, to that user only', async () => {
      await put(listener, `/me/blocked-tracks/${track(1).recordingId}`)
      expect(errorCode(await get(listener, `/tracks/${track(1).recordingId}/playback`), 403)).toBe('track_blocked')
      expect(errorCode(await get(listener, `/stream/${track(1).fileId}`), 403)).toBe('track_blocked')
      expect(errorCode(await app.inject({ url: signStreamUrl(track(1).fileId!, 'original', listener.id).url }), 403)).toBe('track_blocked')
      const descriptor = body(await get(other, `/tracks/${track(1).recordingId}/playback`), PlaybackDescriptor)
      expect((await app.inject({ url: descriptor.url })).statusCode).toBe(200)
      // A blocked artist is the reason given when both are blocked.
      await put(listener, `/me/blocked-artists/${artistId}`)
      expect(errorCode(await get(listener, `/tracks/${track(1).recordingId}/playback`), 403)).toBe('artist_blocked')
    })

    it('leaves a blocked song out of Subsonic albums and refuses its Subsonic stream', async () => {
      await put(listener, `/me/blocked-tracks/${track(1).recordingId}`)
      const subAlbum = await listener.subsonic.json('getAlbum', { id: subsonicAlbumId(album.albumId) }) as { album: { song?: { id: string }[] } }
      expect((subAlbum.album.song ?? []).map((song) => song.id)).toEqual([subsonicTrackId(track(0).recordingId), subsonicTrackId(track(2).recordingId)])
      const streamed = await listener.subsonic.raw('stream', { id: subsonicTrackId(track(1).recordingId), f: 'json' })
      const parsed = JSON.parse(streamed.body) as { 'subsonic-response': { status: string; error?: { code: number } } }
      expect(parsed['subsonic-response']).toMatchObject({ status: 'failed', error: { code: 50 } })
    })

    it('starts no radio from a blocked song, and marks it blocked among suggestions', async () => {
      await put(listener, `/me/blocked-tracks/${track(1).recordingId}`)
      expect(errorCode(await post(listener, `/radio/track/${track(1).recordingId}`), 409)).toBe('not_playable')
      const suggested = await suggest({ userId: listener.id, seeds: [track(0).recordingId], exclude: [], limit: 10 }, { random: () => 0.5 })
      for (const one of suggested) expect(Boolean(one.blocked)).toBe(one.trackId === track(1).recordingId)
    })
  })

  describe('queues and sessions', () => {
    it('keeps a blocked song in a queue marked blocked when asked, and drops it otherwise', async () => {
      await put(listener, `/me/blocked-tracks/${track(1).recordingId}`)
      const kept = await trustSeeds(listener.id, [seed(0), seed(1), seed(2)], { keepBlocked: true })
      expect(kept.seeds.map((one) => Boolean(one.blocked))).toEqual([false, true, false])
      const dropped = await trustSeeds(listener.id, [seed(0), seed(1), seed(2)])
      expect(dropped.seeds.map((one) => one.trackId)).toEqual([track(0).recordingId, track(2).recordingId])
    })

    it('plays an album past a blocked song, refuses it picked by name, and skips it live when blocked while playing', async () => {
      const user = await signIn({ settings: { libraryIncludesServerMusic: true } })
      const deviceId = newId()
      const socketId = `sock-${newId()}`
      await greet(user.id, socketId, { device: { id: deviceId, name: 'Test', kind: 'web' }, canPlay: true, detached: false }, () => {})
      const context = { type: 'album' as const, id: album.albumId, title: 'Tidewater' }
      try {
        await put(user, `/me/blocked-tracks/${track(0).recordingId}`)
        // The album from its start: the blocked first song stays in the queue's history-to-be, the next plays.
        expect((await sendCommand(user.id, deviceId, {
          type: 'playTracks', tracks: [seed(0), seed(1), seed(2)], startIndex: 0, seed: 1, context, startedFrom: 'collection',
        })).ok).toBe(true)
        let snap = await getSnapshot(user.id)
        expect(snap.state.current?.trackId).toBe(track(1).recordingId)

        // Picked by name, a blocked song does not play: what a blocked artist's song does too.
        expect(await sendCommand(user.id, deviceId, {
          type: 'playTracks', tracks: [seed(0), seed(1), seed(2)], startIndex: 0, seed: 2, context, startedFrom: 'song',
        })).toMatchObject({ ok: false, error: 'nothing_playable' })

        // Blocking the song playing skips it at once; Next then never lands on a blocked one.
        await put(user, `/me/blocked-tracks/${track(1).recordingId}`)
        snap = await getSnapshot(user.id)
        expect(snap.state.current?.trackId).toBe(track(2).recordingId)

        // Previous goes back past blocked songs: there is nothing playable before, so it stays.
        await sendCommand(user.id, deviceId, { type: 'previous' })
        snap = await getSnapshot(user.id)
        expect(snap.state.current?.trackId).toBe(track(2).recordingId)

        // Queued behind, a blocked song waits gray; unblocking lights it up again in place.
        expect((await sendCommand(user.id, deviceId, {
          type: 'playTracks', tracks: [seed(2), seed(1)], startIndex: 0, seed: 3, context, startedFrom: 'collection',
        })).ok).toBe(true)
        snap = await getSnapshot(user.id)
        expect(snap.queue.queue[0]).toMatchObject({ trackId: track(1).recordingId, blocked: true })
        await del(user, `/me/blocked-tracks/${track(1).recordingId}`)
        snap = await getSnapshot(user.id)
        expect(snap.queue.queue[0]?.blocked).toBeUndefined()
      } finally {
        leave(user.id, socketId, deviceId)
      }
    })
  })
})
