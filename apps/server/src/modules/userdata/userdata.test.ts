import {
  AddPlaylistItemsResult, AlbumDetail, AlbumPage, ArtistPage, CustomMixConfig, HistoryPage, MixPage, MixSchedule, Ok, PLAYLIST_ITEM_LIMIT, PLAYLIST_LIMIT, PlaylistDetail, PlaylistPage, PlaylistSummary, queryKeys, TrackPage,
  TrackSummary, UserSettings, WantPage,
} from '@squirmy/contracts'
import { and, asc, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance, InjectOptions } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { acquisitionProviders, albums, assets, customMixes, libraryRoots, likes, mediaFiles, mixes, playlistItems, playlists, plays, ratings, recordings, users, wants } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { invalidate, publishChanges } from '../../realtime/index.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { createAsset, createFile, createHolding, createHoldingProvider, createPlay } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createLibraryRoot } from '../../test/factories.js'
import { invalidateProviders } from '../acquisition/providers.js'
import { setRating } from './likes.js'
import { setPlaylistCollaborator } from './playlists.js'
import { refreshWants } from './wants.js'

vi.mock('../../realtime/index.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../realtime/index.js')>(),
  invalidate: vi.fn(async () => {}),
  publishChanges: vi.fn(async () => {}),
}))
const invalidated = vi.mocked(invalidate)
const changed = vi.mocked(publishChanges)

describe('userdata', () => {
  useTestDatabase()
  let app: FastifyInstance
  let mira: Awaited<ReturnType<typeof signIn>>
  let lune: Awaited<ReturnType<typeof signIn>>

  const call = (who: { headers: Record<string, string> }, options: InjectOptions) =>
    app.inject({ ...options, url: `/api/v1${options.url as string}`, headers: who.headers })

  beforeAll(async () => {
    app = await buildApp()
    mira = await signIn({ username: 'mira' })
    lune = await signIn({ username: 'lune' })
  })
  beforeEach(() => invalidated.mockClear())
  afterAll(async () => {
    await app.close()
  })

  describe('likes', () => {
    it('likes, lists newest first, and unlikes tracks, albums and artists', async () => {
      const album = await createAlbum({ owned: [0] })
      const [first, second, third] = album.tracks.map((track) => track.recordingId)
      for (const id of [first, second, third]) {
        body(await call(mira, { method: 'PUT', url: `/me/likes/track/${id}` }), Ok)
      }
      // Liking twice is harmless.
      body(await call(mira, { method: 'PUT', url: `/me/likes/track/${first}` }), Ok)
      body(await call(mira, { method: 'PUT', url: `/me/likes/album/${album.albumId}` }), Ok)
      body(await call(mira, { method: 'PUT', url: `/me/likes/artist/${album.artist.id}` }), Ok)

      const pages: string[] = []
      let cursor: string | null = null
      do {
        const page: TrackPage = body(await call(mira, { url: `/me/likes/track?limit=2${cursor ? `&cursor=${cursor}` : ''}` }), TrackPage)
        pages.push(...page.items.map((track) => track.id))
        expect(page.items.every((track) => track.liked)).toBe(true)
        cursor = page.nextCursor
      } while (cursor)
      expect(pages).toEqual([third, second, first])
      expect(body(await call(mira, { url: '/me/likes/album' }), AlbumPage).items.map((item) => item.id)).toEqual([album.albumId])
      expect(body(await call(mira, { url: '/me/likes/artist' }), ArtistPage).items.map((item) => item.id)).toEqual([album.artist.id])
      // Likes are per user.
      expect(body(await call(lune, { url: '/me/likes/track' }), TrackPage).items).toEqual([])
      expect(body(await call(lune, { url: `/tracks/${first}` }), TrackSummary).liked).toBe(false)

      body(await call(mira, { method: 'DELETE', url: `/me/likes/track/${second}` }), Ok)
      body(await call(mira, { method: 'DELETE', url: `/me/likes/track/${second}` }), Ok)
      expect(body(await call(mira, { url: '/me/likes/track' }), TrackPage).items.map((track) => track.id)).toEqual([third, first])
    })

    it('tells the user\'s other devices what changed, refetching only the likes lists and Home', async () => {
      const album = await createAlbum()
      const track = album.tracks[0]!.recordingId
      invalidated.mockClear()
      changed.mockClear()
      await call(mira, { method: 'PUT', url: `/me/likes/track/${track}` })
      // Every copy of the track (album and artist pages, playlists, history, songs lists,
      // search results) takes the heart and its library state from the patch; only the lists
      // that gain or lose it are fetched again, and never a search.
      expect(changed.mock.calls).toEqual([[{ user: mira.id }, [{ kind: 'patch', entity: 'track', id: track, fields: { liked: true, inLibrary: true } }]]])
      expect(invalidated.mock.calls).toEqual([[{ user: mira.id }, [queryKeys.likes(), queryKeys.library(), queryKeys.home()]]])
      changed.mockClear()
      await call(mira, { method: 'DELETE', url: `/me/likes/track/${track}` })
      expect(changed.mock.calls[0]![1]).toEqual([{ kind: 'patch', entity: 'track', id: track, fields: { liked: false, inLibrary: false } }])
      changed.mockClear()
      await call(mira, { method: 'PUT', url: `/me/likes/album/${album.albumId}` })
      // A saved album's songs join as their files arrive. Its artists stay out of the library
      // (only their own heart brings them in), so nothing is said about them.
      const albumChanges = changed.mock.calls[0]![1]
      expect(albumChanges[0]).toEqual({ kind: 'patch', entity: 'album', id: album.albumId, fields: { liked: true, library: 'saved' } })
      expect(albumChanges.filter((change) => change.kind === 'patch' && change.entity === 'artist')).toEqual([])
      expect(albumChanges).toContainEqual({ kind: 'patch', entity: 'track', id: track, fields: { inLibrary: false } })
      changed.mockClear()
      await call(mira, { method: 'PUT', url: `/me/likes/artist/${album.artist.id}` })
      expect(changed.mock.calls[0]![1]).toEqual([{ kind: 'patch', entity: 'artist', id: album.artist.id, fields: { liked: true, inLibrary: true } }])
    })

    it('patches the album page a hearted bonus track is filed under', async () => {
      const album = await createAlbum({ owned: true })
      // A recording the album's release does not list, owned through a file filed under the album.
      const bonus = (await createAlbum({ tracks: [{ title: 'Hidden Track' }] })).tracks[0]!.recordingId
      await createFile({ rootId: (await createLibraryRoot()).id, recordingId: bonus, albumId: album.albumId })
      changed.mockClear()
      await call(mira, { method: 'PUT', url: `/me/likes/track/${bonus}` })
      // By id: the row on that album's page is patched with the rest; nothing is refetched for it.
      expect(changed.mock.calls[0]![1][0]).toMatchObject({ kind: 'patch', entity: 'track', id: bonus, fields: { liked: true } })
    })

    it('stores likes against the surviving row of a merge', async () => {
      const winner = await createAlbum()
      const loser = await createAlbum()
      await db.update(albums).set({ mergedIntoId: winner.albumId }).where(eq(albums.id, loser.albumId))
      body(await call(lune, { method: 'PUT', url: `/me/likes/album/${loser.albumId}` }), Ok)
      expect(body(await call(lune, { url: '/me/likes/album' }), AlbumPage).items.map((item) => item.id)).toEqual([winner.albumId])
      body(await call(lune, { method: 'DELETE', url: `/me/likes/album/${loser.albumId}` }), Ok)
      expect(body(await call(lune, { url: '/me/likes/album' }), AlbumPage).items).toEqual([])
    })

    it('rejects unknown entities and types', async () => {
      expect(errorCode(await call(mira, { method: 'PUT', url: `/me/likes/track/${newId()}` }), 404)).toBe('track_not_found')
      expect(errorCode(await call(mira, { method: 'PUT', url: `/me/likes/song/${newId()}` }), 400)).toBe('invalid_request')
      expect(errorCode(await call(mira, { url: '/me/likes/recording' }), 400)).toBe('invalid_request')
      expect(errorCode(await app.inject({ url: '/api/v1/me/likes/track' }), 401)).toBe('unauthorized')
    })

    it('rates through the native API: the summary carries it, and the user\'s devices hear it', async () => {
      const album = await createAlbum({ owned: true })
      const track = album.tracks[0]!.recordingId
      // Off by default: the heart stays the one control unless the user asks for stars.
      expect(body(await call(mira, { url: '/me/settings' }), UserSettings).showRatings).toBe(false)
      changed.mockClear()
      body(await call(mira, { method: 'PUT', url: `/me/ratings/track/${track}`, payload: { rating: 4 } }), Ok)
      expect(changed).toHaveBeenCalledWith({ user: mira.id }, [{ kind: 'patch', entity: 'track', id: track, fields: { rating: 4 } }])
      expect(body(await call(mira, { url: `/tracks/${track}` }), TrackSummary).rating).toBe(4)
      expect(body(await call(lune, { url: `/tracks/${track}` }), TrackSummary).rating).toBeNull()
      body(await call(mira, { method: 'PUT', url: `/me/ratings/track/${track}`, payload: { rating: 0 } }), Ok)
      expect(changed).toHaveBeenLastCalledWith({ user: mira.id }, [{ kind: 'patch', entity: 'track', id: track, fields: { rating: null } }])
      expect(body(await call(mira, { url: `/tracks/${track}` }), TrackSummary).rating).toBeNull()
      expect(errorCode(await call(mira, { method: 'PUT', url: `/me/ratings/track/${track}`, payload: { rating: 6 } }), 400)).toBe('invalid_request')
      expect(errorCode(await call(mira, { method: 'PUT', url: `/me/ratings/track/${newId()}`, payload: { rating: 3 } }), 404)).toBe('track_not_found')
      expect(body(await call(mira, { method: 'PATCH', url: '/me/settings', payload: { showRatings: true } }), UserSettings).showRatings).toBe(true)
    })

    // The app reads ratings in Subsonic's queries only; this reads what setRating stored.
    const trackRatings = async (userId: string, ids: string[]) => new Map((await db.select({ id: ratings.entityId, rating: ratings.rating }).from(ratings)
      .where(and(eq(ratings.userId, userId), eq(ratings.entityType, 'recording'), inArray(ratings.entityId, ids)))).map((row) => [row.id, row.rating]))

    it('sets and reads ratings', async () => {
      const album = await createAlbum()
      const track = album.tracks[0]!.recordingId
      await setRating(mira.id, 'track', track, 4)
      await setRating(mira.id, 'track', track, 5)
      await setRating(mira.id, 'album', album.albumId, 2)
      expect(await trackRatings(mira.id, [track, album.tracks[1]!.recordingId])).toEqual(new Map([[track, 5]]))
      expect(await trackRatings(lune.id, [track])).toEqual(new Map())
      await setRating(mira.id, 'track', track, 0)
      expect(await trackRatings(mira.id, [track])).toEqual(new Map())
      await expect(setRating(mira.id, 'track', track, 6)).rejects.toMatchObject({ code: 'invalid_rating' })
      await expect(setRating(mira.id, 'artist', newId(), 3)).rejects.toMatchObject({ code: 'artist_not_found' })
    })

    it('includes custom mixes in GET /me/likes/mix, treats liking them as a no-op, and refuses unliking', async () => {
      const mixer = await signIn()
      const album = await createAlbum({ owned: true })
      const track = { id: album.tracks[0]!.recordingId, albumId: album.albumId, durationMs: album.tracks[0]!.durationMs }
      const savedMixId = newId()
      const olderCustomId = newId()
      const newerCustomId = newId()
      const config = CustomMixConfig.parse({ sources: [{ kind: 'library', weight: 100 }] })
      const schedule = MixSchedule.parse({ cadence: 'manual' })

      await db.insert(mixes).values({ id: savedMixId, userId: mixer.id, position: 1, label: 'Indie', artistIds: [album.artist.id], tracks: [track] })
      await db.insert(customMixes).values([
        { id: olderCustomId, userId: mixer.id, name: 'Older Custom', config, schedule, artistIds: [album.artist.id], tracks: [track], createdAt: new Date('2025-01-01T00:00:00Z') },
        { id: newerCustomId, userId: mixer.id, name: 'Newer Custom', config, schedule, artistIds: [album.artist.id], tracks: [track], createdAt: new Date('2025-03-01T00:00:00Z') },
      ])
      body(await call(mixer, { method: 'PUT', url: `/me/likes/mix/${savedMixId}?savedAt=2025-02-01T00:00:00.000Z` }), Ok)

      // Liking an owned custom mix is a no-op and inserts no row in `likes`.
      body(await call(mixer, { method: 'PUT', url: `/me/likes/mix/${olderCustomId}` }), Ok)
      expect(await db.select().from(likes).where(and(eq(likes.userId, mixer.id), eq(likes.entityId, olderCustomId)))).toEqual([])

      // Unliking an owned custom mix fails with 409 custom_mix_cannot_unlike.
      expect(errorCode(await call(mixer, { method: 'DELETE', url: `/me/likes/mix/${olderCustomId}` }), 409)).toBe('custom_mix_cannot_unlike')

      // GET /me/likes/mix unions saved mixes and custom mixes ordered by created_at desc with keyset pagination.
      const seen: string[] = []
      let cursor: string | null = null
      do {
        const page: MixPage = body(await call(mixer, { url: `/me/likes/mix?limit=1${cursor ? `&cursor=${cursor}` : ''}` }), MixPage)
        seen.push(...page.items.map((mix) => mix.id))
        cursor = page.nextCursor
      } while (cursor)
      expect(seen).toEqual([newerCustomId, savedMixId, olderCustomId])
    })
  })

  describe('playlists', () => {
    const create = async (who: typeof mira, payload: object) =>
      body(await call(who, { method: 'POST', url: '/playlists', payload }), PlaylistSummary, 201)
    const add = (who: typeof mira, id: string, payload: object) => call(who, { method: 'POST', url: `/playlists/${id}/items`, payload })
    const positions = async (playlistId: string) =>
      (await db.select().from(playlistItems).where(eq(playlistItems.playlistId, playlistId)).orderBy(asc(playlistItems.position))).map((item) => item.position)

    it('creates, lists, reads and updates playlists with owner-only changes', async () => {
      const mine = await create(mira, { name: 'Morning', description: 'Slow start' })
      expect(mine).toMatchObject({ name: 'Morning', description: 'Slow start', ownerId: mira.id, ownerName: 'mira', isPublic: false, trackCount: 0, durationMs: 0, artworks: [] })
      expect(invalidated).toHaveBeenCalledWith({ user: mira.id }, [queryKeys.playlists(), queryKeys.libraryItems(), queryKeys.home(), queryKeys.search(), queryKeys.playlist(mine.id)])
      invalidated.mockClear()
      const shared = await create(lune, { name: 'Shared', isPublic: true })
      // Everyone refreshes the list once, the owner included (they are in 'all' too).
      expect(invalidated.mock.calls).toEqual([[[{ user: lune.id }, 'all'], [queryKeys.playlists(), queryKeys.libraryItems(), queryKeys.search(), queryKeys.playlist(shared.id)]], [{ user: lune.id }, [queryKeys.home()]]])
      const secret = await create(lune, { name: 'Secret' })

      const visible = body(await call(mira, { url: '/playlists' }), PlaylistPage).items.map((playlist) => playlist.name)
      expect(visible).toEqual(expect.arrayContaining(['Morning', 'Shared']))
      expect(visible).not.toContain('Secret')

      expect(body(await call(mira, { url: `/playlists/${shared.id}` }), PlaylistDetail).name).toBe('Shared')
      expect(errorCode(await call(mira, { url: `/playlists/${secret.id}` }), 404)).toBe('playlist_not_found')
      expect(errorCode(await call(mira, { method: 'PATCH', url: `/playlists/${secret.id}`, payload: { name: 'x' } }), 404)).toBe('playlist_not_found')
      expect(errorCode(await call(mira, { method: 'PATCH', url: `/playlists/${shared.id}`, payload: { name: 'Mine now' } }), 403)).toBe('forbidden')
      expect(errorCode(await add(mira, shared.id, { tracks: [{ trackId: newId() }] }), 403)).toBe('forbidden')
      expect(errorCode(await call(mira, { method: 'DELETE', url: `/playlists/${shared.id}` }), 403)).toBe('forbidden')
      expect(errorCode(await call(mira, { method: 'POST', url: '/playlists', payload: { name: '  ' } }), 400)).toBe('invalid_request')

      const updated = body(await call(mira, { method: 'PATCH', url: `/playlists/${mine.id}`, payload: { name: 'Evening', isPublic: true } }), PlaylistSummary)
      expect(updated).toMatchObject({ name: 'Evening', description: 'Slow start', isPublic: true })
      expect(body(await call(lune, { url: `/playlists/${mine.id}` }), PlaylistDetail).name).toBe('Evening')

      changed.mockClear()
      body(await call(lune, { method: 'DELETE', url: `/playlists/${secret.id}` }), Ok)
      expect(errorCode(await call(lune, { url: `/playlists/${secret.id}` }), 404)).toBe('playlist_not_found')
      // The owner's other devices close the playlist rather than keep the old copy.
      expect(changed).toHaveBeenCalledWith({ user: lune.id }, [{ kind: 'deleted', entity: 'playlist', ids: [secret.id] }])
      changed.mockClear()
      body(await call(mira, { method: 'DELETE', url: `/playlists/${mine.id}` }), Ok)
      expect(changed).toHaveBeenCalledWith([{ user: mira.id }, 'all'], [{ kind: 'deleted', entity: 'playlist', ids: [mine.id] }])
    })

    it('adds, moves and removes items, keeping unowned tracks', async () => {
      const owned = await createAlbum({ owned: true })
      const catalogOnly = await createAlbum()
      const cover = await createAsset()
      await db.update(albums).set({ artworkAssetId: cover.id }).where(eq(albums.id, owned.albumId))
      const playlist = await create(mira, { name: 'Mix' })
      const [a, b, c] = owned.tracks.map((track) => track.recordingId)
      const gray = catalogOnly.tracks[0]!.recordingId

      let detail = body(await add(mira, playlist.id, { tracks: [{ trackId: a }, { trackId: gray }, { trackId: b, albumId: owned.albumId }] }), PlaylistDetail)
      expect(detail.items.map((item) => [item.track.id, item.track.availability])).toEqual([[a, 'server'], [gray, 'none'], [b, 'server']])
      expect(detail).toMatchObject({ trackCount: 3, artworks: [{ id: cover.id }] })
      expect(detail.durationMs).toBe(owned.tracks[0]!.durationMs + owned.tracks[1]!.durationMs + catalogOnly.tracks[0]!.durationMs)
      // The album a track was added from is remembered even when the client sent none.
      expect(detail.items[1]!.track.album?.id).toBe(catalogOnly.albumId)

      detail = body(await add(mira, playlist.id, { tracks: [{ trackId: a }, { trackId: c }, { trackId: c }] }), PlaylistDetail)
      expect(detail.items.map((item) => item.track.id)).toEqual([a, gray, b, a, c, c])
      detail = body(await add(mira, playlist.id, { tracks: [{ trackId: a }, { trackId: c }], skipDuplicates: true }), PlaylistDetail)
      expect(detail.items).toHaveLength(6)
      expect(errorCode(await add(mira, playlist.id, { tracks: [{ trackId: a }, { trackId: newId() }] }), 400)).toBe('track_not_found')
      expect(errorCode(await add(mira, playlist.id, { tracks: [] }), 400)).toBe('invalid_request')

      const move = (itemId: string, toIndex: number) => call(mira, { method: 'POST', url: `/playlists/${playlist.id}/items/move`, payload: { itemId, toIndex } })
      detail = body(await move(detail.items[0]!.itemId, 3), PlaylistDetail)
      expect(detail.items.map((item) => item.track.id)).toEqual([gray, b, a, a, c, c])
      detail = body(await move(detail.items[4]!.itemId, 0), PlaylistDetail)
      expect(detail.items.map((item) => item.track.id)).toEqual([c, gray, b, a, a, c])
      detail = body(await move(detail.items[0]!.itemId, 99), PlaylistDetail)
      expect(detail.items.map((item) => item.track.id)).toEqual([gray, b, a, a, c, c])
      expect(errorCode(await move(newId(), 0), 404)).toBe('playlist_item_not_found')

      detail = body(await call(mira, { method: 'DELETE', url: `/playlists/${playlist.id}/items/${detail.items[1]!.itemId}` }), PlaylistDetail)
      expect(detail.items.map((item) => item.track.id)).toEqual([gray, a, a, c, c])
      expect(await positions(playlist.id)).toEqual([0, 1, 2, 3, 4])
      expect(errorCode(await call(mira, { method: 'DELETE', url: `/playlists/${playlist.id}/items/${newId()}` }), 404)).toBe('playlist_item_not_found')
    })

    describe('undoing a change', () => {
      const setup = async (count = 5) => {
        const { tracks } = await createAlbum({ owned: true, tracks: Array.from({ length: count }, (_, index) => ({ title: `T${index}` })) })
        const ids = tracks.map((track) => track.recordingId)
        const { id } = await create(mira, { name: 'Undo' })
        const send = (path: string, itemIds: string[], who = mira) => call(who, { method: 'POST', url: `/playlists/${id}/items/${path}`, payload: { itemIds } })
        const put = async (...trackIds: string[]) => body(await add(mira, id, { tracks: trackIds.map((trackId) => ({ trackId })) }), AddPlaylistItemsResult)
        const songs = (detail: PlaylistDetail) => detail.items.map((item) => ids.indexOf(item.track.id))
        const read = async () => body(await call(mira, { url: `/playlists/${id}` }), PlaylistDetail)
        return { id, ids, send, put, songs, read }
      }

      it('puts removed songs back as the same items, in the places they had', async () => {
        const { id, ids, send, put, songs } = await setup()
        const { items } = await put(...ids)
        for (const picked of [[0], [4], [2], [0, 1, 3], [1, 2, 4], [0, 1, 2, 3, 4]]) {
          const itemIds = picked.map((index) => items[index]!.itemId)
          const without = body(await send('remove', itemIds), PlaylistDetail)
          expect(songs(without)).toEqual([0, 1, 2, 3, 4].filter((index) => !picked.includes(index)))
          expect(body(await send('restore', itemIds.reverse()), PlaylistDetail).items).toEqual(items)
          expect(await positions(id)).toEqual([0, 1, 2, 3, 4])
        }
        // The single removal every client uses can be undone too, once.
        await call(mira, { method: 'DELETE', url: `/playlists/${id}/items/${items[1]!.itemId}` })
        expect(body(await send('restore', [items[1]!.itemId]), PlaylistDetail).items).toEqual(items)
        expect(errorCode(await send('restore', [items[1]!.itemId]), 409)).toBe('nothing_to_undo')
      })

      it('keeps what else changed meanwhile, and goes after the nearest song still there', async () => {
        const { id, ids, send, put, songs } = await setup(6)
        const { items } = await put(...ids.slice(0, 5))
        await send('remove', [items[2]!.itemId])
        // The song before it goes as well, the last comes first, and another is added.
        await send('remove', [items[1]!.itemId])
        await call(mira, { method: 'POST', url: `/playlists/${id}/items/move`, payload: { itemId: items[4]!.itemId, toIndex: 0 } })
        await put(ids[5]!)
        expect(songs(body(await send('restore', [items[2]!.itemId]), PlaylistDetail))).toEqual([4, 0, 2, 3, 5])
      })

      it('neither loses nor doubles a song added again by hand before a late undo', async () => {
        const { ids, send, put, songs, read } = await setup(3)
        const { items } = await put(...ids)
        await send('remove', [items[0]!.itemId])
        const again = await put(ids[0]!)
        expect(songs(body(await send('restore', [items[0]!.itemId]), PlaylistDetail))).toEqual([1, 2, 0])
        expect((await read()).items.at(-1)!.itemId).toBe(again.addedItemIds![0])

        // A copy that was there all along does not count as added again.
        await put(ids[1]!)
        await send('remove', [items[1]!.itemId])
        expect(songs(body(await send('restore', [items[1]!.itemId]), PlaylistDetail))).toEqual([1, 2, 0, 1])
      })

      it('takes back only the items an addition made, whatever happened to them since', async () => {
        const { id, ids, send, put, songs } = await setup(4)
        await put(ids[0]!)
        const [one, other] = await Promise.all([put(ids[1]!, ids[2]!), put(ids[1]!)])
        expect(one.addedItemIds).toHaveLength(2)
        expect(songs(body(await send('remove', other.addedItemIds!), PlaylistDetail))).toEqual([0, 1, 2])
        // Removed and added again by hand: the late undo leaves the new copy alone.
        await call(mira, { method: 'DELETE', url: `/playlists/${id}/items/${one.addedItemIds![0]}` })
        await put(ids[1]!)
        expect(songs(body(await send('remove', one.addedItemIds!), PlaylistDetail))).toEqual([0, 1])
        expect(songs(body(await send('remove', one.addedItemIds!), PlaylistDetail))).toEqual([0, 1])
        const skipped = body(await add(mira, id, { tracks: [{ trackId: ids[0]! }], skipDuplicates: true }), AddPlaylistItemsResult)
        expect(skipped.addedItemIds).toEqual([])
      })

      it('is for the person who removed them, while they may edit, for 15 minutes', async () => {
        const { id, ids, send, put } = await setup(2)
        const { items } = await put(...ids)
        const itemIds = [items[0]!.itemId]
        await setPlaylistCollaborator(mira.id, id, lune.id, 'edit')
        await send('remove', itemIds)
        expect(errorCode(await send('restore', itemIds, lune), 409)).toBe('nothing_to_undo')
        await setPlaylistCollaborator(mira.id, id, lune.id, 'add')
        expect(errorCode(await send('restore', itemIds, lune), 403)).toBe('forbidden')
        expect(errorCode(await send('remove', [items[1]!.itemId], lune), 403)).toBe('forbidden')
        const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000)
        try {
          expect(errorCode(await send('restore', itemIds), 409)).toBe('nothing_to_undo')
        } finally {
          now.mockRestore()
        }
      })
    })

    it('uses the covers of the first four distinct albums', async () => {
      const made: { album: Awaited<ReturnType<typeof createAlbum>>; cover: Awaited<ReturnType<typeof createAsset>> }[] = []
      for (let index = 0; index < 5; index++) {
        const album = await createAlbum({ tracks: [{ title: 'A' }, { title: 'B' }] })
        const cover = await createAsset()
        await db.update(albums).set({ artworkAssetId: cover.id }).where(eq(albums.id, album.albumId))
        made.push({ album, cover })
      }
      // An album without a cover is passed over.
      const bare = await createAlbum({ tracks: [{ title: 'Bare' }] })
      const playlist = await create(mira, { name: 'Covers' })
      const order = [0, 0, 1, 1, 2, 3, 4].map((index, position) => ({ trackId: made[index]!.album.tracks[position % 2]!.recordingId }))
      order.splice(1, 0, { trackId: bare.tracks[0]!.recordingId })
      const detail = body(await add(mira, playlist.id, { tracks: order }), PlaylistDetail)
      expect(detail.artworks.map((art) => art.id)).toEqual(made.slice(0, 4).map((entry) => entry.cover.id))
    })

    it('leaves out covers the art route cannot serve, taking the next album instead', async () => {
      const made: { album: Awaited<ReturnType<typeof createAlbum>>; cover: Awaited<ReturnType<typeof createAsset>> }[] = []
      for (let index = 0; index < 3; index++) {
        const album = await createAlbum({ tracks: [{ title: 'A' }] })
        const cover = await createAsset()
        await db.update(albums).set({ artworkAssetId: cover.id }).where(eq(albums.id, album.albumId))
        made.push({ album, cover })
      }
      await db.update(assets).set({ status: 'missing' }).where(eq(assets.id, made[0]!.cover.id))
      await db.update(assets).set({ status: 'failed', checkedAt: new Date() }).where(eq(assets.id, made[1]!.cover.id))
      const playlist = await create(mira, { name: 'Broken covers' })
      const detail = body(await add(mira, playlist.id, { tracks: made.map((entry) => ({ trackId: entry.album.tracks[0]!.recordingId })) }), PlaylistDetail)
      expect(detail.artworks.map((art) => art.id)).toEqual([made[2]!.cover.id])
    })

    it('keeps positions dense under concurrent adds, moves and removals', async () => {
      const album = await createAlbum({ tracks: Array.from({ length: 10 }, (_, index) => ({ title: `T${index}` })) })
      const playlist = await create(mira, { name: 'Busy' })
      const tracks = album.tracks.map((track) => track.recordingId)
      await Promise.all(tracks.map((trackId) => add(mira, playlist.id, { tracks: [{ trackId }, { trackId }] })))
      expect(await positions(playlist.id)).toEqual(Array.from({ length: 20 }, (_, index) => index))
      // Each request appended its two items together.
      const items = await db.select().from(playlistItems).where(eq(playlistItems.playlistId, playlist.id)).orderBy(asc(playlistItems.position))
      for (let index = 0; index < 20; index += 2) expect(items[index]!.recordingId).toBe(items[index + 1]!.recordingId)

      const results = await Promise.all([
        ...items.slice(0, 8).map((item, index) => call(mira, { method: 'POST', url: `/playlists/${playlist.id}/items/move`, payload: { itemId: item.id, toIndex: 19 - index } })),
        ...items.slice(10, 14).map((item) => call(mira, { method: 'DELETE', url: `/playlists/${playlist.id}/items/${item.id}` })),
        add(mira, playlist.id, { tracks: [{ trackId: tracks[0] }] }),
      ])
      expect(results.every((response) => response.statusCode === 200)).toBe(true)
      expect(await positions(playlist.id)).toEqual(Array.from({ length: 17 }, (_, index) => index))
    })

    it('refuses playlists past PLAYLIST_LIMIT per user, even when created at once', async () => {
      const ren = await signIn({ username: 'ren' })
      await db.insert(playlists).values(Array.from({ length: PLAYLIST_LIMIT - 3 }, (_, index) => ({ id: newId(), ownerId: ren.id, name: `P${index}` })))
      const results = await Promise.all(Array.from({ length: 6 }, (_, index) => call(ren, { method: 'POST', url: '/playlists', payload: { name: `Q${index}` } })))
      expect(results.map((response) => response.statusCode).sort()).toEqual([201, 201, 201, 409, 409, 409])
      expect(errorCode(results.find((response) => response.statusCode === 409)!, 409)).toBe('too_many_playlists')
      expect(await db.$count(playlists, eq(playlists.ownerId, ren.id))).toBe(PLAYLIST_LIMIT)
      // Other users are unaffected, and deleting one makes room.
      await create(lune, { name: 'Still fine' })
      const [first] = await db.select({ id: playlists.id }).from(playlists).where(eq(playlists.ownerId, ren.id)).limit(1)
      body(await call(ren, { method: 'DELETE', url: `/playlists/${first!.id}` }), Ok)
      await create(ren, { name: 'Room again' })
    })

    it('refuses to add items past PLAYLIST_ITEM_LIMIT, changing nothing', async () => {
      const album = await createAlbum({ owned: true })
      const [a, b] = album.tracks.map((track) => track.recordingId)
      const playlist = await create(mira, { name: 'Full' })
      const rows = Array.from({ length: PLAYLIST_ITEM_LIMIT - 1 }, (_, position) => ({ id: newId(), playlistId: playlist.id, position, recordingId: a! }))
      for (let start = 0; start < rows.length; start += 2000) await db.insert(playlistItems).values(rows.slice(start, start + 2000))

      expect(errorCode(await add(mira, playlist.id, { tracks: [{ trackId: b }, { trackId: b }] }), 409)).toBe('playlist_full')
      expect(await db.$count(playlistItems, eq(playlistItems.playlistId, playlist.id))).toBe(PLAYLIST_ITEM_LIMIT - 1)
      // Duplicates that are skipped do not count.
      body(await add(mira, playlist.id, { tracks: [{ trackId: a }, { trackId: b }], skipDuplicates: true }), PlaylistDetail)
      expect(errorCode(await add(mira, playlist.id, { tracks: [{ trackId: b }] }), 409)).toBe('playlist_full')
      expect(await positions(playlist.id)).toEqual(Array.from({ length: PLAYLIST_ITEM_LIMIT }, (_, index) => index))
    })
  })

  describe('history', () => {
    it('lists plays newest first, collapsing back-to-back repeats across pages', async () => {
      const listener = await signIn()
      const album = await createAlbum({ owned: true })
      const [a, b, c] = album.tracks.map((track) => track.recordingId)
      // Oldest first: a, a, b, a, c, c, c
      const sequence = [a, a, b, a, c, c, c]
      for (const [index, recordingId] of sequence.entries()) {
        await createPlay({ userId: listener.id, recordingId: recordingId!, albumId: album.albumId, minutesAgo: 100 - index })
      }
      // A skipped track between the last two repeats should neither show nor break the run.
      await db.insert(plays).values({
        id: newId(), userId: listener.id, recordingId: b!, albumId: album.albumId, startedAt: new Date(Date.now() - 94.5 * 60_000),
        skipped: true, msPlayed: 2000,
      })
      const expected = [c, a, b, a]
      for (const limit of [1, 2, 50]) {
        const seen: string[] = []
        let cursor: string | null = null
        do {
          const page: HistoryPage = body(await call(listener, { url: `/me/history?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}` }), HistoryPage)
          seen.push(...page.items.map((item) => item.track.id))
          cursor = page.nextCursor
        } while (cursor)
        expect(seen, `limit ${limit}`).toEqual(expected)
      }
      const [latest] = body(await call(listener, { url: '/me/history' }), HistoryPage).items
      expect(latest!.track.album?.id).toBe(album.albumId)
      expect(Date.parse(latest!.playedAt)).toBeGreaterThan(Date.now() - 95 * 60_000)
      expect(body(await call(mira, { url: '/me/history' }), HistoryPage).items).toEqual([])
    })
  })

  describe('wants', () => {
    const wantsOf = async (who: typeof mira, query = '') => body(await call(who, { url: `/me/wants${query}` }), WantPage)
    const describeItem = (item: WantPage['items'][number]) =>
      item.type === 'album' ? ['album', item.album.id, item.fulfilledAt !== null] : ['track', item.track.id, item.fulfilledAt !== null]

    beforeAll(async () => {
      await updateServerSettings({ wantlistEnabled: true })
    })

    it('reads as empty and refuses changes while switched off, keeping what is stored', async () => {
      const wanter = await signIn()
      const album = await createAlbum()
      const other = await createAlbum()
      body(await call(wanter, { method: 'PUT', url: `/me/wants/album/${album.albumId}` }), Ok)

      await updateServerSettings({ wantlistEnabled: false })
      try {
        expect(await wantsOf(wanter)).toEqual({ items: [], nextCursor: null })
        expect(body(await call(wanter, { url: `/albums/${album.albumId}` }), AlbumDetail).wanted).toBe(false)
        expect(errorCode(await call(wanter, { method: 'PUT', url: `/me/wants/album/${other.albumId}` }), 404)).toBe('wantlist_disabled')
        expect(errorCode(await call(wanter, { method: 'DELETE', url: `/me/wants/album/${album.albumId}` }), 404)).toBe('wantlist_disabled')
        // The import pipeline keeps refreshing wants either way.
        await refreshWants()
        expect(await db.select({ entityId: wants.entityId }).from(wants).where(eq(wants.userId, wanter.id))).toEqual([{ entityId: album.albumId }])
      } finally {
        await updateServerSettings({ wantlistEnabled: true })
      }
      expect((await wantsOf(wanter)).items.map(describeItem)).toEqual([['album', album.albumId, false]])
      expect(body(await call(wanter, { url: `/albums/${album.albumId}` }), AlbumDetail).wanted).toBe(true)
    })

    it('lists wants newest first and marks them fulfilled once imports cover them', async () => {
      const wanter = await signIn()
      const album = await createAlbum({ owned: [0] })
      const single = await createAlbum({ tracks: [{ title: 'Single' }] })
      const track = single.tracks[0]!.recordingId
      body(await call(wanter, { method: 'PUT', url: `/me/wants/album/${album.albumId}` }), Ok)
      body(await call(wanter, { method: 'PUT', url: `/me/wants/track/${track}` }), Ok)
      expect(invalidated).toHaveBeenCalledWith({ user: wanter.id }, [queryKeys.wants(), queryKeys.home(), queryKeys.track(track)])

      let list = await wantsOf(wanter)
      expect(list.items.map(describeItem)).toEqual([['track', track, false], ['album', album.albumId, false]])
      expect(list.items[1]).toMatchObject({ album: { availability: 'partial' }, fulfilledAt: null })
      expect(body(await call(wanter, { url: `/albums/${album.albumId}` }), AlbumDetail).wanted).toBe(true)
      // Pages walk the same list.
      const first = await wantsOf(wanter, '?limit=1')
      const second = await wantsOf(wanter, `?limit=1&cursor=${first.nextCursor}`)
      expect([...first.items, ...second.items].map(describeItem)).toEqual(list.items.map(describeItem))
      expect(second.nextCursor).toBeNull()

      // A partly owned album is not fulfilled; the import pipeline links the rest and refreshes everyone's wants.
      await refreshWants()
      expect((await wantsOf(wanter)).items.every((item) => item.fulfilledAt === null)).toBe(true)
      for (const missing of album.tracks.slice(1)) await createFile({ rootId: album.rootId!, recordingId: missing.recordingId, albumId: album.albumId })
      await createFile({ rootId: album.rootId!, recordingId: track })
      invalidated.mockClear()
      await refreshWants()
      expect(invalidated).toHaveBeenCalledWith({ user: wanter.id }, [queryKeys.wants(), queryKeys.home()])
      list = await wantsOf(wanter)
      expect(list.items.map(describeItem)).toEqual([['track', track, true], ['album', album.albumId, true]])
      expect(body(await call(wanter, { url: `/albums/${album.albumId}` }), AlbumDetail).wanted).toBe(false)
    })

    it('fulfils wants for owned music at once and removes wants', async () => {
      const wanter = await signIn()
      const owned = await createAlbum({ owned: true })
      const other = await createAlbum()
      body(await call(wanter, { method: 'PUT', url: `/me/wants/album/${owned.albumId}` }), Ok)
      body(await call(wanter, { method: 'PUT', url: `/me/wants/album/${other.albumId}` }), Ok)
      expect((await wantsOf(wanter)).items.map(describeItem)).toEqual([['album', other.albumId, false], ['album', owned.albumId, true]])
      body(await call(wanter, { method: 'DELETE', url: `/me/wants/album/${other.albumId}` }), Ok)
      expect((await wantsOf(wanter)).items.map(describeItem)).toEqual([['album', owned.albumId, true]])
      expect(await db.select().from(wants).where(and(eq(wants.userId, wanter.id), eq(wants.entityId, other.albumId)))).toEqual([])

      expect(errorCode(await call(wanter, { method: 'PUT', url: `/me/wants/artist/${owned.artist.id}` }), 400)).toBe('invalid_request')
      expect(errorCode(await call(wanter, { method: 'PUT', url: `/me/wants/album/${newId()}` }), 404)).toBe('album_not_found')
    })

    it('fulfils wants a provider\'s holdings cover, since they play for everyone', async () => {
      const wanter = await signIn()
      const album = await createAlbum()
      const single = await createAlbum({ tracks: [{ title: 'Held single' }] })
      const track = single.tracks[0]!.recordingId
      const provider = await createHoldingProvider()
      invalidateProviders()
      try {
        for (const one of album.tracks) await createHolding({ provider, recordingId: one.recordingId, albumId: album.albumId })
        await createHolding({ provider, recordingId: track, albumId: single.albumId })
        body(await call(wanter, { method: 'PUT', url: `/me/wants/album/${album.albumId}` }), Ok)
        body(await call(wanter, { method: 'PUT', url: `/me/wants/track/${track}` }), Ok)
        expect((await wantsOf(wanter)).items.map(describeItem)).toEqual([['track', track, true], ['album', album.albumId, true]])
      } finally {
        await db.delete(mediaFiles).where(eq(mediaFiles.rootId, provider.rootId))
        await db.delete(libraryRoots).where(eq(libraryRoots.id, provider.rootId))
        await db.delete(acquisitionProviders).where(eq(acquisitionProviders.id, provider.id))
        invalidateProviders()
      }
    })

    it('follows merges when wanting', async () => {
      const wanter = await signIn()
      const winner = await createAlbum({ tracks: [{ title: 'Kept' }] })
      const loser = await createAlbum({ tracks: [{ title: 'Gone' }] })
      await db.update(recordings).set({ mergedIntoId: winner.tracks[0]!.recordingId }).where(eq(recordings.id, loser.tracks[0]!.recordingId))
      body(await call(wanter, { method: 'PUT', url: `/me/wants/track/${loser.tracks[0]!.recordingId}` }), Ok)
      expect((await wantsOf(wanter)).items.map(describeItem)).toEqual([['track', winner.tracks[0]!.recordingId, false]])
    })
  })

  describe('equalizer profiles', () => {
    const url = '/me/equalizer-profiles'
    const input = { name: 'Car', bandsDb: [3, 2.5, 1, 0, 0, 0, -1, 1.5, 2, 3], preampDb: null }

    it('keeps stable profile IDs across edits and tells only this account to refresh', async () => {
      const user = await signIn()
      const secrets = { lastFm: 'cipher' }
      await db.update(users).set({ settings: { secrets, qualityWifi: 'high' } }).where(eq(users.id, user.id))
      invalidated.mockClear()
      const suppliedId = newId()
      const created = await call(user, { method: 'POST', url, payload: { ...input, id: suppliedId, name: ' Car ', deviceId: 'private' } })
      const profile = body(created, UserSettings).equalizerProfiles![0]!
      expect(profile.id).not.toBe(suppliedId)
      expect(created.json()).toEqual({ ...UserSettings.parse({ qualityWifi: 'high' }), equalizerProfiles: [{ ...input, id: profile.id }] })
      const target = `${url}/${profile.id}`
      const updated = { ...input, name: 'Highway', preampDb: -2 }
      expect(body(await call(user, { method: 'PUT', url: target, payload: updated }), UserSettings).equalizerProfiles)
        .toEqual([{ ...updated, id: profile.id }])
      expect(body(await call(user, { url: '/me/settings' }), UserSettings).equalizerProfiles).toEqual([{ ...updated, id: profile.id }])
      expect(body(await call(lune, { url: '/me/settings' }), UserSettings).equalizerProfiles).toBeUndefined()
      for (const method of ['PUT', 'DELETE'] as const) {
        expect(errorCode(await call(lune, { method, url: target, payload: method === 'PUT' ? input : undefined }), 404))
          .toBe('equalizer_profile_not_found')
      }
      expect(body(await call(user, { method: 'DELETE', url: target }), UserSettings).equalizerProfiles).toEqual([])
      expect(errorCode(await call(user, { method: 'PUT', url: target, payload: input }), 404)).toBe('equalizer_profile_not_found')
      expect(invalidated.mock.calls).toEqual(Array(3).fill([{ user: user.id }, [queryKeys.settings()]]))
      const [row] = await db.select({ settings: users.settings }).from(users).where(eq(users.id, user.id))
      expect(row!.settings).toEqual({ qualityWifi: 'high', secrets, equalizerProfiles: [] })
    })

    it('serializes concurrent creates and prevents duplicate names or replacing the list through settings', async () => {
      const user = await signIn()
      const create = (name: string) => call(user, { method: 'POST', url, payload: { ...input, name } })
      const results = await Promise.all([create('Car'), create('Earbuds'), create('  CAR  ')])
      expect(results.map(response => response.statusCode).sort()).toEqual([200, 200, 409])
      expect(errorCode(results.find(response => response.statusCode === 409)!, 409)).toBe('equalizer_profile_name_taken')
      const settings = body(await call(user, {
        method: 'PATCH', url: '/me/settings', payload: { equalizerProfiles: [], showRatings: true },
      }), UserSettings)
      expect(settings.showRatings).toBe(true)
      const profiles = settings.equalizerProfiles!
      expect(profiles.map(profile => profile.name.toLowerCase()).sort()).toEqual(['car', 'earbuds'])
      const target = `${url}/${profiles[0]!.id}`
      const rename = { ...input, name: profiles[1]!.name }
      expect(errorCode(await call(user, { method: 'PUT', url: target, payload: rename }), 409)).toBe('equalizer_profile_name_taken')
      expect(errorCode(await call(user, { method: 'PUT', url: target, payload: { ...input, bandsDb: [] } }), 400)).toBe('invalid_request')
      expect(errorCode(await create('   '), 400)).toBe('invalid_request')
      expect(body(await call(user, { url: '/me/settings' }), UserSettings).equalizerProfiles).toEqual(profiles)
    })

    it('creates, updates, reads, and deletes parametric EQ profiles alongside graphic profiles and rejects invalid filters', async () => {
      const user = await signIn()
      const graphic = body(await call(user, { method: 'POST', url, payload: input }), UserSettings).equalizerProfiles![0]!
      const parametricInput = {
        name: 'Sennheiser HD 650',
        mode: 'parametric' as const,
        filters: [
          { type: 'lowshelf' as const, frequencyHz: 105, gainDb: 5.5, q: 0.7 },
          { type: 'peaking' as const, frequencyHz: 1403, gainDb: -2.8, q: 1.83 },
          { type: 'highshelf' as const, frequencyHz: 8000, gainDb: 3.2, q: 0.71, enabled: false },
        ],
        preampDb: -16.5,
        source: 'oratory1990',
      }
      const created = body(await call(user, { method: 'POST', url, payload: parametricInput }), UserSettings).equalizerProfiles!
      expect(created).toHaveLength(2)
      const parametric = created[1]!
      expect(parametric).toEqual({ ...parametricInput, id: parametric.id })

      const target = `${url}/${parametric.id}`
      const updatedInput = {
        ...parametricInput,
        name: 'HD 650 (Warm)',
        filters: parametricInput.filters.slice(0, 2),
        preampDb: null,
        source: null,
      }
      expect(body(await call(user, { method: 'PUT', url: target, payload: updatedInput }), UserSettings).equalizerProfiles)
        .toEqual([graphic, { ...updatedInput, id: parametric.id }])
      expect(body(await call(user, { url: '/me/settings' }), UserSettings).equalizerProfiles)
        .toEqual([graphic, { ...updatedInput, id: parametric.id }])

      // Rejects too many filters (> 20) and out-of-range frequency, gain, Q, or preampDb.
      const validFilter = { type: 'peaking' as const, frequencyHz: 1000, gainDb: 2, q: 1.41 }
      for (const bad of [
        { ...parametricInput, name: 'Too many', filters: Array(21).fill(validFilter) },
        { ...parametricInput, name: 'Low freq', filters: [{ ...validFilter, frequencyHz: 5 }] },
        { ...parametricInput, name: 'High freq', filters: [{ ...validFilter, frequencyHz: 25_000 }] },
        { ...parametricInput, name: 'High gain', filters: [{ ...validFilter, gainDb: 25 }] },
        { ...parametricInput, name: 'Low Q', filters: [{ ...validFilter, q: 0.05 }] },
        { ...parametricInput, name: 'High Q', filters: [{ ...validFilter, q: 25 }] },
        { ...parametricInput, name: 'Low preamp', preampDb: -25 },
        { ...parametricInput, name: 'High preamp', preampDb: 13 },
      ]) {
        expect(errorCode(await call(user, { method: 'POST', url, payload: bad }), 400)).toBe('invalid_request')
      }

      // Deleting the parametric profile leaves the graphic profile intact.
      expect(body(await call(user, { method: 'DELETE', url: target }), UserSettings).equalizerProfiles).toEqual([graphic])
      expect(body(await call(user, { url: '/me/settings' }), UserSettings).equalizerProfiles).toEqual([graphic])
    })
  })

  describe('settings', () => {
    it('applies defaults on read and merges partial updates, keeping unknown keys', async () => {
      const person = await signIn()
      expect(body(await call(person, { url: '/me/settings' }), UserSettings)).toEqual(UserSettings.parse({}))

      await db.update(users).set({ settings: { secrets: { lastFm: 'cipher' }, fromTheFuture: 1, qualityWifi: 'high' } }).where(eq(users.id, person.id))
      expect(body(await call(person, { url: '/me/settings' }), UserSettings).qualityWifi).toBe('high')

      const updated = body(await call(person, { method: 'PATCH', url: '/me/settings', payload: { normalization: 'album', downloadOnWifiOnly: false } }), UserSettings)
      expect(updated).toEqual({ ...UserSettings.parse({}), qualityWifi: 'high', normalization: 'album', downloadOnWifiOnly: false })
      expect(invalidated).toHaveBeenCalledWith({ user: person.id }, [queryKeys.settings()])
      const [row] = await db.select({ settings: users.settings }).from(users).where(eq(users.id, person.id))
      expect(row!.settings).toEqual({ secrets: { lastFm: 'cipher' }, fromTheFuture: 1, qualityWifi: 'high', normalization: 'album', downloadOnWifiOnly: false })

      expect(errorCode(await call(person, { method: 'PATCH', url: '/me/settings', payload: { normalization: 'loud' } }), 400)).toBe('invalid_request')
      // Unknown keys in a request are not stored.
      body(await call(person, { method: 'PATCH', url: '/me/settings', payload: { secrets: 'nope' } }), UserSettings)
      const [after] = await db.select({ settings: users.settings }).from(users).where(eq(users.id, person.id))
      expect((after!.settings as { secrets: unknown }).secrets).toEqual({ lastFm: 'cipher' })
    })

    it('keeps a normalization target, Standard until one is chosen, and refuses one it does not offer', async () => {
      const person = await signIn()
      expect(body(await call(person, { url: '/me/settings' }), UserSettings).normalizationTarget).toBe(-18)
      expect(body(await call(person, { method: 'PATCH', url: '/me/settings', payload: { normalizationTarget: -14 } }), UserSettings).normalizationTarget).toBe(-14)
      expect(body(await call(person, { url: '/me/settings' }), UserSettings).normalizationTarget).toBe(-14)
      expect(errorCode(await call(person, { method: 'PATCH', url: '/me/settings', payload: { normalizationTarget: -15 } }), 400)).toBe('invalid_request')
      expect(errorCode(await call(person, { method: 'PATCH', url: '/me/settings', payload: { normalizationTarget: '-14' } }), 400)).toBe('invalid_request')
    })

    it('refreshes the scrobbling status when a service is switched', async () => {
      const person = await signIn()
      invalidated.mockClear()
      body(await call(person, { method: 'PATCH', url: '/me/settings', payload: { scrobbleLastFm: true } }), UserSettings)
      // The status reports each service's switch, and other devices show it.
      expect(invalidated).toHaveBeenCalledWith({ user: person.id }, [queryKeys.settings(), queryKeys.scrobbling()])
    })

    it('stores synced likedMilkdropPresets, deduplicates preserving exact IDs, and validates patches', async () => {
      const person = await signIn()
      const trailingSpaceId = 'Flexi - truly soft piece of software - this is generic texturing (Jelly) '
      expect(body(await call(person, { url: '/me/settings' }), UserSettings).likedMilkdropPresets).toEqual([])
      invalidated.mockClear()
      const updated = body(await call(person, {
        method: 'PATCH',
        url: '/me/settings',
        payload: { likedMilkdropPresets: [trailingSpaceId, 'martin - glass corridor', trailingSpaceId] },
      }), UserSettings)
      expect(updated.likedMilkdropPresets).toEqual([trailingSpaceId, 'martin - glass corridor'])
      expect(invalidated).toHaveBeenCalledWith({ user: person.id }, [queryKeys.settings()])
      expect(body(await call(person, { url: '/me/settings' }), UserSettings).likedMilkdropPresets).toEqual([
        trailingSpaceId,
        'martin - glass corridor',
      ])
      expect(errorCode(await call(person, { method: 'PATCH', url: '/me/settings', payload: { likedMilkdropPresets: ['   '] } }), 400)).toBe('invalid_request')
    })

    it('stores prioritized audioFormats, syncs legacy dolbyAtmos both ways, and reads legacy rows cleanly', async () => {
      const person = await signIn()
      const custom = [
        { tier: 'dolby_atmos' as const, acquireOnDemand: true },
        { tier: 'lossy' as const, acquireOnDemand: true },
        { tier: 'lossless' as const, acquireOnDemand: true },
        { tier: 'hi_res_lossless' as const, acquireOnDemand: false },
      ]
      const updated = body(await call(person, { method: 'PATCH', url: '/me/settings', payload: { audioFormats: custom } }), UserSettings)
      expect(updated.audioFormats).toEqual(custom)
      expect(updated.dolbyAtmos).toBe('auto')

      // Legacy PATCH dolbyAtmos: 'off' moves dolby_atmos behind stereo while preserving acquireOnDemand flags.
      const legacyOff = body(await call(person, { method: 'PATCH', url: '/me/settings', payload: { dolbyAtmos: 'off' } }), UserSettings)
      expect(legacyOff.dolbyAtmos).toBe('off')
      expect(legacyOff.audioFormats).toEqual([
        { tier: 'lossy', acquireOnDemand: true },
        { tier: 'lossless', acquireOnDemand: true },
        { tier: 'hi_res_lossless', acquireOnDemand: false },
        { tier: 'dolby_atmos', acquireOnDemand: true },
      ])

      // Legacy PATCH dolbyAtmos: 'auto' moves dolby_atmos back ahead of stereo.
      const legacyAuto = body(await call(person, { method: 'PATCH', url: '/me/settings', payload: { dolbyAtmos: 'auto' } }), UserSettings)
      expect(legacyAuto.dolbyAtmos).toBe('auto')
      expect(legacyAuto.audioFormats[0]).toEqual({ tier: 'dolby_atmos', acquireOnDemand: true })

      // A legacy database row with dolbyAtmos: 'auto' and no audioFormats synthesizes Atmos first.
      await db.update(users).set({ settings: { dolbyAtmos: 'auto' } }).where(eq(users.id, person.id))
      const fromLegacyRow = body(await call(person, { url: '/me/settings' }), UserSettings)
      expect(fromLegacyRow.dolbyAtmos).toBe('auto')
      expect(fromLegacyRow.audioFormats).toEqual([
        { tier: 'dolby_atmos', acquireOnDemand: true },
        { tier: 'lossy', acquireOnDemand: true },
        { tier: 'lossless', acquireOnDemand: false },
        { tier: 'hi_res_lossless', acquireOnDemand: false },
      ])

      // A legacy database row with dolbyAtmos: 'off' and no audioFormats synthesizes Atmos last.
      await db.update(users).set({ settings: { dolbyAtmos: 'off' } }).where(eq(users.id, person.id))
      const fromLegacyOffRow = body(await call(person, { url: '/me/settings' }), UserSettings)
      expect(fromLegacyOffRow.dolbyAtmos).toBe('off')
      expect(fromLegacyOffRow.audioFormats).toEqual([
        { tier: 'lossy', acquireOnDemand: true },
        { tier: 'lossless', acquireOnDemand: false },
        { tier: 'hi_res_lossless', acquireOnDemand: false },
        { tier: 'dolby_atmos', acquireOnDemand: true },
      ])

      // Invalid audioFormats payloads are rejected with 400.
      expect(errorCode(await call(person, { method: 'PATCH', url: '/me/settings', payload: { audioFormats: custom.slice(0, 3) } }), 400)).toBe('invalid_request')
      expect(errorCode(await call(person, { method: 'PATCH', url: '/me/settings', payload: { audioFormats: [...custom.slice(0, 3), custom[0]] } }), 400)).toBe('invalid_request')
    })
  })
})
