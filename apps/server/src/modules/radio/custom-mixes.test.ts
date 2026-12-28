import {
  CustomMixConfig,
  CustomMixRunList,
  HomeResponse,
  MixDetail,
  MixPage,
  MixPreview,
  MixSchedule,
  PlaylistSummary,
} from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db, getDb } from '../../database/client.js'
import {
  albums,
  artists,
  blockedArtists,
  blockedTracks,
  customMixes,
  externalIds,
  likes,
  mediaFiles,
  plays,
  ratings,
  recordings,
  sonicAnalyses,
  users,
} from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, signIn } from '../../test/api.js'
import { createAsset, createPlay } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { topArtistsQuery } from '../catalog/home-picks.js'
import { clearTrendingCache } from '../enrichment/chart.js'
import { deezer } from '../metadata/index.js'
import { savePlay } from '../sessions/plays.js'
import { VECTOR_LENGTH } from '../sonic/dsp/analyzer.js'
import { resetSonicIndex } from '../sonic/vectors.js'
import { listCustomMixes, runDueCustomMixes } from './custom-mixes.js'
import { computeNextRunAt } from './custom-schedule.js'
import { homeMixId, homeMostPlayedQuery } from './home-mixes.js'

const covered = vi.hoisted(() => new Set<string>())
const similarMap = vi.hoisted(() => new Map<string, { artistId: string; name: string; score: number }[]>())

vi.mock('../acquisition/coverage.js', () => ({
  onDemandRecordings: vi.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => covered.has(id)))),
  requestRecording: vi.fn(async () => {}),
}))
vi.mock('./similar.js', () => ({
  similarArtists: vi.fn(async (artistId: string) => similarMap.get(artistId) ?? []),
}))

const DAY_MS = 24 * 60 * 60_000

async function insertSonic(fileId: string, values: { bpm: number; energy: number; danceability: number; vector?: number[] }) {
  await db.insert(sonicAnalyses).values({
    fileId,
    version: 1,
    bpm: values.bpm,
    bpmConfidence: 0.9,
    key: 0,
    mode: 'major',
    keyStrength: 0.9,
    energy: values.energy,
    danceability: values.danceability,
    vector: values.vector ?? Array.from({ length: VECTOR_LENGTH }, (_, idx) => (idx === 0 ? values.energy : 0.1)),
  }).onConflictDoNothing()
}

describe('computeNextRunAt', () => {
  it('returns null for manual and paused schedules', () => {
    const base = new Date('2026-06-15T10:00:00Z')
    expect(computeNextRunAt(MixSchedule.parse({ cadence: 'manual' }), base)).toBeNull()
    expect(computeNextRunAt(MixSchedule.parse({ cadence: 'daily', paused: true }), base)).toBeNull()
    expect(computeNextRunAt(MixSchedule.parse({ cadence: 'weekly', paused: true }), base)).toBeNull()
  })

  it('computes daily schedules in UTC and IANA time zones', () => {
    const before = new Date('2026-06-15T05:30:00Z')
    expect(computeNextRunAt(MixSchedule.parse({ cadence: 'daily', hour: 6, timezone: 'UTC' }), before)?.toISOString())
      .toBe('2026-06-15T06:00:00.000Z')

    const after = new Date('2026-06-15T06:00:00Z')
    expect(computeNextRunAt(MixSchedule.parse({ cadence: 'daily', hour: 6, timezone: 'UTC' }), after)?.toISOString())
      .toBe('2026-06-16T06:00:00.000Z')

    // America/New_York in June is EDT (UTC-4): 06:00 local = 10:00 UTC.
    expect(computeNextRunAt(MixSchedule.parse({ cadence: 'daily', hour: 6, timezone: 'America/New_York' }), new Date('2026-06-15T09:00:00Z'))?.toISOString())
      .toBe('2026-06-15T10:00:00.000Z')

    // Asia/Tokyo is UTC+9: 06:00 local on June 16 = 21:00 UTC on June 15.
    expect(computeNextRunAt(MixSchedule.parse({ cadence: 'daily', hour: 6, timezone: 'Asia/Tokyo' }), new Date('2026-06-15T12:00:00Z'))?.toISOString())
      .toBe('2026-06-15T21:00:00.000Z')
  })

  it('computes weekly schedules across daysOfWeek and defaults empty list to Monday', () => {
    // 2026-06-15 is a Monday (1).
    const mondayMorning = new Date('2026-06-15T07:00:00Z')
    // Next Friday (5) at 06:00 UTC is 2026-06-19.
    expect(computeNextRunAt(MixSchedule.parse({ cadence: 'weekly', daysOfWeek: [5], hour: 6, timezone: 'UTC' }), mondayMorning)?.toISOString())
      .toBe('2026-06-19T06:00:00.000Z')
    // Empty daysOfWeek defaults to Monday -> next Monday is 2026-06-22.
    expect(computeNextRunAt(MixSchedule.parse({ cadence: 'weekly', daysOfWeek: [], hour: 6, timezone: 'UTC' }), mondayMorning)?.toISOString())
      .toBe('2026-06-22T06:00:00.000Z')
  })

  it('computes monthly schedules and falls back to UTC for invalid timezones', () => {
    // Before the 15th in the same month -> same month.
    expect(computeNextRunAt(MixSchedule.parse({ cadence: 'monthly', dayOfMonth: 15, hour: 8, timezone: 'UTC' }), new Date('2026-06-10T00:00:00Z'))?.toISOString())
      .toBe('2026-06-15T08:00:00.000Z')
    // After the 15th -> next month.
    expect(computeNextRunAt(MixSchedule.parse({ cadence: 'monthly', dayOfMonth: 15, hour: 8, timezone: 'UTC' }), new Date('2026-06-15T09:00:00Z'))?.toISOString())
      .toBe('2026-07-15T08:00:00.000Z')
    // Invalid timezone falls back to UTC.
    expect(computeNextRunAt(MixSchedule.parse({ cadence: 'daily', hour: 9, timezone: 'Not/A_Zone' }), new Date('2026-06-15T08:00:00Z'))?.toISOString())
      .toBe('2026-06-15T09:00:00.000Z')
  })
})

describe('custom mixes engine & API', () => {
  useTestDatabase()
  let app: FastifyInstance

  beforeAll(async () => {
    app = await buildApp()
    await updateServerSettings({ deezerEnabled: false })
  })

  afterAll(async () => {
    await app.close()
  })

  it('supports full CRUD, preview, Home your-mixes rail, isolation, and snapshot to playlist', async () => {
    const user = await signIn({ username: 'mix-owner', role: 'member' })
    const other = await signIn({ username: 'mix-other', role: 'member' })
    await db.update(users).set({ settings: { libraryIncludesServerMusic: true } }).where(eq(users.id, user.id))

    const art = await createAsset()
    const artistA = await createArtist({ name: 'Alpha Band' })
    const artistB = await createArtist({ name: 'Beta Singer' })
    const albA = await createAlbum({
      artist: artistA,
      title: 'Alpha LP',
      owned: true,
      tracks: Array.from({ length: 4 }, (_, i) => ({ title: `Alpha ${i + 1}`, durationMs: 200_000 })),
    })
    const albB = await createAlbum({
      artist: artistB,
      title: 'Beta LP',
      owned: true,
      tracks: Array.from({ length: 4 }, (_, i) => ({ title: `Beta ${i + 1}`, durationMs: 180_000 })),
    })
    await db.update(albums).set({ artworkAssetId: art.id, genres: ['Indie Rock'] }).where(eq(albums.id, albA.albumId))
    await db.update(albums).set({ artworkAssetId: art.id, genres: ['Ambient'] }).where(eq(albums.id, albB.albumId))

    const recipe = CustomMixConfig.parse({
      sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }],
      trackCount: 6,
      maxPerArtist: 4,
      maxPerAlbum: 4,
      cooldownRuns: 0,
    })

    // Preview does not persist any custom mix row.
    const previewRes = await app.inject({ method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers, payload: recipe })
    expect(previewRes.statusCode, previewRes.body).toBe(200)
    const preview = body(previewRes, MixPreview)
    expect(preview.trackCount).toBe(6)
    expect(preview.tracks).toHaveLength(6)
    expect(preview.durationMs).toBeGreaterThan(0)
    expect(await db.$count(customMixes, eq(customMixes.userId, user.id))).toBe(0)

    // Create custom mix.
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/mixes',
      headers: user.headers,
      payload: {
        name: 'My Blend',
        description: 'Hand-crafted rotation',
        config: recipe,
        schedule: { cadence: 'daily', hour: 7, timezone: 'UTC' },
      },
    })
    expect(createRes.statusCode, createRes.body).toBe(201)
    const created = body(createRes, MixDetail, 201)
    expect(created.name).toBe('My Blend')
    expect(created.description).toBe('Hand-crafted rotation')
    expect(created.custom).toBe(true)
    expect(created.liked).toBe(true)
    expect(created.tracks).toHaveLength(6)
    expect(created.config).toBeTruthy()
    expect(created.nextRunAt).toBeTruthy()

    // Lists under GET /mixes and Home `your-mixes`.
    const listRes = await app.inject({ url: '/api/v1/mixes', headers: user.headers })
    expect(listRes.statusCode).toBe(200)
    const page = body(listRes, MixPage)
    expect(page.items.map((m) => m.id)).toContain(created.id)

    const homeRes = await app.inject({ url: '/api/v1/home', headers: user.headers })
    expect(homeRes.statusCode).toBe(200)
    const homeData = body(homeRes, HomeResponse)
    const yourMixes = homeData.sections.find((s) => s.id === 'your-mixes')
    expect(yourMixes?.kind).toBe('items')
    if (yourMixes?.kind === 'items') {
      expect(yourMixes.items.some((item) => item.kind === 'mix' && item.mix.id === created.id)).toBe(true)
    }

    // Another user cannot see, update, refresh, or delete it.
    expect((await app.inject({ url: `/api/v1/mixes/${created.id}`, headers: other.headers })).statusCode).toBe(404)
    expect((await app.inject({ method: 'PATCH', url: `/api/v1/mixes/${created.id}`, headers: other.headers, payload: { name: 'Stolen' } })).statusCode).toBe(404)
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/mixes/${created.id}`, headers: other.headers })).statusCode).toBe(404)

    // Update config regenerates and archives the previous run; schedule updates nextRunAt.
    const updateRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/mixes/${created.id}`,
      headers: user.headers,
      payload: {
        name: 'Indie Only',
        config: { ...recipe, filters: { ...recipe.filters, includeGenres: ['Indie'] } },
        schedule: { cadence: 'manual' },
      },
    })
    expect(updateRes.statusCode, updateRes.body).toBe(200)
    const updated = body(updateRes, MixDetail)
    expect(updated.name).toBe('Indie Only')
    expect(updated.nextRunAt).toBeNull()
    expect(updated.tracks.every((t) => albA.tracks.some((a) => a.recordingId === t.id))).toBe(true)

    const runsAfterUpdate = body(await app.inject({ url: `/api/v1/mixes/${created.id}/runs`, headers: user.headers }), CustomMixRunList)
    expect(runsAfterUpdate.items).toHaveLength(1)
    expect(runsAfterUpdate.items[0]!.trackCount).toBe(6)

    // Snapshot custom mix to a static playlist.
    const snapRes = await app.inject({
      method: 'POST',
      url: `/api/v1/mixes/${created.id}/snapshot`,
      headers: user.headers,
      payload: { name: 'Indie Snapshot' },
    })
    expect(snapRes.statusCode, snapRes.body).toBe(201)
    const snap = body(snapRes, PlaylistSummary, 201)
    expect(snap.name).toBe('Indie Snapshot')
    expect(snap.trackCount).toBe(updated.tracks.length)

    // Snapshot a built-in system mix (Most played) as well.
    await createPlay({ userId: user.id, recordingId: albA.tracks[0]!.recordingId, albumId: albA.albumId, completed: true })
    const mostPlayedId = homeMixId(user.id, 'most-played')
    const sysSnapRes = await app.inject({
      method: 'POST',
      url: `/api/v1/mixes/${mostPlayedId}/snapshot`,
      headers: user.headers,
      payload: {},
    })
    expect(sysSnapRes.statusCode, sysSnapRes.body).toBe(201)
    const sysSnap = body(sysSnapRes, PlaylistSummary, 201)
    expect(sysSnap.name).toBe('Most played')
    expect(sysSnap.trackCount).toBe(1)

    // Delete custom mix.
    const delRes = await app.inject({ method: 'DELETE', url: `/api/v1/mixes/${created.id}`, headers: user.headers })
    expect(delRes.statusCode).toBe(200)
    expect((await app.inject({ url: `/api/v1/mixes/${created.id}`, headers: user.headers })).statusCode).toBe(404)
  })

  it('resolves library (favorites/deepCuts/unheard), discover, releases, history, seeds, recentlyAdded and trending sources', async () => {
    const user = await signIn({ username: 'sources-user', role: 'admin' })
    await db.update(users).set({ settings: { libraryIncludesServerMusic: true } }).where(eq(users.id, user.id))

    const favArtist = await createArtist({ name: 'Fav Artist' })
    const simArtist = await createArtist({ name: 'Similar New Artist' })
    const oldArtist = await createArtist({ name: 'Throwback Artist' })
    const seedArtist = await createArtist({ name: 'Seed Electronic' })
    await db.update(artists).set({ genres: ['Dream Pop'] }).where(eq(artists.id, favArtist.id))
    await db.update(artists).set({ genres: ['Dream Pop'] }).where(eq(artists.id, simArtist.id))
    await db.update(artists).set({ genres: ['Synthwave'] }).where(eq(artists.id, seedArtist.id))

    similarMap.set(favArtist.id, [{ artistId: simArtist.id, name: simArtist.name, score: 0.92 }])

    const favAlbum = await createAlbum({
      artist: favArtist,
      title: 'Fav Album',
      year: 2023,
      owned: true,
      tracks: [
        { title: 'Hit Track' },
        { title: 'Deep Cut 1' },
        { title: 'Deep Cut 2' },
      ],
    })
    const simAlbum = await createAlbum({
      artist: simArtist,
      title: 'New Discovery LP',
      year: 2024,
      owned: true,
      tracks: [{ title: 'Discovery 1' }, { title: 'Discovery 2' }],
    })
    // Recent album & single by favArtist for releases source.
    const recentDate = new Date(Date.now() - 10 * DAY_MS).toISOString().slice(0, 10)
    const recentAlbum = await createAlbum({
      artist: favArtist,
      title: 'Brand New LP',
      year: new Date().getUTCFullYear(),
      type: 'album',
      owned: true,
      tracks: [{ title: 'Fresh LP Track' }],
    })
    const recentSingle = await createAlbum({
      artist: favArtist,
      title: 'Brand New Single',
      year: new Date().getUTCFullYear(),
      type: 'single',
      owned: true,
      tracks: [{ title: 'Fresh Single Track' }],
    })
    await db.update(albums).set({ releaseDate: recentDate }).where(eq(albums.id, recentAlbum.albumId))
    await db.update(albums).set({ releaseDate: recentDate }).where(eq(albums.id, recentSingle.albumId))

    const throwbackAlbum = await createAlbum({
      artist: oldArtist,
      title: 'Throwback LP',
      year: 2020,
      owned: true,
      tracks: [{ title: 'Forgotten Gem' }, { title: 'Recent Replay' }],
    })
    const seedAlbum = await createAlbum({
      artist: seedArtist,
      title: 'Synth Seed LP',
      year: 2024,
      owned: true,
      tracks: [{ title: 'Synth 1' }, { title: 'Synth 2' }],
    })
    await db.update(albums).set({ genres: ['Synthwave'] }).where(eq(albums.id, seedAlbum.albumId))

    // Plays: Hit Track played 4 times recently (makes favArtist familiar >= 2 plays & Hit Track a favorite).
    for (let i = 0; i < 4; i++) {
      await createPlay({ userId: user.id, recordingId: favAlbum.tracks[0]!.recordingId, albumId: favAlbum.albumId, completed: true, minutesAgo: (i + 1) * 60 })
    }
    // Like Hit Track.
    await db.insert(likes).values({ userId: user.id, entityType: 'recording', entityId: favAlbum.tracks[0]!.recordingId })
    // Forgotten Gem played 3 times 90 days ago, never in last 60 days.
    for (let i = 0; i < 3; i++) {
      await createPlay({ userId: user.id, recordingId: throwbackAlbum.tracks[0]!.recordingId, albumId: throwbackAlbum.albumId, completed: true, minutesAgo: (90 + i) * 24 * 60 })
    }
    // Recent Replay played yesterday.
    await createPlay({ userId: user.id, recordingId: throwbackAlbum.tracks[1]!.recordingId, albumId: throwbackAlbum.albumId, completed: true, minutesAgo: 24 * 60 })

    // Mark an older file added_at to test recentlyAdded window.
    await db.update(mediaFiles).set({ addedAt: new Date(Date.now() - 120 * DAY_MS) }).where(eq(mediaFiles.albumId, throwbackAlbum.albumId))

    // 1. Library favorites
    const favPreview = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'favorites' }], trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(favPreview.tracks.map((t) => t.id)).toContain(favAlbum.tracks[0]!.recordingId)
    expect(favPreview.tracks.map((t) => t.id)).not.toContain(simAlbum.tracks[0]!.recordingId)

    // 2. Library deepCuts (<= 1 play by liked/played artist)
    const deepPreview = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'deepCuts' }], trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(deepPreview.tracks.map((t) => t.id)).toContain(favAlbum.tracks[1]!.recordingId)
    expect(deepPreview.tracks.map((t) => t.id)).not.toContain(favAlbum.tracks[0]!.recordingId)

    // 3. Library unheard (0 plays)
    const unheardPreview = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'unheard' }], trackCount: 20, maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(unheardPreview.tracks.map((t) => t.id)).toContain(simAlbum.tracks[0]!.recordingId)
    expect(unheardPreview.tracks.map((t) => t.id)).not.toContain(favAlbum.tracks[0]!.recordingId)

    // 4. Discover with familiarity: 'new' excludes familiar favArtist (>= 2 plays) and picks simArtist.
    const discoverNew = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'discover', weight: 100, familiarity: 'new' }], trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(discoverNew.tracks.map((t) => t.id)).toContain(simAlbum.tracks[0]!.recordingId)
    expect(discoverNew.tracks.every((t) => t.artists[0]?.id !== favArtist.id)).toBe(true)

    // 5. Releases respects windowDays and includeSingles: false vs true.
    const releasesNoSingles = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'releases', weight: 100, windowDays: 30, includeSingles: false }], trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(releasesNoSingles.tracks.map((t) => t.id)).toEqual([recentAlbum.tracks[0]!.recordingId])

    const releasesWithSingles = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'releases', weight: 100, windowDays: 30, includeSingles: true }], trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(releasesWithSingles.tracks.map((t) => t.id)).toContain(recentSingle.tracks[0]!.recordingId)

    // 6. History rediscover picks Forgotten Gem and skips Recent Replay.
    const rediscoverPreview = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'history', weight: 100, mode: 'rediscover', lookbackDays: 180, notPlayedInDays: 60 }], trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(rediscoverPreview.tracks.map((t) => t.id)).toEqual([throwbackAlbum.tracks[0]!.recordingId])

    // 7. History mostPlayed ranks Hit Track first.
    const mostPlayedPreview = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'history', weight: 100, mode: 'mostPlayed', lookbackDays: 30 }], trackCount: 10, order: 'mostPlayed', maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(mostPlayedPreview.tracks[0]?.id).toBe(favAlbum.tracks[0]!.recordingId)

    // 8. Seeds (strict mode by artist/genre)
    const strictSeeds = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'seeds', weight: 100, artists: [seedArtist.id], genres: ['synthwave'], mode: 'strict' }], trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(strictSeeds.tracks.map((t) => t.id).sort()).toEqual(seedAlbum.tracks.map((t) => t.recordingId).sort())

    // 9. Seeds (sonic mode) finds sonically close track.
    await insertSonic(seedAlbum.tracks[0]!.fileId!, { bpm: 120, energy: 0.8, danceability: 0.8, vector: Array.from({ length: VECTOR_LENGTH }, () => 1) })
    await insertSonic(simAlbum.tracks[0]!.fileId!, { bpm: 121, energy: 0.78, danceability: 0.79, vector: Array.from({ length: VECTOR_LENGTH }, () => 0.99) })
    await insertSonic(favAlbum.tracks[0]!.fileId!, { bpm: 70, energy: 0.1, danceability: 0.1, vector: Array.from({ length: VECTOR_LENGTH }, () => -1) })
    resetSonicIndex()
    const sonicSeeds = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'seeds', weight: 100, tracks: [seedAlbum.tracks[0]!.recordingId], mode: 'sonic' }], trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(sonicSeeds.tracks.map((t) => t.id)).toContain(simAlbum.tracks[0]!.recordingId)

    // 10. Recently added excludes throwbackAlbum (120 days old) when windowDays = 30.
    const recentAdded = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'recentlyAdded', weight: 100, windowDays: 30 }], trackCount: 20, order: 'recentlyAdded', maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(recentAdded.tracks.map((t) => t.id)).not.toContain(throwbackAlbum.tracks[0]!.recordingId)
    expect(recentAdded.tracks.map((t) => t.id)).toContain(seedAlbum.tracks[0]!.recordingId)

    // 11. Trending fallback when Deezer is off (uses server popularity / play counts).
    await db.update(recordings).set({ popularity: 0.98 }).where(eq(recordings.id, seedAlbum.tracks[0]!.recordingId))
    const trendingFallback = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'trending', weight: 100, scope: 'global' }], trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(trendingFallback.tracks.length).toBeGreaterThan(0)
    expect(trendingFallback.tracks.map((t) => t.id)).toContain(favAlbum.tracks[0]!.recordingId)

    // 12. Trending with mocked Deezer chart + genre resolution.
    await updateServerSettings({ deezerEnabled: true })
    clearTrendingCache()
    await db.insert(externalIds).values({
      provider: 'deezer', entityType: 'recording', externalId: '999001', entityId: seedAlbum.tracks[1]!.recordingId,
    }).onConflictDoNothing()
    const genresSpy = vi.spyOn(deezer, 'getGenres').mockResolvedValue([
      { id: 0, name: 'All' },
      { id: 106, name: 'Electro' },
    ])
    const chartSpy = vi.spyOn(deezer, 'getChartTracks').mockResolvedValue([
      {
        id: 999001,
        title: 'Synth 2',
        durationMs: 181_000,
        explicit: false,
        rank: 950_000,
        isrc: null,
        artist: { id: 12345, name: seedArtist.name },
        artists: [{ id: 12345, name: seedArtist.name }],
        album: { id: 54321, title: 'Synth Seed LP', coverUrl: null },
        discNumber: 1,
        trackNumber: 2,
        link: 'https://www.deezer.com/track/999001',
      },
    ])
    try {
      const trendingDeezer = body(await app.inject({
        method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
        payload: { sources: [{ kind: 'trending', weight: 100, scope: 'genre', genre: 'Electro' }], trackCount: 5, maxPerArtist: 5, maxPerAlbum: 5 },
      }), MixPreview)
      expect(chartSpy).toHaveBeenCalledWith({ genreId: 106, limit: 80 })
      expect(trendingDeezer.tracks.map((t) => t.id)).toContain(seedAlbum.tracks[1]!.recordingId)
    } finally {
      genresSpy.mockRestore()
      chartSpy.mockRestore()
      await updateServerSettings({ deezerEnabled: false })
      clearTrendingCache()
    }
  })

  it('applies all MixFilters including genres, year, likes, rating, lossless, duration, sonic, explicit and blocked', async () => {
    const user = await signIn({ username: 'filter-user', role: 'member' })
    await db.update(users).set({ settings: { libraryIncludesServerMusic: true, allowExplicit: false } }).where(eq(users.id, user.id))

    const okArtist = await createArtist({ name: 'Good Artist' })
    const blockedArt = await createArtist({ name: 'Blocked Artist' })
    await db.insert(blockedArtists).values({ userId: user.id, artistId: blockedArt.id })

    const albumOk = await createAlbum({
      artist: okArtist,
      title: 'Golden Era',
      year: 2015,
      owned: true,
      tracks: [
        { title: 'Clean Lossless Fast', durationMs: 210_000, explicit: false },
        { title: 'Explicit Song', durationMs: 210_000, explicit: true },
        { title: 'Blocked Song', durationMs: 210_000, explicit: false },
        { title: 'Too Short', durationMs: 45_000, explicit: false },
        { title: 'Unanalyzed Song', durationMs: 210_000, explicit: false },
      ],
    })
    const albumOld = await createAlbum({
      artist: okArtist,
      title: '1980s Metal',
      year: 1985,
      owned: true,
      tracks: [{ title: 'Old Lossy Slow', durationMs: 220_000 }],
    })
    const albumBlocked = await createAlbum({
      artist: blockedArt,
      title: 'Blocked LP',
      year: 2015,
      owned: true,
      tracks: [{ title: 'Should Never Appear', durationMs: 210_000 }],
    })

    await db.update(albums).set({ genres: ['Indie Pop'] }).where(eq(albums.id, albumOk.albumId))
    await db.update(albums).set({ genres: ['Heavy Metal'] }).where(eq(albums.id, albumOld.albumId))
    await db.update(albums).set({ genres: ['Indie Pop'] }).where(eq(albums.id, albumBlocked.albumId))

    await db.update(mediaFiles).set({ lossless: true }).where(eq(mediaFiles.id, albumOk.tracks[0]!.fileId!))
    await db.update(mediaFiles).set({ lossless: false }).where(eq(mediaFiles.id, albumOld.tracks[0]!.fileId!))
    await db.insert(blockedTracks).values({ userId: user.id, recordingId: albumOk.tracks[2]!.recordingId })
    await db.insert(likes).values({ userId: user.id, entityType: 'recording', entityId: albumOk.tracks[0]!.recordingId })
    await db.insert(ratings).values({ userId: user.id, entityType: 'recording', entityId: albumOk.tracks[0]!.recordingId, rating: 5 })

    await insertSonic(albumOk.tracks[0]!.fileId!, { bpm: 128, energy: 0.85, danceability: 0.75 })
    await insertSonic(albumOld.tracks[0]!.fileId!, { bpm: 80, energy: 0.25, danceability: 0.2 })

    // Without sonic filters, Unanalyzed Song is included (while explicit & blocked are excluded).
    const baseRes = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: {
        sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }],
        filters: { includeGenres: ['indie'], excludeGenres: ['metal'], yearFrom: 2010, yearTo: 2020, durationMinSec: 120, durationMaxSec: 300 },
        trackCount: 10, maxPerArtist: 10, maxPerAlbum: 10,
      },
    }), MixPreview)
    expect(baseRes.tracks.map((t) => t.id).sort()).toEqual([
      albumOk.tracks[0]!.recordingId,
      albumOk.tracks[4]!.recordingId,
    ].sort())

    // With sonic + likedOnly + minRating + losslessOnly, only Clean Lossless Fast survives (Unanalyzed excluded).
    const strictRes = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: {
        sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }],
        filters: {
          likedOnly: true,
          minRating: 4,
          losslessOnly: true,
          bpmMin: 110,
          bpmMax: 140,
          energyMin: 0.7,
          danceabilityMin: 0.6,
        },
        trackCount: 10, maxPerArtist: 10, maxPerAlbum: 10,
      },
    }), MixPreview)
    expect(strictRes.tracks.map((t) => t.id)).toEqual([albumOk.tracks[0]!.recordingId])
  })

  it('enforces variety caps, repeat cooldown across refreshes, run history and restore', async () => {
    const user = await signIn({ username: 'variety-user', role: 'member' })
    await db.update(users).set({ settings: { libraryIncludesServerMusic: true } }).where(eq(users.id, user.id))

    const createdArtists = await Promise.all(Array.from({ length: 6 }, (_, i) => createArtist({ name: `Variety Artist ${i + 1}` })))
    for (const [idx, art] of createdArtists.entries()) {
      await createAlbum({
        artist: art,
        title: `Variety LP ${idx + 1}-A`,
        owned: true,
        tracks: [{ title: `A1` }, { title: `A2` }, { title: `A3` }],
      })
      await createAlbum({
        artist: art,
        title: `Variety LP ${idx + 1}-B`,
        owned: true,
        tracks: [{ title: `B1` }, { title: `B2` }],
      })
    }

    // maxPerArtist: 1, maxPerAlbum: 1, trackCount: 5, cooldownRuns: 1
    const createRes = await app.inject({
      method: 'POST', url: '/api/v1/mixes', headers: user.headers,
      payload: {
        name: 'Fresh Rotation',
        config: {
          sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }],
          trackCount: 5,
          maxPerArtist: 1,
          maxPerAlbum: 1,
          cooldownRuns: 1,
          order: 'shuffle',
        },
        schedule: { cadence: 'manual' },
      },
    })
    expect(createRes.statusCode, createRes.body).toBe(201)
    const run1 = body(createRes, MixDetail, 201)
    expect(run1.tracks).toHaveLength(5)
    // Verify variety caps: 5 distinct artists and 5 distinct albums.
    expect(new Set(run1.tracks.map((t) => t.artists[0]?.id)).size).toBe(5)
    expect(new Set(run1.tracks.map((t) => t.album?.id)).size).toBe(5)

    // Refresh: with 30 tracks and cooldownRuns: 1, the 5 tracks from run1 should be avoided!
    const refreshRes = await app.inject({ method: 'POST', url: `/api/v1/mixes/${run1.id}/refresh`, headers: user.headers })
    expect(refreshRes.statusCode, refreshRes.body).toBe(200)
    const run2 = body(refreshRes, MixDetail)
    expect(run2.tracks).toHaveLength(5)
    const run1Ids = new Set(run1.tracks.map((t) => t.id))
    expect(run2.tracks.some((t) => run1Ids.has(t.id))).toBe(false)

    // Run history lists run1.
    const runsList = body(await app.inject({ url: `/api/v1/mixes/${run1.id}/runs`, headers: user.headers }), CustomMixRunList)
    expect(runsList.items).toHaveLength(1)
    const archivedRunId = runsList.items[0]!.id

    // Restore archived run1 swaps run1 back in and archives run2.
    const restoreRes = await app.inject({
      method: 'POST',
      url: `/api/v1/mixes/${run1.id}/runs/${archivedRunId}/restore`,
      headers: user.headers,
    })
    expect(restoreRes.statusCode, restoreRes.body).toBe(200)
    const restored = body(restoreRes, MixDetail)
    expect(restored.tracks.map((t) => t.id)).toEqual(run1.tracks.map((t) => t.id))

    const runsAfterRestore = body(await app.inject({ url: `/api/v1/mixes/${run1.id}/runs`, headers: user.headers }), CustomMixRunList)
    expect(runsAfterRestore.items).toHaveLength(1)
    expect(runsAfterRestore.items[0]!.trackCount).toBe(5)
  })

  it('marks plays from taste-excluded mixes with exclude_from_taste and ignores them in taste queries while keeping history', async () => {
    const user = await signIn({ username: 'taste-user', role: 'member' })
    await db.update(users).set({ settings: { libraryIncludesServerMusic: true } }).where(eq(users.id, user.id))

    const focusArtist = await createArtist({ name: 'White Noise Focus' })
    const normalArtist = await createArtist({ name: 'Normal Favorite' })
    const focusAlbum = await createAlbum({ artist: focusArtist, title: 'Rain Sounds', owned: true, tracks: [{ title: 'Heavy Rain' }] })
    const normalAlbum = await createAlbum({ artist: normalArtist, title: 'Great LP', owned: true, tracks: [{ title: 'Great Song' }] })

    const mix = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes', headers: user.headers,
      payload: {
        name: 'Sleep Focus',
        config: {
          sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }],
          trackCount: 5,
          excludeFromTaste: true,
        },
        schedule: { cadence: 'manual' },
      },
    }), MixDetail, 201)

    // Play from the taste-excluded mix via savePlay.
    for (let i = 0; i < 3; i++) {
      await savePlay(user.id, {
        id: newId(),
        entryId: newId(),
        recordingId: focusAlbum.tracks[0]!.recordingId,
        albumId: focusAlbum.albumId,
        context: { type: 'mix', id: mix.id },
        deviceId: 'dev-1',
        durationMs: 180_000,
        startedAt: Date.now() - (i + 1) * 60_000,
        msPlayed: 150_000,
        countedTo: Date.now(),
      })
    }
    // Play from normal album context.
    await savePlay(user.id, {
      id: newId(),
      entryId: newId(),
      recordingId: normalAlbum.tracks[0]!.recordingId,
      albumId: normalAlbum.albumId,
      context: { type: 'album', id: normalAlbum.albumId },
      deviceId: 'dev-1',
      durationMs: 180_000,
      startedAt: Date.now() - 10_000,
      msPlayed: 150_000,
      countedTo: Date.now(),
    })

    // Check DB column directly.
    const focusPlays = await db.select().from(plays).where(eq(plays.recordingId, focusAlbum.tracks[0]!.recordingId))
    expect(focusPlays).toHaveLength(3)
    expect(focusPlays.every((p) => p.excludeFromTaste)).toBe(true)

    const normalPlays = await db.select().from(plays).where(eq(plays.recordingId, normalAlbum.tracks[0]!.recordingId))
    expect(normalPlays).toHaveLength(1)
    expect(normalPlays[0]!.excludeFromTaste).toBe(false)

    // Taste queries (Most played, Home top artists, history mostPlayed source) exclude the focus track.
    const mostPlayedRows = await db.execute<{ id: string }>(homeMostPlayedQuery(user.id))
    expect(mostPlayedRows.map((r) => r.id)).toEqual([normalAlbum.tracks[0]!.recordingId])

    const topArtists = await db.execute<{ id: string }>(topArtistsQuery(user.id))
    expect(topArtists.map((r) => r.id)).toEqual([normalArtist.id])

    const historySourcePreview = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'history', weight: 100, mode: 'mostPlayed', lookbackDays: 30 }], trackCount: 10 },
    }), MixPreview)
    expect(historySourcePreview.tracks.map((t) => t.id)).toEqual([normalAlbum.tracks[0]!.recordingId])

    // Raw GET /me/history still shows the focus play!
    const historyRes = await app.inject({ url: '/api/v1/me/history', headers: user.headers })
    expect(historyRes.statusCode).toBe(200)
    const historyJson = historyRes.json() as { items: { track: { id: string } }[] }
    expect(historyJson.items.map((item) => item.track.id)).toContain(focusAlbum.tracks[0]!.recordingId)
  })

  it('refreshes due mixes in runDueCustomMixes and advances nextRunAt', async () => {
    const user = await signIn({ username: 'sched-user', role: 'member' })
    await db.update(users).set({ settings: { libraryIncludesServerMusic: true } }).where(eq(users.id, user.id))
    const artist = await createArtist({ name: 'Sched Artist' })
    await createAlbum({
      artist,
      title: 'Sched LP',
      owned: true,
      tracks: Array.from({ length: 6 }, (_, i) => ({ title: `Sched ${i + 1}` })),
    })

    const created = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes', headers: user.headers,
      payload: {
        name: 'Daily Scheduled',
        config: { sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }], trackCount: 5, maxPerArtist: 5, maxPerAlbum: 5 },
        schedule: { cadence: 'daily', hour: 6, timezone: 'UTC' },
      },
    }), MixDetail, 201)

    // Backdate nextRunAt so it is due now.
    const past = new Date(Date.now() - 60_000)
    await db.update(customMixes).set({ nextRunAt: past, generatedAt: new Date(Date.now() - DAY_MS) }).where(eq(customMixes.id, created.id))

    const now = new Date()
    const result = await runDueCustomMixes(now)
    expect(result.refreshed).toBeGreaterThanOrEqual(1)
    expect(result.failed).toBe(0)

    const [after] = await db.select().from(customMixes).where(eq(customMixes.id, created.id))
    expect(after!.nextRunAt!.getTime()).toBeGreaterThan(now.getTime())
    expect(after!.lastRunError).toBeNull()
    expect(after!.generatedAt.getTime()).toBeGreaterThanOrEqual(now.getTime() - 1000)

    // Running again immediately does not re-run it.
    const second = await runDueCustomMixes(now)
    expect(second.refreshed).toBe(0)
  })

  it('respects availability owned vs playable for requesters and non-requesters', async () => {
    const requester = await signIn({ username: 'req-user', role: 'admin' })
    const member = await signIn({ username: 'mem-user', role: 'member' })
    await db.update(users).set({ settings: { libraryIncludesServerMusic: false } }).where(sql`${users.id} in (${requester.id}, ${member.id})`)

    const artist = await createArtist({ name: 'Avail Artist' })
    const ownedAlb = await createAlbum({ artist, title: 'Owned LP', owned: true, tracks: [{ title: 'Owned 1' }] })
    const remoteAlb = await createAlbum({ artist, title: 'Remote LP', owned: false, tracks: [{ title: 'OnDemand 1' }] })
    covered.add(remoteAlb.tracks[0]!.recordingId)
    await db.insert(likes).values([
      { userId: requester.id, entityType: 'album', entityId: ownedAlb.albumId },
      { userId: requester.id, entityType: 'album', entityId: remoteAlb.albumId },
      { userId: member.id, entityType: 'album', entityId: ownedAlb.albumId },
      { userId: member.id, entityType: 'album', entityId: remoteAlb.albumId },
    ])

    // Requester with playable gets both owned and on-demand.
    const reqPlayable = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: requester.headers,
      payload: {
        sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }],
        filters: { availability: 'playable' },
        trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5,
      },
    }), MixPreview)
    expect(reqPlayable.tracks.map((t) => t.id)).toContain(ownedAlb.tracks[0]!.recordingId)
    expect(reqPlayable.tracks.map((t) => t.id)).toContain(remoteAlb.tracks[0]!.recordingId)

    // Requester with owned gets only owned.
    const reqOwned = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: requester.headers,
      payload: {
        sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }],
        filters: { availability: 'owned' },
        trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5,
      },
    }), MixPreview)
    expect(reqOwned.tracks.map((t) => t.id)).toContain(ownedAlb.tracks[0]!.recordingId)
    expect(reqOwned.tracks.map((t) => t.id)).not.toContain(remoteAlb.tracks[0]!.recordingId)

    // Non-requester even with availability: playable only gets owned.
    const memPlayable = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: member.headers,
      payload: {
        sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }],
        filters: { availability: 'playable' },
        trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5,
      },
    }), MixPreview)
    expect(memPlayable.tracks.map((t) => t.id)).toContain(ownedAlb.tracks[0]!.recordingId)
    expect(memPlayable.tracks.map((t) => t.id)).not.toContain(remoteAlb.tracks[0]!.recordingId)
  })

  it('scopes personal library all, unheard, and deepCuts when libraryIncludesServerMusic is false', async () => {
    const user = await signIn({ username: 'personal-lib-user', role: 'member' })
    await db.update(users).set({ settings: { libraryIncludesServerMusic: false } }).where(eq(users.id, user.id))

    const likedArtist = await createArtist({ name: 'Personal Fav Artist' })
    const otherArtist = await createArtist({ name: 'Server Only Artist' })
    const likedAlb = await createAlbum({
      artist: likedArtist,
      title: 'Personal LP',
      owned: true,
      tracks: [{ title: 'Played Hit' }, { title: 'Personal Deep Cut' }],
    })
    const serverOnlyAlb = await createAlbum({
      artist: otherArtist,
      title: 'Unliked Server LP',
      owned: true,
      tracks: [{ title: 'Server Track 1' }, { title: 'Server Track 2' }],
    })

    await db.insert(likes).values({ userId: user.id, entityType: 'album', entityId: likedAlb.albumId })
    for (let i = 0; i < 3; i++) {
      await createPlay({
        userId: user.id,
        recordingId: likedAlb.tracks[0]!.recordingId,
        albumId: likedAlb.albumId,
        completed: true,
        minutesAgo: (i + 1) * 30,
      })
    }

    const allRes = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }], trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(allRes.tracks.map((t) => t.id).sort()).toEqual(likedAlb.tracks.map((t) => t.recordingId).sort())
    expect(allRes.tracks.some((t) => serverOnlyAlb.tracks.some((s) => s.recordingId === t.id))).toBe(false)

    const unheardRes = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'unheard' }], trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(unheardRes.tracks.map((t) => t.id)).toEqual([likedAlb.tracks[1]!.recordingId])

    const deepCutsRes = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'deepCuts' }], trackCount: 10, maxPerArtist: 5, maxPerAlbum: 5 },
    }), MixPreview)
    expect(deepCutsRes.tracks.map((t) => t.id)).toEqual([likedAlb.tracks[1]!.recordingId])
  })

  it('reproduces the exact previewed tracklist when creating a custom mix with the preview seed and pushes sonic bounds into SQL', async () => {
    const user = await signIn({ username: 'seed-match-user', role: 'member' })
    const calmArtist = await createArtist({ name: 'Calm Seed Artist' })
    const loudArtist = await createArtist({ name: 'Loud Seed Artist' })
    const calmAlb = await createAlbum({
      artist: calmArtist,
      title: 'Calm LP',
      owned: true,
      tracks: Array.from({ length: 10 }, (_, i) => ({ title: `Calm Cut ${i + 1}`, durationMs: 200_000 })),
    })
    const loudAlb = await createAlbum({
      artist: loudArtist,
      title: 'Loud LP',
      owned: true,
      tracks: Array.from({ length: 10 }, (_, i) => ({ title: `Loud Cut ${i + 1}`, durationMs: 200_000 })),
    })
    for (const track of calmAlb.tracks) {
      await insertSonic(track.fileId!, { bpm: 92, energy: 0.25, danceability: 0.4 })
    }
    for (const track of loudAlb.tracks) {
      await insertSonic(track.fileId!, { bpm: 145, energy: 0.88, danceability: 0.8 })
    }

    const config = {
      sources: [{ kind: 'library' as const, weight: 100, scope: 'server' as const, focus: 'all' as const }],
      filters: { energyMax: 0.4 },
      trackCount: 10,
      order: 'shuffle' as const,
      maxPerArtist: 10,
      maxPerAlbum: 10,
    }

    const preview = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers, payload: config,
    }), MixPreview)
    expect(preview.seed).toBeDefined()
    expect(preview.tracks).toHaveLength(10)
    expect(preview.tracks.some((t) => calmAlb.tracks.some((c) => c.recordingId === t.id))).toBe(true)
    expect(preview.tracks.some((t) => loudAlb.tracks.some((l) => l.recordingId === t.id))).toBe(false)

    const created = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes', headers: user.headers,
      payload: { name: 'Seeded Calm Mix', config, seed: preview.seed },
    }), MixDetail, 201)
    expect(created.tracks.map((t) => t.id)).toEqual(preview.tracks.map((t) => t.id))
  })

  it('slices custom mix rows before hydrating summaries when limit is passed and on GET /home', async () => {
    const user = await signIn({ username: 'limit-custom-mix-user', role: 'member' })
    const albumsCreated = await Promise.all(Array.from({ length: 25 }, async (_, i) => {
      const artist = await createArtist({ name: `Limit Mix Artist ${i}` })
      const album = await createAlbum({ artist, title: `Limit Mix Album ${i}`, owned: true, tracks: [{ title: `Track ${i}` }] })
      await db.update(albums).set({ artworkAssetId: (await createAsset()).id }).where(eq(albums.id, album.albumId))
      return { artist, album }
    }))
    const baseTime = Date.now() - 100_000
    const config = CustomMixConfig.parse({ sources: [{ kind: 'library', weight: 100 }] })
    const mixRows = albumsCreated.map(({ artist, album }, i) => ({
      id: newId(),
      userId: user.id,
      name: `Mix ${String(i).padStart(2, '0')}`,
      description: null,
      config,
      schedule: MixSchedule.parse({ cadence: 'manual' }),
      artistIds: [artist.id],
      tracks: [{ id: album.tracks[0]!.recordingId, albumId: album.albumId, durationMs: 180_000 }],
      generatedAt: new Date(baseTime + i * 1000),
      nextRunAt: null,
      lastRunError: null,
      createdAt: new Date(baseTime + i * 1000),
      updatedAt: new Date(baseTime + i * 1000),
    }))
    await db.insert(customMixes).values(mixRows)

    const empty = await listCustomMixes(user.id, { limit: 0 })
    expect(empty).toEqual({ items: [], nextCursor: null })

    const execute = vi.spyOn(getDb(), 'execute')
    try {
      const limited = await listCustomMixes(user.id, { limit: 5 })
      expect(limited.items.map((item) => item.name)).toEqual(['Mix 24', 'Mix 23', 'Mix 22', 'Mix 21', 'Mix 20'])
      // Hydration queries must never mention albums from mixes beyond the limit.
      const serializedCalls = execute.mock.calls.map(([query]) => JSON.stringify(query)).join('\n')
      expect(serializedCalls).toContain(albumsCreated[24]!.album.albumId)
      expect(serializedCalls).not.toContain(albumsCreated[0]!.album.albumId)
    } finally {
      execute.mockRestore()
    }

    // Without limit, all 25 custom mixes are returned newest first.
    const all = await listCustomMixes(user.id)
    expect(all.items).toHaveLength(25)
    expect(all.items[0]!.name).toBe('Mix 24')
    expect(all.items[24]!.name).toBe('Mix 00')

    // GET /home passes the rail limit (20) so it never hydrates older custom mixes.
    const homeExecute = vi.spyOn(getDb(), 'execute')
    try {
      const res = body(await app.inject({ url: '/api/v1/home', headers: user.headers }), HomeResponse)
      const rail = res.sections.find((section) => section.id === 'your-mixes')
      expect(rail?.kind).toBe('items')
      if (rail?.kind === 'items') {
        expect(rail.items).toHaveLength(20)
        expect(rail.items.map((item) => item.kind === 'mix' ? item.mix.name : '')).toEqual(
          Array.from({ length: 20 }, (_, i) => `Mix ${String(24 - i).padStart(2, '0')}`),
        )
      }
      const mixCoverCalls = homeExecute.mock.calls
        .map(([query]) => JSON.stringify(query))
        .filter((text) => text.includes('entity_type = \'mix\''))
        .join('\n')
      expect(mixCoverCalls).not.toContain(mixRows[0]!.id)
    } finally {
      homeExecute.mockRestore()
    }
  })
})
