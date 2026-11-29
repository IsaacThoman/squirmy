import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  ArtistDetail, ArtistSummary, HomeResponse, MixDetail, PlaybackDescriptor,
  RadioResponse, User, page, type CommandAck, type SessionCommand,
} from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { resetConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { albums, mediaFiles, recordingArtists } from '../../database/schema.js'
import { startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { clearReadCache } from '../../lib/read-cache.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { makeTone } from '../../test/audio.js'
import { createAsset, createPlay } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist, createLibraryRoot } from '../../test/factories.js'
import { subsonicClient, type SubsonicClient } from '../../test/subsonic-client.js'
import { createAppPassword } from '../auth/service.js'
import { mergeArtist } from '../matching/merge.js'
import { listMixes, saveMixes } from '../radio/index.js'
import { suggest } from '../radio/ranking.js'
import { trustSeeds } from '../sessions/entries.js'
import { getSnapshot, greet, leave, runCommand, syncBlockedArtists } from '../sessions/service.js'
import { signStreamUrl } from '../streaming/playback.js'
import { albumId as subsonicAlbumId, trackId as subsonicTrackId } from '../subsonic/ids.js'

describe('artist blocking', () => {
  useTestDatabase()
  let app: FastifyInstance
  let root: string
  let rootId: string
  let listener: Awaited<ReturnType<typeof signIn>> & { subsonic: SubsonicClient }
  let other: Awaited<ReturnType<typeof signIn>> & { subsonic: SubsonicClient }
  let blockedArtist: Awaited<ReturnType<typeof createArtist>>
  let allowedArtist: Awaited<ReturnType<typeof createArtist>>
  let blockedAlbum: Awaited<ReturnType<typeof createAlbum>>
  let allowedAlbum: Awaited<ReturnType<typeof createAlbum>>
  let collabAlbum: Awaited<ReturnType<typeof createAlbum>>
  let blockedArtId: string
  let allowedArtId: string

  const get = (user: { headers: Record<string, string> }, url: string) => app.inject({ url: `/api/v1${url}`, headers: user.headers })
  const put = (user: { headers: Record<string, string> }, url: string) => app.inject({ method: 'PUT', url: `/api/v1${url}`, headers: user.headers })
  const del = (user: { headers: Record<string, string> }, url: string) => app.inject({ method: 'DELETE', url: `/api/v1${url}`, headers: user.headers })
  const post = (user: { headers: Record<string, string> }, url: string, payload?: object) =>
    app.inject({ method: 'POST', url: `/api/v1${url}`, headers: user.headers, payload })
  const withSubsonic = async (user: Awaited<ReturnType<typeof signIn>>) => {
    const { secret } = await createAppPassword(user.id, 'Subsonic')
    return { ...user, subsonic: subsonicClient(app, { username: user.username, secret: secret! }) }
  }
  const sendCommand = async (userId: string, deviceId: string, command: SessionCommand): Promise<CommandAck> => {
    let ack: CommandAck | undefined
    await runCommand(userId, deviceId, { commandId: newId(), command }, (reply) => { ack = reply })
    return ack!
  }

  beforeAll(async () => {
    process.env.SQUIRMY_READ_CACHE_MB = '16'
    resetConfig()
    await startJobs({ work: false })
    app = await buildApp()
    await updateServerSettings({ deezerEnabled: false })
    listener = await withSubsonic(await signIn({ username: 'listener', settings: { libraryIncludesServerMusic: true } }))
    other = await withSubsonic(await signIn({ username: 'other', settings: { libraryIncludesServerMusic: true } }))

    root = await mkdtemp(path.join(tmpdir(), 'squirmy-blocked-'))
    rootId = (await createLibraryRoot({ path: root })).id
    blockedArtist = await createArtist({ name: 'Static Crow' })
    allowedArtist = await createArtist({ name: 'Velvet Pine' })

    blockedAlbum = await createAlbum({
      title: 'Noisy Night', artist: blockedArtist, owned: true, rootId, year: 1995,
      tracks: [{ title: 'Crow Call' }, { title: 'Wing Beat' }],
    })
    allowedAlbum = await createAlbum({
      title: 'Quiet Woods', artist: allowedArtist, owned: true, rootId, year: 1995,
      tracks: [{ title: 'Pine Breeze' }, { title: 'Moss Trail' }],
    })
    collabAlbum = await createAlbum({
      title: 'Shared Sky', artist: allowedArtist, owned: true, rootId, year: 1998,
      tracks: [{ title: 'Solo Pine' }, { title: 'Pine Feat Crow' }],
    })
    // Credit the blocked artist as a featured artist on the second collab track.
    await db.insert(recordingArtists).values({
      recordingId: collabAlbum.tracks[1]!.recordingId,
      artistId: blockedArtist.id,
      creditedName: blockedArtist.name,
      position: 1,
    })

    // Give both albums real artwork rows so we can verify mix and station covers exclude blocked artists.
    blockedArtId = (await createAsset()).id
    allowedArtId = (await createAsset()).id
    await db.update(albums).set({ artworkAssetId: blockedArtId }).where(eq(albums.id, blockedAlbum.albumId))
    await db.update(albums).set({ artworkAssetId: allowedArtId }).where(eq(albums.id, allowedAlbum.albumId))
    await db.update(albums).set({ artworkAssetId: allowedArtId }).where(eq(albums.id, collabAlbum.albumId))

    // Real tone file for the blocked track so streaming checks exercise actual file serving.
    await makeTone(root, { path: 'Static Crow/Noisy Night/01 Crow Call.flac', durationSec: 1, tags: { title: 'Crow Call', artist: 'Static Crow' } })
    const bytes = await readFile(path.join(root, 'Static Crow/Noisy Night/01 Crow Call.flac'))
    await db.update(mediaFiles).set({ relPath: 'Static Crow/Noisy Night/01 Crow Call.flac', size: bytes.length, durationMs: 1000 })
      .where(eq(mediaFiles.id, blockedAlbum.tracks[0]!.fileId!))
  })

  afterAll(async () => {
    await app.close()
    await stopJobs()
    await rm(root, { recursive: true, force: true })
    delete process.env.SQUIRMY_READ_CACHE_MB
    resetConfig()
  })

  beforeEach(async () => {
    clearReadCache()
    await del(listener, `/me/blocked-artists/${blockedArtist.id}`)
    await del(listener, `/me/blocked-artists/${allowedArtist.id}`)
  })

  describe('block and unblock endpoints', () => {
    it('blocks, lists, exposes on /auth/me and artist detail, and unblocks per user', async () => {
      expect(body(await get(listener, '/auth/me'), User).blockedArtistIds).toEqual([])
      expect(body(await get(listener, `/artists/${blockedArtist.id}`), ArtistDetail)).toMatchObject({ blocked: false, radio: true })

      expect((await put(listener, `/me/blocked-artists/${blockedArtist.id}`)).statusCode).toBe(200)
      // Idempotent repeat block.
      expect((await put(listener, `/me/blocked-artists/${blockedArtist.id}`)).statusCode).toBe(200)

      expect(body(await get(listener, '/auth/me'), User).blockedArtistIds).toEqual([blockedArtist.id])
      expect(body(await get(other, '/auth/me'), User).blockedArtistIds).toEqual([])
      expect(body(await get(listener, '/me/blocked-artists'), page(ArtistSummary)).items.map((a) => ({ id: a.id, blocked: a.blocked }))).toEqual([
        { id: blockedArtist.id, blocked: true },
      ])
      // Artist detail reflects blocked state and disables artist radio for this user only.
      expect(body(await get(listener, `/artists/${blockedArtist.id}`), ArtistDetail)).toMatchObject({ blocked: true, radio: false })
      expect(body(await get(other, `/artists/${blockedArtist.id}`), ArtistDetail)).toMatchObject({ blocked: false, radio: true })

      // Unblocking clears it everywhere.
      expect((await del(listener, `/me/blocked-artists/${blockedArtist.id}`)).statusCode).toBe(200)
      expect((await del(listener, `/me/blocked-artists/${blockedArtist.id}`)).statusCode).toBe(200)
      expect(body(await get(listener, '/auth/me'), User).blockedArtistIds).toEqual([])
      expect(body(await get(listener, `/artists/${blockedArtist.id}`), ArtistDetail)).toMatchObject({ blocked: false, radio: true })
    })

    it('rejects blocking an unknown artist', async () => {
      expect(errorCode(await put(listener, '/me/blocked-artists/00000000-0000-4000-8000-000000000000'), 404)).toBe('artist_not_found')
    })

    it('preserves a block when artists are merged', async () => {
      const alias = await createArtist({ name: 'Static Crow Alias' })
      const canonical = await createArtist({ name: 'Static Crow Canonical' })
      expect((await put(listener, `/me/blocked-artists/${alias.id}`)).statusCode).toBe(200)

      await mergeArtist(alias.id, canonical.id)

      expect(body(await get(listener, '/auth/me'), User).blockedArtistIds).toContain(canonical.id)
      expect(body(await get(listener, '/auth/me'), User).blockedArtistIds).not.toContain(alias.id)
      await del(listener, `/me/blocked-artists/${canonical.id}`)
    })
  })

  describe('playback and streaming enforcement', () => {
    it('refuses playback descriptor, stream, signed stream URL, and featured-artist tracks', async () => {
      await put(listener, `/me/blocked-artists/${blockedArtist.id}`)
      const blockedTrack = blockedAlbum.tracks[0]!
      const collabTrack = collabAlbum.tracks[1]!
      const soloTrack = collabAlbum.tracks[0]!

      expect(errorCode(await get(listener, `/tracks/${blockedTrack.recordingId}/playback`), 403)).toBe('artist_blocked')
      expect(errorCode(await get(listener, `/stream/${blockedTrack.fileId}`), 403)).toBe('artist_blocked')
      expect(errorCode(await app.inject({ url: signStreamUrl(blockedTrack.fileId!, 'original', listener.id).url }), 403)).toBe('artist_blocked')
      // Featured / co-credited track is also refused.
      expect(errorCode(await get(listener, `/tracks/${collabTrack.recordingId}/playback`), 403)).toBe('artist_blocked')
      // Unblocked track on the same album still plays.
      expect((await get(listener, `/tracks/${soloTrack.recordingId}/playback`)).statusCode).toBe(200)
      // Another user can still stream the blocked artist's track.
      const descriptor = body(await get(other, `/tracks/${blockedTrack.recordingId}/playback`), PlaybackDescriptor)
      expect((await app.inject({ url: descriptor.url })).statusCode).toBe(200)
    })

    it('hides blocked artist songs from Subsonic listings and refuses Subsonic streams', async () => {
      await put(listener, `/me/blocked-artists/${blockedArtist.id}`)
      const blockedTrack = blockedAlbum.tracks[0]!

      const subAlbum = await listener.subsonic.json('getAlbum', { id: subsonicAlbumId(collabAlbum.albumId) }) as { album: { song?: { id: string }[] } }
      expect((subAlbum.album.song ?? []).map((song) => song.id)).toEqual([subsonicTrackId(collabAlbum.tracks[0]!.recordingId)])

      const streamRes = await listener.subsonic.raw('stream', { id: subsonicTrackId(blockedTrack.recordingId), f: 'json' })
      expect(streamRes.statusCode).toBe(200)
      const parsed = JSON.parse(streamRes.body) as { 'subsonic-response': { status: string; error?: { code: number } } }
      expect(parsed['subsonic-response'].status).toBe('failed')
      expect(parsed['subsonic-response'].error?.code).toBe(50)
    })
  })

  describe('queues, sessions, and live skipping', () => {
    it('keeps blocked tracks marked blocked when requested and drops them by default', async () => {
      await put(listener, `/me/blocked-artists/${blockedArtist.id}`)
      const seeds = [
        { trackId: blockedAlbum.tracks[0]!.recordingId, albumId: blockedAlbum.albumId, durationMs: 1000 },
        { trackId: allowedAlbum.tracks[0]!.recordingId, albumId: allowedAlbum.albumId, durationMs: 1000 },
      ]
      const kept = await trustSeeds(listener.id, seeds, { keepBlocked: true })
      expect(kept.seeds).toMatchObject([
        { trackId: blockedAlbum.tracks[0]!.recordingId, blocked: true },
        { trackId: allowedAlbum.tracks[0]!.recordingId },
      ])
      expect(kept.seeds[1]!.blocked).toBeUndefined()

      const dropped = await trustSeeds(listener.id, seeds)
      expect(dropped.seeds.map((seed) => seed.trackId)).toEqual([allowedAlbum.tracks[0]!.recordingId])
    })

    it('keeps blocked songs visible in session queue, starts on first unblocked, and skips live when blocked', async () => {
      const user = await signIn({ settings: { libraryIncludesServerMusic: true } })
      const deviceId = newId()
      const socketId = `sock-${newId()}`
      await greet(user.id, socketId, { device: { id: deviceId, name: 'Test', kind: 'web' }, canPlay: true }, () => {})
      try {
        // Start playing blocked artist track first (before blocking), with an allowed track and another blocked track queued.
        const first = await sendCommand(user.id, deviceId, {
          type: 'playTracks',
          tracks: [
            { trackId: blockedAlbum.tracks[0]!.recordingId, albumId: blockedAlbum.albumId, durationMs: 1000 },
            { trackId: allowedAlbum.tracks[0]!.recordingId, albumId: allowedAlbum.albumId, durationMs: 1000 },
            { trackId: blockedAlbum.tracks[1]!.recordingId, albumId: blockedAlbum.albumId, durationMs: 1000 },
          ],
          startIndex: 0,
          seed: 1,
          context: { type: 'album', id: blockedAlbum.albumId, title: 'Mix' },
        })
        expect(first.ok).toBe(true)
        let snap = await getSnapshot(user.id)
        expect(snap.state.current?.trackId).toBe(blockedAlbum.tracks[0]!.recordingId)
        expect(snap.state.current?.blocked).toBeUndefined()

        // Blocking the artist while their song is playing marks queued entries blocked and skips immediately to the next playable track.
        await put(user, `/me/blocked-artists/${blockedArtist.id}`)
        await syncBlockedArtists(user.id)
        snap = await getSnapshot(user.id)
        expect(snap.state.current?.trackId).toBe(allowedAlbum.tracks[0]!.recordingId)
        expect(snap.queue.queue[0]).toMatchObject({ trackId: blockedAlbum.tracks[1]!.recordingId, blocked: true })

        // Playing a collection with blocked tracks keeps them in the queue (marked blocked) and plays the first unblocked track.
        const collection = await sendCommand(user.id, deviceId, {
          type: 'playTracks',
          tracks: [
            { trackId: blockedAlbum.tracks[0]!.recordingId, albumId: blockedAlbum.albumId, durationMs: 1000 },
            { trackId: allowedAlbum.tracks[0]!.recordingId, albumId: allowedAlbum.albumId, durationMs: 1000 },
            { trackId: blockedAlbum.tracks[1]!.recordingId, albumId: blockedAlbum.albumId, durationMs: 1000 },
          ],
          startIndex: 0,
          seed: 2,
          context: { type: 'album', id: blockedAlbum.albumId, title: 'Mix' },
        })
        expect(collection.ok).toBe(true)
        snap = await getSnapshot(user.id)
        expect(snap.state.current?.trackId).toBe(allowedAlbum.tracks[0]!.recordingId)
        expect(snap.queue.queue[0]).toMatchObject({ trackId: blockedAlbum.tracks[1]!.recordingId, blocked: true })

        // Refuses playing only blocked tracks.
        const refused = await sendCommand(user.id, deviceId, {
          type: 'playTracks',
          tracks: [{ trackId: blockedAlbum.tracks[0]!.recordingId, albumId: blockedAlbum.albumId, durationMs: 1000 }],
          startIndex: 0,
          seed: 3,
          context: { type: 'album', id: blockedAlbum.albumId, title: 'Blocked' },
        })
        expect(refused).toMatchObject({ ok: false, error: 'nothing_playable' })

        // Unblocking restores queued blocked entries.
        await del(user, `/me/blocked-artists/${blockedArtist.id}`)
        await syncBlockedArtists(user.id)
        snap = await getSnapshot(user.id)
        expect(snap.queue.queue[0]).toMatchObject({ trackId: blockedAlbum.tracks[1]!.recordingId })
        expect(snap.queue.queue[0]?.blocked).toBeUndefined()
      } finally {
        leave(user.id, socketId, deviceId)
      }
    })
  })

  describe('radio, autoplay, stations, and mixes', () => {
    it('refuses artist and track radio for blocked artists, and keeps blocked songs marked in autoplay', async () => {
      await put(listener, `/me/blocked-artists/${blockedArtist.id}`)
      expect(errorCode(await post(listener, `/radio/artist/${blockedArtist.id}`), 409)).toBe('nothing_playable')
      expect(errorCode(await post(listener, `/radio/track/${blockedAlbum.tracks[0]!.recordingId}`), 409)).toBe('not_playable')

      const suggested = await suggest({
        userId: listener.id,
        seeds: [allowedAlbum.tracks[0]!.recordingId],
        exclude: [],
        limit: 10,
      }, { random: () => 0.5 })
      // Unblocked suggestions are present and never marked blocked; any blocked suggestion is marked blocked: true.
      expect(suggested.some((seed) => !seed.blocked)).toBe(true)
      for (const seed of suggested) {
        if (seed.trackId === blockedAlbum.tracks[0]!.recordingId || seed.trackId === blockedAlbum.tracks[1]!.recordingId || seed.trackId === collabAlbum.tracks[1]!.recordingId) {
          expect(seed.blocked).toBe(true)
        } else {
          expect(seed.blocked).toBeUndefined()
        }
      }
    })

    it('excludes blocked artists from mix artwork and description while keeping their tracks in mix detail', async () => {
      await put(listener, `/me/blocked-artists/${blockedArtist.id}`)
      await saveMixes(listener.id, [{
        label: 'Mixed Bag',
        artistIds: [blockedArtist.id, allowedArtist.id],
        tracks: [
          { id: blockedAlbum.tracks[0]!.recordingId, albumId: blockedAlbum.albumId, durationMs: 1000 },
          { id: allowedAlbum.tracks[0]!.recordingId, albumId: allowedAlbum.albumId, durationMs: 1000 },
        ],
      }])

      const listed = await listMixes(listener.id)
      expect(listed).toHaveLength(1)
      const mix = listed[0]!.mix
      // Blocked artist's artwork and name must never appear on the mix picture or description.
      expect(mix.artworks.map((art) => art.id)).toEqual([allowedArtId])
      expect(mix.description).toContain(allowedArtist.name)
      expect(mix.description).not.toContain(blockedArtist.name)

      // The mix tracklist still includes the blocked track so the UI shows it grayed out and skips it.
      const detail = body(await get(listener, `/mixes/${mix.id}`), MixDetail)
      expect(detail.artworks.map((art) => art.id)).toEqual([allowedArtId])
      expect(detail.tracks.map((track) => track.id)).toEqual([
        blockedAlbum.tracks[0]!.recordingId,
        allowedAlbum.tracks[0]!.recordingId,
      ])
    })

    it('never uses a blocked artist in station pictures while keeping blocked songs marked in station queues', async () => {
      // Give the blocked track more plays than the allowed track so without filtering it would be chosen as the 1990s opener/picture.
      for (let i = 0; i < 4; i += 1) {
        await createPlay({ userId: listener.id, recordingId: blockedAlbum.tracks[0]!.recordingId, albumId: blockedAlbum.albumId })
      }
      await createPlay({ userId: listener.id, recordingId: allowedAlbum.tracks[0]!.recordingId, albumId: allowedAlbum.albumId })

      await put(listener, `/me/blocked-artists/${blockedArtist.id}`)
      const home = body(await get(listener, '/home?layout=personal&stations=true'), HomeResponse)
      const stationsSection = home.sections.find((section) => section.kind === 'stations')
      const nineties = stationsSection?.kind === 'stations'
        ? stationsSection.stations.find((station) => station.id === 'preset:decade:1990')
        : undefined
      expect(nineties).toBeDefined()
      expect(nineties!.artwork?.id).toBe(allowedArtId)
      expect(nineties!.artwork?.id).not.toBe(blockedArtId)

      const started = body(await post(listener, '/radio/preset', { type: 'decade', decade: 1990 }), RadioResponse)
      expect(started.tracks.length).toBeGreaterThan(0)
      // Opener is guaranteed unblocked.
      expect(started.tracks[0]!.blocked).toBeUndefined()
      // Blocked tracks in the 1990s station are present and marked blocked: true.
      const blockedInStation = started.tracks.filter((seed) => seed.blocked)
      expect(blockedInStation.length).toBeGreaterThan(0)
      expect(blockedInStation.every((seed) => (
        seed.trackId === blockedAlbum.tracks[0]!.recordingId
        || seed.trackId === blockedAlbum.tracks[1]!.recordingId
        || seed.trackId === collabAlbum.tracks[1]!.recordingId
      ))).toBe(true)
    })
  })
})
