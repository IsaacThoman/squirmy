import { AlbumDetail, AlbumPage, ARTIST_SECTION_PREVIEW, ArtistDetail, HomeResponse, LibraryItemPage, Lyrics, MixDetail, MixPage, SyncChanges, SyncSnapshotPage, TrackPage, TrackSummariesResponse, TrackSummary } from '@squirmy/contracts'
import { and, eq } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db, getDb } from '../../database/client.js'
import { albumArtists, albums, artistTopTracks, artists, assets, likes, lyrics, mediaFiles, playlistItems, playlists, plays, recordingArtists, recordings, releaseTracks, wants } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { createAsset, createPlay } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { ensureAlbumDetail, ensureArtistDetail } from '../enrichment/detail.js'
import { recordCollectionPlay } from '../sessions/collection-plays.js'
import { insertPlay } from '../sessions/plays.js'
import { home } from './home.js'
import { albumDetail, sectionOf, standingRows } from './pages.js'

vi.mock('../enrichment/detail.js', () => ({
  ensureAlbumDetail: vi.fn(async () => {}),
  ensureArtistDetail: vi.fn(async () => {}),
  ensureLyrics: vi.fn(async () => true),
  warmAlbums: vi.fn(async () => {}),
}))

/** The releases an artist page lists under one section. */
const releases = (detail: ArtistDetail, key: string) => detail.sections.find((section) => section.key === key)?.items ?? []

describe('catalog pages', () => {
  useTestDatabase()
  let app: FastifyInstance
  let user: Awaited<ReturnType<typeof signIn>>
  const get = (url: string) => app.inject({ url: `/api/v1${url}`, headers: user.headers })

  beforeAll(async () => {
    app = await buildApp()
    user = await signIn({ settings: { libraryIncludesServerMusic: true } })
  })
  beforeEach(() => vi.mocked(ensureAlbumDetail).mockClear())
  afterAll(async () => {
    await app.close()
  })

  it('shows an album by disc with per-track availability', async () => {
    const album = await createAlbum({
      title: 'Two Sides',
      owned: [0, 2],
      tracks: [{ title: 'One' }, { title: 'Two' }, { title: 'Three', disc: 2 }],
    })
    await db.update(releaseTracks).set({ discTitle: 'Bonus' }).where(eq(releaseTracks.id, album.tracks[2]!.releaseTrackId))
    await db.update(albums).set({ genres: ['Ambient'], description: 'Quiet.' }).where(eq(albums.id, album.albumId))
    await db.insert(likes).values({ userId: user.id, entityType: 'album', entityId: album.albumId })
    await db.insert(wants).values({ userId: user.id, entityType: 'album', entityId: album.albumId })
    // Nothing is wanted while the wantlist is off.
    expect(body(await get(`/albums/${album.albumId}`), AlbumDetail).wanted).toBe(false)

    await updateServerSettings({ wantlistEnabled: true })
    const detail = body(await get(`/albums/${album.albumId}`), AlbumDetail)
    await updateServerSettings({ wantlistEnabled: false })
    expect(ensureAlbumDetail).toHaveBeenCalledWith(album.albumId, { waitMs: undefined })
    expect(detail).toMatchObject({
      title: 'Two Sides', availability: 'partial', trackCount: 3, ownedTrackCount: 2, liked: true, wanted: true,
      genres: ['Ambient'], description: 'Quiet.', releaseDate: '2024', label: null,
      durationMs: album.tracks.reduce((sum, track) => sum + track.durationMs, 0),
    })
    expect(detail.discs.map((disc) => [disc.disc, disc.title, disc.tracks.map((track) => [track.title, track.position, track.availability])])).toEqual([
      [1, null, [['One', 1, 'server'], ['Two', 2, 'none']]],
      [2, 'Bonus', [['Three', 1, 'server']]],
    ])
    expect(detail.discs[0]!.tracks.every((track) => track.album?.id === album.albumId)).toBe(true)
  })

  it('lists owned tracks the release does not have after its own, unnumbered and in the album', async () => {
    const album = await createAlbum({ title: 'Standard Edition', owned: true, tracks: [{ title: 'Opener' }, { title: 'Closer' }] })
    // Bonus tracks the matcher attached to the album with no release track.
    const bonus = await createAlbum({ owned: true, tracks: [{ title: 'Bonus B' }, { title: 'Bonus A' }] })
    for (const [index, track] of bonus.tracks.entries()) {
      await db.update(mediaFiles).set({ albumId: album.albumId, releaseId: album.releaseId, releaseTrackId: null, relPath: `Standard/0${3 + index} ${track.title}.flac` })
        .where(eq(mediaFiles.id, track.fileId!))
    }
    const detail = body(await get(`/albums/${album.albumId}`), AlbumDetail)
    expect(detail.discs.map((disc) => [disc.disc, disc.tracks.map((track) => [track.title, track.position, track.availability, track.album?.id])])).toEqual([
      [1, [['Opener', 1, 'server', album.albumId], ['Closer', 2, 'server', album.albumId], ['Bonus B', null, 'server', album.albumId], ['Bonus A', null, 'server', album.albumId]]],
    ])
    expect(detail).toMatchObject({ availability: 'full', trackCount: 4, ownedTrackCount: 4 })

    const library = body(await get('/library/tracks?limit=50'), TrackPage)
    expect(library.items.map((track) => track.id)).toEqual(expect.arrayContaining(bonus.tracks.map((track) => track.recordingId)))
  })

  it('lists an album’s other versions that the artist page shows as one release', async () => {
    const artist = await createArtist({ name: 'Tate McRae' })
    const tracks = (count: number) => Array.from({ length: count }, (_, index) => ({ title: `Song ${index + 1}` }))
    const standard = await createAlbum({ artist, title: 'So Close to What', year: 2025, mbid: newId(), tracks: tracks(13) })
    // The deluxe, kept as an edition of the group (named-editions.ts), and a separate group of its own.
    const deluxe = await createAlbum({ artist, title: 'SO CLOSE TO WHAT???', year: 2025, tracks: tracks(21) })
    await db.update(albums).set({ editionOfId: standard.albumId, mbid: null }).where(eq(albums.id, deluxe.albumId))
    const expanded = await createAlbum({ artist, title: 'So Close to What (Expanded Edition)', year: 2026, mbid: newId(), tracks: tracks(24) })
    // Not versions: the title track's single, another album, and another artist's album of the title.
    await createAlbum({ artist, title: 'So Close to What', type: 'single', year: 2024, mbid: newId(), tracks: tracks(1) })
    await createAlbum({ artist, title: 'So Close', year: 2023, mbid: newId() })
    await createAlbum({ artist: await createArtist({ name: 'Mira Vale' }), title: 'So Close to What', year: 2025 })
    // A search stub of the standard edition with no track list yet is that edition, not a version.
    const stub = await createAlbum({ artist, title: 'So Close To What', year: 2025, tracks: [] })
    await db.update(albums).set({ detailLevel: 0, canonicalReleaseId: null }).where(eq(albums.id, stub.albumId))

    // A store's deluxe found by search, with no track list yet, is the deluxe edition row.
    const storeDeluxe = await createAlbum({ artist, title: 'SO CLOSE TO WHAT??? (deluxe)', year: 2025, tracks: [] })
    await db.update(albums).set({ detailLevel: 0, canonicalReleaseId: null }).where(eq(albums.id, storeDeluxe.albumId))

    const page = body(await get(`/albums/${standard.albumId}`), AlbumDetail)
    // Then the artist's other releases of the title, as the page shows them: the title track's single.
    expect(page.versions.map((album) => album.title)).toEqual(['SO CLOSE TO WHAT???', 'So Close to What (Expanded Edition)', 'So Close to What'])
    expect(page.versions[0]).toMatchObject({ id: deluxe.albumId, trackCount: 21, type: 'album' })
    expect(page.versions[2]).toMatchObject({ type: 'single' })
    // From the deluxe, the standard edition comes first.
    expect(body(await get(`/albums/${deluxe.albumId}`), AlbumDetail).versions.map((album) => album.id).slice(0, 2))
      .toEqual([standard.albumId, expanded.albumId])
    // The artist page lists the release once, as the standard edition.
    const artistPage = body(await get(`/artists/${artist.id}`), ArtistDetail)
    expect(artistPage.sections!.find((section) => section.key === 'album')!.items.map((album) => album.title)).toEqual(['So Close to What', 'So Close'])
  })

  it('brings more by the lead artist and its releases of the same title with the album, as the page shows them', async () => {
    const artist = await createArtist({ name: 'Lune Park' })
    const album = await createAlbum({ artist, title: 'Blue Hours', year: 2020, mbid: newId() })
    await createAlbum({ artist, title: 'Blue Hours (Live)', type: 'live', year: 2022, mbid: newId() })
    await createAlbum({ artist, title: 'Green Rooms', year: 2018, mbid: newId() })
    await createAlbum({ artist, title: 'Red Lines', type: 'single', year: 2023, mbid: newId() })
    await createAlbum({ artist, title: 'Night Drive', type: 'ep', year: 2021, mbid: newId() })
    // Another artist's album is neither.
    await createAlbum({ artist: await createArtist({ name: 'Mira Vale' }), title: 'Blue Hours', year: 2020 })

    const page = body(await get(`/albums/${album.albumId}`), AlbumDetail)
    expect(page.versions.map((other) => other.title)).toEqual(['Blue Hours (Live)'])
    expect(page.moreBy?.artist).toEqual({ id: artist.id, name: 'Lune Park' })
    // Albums and EPs before singles, newest first within each.
    expect(page.moreBy?.albums.map((other) => other.title)).toEqual(['Green Rooms', 'Night Drive', 'Red Lines'])
  })

  it('has no more by an artist with nothing else', async () => {
    const album = await createAlbum({ artist: await createArtist({ name: 'Solo Act' }), title: 'Only One', mbid: newId() })
    expect(body(await get(`/albums/${album.albumId}`), AlbumDetail).moreBy).toBeNull()
  })

  it('answers 404 with stable codes and 400 for malformed ids', async () => {
    expect(errorCode(await get(`/albums/${newId()}`), 404)).toBe('album_not_found')
    expect(errorCode(await get(`/artists/${newId()}`), 404)).toBe('artist_not_found')
    expect(errorCode(await get(`/tracks/${newId()}`), 404)).toBe('track_not_found')
    expect(errorCode(await get(`/tracks/${newId()}/lyrics`), 404)).toBe('track_not_found')
    expect(errorCode(await get('/albums/not-an-id'), 400)).toBe('invalid_request')
    expect(errorCode(await app.inject({ url: `/api/v1/albums/${newId()}` }), 401)).toBe('unauthorized')
  })

  it('follows merge redirects on every page', async () => {
    const winner = await createAlbum({ owned: true })
    const loser = await createAlbum()
    const loserArtist = await createArtist()
    await db.update(albums).set({ mergedIntoId: winner.albumId }).where(eq(albums.id, loser.albumId))
    await db.update(artists).set({ mergedIntoId: winner.artist.id }).where(eq(artists.id, loserArtist.id))
    await db.update(recordings).set({ mergedIntoId: winner.tracks[0]!.recordingId }).where(eq(recordings.id, loser.tracks[0]!.recordingId))

    expect(body(await get(`/albums/${loser.albumId}`), AlbumDetail).id).toBe(winner.albumId)
    expect(ensureAlbumDetail).toHaveBeenCalledWith(winner.albumId, { waitMs: undefined })
    expect(body(await get(`/artists/${loserArtist.id}`), ArtistDetail).id).toBe(winner.artist.id)
    expect(body(await get(`/tracks/${loser.tracks[0]!.recordingId}`), TrackSummary).id).toBe(winner.tracks[0]!.recordingId)
  })

  it('shows an artist with its discography newest first and top tracks by plays', async () => {
    const artist = await createArtist({ name: 'Orla' })
    const image = await createAsset('#abcdef')
    await db.update(artists).set({ imageAssetId: image.id, bio: 'Sings.', genres: ['Folk'] }).where(eq(artists.id, artist.id))
    const older = await createAlbum({ artist, title: 'Older', year: 2001, owned: true })
    const newer = await createAlbum({ artist, title: 'Newer', year: 2020 })
    // Credited on someone else's album too.
    const guest = await createAlbum({ title: 'Split', year: 2010 })
    await db.insert(albumArtists).values({ albumId: guest.albumId, position: 1, artistId: artist.id, creditedName: 'Orla' })

    const [first, second, third] = older.tracks
    await db.update(recordings).set({ popularity: 0.9 }).where(eq(recordings.id, third!.recordingId))
    await db.update(recordings).set({ popularity: 0.5 }).where(eq(recordings.id, newer.tracks[0]!.recordingId))
    for (let index = 0; index < 3; index++) await createPlay({ userId: user.id, recordingId: second!.recordingId })
    await createPlay({ userId: user.id, recordingId: first!.recordingId })
    // Skips do not count.
    for (let index = 0; index < 5; index++) await createPlay({ userId: user.id, recordingId: newer.tracks[1]!.recordingId, completed: false })

    const detail = body(await get(`/artists/${artist.id}`), ArtistDetail)
    expect(ensureArtistDetail).toHaveBeenCalledWith(artist.id, { waitMs: undefined })
    expect(detail).toMatchObject({ name: 'Orla', inLibrary: true, bio: 'Sings.', genres: ['Folk'], liked: false, similar: [] })
    expect(detail.image?.color).toBe('#abcdef')
    expect(releases(detail, 'album').map((album) => album.title)).toEqual(['Newer', 'Older'])
    expect(releases(detail, 'album').map((album) => album.availability)).toEqual(['none', 'full'])
    // Led by another artist: "Appears on".
    expect(releases(detail, 'appears_on').map((album) => album.title)).toEqual(['Split'])
    expect(detail.topTracks.slice(0, 4).map((track) => track.id)).toEqual([
      second!.recordingId, first!.recordingId, third!.recordingId, newer.tracks[0]!.recordingId,
    ])
  })

  it('keeps artist song lists personal, including guest credits and songs outside the stored top songs', async () => {
    const other = await signIn()
    const album = await createAlbum({ owned: true })
    const guest = await createAlbum({ owned: true })
    const one = album.tracks[0]!.recordingId
    const two = album.tracks[1]!.recordingId
    const skipped = album.tracks[2]!.recordingId
    const featured = guest.tracks[0]!.recordingId
    const unrelated = guest.tracks[1]!.recordingId
    await db.insert(recordingArtists).values({ recordingId: featured, position: 1, artistId: album.artist.id, creditedName: album.artist.name })
    await db.insert(artistTopTracks).values({ artistId: album.artist.id, recordingId: skipped, source: 'deezer', position: 0 })
    for (const recordingId of [one, two, two, featured, unrelated]) await createPlay({ userId: user.id, recordingId, minutesAgo: recordingId === one ? 200_000 : 1 })
    await createPlay({ userId: user.id, recordingId: skipped, completed: false })
    await createPlay({ userId: other.id, recordingId: skipped })
    await db.insert(likes).values([
      { userId: user.id, entityType: 'recording', entityId: one, createdAt: new Date('2025-01-01') },
      { userId: user.id, entityType: 'recording', entityId: featured, createdAt: new Date('2025-01-02') },
      { userId: user.id, entityType: 'recording', entityId: unrelated },
      { userId: other.id, entityType: 'recording', entityId: skipped },
    ])
    const url = `/artists/${album.artist.id}/songs?kind=`
    const ids = async (kind: string, viewer = user) => body(await app.inject({
      url: `/api/v1${url}${kind}`, headers: viewer.headers,
    }), MixDetail).tracks.map(track => track.id)
    expect(await ids('top')).toEqual([skipped])
    expect(await ids('most-listened')).toEqual([two, featured, one])
    expect(await ids('liked')).toEqual([featured, one])
    expect(await ids('liked', other)).toEqual([skipped])
    expect(await ids('most-listened', other)).toEqual([skipped])
    expect(errorCode(await get(url + 'unknown'), 400)).toBe('invalid_request')
    expect(errorCode(await get(`/artists/${newId()}/songs?kind=liked`), 404)).toBe('artist_not_found')
  })

  it('hearts each artist mix once and resolves its current songs from Library and sync', async () => {
    const { artist, tracks } = await createAlbum({ owned: true })
    const one = tracks[0]!.recordingId
    const two = tracks[1]!.recordingId
    const other = await signIn()
    const open = async (kind: string) => body(await get(`/artists/${artist.id}/songs?kind=${kind}`), MixDetail)
    const detail = async (id: string) => body(await get(`/mixes/${id}`), MixDetail)
    const heart = async (path: string, method: 'PUT' | 'DELETE' = 'PUT') =>
      expect((await app.inject({ method, url: `/api/v1/me/likes/${path}`, headers: user.headers })).statusCode).toBe(200)
    const top = await open('top')
    const played = await open('most-listened')
    const liked = await open('liked')
    expect(liked.tracks).toEqual([])
    expect(played.tracks).toEqual([])
    const ids = [top.id, played.id, liked.id]
    for (const id of ids) await heart(`mix/${id}`)
    expect(await open('liked')).toMatchObject({ id: liked.id, liked: true })
    expect((await app.inject({ url: `/api/v1/mixes/${liked.id}`, headers: other.headers })).statusCode).toBe(404)
    expect((await app.inject({ method: 'PUT', url: `/api/v1/me/likes/mix/${liked.id}`, headers: other.headers })).statusCode).toBe(404)
    const start = body(await get('/sync/snapshot'), SyncSnapshotPage)
    await heart(`track/${one}`)
    const saved = body(await get(`/sync/changes?since=${start.seq}`), SyncChanges)
    expect(saved.mixes).toMatchObject([{ id: liked.id, trackCount: 1 }])
    await insertPlay({ userId: user.id, recordingId: two, startedAt: new Date(), completed: true, msPlayed: 180000 })
    const listened = body(await get(`/sync/changes?since=${saved.seq}`), SyncChanges)
    expect(listened.mixes.map(m => m.id).sort()).toEqual([top.id, played.id].sort())
    await db.insert(artistTopTracks).values({ artistId: artist.id, recordingId: two, source: 'deezer', position: 0 })
    expect((await detail(top.id)).tracks.map(t => t.id)).toEqual([two])
    expect((await detail(played.id)).tracks.map(t => t.id)).toEqual([two])
    expect((await detail(liked.id)).tracks.map(t => t.id)).toEqual([one])
    expect(body(await get('/me/likes/mix'), MixPage).items.map(m => m.id).sort()).toEqual([...ids].sort())
    const all = body(await get('/library/items'), LibraryItemPage)
    expect(all.items.flatMap(item => item.kind === 'mix' ? item.mix.id : []).sort()).toEqual([...ids].sort())
    await heart(`track/${one}`, 'DELETE')
    expect(await detail(liked.id)).toMatchObject({ liked: true, tracks: [] })
    await heart(`mix/${liked.id}`, 'DELETE')
    expect(await open('liked')).toMatchObject({ id: liked.id, liked: false })
    expect(body(await get('/me/likes/mix'), MixPage).items.map(m => m.id)).not.toContain(liked.id)
  })

  it('lists the discography in sections, with the first releases of each and counts', async () => {
    const artist = await createArtist({ name: 'Weezy' })
    await createAlbum({ artist, title: 'Tha Carter', year: 2004, owned: true })
    const mixtape = await createAlbum({ artist, title: 'Dedication 2', year: 2006 })
    await db.update(albums).set({ secondaryTypes: ['Mixtape/Street'] }).where(eq(albums.id, mixtape.albumId))
    // One soundtrack beside two albums is one of the albums (Help!).
    await createAlbum({ artist, title: 'Rebirth', year: 2010 })
    await createAlbum({ artist, title: 'Help!', year: 1965, type: 'soundtrack' })
    // A soundtrack shared with another artist is a soundtrack, however many albums the artist has.
    const shared = await createAlbum({ artist, title: 'Shared Score', year: 1994, type: 'soundtrack' })
    await db.insert(albumArtists).values({ albumId: shared.albumId, position: 1, artistId: (await createArtist({ name: 'Composer' })).id, creditedName: 'Composer' })
    for (let index = 0; index < ARTIST_SECTION_PREVIEW + 3; index++) await createAlbum({ artist, title: `Single ${index}`, year: 2000 + index, type: 'single' })
    // Featured on a track of someone else's album, with no credit on the album itself.
    const feature = await createAlbum({ title: 'Miami', year: 2023 })
    await db.insert(recordingArtists).values({ recordingId: feature.tracks[0]!.recordingId, position: 1, artistId: artist.id, creditedName: 'Weezy' })

    const detail = body(await get(`/artists/${artist.id}`), ArtistDetail)
    expect(detail.sections.map((section) => [section.key, section.title, section.total, section.items.length])).toEqual([
      ['album', 'Albums', 3, 3], ['mixtape', 'Mixtapes', 1, 1], ['single', 'Singles', ARTIST_SECTION_PREVIEW + 3, ARTIST_SECTION_PREVIEW],
      ['soundtrack', 'Soundtracks', 1, 1], ['appears_on', 'Appears on', 1, 1],
    ])
    expect(detail.sections[0]!.items.map((album) => album.title)).toEqual(['Rebirth', 'Tha Carter', 'Help!'])
    expect(detail.sections[2]!.items[0]!.title).toBe(`Single ${ARTIST_SECTION_PREVIEW + 2}`)
    expect(detail).toMatchObject({ releaseCount: ARTIST_SECTION_PREVIEW + 3 + 5, ownedReleaseCount: 1 })
    expect(releases(detail, 'appears_on').map((album) => album.title)).toEqual(['Miami'])

    // "See all" pages the rest of a section, in the page's order, and stops.
    const first = body(await get(`/artists/${artist.id}/releases?section=single&limit=10`), AlbumPage)
    expect(first.items.map((album) => album.title)).toEqual(Array.from({ length: 10 }, (_, index) => `Single ${ARTIST_SECTION_PREVIEW + 2 - index}`))
    // A release added meanwhile does not repeat or skip one.
    await createAlbum({ artist, title: 'Single new', year: 2030, type: 'single' })
    const rest = body(await get(`/artists/${artist.id}/releases?section=single&limit=10&cursor=${first.nextCursor}`), AlbumPage)
    expect(rest.items.map((album) => album.title)).toEqual(Array.from({ length: 5 }, (_, index) => `Single ${4 - index}`))
    expect(rest.nextCursor).toBeNull()
    expect(errorCode(await get(`/artists/${artist.id}/releases?section=album&cursor=${first.nextCursor}`), 400)).toBe('invalid_cursor')
    expect(errorCode(await get(`/artists/${artist.id}/releases?section=nope`), 400)).toBe('invalid_request')
  })

  it('lists the stored top tracks in their order, each song once', async () => {
    const artist = await createArtist({ name: 'Creep Band' })
    const album = await createAlbum({ artist, title: 'Pablo Honey', tracks: [{ title: 'You' }, { title: 'Creep' }, { title: 'Creep' }, { title: 'Lurgee' }] })
    const [you, creep, creepAgain, lurgee] = album.tracks
    // Plays here and a popularity from search no longer outrank the artist's hits.
    for (let index = 0; index < 5; index++) await createPlay({ userId: user.id, recordingId: lurgee!.recordingId })
    await db.update(recordings).set({ popularity: 1 }).where(eq(recordings.id, you!.recordingId))
    await db.insert(artistTopTracks).values([creep, creepAgain, you].map((track, position) => ({ artistId: artist.id, position, recordingId: track!.recordingId, source: 'deezer' })))
    const detail = body(await get(`/artists/${artist.id}`), ArtistDetail)
    expect(detail.topTracks.map((track) => track.id)).toEqual([creep!.recordingId, you!.recordingId])
  })

  it('gives Various Artists no top tracks or similar artists', async () => {
    const various = await createArtist({ name: 'Various Artists', mbid: '89ad4ac3-39f7-470e-963a-56509c546377' })
    const compilation = await createAlbum({ artist: various, title: 'Now 1', owned: true })
    await db.insert(artistTopTracks).values({ artistId: various.id, position: 0, recordingId: compilation.tracks[0]!.recordingId, source: 'listenbrainz' })
    const detail = body(await get(`/artists/${various.id}`), ArtistDetail)
    expect(detail).toMatchObject({ topTracks: [], similar: [] })
    expect(detail.sections!.map((section) => section.key)).toEqual(['album'])
  })

  it('shows a placeholder artist without a picture from the web, bio, genres or disambiguation', async () => {
    // [anonymous]: Various Artists is taken by the test above.
    const various = await createArtist({ name: '[anonymous]', mbid: 'f731ccc4-e22a-43af-a747-64213329e088' })
    // As older enrichment stored them: a store's stock photo and MusicBrainz's note to its editors.
    const photo = await createAsset('#abcdef')
    await db.update(assets).set({ source: 'https://cdn-images.dzcdn.net/images/artist/various/1000x1000.jpg' }).where(eq(assets.id, photo.id))
    await db.update(artists).set({
      imageAssetId: photo.id, disambiguation: 'add compilations to this artist', bio: 'A compilation album comprises tracks…',
      bioUrl: 'https://en.wikipedia.org/wiki/Compilation_album', genres: ['pop rock'],
    }).where(eq(artists.id, various.id))
    await createAlbum({ artist: various, title: 'Now 1', owned: true })
    const detail = body(await get(`/artists/${various.id}`), ArtistDetail)
    expect(detail).toMatchObject({ image: null, disambiguation: null, bio: null, bioUrl: null, genres: [] })

    // A picture from the user's folders is theirs to show; another artist's picture from the web shows.
    const local = await createAsset('#123456')
    await db.update(artists).set({ imageAssetId: local.id }).where(eq(artists.id, various.id))
    expect(body(await get(`/artists/${various.id}`), ArtistDetail).image?.color).toBe('#123456')
    const real = await createArtist({ name: 'Real Band', mbid: crypto.randomUUID() })
    await db.update(artists).set({ imageAssetId: photo.id }).where(eq(artists.id, real.id))
    expect(body(await get(`/artists/${real.id}`), ArtistDetail).image?.color).toBe('#abcdef')
  })

  it('orders a discography by year when an album has no release date', async () => {
    const artist = await createArtist()
    await createAlbum({ artist, title: 'Dated', year: 2001 })
    const undated = await createAlbum({ artist, title: 'Undated', year: 2020 })
    const unknown = await createAlbum({ artist, title: 'Unknown' })
    await db.update(albums).set({ releaseDate: null }).where(eq(albums.id, undated.albumId))
    await db.update(albums).set({ releaseDate: null, year: null }).where(eq(albums.id, unknown.albumId))
    const detail = body(await get(`/artists/${artist.id}`), ArtistDetail)
    expect(releases(detail, 'album').map((album) => album.title)).toEqual(['Undated', 'Dated', 'Unknown'])
  })

  it('lists an album the artist leads without credit rows', async () => {
    const artist = await createArtist()
    const album = await createAlbum({ artist, title: 'Bare' })
    await db.delete(albumArtists).where(eq(albumArtists.albumId, album.albumId))
    const detail = body(await get(`/artists/${artist.id}`), ArtistDetail)
    expect(releases(detail, 'album').map((one) => [one.id, one.artists])).toEqual([[album.albumId, [{ id: artist.id, name: artist.name }]]])
  })

  it('returns a track in an album context, and its lyrics', async () => {
    const album = await createAlbum({ owned: true })
    const other = await createAlbum({ tracks: [{ title: 'Elsewhere' }] })
    const recordingId = album.tracks[1]!.recordingId
    expect(body(await get(`/tracks/${recordingId}`), TrackSummary)).toMatchObject({ album: { id: album.albumId }, position: 2 })
    expect(body(await get(`/tracks/${recordingId}?albumId=${other.albumId}`), TrackSummary)).toMatchObject({ album: { id: other.albumId }, position: null })

    expect(errorCode(await get(`/tracks/${recordingId}/lyrics`), 404)).toBe('lyrics_not_found')
    await db.insert(lyrics).values({ recordingId, source: 'none' })
    expect(errorCode(await get(`/tracks/${recordingId}/lyrics`), 404)).toBe('lyrics_not_found')
    await db.update(lyrics).set({ synced: '[00:01.00] hi', plain: 'hi', source: 'lrclib' }).where(eq(lyrics.recordingId, recordingId))
    expect(body(await get(`/tracks/${recordingId}/lyrics`), Lyrics)).toEqual({
      trackId: recordingId, synced: '[00:01.00] hi', plain: 'hi', instrumental: false, source: 'lrclib', lines: [{ startMs: 1000, text: 'hi' }],
    })
    // Word stamps stay out of `synced`, for clients that read only lines, and come as each word's time in `lines`.
    await db.update(lyrics).set({ synced: '[00:01.00]<00:01.00>hi <00:01.40>there<00:02.00>', plain: 'hi there', source: 'sidecar' }).where(eq(lyrics.recordingId, recordingId))
    expect(body(await get(`/tracks/${recordingId}/lyrics`), Lyrics)).toMatchObject({
      synced: '[00:01.00]hi there',
      lines: [{ startMs: 1000, text: 'hi there', words: [{ startMs: 1000, endMs: 1400, text: 'hi ' }, { startMs: 1400, endMs: 2000, text: 'there' }] }],
    })
  })

  it('hydrates track summaries in request order, dropping unknown ids', async () => {
    const album = await createAlbum({ owned: true })
    const [a, b] = album.tracks
    const response = await app.inject({
      method: 'POST', url: '/api/v1/tracks/summaries', headers: user.headers,
      payload: { tracks: [{ id: b!.recordingId }, { id: newId() }, { id: a!.recordingId, albumId: album.albumId }, { id: b!.recordingId, albumId: null }] },
    })
    const result = body(response, TrackSummariesResponse)
    expect(result.tracks.map((track) => track.id)).toEqual([b!.recordingId, a!.recordingId, b!.recordingId])
    expect(result.requestedIds).toEqual([b!.recordingId, a!.recordingId, b!.recordingId])

    // A merged id is answered with the row it was merged into, and says which id it stands for.
    const loser = await createAlbum({ tracks: [{ title: 'Merged Away' }] })
    const merged = loser.tracks[0]!.recordingId
    await db.update(recordings).set({ mergedIntoId: a!.recordingId }).where(eq(recordings.id, merged))
    const redirected = body(await app.inject({
      method: 'POST', url: '/api/v1/tracks/summaries', headers: user.headers, payload: { tracks: [{ id: newId() }, { id: merged }] },
    }), TrackSummariesResponse)
    expect(redirected.tracks.map((track) => track.id)).toEqual([a!.recordingId])
    expect(redirected.requestedIds).toEqual([merged])

    const tooMany = Array.from({ length: 501 }, () => ({ id: a!.recordingId }))
    const rejected = await app.inject({ method: 'POST', url: '/api/v1/tracks/summaries', headers: user.headers, payload: { tracks: tooMany } })
    expect(errorCode(rejected, 400)).toBe('invalid_request')
  })

  it('builds home from sections with content, with stable ids', async () => {
    const fresh = await signIn()
    const homeOf = async () => body(await app.inject({ url: '/api/v1/home', headers: fresh.headers }), HomeResponse).sections

    // Only the server's music has content for a new user.
    expect((await homeOf()).map((section) => section.id)).toEqual(['recently-added'])

    const played = await createAlbum({ owned: true, title: 'Played' })
    const liked = await createAlbum({ title: 'Liked' })
    const wanted = await createAlbum({ title: 'Wanted' })
    const skipped = await createAlbum({ title: 'Skipped' })
    await recordCollectionPlay(fresh.id, { type: 'album', id: played.albumId, title: 'Played' }, Date.now() - 10 * 60_000)
    await createPlay({ userId: fresh.id, recordingId: played.tracks[0]!.recordingId, albumId: played.albumId, minutesAgo: 10 })
    await createPlay({ userId: fresh.id, recordingId: played.tracks[1]!.recordingId, albumId: played.albumId, minutesAgo: 5 })
    await createPlay({ userId: fresh.id, recordingId: played.tracks[1]!.recordingId, albumId: played.albumId, minutesAgo: 1 })
    await createPlay({ userId: fresh.id, recordingId: played.tracks[2]!.recordingId, minutesAgo: 60 * 24 * 100 })
    for (let index = 0; index < 3; index++) {
      await createPlay({ userId: fresh.id, recordingId: played.tracks[2]!.recordingId, albumId: played.albumId, completed: false })
    }
    await db.insert(plays).values({
      id: newId(), userId: fresh.id, recordingId: skipped.tracks[0]!.recordingId, albumId: skipped.albumId, msPlayed: 2000, skipped: true,
    })
    await db.insert(likes).values({ userId: fresh.id, entityType: 'album', entityId: liked.albumId })
    await db.insert(wants).values({ userId: fresh.id, entityType: 'album', entityId: wanted.albumId })
    // A want for something already owned is fulfilled and leaves the rail.
    await db.insert(wants).values({ userId: fresh.id, entityType: 'album', entityId: played.albumId })
    const playlistId = newId()
    await db.insert(playlists).values({ id: playlistId, ownerId: fresh.id, name: 'Mine' })
    await db.insert(playlistItems).values({ id: newId(), playlistId, position: 0, recordingId: played.tracks[0]!.recordingId, albumId: played.albumId })
    // Someone else's public playlist is not "yours".
    await db.insert(playlists).values({ id: newId(), ownerId: user.id, name: 'Theirs', isPublic: true })

    // The wantlist is off by default: Home leaves it out and does not refresh wants.
    expect((await homeOf()).map((section) => section.id)).toEqual(['jump-back-in', 'most-played', 'playlists', 'recently-added'])
    const ownedWant = async () => (await db.select({ fulfilledAt: wants.fulfilledAt }).from(wants)
      .where(and(eq(wants.userId, fresh.id), eq(wants.entityId, played.albumId))))[0]!.fulfilledAt
    expect(await ownedWant()).toBeNull()
    await updateServerSettings({ wantlistEnabled: true })

    const sections = await homeOf()
    expect(sections.map((section) => section.id)).toEqual(['jump-back-in', 'most-played', 'playlists', 'recently-added', 'wantlist'])
    const byId = Object.fromEntries(sections.map((section) => [section.id, section]))
    expect(byId['recently-added']).toMatchObject({ kind: 'albums', title: 'New on this server' })
    // Recently added is the server's music: an album with files, not a hearted one without.
    const added = byId['recently-added']!.kind === 'albums' ? byId['recently-added']!.albums.map((album) => album.id) : []
    expect(added).toContain(played.albumId)
    expect(added).not.toContain(liked.albumId)
    expect(byId['jump-back-in']).toMatchObject({ kind: 'items', items: [{ kind: 'album', album: { id: played.albumId } }] })
    // The third track has only incomplete plays in the 90-day window.
    expect(byId['most-played']).toMatchObject({ kind: 'tracks', tracks: [{ id: played.tracks[1]!.recordingId }, { id: played.tracks[0]!.recordingId }] })
    expect(byId.playlists).toMatchObject({ kind: 'playlists', title: 'Your playlists', playlists: [{ name: 'Mine', trackCount: 1 }] })
    expect(byId.wantlist).toMatchObject({ kind: 'albums', albums: [{ id: wanted.albumId }] })
    await expect.poll(ownedWant).not.toBeNull()
  })

  it('loads viewer flags in one users query on albumDetail and home', async () => {
    const restricted = await signIn({ settings: { allowExplicit: false, libraryIncludesServerMusic: true } })
    const artist = await createArtist({ name: 'Single Query Artist' })
    const explicit = await createAlbum({
      artist,
      title: 'Explicit Record',
      owned: true,
      tracks: [{ title: 'Rough Track', explicit: true }, { title: 'Mild Track', explicit: false }],
    })
    const clean = await createAlbum({
      artist,
      title: 'Explicit Record (Clean)',
      owned: true,
      tracks: [{ title: 'Rough Track (Clean)', explicit: false }],
    })

    const dialect = new PgDialect()
    const usersQueriesOf = (calls: readonly unknown[][]) => calls
      .flatMap(([query]) => (query && typeof query === 'object' && 'getSQL' in query
        ? [dialect.sqlToQuery((query as { getSQL: () => Parameters<PgDialect['sqlToQuery']>[0] }).getSQL()).sql]
        : []))
      .filter((text) => /\bfrom users\b/i.test(text))

    const execute = vi.spyOn(getDb(), 'execute')
    try {
      const page = await albumDetail(restricted.id, explicit.albumId)
      expect(page.discs[0]!.tracks[0]!.id).toBe(clean.tracks[0]!.recordingId)
      // Viewer flags (mayAcquire, allowsExplicit, libraryIncludesServerMusic) come from a single users query,
      // reused by cleanTrackList and album extra without extra users lookups.
      const albumUsersQueries = usersQueriesOf(execute.mock.calls)
        .filter((text) => !text.includes('exists (select 1 from users opted'))
      expect(albumUsersQueries).toHaveLength(1)

      execute.mockClear()
      await home(restricted.id)
      const homeUsersQueries = usersQueriesOf(execute.mock.calls)
        .filter((text) => !text.includes('exists (select 1 from users opted'))
      expect(homeUsersQueries).toHaveLength(1)
    } finally {
      execute.mockRestore()
    }
  })

  it('bounds moreBy discography reads for prolific artists while preserving order, editions, and live versions', async () => {
    const artist = await createArtist({ name: 'Prolific Artist', mbid: newId() })
    const target = await createAlbum({ artist, title: 'Anchor LP', year: 2024, mbid: newId() })
    const liveVersion = await createAlbum({ artist, title: 'Anchor LP (Live)', type: 'live', year: 2025, mbid: newId() })
    const albumsList: { id: string; title: string }[] = []
    for (let i = 0; i < 15; i++) {
      const created = await createAlbum({ artist, title: `Studio ${String(i).padStart(2, '0')}`, year: 2008 + i, mbid: newId() })
      albumsList.push({ id: created.albumId, title: `Studio ${String(i).padStart(2, '0')}` })
    }
    // Edition row of an older album: must dedupe with its parent release group rather than showing up as an extra album.
    const deluxe = await createAlbum({ artist, title: 'Studio 00 (Super Deluxe)', year: 2026 })
    await db.update(albums).set({ editionOfId: albumsList[0]!.id, mbid: null }).where(eq(albums.id, deluxe.albumId))
    // 60 singles — past the per-bucket preview cap, and below studio albums in kindOrder.
    for (let i = 0; i < 60; i++) {
      await createAlbum({ artist, title: `Prolific Single ${i}`, type: 'single', year: 1965 + i, mbid: newId() })
    }

    const execute = vi.spyOn(getDb(), 'execute')
    try {
      const page = body(await get(`/albums/${target.albumId}`), AlbumDetail)
      expect(page.versions.map((v) => v.id)).toEqual([liveVersion.albumId])
      expect(page.moreBy?.artist).toEqual({ id: artist.id, name: 'Prolific Artist' })
      // The artist's `album` preview holds 12 items including `Anchor LP` (2024), so excluding
      // `Anchor LP` leaves 11 studio albums (`Studio 14`..`Studio 04`) followed by the newest single;
      // the 2026 deluxe edition row of `Studio 00` dedupes with its parent instead of taking a slot.
      expect(page.moreBy?.albums.map((a) => a.title)).toEqual([
        ...Array.from({ length: 11 }, (_, idx) => `Studio ${String(14 - idx).padStart(2, '0')}`),
        'Prolific Single 59',
      ])
      // Verify the SQL query applies the per-bucket cap (`row_number() over`) instead of scanning unboundedly with correlated ownership subqueries.
      const dialect = new PgDialect()
      const ledQuery = execute.mock.calls
        .flatMap(([query]) => (query && typeof query === 'object' && 'getSQL' in query
          ? [dialect.sqlToQuery((query as { getSQL: () => Parameters<PgDialect['sqlToQuery']>[0] }).getSQL()).sql]
          : []))
        .find((text) => text.includes('with led_albums as'))
      expect(ledQuery).toBeDefined()
      expect(ledQuery).toContain('row_number() over')
      expect(ledQuery).not.toContain('from media_files')
    } finally {
      execute.mockRestore()
    }
  })
})

describe('standingRows', () => {
  const row = (id: string, title: string, type: string, extra: Partial<Parameters<typeof standingRows>[0][number]> = {}) => ({
    id, title, type, typeGuessed: false, secondaryTypes: [] as string[], hasMbid: true, detailLevel: 1, year: 2025, hasArtwork: true, owned: false, led: true, soleCredit: true, ...extra,
  })

  it('lists each release once, in the given order', () => {
    const rows = [
      row('a', 'Sports car', 'single'),
      // A stub made from the song's album reference, not merged yet.
      row('b', 'Sports car', 'album', { typeGuessed: true, hasMbid: false, year: null }),
      row('c', 'Sports car (remixes)', 'ep'),
      // MusicBrainz has two "Violence" singles; the owned one stands for both.
      row('d', 'Violence', 'single', { year: 2019 }),
      row('e', 'Violence', 'single', { year: 2019, owned: true }),
      // An album and its title-track single are two releases.
      row('f', 'Miss Anthropocene', 'album', { year: 2020 }),
      row('g', 'Miss Anthropocene (Deluxe Edition)', 'album', { hasMbid: false, year: null }),
      row('h', 'Miss Anthropocene', 'single', { year: 2019 }),
      // Someone else's release credits the artist: listed apart, so it stays.
      row('i', 'Sports car', 'single', { led: false }),
    ]
    expect(standingRows(rows).map((one) => one.id)).toEqual(['a', 'c', 'e', 'f', 'h', 'i'])
  })

  it('lists an edition row once with its release group', () => {
    const group = row('g', 'SOS', 'album', { year: 2022 })
    const lana = row('l', 'SOS Deluxe: LANA', 'album', { hasMbid: false, year: 2022, releaseTitle: 'SOS' })
    expect(standingRows([lana, group]).map((one) => one.id)).toEqual(['g'])
  })

  it('leaves out a popular song’s album MusicBrainz does not list for an artist it knows', () => {
    const cyberpunk = row('a', 'Cyberpunk 2077: Radio, Vol. 2 (Original Soundtrack)', 'album', { typeGuessed: true, hasMbid: false, year: null })
    const visions = row('b', 'Visions', 'album', { year: 2012 })
    expect(standingRows([cyberpunk, visions], { fromMusicBrainz: true }).map((one) => one.id)).toEqual(['b'])
    // An artist only Deezer knows has no other discography.
    expect(standingRows([cyberpunk, visions]).map((one) => one.id)).toEqual(['a', 'b'])
  })

  it('folds un-anchored stubs across compatible type families and appears_on anchors, while keeping distinct MB groups apart', () => {
    const rows = [
      // Deezer typed an EP as a single (or soundtrack as an album): the MB anchor stands for both.
      row('s-mb', 'Shadowlands', 'single', { year: 2021 }),
      row('s-dz', 'Shadowlands', 'ep', { hasMbid: false, year: 2021 }),
      row('i-mb', 'Inception', 'soundtrack', { year: 2010 }),
      row('i-dz', 'Inception (Deluxe Edition)', 'album', { hasMbid: false, year: 2010 }),
      // Two anchored MB groups in the same family stay apart.
      row('u-lp', 'Unplugged', 'album', { year: 1994 }),
      row('u-live', 'Unplugged', 'live', { year: 1994 }),
      // Years far apart stay apart even for a stub.
      row('y-mb', 'Anthology', 'compilation', { year: 2001 }),
      row('y-dz', 'Anthology', 'album', { hasMbid: false, year: 2016 }),
      // Different families (album vs single) stay apart.
      row('b-mb', 'Bottomless Pit', 'album', { year: 2016 }),
      row('b-dz', 'Bottomless Pit', 'single', { hasMbid: false, year: 2016 }),
      // Feature Deezer listed as led (`led: true`, no MBID) beside MusicBrainz's Appears on (`led: false`).
      row('f-mb', 'Talk Ya Shit', 'single', { year: 2024, led: false }),
      row('f-dz', 'Talk Ya Shit', 'single', { hasMbid: false, year: 2024, led: true }),
    ]
    expect(standingRows(rows, { fromMusicBrainz: true }).map((one) => one.id)).toEqual([
      's-mb', 'i-mb', 'u-lp', 'u-live', 'y-mb', 'y-dz', 'b-mb', 'b-dz', 'f-mb',
    ])
    // Without MusicBrainz, the led stub is not suppressed by an appears_on row.
    expect(standingRows([rows[10]!, rows[11]!], { fromMusicBrainz: false }).map((one) => one.id)).toEqual(['f-mb', 'f-dz'])
  })
})

describe('sectionOf', () => {
  const row = (id: string, type: string, extra: Partial<Parameters<typeof sectionOf>[0][number]> = {}) => ({
    id, title: id, type, typeGuessed: false, secondaryTypes: [] as string[], hasMbid: true, detailLevel: 1, year: 2000, hasArtwork: true, owned: false, led: true, soleCredit: true, ...extra,
  })
  const sections = (rows: ReturnType<typeof row>[], options?: { placeholder?: boolean }) => {
    const section = sectionOf(rows, options)
    return Object.fromEntries(rows.map((one) => [one.id, section(one)]))
  }

  it('lists the studio soundtracks of a band with more albums among its albums', () => {
    expect(sections([
      row('Please Please Me', 'album'),
      row('Rubber Soul', 'album'),
      row('Revolver', 'album'),
      row('Abbey Road', 'album'),
      row('Help!', 'soundtrack', { secondaryTypes: ['Soundtrack'] }),
      row('Yellow Submarine', 'soundtrack', { secondaryTypes: ['Soundtrack'] }),
      row('A Hard Day’s Night', 'soundtrack', { secondaryTypes: ['Soundtrack'] }),
      // Compilations and remixes of film music are not studio albums.
      row('Yellow Submarine Songtrack', 'soundtrack', { secondaryTypes: ['Compilation', 'Soundtrack'] }),
      row('Love', 'soundtrack', { secondaryTypes: ['Soundtrack', 'Remix'] }),
      // A single or EP from a film is typed one (musicbrainz.albumType).
      row('Extracts From the Film', 'ep', { secondaryTypes: ['Compilation', 'Soundtrack'] }),
    ])).toEqual({
      'Please Please Me': 'album', 'Rubber Soul': 'album', 'Revolver': 'album', 'Abbey Road': 'album',
      'Help!': 'album', 'Yellow Submarine': 'album', 'A Hard Day’s Night': 'album',
      'Yellow Submarine Songtrack': 'soundtrack', 'Love': 'soundtrack', 'Extracts From the Film': 'ep',
    })
  })

  it('keeps Various Artists’ soundtracks under Soundtracks, however many compilations it has', () => {
    // Its releases credit it alone only because MusicBrainz has no one to name.
    const page = [
      row('Now 100', 'album'), row('Pure Disco', 'album'), row('Rock Ballads', 'album'),
      row('Grand Theft Auto VI', 'soundtrack', { secondaryTypes: ['Soundtrack'] }),
      row('Cyberpunk 2077', 'soundtrack', { secondaryTypes: ['Soundtrack'] }),
    ]
    expect(sections(page, { placeholder: true })).toMatchObject({ 'Grand Theft Auto VI': 'soundtrack', 'Cyberpunk 2077': 'soundtrack', 'Now 100': 'album' })
    // The same rows for a real artist credited alone would be studio albums.
    expect(sections(page)['Cyberpunk 2077']).toBe('album')
  })

  it('keeps a film composer’s scores and soundtracks shared with others under Soundtracks', () => {
    // Mostly scores: they are the composer's soundtracks, not albums.
    expect(sections([
      row('The Wings of a Film', 'album'),
      row('Rain Man', 'soundtrack', { secondaryTypes: ['Soundtrack'] }),
      row('Gladiator', 'soundtrack', { secondaryTypes: ['Soundtrack'] }),
      row('The Dark Knight', 'soundtrack', { secondaryTypes: ['Soundtrack'], soleCredit: false }),
      // A various-artists soundtrack the composer is on: someone else's release.
      row('Top Gun', 'soundtrack', { secondaryTypes: ['Soundtrack'], led: false, soleCredit: false }),
    ])).toEqual({ 'The Wings of a Film': 'album', 'Rain Man': 'soundtrack', 'Gladiator': 'soundtrack', 'The Dark Knight': 'soundtrack', 'Top Gun': 'appears_on' })
    // A singer with many albums: a film's soundtrack credited with others stays a soundtrack.
    expect(sections([
      row('Honky Château', 'album'),
      row('Goodbye Yellow Brick Road', 'album'),
      row('The Lion King', 'soundtrack', { secondaryTypes: ['Soundtrack'], soleCredit: false }),
    ])['The Lion King']).toBe('soundtrack')
  })
})
