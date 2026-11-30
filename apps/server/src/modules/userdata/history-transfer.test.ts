import { HistoryExportEntry, HistoryImport, HistoryImports, type HistoryImportSource } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { plays } from '../../database/schema.js'
import { drainJobs, jobs, startJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { body, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { userdataModule } from './index.js'

describe('history transfers', () => {
  useTestDatabase()
  let app: FastifyInstance
  let owner: Awaited<ReturnType<typeof signIn>>
  let other: Awaited<ReturnType<typeof signIn>>
  const read = (url: string, who = owner) => app.inject({ url: `/api/v1/me/${url}`, headers: who.headers })
  const exported = async (who = owner) => HistoryExportEntry.array().parse((await read('history/export?format=json', who)).json())

  async function upload(source: HistoryImportSource, file: string, data: string) {
    const form = new FormData()
    form.append('file', new Blob([data]), file)
    const request = new Response(form)
    const response = await app.inject({
      method: 'POST', url: `/api/v1/me/history/imports?source=${source}`,
      headers: { ...owner.headers, 'content-type': request.headers.get('content-type')! },
      payload: Buffer.from(await request.arrayBuffer()),
    })
    return body(response, HistoryImport, 202)
  }

  beforeAll(async () => {
    await userdataModule.jobs!(jobs)
    await startJobs({ work: true })
    app = await buildApp()
    owner = await signIn({ username: 'history-owner' })
    other = await signIn({ username: 'history-other' })
  })
  afterAll(async () => { await app?.close() })

  it('queues each format, disambiguates by album, deduplicates, and exports unmatched listens and skips privately', async () => {
    const artist = await createArtist({ name: 'Beyoncé' })
    const track = { title: 'Somewhere, "Again"', durationMs: 180_000 }
    const exact = await createAlbum({ artist, title: 'Overnight', tracks: [track] })
    await createAlbum({ artist, title: 'Live', tracks: [track] })
    const listen = (artist: string, name: string, timestamp: string) => ({
      listened_at: Date.parse(timestamp) / 1000,
      track_metadata: { artist_name: artist, track_name: name, release_name: 'Overnight' },
    })
    const first = listen('Beyonce', track.title, '2021-05-03T05:00:00Z')
    const second = listen('=Uncatalogued', 'With a\nline break', '2021-05-04T05:00:00Z')
    const before = await db.execute<{ count: number }>(sql`select count(*)::int from recordings`)
    const lb = await upload('listenbrainz', 'listens.json', JSON.stringify({ payload: { listens: [first, second, false] } }))
    const repeat = await upload('listenbrainz', '2021-05.jsonl', `${JSON.stringify(first)}\n${JSON.stringify(second)}\n`)
    const lbArray = await upload('listenbrainz', 'listens-array.json', JSON.stringify([first, second]))
    const csv = await upload('lastfm', 'scrobbles.csv', 'Timestamp,Artist,Track,Album\r\n"05 May 2021, 05:00","Beyonce","Somewhere, ""Again""","Overnight"\r\n')
    const spotify = await upload('spotify', 'endsong_0.json', JSON.stringify([{
      ts: '2021-05-06T05:00:04Z', ms_played: 4000, spotify_track_uri: 'spotify:track:123',
      master_metadata_track_name: track.title, master_metadata_album_artist_name: 'Beyonce', master_metadata_album_album_name: 'Overnight',
    }, { ts: '2021-05-08T00:00:00Z', ms_played: 500_000, episode_name: 'Podcast' }]))
    await drainJobs()

    const jobsById = new Map(body(await read('history/imports'), HistoryImports).items.map(job => [job.id, job]))
    expect(jobsById.get(lb.id)).toMatchObject({ status: 'completed', processed: 3, matched: 1, unmatched: 1, ignored: 1 })
    expect(jobsById.get(repeat.id)).toMatchObject({ status: 'completed', processed: 2, duplicates: 2 })
    expect(jobsById.get(lbArray.id)).toMatchObject({ status: 'completed', processed: 2, duplicates: 2 })
    expect(jobsById.get(csv.id)).toMatchObject({ status: 'completed', matched: 1 })
    expect(jobsById.get(spotify.id)).toMatchObject({ status: 'completed', matched: 1, ignored: 1 })
    expect(body(await read('history/imports', other), HistoryImports).items).toEqual([])
    expect(await db.execute(sql`select count(*)::int from recordings`)).toEqual(before)

    const json = await read('history/export?format=json')
    expect(json.headers['content-disposition']).toBe('attachment; filename="squirmy-history.json"')
    const entries = HistoryExportEntry.array().parse(json.json())
    // The ListenBrainz and Last.fm listens matched the album they named, not the live edition.
    expect(entries.filter(entry => entry.recordingId === exact.tracks[0]!.recordingId && !entry.skipped)
      .map(entry => [entry.source, entry.albumId])).toEqual(expect.arrayContaining([['listenbrainz', exact.albumId], ['lastfm', exact.albumId]]))
    expect(entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: track.title, source: 'lastfm', albumId: exact.albumId, completed: true, skipped: false }),
      expect.objectContaining({ title: track.title, source: 'spotify', startedAt: '2021-05-06T05:00:00.000Z', msPlayed: 4000, skipped: true }),
      expect.objectContaining({ artist: '=Uncatalogued', source: 'listenbrainz', recordingId: null, msPlayed: null }),
    ]))
    expect((await read('history/export?format=csv')).body).toContain(`"With a\nline break","'=Uncatalogued"`)
    expect((await read('history/export?format=json', other)).json()).not.toEqual(expect.arrayContaining([expect.objectContaining({ source: 'spotify' })]))
    expect((await app.inject({ url: '/api/v1/me/history/export' })).statusCode).toBe(401)
  })

  it('keeps a matched listen’s unknown album and an unmatched listen’s details', async () => {
    const artist = await createArtist({ name: 'June Avenue' })
    await createAlbum({ artist, title: 'First Edition', tracks: [{ title: 'Red Window' }] })
    const entry = (title: string, album: string, instant: string) => ({
      listened_at: Date.parse(instant) / 1000,
      track_metadata: { track_name: title, artist_name: artist.name, release_name: album },
    })
    await upload('listenbrainz', 'listens.json', JSON.stringify([
      entry('Unreleased Demo', 'Live Demos', '2019-01-01T08:00:00Z'),
      entry('Red Window', 'Expanded Edition', '2020-01-01T08:00:00Z'),
    ]))
    await drainJobs()

    expect(await exported()).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Red Window', artist: artist.name, album: 'Expanded Edition', recordingId: expect.any(String), albumId: null }),
      expect.objectContaining({ title: 'Unreleased Demo', artist: artist.name, album: 'Live Demos', recordingId: null, albumId: null }),
    ]))
  })

  it('keeps a failed job visible when an upload contains invalid JSON', async () => {
    const job = await upload('spotify', 'endsong.json', '[{"ts":')
    await drainJobs()
    expect(body(await read('history/imports'), HistoryImports).items.find(item => item.id === job.id))
      .toMatchObject({ status: 'failed', processed: 0, error: 'The file contains invalid JSON or CSV' })
  })

  it('streams all plays across page boundaries even if their timestamps collide', async () => {
    const viewer = await signIn()
    const album = await createAlbum()
    const recordingId = album.tracks[0]!.recordingId
    const startedAt = new Date('2023-04-15T12:30:00Z')
    await db.insert(plays).values(Array.from({ length: 1010 }, () => ({
      id: newId(), userId: viewer.id, recordingId, startedAt, contextType: 'album', contextId: album.albumId,
    })))
    const rows = (await read('history/export?format=json', viewer)).json<{ id: string; contextId: string }[]>()
    expect(rows).toHaveLength(1010)
    expect(new Set(rows.map(row => row.id)).size).toBe(1010)
    expect(rows[0]?.contextId).toBe(album.albumId)
  })
})
