import { createMockProvider } from '@squirmy/adapter-mock'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { acquisitionJobs, albums, lyrics, playlistItems } from '../../database/schema.js'
import { jobs, startJobs } from '../../jobs/index.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createUser } from '../../test/factories.js'
import { subsonicClient, type SubsonicClient } from '../../test/subsonic-client.js'
import { createAppPassword } from '../auth/service.js'
import { updateAcquisitionPolicy } from '../acquisition/policy.js'
import { createProvider } from '../acquisition/providers.js'
import { recordMisses } from '../acquisition/misses.js'
import { storeImage } from '../artwork/store.js'
import { userdataModule } from '../userdata/index.js'
import { expectId } from './ids.js'

describe('Subsonic picks before delivery', () => {
  useTestDatabase()
  const secret = 'playlist-provider-secret'
  let app: FastifyInstance
  let client: SubsonicClient
  let provider: string
  const mock = createMockProvider({ secret })

  beforeAll(async () => {
    await userdataModule.jobs!(jobs)
    await startJobs({ work: false })
    app = await buildApp()
    const user = await createUser({ role: 'admin', explicitRestricted: true })
    client = subsonicClient(app, { username: user.username, secret: (await createAppPassword(user.id, 'player')).secret! })
    provider = (await createProvider({ name: 'Mock', baseUrl: await mock.listen(), secret, enabled: true, priority: 0 })).id
    await updateAcquisitionPolicy({ subsonicOnDemand: true })
  })
  afterAll(async () => {
    await app.close()
    await mock.close()
  })

  it('uses the same visible slots for playlist counts, duplicate entries and indexed removal', async () => {
    const album = await createAlbum({ tracks: [
      { title: 'Unavailable' }, { title: 'Restricted', explicit: true }, { title: 'Covered', durationMs: 4000 },
    ] })
    const [miss, restricted, covered] = album.tracks.map((track) => track.recordingId) as [string, string, string]
    await recordMisses(db, provider, 'recording', [miss], 'No offer')
    const songId = [miss, restricted, covered, covered].map((id) => 'tr-' + id)
    const { playlist } = await client.json('createPlaylist', { name: 'Before delivery', songId })
    expect(playlist.entry.map((entry: { id: string }) => entry.id)).toEqual(songId.slice(2))
    expect(playlist).toMatchObject({ songCount: 2, duration: 8 })
    expect((await client.call('getPlaylists')).playlists.playlist).toContainEqual(expect.objectContaining({ id: playlist.id, songCount: 2, duration: 8 }))
    await client.json('updatePlaylist', { playlistId: playlist.id, songIndexToRemove: 0 })
    expect((await client.call('getPlaylist', { id: playlist.id })).playlist).toMatchObject({ songCount: 1, duration: 4 })
    const kept = await db.select().from(playlistItems).where(eq(playlistItems.playlistId, expectId(playlist.id, 'playlist').id)).orderBy(playlistItems.position)
    expect(kept.map((item) => item.recordingId)).toEqual([miss, restricted, covered])
    expect(await client.error('stream', { id: songId[0] })).toBe(70)
    expect(await client.error('download', { id: songId[1] })).toBe(50)
    expect(await db.select().from(acquisitionJobs)).toHaveLength(0)
  })

  it('serves track cover art and lyrics before delivery and queues a fetch when starred', async () => {
    const album = await createAlbum({ tracks: [{ title: 'Words before music' }] })
    const recording = album.tracks[0]!.recordingId
    const id = 'tr-' + recording
    const bytes = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#634556' } }).png().toBuffer()
    const art = await storeImage(bytes, { kind: 'cover', source: 'test' })
    await db.update(albums).set({ artworkAssetId: art.id }).where(eq(albums.id, album.albumId))
    await db.insert(lyrics).values({ recordingId: recording, plain: 'Quiet words', source: 'sidecar' })
    expect((await client.raw('getCoverArt', { id })).rawPayload).toEqual(bytes)
    expect((await client.call('getLyricsBySongId', { id })).lyricsList.structuredLyrics[0].line[0].value).toBe('Quiet words')
    expect(await db.select().from(acquisitionJobs)).toHaveLength(0)
    await client.call('star', { id, albumId: 'al-' + album.albumId })
    const requests = await db.execute<{ type: string }>(sql`select data->>'type' as type from pgboss.job where name = 'userdata.fetch-saved'`)
    expect(requests.map((row) => row.type).sort()).toEqual(['album', 'track'])
    expect((await client.call('getStarred2')).starred2.song ?? []).toEqual([])
  })
})
