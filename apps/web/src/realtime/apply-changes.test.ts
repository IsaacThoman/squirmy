import { queryKeys } from '@squirmy/contracts/runtime'
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { applyChanges, queryMayContainEntities } from './apply-changes'

describe('queryMayContainEntities', () => {
  it('skips non-catalog and mismatched entity queries while keeping matching and custom keys', () => {
    const trackOnly = new Set(['track'] as const)
    const albumOnly = new Set(['album'] as const)
    const artistOnly = new Set(['artist'] as const)
    const playlistOnly = new Set(['playlist'] as const)
    const mixOnly = new Set(['mix'] as const)

    expect(queryMayContainEntities(queryKeys.me(), trackOnly)).toBe(false)
    expect(queryMayContainEntities(queryKeys.settings(), trackOnly)).toBe(false)
    expect(queryMayContainEntities(queryKeys.lyrics('t1'), trackOnly)).toBe(false)
    expect(queryMayContainEntities(queryKeys.playlistFolders(), playlistOnly)).toBe(false)
    expect(queryMayContainEntities(queryKeys.albumFormats('a1'), albumOnly)).toBe(false)
    expect(queryMayContainEntities(queryKeys.mixRuns('m1'), mixOnly)).toBe(false)

    // Track changes skip album/artist/collection-list/playlist-list/mix-list queries.
    expect(queryMayContainEntities([...queryKeys.libraryAlbums(), 'recent'], trackOnly)).toBe(false)
    expect(queryMayContainEntities([...queryKeys.libraryArtists(), 'recent'], trackOnly)).toBe(false)
    expect(queryMayContainEntities([...queryKeys.libraryItems(), 'recent'], trackOnly)).toBe(false)
    expect(queryMayContainEntities(queryKeys.playlists(), trackOnly)).toBe(false)
    expect(queryMayContainEntities(queryKeys.customMixes(), trackOnly)).toBe(false)
    expect(queryMayContainEntities([...queryKeys.likes(), 'mix'], trackOnly)).toBe(false)

    // Track changes keep queries that can carry tracks.
    expect(queryMayContainEntities([...queryKeys.libraryTracks(), 'recent'], trackOnly)).toBe(true)
    expect(queryMayContainEntities(queryKeys.playlist('p1'), trackOnly)).toBe(true)
    expect(queryMayContainEntities(queryKeys.album('a1'), trackOnly)).toBe(true)
    expect(queryMayContainEntities(queryKeys.home(), trackOnly)).toBe(true)
    expect(queryMayContainEntities([...queryKeys.search(), 'combined', 'foo'], trackOnly)).toBe(true)
    expect(queryMayContainEntities([...queryKeys.likes(), 'track'], trackOnly)).toBe(true)

    // Single-track patches skip other track detail queries.
    const patches = new Map([['t1', { liked: true }]])
    expect(queryMayContainEntities([...queryKeys.track('t1'), null], trackOnly, patches)).toBe(true)
    expect(queryMayContainEntities([...queryKeys.track('t2'), null], trackOnly, patches)).toBe(false)

    // Artist changes still reach album and track queries where nested artist summaries live.
    expect(queryMayContainEntities([...queryKeys.libraryAlbums(), 'recent'], artistOnly)).toBe(true)
    expect(queryMayContainEntities([...queryKeys.libraryTracks(), 'recent'], artistOnly)).toBe(true)
    expect(queryMayContainEntities(queryKeys.blockedArtists(), artistOnly)).toBe(true)

    // Unknown/custom query keys default to included.
    expect(queryMayContainEntities(['custom-list'], trackOnly)).toBe(true)
  })
})

describe('applyChanges', () => {
  it('updates a track summary cached under a merged id and a specific album', () => {
    const client = new QueryClient()
    const key = [...queryKeys.track('old-id'), 'album-id']
    client.setQueryData(key, { id: 'canonical-id', liked: false })

    applyChanges(client, [{ kind: 'patch', entity: 'track', id: 'canonical-id', fields: { liked: true } }])

    expect(client.getQueryData(key)).toEqual({ id: 'canonical-id', liked: true })
  })

  it('patches matching queries without walking unrelated large lists', () => {
    const client = new QueryClient()
    let albumsRead = 0
    const albumsProxy = new Proxy({ items: [{ id: 'a1', title: 'Album' }] }, {
      get(target, prop, receiver) {
        albumsRead += 1
        return Reflect.get(target, prop, receiver)
      },
    })
    client.setQueryData([...queryKeys.libraryAlbums(), 'recent'], albumsProxy)
    client.setQueryData(queryKeys.playlist('p1'), { id: 'p1', items: [{ track: { id: 't1', liked: false } }] })

    applyChanges(client, [{ kind: 'patch', entity: 'track', id: 't1', fields: { liked: true } }])

    expect(albumsRead).toBe(0)
    expect(client.getQueryData(queryKeys.playlist('p1'))).toEqual({
      id: 'p1',
      items: [{ track: { id: 't1', liked: true } }],
    })
  })
})
