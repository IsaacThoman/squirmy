import { HomeResponse, RadioPresets, RadioResponse } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { albums, likes, mediaFiles, plays, recordings, sonicAnalyses, sonicHints } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { createAsset, createPlay } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { presetRadio } from './presets.js'
import { WINDOW } from './ranking.js'

const available = vi.hoisted(() => new Set<string>())
vi.mock('../acquisition/coverage.js', async load => ({
  ...(await load<typeof import('../acquisition/coverage.js')>()),
  onDemandRecordings: async (ids: readonly string[]) => new Set(ids.filter(id => available.has(id))),
}))

describe('radio presets', () => {
  useTestDatabase()
  let app: FastifyInstance
  let headers: Record<string, string>
  let userId: string
  const mellow: string[] = []
  const artists = new Map<string, string>()
  const albumIds = new Map<string, string>()
  let explicit: string
  let loud: string
  let hit: string
  let forgotten: string

  beforeAll(async () => {
    app = await buildApp()
    const user = await signIn({ explicitRestricted: true })
    headers = user.headers
    userId = user.id

    for (let i = 0; i < WINDOW + 2; i++) {
      const artist = await createArtist()
      const album = await createAlbum({ artist, year: 1997, owned: true, tracks: [{ title: 'Quiet cut' }, { title: 'B-side' }] })
      const [primary, secondary] = album.tracks
      // Either a mood tag or measured sound is sufficient to seed the preset.
      await db.insert(sonicAnalyses).values({ fileId: primary!.fileId!, version: 1, energy: 0.25, bpm: 80, danceability: 0.45 })
      await db.update(mediaFiles).set({ tags: { moods: ['Chill'] } }).where(eq(mediaFiles.id, secondary!.fileId!))
      for (const track of album.tracks) {
        mellow.push(track.recordingId)
        artists.set(track.recordingId, artist.id)
        albumIds.set(track.recordingId, album.albumId)
      }
      if (i === 0) {
        hit = primary!.recordingId
        forgotten = secondary!.recordingId
        await db.insert(likes).values({ userId, entityType: 'artist', entityId: artist.id })
        await db.update(recordings).set({ popularity: 0.98 }).where(eq(recordings.id, hit))
        await db.update(recordings).set({ popularity: 0.04 }).where(eq(recordings.id, forgotten))
        await createPlay({ userId, recordingId: hit, minutesAgo: 60, completed: true })
        await createPlay({ userId, recordingId: hit, minutesAgo: 180, completed: true })
      }
    }
    const album = await createAlbum({ year: 2021, owned: true, tracks: [{ title: 'Power track' }] })
    const [power] = album.tracks
    loud = power!.recordingId
    await db.insert(sonicAnalyses).values({ fileId: power!.fileId!, version: 1, energy: 1, bpm: 150, danceability: 1 })
    const restricted = await createAlbum({ year: 1984, owned: true, tracks: [{ title: 'Restricted', explicit: true }] })
    const [banned] = restricted.tracks
    explicit = banned!.recordingId
    await db.insert(sonicAnalyses).values({ fileId: banned!.fileId!, version: 1, energy: 0.25, bpm: 80, danceability: 0.45 })
    await createAlbum({ year: 1970, owned: false })
  })

  afterAll(async () => app?.close())

  it('lists playable decades and keeps the decade queue within its release years', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/v1/radio/presets', headers })
    expect(body(list, RadioPresets)).toEqual({ decades: [2020, 1990] })
    const response = await app.inject({ method: 'POST', url: '/api/v1/radio/preset', headers, payload: { type: 'decade', decade: 1990 } })
    const radio = body(response, RadioResponse)
    expect(radio.context).toEqual({ type: 'radio', id: 'preset:decade:1990', title: '1990s' })
    expect(radio.tracks).toHaveLength(mellow.length)
    expect(radio.tracks.every(track => mellow.includes(track.trackId) && track.state === 'ready')).toBe(true)
  })

  it('keeps a mood on theme and applies the existing artist and album window', async () => {
    const radio = await presetRadio(userId, { type: 'mood', mood: 'chill' }, () => 0)
    const ids = radio.tracks.map(track => track.trackId)
    expect(ids).toHaveLength(mellow.length)
    expect(ids).not.toContain(explicit)
    expect(ids).not.toContain(loud)
    const first = ids.slice(0, WINDOW)
    expect(new Set(first.map(id => albumIds.get(id))).size).toBe(WINDOW)
    expect(first.every((id, index) => !index || artists.get(id) !== artists.get(first[index - 1]!))).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('leads Deep cuts with a saved artist’s forgotten song and excludes repeated recent plays', async () => {
    const radio = await presetRadio(userId, { type: 'deep-cuts' }, () => 0)
    const ids = radio.tracks.map(track => track.trackId)
    expect(ids[0]).toBe(forgotten)
    expect(ids).not.toContain(hit)
    expect(ids).not.toContain(explicit)
  })

  it('adds fetchable catalog tracks with a matching tempo only for users who may fetch them', async () => {
    const member = await signIn({ canAcquire: true, explicitRestricted: true })
    const album = await createAlbum({ owned: false, tracks: [{ title: 'Catalog match' }, { title: 'Unavailable match' }] })
    const [matching, unavailable] = album.tracks
    await db.insert(sonicHints).values(album.tracks.map(track => ({ recordingId: track.recordingId, deezerBpm: 80 })))
    available.add(matching!.recordingId)
    const radio = await presetRadio(member.id, { type: 'mood', mood: 'chill' }, () => 0)
    expect(radio.tracks[0]?.state).toBe('ready')
    expect(radio.tracks).toContainEqual({
      trackId: matching!.recordingId, albumId: album.albumId, durationMs: matching!.durationMs, state: 'preparing',
    })
    expect(radio.tracks.some(track => track.trackId === unavailable!.recordingId)).toBe(false)
    const local = await presetRadio(userId, { type: 'mood', mood: 'chill' }, () => 0)
    expect(local.tracks.every(track => track.state === 'ready')).toBe(true)
  })

  it('shows playable stations with stable opener art and resumes them from Jump back in', async () => {
    const art = await createAsset()
    await db.update(albums).set({ artworkAssetId: art.id }).where(eq(albums.id, albumIds.get(forgotten)!))
    const readHome = async (query: string) =>
      body(await app.inject({ url: `/api/v1/home?layout=personal&${query}`, headers }), HomeResponse)
    const stationsOf = async () => {
      const section = (await readHome('stations=true')).sections.find(section => section.kind === 'stations')
      expect(section?.title).toBe('Stations')
      return section?.stations ?? []
    }
    const stations = await stationsOf()
    expect(await stationsOf()).toEqual(stations)
    expect(stations.map(station => station.id)).toEqual([
      'preset:mood:focus', 'preset:mood:upbeat', 'preset:mood:energetic', 'preset:mood:chill', 'preset:mood:late_night',
      'preset:deep-cuts', 'preset:decade:2020', 'preset:decade:1990',
    ])
    expect(stations.find(station => station.id === 'preset:deep-cuts')).toMatchObject({ startTrackId: forgotten, artwork: { id: art.id } })
    expect(stations.find(station => station.id === 'preset:decade:2020')?.artwork).toBeNull()
    for (const station of stations) {
      const radio = body(await app.inject({ method: 'POST', url: '/api/v1/radio/preset', headers,
        payload: { ...station.preset, startTrackId: station.startTrackId },
      }), RadioResponse)
      expect(radio.context.id).toBe(station.id)
      expect(radio.tracks[0]?.trackId).toBe(station.startTrackId)
      expect(radio.tracks.some(track => track.trackId === explicit)).toBe(false)
    }
    const changed = body(await app.inject({ method: 'POST', url: '/api/v1/radio/preset', headers,
      payload: { type: 'mood', mood: 'chill', startTrackId: explicit },
    }), RadioResponse)
    expect(changed.tracks[0]?.trackId).not.toBe(explicit)
    await db.insert(plays).values({
      id: newId(), userId, recordingId: forgotten, albumId: albumIds.get(forgotten), startedAt: new Date(), msPlayed: 120_000,
      completed: true, contextType: 'radio', contextId: 'preset:deep-cuts',
    })
    const jump = (await readHome('stations=true')).sections.find(section => section.id === 'jump-back-in')
    expect(jump?.kind === 'items' && jump.items[0]).toMatchObject({ kind: 'station', station: { id: 'preset:deep-cuts' } })
    const legacy = (await readHome('')).sections
    expect(legacy.some(section => section.kind === 'stations')).toBe(false)
    expect(legacy.flatMap(section => section.kind === 'items' ? section.items : []).some(item => item.kind === 'station')).toBe(false)
  })

  it('rejects unknown presets and reports an empty decade', async () => {
    const invalid = await app.inject({ method: 'POST', url: '/api/v1/radio/preset', headers, payload: { type: 'decade', decade: 1993 } })
    expect(invalid.statusCode).toBe(400)
    const empty = await app.inject({ method: 'POST', url: '/api/v1/radio/preset', headers, payload: { type: 'decade', decade: 1980 } })
    expect(errorCode(empty, 409)).toBe('nothing_playable')
  })
})
