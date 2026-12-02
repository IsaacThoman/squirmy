import { describe, expect, it } from 'vitest'
import { entriesForChanges, entriesForKeys } from './log.js'
import { libraryChange } from './rows.js'

const id = '0190d3a6-0000-7000-8000-000000000000'

describe('sync log mappings', () => {
  it('maps precise entity keys and the scopes that affect the synced library', () => {
    expect(entriesForKeys([
      ['album', id, 'detail'], ['artist', id, 'releases'], ['track', id], ['playlists', id],
      ['playlists'], ['playlists', 'list'], ['playlists', 'folders'],
      ['library', 'tracks'], ['likes', 'track'], ['album'], ['artist'], ['track'],
      ['home'], ['search'], ['me'], ['settings'], ['admin'], ['history'], ['wants'], ['lyrics'], ['uploads'],
      ['track', 'broken'], ['playlists', 'people'],
    ])).toEqual([
      { entity: 'album', id }, { entity: 'artist', id }, { entity: 'track', id }, { entity: 'playlist', id },
      { entity: 'playlists' }, { entity: 'playlists' }, { entity: 'playlists' },
      { entity: 'library' }, { entity: 'likes' }, { entity: 'resync' }, { entity: 'resync' }, { entity: 'resync' },
    ])
  })

  it('maps each kind of entity change', () => {
    expect(entriesForChanges([
      { kind: 'availability', tracks: [{ id, availability: 'server' }], albums: [{ id, availability: 'full', trackCount: 1, ownedTrackCount: 1 }] },
      { kind: 'patch', entity: 'track', id, fields: { rating: 4 } },
      { kind: 'updated', entity: 'artist', ids: [id] },
      { kind: 'deleted', entity: 'playlist', ids: [id] },
    ])).toEqual([
      { entity: 'track', id }, { entity: 'album', id }, { entity: 'track', id }, { entity: 'artist', id }, { entity: 'playlist', id },
    ])
  })
})

describe('library changes', () => {
  const library = {
    hash: 'p.l.r.t.a.y.d', pins: [id], playedAt: {},
    order: { played: [id], recent: [id], title: [id], artist: [id], year: [id] },
  }

  it('sends only the parts whose hash differs', () => {
    expect(libraryChange(library, 'p.L.R.t.a.y.d')).toEqual({ hash: library.hash, order: { played: [id], recent: [id] } })
    expect(libraryChange(library, 'P.l.r.t.a.y.D')).toEqual({ hash: library.hash, pins: [id], playedAt: {}, order: {} })
    expect(libraryChange(library, library.hash)).toBeNull()
  })

  it('sends every part to a client whose hash it cannot read', () => {
    expect(libraryChange(library, undefined)).toEqual({ ...library })
    expect(libraryChange(library, 'an older hash')).toEqual({ ...library })
  })
})
