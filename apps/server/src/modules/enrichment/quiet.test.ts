import { queryKeys } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '../../database/client.js'
import { startJobs } from '../../jobs/index.js'
import { artists } from '../../database/schema.js'
import { updateServerSettings } from '../../lib/settings.js'
import { invalidate } from '../../realtime/index.js'
import { useTestDatabase } from '../../test/database.js'
import { albumStub, artistRow, artistStub } from '../../test/enrichment-stubs.js'
import { createAlbum, createUser } from '../../test/factories.js'
import { useHttpFixtures } from '../../test/http.js'
import { artistDetail } from '../catalog/pages.js'
import { hydrateAlbum } from './album.js'
import { hydrateArtist } from './artist.js'
import { artistDetailRun } from './detail.js'
import { enrichAlbum } from './owned.js'

vi.mock('../../realtime/index.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../realtime/index.js')>(),
  invalidate: vi.fn(async () => {}),
}))

const announced = () => vi.mocked(invalidate).mock.calls.flatMap(([, keys]) => keys)

// With every source off (or failing), a run can only find nothing. Announcing it anyway had
// every open page read the artist again, and the read ran it again: a page refetched itself
// about ten times a second for as long as it was open.
describe('an enrichment run that finds nothing', () => {
  useTestDatabase()
  const http = useHttpFixtures('enrichment')
  let userId = ''

  beforeAll(async () => {
    await startJobs({ work: false })
    userId = (await createUser()).id
    await updateServerSettings({ musicBrainzEnabled: false, deezerEnabled: false, wikidataEnabled: false, coverArtArchiveEnabled: false })
  })
  afterAll(async () => {
    await updateServerSettings({ musicBrainzEnabled: true, deezerEnabled: true, wikidataEnabled: true, coverArtArchiveEnabled: true })
  })
  beforeEach(() => {
    vi.mocked(invalidate).mockClear()
    http.requests.length = 0
  })

  it('tells no one about an artist, and waits before trying again', async () => {
    const id = await artistStub({ name: 'Nobody Knows', mbid: '11111111-2222-4333-8444-0000000000a1', deezerId: 77 })
    // The first run moves the stub to level 1, which pages show.
    await hydrateArtist(id)
    expect(announced()).toEqual([queryKeys.artist(id)])
    const tried = (await artistRow(id)).fetchedAt
    expect(tried).toBeInstanceOf(Date)

    vi.mocked(invalidate).mockClear()
    // A page answers once the run has something to show; the run itself may go on, so it is waited for.
    await artistDetail(userId, id)
    await artistDetail(userId, id)
    await artistDetailRun(id)
    expect(announced()).toEqual([])
    // Not run again so soon.
    expect((await artistRow(id)).fetchedAt).toEqual(tried)

    // Later it is tried again, and still tells no one, having found nothing.
    await db.update(artists).set({ fetchedAt: new Date(Date.now() - 60 * 60_000) }).where(eq(artists.id, id))
    await artistDetail(userId, id)
    await artistDetailRun(id)
    expect((await artistRow(id)).fetchedAt!.getTime()).toBeGreaterThan(tried!.getTime())
    expect(announced()).toEqual([])
    expect(http.requests).toEqual([])
  })

  it('tells no one about an album', async () => {
    const { albumId } = await albumStub({ title: 'Quiet Record', artist: 'Nobody Knows', mbid: '11111111-2222-4333-8444-0000000000a2', deezerId: 78 })
    expect(await hydrateAlbum(albumId)).toBe(albumId)
    expect(announced()).toEqual([])
    expect(http.requests).toEqual([])
  })

  // The sweep retries an owned album whose source failed every half hour; each retry
  // refetched Home and the library of everyone who keeps it.
  it('tells no one about an owned album', async () => {
    const owned = await createAlbum({ title: 'Kept Record', mbid: '11111111-2222-4333-8444-0000000000a3', owned: true })
    await enrichAlbum(owned.albumId)
    expect(announced()).toEqual([])
    expect(http.requests).toEqual([])
  })
})
