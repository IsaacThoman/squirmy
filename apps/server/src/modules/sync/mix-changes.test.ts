import { CustomMixConfig, MixDetail, SyncChanges, SyncSnapshotPage, syncTrackKey } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import {
  artistTopTracks,
  homePicks,
  mediaFiles,
  mixes,
  plays,
  presetMixes,
  recordingArtists,
  recordings,
  similarMixes,
} from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { publishChanges } from '../../realtime/index.js'
import { body, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { announceAvailability } from '../acquisition/resolve.js'
import { HOME_MIX_LIMIT } from '../radio/home-mixes.js'
import { homeMixId, openArtistMix } from '../radio/index.js'
import { likeEntity, unlikeEntity } from '../userdata/likes.js'
import { currentSeq, recordSync } from './log.js'

const DAY_MS = 24 * 60 * 60 * 1000

describe('library sync saved mix track changes', () => {
  useTestDatabase()
  let app: FastifyInstance

  beforeAll(async () => { app = await buildApp() })
  afterAll(async () => { await app.close() })

  async function walkSnapshot(headers: Record<string, string>) {
    const pages: SyncSnapshotPage[] = []
    let cursor: string | undefined
    do {
      const page = body(await app.inject({ url: '/api/v1/sync/snapshot', headers, query: cursor ? { cursor } : undefined }), SyncSnapshotPage)
      pages.push(page)
      cursor = page.nextCursor ?? undefined
    } while (cursor && pages.length < 40)
    expect(cursor).toBeUndefined()
    return pages
  }

  async function getChanges(headers: Record<string, string>, since: string, library?: string) {
    return body(await app.inject({ url: '/api/v1/sync/changes', headers, query: { since, ...library && { library } } }), SyncChanges)
  }

  it('propagates global metadata and availability updates for a custom-mix-only track with libraryIncludesServerMusic off', async () => {
    const user = await signIn({ username: 'mix_only_listener' })
    const other = await signIn({ username: 'mix_only_other' })
    const artist = await createArtist({ name: 'Custom Mix Only Artist' })
    const album = await createAlbum({
      artist,
      title: 'Custom Mix Only Album',
      owned: true,
      tracks: [{ title: 'Original Mix Track', durationMs: 185_000 }],
    })
    const track = album.tracks[0]!
    const trackId = track.recordingId
    const key = `${trackId}|${album.albumId}`

    const created = body(await app.inject({
      method: 'POST',
      url: '/api/v1/mixes',
      headers: user.headers,
      payload: {
        name: 'Server Seeded Mix',
        config: CustomMixConfig.parse({ sources: [{ kind: 'seeds', albums: [album.albumId], mode: 'strict', weight: 100 }] }),
        schedule: { cadence: 'manual' },
      },
    }), MixDetail, 201)
    expect(created.tracks.map((item) => item.id)).toEqual([trackId])

    const pages = await walkSnapshot(user.headers)
    const otherPages = await walkSnapshot(other.headers)
    expect(pages.flatMap((page) => page.mixes).map((mix) => mix.id)).toEqual([created.id])
    expect(pages.flatMap((page) => page.tracks)).toEqual([
      expect.objectContaining({ id: trackId, title: 'Original Mix Track', availability: 'server', inLibrary: false }),
    ])
    expect(otherPages.flatMap((page) => page.mixes)).toEqual([])
    expect(otherPages.flatMap((page) => page.tracks)).toEqual([])

    // Global metadata update must reach the custom-mix owner and stay ignored for another account.
    await db.update(recordings).set({ title: 'Renamed Mix Track', titleKey: 'renamed mix track' }).where(eq(recordings.id, trackId))
    await publishChanges('all', [{ kind: 'updated', entity: 'track', ids: [trackId] }])

    const metaDelta = await getChanges(user.headers, pages[0]!.seq)
    expect(metaDelta.resync).toBe(false)
    expect(metaDelta.likes).toEqual([])
    expect(metaDelta.tracks).toEqual([
      expect.objectContaining({ id: trackId, title: 'Renamed Mix Track', availability: 'server' }),
    ])
    expect(metaDelta.tracks.map(syncTrackKey)).toEqual([key])
    expect(await getChanges(user.headers, metaDelta.seq)).toMatchObject({ seq: metaDelta.seq, resync: false, tracks: [] })

    const otherMeta = await getChanges(other.headers, otherPages[0]!.seq)
    expect(otherMeta).toMatchObject({ seq: metaDelta.seq, resync: false, tracks: [] })

    // Global availability change (file goes missing) must reach the custom-mix owner too.
    await db.update(mediaFiles).set({ missingSince: new Date() }).where(eq(mediaFiles.id, track.fileId!))
    await announceAvailability([trackId])

    const availDelta = await getChanges(user.headers, metaDelta.seq)
    expect(availDelta.resync).toBe(false)
    expect(availDelta.tracks).toEqual([
      expect.objectContaining({ id: trackId, title: 'Renamed Mix Track', availability: 'none' }),
    ])
    expect(await getChanges(user.headers, availDelta.seq)).toMatchObject({ seq: availDelta.seq, resync: false, tracks: [] })

    const otherAvail = await getChanges(other.headers, otherMeta.seq)
    expect(otherAvail).toMatchObject({ seq: availDelta.seq, resync: false, tracks: [] })

    // Deleting the custom mix stops future global updates for that track from being emitted.
    expect((await app.inject({ method: 'DELETE', url: `/api/v1/mixes/${created.id}`, headers: user.headers })).statusCode).toBe(200)
    const afterDelete = await getChanges(user.headers, availDelta.seq)
    expect(afterDelete.removedMixes).toEqual([created.id])

    await db.update(recordings).set({ title: 'After Delete Title', titleKey: 'after delete title' }).where(eq(recordings.id, trackId))
    await publishChanges('all', [{ kind: 'updated', entity: 'track', ids: [trackId] }])
    const ignored = await getChanges(user.headers, afterDelete.seq)
    expect(ignored).toMatchObject({ seq: await currentSeq(), resync: false, tracks: [] })
  })

  it('propagates global track updates for saved stored and home mixes, enforces Most played window and cap, and stops after unsaving', async () => {
    const user = await signIn({ username: 'stored_home_listener', settings: { mostPlayedWindow: '7d', allowExplicit: false } })
    const other = await signIn({ username: 'stored_home_other' })
    const artist = await createArtist({ name: 'Stored Home Artist' })

    const makeTrack = async (title: string) => {
      const created = await createAlbum({ artist, title: `Album ${title}`, owned: true, tracks: [{ title }] })
      return { id: created.tracks[0]!.recordingId, albumId: created.albumId }
    }

    const dailyTrack = await makeTrack('Daily Song')
    const similarTrack = await makeTrack('Similar Song')
    const presetTrack = await makeTrack('Preset Song')
    const rediscoverTrack = await makeTrack('Rediscover Song')
    const unrelatedTrack = await makeTrack('Unrelated Song')
    const staleWindowTrack = await makeTrack('Stale Window Song')
    const explicitAlbum = await createAlbum({ artist, title: 'Explicit MP Album', owned: true, tracks: [{ title: 'Explicit MP Song', explicit: true }] })
    const explicitTrack = { id: explicitAlbum.tracks[0]!.recordingId, albumId: explicitAlbum.albumId }

    // 21 tracks played within the 7d window: top HOME_MIX_LIMIT (20) have 2 plays each, #21 has 1 play.
    const mpAlbum = await createAlbum({
      artist,
      title: 'Most Played Album',
      owned: true,
      tracks: Array.from({ length: HOME_MIX_LIMIT + 1 }, (_, i) => ({ title: `MP Track ${String(i + 1).padStart(2, '0')}` })),
    })
    const mpTopTrack = mpAlbum.tracks[0]!.recordingId
    const mpOverflowTrack = mpAlbum.tracks[HOME_MIX_LIMIT]!.recordingId
    const now = Date.now()
    const playRows: (typeof plays.$inferInsert)[] = []
    for (let i = 0; i < HOME_MIX_LIMIT; i++) {
      const recordingId = mpAlbum.tracks[i]!.recordingId
      playRows.push(
        { id: newId(), userId: user.id, recordingId, albumId: mpAlbum.albumId, completed: true, skipped: false, excludeFromTaste: false, msPlayed: 180_000, startedAt: new Date(now - (i + 1) * 60_000) },
        { id: newId(), userId: user.id, recordingId, albumId: mpAlbum.albumId, completed: true, skipped: false, excludeFromTaste: false, msPlayed: 180_000, startedAt: new Date(now - (i + 30) * 60_000) },
      )
    }
    playRows.push(
      { id: newId(), userId: user.id, recordingId: mpOverflowTrack, albumId: mpAlbum.albumId, completed: true, skipped: false, excludeFromTaste: false, msPlayed: 180_000, startedAt: new Date(now - 2 * DAY_MS) },
      // Played heavily 20 days ago: outside the user's 7d mostPlayedWindow.
      ...Array.from({ length: 5 }, (_, k) => ({
        id: newId(),
        userId: user.id,
        recordingId: staleWindowTrack.id,
        albumId: staleWindowTrack.albumId,
        completed: true,
        skipped: false,
        excludeFromTaste: false,
        msPlayed: 180_000,
        startedAt: new Date(now - (20 + k) * DAY_MS),
      })),
      // Played heavily within 7d but explicit while allowExplicit is false.
      ...Array.from({ length: 5 }, (_, k) => ({
        id: newId(),
        userId: user.id,
        recordingId: explicitTrack.id,
        albumId: explicitTrack.albumId,
        completed: true,
        skipped: false,
        excludeFromTaste: false,
        msPlayed: 180_000,
        startedAt: new Date(now - (k + 1) * 30_000),
      })),
    )
    await db.insert(plays).values(playRows)

    const dailyId = newId()
    await db.insert(mixes).values({ id: dailyId, userId: user.id, position: 1, label: 'Ambient', artistIds: [artist.id], tracks: [{ ...dailyTrack, durationMs: 180_000 }] })
    await likeEntity(user.id, 'mix', dailyId)

    const similarId = newId()
    await db.insert(similarMixes).values({ id: similarId, userId: user.id, seedType: 'track', seedId: similarTrack.id, artistIds: [artist.id], tracks: [{ ...similarTrack, durationMs: 180_000 }] })
    await likeEntity(user.id, 'mix', similarId)

    const presetId = newId()
    await db.insert(presetMixes).values({ id: presetId, userId: user.id, slug: 'sync-preset', name: 'Sync Preset', category: 'mood', artistIds: [artist.id], tracks: [{ ...presetTrack, durationMs: 180_000 }] })
    await likeEntity(user.id, 'mix', presetId)

    const rediscoverId = homeMixId(user.id, 'rediscover')
    await db.insert(homePicks).values({ userId: user.id, generatedAt: new Date(), rediscover: [rediscoverTrack] })
    await likeEntity(user.id, 'mix', rediscoverId)

    const mostPlayedId = homeMixId(user.id, 'most-played')
    await likeEntity(user.id, 'mix', mostPlayedId)

    const since = await currentSeq()
    await publishChanges('all', [{
      kind: 'updated',
      entity: 'track',
      ids: [dailyTrack.id, similarTrack.id, presetTrack.id, rediscoverTrack.id, mpTopTrack, mpOverflowTrack, staleWindowTrack.id, explicitTrack.id, unrelatedTrack.id],
    }])

    const delta = await getChanges(user.headers, since)
    expect(delta.resync).toBe(false)
    expect(delta.tracks.map((track) => track.id).sort()).toEqual(
      [dailyTrack.id, similarTrack.id, presetTrack.id, rediscoverTrack.id, mpTopTrack].sort(),
    )
    expect(await getChanges(other.headers, since)).toMatchObject({ seq: delta.seq, resync: false, tracks: [] })

    // Unsaving daily mix and Most played stops global updates for their tracks while keeping the remaining saved mixes active.
    await unlikeEntity(user.id, 'mix', dailyId)
    await unlikeEntity(user.id, 'mix', mostPlayedId)
    const afterUnsave = await getChanges(user.headers, delta.seq)
    expect(afterUnsave.removedMixes.sort()).toEqual([dailyId, mostPlayedId].sort())

    await publishChanges('all', [{
      kind: 'updated',
      entity: 'track',
      ids: [dailyTrack.id, mpTopTrack, presetTrack.id],
    }])
    const postUnsave = await getChanges(user.headers, afterUnsave.seq)
    expect(postUnsave.resync).toBe(false)
    expect(postUnsave.tracks.map((track) => track.id)).toEqual([presetTrack.id])
  })

  it('propagates global track updates for saved artist live mixes including top fallback limits and featured most-listened tracks', async () => {
    const user = await signIn({ username: 'artist_mix_listener' })
    const other = await signIn({ username: 'artist_mix_other' })

    // Artist A: explicit artist_top_tracks with 11 entries (TOP_TRACKS = 10 caps #11).
    const artistA = await createArtist({ name: 'Top Listed Artist' })
    const albumA = await createAlbum({
      artist: artistA,
      title: 'Top Listed Album',
      owned: true,
      tracks: Array.from({ length: 11 }, (_, i) => ({ title: `Listed Top ${String(i + 1).padStart(2, '0')}` })),
    })
    await db.insert(artistTopTracks).values(albumA.tracks.map((track, position) => ({
      artistId: artistA.id,
      position: position + 1,
      recordingId: track.recordingId,
      source: 'deezer',
    })))

    // Artist B: no artist_top_tracks -> fallback ranked by completed plays, popularity, title_key, id (capped at 10).
    const artistB = await createArtist({ name: 'Top Fallback Artist' })
    const albumB = await createAlbum({
      artist: artistB,
      title: 'Top Fallback Album',
      owned: true,
      tracks: Array.from({ length: 11 }, (_, i) => ({ title: `Fallback Top ${String(i + 1).padStart(2, '0')}` })),
    })
    for (let i = 0; i < 10; i++) {
      await db.update(recordings).set({ popularity: 0.9 - i * 0.05 }).where(eq(recordings.id, albumB.tracks[i]!.recordingId))
    }
    await db.update(recordings).set({ popularity: 0.01 }).where(eq(recordings.id, albumB.tracks[10]!.recordingId))

    // Artist C: most-listened includes featured tracks credited in recording_artists (even when excludeFromTaste is true).
    const artistC = await createArtist({ name: 'Featured Listened Artist' })
    const leadOther = await createArtist({ name: 'Other Lead Artist' })
    const albumC = await createAlbum({
      artist: leadOther,
      title: 'Collab Album',
      owned: true,
      tracks: [{ title: 'Featured Played Track' }, { title: 'Featured Unplayed Track' }],
    })
    const featuredPlayedId = albumC.tracks[0]!.recordingId
    const featuredUnplayedId = albumC.tracks[1]!.recordingId
    await db.insert(recordingArtists).values([
      { recordingId: featuredPlayedId, position: 1, artistId: artistC.id, creditedName: artistC.name },
      { recordingId: featuredUnplayedId, position: 1, artistId: artistC.id, creditedName: artistC.name },
    ])
    await db.insert(plays).values({
      id: newId(),
      userId: user.id,
      recordingId: featuredPlayedId,
      albumId: albumC.albumId,
      completed: true,
      skipped: false,
      excludeFromTaste: true,
      msPlayed: 180_000,
    })

    const mixA = await openArtistMix(user.id, artistA.id, 'top')
    const mixB = await openArtistMix(user.id, artistB.id, 'top')
    const mixC = await openArtistMix(user.id, artistC.id, 'most-listened')
    await likeEntity(user.id, 'mix', mixA.id)
    await likeEntity(user.id, 'mix', mixB.id)
    await likeEntity(user.id, 'mix', mixC.id)

    const since = await currentSeq()
    await publishChanges('all', [{
      kind: 'updated',
      entity: 'track',
      ids: [
        albumA.tracks[0]!.recordingId,
        albumA.tracks[10]!.recordingId,
        albumB.tracks[9]!.recordingId,
        albumB.tracks[10]!.recordingId,
        featuredPlayedId,
        featuredUnplayedId,
      ],
    }])

    const delta = await getChanges(user.headers, since)
    expect(delta.resync).toBe(false)
    expect(delta.tracks.map((track) => track.id).sort()).toEqual(
      [albumA.tracks[0]!.recordingId, albumB.tracks[9]!.recordingId, featuredPlayedId].sort(),
    )
    expect(await getChanges(other.headers, since)).toMatchObject({ seq: delta.seq, resync: false, tracks: [] })

    // Unsaving Artist A's top mix stops future global track events for Artist A.
    await unlikeEntity(user.id, 'mix', mixA.id)
    const afterUnsave = await getChanges(user.headers, delta.seq)
    await publishChanges('all', [{ kind: 'updated', entity: 'track', ids: [albumA.tracks[0]!.recordingId, featuredPlayedId] }])
    const postUnsave = await getChanges(user.headers, afterUnsave.seq)
    expect(postUnsave.tracks.map((track) => track.id)).toEqual([featuredPlayedId])
  })

  it('filters 2000+ unrelated global track events without resync while delivering a matching saved-mix track', async () => {
    const user = await signIn({ username: 'burst_mix_listener' })
    const other = await signIn({ username: 'burst_mix_other' })
    const artist = await createArtist({ name: 'Burst Artist' })
    const album = await createAlbum({ artist, title: 'Burst Album', owned: true, tracks: [{ title: 'Needle Track' }] })
    const needleId = album.tracks[0]!.recordingId

    const created = body(await app.inject({
      method: 'POST',
      url: '/api/v1/mixes',
      headers: user.headers,
      payload: {
        name: 'Needle Mix',
        config: CustomMixConfig.parse({ sources: [{ kind: 'seeds', albums: [album.albumId], mode: 'strict', weight: 100 }] }),
        schedule: { cadence: 'manual' },
      },
    }), MixDetail, 201)
    expect(created.tracks.map((track) => track.id)).toEqual([needleId])

    const since = await currentSeq()
    await recordSync('all', [
      ...Array.from({ length: 2_200 }, () => ({ entity: 'track' as const, id: newId() })),
      { entity: 'track' as const, id: needleId },
    ])

    const delta = await getChanges(user.headers, since)
    expect(delta.resync).toBe(false)
    expect(delta.seq).toBe(await currentSeq())
    expect(delta.tracks.map(syncTrackKey)).toEqual([`${needleId}|${album.albumId}`])
    expect(await getChanges(user.headers, delta.seq)).toMatchObject({ seq: delta.seq, resync: false, tracks: [] })

    const otherDelta = await getChanges(other.headers, since)
    expect(otherDelta).toMatchObject({ seq: delta.seq, resync: false, tracks: [] })
  })
})
