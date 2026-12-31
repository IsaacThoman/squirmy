import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { db } from '../../database/client.js'
import { mediaFiles, playlistItems, recordings, versionPicks } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { createFile } from '../../test/catalog.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist, createLibraryRoot, createUser } from '../../test/factories.js'
import { exportPlaylist, importPlaylist } from './playlist-files.js'
import { createPlaylist, getPlaylist } from './playlists.js'

vi.mock('../../realtime/index.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../realtime/index.js')>(),
  invalidate: vi.fn(async () => {}),
  publishChanges: vi.fn(async () => {}),
}))

describe('playlist files', () => {
  useTestDatabase()

  it('imports absolute and relative paths across roots including trailing slashes and unmatched prefixes', async () => {
    const user = await createUser()
    const artist = await createArtist({ name: 'Root Runner' })
    const album = await createAlbum({
      artist, title: 'Multi Root',
      tracks: [{ title: 'First Track' }, { title: 'Second, Track' }, { title: 'Relative Track' }],
    })
    const rootA = await createLibraryRoot({ path: `/tmp/squirmy-root-a-${newId()}` })
    const rootB = await createLibraryRoot({ path: `/tmp/squirmy-root-b-${newId()}/` })
    const [first, second, third] = album.tracks.map((track) => track.recordingId)

    await createFile({ rootId: rootA.id, recordingId: first!, albumId: album.albumId, relPath: 'Artist/01 First.flac' })
    await createFile({ rootId: rootB.id, recordingId: second!, albumId: album.albumId, relPath: 'Artist/02 Second, Track.flac' })
    await createFile({ rootId: rootA.id, recordingId: third!, albumId: album.albumId, relPath: 'Artist/03 Relative.flac' })

    const m3u = [
      '#EXTM3U',
      `${rootA.path}/Artist/01 First.flac`,
      `${rootB.path.replace(/\/+$/, '')}/Artist/02 Second, Track.flac`,
      'Artist/03 Relative.flac',
      '/nonexistent/root/missing.flac',
      '',
    ].join('\n')

    const result = await importPlaylist(user.id, 'Roots.m3u8', new TextEncoder().encode(m3u))
    expect(result.matched).toBe(3)
    expect(result.unmatched).toEqual([{ line: 5, text: '/nonexistent/root/missing.flac' }])
    const detail = await getPlaylist(user.id, result.playlist.id)
    expect(detail.items.map((item) => item.track.id)).toEqual([first, second, third])
  })

  it('matches a song whichever edition the file or the library names', async () => {
    const user = await createUser()
    const artist = await createArtist({ name: 'Mara Finch' })
    const root = await createLibraryRoot()
    const own = async (title: string, tracks: string[]) => {
      const album = await createAlbum({ artist, title, tracks: tracks.map((track) => ({ title: track })) })
      for (const { recordingId } of album.tracks) {
        await createFile({ rootId: root.id, recordingId, albumId: album.albumId, relPath: `${newId()}.flac` })
      }
      return album.tracks.map((track) => track.recordingId)
    }
    const [lowTide, ropes, both, bothRemaster, cleanSong] = await own('Harbour', [
      'Low Tide', 'Ropes - 2011 Remaster', 'Two Bells', 'Two Bells - Remastered 2009', 'Clear Sky (Clean)',
    ])
    // Another song of one name on a compilation: the album in the file decides.
    const [compiled] = await own('Collected', ['Low Tide'])
    // The catalog lists the remaster too, without a file.
    await createAlbum({ artist, title: 'Ropes', tracks: [{ title: 'Ropes - Remastered 2009' }] })

    const csv = [
      'Track Name,Artist Name(s),Album Name',
      'Low Tide - Remastered 2009,Mara Finch,Harbour (Remastered)',
      'Low Tide (2009 Remaster),Mara Finch,Collected',
      'Ropes,Mara Finch,',
      'Ropes - Remastered 2009,Mara Finch,',
      'Two Bells,Mara Finch,',
      'Two Bells - Remastered 2009,Mara Finch,',
      'Clear Sky (Clean) - 2011 Remaster,Mara Finch,',
    ].join('\n')
    const result = await importPlaylist(user.id, 'Editions.csv', new TextEncoder().encode(csv))
    expect(result.unmatched).toEqual([])
    const detail = await getPlaylist(user.id, result.playlist.id)
    expect(detail.items.map((item) => item.track.id)).toEqual([lowTide, compiled, ropes, ropes, both, bothRemaster, cleanSong])
  })

  it('matches a remastered label beside a path, and keeps other versions of a song apart', async () => {
    const user = await createUser()
    const artist = await createArtist({ name: 'Mara Finch' })
    const root = await createLibraryRoot()
    const album = await createAlbum({ artist, title: 'Harbour', tracks: [{ title: 'Low Tide' }, { title: 'Night Ferry (Live)' }, { title: 'Fog Bell' }] })
    for (const [i, { recordingId }] of album.tracks.entries()) {
      await createFile({ rootId: root.id, recordingId, albumId: album.albumId, relPath: `Harbour/${i + 1}.flac` })
    }
    const others = [
      'Low Tide - Live', 'Low Tide - Live / Remastered 2009', 'Low Tide (Acoustic)', 'Low Tide - Demo', 'Low Tide - 2009 Remix', 'Low Tide (Mono)',
      'Low Tide (Clean)', 'Low Tide - Part 2', 'Night Ferry - Remastered 2009', 'Fog',
    ]
    const m3u = [
      '#EXTM3U', '#EXTINF:200,Mara Finch - Low Tide - Remastered 2009', 'Harbour/1.flac',
      '#EXTINF:200,Mara Finch - Night Ferry (Live) [2009 Remaster]', 'elsewhere/2.flac',
      ...others.flatMap((title) => [`#EXTINF:200,Mara Finch - ${title}`, 'elsewhere/x.flac']),
    ].join('\n')
    const result = await importPlaylist(user.id, 'Versions.m3u8', new TextEncoder().encode(m3u))
    expect(result.unmatched.map((entry) => entry.text)).toEqual(others.map((title) => `Mara Finch - ${title}`))
    const detail = await getPlaylist(user.id, result.playlist.id)
    expect(detail.items.map((item) => item.track.id)).toEqual(album.tracks.slice(0, 2).map((track) => track.recordingId))
  })

  it('exports playlists with access checks, redirects, null album fallback and version picks', async () => {
    const owner = await createUser()
    const outsider = await createUser()
    const artist = await createArtist({ name: 'Export Act' })
    const album = await createAlbum({
      artist, title: 'Export LP',
      tracks: [{ title: 'Main Song', durationMs: 215_000 }, { title: 'No Album Context', durationMs: 180_000 }],
    })
    const loser = await createAlbum({ artist, title: 'Merged Away', tracks: [{ title: 'Old Copy' }] })
    const root = await createLibraryRoot()
    const [main, fallback] = album.tracks

    // Two copies of main song: higher-bitrate lossless and a lossy copy that the user explicitly picked.
    await db.insert(mediaFiles).values([
      {
        id: newId(), rootId: root.id, recordingId: main!.recordingId, albumId: album.albumId, releaseId: album.releaseId,
        relPath: 'Export/01 Main.flac', size: 1_000_000, mtime: new Date(), container: 'flac', codec: 'flac',
        lossless: true, bitrate: 950_000, durationMs: 215_000, probeStage: 1,
      },
      {
        id: newId(), rootId: root.id, recordingId: main!.recordingId, albumId: album.albumId, releaseId: album.releaseId,
        relPath: 'Export/01 Main.mp3', size: 500_000, mtime: new Date(), container: 'mp3', codec: 'mp3',
        lossless: false, bitrate: 256_000, durationMs: 215_000, probeStage: 1,
      },
      {
        id: newId(), rootId: root.id, recordingId: fallback!.recordingId, albumId: album.albumId, releaseId: album.releaseId,
        relPath: 'Export/02 Fallback.flac', size: 1_000_000, mtime: new Date(), container: 'flac', codec: 'flac',
        lossless: true, bitrate: 900_000, durationMs: 180_000, probeStage: 1,
      },
    ])
    await db.insert(versionPicks).values({
      userId: owner.id, entityType: 'recording', entityId: main!.recordingId, releaseId: album.releaseId, tier: 'lossy',
    })
    // Point loser at main to verify redirect handling, and clear duration_ms on fallback recording to test release_tracks fallback.
    await db.update(recordings).set({ mergedIntoId: main!.recordingId }).where(eq(recordings.id, loser.tracks[0]!.recordingId))
    await db.update(recordings).set({ durationMs: null }).where(eq(recordings.id, fallback!.recordingId))

    const created = await createPlaylist(owner.id, { name: 'Private Export', description: 'Notes', isPublic: false })
    await db.insert(playlistItems).values([
      { id: newId(), playlistId: created.id, position: 0, recordingId: loser.tracks[0]!.recordingId, albumId: album.albumId, addedBy: owner.id },
      { id: newId(), playlistId: created.id, position: 1, recordingId: fallback!.recordingId, albumId: null, addedBy: owner.id },
    ])

    await expect(exportPlaylist(outsider.id, created.id, 'json')).rejects.toMatchObject({ code: 'playlist_not_found' })

    const parsed = JSON.parse(await exportPlaylist(owner.id, created.id, 'json')) as {
      name: string
      description: string | null
      tracks: { id: string; artist: string; title: string; album: string | null; durationMs: number; path: string | null }[]
    }
    expect(parsed).toEqual({
      name: 'Private Export',
      description: 'Notes',
      tracks: [
        { id: main!.recordingId, artist: 'Export Act', title: 'Main Song', album: 'Export LP', durationMs: 215_000, path: 'Export/01 Main.mp3' },
        { id: fallback!.recordingId, artist: 'Export Act', title: 'No Album Context', album: 'Export LP', durationMs: 180_000, path: 'Export/02 Fallback.flac' },
      ],
    })

    const m3u = await exportPlaylist(owner.id, created.id, 'm3u8')
    expect(m3u).toContain('./Export/01 Main.mp3')
    expect(m3u).toContain('./Export/02 Fallback.flac')
    const xspf = await exportPlaylist(owner.id, created.id, 'xspf')
    expect(xspf).toContain('<album>Export LP</album>')
    expect(xspf).toContain('<duration>180000</duration>')
  })
})
