import { HomeResponse, LibraryItemPage, MixDetail, MixPage, SyncSnapshotPage } from '@squirmy/contracts'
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
      expect(mostPlayedSection.mix).toMatchObject({ id: mostPlayedId, name: 'Most played', liked: false, trackCount: 2, seed: null })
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
})
