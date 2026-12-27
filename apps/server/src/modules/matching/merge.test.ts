import { and, eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { db } from '../../database/client.js'
import {
  acquisitionMisses, acquisitionOffers, acquisitionProviders, albumArtists, albums, artists, artistSongMixes, assets, collectionPlays, externalIds, libraryPins, likes, lyrics, mediaFiles, playlistItems, playlists, plays, ratings,
  recordingArtists, recordings, releases, releaseTracks, shares, similarMixes, wants,
} from '../../database/schema.js'
import { encrypt, hashToken } from '../../lib/crypto.js'
import { newId, newPublicId } from '../../lib/ids.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist, createUser } from '../../test/factories.js'
import { mergeAlbum, mergeArtist, mergeArtists, mergeRecording, mergeRecordings, resolveMerged } from './merge.js'

const older = new Date('2024-01-01T00:00:00Z')
const newer = new Date('2025-01-01T00:00:00Z')

async function snapshot() {
  return {
    likes: await db.select().from(likes).orderBy(likes.userId, likes.entityId),
    ratings: await db.select().from(ratings).orderBy(ratings.userId, ratings.entityId),
    wants: await db.select().from(wants).orderBy(wants.userId, wants.entityId),
    items: await db.select().from(playlistItems).orderBy(playlistItems.id),
    plays: await db.select().from(plays).orderBy(plays.id),
    files: await db.select().from(mediaFiles).orderBy(mediaFiles.id),
    tracks: await db.select().from(releaseTracks).orderBy(releaseTracks.id),
    recordings: await db.select().from(recordings).orderBy(recordings.id),
    albums: await db.select().from(albums).orderBy(albums.id),
    artists: await db.select().from(artists).orderBy(artists.id),
  }
}

async function asset() {
  const [row] = await db.insert(assets).values({ id: newPublicId(), kind: 'cover', source: 'test', sha256: newId(), mime: 'image/jpeg', width: 1, height: 1, bytes: 1, storagePath: 'x' }).returning()
  return row!.id
}

describe('merges', () => {
  useTestDatabase()
  let first: Awaited<ReturnType<typeof createUser>>
  let second: Awaited<ReturnType<typeof createUser>>
  let playlistId = ''

  beforeAll(async () => {
    first = await createUser()
    second = await createUser()
    const [playlist] = await db.insert(playlists).values({ id: newId(), ownerId: first.id, name: 'Mix' }).returning()
    playlistId = playlist!.id
  })

  it('merges a recording, keeping the older like, rating and want', async () => {
    const local = await createAlbum({ title: 'Local', owned: true, tracks: [{ title: 'Airbag' }] })
    const matched = await createAlbum({ title: 'Matched', mbid: newId(), tracks: [{ title: 'Airbag', mbid: newId() }] })
    const from = local.tracks[0]!.recordingId
    const into = matched.tracks[0]!.recordingId
    const redirected = (await createAlbum({ tracks: [{ title: 'Airbag (old)' }] })).tracks[0]!.recordingId
    await db.update(recordings).set({ mergedIntoId: from }).where(eq(recordings.id, redirected))
    await db.update(recordings).set({ isrcs: ['GBAYE9701274'] }).where(eq(recordings.id, from))
    await db.update(recordings).set({ isrcs: ['GBBKS1700107'] }).where(eq(recordings.id, into))

    await db.insert(likes).values([
      { userId: first.id, entityType: 'recording', entityId: from, createdAt: older },
      { userId: first.id, entityType: 'recording', entityId: into, createdAt: newer },
      { userId: second.id, entityType: 'recording', entityId: from, createdAt: newer },
    ])
    await db.insert(ratings).values([
      { userId: first.id, entityType: 'recording', entityId: from, rating: 5, updatedAt: older },
      { userId: first.id, entityType: 'recording', entityId: into, rating: 2, updatedAt: newer },
      { userId: second.id, entityType: 'recording', entityId: into, rating: 3, updatedAt: older },
    ])
    await db.insert(wants).values([
      { userId: first.id, entityType: 'recording', entityId: from, createdAt: newer },
      { userId: first.id, entityType: 'recording', entityId: into, createdAt: older, fulfilledAt: newer },
    ])
    await db.insert(playlistItems).values({ id: newId(), playlistId, position: 0, recordingId: from, albumId: local.albumId })
    await db.insert(plays).values({ id: newId(), userId: first.id, recordingId: from, albumId: local.albumId })
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'recording', externalId: '3135556', entityId: from })
    await db.insert(lyrics).values({ recordingId: from, plain: 'in the next world war', source: 'embedded' })

    await mergeRecording(from, into)
    const after = await snapshot()

    expect(await db.select({ userId: likes.userId, entityId: likes.entityId, createdAt: likes.createdAt }).from(likes).where(eq(likes.entityType, 'recording'))).toEqual(
      expect.arrayContaining([{ userId: first.id, entityId: into, createdAt: older }, { userId: second.id, entityId: into, createdAt: newer }]),
    )
    expect(after.likes.filter((like) => like.entityId === from)).toEqual([])
    expect(after.ratings.filter((rating) => rating.entityId === into).map((rating) => [rating.userId, rating.rating]).sort()).toEqual([[first.id, 5], [second.id, 3]].sort())
    expect(after.wants).toMatchObject([{ userId: first.id, entityId: into, createdAt: older, fulfilledAt: newer }])
    expect(after.items[0]).toMatchObject({ recordingId: into })
    expect(after.plays[0]).toMatchObject({ recordingId: into })
    expect(after.files.find((file) => file.id === local.tracks[0]!.fileId)).toMatchObject({ recordingId: into })
    expect(after.tracks.find((track) => track.id === local.tracks[0]!.releaseTrackId)).toMatchObject({ recordingId: into })
    expect(await db.select().from(externalIds)).toMatchObject([{ entityId: into }])
    expect(await db.select().from(lyrics)).toMatchObject([{ recordingId: into, plain: 'in the next world war' }])
    const byId = new Map(after.recordings.map((row) => [row.id, row]))
    expect(byId.get(from)!.mergedIntoId).toBe(into)
    expect(byId.get(redirected)!.mergedIntoId).toBe(into)
    expect(byId.get(into)!.isrcs.sort()).toEqual(['GBAYE9701274', 'GBBKS1700107'])
    expect(await resolveMerged(db, recordings, from)).toBe(into)

    // Idempotent, and a merge back the other way would loop.
    await mergeRecording(from, into)
    expect(await snapshot()).toEqual(after)
    await mergeRecording(into, into)
    await expect(mergeRecording(into, from)).rejects.toMatchObject({ code: 'merge_cycle' })
  })

  it('keeps the winner’s lyrics and credits when it has its own', async () => {
    const local = await createAlbum({ tracks: [{ title: 'Lucky' }] })
    const matched = await createAlbum({ mbid: newId(), tracks: [{ title: 'Lucky', mbid: newId() }] })
    const from = local.tracks[0]!.recordingId
    const into = matched.tracks[0]!.recordingId
    await db.insert(lyrics).values([{ recordingId: from, plain: 'local', source: 'embedded' }, { recordingId: into, plain: 'synced', source: 'lrclib' }])
    await mergeRecording(from, into)
    expect(await db.select({ plain: lyrics.plain }).from(lyrics).where(eq(lyrics.recordingId, into))).toEqual([{ plain: 'synced' }])
    expect(await db.select().from(lyrics).where(eq(lyrics.recordingId, from))).toEqual([])
    expect(await db.select({ artistId: recordingArtists.artistId }).from(recordingArtists).where(eq(recordingArtists.recordingId, into))).toEqual([{ artistId: matched.artist.id }])
  })

  it('merges an album, its editions and what points at it', async () => {
    const local = await createAlbum({ title: 'Discovery', owned: true })
    const matched = await createAlbum({ title: 'Discovery', mbid: newId() })
    const artwork = await asset()
    await db.update(albums).set({ artworkAssetId: artwork }).where(eq(albums.id, local.albumId))
    await db.insert(likes).values([
      { userId: first.id, entityType: 'album', entityId: local.albumId, createdAt: older },
      { userId: first.id, entityType: 'album', entityId: matched.albumId, createdAt: newer },
    ])
    await db.insert(wants).values({ userId: second.id, entityType: 'album', entityId: local.albumId })
    await db.insert(playlistItems).values({ id: newId(), playlistId, position: 1, recordingId: local.tracks[0]!.recordingId, albumId: local.albumId })
    await db.insert(plays).values({ id: newId(), userId: second.id, recordingId: local.tracks[1]!.recordingId, albumId: local.albumId })
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'album', externalId: '302127', entityId: local.albumId })

    await mergeAlbum(local.albumId, matched.albumId)
    const after = await snapshot()
    const [winner] = await db.select().from(albums).where(eq(albums.id, matched.albumId))
    expect(winner).toMatchObject({ artworkAssetId: artwork, canonicalReleaseId: matched.releaseId, mergedIntoId: null })
    expect(after.albums.find((album) => album.id === local.albumId)!.mergedIntoId).toBe(matched.albumId)
    expect(await db.select().from(releases).where(eq(releases.id, local.releaseId))).toMatchObject([{ albumId: matched.albumId }])
    expect(after.files.filter((file) => file.albumId === local.albumId)).toEqual([])
    expect(after.likes.filter((like) => like.entityType === 'album')).toMatchObject([{ entityId: matched.albumId, createdAt: older }])
    expect(after.wants.filter((want) => want.entityType === 'album')).toMatchObject([{ userId: second.id, entityId: matched.albumId }])
    expect(after.items.find((item) => item.position === 1)).toMatchObject({ albumId: matched.albumId })
    expect(after.plays.find((play) => play.userId === second.id)).toMatchObject({ albumId: matched.albumId })
    expect(await db.select().from(externalIds).where(eq(externalIds.entityType, 'album'))).toMatchObject([{ entityId: matched.albumId }])
    // The winner keeps its own credits.
    expect(await db.select({ artistId: albumArtists.artistId }).from(albumArtists).where(eq(albumArtists.albumId, matched.albumId))).toEqual([{ artistId: matched.artist.id }])

    await mergeAlbum(local.albumId, matched.albumId)
    expect(await snapshot()).toEqual(after)
  })

  it('carries the explicit flag, year and date a winner lacks', async () => {
    const mb = await createAlbum({ title: 'Marraine', tracks: [{ title: 'Song' }] })
    const deezer = await createAlbum({ title: 'Marraine', year: 2022, tracks: [{ title: 'Song' }] })
    await db.update(albums).set({ year: null, releaseDate: null }).where(eq(albums.id, mb.albumId))
    await db.update(albums).set({ releaseDate: '2022-03-04' }).where(eq(albums.id, deezer.albumId))
    await db.update(recordings).set({ explicit: true }).where(eq(recordings.id, deezer.tracks[0]!.recordingId))
    await mergeRecording(deezer.tracks[0]!.recordingId, mb.tracks[0]!.recordingId)
    await mergeAlbum(deezer.albumId, mb.albumId)
    const [album] = await db.select({ year: albums.year, releaseDate: albums.releaseDate }).from(albums).where(eq(albums.id, mb.albumId))
    expect(album).toEqual({ year: 2022, releaseDate: '2022-03-04' })
    const [song] = await db.select({ explicit: recordings.explicit }).from(recordings).where(eq(recordings.id, mb.tracks[0]!.recordingId))
    expect(song!.explicit).toBe(true)
  })

  it('merges an artist and every credit to it', async () => {
    const local = await createArtist({ name: 'Daft Punk' })
    const matched = await createArtist({ name: 'Daft Punk', mbid: newId() })
    const image = await asset()
    await db.update(artists).set({ imageAssetId: image }).where(eq(artists.id, local.id))
    const album = await createAlbum({ artist: local })
    await db.insert(likes).values([
      { userId: first.id, entityType: 'artist', entityId: local.id, createdAt: newer },
      { userId: first.id, entityType: 'artist', entityId: matched.id, createdAt: older },
    ])
    await db.insert(ratings).values({ userId: second.id, entityType: 'artist', entityId: local.id, rating: 4 })
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'artist', externalId: '27', entityId: local.id })

    await mergeArtist(local.id, matched.id)
    const after = await snapshot()
    expect(after.artists.find((artist) => artist.id === local.id)!.mergedIntoId).toBe(matched.id)
    expect(after.artists.find((artist) => artist.id === matched.id)!.imageAssetId).toBe(image)
    expect(after.albums.find((row) => row.id === album.albumId)!.primaryArtistId).toBe(matched.id)
    expect(await db.select().from(albumArtists).where(eq(albumArtists.albumId, album.albumId))).toMatchObject([{ artistId: matched.id }])
    expect(after.recordings.filter((recording) => album.tracks.some((track) => track.recordingId === recording.id)).every((recording) => recording.primaryArtistId === matched.id)).toBe(true)
    expect(await db.select().from(recordingArtists).where(eq(recordingArtists.artistId, local.id))).toEqual([])
    expect(after.likes.filter((like) => like.entityType === 'artist')).toMatchObject([{ entityId: matched.id, createdAt: older }])
    expect(await db.select().from(ratings).where(and(eq(ratings.entityType, 'artist'), eq(ratings.entityId, matched.id)))).toMatchObject([{ userId: second.id, rating: 4 }])
    expect(await db.select().from(externalIds).where(eq(externalIds.entityType, 'artist'))).toMatchObject([{ entityId: matched.id }])

    await mergeArtist(local.id, matched.id)
    expect(await snapshot()).toEqual(after)
  })

  it('runs inside a caller’s transaction and rolls back with it', async () => {
    const local = await createArtist({ name: 'Lune Park' })
    const matched = await createArtist({ name: 'Lune Park', mbid: newId() })
    await expect(db.transaction(async (tx) => {
      await mergeArtist(local.id, matched.id, tx)
      throw new Error('abort')
    })).rejects.toThrow('abort')
    expect((await db.select().from(artists).where(eq(artists.id, local.id)))[0]!.mergedIntoId).toBeNull()
  })

  it('repoints shares, album editions, acquisition misses/offers, and similar mixes on merge', async () => {
    const providerId = newId()
    await db.insert(acquisitionProviders).values({
      id: providerId, name: 'Merge Provider', baseUrl: 'http://provider.invalid',
      secretEncrypted: encrypt('acquisition-provider-secret', 'secret'), coverage: 'must_resolve',
    })

    // 1. Recording merge: shares, acquisition_misses (conflict), acquisition_offers (conflict), similar_mixes (collision + likes/pins/plays)
    const fromAlb = await createAlbum({ title: 'From Alb', tracks: [{ title: 'Song' }] })
    const intoAlb = await createAlbum({ title: 'Into Alb', tracks: [{ title: 'Song' }] })
    const fromRec = fromAlb.tracks[0]!.recordingId
    const intoRec = intoAlb.tracks[0]!.recordingId

    const trackShareId = newId()
    await db.insert(shares).values({ id: trackShareId, tokenHash: hashToken(newId()), userId: first.id, kind: 'track', recordingId: fromRec, albumId: fromAlb.albumId })
    await db.insert(acquisitionMisses).values([
      { providerId, entityType: 'recording', entityId: fromRec, reason: 'newer miss', providerEpoch: 2, createdAt: newer },
      { providerId, entityType: 'recording', entityId: intoRec, reason: 'older miss', providerEpoch: 1, createdAt: older },
    ])
    await db.insert(acquisitionOffers).values([
      { providerId, recordingId: fromRec, offers: [{ offerId: 'new-offer' }], resolvedAt: newer },
      { providerId, recordingId: intoRec, offers: [{ offerId: 'old-offer' }], resolvedAt: older },
    ])
    const fromTrackMix = newId()
    const intoTrackMix = newId()
    const nonCollidingTrackMix = newId()
    await db.insert(similarMixes).values([
      { id: fromTrackMix, userId: first.id, seedType: 'track', seedId: fromRec, artistIds: [], tracks: [], openedAt: newer },
      { id: intoTrackMix, userId: first.id, seedType: 'track', seedId: intoRec, artistIds: [], tracks: [], openedAt: older },
      { id: nonCollidingTrackMix, userId: second.id, seedType: 'track', seedId: fromRec, artistIds: [], tracks: [], openedAt: older },
    ])
    await db.insert(likes).values({ userId: first.id, entityType: 'mix', entityId: fromTrackMix, createdAt: older })
    await db.insert(libraryPins).values({ userId: first.id, entityType: 'mix', entityId: fromTrackMix, pinnedAt: older })
    await db.insert(collectionPlays).values({ userId: first.id, entityType: 'mix', entityId: fromTrackMix, playedAt: newer })

    await mergeRecording(fromRec, intoRec)
    expect(await db.select().from(shares).where(eq(shares.id, trackShareId))).toMatchObject([{ recordingId: intoRec }])
    expect(await db.select().from(acquisitionMisses).where(and(eq(acquisitionMisses.providerId, providerId), eq(acquisitionMisses.entityType, 'recording')))).toMatchObject([
      { entityId: intoRec, reason: 'newer miss', providerEpoch: 2 },
    ])
    expect(await db.select().from(acquisitionOffers).where(eq(acquisitionOffers.providerId, providerId))).toMatchObject([
      { recordingId: intoRec, offers: [{ offerId: 'new-offer' }] },
    ])
    const trackMixes = await db.select().from(similarMixes).where(eq(similarMixes.seedType, 'track'))
    expect(trackMixes.map((row) => ({ id: row.id, userId: row.userId, seedId: row.seedId })).sort((a, b) => a.userId.localeCompare(b.userId))).toEqual([
      { id: intoTrackMix, userId: first.id, seedId: intoRec },
      { id: nonCollidingTrackMix, userId: second.id, seedId: intoRec },
    ].sort((a, b) => a.userId.localeCompare(b.userId)))
    expect(await db.select().from(likes).where(and(eq(likes.userId, first.id), eq(likes.entityType, 'mix')))).toMatchObject([{ entityId: intoTrackMix }])
    expect(await db.select().from(libraryPins).where(and(eq(libraryPins.userId, first.id), eq(libraryPins.entityType, 'mix')))).toMatchObject([{ entityId: intoTrackMix }])
    expect(await db.select().from(collectionPlays).where(and(eq(collectionPlays.userId, first.id), eq(collectionPlays.entityType, 'mix')))).toMatchObject([{ entityId: intoTrackMix }])

    // 2. Album merge: shares, edition_of_id (including self-loop clearing), acquisition_misses, similar_mixes
    const edition = await createAlbum({ title: 'Deluxe Edition' })
    await db.update(albums).set({ editionOfId: fromAlb.albumId }).where(eq(albums.id, edition.albumId))
    await db.update(albums).set({ editionOfId: fromAlb.albumId }).where(eq(albums.id, intoAlb.albumId))
    const albumShareId = newId()
    await db.insert(shares).values({ id: albumShareId, tokenHash: hashToken(newId()), userId: first.id, kind: 'album', albumId: fromAlb.albumId })
    await db.insert(acquisitionMisses).values({ providerId, entityType: 'album', entityId: fromAlb.albumId, reason: 'album miss', providerEpoch: 1 })
    const albumMixId = newId()
    await db.insert(similarMixes).values({ id: albumMixId, userId: first.id, seedType: 'album', seedId: fromAlb.albumId, artistIds: [], tracks: [] })

    await mergeAlbum(fromAlb.albumId, intoAlb.albumId)
    expect(await db.select().from(shares).where(eq(shares.id, albumShareId))).toMatchObject([{ albumId: intoAlb.albumId }])
    expect(await db.select().from(shares).where(eq(shares.id, trackShareId))).toMatchObject([{ albumId: intoAlb.albumId }])
    expect((await db.select({ editionOfId: albums.editionOfId }).from(albums).where(eq(albums.id, edition.albumId)))[0]!.editionOfId).toBe(intoAlb.albumId)
    expect((await db.select({ editionOfId: albums.editionOfId }).from(albums).where(eq(albums.id, intoAlb.albumId)))[0]!.editionOfId).toBeNull()
    expect(await db.select().from(acquisitionMisses).where(and(eq(acquisitionMisses.providerId, providerId), eq(acquisitionMisses.entityType, 'album')))).toMatchObject([
      { entityId: intoAlb.albumId },
    ])
    expect(await db.select().from(similarMixes).where(eq(similarMixes.id, albumMixId))).toMatchObject([{ seedId: intoAlb.albumId }])

    // 3. Artist merge: a Similar songs seed and two live lists, one already saved under the old artist.
    const fromArtist = await createArtist({ name: 'Old Act' })
    const intoArtist = await createArtist({ name: 'New Act' })
    const artistMixId = newId()
    await db.insert(similarMixes).values({ id: artistMixId, userId: first.id, seedType: 'artist', seedId: fromArtist.id, artistIds: [], tracks: [] })
    const oldLiked = newId()
    const newLiked = newId()
    const oldTop = newId()
    await db.insert(artistSongMixes).values([
      { id: oldLiked, userId: first.id, artistId: fromArtist.id, kind: 'liked' },
      { id: newLiked, userId: first.id, artistId: intoArtist.id, kind: 'liked' },
      { id: oldTop, userId: first.id, artistId: fromArtist.id, kind: 'top' },
    ])
    await db.insert(likes).values({ userId: first.id, entityType: 'mix', entityId: oldLiked })
    await mergeArtist(fromArtist.id, intoArtist.id)
    expect(await db.select().from(likes).where(eq(likes.entityId, newLiked))).toMatchObject([{ userId: first.id }])
    const live = await db.select().from(artistSongMixes).where(eq(artistSongMixes.userId, first.id))
    expect(live.map(row => row.id).sort()).toEqual([oldTop, newLiked].sort())
    expect(live.every(row => row.artistId === intoArtist.id)).toBe(true)
    expect(await db.select().from(similarMixes).where(eq(similarMixes.id, artistMixId))).toMatchObject([{ seedId: intoArtist.id }])
  })

  it('batch-merges recordings and artists including colliding user rows and multi-loser targets', async () => {
    const a1 = await createArtist({ name: 'Batch A1' })
    const a2 = await createArtist({ name: 'Batch A2' })
    const aWin1 = await createArtist({ name: 'Batch A1', mbid: newId() })
    const aWin2 = await createArtist({ name: 'Batch A2', mbid: newId() })
    await db.insert(likes).values([
      { userId: first.id, entityType: 'artist', entityId: a1.id, createdAt: older },
      { userId: first.id, entityType: 'artist', entityId: aWin1.id, createdAt: newer },
      { userId: second.id, entityType: 'artist', entityId: a2.id, createdAt: older },
    ])

    await mergeArtists([
      { fromId: a1.id, intoId: aWin1.id },
      { fromId: a2.id, intoId: aWin2.id },
    ])
    expect(await resolveMerged(db, artists, a1.id)).toBe(aWin1.id)
    expect(await resolveMerged(db, artists, a2.id)).toBe(aWin2.id)
    expect(await db.select().from(likes).where(and(eq(likes.userId, first.id), eq(likes.entityType, 'artist'), eq(likes.entityId, aWin1.id))))
      .toMatchObject([{ createdAt: older }])
    expect(await db.select().from(likes).where(and(eq(likes.userId, second.id), eq(likes.entityType, 'artist'), eq(likes.entityId, aWin2.id))))
      .toHaveLength(1)

    // Two distinct local recordings merging into the same winning recording (multi-round partition)
    // plus a separate pair in the same batch.
    const local1 = await createAlbum({ title: 'Batch L1', owned: true, tracks: [{ title: 'T1' }, { title: 'T2' }] })
    const local2 = await createAlbum({ title: 'Batch L2', owned: true, tracks: [{ title: 'T1 alt' }] })
    const targetAlb = await createAlbum({ title: 'Batch Target', mbid: newId(), tracks: [{ title: 'T1', mbid: newId() }, { title: 'T2', mbid: newId() }] })
    const from1 = local1.tracks[0]!.recordingId
    const from2 = local2.tracks[0]!.recordingId
    const from3 = local1.tracks[1]!.recordingId
    const win1 = targetAlb.tracks[0]!.recordingId
    const win2 = targetAlb.tracks[1]!.recordingId
    await db.update(recordings).set({ isrcs: ['US0000000001'] }).where(eq(recordings.id, from1))
    await db.update(recordings).set({ isrcs: ['US0000000002'] }).where(eq(recordings.id, from2))
    await db.insert(likes).values([
      { userId: first.id, entityType: 'recording', entityId: from1, createdAt: newer },
      { userId: first.id, entityType: 'recording', entityId: from2, createdAt: older },
      { userId: second.id, entityType: 'recording', entityId: from3, createdAt: older },
    ])

    await mergeRecordings([
      { fromId: from1, intoId: win1 },
      { fromId: from2, intoId: win1 },
      { fromId: from3, intoId: win2 },
    ])

    expect(await resolveMerged(db, recordings, from1)).toBe(win1)
    expect(await resolveMerged(db, recordings, from2)).toBe(win1)
    expect(await resolveMerged(db, recordings, from3)).toBe(win2)
    const [winner1] = await db.select().from(recordings).where(eq(recordings.id, win1))
    expect(winner1!.isrcs.sort()).toEqual(['US0000000001', 'US0000000002'])
    expect(await db.select().from(likes).where(and(eq(likes.userId, first.id), eq(likes.entityType, 'recording'), eq(likes.entityId, win1))))
      .toMatchObject([{ createdAt: older }])
    expect(await db.select().from(likes).where(and(eq(likes.userId, second.id), eq(likes.entityType, 'recording'), eq(likes.entityId, win2))))
      .toHaveLength(1)
  })
})
