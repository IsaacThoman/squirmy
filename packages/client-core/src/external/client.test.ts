import { describe, expect, it, vi } from 'vitest'
import { artworkUrl, publicArtworkUrl, registerExternalArtwork, type FetchLike } from '../api/client.js'
import { createExternalClient, externalUser } from './client.js'
import { mapWithConcurrency } from './helpers.js'
import { externalIds } from './identity.js'
import type { ExternalAccount } from './types.js'

const baseUrl = 'https://example.org/music'
const account: ExternalAccount = {
  kind: 'subsonic', username: 'Alex', userId: 'alex', serverId: 'one', deviceId: 'phone',
  libraryId: 'folder', serverName: 'Music', version: '1.16.1', canDownload: true,
}

function setup() {
  const saved = new Map<string, string>()
  const storage = { get: (key: string) => saved.get(key) ?? null, set: (key: string, value: string) => { saved.set(key, value) } }
  const fetch = vi.fn<FetchLike>()
  const connect = () => createExternalClient({ account, baseUrl, token: 'key:private-credential', randomUUID: () => '00000000-0000-4000-8000-000000000001', storage, fetch })
  return { saved, storage, fetch, connect }
}

describe('external account isolation', () => {
  it('keeps equalizer profiles in local settings across launches without contacting the server', async () => {
    const { connect, fetch } = setup()
    const input = { name: 'Desk', bandsDb: Array<number>(10).fill(0), preampDb: null }
    const created = await connect().userdata.createEqualizerProfile(input)
    const id = created.equalizerProfiles![0]!.id
    await connect().userdata.updateSettings({ showRatings: true })
    await expect(connect().userdata.createEqualizerProfile({ ...input, name: ' DESK ' })).rejects.toMatchObject({ status: 409 })
    await connect().userdata.updateEqualizerProfile(id, { ...input, preampDb: -3 })
    expect(await connect().userdata.settings()).toMatchObject({ showRatings: true, equalizerProfiles: [{ ...input, id, preampDb: -3 }] })
    await connect().userdata.deleteEqualizerProfile(id)
    expect((await connect().userdata.settings()).equalizerProfiles).toEqual([])
    await expect(connect().userdata.updateEqualizerProfile(id, input)).rejects.toMatchObject({ status: 404 })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('stores parametric equalizer profiles in local settings across launches without contacting the server', async () => {
    const { connect, fetch } = setup()
    const parametric = {
      name: 'HD 650',
      mode: 'parametric' as const,
      filters: [
        { type: 'lowshelf' as const, frequencyHz: 105, gainDb: 5.5, q: 0.7 },
        { type: 'peaking' as const, frequencyHz: 1403, gainDb: -2.8, q: 1.83 },
      ],
      preampDb: -16.5,
      source: 'oratory1990',
    }
    const created = await connect().userdata.createEqualizerProfile(parametric)
    const id = created.equalizerProfiles![0]!.id
    expect(await connect().userdata.settings()).toMatchObject({
      equalizerProfiles: [{ ...parametric, id }],
    })
    await expect(connect().userdata.createEqualizerProfile({ ...parametric, name: ' hd 650 ' })).rejects.toMatchObject({ status: 409 })
    const updated = { ...parametric, preampDb: null, source: null }
    await connect().userdata.updateEqualizerProfile(id, updated)
    expect((await connect().userdata.settings()).equalizerProfiles).toEqual([{ ...updated, id }])
    await connect().userdata.deleteEqualizerProfile(id)
    expect((await connect().userdata.settings()).equalizerProfiles).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('restores a later-page pin on page one, shows it once, and removes the saved preview on unpin', async () => {
    const { connect, saved } = setup()
    const artist = { id: '00000000-0000-8000-8000-000000000001', name: 'Late', image: null, mbid: null, inLibrary: true, blocked: false }
    const login = () => {
      const api = connect()
      api.catalog.albums = async () => ({ items: [], nextCursor: null })
      api.userdata.playlists = async () => ({ items: [], nextCursor: null })
      api.catalog.artists = async query => query?.cursor
        ? { items: [artist], nextCursor: null }
        : { items: [], nextCursor: '1' }
      return api
    }
    const initial = login()
    await initial.userdata.pin('artist', artist.id)
    initial.external.rememberPin!({ kind: 'artist', artist, pinned: true, playedAt: null })
    const api = login()
    const first = await api.catalog.items({ sort: 'recent' })
    expect(first.items[0]).toMatchObject({ kind: 'artist', artist, pinned: true })
    const next = await api.catalog.items({ sort: 'recent', cursor: first.nextCursor! })
    expect(next.items).toEqual([])
    await api.userdata.unpin('artist', artist.id)
    expect(saved.get('pinPreviews')).toEqual('[]')
    expect((await login().catalog.items({ sort: 'recent' })).items).toEqual([expect.objectContaining({ kind: 'liked' })])
  })

  it('keeps catalog IDs stable across launches and distinct across accounts, libraries, servers and media types', () => {
    const { storage } = setup()
    const user = externalUser(baseUrl, account)
    for (const variant of [{ kind: 'jellyfin' as const }, { serverId: 'two' }, { userId: 'other' }, { libraryId: 'other' }]) {
      expect(externalUser(baseUrl, { ...account, ...variant }).id).not.toBe(user.id)
    }
    expect(externalUser(baseUrl + '/other', account).id).not.toBe(user.id)
    const { id } = externalIds(user.id, storage)
    const key = id('album', 'disc/7?édition=上')
    expect(key[14]).toBe('8')
    expect(key).not.toEqual(id('artist', 'disc/7?édition=上'))
    expect(externalIds(user.id, storage).remote(key)).toEqual('disc/7?édition=上')
    expect(() => externalIds(user.id, setup().storage).remote(key)).toThrow('Open the item again')
  })

  it('never sends a native-only request or saves a credential with device preferences', async () => {
    const { saved, connect, fetch } = setup()
    const api = connect()
    await expect(api.sessions.devices()).rejects.toMatchObject({ status: 501 })
    await api.userdata.updateSettings({ showRatings: true })
    expect((await connect().userdata.settings()).showRatings).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
    expect(JSON.stringify([...saved])).not.toContain('private-credential')
  })

  it('reuses a cover only within its registration, even with overlapping same-host cleanups', () => {
    const { storage } = setup()
    const id = externalIds('account', storage).id('artwork', '7')
    const cover = { id, color: null, thumbhash: null }
    const first = { artwork: vi.fn(() => 'private-one') }
    const release = registerExternalArtwork(baseUrl, first)
    expect(publicArtworkUrl(baseUrl, cover, 300)).toBeNull()
    expect(first.artwork).not.toHaveBeenCalled()
    expect(artworkUrl(baseUrl, cover, 300)).toBe('private-one')
    expect(artworkUrl(baseUrl, cover, 300)).toBe('private-one')
    expect(first.artwork).toHaveBeenCalledTimes(1)
    const next = registerExternalArtwork(baseUrl, { artwork: () => 'private-two' })
    release()
    expect(artworkUrl(baseUrl, cover, 300)).toBe('private-two')
    next()
    expect(artworkUrl(baseUrl, cover, 300)).toBeNull()
  })

  it('evicts externalIds with LRU, holds large 10k playlists in memory without thrashing, and skips redundant storage writes', () => {
    const saved = new Map<string, string>()
    const get = vi.fn((key: string) => saved.get(key) ?? null)
    const set = vi.fn((key: string, value: string) => { saved.set(key, value) })

    // Default 32,768 capacity keeps an entire 10,000-track playlist warm in memory with zero storage reads on reload.
    const large = externalIds('user-large', { get, set })
    for (let i = 0; i < 10_000; i += 1) large.id('track', `pl-${i}`)
    get.mockClear()
    set.mockClear()
    for (let i = 0; i < 10_000; i += 1) large.id('track', `pl-${i}`)
    expect(get).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()

    // Explicit small limit verifies exact LRU eviction and redundant-write suppression.
    const ids = externalIds('user-lru', { get, set }, 128)
    const hotKey = ids.id('track', 'hot-0')
    const coldKey = ids.id('track', 'cold-1')
    for (let i = 2; i < 200; i += 1) {
      ids.id('track', `item-${i}`)
      if (i % 50 === 0) expect(ids.id('track', 'hot-0')).toBe(hotKey)
    }

    get.mockClear()
    set.mockClear()
    // Hot key stayed in the LRU cache: both id() and remote() hit memory without touching storage.
    expect(ids.id('track', 'hot-0')).toBe(hotKey)
    expect(ids.remote(hotKey)).toBe('hot-0')
    expect(get).not.toHaveBeenCalled()
    expect(set).not.toHaveBeenCalled()

    // Cold key was evicted from memory, but storage still has it and re-resolving does not re-write storage.
    expect(ids.id('track', 'cold-1')).toBe(coldKey)
    expect(get).toHaveBeenCalledWith(`id.${coldKey}`)
    expect(set).not.toHaveBeenCalled()

    // A fresh instance backed by the same storage skips redundant set() for already-persisted keys.
    set.mockClear()
    const fresh = externalIds('user-lru', { get, set })
    expect(fresh.id('track', 'hot-0')).toBe(hotKey)
    expect(set).not.toHaveBeenCalled()
  })

  it('bounds chunk concurrency and preserves order in mapWithConcurrency', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const inputs = Array.from({ length: 10 }, (_, i) => i)
    const results = await mapWithConcurrency(inputs, 4, async (value) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      // Resolve later items faster to verify output order matches input order.
      await new Promise(resolve => setTimeout(resolve, (10 - value) * 2))
      inFlight -= 1
      return `chunk-${value}`
    })
    expect(maxInFlight).toBe(4)
    expect(results).toEqual(inputs.map(i => `chunk-${i}`))
  })
})
