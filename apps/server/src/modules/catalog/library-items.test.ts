import { LibraryItemPage, LibraryItemsSort, MixDetail, MixPage, type LibraryItem } from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { albums, collectionPlays, libraryPins, likes, mediaFiles, mixes, playlists, similarMixes } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist, createUser } from '../../test/factories.js'
import { mergeAlbum } from '../matching/merge.js'
import { pinLibraryItem } from '../userdata/library-pins.js'
import { LIKED_SONGS_ID, libraryItemOrders } from './library-items.js'

const day = (n: number) => new Date(Date.UTC(2026, 0, n))

describe('the Library\'s All', () => {
  useTestDatabase()
  let app: FastifyInstance
  let user: Awaited<ReturnType<typeof signIn>>
  /** Names of the items, keyed by id: what the expectations are written in. */
  const names = new Map<string, string>()

  const label = (item: LibraryItem) => {
    switch (item.kind) {
      case 'liked': return 'Liked Songs'
      case 'album': return names.get(item.album.id)!
      case 'artist': return names.get(item.artist.id)!
      case 'playlist': return names.get(item.playlist.id)!
      case 'mix': return names.get(item.mix.id) ?? item.mix.name
    }
  }

  async function page(query: string): Promise<LibraryItemPage> {
    return body(await app.inject({ url: `/api/v1/library/items${query}`, headers: user.headers }), LibraryItemPage)
  }

  /** Walks the whole list `limit` at a time and names what it holds, in order. */
  async function walk(query: string, limit: number): Promise<string[]> {
    const shown: string[] = []
    let cursor: string | null = null
    for (let index = 0; index < 50; index++) {
      const separator = query ? '&' : '?'
      const result: LibraryItemPage = await page(`${query}${separator}limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`)
      expect(result.items.length).toBeLessThanOrEqual(limit)
      shown.push(...result.items.map(label))
      cursor = result.nextCursor
      if (!cursor) return shown
    }
    throw new Error('Pagination did not end')
  }

  const played = (type: 'album' | 'artist' | 'playlist' | 'liked', entityId: string, playedAt: Date) =>
    db.insert(collectionPlays).values({ userId: user.id, entityType: type, entityId, playedAt })
      .onConflictDoUpdate({ target: [collectionPlays.userId, collectionPlays.entityType, collectionPlays.entityId], set: { playedAt } })

  let bright: Awaited<ReturnType<typeof createAlbum>>
  let quiet: Awaited<ReturnType<typeof createAlbum>>
  let roadTrip: string
  let zed: { id: string; name: string }
  let moss: { id: string; name: string }

  beforeAll(async () => {
    app = await buildApp()
    user = await signIn({ username: 'listener', settings: { libraryIncludesServerMusic: true } })
    const other = await createUser({ username: 'other' })
    moss = await createArtist({ name: 'Moss' })
    zed = await createArtist({ name: 'Zed' })
    const lone = await createArtist({ name: 'Lone' })
    const ghost = await createArtist({ name: 'Ghost' })
    bright = await createAlbum({ artist: moss, title: 'Bright', year: 2001, owned: true })
    quiet = await createAlbum({ artist: zed, title: 'Quiet', year: 2010 })
    const notMine = await createAlbum({ artist: ghost, title: 'Not mine' })
    for (const [id, name] of [[moss.id, 'Moss'], [zed.id, 'Zed'], [lone.id, 'Lone'], [bright.albumId, 'Bright'], [quiet.albumId, 'Quiet']] as const) names.set(id, name)

    // Bright's files arrive on day 1; it is the collection's, so Moss is in the library then too.
    await db.update(mediaFiles).set({ addedAt: day(1) }).where(eq(mediaFiles.albumId, bright.albumId))
    await db.update(albums).set({ genres: ['Rock'] }).where(eq(albums.id, bright.albumId))
    roadTrip = newId()
    const evening = newId()
    const hidden = newId()
    names.set(roadTrip, 'Road Trip').set(evening, 'Evening')
    await db.insert(playlists).values([
      { id: roadTrip, ownerId: user.id, name: 'Road Trip', createdAt: day(2) },
      { id: evening, ownerId: other.id, name: 'Evening', isPublic: true, createdAt: day(5) },
      // Someone else's private playlist is never listed, played or not.
      { id: hidden, ownerId: other.id, name: 'Hidden', createdAt: day(8) },
    ])
    await db.insert(likes).values([
      // A saved album without files: Quiet. Zed, its artist, is not hearted, so stays out.
      { userId: user.id, entityType: 'album', entityId: quiet.albumId, createdAt: day(3) },
      { userId: user.id, entityType: 'artist', entityId: lone.id, createdAt: day(4) },
      { userId: user.id, entityType: 'recording', entityId: bright.tracks[0]!.recordingId, createdAt: day(6) },
      // Saving Moss later than its album came places it then.
      { userId: user.id, entityType: 'artist', entityId: moss.id, createdAt: day(7) },
    ])
    // Plays of what is not in the library leave it out.
    await played('playlist', hidden, day(40))
    await played('album', notMine.albumId, day(41))
  })
  afterAll(async () => {
    await app.close()
  })

  it('requires a signed-in user and a cursor of its own order', async () => {
    expect(errorCode(await app.inject({ url: '/api/v1/library/items' }), 401)).toBe('unauthorized')
    const { nextCursor } = await page('?sort=title&limit=1')
    expect(errorCode(await app.inject({ url: `/api/v1/library/items?sort=recent&cursor=${nextCursor}`, headers: user.headers }), 400)).toBe('invalid_cursor')
  })

  it('lists albums, artists, playlists and Liked Songs together in every order, page by page', async () => {
    const expected: Record<Exclude<LibraryItemsSort, 'played'>, string[]> = {
      // When each entered the library. Zed is not in it: saving Quiet does not bring in its artist.
      recent: ['Moss', 'Liked Songs', 'Evening', 'Lone', 'Quiet', 'Road Trip', 'Bright'],
      title: ['Bright', 'Evening', 'Liked Songs', 'Lone', 'Moss', 'Quiet', 'Road Trip'],
      // By creator: Liked Songs and Road Trip are the listener's, an artist leads its own albums.
      artist: ['Liked Songs', 'Road Trip', 'Lone', 'Moss', 'Bright', 'Evening', 'Quiet'],
      // Only albums have a year; the rest follow by title.
      year: ['Quiet', 'Bright', 'Evening', 'Liked Songs', 'Lone', 'Moss', 'Road Trip'],
    }
    for (const [sort, names] of Object.entries(expected)) {
      for (const limit of [1, 2, 3, 50]) expect(await walk(`?sort=${sort}`, limit), `${sort} by ${limit}`).toEqual(names)
    }
  })

  it('puts what was played first, most recent first, then the rest by when it was added', async () => {
    // Nothing played yet: the recently added order.
    expect(await walk('', 50)).toEqual(['Moss', 'Liked Songs', 'Evening', 'Lone', 'Quiet', 'Road Trip', 'Bright'])

    // Zed was played from, but is not hearted: playing never adds to the library.
    await played('artist', moss.id, day(31))
    await played('artist', zed.id, day(32))
    await played('album', bright.albumId, day(33))
    await played('playlist', roadTrip, day(34))
    const order = ['Road Trip', 'Bright', 'Moss', 'Liked Songs', 'Evening', 'Lone', 'Quiet']
    for (const limit of [1, 2, 3, 4, 50]) expect(await walk('', limit), `by ${limit}`).toEqual(order)
    expect(await walk('?sort=played', 2)).toEqual(order)

    const first = await page('?limit=4')
    expect(first.items.map((item) => item.playedAt)).toEqual([day(34).toISOString(), day(33).toISOString(), day(31).toISOString(), null])
    expect(first.items[1]).toMatchObject({ kind: 'album', album: { id: bright.albumId, title: 'Bright' } })
    expect(first.items[2]).toMatchObject({ kind: 'artist', artist: { id: moss.id, name: 'Moss', inLibrary: true } })

    // Playing Liked Songs again moves it to the front.
    await played('liked', LIKED_SONGS_ID, day(35))
    expect((await walk('', 3)).slice(0, 2)).toEqual(['Liked Songs', 'Road Trip'])
    expect((await page('?limit=1')).items).toEqual([{ kind: 'liked', playedAt: day(35).toISOString(), pinned: false }])
  })

  it('keeps a genre to its albums', async () => {
    expect(await walk('?genre=rock', 1)).toEqual(['Bright'])
    expect(await walk('?sort=title&genre=Rock', 1)).toEqual(['Bright'])
    expect(await walk('?sort=recent&genre=Jazz', 1)).toEqual([])
  })

  it('keeps an album\'s plays through a merge, the later one winning', async () => {
    const twin = await createAlbum({ artist: zed, title: 'Quiet (twin)' })
    await db.insert(likes).values({ userId: user.id, entityType: 'album', entityId: twin.albumId, createdAt: day(9) })
    await played('album', twin.albumId, day(60))
    await played('album', quiet.albumId, day(50))
    await mergeAlbum(twin.albumId, quiet.albumId)
    const rows = await db.select().from(collectionPlays).where(sql`${collectionPlays.userId} = ${user.id} and ${collectionPlays.entityType} = 'album'`)
    expect(rows.filter((row) => row.entityId === twin.albumId)).toEqual([])
    expect(rows.find((row) => row.entityId === quiet.albumId)?.playedAt).toEqual(day(60))
    expect((await walk('', 1))[0]).toBe('Quiet')
  })

  it('puts what was just added at the top of Recently played, as a play would', async () => {
    const fresh = await createAlbum({ artist: zed, title: 'Fresh' })
    const restored = await createAlbum({ artist: zed, title: 'Restored' })
    names.set(fresh.albumId, 'Fresh').set(restored.albumId, 'Restored')
    const heart = (type: string, id: string, query = '') =>
      app.inject({ method: 'PUT', url: `/api/v1/me/likes/${type}/${id}${query}`, headers: user.headers })

    expect((await heart('album', fresh.albumId)).statusCode).toBe(200)
    expect((await walk('', 2))[0]).toBe('Fresh')
    expect((await page('?limit=1')).items[0]).toMatchObject({ kind: 'album', album: { id: fresh.albumId }, playedAt: expect.any(String) })

    // Undo puts a save back where it was, so it does not move to the top.
    expect((await heart('album', restored.albumId, `?savedAt=${day(3).toISOString()}`)).statusCode).toBe(200)
    expect((await walk('', 2))[0]).toBe('Fresh')

    // A liked song adds to Liked Songs.
    expect((await heart('track', fresh.tracks[0]!.recordingId)).statusCode).toBe(200)
    expect((await walk('', 2))[0]).toBe('Liked Songs')

    // Hearting what is already saved changes nothing.
    expect((await heart('album', fresh.albumId)).statusCode).toBe(200)
    expect((await walk('', 2))[0]).toBe('Liked Songs')

    const created = await app.inject({ method: 'POST', url: '/api/v1/playlists', headers: user.headers, payload: { name: 'New mix' } })
    expect(created.statusCode).toBe(201)
    names.set(created.json<{ id: string }>().id, 'New mix')
    expect((await walk('', 2)).slice(0, 3)).toEqual(['New mix', 'Liked Songs', 'Fresh'])
  })

  it('adds hearted daily and similar mixes to the library, lists them in All and /me/likes/mix, and removes them cleanly', async () => {
    const other = await createUser({ username: 'mix-other' })
    const dailyId = newId()
    const similarId = newId()
    const otherMixId = newId()
    const track = { id: bright.tracks[0]!.recordingId, albumId: bright.albumId, durationMs: 180_000 }
    await db.insert(mixes).values([
      { id: dailyId, userId: user.id, position: 1, label: 'Indie Folk', artistIds: [moss.id], tracks: [track] },
      { id: otherMixId, userId: other.id, position: 1, label: 'Other', artistIds: [moss.id], tracks: [track] },
    ])
    await db.insert(similarMixes).values({
      id: similarId, userId: user.id, seedType: 'album', seedId: bright.albumId, artistIds: [moss.id], tracks: [track],
    })

    // Another user's mix is 404; ratings refuse mixes.
    expect(errorCode(await app.inject({ method: 'PUT', url: `/api/v1/me/likes/mix/${otherMixId}`, headers: user.headers }), 404)).toBe('mix_not_found')
    expect((await app.inject({ method: 'PUT', url: `/api/v1/me/ratings/mix/${dailyId}`, headers: user.headers, payload: { rating: 5 } })).statusCode).toBe(400)

    // Unhearted mixes are not in the library.
    expect(body(await app.inject({ url: `/api/v1/mixes/${dailyId}`, headers: user.headers }), MixDetail).liked).toBe(false)
    expect((await walk('', 50))).not.toContain('Mix 1 · Indie Folk')

    // Hearting puts both in Library All (at the top of Recently played) and /me/likes/mix.
    expect((await app.inject({ method: 'PUT', url: `/api/v1/me/likes/mix/${dailyId}`, headers: user.headers })).statusCode).toBe(200)
    expect((await app.inject({ method: 'PUT', url: `/api/v1/me/likes/mix/${similarId}`, headers: user.headers })).statusCode).toBe(200)
    expect(body(await app.inject({ url: `/api/v1/mixes/${dailyId}`, headers: user.headers }), MixDetail).liked).toBe(true)
    const likedMixes = body(await app.inject({ url: '/api/v1/me/likes/mix', headers: user.headers }), MixPage)
    expect(likedMixes.items.map((mix) => [mix.id, mix.liked])).toEqual([[similarId, true], [dailyId, true]])

    for (const sort of ['played', 'recent', 'title', 'artist', 'year']) {
      const items = await walk(`?sort=${sort}`, 2)
      expect(items, sort).toContain('Mix 1 · Indie Folk')
      expect(items, sort).toContain('Similar to Bright')
    }
    // Genre filter keeps only albums.
    expect(await walk('?genre=rock', 10)).toEqual(['Bright'])

    // Unhearting removes them from All and /me/likes/mix.
    const removed = await app.inject({ method: 'DELETE', url: `/api/v1/me/likes/mix/${dailyId}`, headers: user.headers })
    expect(removed.statusCode).toBe(200)
    expect(removed.json<{ savedAt: string | null }>().savedAt).toEqual(expect.any(String))
    expect(await walk('', 50)).not.toContain('Mix 1 · Indie Folk')
    expect(await walk('', 50)).toContain('Similar to Bright')
    await app.inject({ method: 'DELETE', url: `/api/v1/me/likes/mix/${similarId}`, headers: user.headers })
  })

  it('matches listLibraryItems in libraryItemOrders across every sort, pins, and server-music setting', async () => {
    const custom = body(await app.inject({
      method: 'POST', url: '/api/v1/mixes', headers: user.headers,
      payload: { name: 'My rotation', config: { sources: [{ kind: 'library', weight: 100, scope: 'library', focus: 'all' }] } },
    }), MixDetail, 201)
    const itemId = (item: LibraryItem) => {
      switch (item.kind) {
        case 'liked': return LIKED_SONGS_ID
        case 'album': return item.album.id
        case 'artist': return item.artist.id
        case 'playlist': return item.playlist.id
        case 'mix': return item.mix.id
      }
    }
    const walkIds = async (sort: LibraryItemsSort) => {
      const ids: string[] = []
      let cursor: string | null = null
      do {
        const result = await page(`?sort=${sort}&limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
        ids.push(...result.items.map(itemId))
        cursor = result.nextCursor
      } while (cursor)
      return ids
    }

    await db.insert(libraryPins).values([
      { userId: user.id, entityType: 'album', entityId: quiet.albumId, pinnedAt: day(70) },
      { userId: user.id, entityType: 'liked', entityId: LIKED_SONGS_ID, pinnedAt: day(80) },
    ])
    try {
      for (const includeServerMusic of [true, false]) {
        await db.execute(sql`update users set settings = coalesce(settings, '{}'::jsonb) || jsonb_build_object('libraryIncludesServerMusic', ${includeServerMusic}::boolean) where id = ${user.id}`)
        const orders = await libraryItemOrders(user.id)
        expect(orders.order.recent).toContain(custom.id)
        expect(orders.order.played).not.toContain(custom.id)
        expect(orders.playedAt).not.toHaveProperty(custom.id)
        for (const sort of LibraryItemsSort.options) {
          const listed = await walkIds(sort)
          expect([...orders.pins, ...orders.order[sort]], `${sort} (server=${includeServerMusic})`).toEqual(listed)
        }
      }
      await db.insert(libraryPins).values({ userId: user.id, entityType: 'mix', entityId: custom.id })
      const pinned = await libraryItemOrders(user.id)
      expect(pinned.pins).not.toContain(custom.id)
      for (const sort of LibraryItemsSort.options) {
        expect([...pinned.pins, ...pinned.order[sort]], sort).toEqual(await walkIds(sort))
      }
      await pinLibraryItem(user.id, 'playlist', roadTrip)
      expect(await db.$count(libraryPins, eq(libraryPins.entityId, custom.id))).toBe(0)
    } finally {
      await db.execute(sql`update users set settings = coalesce(settings, '{}'::jsonb) || '{"libraryIncludesServerMusic": true}'::jsonb where id = ${user.id}`)
      await db.delete(libraryPins).where(eq(libraryPins.userId, user.id))
    }
  })
})
