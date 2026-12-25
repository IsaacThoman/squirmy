import { MixDetail, MixDiscoverResponse, SearchResponse } from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { albums, likes, presetMixes, similarMixes } from '../../database/schema.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { createAsset, createPlay } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { CURATED_PRESETS, presetMixId } from './preset-catalog.js'
import { prunePresetMixes } from './preset-mixes.js'

vi.mock('../acquisition/coverage.js', () => ({
  onDemandRecordings: vi.fn(async () => new Set<string>()),
  requestRecording: vi.fn(async () => {}),
}))

describe('preset catalog', () => {
  it('ships over 100 unique curated presets across every category', () => {
    expect(CURATED_PRESETS.length).toBeGreaterThanOrEqual(100)
    const slugs = new Set(CURATED_PRESETS.map((preset) => preset.slug))
    expect(slugs.size).toBe(CURATED_PRESETS.length)
    const categories = new Set(CURATED_PRESETS.map((preset) => preset.category))
    expect(categories).toEqual(new Set(['mood', 'activity', 'genre', 'decade', 'discovery']))
  })

  it('produces deterministic UUIDv5-shaped ids per user and slug', () => {
    const userId = '0195a000-0000-7000-8000-000000000001'
    const otherUser = '0195a000-0000-7000-8000-000000000002'
    expect(presetMixId(userId, 'mood:chill')).toBe(presetMixId(userId, 'MOOD:CHILL'))
    expect(presetMixId(userId, 'mood:chill')).not.toBe(presetMixId(otherUser, 'mood:chill'))
    expect(presetMixId(userId, 'mood:chill')).not.toBe(presetMixId(userId, 'mood:upbeat'))
  })
})

describe('lazy preset mixes, discovery, and mix search', () => {
  useTestDatabase()
  let app: FastifyInstance

  beforeAll(async () => {
    app = await buildApp()
  })

  afterAll(async () => {
    await app.close()
  })

  async function seedLibrary(artistPrefix = '') {
    const shoegazeArtist = await createArtist({ name: `${artistPrefix}Velvet Horizon` })
    const mathRockArtist = await createArtist({ name: `${artistPrefix}Angular Tides` })
    const indieArtist = await createArtist({ name: `${artistPrefix}Pinecone Radio` })
    const art1 = await createAsset('#3b4a7a')
    const art2 = await createAsset('#7a3b4a')

    const shoegazeAlbum = await createAlbum({
      artist: shoegazeArtist,
      title: 'Blur in Stereo',
      year: 1994,
      owned: true,
      tracks: Array.from({ length: 6 }, (_, i) => ({ title: `Haze ${i + 1}`, durationMs: 210_000 })),
    })
    await db.update(albums).set({ genres: ['shoegaze', 'dream pop'], artworkAssetId: art1.id }).where(eq(albums.id, shoegazeAlbum.albumId))

    const mathAlbum = await createAlbum({
      artist: mathRockArtist,
      title: 'Odd Time',
      year: 2016,
      owned: true,
      tracks: Array.from({ length: 6 }, (_, i) => ({ title: `Poly ${i + 1}`, durationMs: 195_000 })),
    })
    await db.update(albums).set({ genres: ['math rock'], artworkAssetId: art2.id }).where(eq(albums.id, mathAlbum.albumId))

    const folkAlbum = await createAlbum({
      artist: indieArtist,
      title: 'Cedar Trails',
      year: 1998,
      owned: true,
      tracks: Array.from({ length: 6 }, (_, i) => ({ title: `Trail ${i + 1}`, durationMs: 240_000 })),
    })
    await db.update(albums).set({ genres: ['indie folk', 'folk'], artworkAssetId: art1.id }).where(eq(albums.id, folkAlbum.albumId))

    return { shoegazeArtist, mathRockArtist, indieArtist, shoegazeAlbum, mathAlbum, folkAlbum }
  }

  it('discovers eligible curated and dynamic genre presets without materializing them until opened', async () => {
    const user = await signIn()
    const { shoegazeAlbum, mathAlbum } = await seedLibrary()
    await createPlay({ userId: user.id, recordingId: shoegazeAlbum.tracks[0]!.recordingId, albumId: shoegazeAlbum.albumId })

    // Discovery returns categorized presets, including dynamic server genres ("Math Rock Mix").
    const discovered = body(
      await app.inject({ method: 'GET', url: '/api/v1/mixes/discover', headers: user.headers }),
      MixDiscoverResponse,
    )
    expect(discovered.totalCount).toBeGreaterThan(20)

    const genreSection = discovered.sections.find((section) => section.category === 'genre')
    expect(genreSection).toBeDefined()
    const shoegazeMix = genreSection!.items.find((mix) => mix.presetSlug === 'genre:shoegaze')
    const mathRockMix = genreSection!.items.find((mix) => mix.presetSlug === 'genre:math-rock')
    expect(shoegazeMix).toBeDefined()
    expect(shoegazeMix!.name).toBe('Shoegaze Mix')
    expect(shoegazeMix!.artworks.length).toBeGreaterThan(0)
    expect(mathRockMix).toBeDefined()
    expect(mathRockMix!.name).toBe('Math Rock Mix')

    const decadeSection = discovered.sections.find((section) => section.category === 'decade')
    expect(decadeSection?.items.some((mix) => mix.presetSlug === 'decade:1990s')).toBe(true)

    // Still zero rows in preset_mixes — nothing was materialized by discovery.
    expect(await db.select().from(presetMixes).where(eq(presetMixes.userId, user.id))).toHaveLength(0)

    // Opening a curated genre preset lazily materializes and caches it for the day.
    const detail1 = body(
      await app.inject({ method: 'GET', url: '/api/v1/mixes/preset/genre%3Ashoegaze', headers: user.headers }),
      MixDetail,
    )
    expect(detail1.id).toBe(shoegazeMix!.id)
    expect(detail1.presetSlug).toBe('genre:shoegaze')
    expect(detail1.tracks.length).toBeGreaterThanOrEqual(5)
    expect(detail1.config).toBeDefined()

    // Second open hits the daily cache and returns the exact same tracklist.
    const detail2 = body(
      await app.inject({ method: 'GET', url: '/api/v1/mixes/preset/genre%3Ashoegaze', headers: user.headers }),
      MixDetail,
    )
    expect(detail2.tracks.map((t) => t.id)).toEqual(detail1.tracks.map((t) => t.id))

    // Opening a dynamic genre preset works too.
    const mathDetail = body(
      await app.inject({ method: 'GET', url: '/api/v1/mixes/preset/genre%3Amath-rock', headers: user.headers }),
      MixDetail,
    )
    expect(mathDetail.name).toBe('Math Rock Mix')
    expect(mathDetail.tracks.some((t) => mathAlbum.tracks.some((m) => m.recordingId === t.id))).toBe(true)

    // Saving a materialized preset puts it in likes and keeps it accessible via GET /mixes/:id.
    const saveRes = await app.inject({ method: 'PUT', url: `/api/v1/me/likes/mix/${detail1.id}`, headers: user.headers })
    expect(saveRes.statusCode).toBe(200)
    const byId = body(await app.inject({ method: 'GET', url: `/api/v1/mixes/${detail1.id}`, headers: user.headers }), MixDetail)
    expect(byId.liked).toBe(true)

    // Unknown preset slug answers 404.
    const missing = await app.inject({ method: 'GET', url: '/api/v1/mixes/preset/not-a-real-preset', headers: user.headers })
    expect(errorCode(missing, 404)).toBe('mix_preset_not_found')

    // Pruning deletes unopened preset rows older than 30 days but spares saved ones.
    await db.update(presetMixes).set({ openedAt: sql`now() - interval '45 days'` }).where(eq(presetMixes.userId, user.id))
    const pruned = await prunePresetMixes()
    expect(pruned).toBe(1) // Math Rock Mix pruned, saved Shoegaze Mix spared
    const remaining = await db.select().from(presetMixes).where(eq(presetMixes.userId, user.id))
    expect(remaining.map((row) => row.slug)).toEqual(['genre:shoegaze'])
    expect(await db.select().from(likes).where(eq(likes.entityId, detail1.id))).toHaveLength(1)
  })

  it('surfaces genre/mood presets and artist mixes in Search without materializing them', async () => {
    const user = await signIn()
    const { shoegazeArtist } = await seedLibrary('Amber ')

    // Searching a genre ("shoegaze") returns Shoegaze Mix with a top-tier score.
    const genreResults = body(await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=shoegaze&scope=server&catalog=false',
      headers: user.headers,
    }), SearchResponse)
    const foundShoegaze = genreResults.library.mixes?.find((mix) => mix.presetSlug === 'genre:shoegaze')
    expect(foundShoegaze).toBeDefined()
    const shoegazeRank = genreResults.library.mixRank?.find((r) => r.id === foundShoegaze!.id)
    expect(shoegazeRank?.score).toBeGreaterThanOrEqual(0.9)

    // Searching a dynamic genre ("math rock") returns Math Rock Mix.
    const dynamicResults = body(await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=math+rock&scope=server&catalog=false',
      headers: user.headers,
    }), SearchResponse)
    expect(dynamicResults.library.mixes?.some((mix) => mix.presetSlug === 'genre:math-rock')).toBe(true)

    // Searching an artist ("Amber Velvet Horizon") returns the artist AND its Mix ranked below the artist.
    const artistResults = body(await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=Amber+Velvet+Horizon&scope=server&catalog=false',
      headers: user.headers,
    }), SearchResponse)
    const artistRank = artistResults.library.ranked.find((r) => r.type === 'artist' && r.id === shoegazeArtist.id)
    const artistMix = artistResults.library.mixes?.find((mix) => mix.seed?.type === 'artist' && mix.seed.id === shoegazeArtist.id)
    expect(artistRank).toBeDefined()
    expect(artistMix).toBeDefined()
    expect(artistMix!.name).toBe('Amber Velvet Horizon Mix')
    const artistMixRank = artistResults.library.mixRank?.find((r) => r.id === artistMix!.id)
    expect(artistMixRank).toBeDefined()
    expect(artistMixRank!.score).toBeLessThan(artistRank!.score)

    // Explicitly typing "<artist> mix" boosts the artist mix to the top.
    const explicitResults = body(await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=Amber+Velvet+Horizon+mix&scope=server&catalog=false',
      headers: user.headers,
    }), SearchResponse)
    const boostedArtistMix = explicitResults.library.mixes?.find((mix) => mix.seed?.type === 'artist' && mix.seed.id === shoegazeArtist.id)
    expect(boostedArtistMix).toBeDefined()
    const boostedRank = explicitResults.library.mixRank?.find((r) => r.id === boostedArtistMix!.id)
    expect(boostedRank?.score).toBeGreaterThanOrEqual(0.95)

    // Filtering Search specifically to type=mix returns matching mixes.
    const mixOnlyResults = body(await app.inject({
      method: 'GET',
      url: '/api/v1/search?q=90s&type=mix&scope=server&catalog=false',
      headers: user.headers,
    }), SearchResponse)
    expect(mixOnlyResults.library.mixes?.some((mix) => mix.presetSlug === 'decade:1990s')).toBe(true)

    // None of those searches materialized rows in preset_mixes or similar_mixes.
    expect(await db.select().from(presetMixes).where(eq(presetMixes.userId, user.id))).toHaveLength(0)
    expect(await db.select().from(similarMixes).where(eq(similarMixes.userId, user.id))).toHaveLength(0)
  })
})
