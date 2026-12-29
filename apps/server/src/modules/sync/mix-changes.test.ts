import { CustomMixConfig, MixDetail, MixSchedule, PROVIDER_PROTOCOL_VERSION, ProviderCapabilities, SyncChanges, SyncSnapshotPage, syncTrackKey } from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db, getDb } from '../../database/client.js'
import {
  acquisitionMisses,
  acquisitionProviders,
  albums,
  artists,
  artistSongMixes,
  artistTopTracks,
  blockedArtists,
  blockedTracks,
  customMixes,
  homePicks,
  likes,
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
import { invalidateProviders } from '../acquisition/providers.js'
import { sealSecret } from '../acquisition/settings.js'
import { mostListenedTrackIdsByArtist, topTrackIdsByArtist } from '../catalog/artist-songs.js'
import { HOME_MIX_LIMIT } from '../radio/home-mixes.js'
import { homeMixId, openArtistMix, savedSyncMixTrackIds } from '../radio/index.js'
import { likeEntity, unlikeEntity } from '../userdata/likes.js'
import { currentSeq, recordSync } from './log.js'
import { changeLimit, readLog } from './read.js'

const DAY_MS = 24 * 60 * 60 * 1000
const MANUAL_SCHEDULE = MixSchedule.parse({ cadence: 'manual' })

function playRow(
  userId: string,
  recordingId: string,
  albumId: string,
  overrides: Partial<typeof plays.$inferInsert> = {},
): typeof plays.$inferInsert {
  return {
    id: newId(),
    userId,
    recordingId,
    albumId,
    completed: true,
    skipped: false,
    excludeFromTaste: false,
    msPlayed: 180_000,
    ...overrides,
  }
}

function insertStoredCustomMix(
  userId: string,
  artistId: string,
  albumId: string,
  tracks: { id: string; albumId: string | null; durationMs: number }[],
  name = 'Stored Mix',
) {
  return db.insert(customMixes).values({
    id: newId(),
    userId,
    name,
    config: CustomMixConfig.parse({ sources: [{ kind: 'seeds', albums: [albumId], mode: 'strict', weight: 100 }] }),
    schedule: MANUAL_SCHEDULE,
    artistIds: [artistId],
    tracks,
  })
}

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
        schedule: MixSchedule.parse({ cadence: 'manual' }),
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
        playRow(user.id, recordingId, mpAlbum.albumId, { startedAt: new Date(now - (i + 1) * 60_000) }),
        playRow(user.id, recordingId, mpAlbum.albumId, { startedAt: new Date(now - (i + 30) * 60_000) }),
      )
    }
    playRows.push(
      playRow(user.id, mpOverflowTrack, mpAlbum.albumId, { startedAt: new Date(now - 2 * DAY_MS) }),
      // Played heavily 20 days ago: outside the user's 7d mostPlayedWindow.
      ...Array.from({ length: 5 }, (_, k) => playRow(user.id, staleWindowTrack.id, staleWindowTrack.albumId, { startedAt: new Date(now - (20 + k) * DAY_MS) })),
      // Played heavily within 7d but explicit while allowExplicit is false.
      ...Array.from({ length: 5 }, (_, k) => playRow(user.id, explicitTrack.id, explicitTrack.albumId, { startedAt: new Date(now - (k + 1) * 30_000) })),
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

    // Artist A: explicit artist_top_tracks with 11 entries + a merged-artist row and duplicate title_key (TOP_TRACKS = 10 caps #11).
    const artistA = await createArtist({ name: 'Top Listed Artist' })
    const mergedIntoA = await createArtist({ name: 'Top Listed Artist Duplicate' })
    await db.update(artists).set({ mergedIntoId: artistA.id }).where(eq(artists.id, mergedIntoA.id))
    const albumA = await createAlbum({
      artist: artistA,
      title: 'Top Listed Album',
      owned: true,
      tracks: [
        ...Array.from({ length: 10 }, (_, i) => ({ title: `Listed Top ${String(i + 1).padStart(2, '0')}` })),
        { title: 'Listed Top 01' }, // duplicate title_key of track 0 -> deduped
        { title: 'Listed Top 11' }, // shifted past cap
      ],
    })
    const mergedTopAlbum = await createAlbum({ artist: mergedIntoA, title: 'Merged Top Album', owned: true, tracks: [{ title: 'Merged Artist Top' }] })
    await db.insert(artistTopTracks).values([
      ...albumA.tracks.slice(0, 9).map((track, position) => ({
        artistId: artistA.id,
        position: position + 1,
        recordingId: track.recordingId,
        source: 'deezer',
      })),
      // Position 10 has duplicate title_key of position 1 so it must be skipped, letting mergedIntoA's track take slot 10 and pushing track 11 out.
      { artistId: artistA.id, position: 10, recordingId: albumA.tracks[10]!.recordingId, source: 'deezer' },
      { artistId: mergedIntoA.id, position: 1, recordingId: mergedTopAlbum.tracks[0]!.recordingId, source: 'deezer' },
      { artistId: mergedIntoA.id, position: 2, recordingId: albumA.tracks[11]!.recordingId, source: 'deezer' },
    ])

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
    await db.insert(plays).values(playRow(user.id, featuredPlayedId, albumC.albumId, { excludeFromTaste: true }))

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
        mergedTopAlbum.tracks[0]!.recordingId,
        albumA.tracks[11]!.recordingId,
        albumB.tracks[9]!.recordingId,
        albumB.tracks[10]!.recordingId,
        featuredPlayedId,
        featuredUnplayedId,
      ],
    }])

    const delta = await getChanges(user.headers, since)
    expect(delta.resync).toBe(false)
    expect(delta.tracks.map((track) => track.id).sort()).toEqual(
      [albumA.tracks[0]!.recordingId, mergedTopAlbum.tracks[0]!.recordingId, albumB.tracks[9]!.recordingId, featuredPlayedId].sort(),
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
        schedule: MixSchedule.parse({ cadence: 'manual' }),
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

  it('hides explicit stored-mix tracks (catalog flag and file advisory) for restricted users while preserving clean availability-loss updates', async () => {
    const allowOff = await signIn({ username: 'explicit_off_mix', settings: { allowExplicit: false } })
    // Admin restriction overrides a stored allowExplicit: true user setting.
    const adminRestricted = await signIn({ username: 'admin_restricted_mix', explicitRestricted: true, settings: { allowExplicit: true } })
    const unrestricted = await signIn({ username: 'unrestricted_mix', settings: { allowExplicit: true } })
    const artist = await createArtist({ name: 'Explicit Parity Artist' })
    const album = await createAlbum({
      artist,
      title: 'Explicit Parity Album',
      owned: true,
      tracks: [
        { title: 'Clean Song', explicit: false },
        { title: 'Catalog Explicit Song', explicit: true },
        { title: 'File Tagged Explicit Song' },
        { title: 'Clean File Override Song', explicit: true },
      ],
    })
    const [cleanTrack, catalogExplicit, fileTaggedExplicit, cleanOverride] = album.tracks
    await db.update(mediaFiles)
      .set({ tags: { title: 'File Tagged Explicit Song', artist: artist.name, album: album.title, explicit: true } })
      .where(eq(mediaFiles.id, fileTaggedExplicit!.fileId!))
    await db.update(mediaFiles)
      .set({ tags: { title: 'Clean File Override Song', artist: artist.name, album: album.title, explicit: false } })
      .where(eq(mediaFiles.id, cleanOverride!.fileId!))

    const storedTracks = album.tracks.map((track) => ({ id: track.recordingId, albumId: album.albumId, durationMs: track.durationMs }))
    for (const account of [allowOff, adminRestricted, unrestricted]) {
      // Stored custom mix directly containing all 4 tracks (as if saved before explicit restriction was turned on).
      await insertStoredCustomMix(account.id, artist.id, album.albumId, storedTracks)
    }

    // Verify snapshot hides catalogExplicit and fileTaggedExplicit for both restricted accounts, keeping cleanTrack + cleanOverride.
    for (const restricted of [allowOff, adminRestricted]) {
      const snap = await walkSnapshot(restricted.headers)
      expect(snap.flatMap((page) => page.tracks).map((track) => track.id).sort()).toEqual(
        [cleanTrack!.recordingId, cleanOverride!.recordingId].sort(),
      )
    }

    const beforeHidden = await currentSeq()
    await publishChanges('all', [{ kind: 'updated', entity: 'track', ids: [catalogExplicit!.recordingId, fileTaggedExplicit!.recordingId] }])

    // Restricted accounts must not see hidden explicit stored-mix tracks in readLog or /sync/changes.
    for (const restricted of [allowOff, adminRestricted]) {
      expect((await readLog(restricted.id, beforeHidden)).entries).toEqual([])
      expect(await getChanges(restricted.headers, beforeHidden)).toMatchObject({ seq: await currentSeq(), resync: false, tracks: [] })
    }
    // Unrestricted user receives both explicit tracks.
    const allowedDelta = await getChanges(unrestricted.headers, beforeHidden)
    expect(allowedDelta.tracks.map((track) => track.id).sort()).toEqual(
      [catalogExplicit!.recordingId, fileTaggedExplicit!.recordingId].sort(),
    )

    // Clean and clean-override tracks still propagate metadata and availability-loss updates to restricted users.
    const beforeClean = await currentSeq()
    await db.update(mediaFiles).set({ missingSince: new Date() }).where(eq(mediaFiles.id, cleanTrack!.fileId!))
    await announceAvailability([cleanTrack!.recordingId])
    await publishChanges('all', [{ kind: 'updated', entity: 'track', ids: [cleanOverride!.recordingId] }])

    for (const restricted of [allowOff, adminRestricted]) {
      const delta = await getChanges(restricted.headers, beforeClean)
      expect(delta.tracks.map((track) => ({ id: track.id, availability: track.availability })).sort((a, b) => a.id.localeCompare(b.id))).toEqual(
        [
          { id: cleanTrack!.recordingId, availability: 'none' },
          { id: cleanOverride!.recordingId, availability: 'server' },
        ].sort((a, b) => a.id.localeCompare(b.id)),
      )
    }
  })

  it('filters blocked primary/featured, explicit and >20 overflow Rediscover tracks in readLog before cap', async () => {
    const user = await signIn({ username: 'rediscover_filter_user', explicitRestricted: true, settings: { allowExplicit: true } })
    const cleanArtist = await createArtist({ name: 'Rediscover Clean Artist' })
    const blockedPrimary = await createArtist({ name: 'Rediscover Blocked Primary' })
    const blockedFeatured = await createArtist({ name: 'Rediscover Blocked Featured' })

    const albumClean = await createAlbum({
      artist: cleanArtist,
      title: 'Rediscover Clean Album',
      owned: true,
      tracks: Array.from({ length: HOME_MIX_LIMIT + 3 }, (_, i) => ({ title: `Red Clean ${String(i + 1).padStart(2, '0')}` })),
    })
    const albumBlockedPrimary = await createAlbum({ artist: blockedPrimary, title: 'Blocked Primary Album', owned: true, tracks: [{ title: 'Blocked Primary Song' }] })
    const albumExplicit = await createAlbum({
      artist: cleanArtist,
      title: 'Rediscover Explicit Album',
      owned: true,
      tracks: [{ title: 'Red Catalog Explicit', explicit: true }, { title: 'Red File Explicit' }],
    })
    await db.update(mediaFiles)
      .set({ tags: { title: 'Red File Explicit', artist: cleanArtist.name, album: albumExplicit.title, explicit: true } })
      .where(eq(mediaFiles.id, albumExplicit.tracks[1]!.fileId!))

    // Mark track 0 blocked by recording, track 1 credited to blockedFeatured.
    const blockedTrackId = albumClean.tracks[0]!.recordingId
    const featuredBlockedId = albumClean.tracks[1]!.recordingId
    await db.insert(blockedTracks).values({ userId: user.id, recordingId: blockedTrackId })
    await db.insert(blockedArtists).values([
      { userId: user.id, artistId: blockedPrimary.id },
      { userId: user.id, artistId: blockedFeatured.id },
    ])
    await db.insert(recordingArtists).values({
      recordingId: featuredBlockedId,
      position: 1,
      artistId: blockedFeatured.id,
      creditedName: blockedFeatured.name,
    })

    // 5 excluded entries ahead of 21 clean entries: first 20 clean entries survive cap, 21st overflows.
    const survivingClean = albumClean.tracks.slice(2, 2 + HOME_MIX_LIMIT)
    const overflowTrack = albumClean.tracks[2 + HOME_MIX_LIMIT]!
    const rediscoverEntries = [
      { id: blockedTrackId, albumId: albumClean.albumId },
      { id: albumBlockedPrimary.tracks[0]!.recordingId, albumId: albumBlockedPrimary.albumId },
      { id: featuredBlockedId, albumId: albumClean.albumId },
      { id: albumExplicit.tracks[0]!.recordingId, albumId: albumExplicit.albumId },
      { id: albumExplicit.tracks[1]!.recordingId, albumId: albumExplicit.albumId },
      ...survivingClean.map((track) => ({ id: track.recordingId, albumId: albumClean.albumId })),
      { id: overflowTrack.recordingId, albumId: albumClean.albumId },
    ]
    const rediscoverId = homeMixId(user.id, 'rediscover')
    await db.insert(homePicks).values({ userId: user.id, generatedAt: new Date(), rediscover: rediscoverEntries })
    await likeEntity(user.id, 'mix', rediscoverId)

    const snap = await walkSnapshot(user.headers)
    const snapIds = snap.flatMap((page) => page.tracks).map((track) => track.id).sort()
    expect(snapIds).toEqual(survivingClean.map((track) => track.recordingId).sort())

    // Global updates to excluded + overflow tracks must be filtered out inside readLog itself.
    const excludedIds = [
      blockedTrackId,
      albumBlockedPrimary.tracks[0]!.recordingId,
      featuredBlockedId,
      albumExplicit.tracks[0]!.recordingId,
      albumExplicit.tracks[1]!.recordingId,
      overflowTrack.recordingId,
    ]
    const beforeExcluded = await currentSeq()
    await publishChanges('all', [{ kind: 'updated', entity: 'track', ids: excludedIds }])
    expect((await readLog(user.id, beforeExcluded)).entries).toEqual([])
    expect(await getChanges(user.headers, beforeExcluded)).toMatchObject({ seq: await currentSeq(), resync: false, tracks: [] })

    // The 20th surviving clean track (shifted up past the 5 excluded items) is delivered.
    const lastIncluded = survivingClean.at(-1)!.recordingId
    const beforeIncluded = await currentSeq()
    await publishChanges('all', [{ kind: 'updated', entity: 'track', ids: [lastIncluded, overflowTrack.recordingId] }])
    const delta = await getChanges(user.headers, beforeIncluded)
    expect(delta.tracks.map((track) => track.id)).toEqual([lastIncluded])
  })

  it('batches many saved live mixes (top listed, top fallback, most-listened, Most played) under a 20k global burst', async () => {
    const user = await signIn({ username: 'many_live_mixes_user' })
    const other = await signIn({ username: 'many_live_mixes_other' })

    // Create 40 artists (20 listed top, 20 fallback top) + save 40 top mixes, 40 most-listened mixes, and Most played = 81 live mixes.
    const listedArtists: { artistId: string; topTrackId: string; excludedTrackId: string }[] = []
    const fallbackArtists: { artistId: string; topTrackId: string; excludedTrackId: string }[] = []
    const listenedTrackIds: string[] = []
    const playBatch: (typeof plays.$inferInsert)[] = []
    const mixRows: (typeof artistSongMixes.$inferInsert)[] = []
    const likeRows: (typeof likes.$inferInsert)[] = []
    const topRows: (typeof artistTopTracks.$inferInsert)[] = []

    for (let i = 0; i < 20; i++) {
      const artist = await createArtist({ name: `Listed Batch Artist ${i}` })
      const album = await createAlbum({
        artist,
        title: `Listed Batch Album ${i}`,
        owned: true,
        tracks: Array.from({ length: 12 }, (_, k) => ({ title: `L${i} Track ${String(k + 1).padStart(2, '0')}` })),
      })
      for (let k = 0; k < 11; k++) {
        topRows.push({ artistId: artist.id, position: k + 1, recordingId: album.tracks[k]!.recordingId, source: 'deezer' })
      }
      listedArtists.push({ artistId: artist.id, topTrackId: album.tracks[0]!.recordingId, excludedTrackId: album.tracks[10]!.recordingId })
      const topMixId = newId()
      const mlMixId = newId()
      mixRows.push(
        { id: topMixId, userId: user.id, artistId: artist.id, kind: 'top' },
        { id: mlMixId, userId: user.id, artistId: artist.id, kind: 'most-listened' },
      )
      likeRows.push(
        { userId: user.id, entityType: 'mix', entityId: topMixId },
        { userId: user.id, entityType: 'mix', entityId: mlMixId },
      )
      // Track 11 (outside top 10) is played so it belongs to most-listened only.
      listenedTrackIds.push(album.tracks[11]!.recordingId)
      playBatch.push(playRow(user.id, album.tracks[11]!.recordingId, album.albumId))
    }

    for (let i = 0; i < 20; i++) {
      const artist = await createArtist({ name: `Fallback Batch Artist ${i}` })
      const album = await createAlbum({
        artist,
        title: `Fallback Batch Album ${i}`,
        owned: true,
        tracks: Array.from({ length: 12 }, (_, k) => ({ title: `F${i} Track ${String(k + 1).padStart(2, '0')}` })),
      })
      for (let k = 0; k < 10; k++) {
        await db.update(recordings).set({ popularity: 0.9 - k * 0.05 }).where(eq(recordings.id, album.tracks[k]!.recordingId))
      }
      await db.update(recordings).set({ popularity: 0.01 }).where(eq(recordings.id, album.tracks[10]!.recordingId))
      await db.update(recordings).set({ popularity: 0.01 }).where(eq(recordings.id, album.tracks[11]!.recordingId))
      // Track 11 has 1 completed play so it takes slot #1 in fallback ranking, tracks 0..8 take #2..#10, and track 9 overflows to #11.
      fallbackArtists.push({ artistId: artist.id, topTrackId: album.tracks[8]!.recordingId, excludedTrackId: album.tracks[9]!.recordingId })
      const topMixId = newId()
      const mlMixId = newId()
      mixRows.push(
        { id: topMixId, userId: user.id, artistId: artist.id, kind: 'top' },
        { id: mlMixId, userId: user.id, artistId: artist.id, kind: 'most-listened' },
      )
      likeRows.push(
        { userId: user.id, entityType: 'mix', entityId: topMixId },
        { userId: user.id, entityType: 'mix', entityId: mlMixId },
      )
      listenedTrackIds.push(album.tracks[11]!.recordingId)
      playBatch.push(playRow(user.id, album.tracks[11]!.recordingId, album.albumId))
    }

    const mpArtist = await createArtist({ name: 'Batch Most Played Artist' })
    const mpAlbum = await createAlbum({ artist: mpArtist, title: 'Batch Most Played Album', owned: true, tracks: [{ title: 'Top Played Song' }] })
    const mpTrackId = mpAlbum.tracks[0]!.recordingId
    for (let k = 0; k < 5; k++) playBatch.push(playRow(user.id, mpTrackId, mpAlbum.albumId))
    likeRows.push({ userId: user.id, entityType: 'mix', entityId: homeMixId(user.id, 'most-played') })

    await db.insert(artistTopTracks).values(topRows)
    await db.insert(artistSongMixes).values(mixRows)
    await db.insert(likes).values(likeRows)
    await db.insert(plays).values(playBatch)

    const beforeBurst = await currentSeq()
    const expectedIds = [
      listedArtists[0]!.topTrackId,
      fallbackArtists[0]!.topTrackId,
      listenedTrackIds[0]!,
      mpTrackId,
    ]
    const excludedIds = [
      listedArtists[0]!.excludedTrackId,
      fallbackArtists[0]!.excludedTrackId,
    ]
    await recordSync('all', [
      ...Array.from({ length: 20_000 }, () => ({ entity: 'track' as const, id: newId() })),
      ...expectedIds.map((id) => ({ entity: 'track' as const, id })),
      ...excludedIds.map((id) => ({ entity: 'track' as const, id })),
    ])

    const origTx = getDb().transaction.bind(getDb())
    let txStatements = 0
    const txSpy = vi.spyOn(getDb(), 'transaction').mockImplementation(((cb, cfg) => origTx((tx) => {
      const origExec = tx.execute.bind(tx)
      vi.spyOn(tx, 'execute').mockImplementation(((...args: Parameters<typeof tx.execute>) => {
        txStatements++
        return origExec(...args)
      }) as typeof tx.execute)
      return cb(tx)
    }, cfg)) as typeof origTx)
    const dbExecSpy = vi.spyOn(getDb(), 'execute')

    try {
      const delta = await getChanges(user.headers, beforeBurst)
      expect(delta.resync).toBe(false)
      expect(delta.seq).toBe(await currentSeq())
      expect(delta.tracks.map((track) => track.id).sort()).toEqual(expectedIds.sort())
      // Bounded constant statement counts for 81 saved live mixes inside readLog tx and full changes().
      expect(txStatements).toBeLessThanOrEqual(14)
      expect(dbExecSpy.mock.calls.length).toBeLessThanOrEqual(45)
    } finally {
      txSpy.mockRestore()
      dbExecSpy.mockRestore()
    }
    expect(await getChanges(other.headers, beforeBurst)).toMatchObject({ seq: await currentSeq(), resync: false, tracks: [] })
  })

  it('normalizes mixed-case artist UUIDs in batched top and most-listened helpers without exceeding TOP_TRACKS', async () => {
    const user = await signIn({ username: 'mixed_case_artist_user' })
    const artist = await createArtist({ name: 'Mixed Case Artist' })
    const album = await createAlbum({
      artist,
      title: 'Mixed Case Album',
      owned: true,
      tracks: Array.from({ length: 12 }, (_, i) => ({ title: `MC Track ${String(i + 1).padStart(2, '0')}` })),
    })
    const listedThree = album.tracks.slice(0, 3).map((track) => track.recordingId)
    await db.insert(artistTopTracks).values(listedThree.map((recordingId, idx) => ({
      artistId: artist.id,
      position: idx + 1,
      recordingId,
      source: 'deezer',
    })))
    await db.insert(plays).values(playRow(user.id, album.tracks[5]!.recordingId, album.albumId))

    const upper = artist.id.toUpperCase()
    const lower = artist.id.toLowerCase()

    const upperOnly = await topTrackIdsByArtist([upper])
    expect(upperOnly.get(upper)).toEqual(listedThree)

    const bothCaseTop = await topTrackIdsByArtist([upper, lower])
    expect(bothCaseTop.get(upper)).toEqual(listedThree)
    expect(bothCaseTop.get(lower)).toEqual(listedThree)

    const bothCaseListened = await mostListenedTrackIdsByArtist(user.id, [upper, lower])
    expect(bothCaseListened.get(upper)).toEqual([album.tracks[5]!.recordingId])
    expect(bothCaseListened.get(lower)).toEqual([album.tracks[5]!.recordingId])
  })

  it('resolves Rediscover redirects and applies playable visibility rules before the 20-track cap', async () => {
    const nonRequester = await signIn({ username: 'rediscover_nonreq', canAcquire: false })
    const requester = await signIn({ username: 'rediscover_req', canAcquire: true })
    const artist = await createArtist({ name: 'Rediscover Cap Artist' })

    // Enable an assume_available provider so unowned tracks are on_demand (playable for requester, not for nonRequester).
    const providerId = newId()
    await db.insert(acquisitionProviders).values({
      id: providerId,
      name: 'Mock OnDemand',
      baseUrl: 'http://127.0.0.1:1',
      secretEncrypted: sealSecret('test-secret'),
      enabled: true,
      coverage: 'assume_available',
      priority: 1,
      capabilities: ProviderCapabilities.parse({
        protocol: PROVIDER_PROTOCOL_VERSION,
        name: 'Mock',
        coverage: 'assume_available',
        kinds: ['recording'],
      }),
    })
    invalidateProviders()

    try {
      const ownedAlbum = await createAlbum({
        artist,
        title: 'Rediscover Owned Album',
        owned: true,
        tracks: Array.from({ length: HOME_MIX_LIMIT + 1 }, (_, i) => ({ title: `Owned Red ${String(i + 1).padStart(2, '0')}` })),
      })
      const unownedAlbum = await createAlbum({
        artist,
        title: 'Rediscover Unowned Album',
        owned: false,
        tracks: [{ title: 'Unavailable Slot One' }, { title: 'OnDemand Slot Two' }],
      })
      const unavailableId = unownedAlbum.tracks[0]!.recordingId
      const onDemandId = unownedAlbum.tracks[1]!.recordingId
      // Mark slot 1 as missed by the provider so its availability is 'none' for everyone.
      await db.insert(acquisitionMisses).values({
        providerId,
        entityType: 'recording',
        entityId: unavailableId,
        providerEpoch: 0,
      })
      // Create a merged recording pointing at ownedAlbum.tracks[0].
      const mergedRecId = newId()
      await db.insert(recordings).values({
        id: mergedRecId,
        title: 'Old Rediscover Rec',
        titleKey: 'old rediscover rec',
        artistCredit: artist.name,
        primaryArtistId: artist.id,
        matchKey: 'rediscover cap artist|old rediscover rec',
        mergedIntoId: ownedAlbum.tracks[0]!.recordingId,
      })

      // Position 1: unavailable ('none'); Position 2: on_demand; Positions 3..22: 20 owned tracks (pos 3 via merged recording id).
      const rediscoverEntries = [
        { id: unavailableId, albumId: unownedAlbum.albumId },
        { id: onDemandId, albumId: unownedAlbum.albumId },
        { id: mergedRecId, albumId: ownedAlbum.albumId },
        ...ownedAlbum.tracks.slice(1, HOME_MIX_LIMIT).map((track) => ({ id: track.recordingId, albumId: ownedAlbum.albumId })),
      ]
      for (const account of [nonRequester, requester]) {
        await db.insert(homePicks).values({ userId: account.id, generatedAt: new Date(), rediscover: rediscoverEntries })
        await likeEntity(account.id, 'mix', homeMixId(account.id, 'rediscover'))
      }

      const lastOwnedId = ownedAlbum.tracks[HOME_MIX_LIMIT - 1]!.recordingId
      const mergedTargetId = ownedAlbum.tracks[0]!.recordingId

      // Verify snapshot parity: nonRequester skips both unavailable and onDemand, keeping lastOwnedId (#22); requester skips unavailable, keeps onDemand, drops lastOwnedId.
      const nonReqSnapIds = (await walkSnapshot(nonRequester.headers)).flatMap((page) => page.tracks).map((track) => track.id)
      expect(nonReqSnapIds).toContain(mergedTargetId)
      expect(nonReqSnapIds).toContain(lastOwnedId)
      expect(nonReqSnapIds).not.toContain(unavailableId)
      expect(nonReqSnapIds).not.toContain(onDemandId)

      const reqSnapIds = (await walkSnapshot(requester.headers)).flatMap((page) => page.tracks).map((track) => track.id)
      expect(reqSnapIds).toContain(onDemandId)
      expect(reqSnapIds).toContain(mergedTargetId)
      expect(reqSnapIds).not.toContain(unavailableId)
      expect(reqSnapIds).not.toContain(lastOwnedId)

      // Global track updates must match snapshot for both accounts.
      const since = await currentSeq()
      await publishChanges('all', [{ kind: 'updated', entity: 'track', ids: [unavailableId, onDemandId, mergedTargetId, lastOwnedId] }])

      expect((await readLog(nonRequester.id, since)).entries?.map((entry) => entry.id).sort()).toEqual(
        [mergedTargetId, lastOwnedId].sort(),
      )
      expect((await getChanges(nonRequester.headers, since)).tracks.map((track) => track.id).sort()).toEqual(
        [mergedTargetId, lastOwnedId].sort(),
      )

      expect((await readLog(requester.id, since)).entries?.map((entry) => entry.id).sort()).toEqual(
        [onDemandId, mergedTargetId].sort(),
      )
      expect((await getChanges(requester.headers, since)).tracks.map((track) => track.id).sort()).toEqual(
        [onDemandId, mergedTargetId].sort(),
      )
    } finally {
      await db.delete(acquisitionProviders).where(eq(acquisitionProviders.id, providerId))
      invalidateProviders()
    }
  })

  it('uses resolved album context and albumForTrackWhen for stored-mix explicit checks and resolves merged recordings', async () => {
    const restricted = await signIn({ username: 'ctx_explicit_restricted', explicitRestricted: true, settings: { allowExplicit: true } })
    const artist = await createArtist({ name: 'Context Explicit Artist' })

    // Standard album and older compilation album.
    const compilation = await createAlbum({
      artist,
      title: 'Old Compilation',
      type: 'compilation',
      owned: true,
      tracks: [{ title: 'Comp Track A' }, { title: 'Comp Track B' }],
    })
    const standard = await createAlbum({
      artist,
      title: 'Standard Studio Album',
      type: 'album',
      owned: true,
      tracks: [{ title: 'Std Track A' }, { title: 'Std Track B' }],
    })

    // Recording A: older compilation file is clean (explicit: false), newer standard album file is explicit (explicit: true).
    // Recording B (inverted): older compilation file is explicit (explicit: true), newer standard album file is clean (explicit: false).
    const recA = standard.tracks[0]!.recordingId
    const recB = standard.tracks[1]!.recordingId
    const olderTime = new Date(Date.now() - 10 * DAY_MS)
    const newerTime = new Date(Date.now() - 1 * DAY_MS)

    // Link compilation files to recA and recB so each recording has 2 files: older compilation vs newer standard album.
    await db.update(mediaFiles)
      .set({ recordingId: recA, addedAt: olderTime, tags: { title: 'Std Track A', artist: artist.name, album: compilation.title, explicit: false } })
      .where(eq(mediaFiles.id, compilation.tracks[0]!.fileId!))
    await db.update(mediaFiles)
      .set({ addedAt: newerTime, tags: { title: 'Std Track A', artist: artist.name, album: standard.title, explicit: true } })
      .where(eq(mediaFiles.id, standard.tracks[0]!.fileId!))

    await db.update(mediaFiles)
      .set({ recordingId: recB, addedAt: olderTime, tags: { title: 'Std Track B', artist: artist.name, album: compilation.title, explicit: true } })
      .where(eq(mediaFiles.id, compilation.tracks[1]!.fileId!))
    await db.update(mediaFiles)
      .set({ addedAt: newerTime, tags: { title: 'Std Track B', artist: artist.name, album: standard.title, explicit: false } })
      .where(eq(mediaFiles.id, standard.tracks[1]!.fileId!))

    // Merged album pointing to standard album + merged recording pointing to recB.
    const mergedAlbumId = newId()
    await db.insert(albums).values({
      id: mergedAlbumId,
      title: 'Merged Into Standard',
      titleKey: 'merged into standard',
      artistCredit: artist.name,
      primaryArtistId: artist.id,
      matchKey: 'context explicit artist|merged into standard',
      mergedIntoId: standard.albumId,
    })
    const mergedRecBId = newId()
    await db.insert(recordings).values({
      id: mergedRecBId,
      title: 'Old Rec B',
      titleKey: 'old rec b',
      artistCredit: artist.name,
      primaryArtistId: artist.id,
      matchKey: 'context explicit artist|old rec b',
      mergedIntoId: recB,
    })

    // Mix 1: albumId: null (relies on albumForTrackWhen choosing Standard Studio Album over Old Compilation).
    await insertStoredCustomMix(restricted.id, artist.id, standard.albumId, [
      { id: recA, albumId: null, durationMs: 180_000 },
      { id: mergedRecBId, albumId: null, durationMs: 180_000 },
    ], 'Null Album Mix')
    // Mix 2: mergedAlbumId pointing at Standard Studio Album.
    await insertStoredCustomMix(restricted.id, artist.id, standard.albumId, [
      { id: recA, albumId: mergedAlbumId, durationMs: 180_000 },
      { id: recB, albumId: mergedAlbumId, durationMs: 180_000 },
    ], 'Merged Album Mix')

    // Snapshot must hide recA (explicit on standard album) and include recB (clean on standard album).
    const snapIds = (await walkSnapshot(restricted.headers)).flatMap((page) => page.tracks).map((track) => track.id)
    expect(snapIds).toEqual([recB])

    // Global updates to recA and recB must match snapshot: emit recB only (never recA).
    const since = await currentSeq()
    await publishChanges('all', [{ kind: 'updated', entity: 'track', ids: [recA, recB] }])

    expect((await readLog(restricted.id, since)).entries?.map((entry) => entry.id)).toEqual([recB])
    const delta = await getChanges(restricted.headers, since)
    expect(delta.tracks.map(syncTrackKey)).toEqual([`${recB}|${standard.albumId}`])
  })

  it('passes explicit eligibility to Most played so hidden explicit tracks do not consume slots or leak deltas', async () => {
    const restricted = await signIn({ username: 'mp_explicit_restricted', explicitRestricted: true, settings: { allowExplicit: true } })
    const artist = await createArtist({ name: 'MP Explicit Artist' })
    const album = await createAlbum({
      artist,
      title: 'MP Explicit Album',
      owned: true,
      tracks: [
        { title: 'MP Top Explicit', explicit: true },
        ...Array.from({ length: HOME_MIX_LIMIT }, (_, i) => ({ title: `MP Clean ${String(i + 1).padStart(2, '0')}`, explicit: false })),
      ],
    })
    const explicitTopId = album.tracks[0]!.recordingId
    const twentiethCleanId = album.tracks[HOME_MIX_LIMIT]!.recordingId

    const playRows: (typeof plays.$inferInsert)[] = []
    // Explicit track has the highest play count; clean tracks 1..20 follow in descending play count.
    for (let k = 0; k < 5; k++) playRows.push(playRow(restricted.id, explicitTopId, album.albumId))
    for (let i = 1; i <= HOME_MIX_LIMIT; i++) {
      const count = i === HOME_MIX_LIMIT ? 1 : 2
      for (let k = 0; k < count; k++) playRows.push(playRow(restricted.id, album.tracks[i]!.recordingId, album.albumId))
    }
    await db.insert(plays).values(playRows)
    await likeEntity(restricted.id, 'mix', homeMixId(restricted.id, 'most-played'))

    const snapIds = (await walkSnapshot(restricted.headers)).flatMap((page) => page.tracks).map((track) => track.id)
    expect(snapIds).toContain(twentiethCleanId)
    expect(snapIds).not.toContain(explicitTopId)

    const since = await currentSeq()
    await publishChanges('all', [{ kind: 'updated', entity: 'track', ids: [explicitTopId, twentiethCleanId] }])

    expect((await readLog(restricted.id, since)).entries?.map((entry) => entry.id)).toEqual([twentiethCleanId])
    expect((await getChanges(restricted.headers, since)).tracks.map((track) => track.id)).toEqual([twentiethCleanId])
  })

  it('intersects pending global track changes for both allowExplicit modes and triggers resync above changeLimit', async () => {
    const allowed = await signIn({ username: 'intersect_allowed', settings: { allowExplicit: true } })
    const restricted = await signIn({ username: 'intersect_restricted', settings: { allowExplicit: false } })
    const artist = await createArtist({ name: 'Intersect Stored Artist' })
    const anchorAlbum = await createAlbum({ artist, title: 'Intersect Anchor', owned: true, tracks: [{ title: 'Anchor Track' }] })
    const total = changeLimit + 10
    const recRows = Array.from({ length: total }, (_, i) => ({
      id: newId(),
      title: `Intersect Song ${i}`,
      titleKey: `intersect song ${i}`,
      artistCredit: artist.name,
      primaryArtistId: artist.id,
      matchKey: `intersect stored artist|intersect song ${i}`,
      explicit: false,
    }))
    await db.insert(recordings).values(recRows)
    const tracks = recRows.map((rec) => ({ id: rec.id, albumId: anchorAlbum.albumId, durationMs: 180_000 }))
    for (const account of [allowed, restricted]) {
      await db.insert(customMixes).values(
        Array.from({ length: Math.ceil(tracks.length / 50) }, (_, idx) => ({
          id: newId(),
          userId: account.id,
          name: `Mix ${idx}`,
          config: CustomMixConfig.parse({ sources: [{ kind: 'seeds', albums: [anchorAlbum.albumId], mode: 'strict', weight: 100 }] }),
          schedule: MANUAL_SCHEDULE,
          artistIds: [artist.id],
          tracks: tracks.slice(idx * 50, (idx + 1) * 50),
        })),
      )
    }

    // 0 matches: savedSyncMixTrackIds must return [] even when allowExplicit=true.
    const beforeZero = await currentSeq()
    await recordSync('all', [{ entity: 'track', id: newId() }])
    const pendingZero = sql`select distinct entity_id as id from sync_changes where seq > ${BigInt(beforeZero)} and user_id is null and entity = 'track' and entity_id is not null`
    expect(await savedSyncMixTrackIds(allowed.id, db, pendingZero)).toEqual([])
    expect(await savedSyncMixTrackIds(restricted.id, db, pendingZero)).toEqual([])
    expect((await readLog(allowed.id, beforeZero)).entries).toEqual([])

    // 1 match: savedSyncMixTrackIds returns only that 1 track (not all 2,010 stored tracks).
    const beforeOne = await currentSeq()
    await recordSync('all', [{ entity: 'track', id: newId() }, { entity: 'track', id: tracks[0]!.id }])
    const pendingOne = sql`select distinct entity_id as id from sync_changes where seq > ${BigInt(beforeOne)} and user_id is null and entity = 'track' and entity_id is not null`
    expect(await savedSyncMixTrackIds(allowed.id, db, pendingOne)).toEqual([tracks[0]!.id])
    expect(await savedSyncMixTrackIds(restricted.id, db, pendingOne)).toEqual([tracks[0]!.id])
    expect((await readLog(allowed.id, beforeOne)).entries?.map((entry) => entry.id)).toEqual([tracks[0]!.id])

    // Many matches (> changeLimit): readLog triggers resync cleanly for both allowExplicit modes.
    const beforeMany = await currentSeq()
    await recordSync('all', tracks.map((track) => ({ entity: 'track' as const, id: track.id })))
    expect(await readLog(allowed.id, beforeMany)).toEqual({ seq: await currentSeq(), entries: null })
    expect(await readLog(restricted.id, beforeMany)).toEqual({ seq: await currentSeq(), entries: null })
    expect((await getChanges(allowed.headers, beforeMany)).resync).toBe(true)
    expect((await getChanges(restricted.headers, beforeMany)).resync).toBe(true)
  })
})
