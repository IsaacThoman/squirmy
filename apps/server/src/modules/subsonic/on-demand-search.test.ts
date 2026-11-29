import { createMockProvider } from '@squirmy/adapter-mock'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { acquisitionProviders } from '../../database/schema.js'
import { encrypt } from '../../lib/crypto.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist, createLibraryRoot, createUser } from '../../test/factories.js'
import { subsonicClient, type SubsonicClient } from '../../test/subsonic-client.js'
import { updateAcquisitionPolicy } from '../acquisition/policy.js'
import { invalidateProviders } from '../acquisition/providers.js'
import { recordMisses } from '../acquisition/resolve.js'
import { createAppPassword } from '../auth/service.js'
import { deezerProvider, type ProviderTrack } from '../search/providers.js'
import { folderId } from './ids.js'

const artist = { id: '90210', mbid: null, name: 'Signal Band', joinPhrase: '' }
const releases = ['Signal North', 'Signal South'].map((title, index) => ({
  id: String(index + 1), mbid: null, type: 'album' as const, title, artistCredit: artist.name,
  artists: [artist], year: 2024, releaseDate: null, artworkUrl: null,
}))
const tracks: ProviderTrack[] = Array.from({ length: 55 }, (_, index) => ({
  id: String(index + 1), mbid: null, title: `Signal ${index}`, artistCredit: artist.name,
  artists: [artist], album: releases[0]!, isrcs: [], durationMs: 180000, explicit: index === 1, popularity: 0.5,
}))

describe('on-demand Subsonic search', () => {
  useTestDatabase()
  const providerId = newId()
  let app: FastifyInstance
  let client: SubsonicClient
  let rootId: string
  let ownedId: string

  beforeAll(async () => {
    app = await buildApp()
    await updateServerSettings({ musicBrainzEnabled: false })
    const fan = await createUser({ canAcquire: true, explicitRestricted: true, settings: { libraryIncludesServerMusic: true } })
    const password = await createAppPassword(fan.id, 'Search')
    client = subsonicClient(app, { username: fan.username, secret: password.secret! })
    await db.insert(acquisitionProviders).values({
      id: providerId, name: 'Test provider', baseUrl: 'http://provider.invalid', secretEncrypted: encrypt('acquisition-provider-secret', 'test-secret'),
      coverage: 'assume_available', lastOkAt: new Date(),
      capabilities: { protocol: 1, name: 'Test provider', coverage: 'assume_available', kinds: ['recording'], formats: ['flac'], maxConcurrent: 2 },
    })
    invalidateProviders()
    await updateAcquisitionPolicy({ subsonicOnDemand: true })
    rootId = (await createLibraryRoot()).id
    const owned = await createAlbum({
      title: 'Signal North', artist: await createArtist({ name: artist.name }), owned: true, rootId,
      tracks: [{ title: tracks[0]!.title, durationMs: 180000 }],
    })
    ownedId = `tr-${owned.tracks[0]!.recordingId}`
  })
  afterEach(() => vi.restoreAllMocks())
  afterAll(async () => { await app.close() })

  const fixture = () => vi.spyOn(deezerProvider, 'search').mockImplementation(async (_q, { limit, offset, types }) => ({
    artists: offset || !types.includes('artist') ? [] : [{ id: artist.id, mbid: null, name: artist.name, imageUrl: null }],
    albums: types.includes('album') ? releases.slice(offset, offset + limit) : [],
    tracks: types.includes('track') ? tracks.slice(offset, offset + limit) : [],
  }))

  it('paginates playable matches independently, including after provider duplicates, explicit songs and misses', async () => {
    const search = fixture()
    const query = { query: 'signal', albumCount: 5, artistCount: 0, songCount: 60 }
    const first = (await client.json('search3', query)).searchResult3
    expect(first.song).toHaveLength(54)
    expect(first.song[0].id).toBe(ownedId)
    expect(first.song.filter((song: { id: string }) => song.id === ownedId)).toHaveLength(1)
    expect(first.song.map((song: { title: string }) => song.title)).not.toContain('Signal 1')
    expect(search.mock.calls.map(([, options]) => [options.limit, options.offset])).toEqual([[50, 0], [50, 50]])

    expect(search.mock.calls[1]?.[1].types).toEqual(['track'])

    const missing = first.song[2].id as string
    await recordMisses(db, providerId, 'recording', [missing.slice(3)], 'fixture miss')
    const expected = first.song.filter((song: { id: string }) => song.id !== missing)
    const page = (await client.call('search3', { ...query, songCount: 4, songOffset: 48, albumCount: 1, albumOffset: 1 })).searchResult3
    expect(page.song.map((song: { id: string }) => song.id)).toEqual(expected.slice(48, 52).map((song: { id: string }) => song.id))
    expect(page.album[0].id).toBe(first.album[1].id)
    const legacy = (await client.call('search2', { ...query, songCount: 3, albumCount: 0 })).searchResult2
    expect(legacy.song.map((song: { id: string }) => song.id)).toEqual(expected.slice(0, 3).map((song: { id: string }) => song.id))
  })

  it('keeps sync and folder searches local and falls back to local matches if catalog search fails', async () => {
    const search = fixture()
    for (const query of [{ query: '' }, { query: '""' }, { query: '*' }, { query: 'signal', musicFolderId: folderId(rootId) }]) {
      const result = (await client.call('search3', query)).searchResult3
      expect(result.song.map((song: { id: string }) => song.id)).toEqual([ownedId])
    }
    expect(search).not.toHaveBeenCalled()
    search.mockRejectedValue(new Error('provider unavailable'))
    const result = (await client.call('search3', { query: 'signal' })).searchResult3
    expect(result.song.map((song: { id: string }) => song.id)).toEqual([ownedId])
  })
  it('finds a symbol-only catalog artist without running local text search', async () => {
    vi.spyOn(deezerProvider, 'search').mockResolvedValue({
      artists: [{ ...artist, id: '789', name: '!!!', imageUrl: null }], albums: [], tracks: [],
    })
    const { searchResult3 } = await client.call('search3', { query: '!!!', albumCount: 0, songCount: 0 })
    expect(searchResult3.artist).toMatchObject([{ name: '!!!', albumCount: 0 }])
  })

  it('finds playable catalog songs on the first search with a must-resolve provider', async () => {
    const secret = 'test-secret'
    const mock = createMockProvider({ secret, coverage: 'must_resolve' })
    try {
      await db.update(acquisitionProviders).set({
        baseUrl: await mock.listen(), coverageOverride: 'must_resolve',
      }).where(eq(acquisitionProviders.id, providerId))
      invalidateProviders()
      vi.spyOn(deezerProvider, 'search').mockResolvedValue({
        artists: [], albums: [],
        tracks: [{ ...tracks[2]!, id: '987654', title: 'Cold Search Song' }],
      })
      const { searchResult3 } = await client.json('search3', { query: 'cold search song', artistCount: 0, albumCount: 0 })
      expect(searchResult3.song).toMatchObject([{ title: 'Cold Search Song' }])
      expect(mock.resolved).toHaveLength(1)
    } finally {
      await mock.close()
    }
  })

})
