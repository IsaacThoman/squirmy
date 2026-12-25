import { HomeResponse, LibraryItemPage, MixDetail, MixPage, SyncSnapshotPage, UserSettings } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { albums, homePicks } from '../../database/schema.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { createAsset, createPlay } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { recordCollectionPlay } from '../sessions/collection-plays.js'
import { homeMixId } from './home-mixes.js'

describe('home live mixes (Most played & Rediscover)', () => {
  useTestDatabase()
  let app: FastifyInstance

  beforeAll(async () => {
    app = await buildApp()
  })
  afterAll(async () => {
    await app.close()
  })

  it('exposes Most played and Rediscover as saveable, pinnable, syncable live mixes', async () => {
    const user = await signIn()
    const other = await signIn()
    const artistA = await createArtist({ name: 'Atlas' })
    const artistB = await createArtist({ name: 'Beacon' })
    const albumA = await createAlbum({ artist: artistA, owned: true, title: 'First Light', tracks: [{ title: 'Dawn' }, { title: 'Noon' }] })
    const albumB = await createAlbum({ artist: artistB, owned: true, title: 'Harbor', tracks: [{ title: 'Tide' }] })
    await db.update(albums).set({ artworkAssetId: (await createAsset()).id }).where(eq(albums.id, albumA.albumId))
    await db.update(albums).set({ artworkAssetId: (await createAsset()).id }).where(eq(albums.id, albumB.albumId))

    // Plays for Most played, and a stored Rediscover pick.
    await createPlay({ userId: user.id, recordingId: albumA.tracks[0]!.recordingId, albumId: albumA.albumId, minutesAgo: 15 })
    await createPlay({ userId: user.id, recordingId: albumA.tracks[0]!.recordingId, albumId: albumA.albumId, minutesAgo: 10 })
    await createPlay({ userId: user.id, recordingId: albumB.tracks[0]!.recordingId, albumId: albumB.albumId, minutesAgo: 5 })
    await db.insert(homePicks).values({
      userId: user.id,
      generatedAt: new Date(),
      rediscover: [{ id: albumA.tracks[1]!.recordingId, albumId: albumA.albumId }],
    })

    const mostPlayedId = homeMixId(user.id, 'most-played')
    const rediscoverId = homeMixId(user.id, 'rediscover')

    // Home attaches each live mix summary to its tracks section.
    const home = body(await app.inject({ url: '/api/v1/home', headers: user.headers }), HomeResponse)
    const mostPlayedSection = home.sections.find((s) => s.id === 'most-played')
    const rediscoverSection = home.sections.find((s) => s.id === 'rediscover')
    expect(mostPlayedSection?.kind).toBe('tracks')
    expect(rediscoverSection?.kind).toBe('tracks')
    if (mostPlayedSection?.kind === 'tracks') {
      expect(mostPlayedSection.mix).toMatchObject({ id: mostPlayedId, name: 'Most played', liked: false, trackCount: 2, seed: null, mostPlayedWindow: '90d' })
      expect(mostPlayedSection.mix?.artworks).toHaveLength(2)
    }
    if (rediscoverSection?.kind === 'tracks') {
      expect(rediscoverSection.mix).toMatchObject({ id: rediscoverId, name: 'Rediscover', liked: false, trackCount: 1, seed: null })
    }

    // Another user cannot read or save this user's home mix ids.
    expect(errorCode(await app.inject({ url: `/api/v1/mixes/${mostPlayedId}`, headers: other.headers }), 404)).toBe('not_found')
    expect(errorCode(await app.inject({ method: 'PUT', url: `/api/v1/me/likes/mix/${mostPlayedId}`, headers: other.headers }), 404)).toBe('mix_not_found')

    // Save both to the library and pin Most played.
    expect((await app.inject({ method: 'PUT', url: `/api/v1/me/likes/mix/${mostPlayedId}`, headers: user.headers })).statusCode).toBe(200)
    expect((await app.inject({ method: 'PUT', url: `/api/v1/me/likes/mix/${rediscoverId}`, headers: user.headers })).statusCode).toBe(200)
    expect((await app.inject({ method: 'PUT', url: `/api/v1/me/pins/mix/${mostPlayedId}`, headers: user.headers })).statusCode).toBe(200)

    // GET /mixes/:id serves live tracks and liked: true.
    const detail = body(await app.inject({ url: `/api/v1/mixes/${mostPlayedId}`, headers: user.headers }), MixDetail)
    expect(detail).toMatchObject({ id: mostPlayedId, name: 'Most played', liked: true, trackCount: 2 })
    expect(detail.tracks.map((track) => track.id)).toEqual([albumA.tracks[0]!.recordingId, albumB.tracks[0]!.recordingId])

    // Listed in Library → Mixes (`GET /me/likes/mix`) and Library → All (`GET /library/items`).
    const likedMixes = body(await app.inject({ url: '/api/v1/me/likes/mix', headers: user.headers }), MixPage)
    expect(likedMixes.items.map((mix) => mix.name).sort()).toEqual(['Most played', 'Rediscover'])

    const items = body(await app.inject({ url: '/api/v1/library/items?sort=played&limit=20', headers: user.headers }), LibraryItemPage)
    expect(items.items[0]).toMatchObject({ kind: 'mix', pinned: true, mix: { id: mostPlayedId, name: 'Most played' } })
    expect(items.items.some((item) => item.kind === 'mix' && item.mix.id === rediscoverId)).toBe(true)

    // Jump back in lists Most played when played from.
    await recordCollectionPlay(user.id, { type: 'mix', id: mostPlayedId, title: 'Most played' }, Date.now())
    const homeAfter = body(await app.inject({ url: '/api/v1/home', headers: user.headers }), HomeResponse)
    const jump = homeAfter.sections.find((s) => s.id === 'jump-back-in')
    expect(jump?.kind === 'items' && jump.items[0]).toMatchObject({ kind: 'mix', mix: { id: mostPlayedId, name: 'Most played', liked: true } })

    // Included in library sync snapshot.
    const mixes: string[] = []
    let cursor: string | null = null
    do {
      const snap: SyncSnapshotPage = body(await app.inject({
        url: `/api/v1/sync/snapshot${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
        headers: user.headers,
      }), SyncSnapshotPage)
      mixes.push(...snap.mixes.map((mix) => mix.id))
      cursor = snap.nextCursor
    } while (cursor)
    expect(mixes.sort()).toEqual([mostPlayedId, rediscoverId].sort())

    // Removing from library clears it from saved mixes.
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/me/likes/mix/${rediscoverId}`, headers: user.headers })).statusCode).toBe(200)
    const afterRemove = body(await app.inject({ url: '/api/v1/me/likes/mix', headers: user.headers }), MixPage)
    expect(afterRemove.items.map((mix) => mix.id)).toEqual([mostPlayedId])
  })

  it('respects the user’s mostPlayedWindow preference across Home and /mixes/:id', async () => {
    const user = await signIn()
    const artist = await createArtist({ name: 'Chronos' })
    const album = await createAlbum({
      artist,
      owned: true,
      title: 'Eras',
      tracks: [
        { title: 'This Week' },
        { title: 'This Month' },
        { title: 'This Quarter' },
        { title: 'This Year' },
        { title: 'Ancient' },
      ],
    })
    const [week, month, quarter, year, ancient] = album.tracks.map((t) => t.recordingId) as [string, string, string, string, string]
    const days = 24 * 60
    // Spread plays across every timeframe bucket, with older tracks having more plays so
    // wider windows visibly change the ranking.
    await createPlay({ userId: user.id, recordingId: week, albumId: album.albumId, minutesAgo: 2 * days })
    for (let i = 0; i < 2; i++) await createPlay({ userId: user.id, recordingId: month, albumId: album.albumId, minutesAgo: (15 + i) * days })
    for (let i = 0; i < 3; i++) await createPlay({ userId: user.id, recordingId: quarter, albumId: album.albumId, minutesAgo: (50 + i) * days })
    for (let i = 0; i < 4; i++) await createPlay({ userId: user.id, recordingId: year, albumId: album.albumId, minutesAgo: (180 + i) * days })
    for (let i = 0; i < 5; i++) await createPlay({ userId: user.id, recordingId: ancient, albumId: album.albumId, minutesAgo: (500 + i) * days })

    const mostPlayedId = homeMixId(user.id, 'most-played')
    const setWindow = async (mostPlayedWindow: '7d' | '30d' | '90d' | '365d' | 'all') => {
      const updated = body(await app.inject({
        method: 'PATCH',
        url: '/api/v1/me/settings',
        headers: user.headers,
        payload: { mostPlayedWindow },
      }), UserSettings)
      expect(updated.mostPlayedWindow).toBe(mostPlayedWindow)
    }

    // Default 90d: quarter (3), month (2), week (1).
    expect(body(await app.inject({ url: `/api/v1/mixes/${mostPlayedId}`, headers: user.headers }), MixDetail)).toMatchObject({
      mostPlayedWindow: '90d',
      tracks: [{ id: quarter }, { id: month }, { id: week }],
    })

    // 7d: only week.
    await setWindow('7d')
    const seven = body(await app.inject({ url: `/api/v1/mixes/${mostPlayedId}`, headers: user.headers }), MixDetail)
    expect(seven.mostPlayedWindow).toBe('7d')
    expect(seven.tracks.map((t) => t.id)).toEqual([week])
    const homeSeven = body(await app.inject({ url: '/api/v1/home', headers: user.headers }), HomeResponse)
    const sectionSeven = homeSeven.sections.find((s) => s.id === 'most-played')
    expect(sectionSeven?.kind === 'tracks' && sectionSeven.tracks.map((t) => t.id)).toEqual([week])
    expect(sectionSeven?.kind === 'tracks' && sectionSeven.mix?.mostPlayedWindow).toBe('7d')

    // 30d: month (2), week (1).
    await setWindow('30d')
    expect(body(await app.inject({ url: `/api/v1/mixes/${mostPlayedId}`, headers: user.headers }), MixDetail).tracks.map((t) => t.id)).toEqual([month, week])

    // 365d: year (4), quarter (3), month (2), week (1).
    await setWindow('365d')
    expect(body(await app.inject({ url: `/api/v1/mixes/${mostPlayedId}`, headers: user.headers }), MixDetail).tracks.map((t) => t.id)).toEqual([year, quarter, month, week])

    // All time: ancient (5) leads the full list.
    await setWindow('all')
    const allTime = body(await app.inject({ url: `/api/v1/mixes/${mostPlayedId}`, headers: user.headers }), MixDetail)
    expect(allTime.mostPlayedWindow).toBe('all')
    expect(allTime.tracks.map((t) => t.id)).toEqual([ancient, year, quarter, month, week])

    // A user with no recent plays still gets an empty live mix carrying the chosen window so
    // clients can keep the screen open and switch back.
    const quiet = await signIn()
    await createPlay({ userId: quiet.id, recordingId: ancient, albumId: album.albumId, minutesAgo: 500 * days })
    body(await app.inject({ method: 'PATCH', url: '/api/v1/me/settings', headers: quiet.headers, payload: { mostPlayedWindow: '7d' } }), UserSettings)
    const emptySeven = body(await app.inject({ url: `/api/v1/mixes/${homeMixId(quiet.id, 'most-played')}`, headers: quiet.headers }), MixDetail)
    expect(emptySeven).toMatchObject({ mostPlayedWindow: '7d', trackCount: 0, tracks: [] })
  })
})
