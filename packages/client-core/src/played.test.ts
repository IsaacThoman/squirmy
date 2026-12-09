import { LIKED_SONGS_ID, type AlbumSummary, type ArtistSummary, type HomeResponse, type LibraryItem, type MixSummary, type Page, type PlaylistSummary } from '@squirmy/contracts'
import { describe, expect, it } from 'vitest'
import { JUMP_BACK_IN } from './home.js'
import {
  albumSummaryOf, artistSummaryOf, JUMP_BACK_IN_LIMIT, mixSummaryOf, playedCollection, playlistSummaryOf,
  reorderJumpBackIn, reorderLibraryItems,
} from './played.js'

const album = (id: string, availability: AlbumSummary['availability'] = 'full'): AlbumSummary => ({
  id, mbid: null, title: `Album ${id}`, artistCredit: 'Artist', artists: [], year: 2024, type: 'album',
  artwork: null, availability, trackCount: 10, ownedTrackCount: availability === 'none' ? 0 : 10,
})

const artist = (id: string): ArtistSummary => ({
  id, mbid: null, name: `Artist ${id}`, image: null, inLibrary: true, blocked: false,
})

const playlist = (id: string): PlaylistSummary => ({
  id, name: `Playlist ${id}`, description: null, ownerId: 'u1', ownerName: 'User', isPublic: false,
  trackCount: 5, durationMs: 600_000, artworks: [], updatedAt: '2026-12-01T00:00:00.000Z',
})

const mix = (id: string): MixSummary => ({
  id, name: `Mix ${id}`, description: 'Desc', artworks: [], trackCount: 20, durationMs: 3_600_000,
  generatedAt: '2026-12-01T00:00:00.000Z', seed: null, liked: false, custom: false,
})

describe('playedCollection', () => {
  it('maps album, artist, playlist, mix and liked contexts and ignores non-collection contexts', () => {
    expect(playedCollection(null)).toBeNull()
    expect(playedCollection(undefined)).toBeNull()
    expect(playedCollection({ type: 'liked', id: null, title: 'Liked Songs' })).toEqual({ kind: 'liked', id: LIKED_SONGS_ID })
    expect(playedCollection({ type: 'album', id: 'a1', title: 'A1' })).toEqual({ kind: 'album', id: 'a1' })
    expect(playedCollection({ type: 'artist', id: 'ar1', title: 'Ar1' })).toEqual({ kind: 'artist', id: 'ar1' })
    expect(playedCollection({ type: 'playlist', id: 'p1', title: 'P1' })).toEqual({ kind: 'playlist', id: 'p1' })
    expect(playedCollection({ type: 'mix', id: 'm1', title: 'M1' })).toEqual({ kind: 'mix', id: 'm1' })
    expect(playedCollection({ type: 'album', id: null, title: 'Missing' })).toBeNull()
    expect(playedCollection({ type: 'search', id: null, title: 'jazz' })).toBeNull()
    expect(playedCollection({ type: 'other', id: 'on-repeat', title: 'Most played' })).toBeNull()
  })
})

describe('reorderLibraryItems', () => {
  const itemAlbum = (id: string, pinned = false): LibraryItem => ({ kind: 'album', album: album(id), playedAt: null, pinned })
  const itemLiked = (pinned = false): LibraryItem => ({ kind: 'liked', playedAt: null, pinned })
  const itemPlaylist = (id: string, pinned = false): LibraryItem => ({ kind: 'playlist', playlist: playlist(id), playedAt: null, pinned })

  it('moves an unpinned played collection right after pinned items, even across pages', () => {
    const pages: Page<LibraryItem>[] = [
      { items: [itemPlaylist('p-pin', true), itemAlbum('a1'), itemAlbum('a2')], nextCursor: 'c1' },
      { items: [itemAlbum('a3'), itemLiked()], nextCursor: null },
    ]
    const next = reorderLibraryItems(pages, { type: 'liked', id: null, title: 'Liked Songs' }, '2026-12-08T00:00:00.000Z')
    expect(next).not.toBe(pages)
    expect(next[0]!.items.map(item => (item.kind === 'album' ? item.album.id : item.kind === 'playlist' ? item.playlist.id : item.kind)))
      .toEqual(['p-pin', 'liked', 'a1', 'a2'])
    expect(next[0]!.items[1]!.playedAt).toBe('2026-12-08T00:00:00.000Z')
    expect(next[1]!.items.map(item => (item.kind === 'album' ? item.album.id : item.kind))).toEqual(['a3'])
  })

  it('reorders within the same page and leaves untouched pages identical', () => {
    const page2: Page<LibraryItem> = { items: [itemAlbum('a3')], nextCursor: null }
    const pages: Page<LibraryItem>[] = [
      { items: [itemAlbum('a1'), itemAlbum('a2')], nextCursor: 'c1' },
      page2,
    ]
    const next = reorderLibraryItems(pages, { type: 'album', id: 'a2', title: 'Album a2' }, '2026-12-08T00:00:00.000Z')
    expect(next[0]!.items.map(item => (item.kind === 'album' ? item.album.id : item.kind))).toEqual(['a2', 'a1'])
    expect(next[1]).toBe(page2)
  })

  it('updates timestamps in place for pinned and first unpinned items and ignores anything outside the library', () => {
    const at = '2026-12-08T00:00:00.000Z'
    const pages: Page<LibraryItem>[] = [
      { items: [itemPlaylist('p-pin', true), itemAlbum('a1'), itemAlbum('a2')], nextCursor: null },
    ]
    const first = reorderLibraryItems(pages, { type: 'album', id: 'a1', title: 'A1' }, at)
    expect(first[0]?.items).toEqual([itemPlaylist('p-pin', true), { ...itemAlbum('a1'), playedAt: at }, itemAlbum('a2')])
    const pinned = reorderLibraryItems(first, { type: 'playlist', id: 'p-pin', title: 'Pinned' }, at)
    expect(pinned[0]?.items).toEqual([{ ...itemPlaylist('p-pin', true), playedAt: at }, { ...itemAlbum('a1'), playedAt: at }, itemAlbum('a2')])
    expect(reorderLibraryItems(pinned, { type: 'playlist', id: 'p-pin', title: 'Pinned' }, at)).toBe(pinned)
    expect(reorderLibraryItems(pages, { type: 'album', id: 'outside', title: 'Outside' }, '2026-12-08T00:00:00.000Z')).toBe(pages)
  })
})

describe('reorderJumpBackIn', () => {
  it('creates the rail when the first collection plays, the way the server does', () => {
    const other: HomeResponse = { sections: [{ kind: 'albums', id: 'recently-added', title: 'New on this server', albums: [album('a1')] }] }
    const next = reorderJumpBackIn(other, { type: 'album', id: 'a1', title: 'A1' })
    expect(next.sections).toEqual([
      { kind: 'items', id: JUMP_BACK_IN, title: 'Jump back in', items: [{ kind: 'album', album: album('a1') }] },
      ...other.sections,
    ])
  })

  const baseHome = (): HomeResponse => ({
    sections: [
      {
        kind: 'items',
        id: JUMP_BACK_IN,
        title: 'Jump back in',
        items: [{ kind: 'album', album: album('a1') }, { kind: 'playlist', playlist: playlist('p1') }],
      },
      { kind: 'albums', id: 'recently-added', title: 'New on this server', albums: [album('a2'), album('a-none', 'none')] },
      { kind: 'artists', id: 'top-artists', title: 'Your top artists', artists: [artist('ar1')] },
      { kind: 'tracks', id: 'on-repeat', title: 'Most played', tracks: [], mix: mix('m-repeat') },
    ],
  })

  it('moves an existing Jump back in item to the front and is a no-op when already first', () => {
    const home = baseHome()
    expect(reorderJumpBackIn(home, { type: 'album', id: 'a1', title: 'Album a1' })).toBe(home)

    const next = reorderJumpBackIn(home, { type: 'playlist', id: 'p1', title: 'Playlist p1' })
    expect(next.sections[0]).toMatchObject({
      id: JUMP_BACK_IN,
      items: [{ kind: 'playlist', playlist: { id: 'p1' } }, { kind: 'album', album: { id: 'a1' } }],
    })
    // Unchanged rails keep identity.
    expect(next.sections[1]).toBe(home.sections[1])
  })

  it('prepends items found on other Home rails, Liked Songs, or via resolveItem, and caps at JUMP_BACK_IN_LIMIT', () => {
    const home = baseHome()
    // From another Home rail (recently-added)
    const fromRail = reorderJumpBackIn(home, { type: 'album', id: 'a2', title: 'Album a2' })
    expect(fromRail.sections[0]).toMatchObject({
      items: [{ kind: 'album', album: { id: 'a2' } }, { kind: 'album', album: { id: 'a1' } }, { kind: 'playlist', playlist: { id: 'p1' } }],
    })
    // From a tracks section's mix
    const fromMix = reorderJumpBackIn(home, { type: 'mix', id: 'm-repeat', title: 'Most played' })
    expect(fromMix.sections[0]).toMatchObject({
      items: [{ kind: 'mix', mix: { id: 'm-repeat' } }, { kind: 'album', album: { id: 'a1' } }, { kind: 'playlist', playlist: { id: 'p1' } }],
    })
    // Liked Songs needs no summary
    const liked = reorderJumpBackIn(home, { type: 'liked', id: null, title: 'Liked Songs' })
    expect(liked.sections[0]).toMatchObject({ items: [{ kind: 'liked' }, { kind: 'album', album: { id: 'a1' } }, { kind: 'playlist', playlist: { id: 'p1' } }] })
    // Unplayable album is skipped
    expect(reorderJumpBackIn(home, { type: 'album', id: 'a-none', title: 'Unplayable' })).toBe(home)
    // Resolved from external cache, and capped at JUMP_BACK_IN_LIMIT
    const fullHome: HomeResponse = {
      sections: [{
        kind: 'items',
        id: JUMP_BACK_IN,
        title: 'Jump back in',
        items: Array.from({ length: JUMP_BACK_IN_LIMIT }, (_, index) => ({ kind: 'album' as const, album: album(`a${index}`) })),
      }],
    }
    const capped = reorderJumpBackIn(fullHome, { type: 'album', id: 'fresh', title: 'Fresh' }, () => ({ kind: 'album', album: album('fresh') }))
    const items = capped.sections[0]!.kind === 'items' ? capped.sections[0]!.items : []
    expect(items).toHaveLength(JUMP_BACK_IN_LIMIT)
    expect(items[0]).toEqual({ kind: 'album', album: album('fresh') })
  })

  it('strips detail fields down to summaries', () => {
    expect(Object.keys(albumSummaryOf({ ...album('a1'), discs: [] } as AlbumSummary))).not.toContain('discs')
    expect(Object.keys(artistSummaryOf({ ...artist('ar1'), topTracks: [] } as ArtistSummary))).not.toContain('topTracks')
    expect(Object.keys(playlistSummaryOf({ ...playlist('p1'), items: [] } as PlaylistSummary))).not.toContain('items')
    expect(Object.keys(mixSummaryOf({ ...mix('m1'), tracks: [] } as MixSummary))).not.toContain('tracks')
  })
})
