import { MixDetail, MixDiscoverResponse, MixPreview, SearchResponse } from '@squirmy/contracts'
import { eq, sql, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { resetConfig } from '../../config.js'
import { db, getDb } from '../../database/client.js'
import { albums, artists, blockedArtists, blockedTracks, likes, mixes, presetMixes, similarMixes, sonicAnalyses } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { clearReadCache } from '../../lib/read-cache.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { createAsset, createFile, createPlay } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import * as enrichment from '../enrichment/detail.js'
import { VECTOR_LENGTH } from '../sonic/dsp/analyzer.js'
import * as customMixesMod from './custom-mixes.js'
import { decadeSamples } from './decade.js'
import { CURATED_PRESETS, deduplicateMixSources, presetMixId } from './preset-catalog.js'
import { buildMadeForYou, clearPresetSignalsCache, drainPresetMixRefreshes, madeForYouMixes, prunePresetMixes, setPresetSignalsCacheTtlMs } from './preset-mixes.js'
import { clearSonicQuantilesCache } from './sonic.js'

const covered = vi.hoisted(() => new Set<string>())

vi.mock('../acquisition/coverage.js', () => ({
  onDemandRecordings: vi.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => covered.has(id)))),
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

  it('deduplicates library + server sources with matching focus only when library includes server music', () => {
    const sources = [
      { kind: 'library' as const, weight: 70, scope: 'library' as const, focus: 'deepCuts' as const },
      { kind: 'library' as const, weight: 30, scope: 'server' as const, focus: 'deepCuts' as const },
      { kind: 'library' as const, weight: 20, scope: 'server' as const, focus: 'unheard' as const },
      { kind: 'trending' as const, weight: 15, scope: 'global' as const },
    ]
    expect(deduplicateMixSources(sources, false)).toEqual(sources)
    expect(deduplicateMixSources(sources, true)).toEqual([
      { kind: 'library', weight: 100, scope: 'library', focus: 'deepCuts' },
      { kind: 'library', weight: 20, scope: 'server', focus: 'unheard' },
      { kind: 'trending', weight: 15, scope: 'global' },
    ])
  })
})

describe('lazy preset mixes, discovery, and mix search', () => {
  useTestDatabase()
  let app: FastifyInstance

  beforeAll(async () => {
    await updateServerSettings({ deezerEnabled: false })
    app = await buildApp()
  })

  afterEach(async () => {
    await drainPresetMixRefreshes()
  })

  afterAll(async () => {
    await drainPresetMixRefreshes()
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

  it('shares a genre scan for three seconds while keeping results specific to each listener', async () => {
    const dialect = new PgDialect()
    const sqlTextOf = (query: unknown): string => {
      try {
        return dialect.sqlToQuery(query as SQL).sql.toLowerCase()
      } catch {
        return ''
      }
    }
    const isDistinctGenreQuery = (query: unknown) =>
      sqlTextOf(query).includes('select distinct trim(genre) as genre')
    const isCatalogSignalsQuery = (query: unknown) =>
      sqlTextOf(query).includes('as "analyzedtracks"')

    const userA = await signIn({ username: 'burst-genre-a', role: 'member' })
    const userB = await signIn({ username: 'burst-genre-b', role: 'member' })
    await seedLibrary('BurstGenre ')
    const canterburyArtist = await createArtist({ name: 'BurstGenre Canterbury Act' })
    const canterburyAlbum = await createAlbum({
      artist: canterburyArtist,
      title: 'BurstGenre Canterbury LP',
      year: 1978,
      owned: true,
      tracks: Array.from({ length: 6 }, (_, i) => ({ title: `BG Cant ${i + 1}`, durationMs: 200_000 })),
    })
    await db.update(albums).set({ genres: ['canterbury scene'] }).where(eq(albums.id, canterburyAlbum.albumId))
    await db.insert(blockedArtists).values({ userId: userB.id, artistId: canterburyArtist.id })

    let distinctCalls = 0
    let catalogSignalCalls = 0
    const realDb = getDb()
    const realExecute = realDb.execute.bind(realDb)
    vi.spyOn(realDb, 'execute').mockImplementation(((query: Parameters<typeof db.execute>[0]) => {
      if (isDistinctGenreQuery(query)) distinctCalls += 1
      if (isCatalogSignalsQuery(query)) catalogSignalCalls += 1
      return realExecute(query)
    }) as typeof db.execute)
    let now = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    onTestFinished(() => {
      setPresetSignalsCacheTtlMs(null)
      clearPresetSignalsCache()
      vi.restoreAllMocks()
    })

    const searchServer = (q: string, as = userA) =>
      app.inject({ method: 'GET', url: `/api/v1/search?q=${encodeURIComponent(q)}&scope=server&catalog=false`, headers: as.headers })

    // 1. TTL=0 executes a distinct-genre scan on every ordinary cold search.
    setPresetSignalsCacheTtlMs(0)
    expect((await searchServer('burstzeroone')).statusCode).toBe(200)
    expect((await searchServer('burstzerotwo')).statusCode).toBe(200)
    expect(distinctCalls).toBe(2)
    expect(catalogSignalCalls).toBe(0)

    // 2. With 60s prod TTL, repeated ordinary searches reuse one distinct scan without loading catalog signals.
    setPresetSignalsCacheTtlMs(60_000)
    clearPresetSignalsCache()
    distinctCalls = 0
    catalogSignalCalls = 0
    expect((await searchServer('burstalpha', userA)).statusCode).toBe(200)
    expect((await searchServer('burstbeta', userA)).statusCode).toBe(200)
    expect((await searchServer('burstgamma', userB)).statusCode).toBe(200)
    expect(distinctCalls).toBe(1)
    expect(catalogSignalCalls).toBe(0)

    // 3. Dynamic genre hit through cached prefilter preserves per-user blocked-artist isolation,
    //    and once catalogSignalsCache is warm, its 60s TTL takes precedence even past the 3s burst cap.
    const hitA = body(await searchServer('canterbury scene', userA), SearchResponse)
    expect(hitA.library.mixes?.some((m) => m.presetSlug === 'genre:canterbury-scene')).toBe(true)
    const hitB = body(await searchServer('canterbury scene', userB), SearchResponse)
    expect(hitB.library.mixes?.some((m) => m.presetSlug === 'genre:canterbury-scene') ?? false).toBe(false)
    expect(distinctCalls).toBe(1)
    expect(catalogSignalCalls).toBe(1)
    now += 3_001
    expect((await searchServer('burstafterwarm', userA)).statusCode).toBe(200)
    expect(distinctCalls).toBe(1)
    expect(catalogSignalCalls).toBe(1)

    // 4. Freshness after a new import: distinct-only burst cache expires at 3s (not 60s).
    clearPresetSignalsCache()
    distinctCalls = 0
    expect((await searchServer('beforeimport', userA)).statusCode).toBe(200)
    expect(distinctCalls).toBe(1)

    const importedAlbum = await createAlbum({
      artist: await createArtist({ name: 'BurstGenre Imported Act' }),
      title: 'BurstGenre Imported LP',
      owned: true,
      tracks: Array.from({ length: 6 }, (_, i) => ({ title: `Imported ${i + 1}`, durationMs: 200_000 })),
    })
    try {
      await db.update(albums).set({ genres: ['hyperborean'] }).where(eq(albums.id, importedAlbum.albumId))

      now += 2_999
      const beforeExpiry = body(await searchServer('hyperborean', userA), SearchResponse)
      expect(beforeExpiry.library.mixes?.some((m) => m.presetSlug === 'genre:hyperborean') ?? false).toBe(false)
      expect(distinctCalls).toBe(1)

      now += 1
      const importedHit = body(await searchServer('hyperborean', userA), SearchResponse)
      expect(importedHit.library.mixes?.some((m) => m.presetSlug === 'genre:hyperborean')).toBe(true)
      expect(distinctCalls).toBe(2)
    } finally {
      await db.update(albums).set({ genres: [] }).where(eq(albums.id, importedAlbum.albumId))
    }
  })

  it('keeps per-user likes and blocked artists isolated when catalog preset signals are cached', async () => {
    const userA = await signIn({ username: 'cache-user-a', role: 'member' })
    const userB = await signIn({ username: 'cache-user-b', role: 'member' })
    const { shoegazeAlbum } = await seedLibrary('Cached ')
    const zeuhlArtist = await createArtist({ name: 'Cached Magma Echo' })
    const zeuhlAlbum = await createAlbum({
      artist: zeuhlArtist,
      title: 'Kobaia Echoes',
      year: 1974,
      owned: true,
      tracks: Array.from({ length: 6 }, (_, i) => ({ title: `Zeuhl ${i + 1}`, durationMs: 220_000 })),
    })
    await db.update(albums).set({ genres: ['zeuhl'] }).where(eq(albums.id, zeuhlAlbum.albumId))

    // User A likes a recording -> eligible for discovery:liked-essentials.
    await db.insert(likes).values({
      userId: userA.id,
      entityType: 'recording',
      entityId: shoegazeAlbum.tracks[0]!.recordingId,
    })
    // User B has no likes and blocks zeuhlArtist -> no liked-essentials, no Zeuhl Mix.
    await db.insert(blockedArtists).values({ userId: userB.id, artistId: zeuhlArtist.id })

    setPresetSignalsCacheTtlMs(60_000)
    clearPresetSignalsCache()
    try {
      const discA = body(
        await app.inject({ method: 'GET', url: '/api/v1/mixes/discover', headers: userA.headers }),
        MixDiscoverResponse,
      )
      const discoverySlugsA = discA.sections.find((s) => s.category === 'discovery')?.items.map((m) => m.presetSlug) ?? []
      const genreSlugsA = discA.sections.find((s) => s.category === 'genre')?.items.map((m) => m.presetSlug) ?? []
      expect(discoverySlugsA).toContain('discovery:liked-essentials')
      expect(genreSlugsA).toContain('genre:zeuhl')

      // User B hits the warm catalog cache populated by User A, yet sees their own likes & blocks.
      const discB = body(
        await app.inject({ method: 'GET', url: '/api/v1/mixes/discover', headers: userB.headers }),
        MixDiscoverResponse,
      )
      const discoverySlugsB = discB.sections.find((s) => s.category === 'discovery')?.items.map((m) => m.presetSlug) ?? []
      const genreSlugsB = discB.sections.find((s) => s.category === 'genre')?.items.map((m) => m.presetSlug) ?? []
      expect(discoverySlugsB).not.toContain('discovery:liked-essentials')
      expect(genreSlugsB).not.toContain('genre:zeuhl')
      expect(genreSlugsB).toContain('genre:shoegaze')
    } finally {
      setPresetSignalsCacheTtlMs(null)
      clearPresetSignalsCache()
    }
  })

  it('skips readUserPlayedGenres in warm search when no preset scores tie, while preserving play-history tie-breaking', async () => {
    const dialect = new PgDialect()
    const isPlayedGenresQuery = (query: unknown) => {
      try {
        return dialect.sqlToQuery(query as SQL).sql.toLowerCase().includes('with album_plays as')
      } catch {
        return false
      }
    }

    const noPlaysUser = await signIn({ username: 'warm-tie-no-plays', role: 'member' })
    const psychFan = await signIn({ username: 'warm-tie-psych-fan', role: 'member' })
    await seedLibrary('WarmTie ')

    // Seed all 16 "rock" presets as eligible, isolating 'psychedelic' on its own album so
    // only `psychFan` has play history in 'psychedelic' to break the 0.4576 score tie past the 12-item cut.
    const rockArtist = await createArtist({ name: 'WarmTie Rock Collective' })
    const rockAllAlbum = await createAlbum({
      artist: rockArtist,
      title: 'WarmTie Rock Anthology',
      owned: true,
      tracks: Array.from({ length: 6 }, (_, i) => ({ title: `Anthology ${i + 1}`, durationMs: 200_000 })),
    })
    await db.update(albums).set({
      genres: [
        'classic rock', 'reggae', 'alternative rock', 'garage rock', 'hard rock',
        'indie rock', 'post-rock', 'progressive rock', 'punk rock',
        'americana', 'blues', 'country', 'grunge', 'post-punk',
      ],
    }).where(eq(albums.id, rockAllAlbum.albumId))

    const psychAlbum = await createAlbum({
      artist: await createArtist({ name: 'WarmTie Psych Band' }),
      title: 'WarmTie Psych LP',
      owned: true,
      tracks: Array.from({ length: 6 }, (_, i) => ({ title: `Psych ${i + 1}`, durationMs: 200_000 })),
    })
    await db.update(albums).set({ genres: ['psychedelic'] }).where(eq(albums.id, psychAlbum.albumId))
    for (let i = 0; i < 5; i++) {
      await createPlay({ userId: psychFan.id, recordingId: psychAlbum.tracks[i]!.recordingId, albumId: psychAlbum.albumId, minutesAgo: 30 + i * 5 })
    }

    let playedGenreCalls = 0
    const realDb = getDb()
    const realExecute = realDb.execute.bind(realDb)
    vi.spyOn(realDb, 'execute').mockImplementation(((query: Parameters<typeof db.execute>[0]) => {
      if (isPlayedGenresQuery(query)) playedGenreCalls += 1
      return realExecute(query)
    }) as typeof db.execute)
    onTestFinished(() => {
      setPresetSignalsCacheTtlMs(null)
      clearPresetSignalsCache()
      vi.restoreAllMocks()
    })

    // Cold baselines (ttl=0) for exact parity assertions.
    setPresetSignalsCacheTtlMs(0)
    const coldShoegaze = body(
      await app.inject({ method: 'GET', url: '/api/v1/search?q=shoegaze&scope=server&catalog=false', headers: psychFan.headers }),
      SearchResponse,
    )
    const coldRockNoPlays = body(
      await app.inject({ method: 'GET', url: '/api/v1/search?q=rock&type=mix&limit=12&scope=server&catalog=false', headers: noPlaysUser.headers }),
      SearchResponse,
    )
    const coldRockPsych = body(
      await app.inject({ method: 'GET', url: '/api/v1/search?q=rock&type=mix&limit=12&scope=server&catalog=false', headers: psychFan.headers }),
      SearchResponse,
    )

    // Warm catalogSignalsCache via /mixes/discover.
    setPresetSignalsCacheTtlMs(60_000)
    clearPresetSignalsCache()
    await app.inject({ method: 'GET', url: '/api/v1/mixes/discover', headers: noPlaysUser.headers })
    playedGenreCalls = 0

    // 1. Untied warm preset queries skip readUserPlayedGenres completely while returning identical results.
    const warmShoegaze = body(
      await app.inject({ method: 'GET', url: '/api/v1/search?q=shoegaze&scope=server&catalog=false', headers: psychFan.headers }),
      SearchResponse,
    )
    const warmMathRock = body(
      await app.inject({ method: 'GET', url: '/api/v1/search?q=math+rock&scope=server&catalog=false', headers: psychFan.headers }),
      SearchResponse,
    )
    const warmChill = body(
      await app.inject({ method: 'GET', url: '/api/v1/search?q=chill&scope=server&catalog=false', headers: psychFan.headers }),
      SearchResponse,
    )
    expect(playedGenreCalls).toBe(0)
    expect(warmShoegaze.library.mixes).toEqual(coldShoegaze.library.mixes)
    expect(warmShoegaze.library.mixRank).toEqual(coldShoegaze.library.mixRank)
    expect(warmMathRock.library.mixes?.some((m) => m.presetSlug === 'genre:math-rock')).toBe(true)
    expect(warmChill.library.mixes?.some((m) => m.presetSlug === 'mood:chill')).toBe(true)

    // 2. True score-tie query ("rock", 16 presets competing for top-12 slice) runs readUserPlayedGenres
    //    and lets play history promote Psychedelic Mix into the 12-item page for psychFan only.
    const warmRockNoPlays = body(
      await app.inject({ method: 'GET', url: '/api/v1/search?q=rock&type=mix&limit=12&scope=server&catalog=false', headers: noPlaysUser.headers }),
      SearchResponse,
    )
    const warmRockPsych = body(
      await app.inject({ method: 'GET', url: '/api/v1/search?q=rock&type=mix&limit=12&scope=server&catalog=false', headers: psychFan.headers }),
      SearchResponse,
    )
    expect(playedGenreCalls).toBe(2)
    expect(warmRockNoPlays.library.mixes?.map((m) => m.presetSlug)).not.toContain('genre:psychedelic')
    expect(warmRockPsych.library.mixes?.map((m) => m.presetSlug)).toContain('genre:psychedelic')
    expect(warmRockNoPlays.library.mixes).toEqual(coldRockNoPlays.library.mixes)
    expect(warmRockNoPlays.library.mixRank).toEqual(coldRockNoPlays.library.mixRank)
    expect(warmRockPsych.library.mixes).toEqual(coldRockPsych.library.mixes)
    expect(warmRockPsych.library.mixRank).toEqual(coldRockPsych.library.mixRank)
  })

  it('fills Mellow Mix with soft-sonic calibrated tracks + on-demand discovery while excluding interludes and isolated vocals', async () => {
    const requester = await signIn({ username: 'mellow-requester', role: 'admin', canAcquire: true })
    clearSonicQuantilesCache()
    covered.clear()
    try {
      // Seed 24 analyzed tracks with modern-loudness energy (0.50-0.84) so raw energy <= 0.45
      // would previously leave almost nothing, plus two quiet non-songs (45s interlude & isolated vocals).
      const mellowGenres = ['folk', 'soul', 'jazz', 'acoustic']
      for (let i = 0; i < 4; i++) {
        const artist = await createArtist({ name: `Mellow Local ${i}` })
        const alb = await createAlbum({
          artist,
          title: `Mellow LP ${i}`,
          owned: true,
          tracks: Array.from({ length: 4 }, (_, t) => ({ title: `Gentle Song ${i}-${t}`, durationMs: 210_000 })),
        })
        await db.update(albums).set({ genres: [mellowGenres[i]!] }).where(eq(albums.id, alb.albumId))
        for (const [t, track] of alb.tracks.entries()) {
          await db.insert(sonicAnalyses).values({
            fileId: track.fileId!,
            version: 1,
            bpm: 88 + t * 4,
            bpmConfidence: 0.9,
            key: 0,
            mode: 'major',
            keyStrength: 0.8,
            energy: 0.5 + t * 0.02,
            danceability: 0.45,
            vector: Array.from({ length: VECTOR_LENGTH }, () => 0.2),
          })
        }
      }

      // High-energy metal tracks that should stay out of Mellow Mix.
      const metalArtist = await createArtist({ name: 'Loud Metal Act' })
      const metalAlb = await createAlbum({
        artist: metalArtist,
        title: 'Full Volume',
        owned: true,
        tracks: Array.from({ length: 8 }, (_, t) => ({ title: `Shred ${t}`, durationMs: 220_000 })),
      })
      await db.update(albums).set({ genres: ['metal'] }).where(eq(albums.id, metalAlb.albumId))
      for (const track of metalAlb.tracks) {
        await db.insert(sonicAnalyses).values({
          fileId: track.fileId!,
          version: 1,
          bpm: 165,
          bpmConfidence: 0.9,
          key: 2,
          mode: 'minor',
          keyStrength: 0.8,
          energy: 0.86,
          danceability: 0.35,
          vector: Array.from({ length: VECTOR_LENGTH }, () => 0.9),
        })
      }

      // Quiet pop interlude (< 60s) and isolated vocal stem with ultra-low energy.
      const popArtist = await createArtist({ name: 'Pop Interlude Act' })
      const popAlb = await createAlbum({
        artist: popArtist,
        title: 'Pop LP',
        owned: true,
        tracks: [
          { title: '305tilidie', durationMs: 45_000 },
          { title: 'CHIHIRO (ISOLATED VOCALS)', durationMs: 210_000 },
        ],
      })
      await db.update(albums).set({ genres: ['pop'] }).where(eq(albums.id, popAlb.albumId))
      for (const track of popAlb.tracks) {
        await db.insert(sonicAnalyses).values({
          fileId: track.fileId!,
          version: 1,
          bpm: 75,
          bpmConfidence: 0.6,
          key: 0,
          mode: 'minor',
          keyStrength: 0.6,
          energy: 0.28,
          danceability: 0.2,
          vector: Array.from({ length: VECTOR_LENGTH }, () => 0.1),
        })
      }

      // Unowned on-demand folk/soul/jazz tracks (no sonic_analyses rows!).
      const onDemandIds: string[] = []
      for (let i = 0; i < 3; i++) {
        const artist = await createArtist({ name: `Mellow OnDemand ${i}` })
        const alb = await createAlbum({
          artist,
          title: `Remote Mellow ${i}`,
          owned: false,
          tracks: Array.from({ length: 4 }, (_, t) => ({ title: `Remote Groove ${i}-${t}`, durationMs: 205_000 })),
        })
        await db.update(albums).set({ genres: [mellowGenres[i]!] }).where(eq(albums.id, alb.albumId))
        for (const track of alb.tracks) {
          covered.add(track.recordingId)
          onDemandIds.push(track.recordingId)
        }
      }

      const mellow = body(
        await app.inject({ method: 'GET', url: '/api/v1/mixes/preset/mood%3Amellow', headers: requester.headers }),
        MixDetail,
      )
      expect(mellow.tracks.length).toBeGreaterThanOrEqual(20)
      expect(mellow.tracks.some((t) => t.availability === 'on_demand' && onDemandIds.includes(t.id))).toBe(true)
      expect(mellow.tracks.map((t) => t.title)).not.toContain('305tilidie')
      expect(mellow.tracks.map((t) => t.title)).not.toContain('CHIHIRO (ISOLATED VOCALS)')
      expect(mellow.tracks.some((t) => metalAlb.tracks.some((m) => m.recordingId === t.id))).toBe(false)
    } finally {
      covered.clear()
      clearSonicQuantilesCache()
    }
  })

  it('builds stable daily Made for you presets whose hearted identity never drifts across days', async () => {
    const user = await signIn({ username: 'stable-made-for-you', role: 'member' })
    const popArt = await createArtist({ name: 'Stable Pop Star' })
    const technoArt = await createArtist({ name: 'Stable Techno Producer' })
    const popAlb = await createAlbum({
      artist: popArt,
      title: 'Pop Hits',
      owned: true,
      tracks: Array.from({ length: 6 }, (_, i) => ({ title: `Pop Track ${i + 1}`, durationMs: 200_000 })),
    })
    const technoAlb = await createAlbum({
      artist: technoArt,
      title: 'Warehouse Cuts',
      owned: true,
      tracks: Array.from({ length: 6 }, (_, i) => ({ title: `Techno Track ${i + 1}`, durationMs: 240_000 })),
    })
    await db.update(albums).set({ genres: ['pop'] }).where(eq(albums.id, popAlb.albumId))
    await db.update(albums).set({ genres: ['techno'] }).where(eq(albums.id, technoAlb.albumId))

    // Seed an unsaved legacy slot mix and a saved legacy slot mix to verify cleanup spares saves.
    const unsavedLegacyId = newId()
    const savedLegacyId = newId()
    await db.insert(mixes).values([
      { id: unsavedLegacyId, userId: user.id, position: 1, label: 'Old Slot', artistIds: [popArt.id], tracks: [{ id: popAlb.tracks[0]!.recordingId, albumId: popAlb.albumId, durationMs: 200_000 }] },
      { id: savedLegacyId, userId: user.id, position: 2, label: 'Saved Old Slot', artistIds: [popArt.id], tracks: [{ id: popAlb.tracks[0]!.recordingId, albumId: popAlb.albumId, durationMs: 200_000 }] },
    ])
    await db.insert(likes).values({ userId: user.id, entityType: 'mix', entityId: savedLegacyId })

    // Day 1: heavily listening to Pop.
    for (let i = 0; i < 6; i++) {
      await createPlay({ userId: user.id, recordingId: popAlb.tracks[i]!.recordingId, albumId: popAlb.albumId, minutesAgo: 30 + i * 10 })
    }
    const day1 = await buildMadeForYou(user.id, '2026-12-26')
    expect(day1.slugs).toContain('genre:pop')
    const listed1 = await madeForYouMixes(user.id, day1.slugs)
    const popMix = listed1.find((entry) => entry.mix.presetSlug === 'genre:pop')
    expect(popMix).toBeDefined()
    expect(popMix!.mix.name).toBe('Pop Mix')
    expect(popMix!.mix.id).toBe(presetMixId(user.id, 'genre:pop'))

    // Unsaved legacy slot was removed; saved legacy slot was kept.
    const remainingLegacy = await db.select().from(mixes).where(eq(mixes.userId, user.id))
    expect(remainingLegacy.map((row) => row.id)).toEqual([savedLegacyId])

    // Heart Pop Mix, age its generatedAt to yesterday, then shift listening heavily to Techno on Day 2.
    await app.inject({ method: 'PUT', url: `/api/v1/me/likes/mix/${popMix!.mix.id}`, headers: user.headers })
    await db.update(presetMixes).set({ generatedAt: new Date('2026-12-26T05:00:00Z') }).where(eq(presetMixes.id, popMix!.mix.id))
    for (let i = 0; i < 12; i++) {
      await createPlay({ userId: user.id, recordingId: technoAlb.tracks[i % 6]!.recordingId, albumId: technoAlb.albumId, minutesAgo: 5 + i })
    }

    const day2 = await buildMadeForYou(user.id, '2026-12-27')
    expect(day2.slugs[0]).toBe('genre:techno')
    expect(day2.savedUpdatedIds).toContain(popMix!.mix.id)

    // Pop Mix keeps its exact id and stays Pop Mix in the library (never mutated into Techno).
    const popDetail = body(await app.inject({ method: 'GET', url: `/api/v1/mixes/${popMix!.mix.id}`, headers: user.headers }), MixDetail)
    expect(popDetail.name).toBe('Pop Mix')
    expect(popDetail.presetSlug).toBe('genre:pop')
    expect(popDetail.liked).toBe(true)
    expect(popDetail.tracks.some((t) => popAlb.tracks.some((p) => p.recordingId === t.id))).toBe(true)
    expect(popDetail.tracks.some((t) => technoAlb.tracks.some((p) => p.recordingId === t.id))).toBe(false)
  })

  it('keeps artists the listener has played or hearted out of New to You', async () => {
    const user = await signIn({ username: 'new-to-you-user', role: 'member' })
    const own = async (name: string, genre: string, durationMs = 200_000) => {
      const artist = await createArtist({ name })
      const album = await createAlbum({ artist, title: `${name} LP`, owned: true, tracks: Array.from({ length: 6 }, (_, i) => ({ title: `${name} ${i + 1}`, durationMs })) })
      await db.update(artists).set({ genres: [genre] }).where(eq(artists.id, artist.id))
      return { artist, album }
    }
    const top = await own('Played Often', 'Dream Pop')
    const once = await own('Played Once', 'Dream Pop')
    const longAgo = await own('Played Long Ago', 'Dream Pop')
    const hearted = await own('Hearted', 'Dream Pop')
    const close = await own('Same Genre', 'Dream Pop')
    const other = await own('Other Genre', 'Polka', 1_500_000)
    const play = (one: typeof top, minutesAgo: number) =>
      createPlay({ userId: user.id, recordingId: one.album.tracks[0]!.recordingId, albumId: one.album.albumId, completed: true, minutesAgo })
    for (let i = 1; i <= 5; i++) await play(top, i * 60)
    await play(once, 600)
    for (let i = 0; i < 3; i++) await play(longAgo, (500 + i) * 1440)
    await db.insert(likes).values({ userId: user.id, entityType: 'artist', entityId: hearted.artist.id })

    const mix = body(await app.inject({ method: 'GET', url: '/api/v1/mixes/preset/discovery%3Anew-to-you', headers: user.headers }), MixDetail)
    const names = mix.tracks.map((track) => track.artistCredit)
    expect(names).toContain(close.artist.name)
    for (const { artist } of [top, once, longAgo, hearted]) expect(names).not.toContain(artist.name)

    // With too few close artists, the server's other unplayed ones fill the mix. Only this album's songs are that long.
    const filled = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes/preview', headers: user.headers,
      payload: { sources: [{ kind: 'discover', weight: 100, familiarity: 'new' }], trackCount: 10, filters: { durationMinSec: 1200 } },
    }), MixPreview)
    expect(new Set(filled.tracks.map((track) => track.artistCredit))).toEqual(new Set([other.artist.name]))
  })

  it('serves stale preset mixes immediately while deduplicating background refreshes and regenerating empty ones synchronously', async () => {
    const user = await signIn({ username: 'swr-preset-user', role: 'member' })
    const { shoegazeAlbum } = await seedLibrary('Swr ')

    // Initial open materializes the preset synchronously.
    const initial = body(
      await app.inject({ method: 'GET', url: '/api/v1/mixes/preset/genre%3Ashoegaze', headers: user.headers }),
      MixDetail,
    )
    expect(initial.tracks.length).toBeGreaterThanOrEqual(5)

    // Age the preset to yesterday with a single stale track.
    const staleDate = new Date(Date.now() - 2 * 86_400_000)
    const staleTrack = { id: shoegazeAlbum.tracks[0]!.recordingId, albumId: shoegazeAlbum.albumId, durationMs: 210_000 }
    await db.update(presetMixes)
      .set({ generatedAt: staleDate, tracks: [staleTrack] })
      .where(eq(presetMixes.id, initial.id))

    // Gate background generation with a deferred promise to prove HTTP returns immediately
    // and concurrent opens deduplicate into a single background refresh.
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const realGenerate = customMixesMod.generateCustomMixTracks
    const generateSpy = vi.spyOn(customMixesMod, 'generateCustomMixTracks').mockImplementation(async (...args) => {
      await gate
      return realGenerate(...args)
    })
    onTestFinished(() => {
      release()
      vi.restoreAllMocks()
    })

    const [first, second] = await Promise.all([
      app.inject({ method: 'GET', url: '/api/v1/mixes/preset/genre%3Ashoegaze', headers: user.headers }),
      app.inject({ method: 'GET', url: '/api/v1/mixes/preset/genre%3Ashoegaze', headers: user.headers }),
    ])
    const firstDetail = body(first, MixDetail)
    const secondDetail = body(second, MixDetail)
    expect(firstDetail.tracks.map((t) => t.id)).toEqual([staleTrack.id])
    expect(secondDetail.tracks.map((t) => t.id)).toEqual([staleTrack.id])
    expect(firstDetail.generatedAt).toBe(staleDate.toISOString())
    const primaryCalls = () => generateSpy.mock.calls.filter(([, , opts]) => !opts?.seed?.endsWith(':fallback')).length
    expect(primaryCalls()).toBe(1)

    release()
    await drainPresetMixRefreshes()
    expect(primaryCalls()).toBe(1)
    generateSpy.mockRestore()

    // Once background refresh completes, the next open hits today's fresh mix.
    const fresh = body(
      await app.inject({ method: 'GET', url: '/api/v1/mixes/preset/genre%3Ashoegaze', headers: user.headers }),
      MixDetail,
    )
    expect(fresh.id).toBe(initial.id)
    expect(fresh.tracks.length).toBeGreaterThanOrEqual(5)
    expect(fresh.generatedAt > staleDate.toISOString()).toBe(true)

    // Opening a stale preset via GET /mixes/:id (even with read cache enabled) returns stale tracks
    // immediately and invalidates cached reads once background refresh finishes.
    process.env.SQUIRMY_READ_CACHE_MB = '16'
    resetConfig()
    clearReadCache()
    try {
      await db.update(presetMixes)
        .set({ generatedAt: staleDate, tracks: [staleTrack] })
        .where(eq(presetMixes.id, initial.id))
      const staleById = body(await app.inject({ method: 'GET', url: `/api/v1/mixes/${initial.id}`, headers: user.headers }), MixDetail)
      expect(staleById.tracks.map((t) => t.id)).toEqual([staleTrack.id])
      await drainPresetMixRefreshes()
      const freshById = body(await app.inject({ method: 'GET', url: `/api/v1/mixes/${initial.id}`, headers: user.headers }), MixDetail)
      expect(freshById.tracks.length).toBeGreaterThanOrEqual(5)
      expect(freshById.generatedAt > staleDate.toISOString()).toBe(true)
    } finally {
      delete process.env.SQUIRMY_READ_CACHE_MB
      resetConfig()
      clearReadCache()
    }

    // Background refresh failure does not leak an unhandled rejection and preserves the stale row.
    await db.update(presetMixes)
      .set({ generatedAt: staleDate, tracks: [staleTrack] })
      .where(eq(presetMixes.id, initial.id))
    const failingSpy = vi.spyOn(customMixesMod, 'generateCustomMixTracks').mockRejectedValue(new Error('transient upstream failure'))
    const resilient = body(
      await app.inject({ method: 'GET', url: '/api/v1/mixes/preset/genre%3Ashoegaze', headers: user.headers }),
      MixDetail,
    )
    expect(resilient.tracks.map((t) => t.id)).toEqual([staleTrack.id])
    await drainPresetMixRefreshes()
    failingSpy.mockRestore()
    const [afterFailure] = await db.select().from(presetMixes).where(eq(presetMixes.id, initial.id))
    expect(afterFailure!.tracks).toHaveLength(1)

    // An empty stale preset regenerates synchronously on open.
    await db.update(presetMixes)
      .set({ generatedAt: staleDate, tracks: [] })
      .where(eq(presetMixes.id, initial.id))
    const synced = body(
      await app.inject({ method: 'GET', url: '/api/v1/mixes/preset/genre%3Ashoegaze', headers: user.headers }),
      MixDetail,
    )
    expect(synced.tracks.length).toBeGreaterThanOrEqual(5)
    expect(synced.generatedAt > staleDate.toISOString()).toBe(true)
  })

  it('does not advertise an empty decade to a requester just because the catalog has covers', async () => {
    const { headers } = await signIn({ canAcquire: true })
    const art = await createAsset('#785432')
    const album = await createAlbum({ year: 1956 })
    await db.update(albums).set({ artworkAssetId: art.id }).where(eq(albums.id, album.albumId))
    const search = body(await app.inject({
      method: 'GET', url: '/api/v1/search?q=1950s&type=mix&scope=server&catalog=false', headers,
    }), SearchResponse)
    expect(search.library.mixes?.map(m => m.presetSlug) ?? []).not.toContain('decade:1950s')
    const browse = body(await app.inject({
      method: 'GET', url: '/api/v1/mixes/discover?category=decade', headers,
    }), MixDiscoverResponse)
    expect(browse.sections.flatMap(s => s.items.map(m => m.presetSlug))).not.toContain('decade:1950s')
    const unavailable = await app.inject({ method: 'GET', url: '/api/v1/mixes/preset/decade%3A1950s', headers })
    expect(errorCode(unavailable, 409)).toBe('not_playable')
  })

  it('opens the 1960s Mix even when preferred albums with no track list fill the sample', async () => {
    const { id, headers } = await signIn({ canAcquire: true })
    const artist = await createArtist()
    await db.insert(likes).values({ userId: id, entityType: 'artist', entityId: artist.id })
    const art = await createAsset('#654321')
    const album = await createAlbum({ year: 1966 })
    await db.update(albums).set({ artworkAssetId: art.id }).where(eq(albums.id, album.albumId))
    const song = album.tracks[0]!.recordingId
    covered.add(song)
    onTestFinished(() => { covered.delete(song) })
    await db.insert(albums).values(Array.from({ length: 45 }, (_, i) => ({
      id: newId(), primaryArtistId: artist.id, artistCredit: artist.name, year: 1967,
      title: `Stub ${i}`, titleKey: `stub ${i}`, matchKey: `stub ${i}`, artworkAssetId: art.id,
    })))
    const search = body(await app.inject({
      method: 'GET', url: '/api/v1/search?q=1960s&scope=server&catalog=false', headers,
    }), SearchResponse)
    const preview = search.library.mixes?.find(m => m.presetSlug === 'decade:1960s')
    expect(preview?.artworks[0]?.id).toBe(art.id)
    expect(await db.select().from(presetMixes).where(eq(presetMixes.userId, id))).toHaveLength(0)
    const detail = body(await app.inject({
      method: 'GET', url: '/api/v1/mixes/preset/decade%3A1960s', headers,
    }), MixDetail)
    expect(detail.id).toBe(preview?.id)
    expect(detail.tracks.map(t => t.id)).toEqual([song])
  })

  it('keeps the original decade when a radio pick is also on a more recent album', async () => {
    const { id, headers } = await signIn()
    const single = await createAlbum({
      year: 1964, type: 'single', owned: true, source: 'provider:example', tracks: [{ title: 'Early song' }],
    })
    const song = single.tracks[0]!.recordingId
    const newer = await createAlbum({ year: 2014, artist: single.artist, tracks: [{ title: 'Early song' }] })
    await db.execute(sql`update release_tracks set recording_id = ${song} where release_id = ${newer.releaseId}`)
    await db.insert(likes).values({ userId: id, entityType: 'artist', entityId: single.artist.id })
    const radio = vi.spyOn(enrichment, 'artistRadioTracks').mockResolvedValue([song])
    onTestFinished(() => { radio.mockRestore() })
    const detail = body(await app.inject({
      method: 'GET', url: '/api/v1/mixes/preset/decade%3A1960s', headers,
    }), MixDetail)
    expect(radio).toHaveBeenCalled()
    expect(detail.tracks.find(t => t.id === song)?.album?.id).toBe(single.albumId)
  })

  it('rechecks preview songs when the preferred decade sample has track lists but no coverage', async () => {
    const { id, headers } = await signIn({ canAcquire: true })
    const artist = await createArtist()
    await db.insert(likes).values({ userId: id, entityType: 'artist', entityId: artist.id })
    for (let i = 0; i < 45; i++) {
      await createAlbum({ year: 1959, artist, tracks: [{ title: `Unavailable ${i}` }] })
    }
    const album = await createAlbum({ year: 1957, tracks: [{ title: 'Available song' }] })
    const song = album.tracks[0]!.recordingId
    covered.add(song)
    setPresetSignalsCacheTtlMs(60_000)
    clearPresetSignalsCache()
    onTestFinished(() => {
      covered.delete(song)
      setPresetSignalsCacheTtlMs(null)
      clearPresetSignalsCache()
    })
    const search = body(await app.inject({
      method: 'GET', url: '/api/v1/search?q=1950s&type=mix&scope=server&catalog=false', headers,
    }), SearchResponse)
    expect(search.library.mixes?.map(m => m.presetSlug)).toContain('decade:1950s')
    const url = '/api/v1/mixes/preset/decade%3A1950s'
    const detail = body(await app.inject({ method: 'GET', url, headers }), MixDetail)
    expect(detail.tracks.map(t => t.id)).toEqual([song])
    // A second listener sees the same cached sample, but cannot play the blocked song.
    const blocked = await signIn({ canAcquire: true })
    await db.insert(likes).values({ userId: blocked.id, entityType: 'artist', entityId: artist.id })
    await db.insert(blockedTracks).values({ userId: blocked.id, recordingId: song })
    expect(errorCode(await app.inject({ method: 'GET', url, headers: blocked.headers }), 409)).toBe('not_playable')
    covered.delete(song)
    const other = await signIn({ canAcquire: true })
    expect(errorCode(await app.inject({ method: 'GET', url, headers: other.headers }), 409)).toBe('not_playable')
  })

  it('checks listener restrictions separately on a cached decade with only a release date', async () => {
    const listener = await signIn()
    const restricted = await signIn({ explicitRestricted: true })
    const blocked = await signIn()
    const skipped = await signIn()
    const album = await createAlbum({ year: 1988, owned: true, tracks: [
      { title: 'Full song', explicit: true }, { title: 'Intro', durationMs: 15_000 },
    ] })
    await db.update(albums).set({ year: null }).where(eq(albums.id, album.albumId))
    const song = album.tracks[0]!.recordingId
    await db.insert(blockedTracks).values({ userId: blocked.id, recordingId: song })
    await createPlay({ userId: skipped.id, recordingId: song, minutesAgo: 10, completed: false })
    await createPlay({ userId: skipped.id, recordingId: song, minutesAgo: 20, completed: false })
    await db.execute(sql`update plays set skipped = true where user_id = ${skipped.id}`)
    setPresetSignalsCacheTtlMs(60_000)
    clearPresetSignalsCache()
    onTestFinished(() => {
      setPresetSignalsCacheTtlMs(null)
      clearPresetSignalsCache()
    })
    const visible = async (headers: typeof listener.headers) => {
      const search = body(await app.inject({
        method: 'GET', url: '/api/v1/search?q=1980s&type=mix&scope=server&catalog=false', headers,
      }), SearchResponse)
      return search.library.mixes?.some(m => m.presetSlug === 'decade:1980s') ?? false
    }
    expect(await visible(listener.headers)).toBe(true)
    expect(await visible(restricted.headers)).toBe(false)
    expect(await visible(blocked.headers)).toBe(false)
    expect(await visible(skipped.headers)).toBe(false)
    const detail = body(await app.inject({
      method: 'GET', url: '/api/v1/mixes/preset/decade%3A1980s', headers: listener.headers,
    }), MixDetail)
    expect(detail.tracks.map(t => t.id)).toEqual([song])
  })

  it('samples unique songs only from the requested era on a cold fallback', async () => {
    const album = await createAlbum({ year: 1983, owned: true, tracks: [{ title: 'One song' }] })
    const recordingId = album.tracks[0]!.recordingId
    await createFile({ rootId: album.rootId!, albumId: album.albumId, recordingId })
    await createAlbum({ year: 1991, owned: true })
    const samples = await decadeSamples(false, 12, { from: 1980, to: 1989 })
    expect(samples.map(row => row.decade)).toEqual([1980])
    expect(samples[0]?.sampleAlbums.find(a => a.id === album.albumId)?.trackIds).toEqual([recordingId])
  })

  it('omits short intros with a duration only on the release track', async () => {
    const album = await createAlbum({ year: 1954, owned: true, tracks: [{ title: 'Intro', durationMs: 15_000 }] })
    await db.execute(sql`update recordings set duration_ms = null where id = ${album.tracks[0]!.recordingId}`)
    const samples = await decadeSamples(false, 12)
    expect(samples.flatMap(row => row.sampleAlbums.map(a => a.id))).not.toContain(album.albumId)
  })

  it('finds remaining unplayed artists in SQL and excludes played artists even when primary_artist_id is null', async () => {
    const { id: userId, headers } = await signIn()
    const played = await createArtist({ name: 'Played Fallback Act' })
    const unplayed = await createArtist({ name: 'Only Remaining New Act' })
    const playedAlbum = await createAlbum({
      artist: played, owned: true,
      tracks: Array.from({ length: 4 }, (_, i) => ({ title: `Played Cut ${i}`, durationMs: 180_000 })),
    })
    const unplayedAlbum = await createAlbum({
      artist: unplayed, owned: true,
      tracks: Array.from({ length: 3 }, (_, i) => ({ title: `Fresh Cut ${i}`, durationMs: 180_000 })),
    })
    // Mark every other artist in the test database as hearted so `unplayed` is the sole unplayed artist.
    await db.execute(sql`
      insert into likes (user_id, entity_type, entity_id)
      select ${userId}, 'artist', a.id from artists a
      where a.id <> ${unplayed.id} and a.id <> ${played.id}
      on conflict do nothing`)
    // Play one track by `played`, then null out primary_artist_id on its other tracks so only recording_artists links them.
    await createPlay({ userId, recordingId: playedAlbum.tracks[0]!.recordingId, minutesAgo: 30 })
    for (const track of playedAlbum.tracks.slice(1)) {
      await db.execute(sql`update recordings set primary_artist_id = null where id = ${track.recordingId}`)
    }
    const detail = body(await app.inject({
      method: 'GET', url: '/api/v1/mixes/preset/discovery%3Anew-to-you', headers,
    }), MixDetail)
    expect(detail.tracks.length).toBeGreaterThan(0)
    const unplayedIds = new Set(unplayedAlbum.tracks.map(t => t.recordingId))
    expect(detail.tracks.every(t => unplayedIds.has(t.id))).toBe(true)
  })
})
