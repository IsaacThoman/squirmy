import { mergeSearch } from '@squirmy/client-core'
import { AlbumDetail, AlbumPage, SearchResponse } from '@squirmy/contracts'
import { and, eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { resetConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { albumArtists, albums, artists, assets, externalIds, recordingArtists, recordings, releases } from '../../database/schema.js'
import { clearReadCache } from '../../lib/read-cache.js'
import { newId } from '../../lib/ids.js'
import { creditKey, matchKey } from '../../lib/text.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, completedSearch, errorCode, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { useHttpFixtures } from '../../test/http.js'
import { albumSummaries } from '../catalog/summaries.js'
import { materialize } from './materialize.js'
import { deezerProvider, musicBrainzProvider, searchCatalog, type ProviderAlbum, type ProviderResults } from './providers.js'

const radioheadMbid = 'a74b1b7f-71a5-4011-9441-d0b5e4122711'
const okComputerGroup = 'b1392450-e666-3926-a536-22c65f834433'

async function counts() {
  type Counts = Record<'artists' | 'albums' | 'recordings' | 'externalIds' | 'albumArtists' | 'recordingArtists', number>
  const [row] = await db.execute<Counts>(sql`
    select (select count(*) from artists)::int as artists, (select count(*) from albums)::int as albums,
      (select count(*) from recordings)::int as recordings, (select count(*) from external_ids)::int as "externalIds",
      (select count(*) from album_artists)::int as "albumArtists", (select count(*) from recording_artists)::int as "recordingArtists"`)
  return row!
}

async function externalIdOf(type: 'artist' | 'album' | 'recording', entityId: string) {
  return db.select({ provider: externalIds.provider, externalId: externalIds.externalId }).from(externalIds)
    .where(and(eq(externalIds.entityType, type), eq(externalIds.entityId, entityId)))
}

/** A Deezer-shaped album for results built by hand. */
function album(id: string, title: string, artist: { id: string; name: string }, extra: Partial<ProviderAlbum> = {}): ProviderAlbum {
  return {
    id, mbid: null, title, artistCredit: artist.name, artists: [{ id: artist.id, mbid: null, name: artist.name, joinPhrase: '' }],
    type: 'album', year: null, releaseDate: null, artworkUrl: null, ...extra,
  }
}

describe('GET /search catalog results', () => {
  useTestDatabase()
  const http = useHttpFixtures('deezer', 'musicbrainz')
  let app: FastifyInstance
  let user: Awaited<ReturnType<typeof signIn>>
  let owned: Awaited<ReturnType<typeof createAlbum>>

  const ask = (q: string, limit: number, extra = '') =>
    app.inject({ url: `/api/v1/search?q=${encodeURIComponent(q)}&limit=${limit}${extra}`, headers: user.headers })
  const answer = async (...args: Parameters<typeof ask>) => body(await ask(...args), SearchResponse)
  const completed = (...args: Parameters<typeof ask>) => completedSearch(() => ask(...args))
  const search = async (q: string, limit: number) => (await completed(q, limit)).catalog!
  /** Every row a provider's answer was stored as, including those the route leaves out because the library shows them. */
  const stored = async (q: string, limit: number) => {
    const { provider, results } = await searchCatalog(q, limit)
    return materialize(provider!.idSource, results)
  }

  beforeAll(async () => {
    app = await buildApp()
    user = await signIn({ settings: { libraryIncludesServerMusic: true } })
    // The user's copy of OK Computer, tagged without any ids.
    owned = await createAlbum({
      title: 'OK Computer', artist: await createArtist({ name: 'Radiohead' }), year: 1997, owned: true,
      tracks: [{ title: 'Airbag', durationMs: 284_000 }, { title: 'Lucky', durationMs: 259_000 }],
    })
  })
  afterEach(() => updateServerSettings({ deezerEnabled: true, musicBrainzEnabled: true }))
  afterAll(async () => {
    await app.close()
  })

  it('refreshes a changed discography and leaves unrelated cached reads in place', async () => {
    const other = await signIn()
    const unrelated = await createAlbum({ title: 'Unrelated cached album' })
    const get = (url: string, as = user) => app.inject({ url: `/api/v1${url}`, headers: as.headers })
    const unrelatedUrl = `/albums/${unrelated.albumId}`
    const releasesUrl = `/artists/${owned.artist.id}/releases?section=album`
    process.env.SQUIRMY_READ_CACHE_MB = '16'
    resetConfig()
    try {
      expect(body(await get(unrelatedUrl, other), AlbumDetail).title).toBe(unrelated.title)
      const before = body(await get(releasesUrl), AlbumPage).items
      await db.update(albums).set({ title: 'Changed without invalidation' }).where(eq(albums.id, unrelated.albumId))
      expect((await search('Radiohead OK Computer', 5)).provider).toBe('deezer')
      expect(body(await get(unrelatedUrl, other), AlbumDetail).title).toBe(unrelated.title)
      expect(body(await get(releasesUrl), AlbumPage).items.length).toBeGreaterThan(before.length)
    } finally {
      delete process.env.SQUIRMY_READ_CACHE_MB
      resetConfig()
      clearReadCache()
    }
  })

  it('stores Deezer results as stubs, matched to owned music', async () => {
    const ids = await stored('Radiohead OK Computer', 5)
    expect(ids.artists).toEqual([])
    expect(ids.albums).toHaveLength(5)
    expect(ids.albums[0]).toBe(owned.albumId)
    expect(ids.tracks).toHaveLength(5)
    expect(ids.tracks.slice(0, 2)).toEqual([owned.tracks[1]!.recordingId, owned.tracks[0]!.recordingId])

    // The owned rows gained their Deezer ids and a cover, and nothing else changed.
    expect(await externalIdOf('album', owned.albumId)).toEqual([{ provider: 'deezer', externalId: '14879699' }])
    expect(await externalIdOf('artist', owned.artist.id)).toEqual([{ provider: 'deezer', externalId: '399' }])
    expect(await externalIdOf('recording', owned.tracks[1]!.recordingId)).toEqual([{ provider: 'deezer', externalId: '138539991' }])
    const [ownedAlbum] = await db.select().from(albums).where(eq(albums.id, owned.albumId))
    expect(ownedAlbum).toMatchObject({ title: 'OK Computer', detailLevel: 2, year: 1997 })
    const [cover] = await db.select().from(assets).where(eq(assets.id, ownedAlbum!.artworkAssetId!))
    expect(cover).toMatchObject({ status: 'remote', kind: 'cover', remoteUrl: expect.stringMatching(/^https:\/\/cdn-images\.dzcdn\.net\/images\/cover\/.+1000x1000/) })
  })

  it('leaves out what the library answer for the same query already shows', async () => {
    const { library, catalog } = await completed('Radiohead OK Computer', 5)
    const results = catalog!
    expect(results.provider).toBe('deezer')
    expect(results.albums.map((one) => [one.title, one.availability])).toEqual([
      ['OK Computer OKNOTOK 1997 2017', 'none'],
      ["MF Computer (Radiohead's OK Computer Reimagined)", 'none'],
      ['Strung Out On OK Computer: VSQ Performs Radiohead', 'none'],
      ['MCP Performs Radiohead: OK Computer (Instrumental Version)', 'none'],
    ])
    // Only what the library answer lists goes: it has the album but not these two songs,
    // so they stay, as owned. Tracks of the album the user does not have point at it too.
    expect(library.albums.map((one) => one.id)).toEqual([owned.albumId])
    expect(library.tracks).toEqual([])
    expect(results.tracks.map((one) => [one.title, one.availability, one.album?.id])).toEqual([
      ['Lucky', 'server', owned.albumId],
      ['Airbag', 'server', owned.albumId],
      ['Electioneering', 'none', owned.albumId],
      ['The Tourist', 'none', owned.albumId],
      ['Fitter Happier', 'none', owned.albumId],
    ])
    expect(results.top).toEqual({ type: 'album', id: results.albums[0]!.id, score: 1 })
    // Both hints are scored alike, so the merged list leads with the user's exact match
    // rather than the catalog's prefix one.
    expect(library.top).toEqual({ type: 'album', id: owned.albumId, score: 3 })
    expect(mergeSearch(library, results, { role: 'member', canAcquire: false }).top).toMatchObject({ type: 'album', album: { id: owned.albumId } })
  })

  it('ranks the library answer\'s page with its own results, on one scale', async () => {
    const { library, catalog } = await completed('Radiohead OK Computer', 5)
    const results = catalog!
    const ranked = results.ranked!
    // The user's own album, named by artist and title, leads both lists.
    expect(ranked[0]).toMatchObject({ type: 'album', id: owned.albumId })
    expect(library.ranked![0]).toMatchObject({ type: 'album', id: owned.albumId })
    const named = new Set([...results.albums, ...results.tracks, ...library.albums, ...library.tracks].map((item) => item.id))
    expect(ranked.every((item) => named.has(item.id))).toBe(true)
    // What the provider found for the user's own album is ranked by the catalog answer, but listed by the library's.
    expect(results.albums.some((album) => album.id === owned.albumId)).toBe(false)
    expect(mergeSearch(library, results, { role: 'member', canAcquire: false }).items[0]).toMatchObject({ type: 'album', album: { id: owned.albumId } })
  })

  it('writes stubs with the whole contract', async () => {
    const results = await search('Radiohead OK Computer', 5)
    const [stub] = await db.select().from(albums).where(eq(albums.id, results.albums[0]!.id))
    expect(stub).toMatchObject({
      title: 'OK Computer OKNOTOK 1997 2017', artistCredit: 'Radiohead', primaryArtistId: owned.artist.id, type: 'album',
      year: null, releaseDate: null, titleKey: 'ok computer oknotok 1997 2017', matchKey: 'radiohead|ok computer oknotok 1997 2017',
      detailLevel: 0, mbid: null, canonicalReleaseId: null,
    })
    expect(await db.select().from(releases).where(eq(releases.albumId, stub!.id))).toEqual([])
    expect(await db.select({ artistId: albumArtists.artistId, creditedName: albumArtists.creditedName }).from(albumArtists).where(eq(albumArtists.albumId, stub!.id)))
      .toEqual([{ artistId: owned.artist.id, creditedName: 'Radiohead' }])
    expect(await externalIdOf('album', stub!.id)).toEqual([{ provider: 'deezer', externalId: '43197211' }])
    const [cover] = await db.select().from(assets).where(eq(assets.id, stub!.artworkAssetId!))
    expect(cover).toMatchObject({ status: 'remote', storagePath: null })

    const falcon = results.albums[1]!
    expect(falcon.artists).toHaveLength(1)
    const [artist] = await db.select().from(artists).where(eq(artists.id, falcon.artists[0]!.id))
    expect(artist).toMatchObject({ name: 'Mother Falcon', nameKey: 'mother falcon', detailLevel: 0, mbid: null, imageAssetId: null })
    expect(await externalIdOf('artist', artist!.id)).toEqual([{ provider: 'deezer', externalId: '498395' }])

    const [track] = await db.select().from(recordings).where(eq(recordings.id, results.tracks[2]!.id))
    expect(track).toMatchObject({
      title: 'Electioneering', artistCredit: 'Radiohead', primaryArtistId: owned.artist.id, durationMs: 230_000,
      titleKey: 'electioneering', matchKey: 'radiohead|electioneering', explicit: false, isrcs: ['GBAYE9701371'],
      albumHintId: owned.albumId, mbid: null,
    })
    expect(track!.popularity).toBeCloseTo(0.576369)
    expect(await db.select({ artistId: recordingArtists.artistId }).from(recordingArtists).where(eq(recordingArtists.recordingId, track!.id)))
      .toEqual([{ artistId: owned.artist.id }])
    expect(await externalIdOf('recording', track!.id)).toEqual([{ provider: 'deezer', externalId: '138539985' }])
  })

  it('is idempotent', async () => {
    const before = await counts()
    const first = await search('Radiohead OK Computer', 5)
    const again = await search('radiohead  ok computer', 5)
    expect(again).toEqual(first)
    expect(await counts()).toEqual(before)
  })

  it('shares one provider call between identical searches and creates each stub once', async () => {
    const before = await counts()
    const responses = await Promise.all(Array.from({ length: 4 }, () => search('radiohead', 3)))
    expect(http.requests.filter((request) => request.includes('api.deezer.com/search'))).toHaveLength(3)
    for (const response of responses) expect(response).toEqual(responses[0])
    // Found by name and given the Deezer image; the library answer has it, so the catalog answer does not.
    expect((await stored('radiohead', 3)).artists[0]).toBe(owned.artist.id)
    expect(responses[0]!.artists.map((artist) => artist.id)).not.toContain(owned.artist.id)
    const [radiohead] = await db.select().from(artists).where(eq(artists.id, owned.artist.id))
    expect(radiohead!.imageAssetId).not.toBeNull()
    const duplicates = await db.execute(sql`select match_key from albums group by match_key, type having count(*) > 1
      union all select match_key from recordings group by match_key, duration_ms having count(*) > 1`)
    expect(duplicates).toEqual([])
    expect((await counts()).albums).toBeGreaterThan(before.albums)
  })

  it('stays consistent when the same results are stored concurrently', async () => {
    const band = { id: 'concurrent-artist', name: 'Concurrent Band' }
    const results: ProviderResults = {
      artists: [{ id: band.id, mbid: null, name: band.name, imageUrl: 'https://images.example.test/band.jpg' }],
      albums: [album('concurrent-album', 'Parallel Lines', band, { artworkUrl: 'https://images.example.test/lines.jpg' })],
      tracks: [{
        id: 'concurrent-track', mbid: null, title: 'Race Condition', artistCredit: band.name, artists: album('', '', band).artists,
        durationMs: 200_000, explicit: true, popularity: 0.5, isrcs: [], album: album('concurrent-album', 'Parallel Lines', band),
      }],
    }
    const before = await counts()
    const all = await Promise.all(Array.from({ length: 6 }, () => materialize('deezer', results)))
    for (const ids of all) expect(ids).toEqual(all[0])
    expect(await counts()).toEqual({
      ...before,
      artists: before.artists + 1, albums: before.albums + 1, recordings: before.recordings + 1, externalIds: before.externalIds + 3,
      albumArtists: before.albumArtists + 1, recordingArtists: before.recordingArtists + 1,
    })
  })

  it('deduplicates overlapping responses whose album and track provider ids differ', async () => {
    // Plain-text credits exercise the title locks without sharing an artist identity lock.
    const band = { id: 'overlap-artist', name: 'Overlap Band' }
    const response = (edition: string, extra: string): ProviderResults => {
      const shared = album(`overlap-album-${edition}`, 'Overlapping Lines', band, { artists: [] })
      return {
        artists: [],
        albums: [shared, album(extra, extra, band, { artists: [] })],
        tracks: [{
          id: `overlap-track-${edition}`, mbid: null, title: 'Overlapping Song', artistCredit: band.name, artists: shared.artists,
          durationMs: 200_000, explicit: null, popularity: null, isrcs: [], album: shared,
        }],
      }
    }
    const before = await counts()
    const [first, second] = await Promise.all([
      materialize('deezer', response('one', 'First Exclusive')),
      materialize('deezer', response('two', 'Second Exclusive')),
    ])
    expect(first.albums[0]).toBe(second.albums[0])
    expect(first.albums[1]).not.toBe(second.albums[1])
    expect(first.tracks).toEqual(second.tracks)
    expect(await counts()).toEqual({
      ...before, albums: before.albums + 3, recordings: before.recordings + 1, externalIds: before.externalIds + 6,
    })
  })

  it("finds the user's album under other punctuation, and keeps other editions apart", async () => {
    const beatles = await createArtist({ name: 'The Beatles' })
    const abbey = await createAlbum({ title: 'Abbey Road', artist: beatles, owned: true, tracks: [{ title: 'Come Together' }] })
    const nirvana = await createArtist({ name: 'Nirvana' })
    const nevermind = await createAlbum({ title: 'Nevermind (Remastered)', artist: nirvana, owned: true, tracks: [{ title: 'Lithium' }] })
    const dz = (name: string) => ({ id: `dz-${name}`, name })
    const ids = await materialize('deezer', {
      artists: [],
      albums: [
        album('1', 'Abbey Road (Remastered 2019)', dz('The Beatles')),
        album('2', 'ABBEY ROAD!', dz('The Beatles')),
        album('3', 'Abbey Road - 50th Anniversary Super Deluxe Edition', dz('The Beatles')),
        album('4', 'Nevermind', dz('Nirvana')),
        album('5', 'Nevermind [Deluxe Edition] (Explicit)', dz('Nirvana')),
        album('6', 'Abbey Road Sessions', dz('The Beatles')),
        album('7', 'Nevermind (Live at the Paramount)', dz('Nirvana')),
        album('8', 'Abbey Road', dz('The Abbey Road Tribute Band')),
        album('9', 'Abbey Road', dz('The Beatles'), { type: 'single' }),
      ],
      tracks: [],
    })
    // Other punctuation and store labels are the same edition; edition words name another
    // edition, with its own songs, so it is not the user's copy.
    expect(ids.albums[1]).toBe(abbey.albumId)
    expect(ids.albums).not.toContain(nevermind.albumId)
    expect(ids.albums).toHaveLength(8)
    const created = await db.select({ title: albums.title, type: albums.type }).from(albums)
      .where(sql`${albums.id} = any(${`{${ids.albums.filter((id) => id !== abbey.albumId).join(',')}}`}::uuid[])`)
    expect(created.map((row) => row.title).sort()).toEqual([
      'Abbey Road', 'Abbey Road (Remastered 2019)', 'Abbey Road - 50th Anniversary Super Deluxe Edition', 'Abbey Road Sessions',
      'Nevermind', 'Nevermind (Live at the Paramount)', 'Nevermind [Deluxe Edition] (Explicit)',
    ])
  })

  it('shows music added after it was searched as owned', async () => {
    const band = { id: 'late-artist', name: 'Late Band' }
    const results: ProviderResults = {
      artists: [],
      albums: [album('late-album', 'Arrived Later', band)],
      tracks: [{
        id: 'late-track', mbid: null, title: 'First Song', artistCredit: band.name, artists: album('', '', band).artists,
        durationMs: 180_000, explicit: false, popularity: null, isrcs: [], album: album('late-album', 'Arrived Later', band),
      }],
    }
    const stubs = await materialize('deezer', results)
    const copy = await createAlbum({ title: 'Arrived Later', artist: await createArtist({ name: 'Late Band' }), owned: true, tracks: [{ title: 'First Song', durationMs: 181_000 }] })
    const ids = await materialize('deezer', results)
    expect(ids).toMatchObject({ artists: [], albums: [copy.albumId], tracks: [copy.tracks[0]!.recordingId] })
    expect(await externalIdOf('album', copy.albumId)).toEqual([{ provider: 'deezer', externalId: 'late-album' }])
    expect(await externalIdOf('album', stubs.albums[0]!)).toEqual([])
    expect(await externalIdOf('recording', copy.tracks[0]!.recordingId)).toEqual([{ provider: 'deezer', externalId: 'late-track' }])
    expect(await materialize('deezer', results)).toEqual(ids)
  })

  it('looks rows up by external id before anything else', async () => {
    const artist = await createArtist({ name: 'Known Artist' })
    const known = await createAlbum({ title: 'Renamed Locally', artist })
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'album', externalId: 'known-album', entityId: known.albumId })
    const ids = await materialize('deezer', { artists: [], albums: [album('known-album', 'Original Title', { id: 'known', name: 'Known Artist' })], tracks: [] })
    expect(ids.albums).toEqual([known.albumId])
    const [row] = await db.select().from(albums).where(eq(albums.id, known.albumId))
    expect(row!.title).toBe('Renamed Locally')
  })

  it('does not take an artist of the same name when the name is ambiguous or already another id', async () => {
    const first = await createArtist({ name: 'Twin Name' })
    await createArtist({ name: 'Twin Name' })
    const solo = await createArtist({ name: 'Solo Name' })
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'artist', externalId: 'solo-1', entityId: solo.id })
    const ids = await materialize('deezer', {
      artists: [{ id: 'twin-9', mbid: null, name: 'Twin Name', imageUrl: null }, { id: 'solo-2', mbid: null, name: 'Solo Name', imageUrl: null }],
      albums: [],
      tracks: [],
    })
    expect(ids.artists).not.toContain(first.id)
    expect(ids.artists).not.toContain(solo.id)
    expect(ids.artists).toHaveLength(2)
  })

  it('uses MusicBrainz when Deezer is off, and reuses rows by MBID', async () => {
    await updateServerSettings({ deezerEnabled: false })
    await db.update(albums).set({ mbid: okComputerGroup }).where(eq(albums.id, owned.albumId))
    const ids = await stored('ok computer', 3)
    expect(http.requests.every((request) => request.includes('musicbrainz.org'))).toBe(true)
    expect(ids.albums).toContain(owned.albumId)
    // The owned artist had no MBID; it is the only Radiohead, so the name finds it.
    const [ownedSummary] = await albumSummaries([owned.albumId])
    expect(ownedSummary!.artists[0]!.id).toBe(owned.artist.id)
    expect(await externalIdOf('artist', owned.artist.id)).toContainEqual({ provider: 'musicbrainz', externalId: radioheadMbid })

    const results = await search('ok computer', 3)
    expect(results.provider).toBe('musicbrainz')
    // The owned album is the library answer's; the catalog answer has the rest.
    expect(results.albums.map((one) => one.id)).toEqual(ids.albums.filter((id) => id !== owned.albumId))
    const stub = results.albums[0]!
    const [row] = await db.select().from(albums).where(eq(albums.id, stub.id))
    expect(row).toMatchObject({ mbid: stub.mbid, detailLevel: 0 })
    expect(await externalIdOf('album', stub.id)).toEqual([{ provider: 'musicbrainz', externalId: stub.mbid }])
    const [cover] = await db.select().from(assets).where(eq(assets.id, row!.artworkAssetId!))
    expect(cover!.remoteUrl).toBe(`https://coverartarchive.org/release-group/${stub.mbid}/front-500`)
    for (const track of results.tracks) {
      const [recording] = await db.select().from(recordings).where(eq(recordings.id, track.id))
      expect(recording!.mbid).toBe(track.mbid)
    }

    // Searched again, every row is found by its MBID or MusicBrainz id.
    const before = await counts()
    expect(await search('ok computer', 3)).toEqual(results)
    expect(await counts()).toEqual(before)
  })

  it('falls through to MusicBrainz when Deezer fails', async () => {
    const results = await search('karma police', 3)
    expect(results.provider).toBe('musicbrainz')
    expect(http.requests.some((request) => request.includes('api.deezer.com/search'))).toBe(true)
    expect(results.tracks.length).toBeGreaterThan(0)
  })

  it('returns usable library results when every provider fails', async () => {
    await updateServerSettings({ musicBrainzEnabled: false })
    const result = await completed('karma police', 3)
    expect(result).toMatchObject({ catalog: null, catalogStatus: 'failed' })
  })

  it('answers nothing for queries under two characters or with every provider off', async () => {
    expect(await answer('a', 3)).toMatchObject({ catalog: null, catalogStatus: 'ready' })
    await updateServerSettings({ deezerEnabled: false, musicBrainzEnabled: false })
    expect(await answer('radiohead', 3)).toMatchObject({ catalog: null, catalogStatus: 'ready' })
    // Neither search asked a provider. Background detail of earlier tests may still fetch, so
    // only these searches' own requests are checked.
    expect(http.requests.filter((request) => /[?&](q|query)=(a|radiohead)(&|$)/.test(request))).toEqual([])
  })

  it('searches only the kind a filter asks for, page by page', async () => {
    const page = async (offset: number) => (await completed('radiohead', 3, `&type=album&offset=${offset}`)).catalog!
    const first = await page(0)
    expect(first.artists).toEqual([])
    expect(first.tracks).toEqual([])
    // Deezer's three, less the user's own OK Computer, which the library answer lists.
    expect(first.albums).toHaveLength(2)
    const second = await page(3)
    expect(second.albums.length).toBeGreaterThan(0)
    expect(second.albums.some((album) => first.albums.some((one) => one.id === album.id))).toBe(false)
    // Only the album search was asked (background detail of earlier tests may search too);
    // the first page may have been answered from the cache.
    expect(http.requests.some((request) => /search\/(artist|track)\?q=radiohead&limit=3/.test(request))).toBe(false)
    expect(http.requests).toContain('GET https://api.deezer.com/search/album?q=radiohead&limit=3&index=3')
  })

  it('searches a name of symbols alone with the provider, though the library cannot', async () => {
    const { library, catalog } = await completed('!!!', 3)
    const results = catalog!
    expect(results.artists[0]?.name).toBe('!!!')
    expect(results.top).toEqual({ type: 'artist', id: results.artists[0]!.id, score: 3 })
    expect(library.artists).toEqual([])
  })

  it('returns local matches while a slow provider runs and reuses its completed result', async () => {
    const remote = {
      artists: [],
      albums: [album('10001', 'OK Computer Sessions', { id: '10002', name: 'Radiohead' })],
      tracks: [],
    }
    let resolve!: (result: ProviderResults) => void
    const promise = new Promise<ProviderResults>((done) => { resolve = done })
    const timeout = setTimeout(() => resolve(remote), 3000)
    const provider = vi.spyOn(deezerProvider, 'search').mockReturnValue(promise)
    try {
      const first = await answer('OK Computer', 3, '&type=album')
      expect(first).toMatchObject({ catalog: null, catalogStatus: 'pending' })
      expect(first.library.albums.map((one) => one.id)).toContain(owned.albumId)
      const whileWaiting = await answer('OK Computer', 3, '&type=album')
      expect(whileWaiting.catalogStatus).toBe('pending')
      const waited = answer('OK Computer', 3, '&type=album&wait=2000')
      setTimeout(() => resolve(remote), 30)
      const complete = await waited
      expect(complete).toMatchObject({
        catalogStatus: 'ready',
        catalog: { provider: 'deezer', albums: [{ title: 'OK Computer Sessions' }] },
      })
      expect(complete.library.albums.map((one) => one.id)).toContain(owned.albumId)
      expect(provider).toHaveBeenCalledOnce()
    } finally {
      clearTimeout(timeout)
      resolve(remote)
      provider.mockRestore()
    }
  })

  it('stops returning cached or in-flight catalog results immediately when providers are disabled', async () => {
    const remote: ProviderResults = {
      artists: [],
      albums: [album('10011', 'Cached Radiohead Session', { id: '10012', name: 'Radiohead' })],
      tracks: [],
    }
    const mbAlbumId = '11111111-1111-4111-8111-111111111111'
    const mbRemote: ProviderResults = {
      artists: [],
      albums: [{
        ...album(mbAlbumId, 'MusicBrainz Radiohead Session', { id: radioheadMbid, name: 'Radiohead' }),
        mbid: mbAlbumId,
        artists: [{ id: radioheadMbid, mbid: radioheadMbid, name: 'Radiohead', joinPhrase: '' }],
      }],
      tracks: [],
    }
    let resolveCached!: (result: ProviderResults) => void
    let resolvePending!: (result: ProviderResults) => void
    const cachedPromise = new Promise<ProviderResults>((done) => { resolveCached = done })
    const pendingPromise = new Promise<ProviderResults>((done) => { resolvePending = done })
    const timeout = setTimeout(() => {
      resolveCached(remote)
      resolvePending(remote)
    }, 3000)
    const deezerSpy = vi.spyOn(deezerProvider, 'search')
      .mockReturnValueOnce(cachedPromise)
      .mockReturnValueOnce(pendingPromise)
    const mbSpy = vi.spyOn(musicBrainzProvider, 'search').mockResolvedValue(mbRemote)
    try {
      // Force the lookup to defer so interactiveLookup caches its completed result.
      expect(await answer('cacheprobe', 3, '&type=album')).toMatchObject({ catalog: null, catalogStatus: 'pending' })
      const waited = answer('cacheprobe', 3, '&type=album&wait=2000')
      setTimeout(() => resolveCached(remote), 30)
      expect(await waited).toMatchObject({
        catalogStatus: 'ready',
        catalog: { provider: 'deezer', albums: [{ title: 'Cached Radiohead Session' }] },
      })
      // With the same providers enabled, the cached entry is reused without another provider call.
      expect(await answer('cacheprobe', 3, '&type=album')).toMatchObject({
        catalogStatus: 'ready',
        catalog: { provider: 'deezer', albums: [{ title: 'Cached Radiohead Session' }] },
      })
      expect(deezerSpy).toHaveBeenCalledTimes(1)

      // Start a second lookup that stays in flight while providers are turned off.
      expect(await answer('pendingprobe', 3, '&type=album')).toMatchObject({ catalog: null, catalogStatus: 'pending' })
      expect(deezerSpy).toHaveBeenCalledTimes(2)

      // Disabling every provider immediately stops returning both cached and in-flight entries.
      await updateServerSettings({ deezerEnabled: false, musicBrainzEnabled: false })
      expect(await answer('cacheprobe', 3, '&type=album')).toMatchObject({ catalog: null, catalogStatus: 'ready' })
      expect(await answer('pendingprobe', 3, '&type=album&wait=2000')).toMatchObject({ catalog: null, catalogStatus: 'ready' })
      expect(mbSpy).not.toHaveBeenCalled()

      // Disabling only Deezer queries MusicBrainz instead of serving the cached Deezer result.
      await updateServerSettings({ deezerEnabled: false, musicBrainzEnabled: true })
      expect(await completed('cacheprobe', 3, '&type=album')).toMatchObject({
        catalogStatus: 'ready',
        catalog: { provider: 'musicbrainz', albums: [{ title: 'MusicBrainz Radiohead Session' }] },
      })
      expect(mbSpy).toHaveBeenCalledOnce()
    } finally {
      clearTimeout(timeout)
      resolveCached(remote)
      resolvePending(remote)
      deezerSpy.mockRestore()
      mbSpy.mockRestore()
    }
  })

  it('replaces dangling external_ids and ignores broken merge redirects when materializing', async () => {
    const artist = { id: '991001', name: 'Gorillaz' }
    const deletedAlbumId = newId()
    const existingTrackId = newId()
    const existingArtist = await createArtist({ name: artist.name })
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'artist', externalId: artist.id, entityId: existingArtist.id })
    await db.insert(recordings).values({
      id: existingTrackId,
      title: 'She’s My Collar',
      artistCredit: artist.name,
      primaryArtistId: existingArtist.id,
      titleKey: matchKey('She’s My Collar'),
      matchKey: creditKey(artist.name, 'She’s My Collar'),
      albumHintId: null,
    })
    await db.insert(externalIds).values([
      { provider: 'deezer', entityType: 'recording', externalId: '991003', entityId: existingTrackId },
      { provider: 'deezer', entityType: 'album', externalId: '991002', entityId: deletedAlbumId },
    ])

    // Also include a dangling artist external_id and an artist with a broken merged_into_id.
    const deletedArtistId = newId()
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'artist', externalId: '991005', entityId: deletedArtistId })
    const brokenRedirectArtist = await createArtist({ name: 'Broken Redirect Artist' })
    await db.update(artists).set({ mergedIntoId: newId() }).where(eq(artists.id, brokenRedirectArtist.id))
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'artist', externalId: '991006', entityId: brokenRedirectArtist.id })

    // Also include an album whose external_id points to a row with a broken merged_into_id.
    const brokenRedirectAlbum = await createAlbum({ title: 'Broken Redirect Album', artist: existingArtist })
    await db.update(albums).set({ mergedIntoId: newId() }).where(eq(albums.id, brokenRedirectAlbum.albumId))
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'album', externalId: '991004', entityId: brokenRedirectAlbum.albumId })

    const trackAlbum = album('991002', 'Humanz (Deluxe)', artist)
    const brokenAlbum = album('991004', 'Broken Redirect Album', artist)
    const result = await materialize('deezer', {
      artists: [
        { id: '991005', mbid: null, name: 'Recovered Artist', imageUrl: null, popularity: null },
        { id: '991006', mbid: null, name: 'Broken Redirect Artist', imageUrl: null, popularity: null },
      ],
      albums: [trackAlbum, brokenAlbum],
      tracks: [{
        id: '991003', mbid: null, title: 'She’s My Collar', artistCredit: artist.name,
        artists: [{ id: artist.id, mbid: null, name: artist.name, joinPhrase: '' }],
        album: trackAlbum, durationMs: 209_000, isrcs: [], popularity: null, explicit: null,
      }],
    })

    expect(result.artists).toHaveLength(2)
    expect(result.artists[0]).not.toBe(deletedArtistId)
    expect(result.artists[1]).not.toBe(brokenRedirectArtist.id)
    expect(await externalIdOf('artist', result.artists[0]!)).toEqual([{ provider: 'deezer', externalId: '991005' }])
    expect(result.albums).toHaveLength(2)
    expect(result.albums[0]).not.toBe(deletedAlbumId)
    expect(result.albums[1]).not.toBe(brokenRedirectAlbum.albumId)
    expect(result.tracks).toEqual([existingTrackId])

    const [updatedTrack] = await db.select({ albumHintId: recordings.albumHintId }).from(recordings).where(eq(recordings.id, existingTrackId))
    expect(updatedTrack?.albumHintId).toBe(result.albums[0])
    expect(await externalIdOf('album', result.albums[0]!)).toEqual([{ provider: 'deezer', externalId: '991002' }])
  })

  it('batches artist image, album cover/type, and track album-hint backfills while respecting guards', async () => {
    const variousArtistsMbid = '89ad4ac3-39f7-470e-963a-56509c546377'
    await db.insert(artists).values({
      id: newId(), mbid: variousArtistsMbid, name: 'Various Artists', sortName: 'Various Artists', nameKey: matchKey('Various Artists'), detailLevel: 1,
    }).onConflictDoNothing()
    const [va] = await db.select().from(artists).where(eq(artists.mbid, variousArtistsMbid))
    await db.update(artists).set({ imageAssetId: null }).where(eq(artists.id, va!.id))
    await db.insert(externalIds).values({ provider: 'deezer', entityType: 'artist', externalId: 'batch-va', entityId: va!.id }).onConflictDoNothing()

    // Create initial stubs missing images, covers, types, and track album hints.
    const initial = await materialize('deezer', {
      artists: [
        { id: 'batch-a1', mbid: null, name: 'Batch Artist One', imageUrl: null },
        { id: 'batch-a2', mbid: null, name: 'Batch Artist Two', imageUrl: null },
      ],
      albums: [
        album('batch-al1', 'Batch Album One', { id: 'batch-a1', name: 'Batch Artist One' }, { type: null, year: null, releaseDate: null, artworkUrl: null }),
        album('batch-al2', 'Batch Album Two', { id: 'batch-a2', name: 'Batch Artist Two' }, { type: null, year: 2001, releaseDate: null, artworkUrl: 'https://images.example.test/existing-cover.jpg' }),
      ],
      tracks: [
        {
          id: 'batch-t1', mbid: null, title: 'Batch Track One', artistCredit: 'Batch Artist One',
          artists: [{ id: 'batch-a1', mbid: null, name: 'Batch Artist One', joinPhrase: '' }],
          durationMs: 180_000, explicit: false, popularity: null, isrcs: [], album: null,
        },
        {
          id: 'batch-t2', mbid: null, title: 'Batch Track Two', artistCredit: 'Batch Artist Two',
          artists: [{ id: 'batch-a2', mbid: null, name: 'Batch Artist Two', joinPhrase: '' }],
          durationMs: 190_000, explicit: false, popularity: null, isrcs: [], album: null,
        },
      ],
    })
    // Give batch-al2 an MBID so its guessed type must NOT be overwritten, and link batch-t2 to a release_track so its album_hint_id must stay null.
    await db.update(albums).set({ mbid: newId() }).where(eq(albums.id, initial.albums[1]!))
    const relId = newId()
    await db.insert(releases).values({ id: relId, albumId: initial.albums[1]!, title: 'Batch Album Two' })
    await db.execute(sql`insert into release_tracks (id, release_id, disc, position, recording_id, title) values (${newId()}, ${relId}, 1, 1, ${initial.tracks[1]!}, 'Batch Track Two')`)

    const updated = await materialize('deezer', {
      artists: [
        { id: 'batch-va', mbid: variousArtistsMbid, name: 'Various Artists', imageUrl: 'https://images.example.test/va.jpg' },
        { id: 'batch-a1', mbid: null, name: 'Batch Artist One', imageUrl: 'https://images.example.test/a1.jpg' },
        { id: 'batch-a2', mbid: null, name: 'Batch Artist Two', imageUrl: 'https://images.example.test/a2.jpg' },
      ],
      albums: [
        album('batch-al1', 'Batch Album One', { id: 'batch-a1', name: 'Batch Artist One' }, { type: 'ep', year: 2022, releaseDate: '2022-03-04', artworkUrl: 'https://images.example.test/al1.jpg' }),
        album('batch-al2', 'Batch Album Two', { id: 'batch-a2', name: 'Batch Artist Two' }, { type: 'single', year: 2025, releaseDate: '2025-01-01', artworkUrl: 'https://images.example.test/al2-new.jpg' }),
      ],
      tracks: [
        {
          id: 'batch-t1', mbid: null, title: 'Batch Track One', artistCredit: 'Batch Artist One',
          artists: [{ id: 'batch-a1', mbid: null, name: 'Batch Artist One', joinPhrase: '' }],
          durationMs: 180_000, explicit: false, popularity: null, isrcs: [],
          album: album('batch-al1', 'Batch Album One', { id: 'batch-a1', name: 'Batch Artist One' }),
        },
        {
          id: 'batch-t2', mbid: null, title: 'Batch Track Two', artistCredit: 'Batch Artist Two',
          artists: [{ id: 'batch-a2', mbid: null, name: 'Batch Artist Two', joinPhrase: '' }],
          durationMs: 190_000, explicit: false, popularity: null, isrcs: [],
          album: album('batch-al2', 'Batch Album Two', { id: 'batch-a2', name: 'Batch Artist Two' }),
        },
      ],
    })
    expect(updated.albums).toEqual(initial.albums)
    expect(updated.tracks).toEqual(initial.tracks)

    const [vaRow] = await db.select({ imageAssetId: artists.imageAssetId }).from(artists).where(eq(artists.id, va!.id))
    const [a1Row] = await db.select({ imageAssetId: artists.imageAssetId }).from(artists).where(eq(artists.id, initial.artists[0]!))
    const [a2Row] = await db.select({ imageAssetId: artists.imageAssetId }).from(artists).where(eq(artists.id, initial.artists[1]!))
    expect(vaRow!.imageAssetId).toBeNull()
    expect(a1Row!.imageAssetId).not.toBeNull()
    expect(a2Row!.imageAssetId).not.toBeNull()

    const [al1Row] = await db.select().from(albums).where(eq(albums.id, initial.albums[0]!))
    const [al2Row] = await db.select().from(albums).where(eq(albums.id, initial.albums[1]!))
    expect(al1Row).toMatchObject({ type: 'ep', typeGuessed: false, year: 2022, releaseDate: '2022-03-04' })
    expect(al1Row!.artworkAssetId).not.toBeNull()
    // MBID album kept its guessed type and existing cover.
    expect(al2Row).toMatchObject({ type: 'album', typeGuessed: true, year: 2001, releaseDate: null })
    const [al2Cover] = await db.select({ remoteUrl: assets.remoteUrl }).from(assets).where(eq(assets.id, al2Row!.artworkAssetId!))
    expect(al2Cover!.remoteUrl).toBe('https://images.example.test/existing-cover.jpg')

    const [t1Row] = await db.select({ albumHintId: recordings.albumHintId }).from(recordings).where(eq(recordings.id, initial.tracks[0]!))
    const [t2Row] = await db.select({ albumHintId: recordings.albumHintId }).from(recordings).where(eq(recordings.id, initial.tracks[1]!))
    expect(t1Row!.albumHintId).toBe(initial.albums[0])
    expect(t2Row!.albumHintId).toBeNull()
  })

  it('needs a session', async () => {
    expect(errorCode(await app.inject({ url: '/api/v1/search?q=radiohead' }), 401)).toBe('unauthorized')
  })
})
