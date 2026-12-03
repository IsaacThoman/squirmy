import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetConfig } from '../../config.js'

const calls = vi.hoisted(() => ({
  albums: [] as { id: string; quick: boolean }[],
  artists: [] as string[],
  release: new Map<string, () => void>(),
  stubs: new Set<string>(),
}))
vi.mock('./album.js', () => ({
  hydrateAlbum: (id: string, { quick = false }: { quick?: boolean } = {}) => {
    calls.albums.push({ id, quick })
    return new Promise<string>((resolve) => calls.release.set(id, () => resolve(id)))
  },
  albumIsStub: async (id: string) => calls.stubs.has(id),
  albumStubs: async (ids: readonly string[]) => ids.filter((id) => calls.stubs.has(id)),
}))
vi.mock('./artist.js', () => ({
  hydrateArtist: (id: string) => {
    calls.artists.push(id)
    return new Promise<string>((resolve) => calls.release.set(id, () => resolve(id)))
  },
  artistIsStub: async () => true,
}))
vi.mock('./fit.js', () => ({ fitStrayFilesNow: async () => 0 }))
vi.mock('./named-editions.js', () => ({ queueEditionCheck: async () => {} }))
vi.mock('../../jobs/index.js', () => ({ enqueue: async () => null }))

const { ensureAlbumDetail, setDetailWarming, warmAlbums, warmArtist } = await import('./detail.js')
const { resetDetailBudget, setDetailBudget } = await import('./runner.js')

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const finish = async (id: string) => {
  calls.release.get(id)!()
  // The run settles, then the queue takes the next one.
  for (let i = 0; i < 5; i++) await tick()
}

describe('warming detail', () => {
  beforeAll(() => {
    process.env.DATABASE_URL ??= 'postgres://localhost/unused'
    process.env.NODE_ENV = 'test'
    resetConfig()
    setDetailBudget(1000)
  })
  beforeEach(() => {
    calls.albums.length = 0
    calls.artists.length = 0
    calls.stubs.clear()
    setDetailWarming(false)
  })
  afterAll(() => {
    setDetailWarming(false)
    resetDetailBudget()
  })

  it('does nothing under test unless switched on', async () => {
    warmArtist('r0')
    calls.stubs.add('a0')
    await warmAlbums(['a0'])
    expect(calls.artists).toEqual([])
    expect(calls.albums).toEqual([])
  })

  it('starts an artist run a page then joins, and caps how many run at once', async () => {
    setDetailWarming(true)
    warmArtist('r1')
    warmArtist('r1')
    warmArtist('r2')
    warmArtist('r3')
    expect(calls.artists).toEqual(['r1', 'r2'])
    await finish('r1')
    await finish('r2')
    warmArtist('r3')
    expect(calls.artists).toEqual(['r1', 'r2', 'r3'])
    await finish('r3')
  })

  it('warms only albums without a track list, two at a time, stopping at Deezer', async () => {
    setDetailWarming(true)
    for (const id of ['s1', 's2', 's3', 's4']) calls.stubs.add(id)
    await warmAlbums(['s1', 'full', 's2', 's3', 's1'])
    expect(calls.albums).toEqual([{ id: 's1', quick: true }, { id: 's2', quick: true }])
    // A newer page's albums go before what is still queued.
    await warmAlbums(['s4'])
    await finish('s1')
    expect(calls.albums.map((one) => one.id)).toEqual(['s1', 's2', 's4'])
    await finish('s2')
    await finish('s4')
    expect(calls.albums.map((one) => one.id)).toEqual(['s1', 's2', 's4', 's3'])
    await finish('s3')

    // Each is warmed once; a page asks again without the queue asking providers again.
    await warmAlbums(['s1', 's2', 's3', 's4'])
    expect(calls.albums).toHaveLength(4)
  })

  it('lets a page join a warm-up of the album it opens', async () => {
    setDetailWarming(true)
    calls.stubs.add('s5')
    await warmAlbums(['s5'])
    const page = ensureAlbumDetail('s5')
    await tick()
    expect(calls.albums).toEqual([{ id: 's5', quick: true }])
    await finish('s5')
    expect(await page).toBe(true)
  })
})
