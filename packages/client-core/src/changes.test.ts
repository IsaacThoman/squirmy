import { EntityChanges, queryKeys, type EntityChange } from '@squirmy/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { coverKeys, entityIds, mentionsAny, patchEntities, planChanges, RealtimeBatch } from './changes.js'

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

describe('patchEntities', () => {
  const results = {
    tracks: [
      { id: uuid(1), title: 'One', availability: 'on_demand', album: { id: uuid(9), title: 'A' } },
      { id: uuid(2), title: 'Two', availability: 'on_demand', album: null },
    ],
    albums: [{ id: uuid(9), title: 'A', availability: 'on_demand', ownedTrackCount: 0 }],
  }

  it('sets fields an object carries, in place, without moving anything', () => {
    const next = patchEntities(results, new Map([
      [uuid(2), { availability: 'none' }],
      [uuid(9), { availability: 'partial', ownedTrackCount: 1 }],
    ]))
    expect(next.tracks.map((track) => [track.id, track.availability])).toEqual([[uuid(1), 'on_demand'], [uuid(2), 'none']])
    expect(next.albums[0]).toMatchObject({ availability: 'partial', ownedTrackCount: 1 })
    // An album reference carries no availability, so it is left alone.
    expect(next.tracks[0]!.album).toBe(results.tracks[0]!.album)
    expect(next.tracks[0]).toBe(results.tracks[0])
  })

  it('returns the same data when nothing matched or nothing changed', () => {
    expect(patchEntities(results, new Map([[uuid(5), { availability: 'none' }]]))).toBe(results)
    expect(patchEntities(results, new Map([[uuid(1), { availability: 'on_demand' }]]))).toBe(results)
    expect(patchEntities(results, new Map())).toBe(results)
  })

  it('patches the copy a patch made, which it indexes afresh', () => {
    const once = patchEntities(results, new Map([[uuid(2), { availability: 'none' }]]))
    const twice = patchEntities(once, new Map([[uuid(9), { ownedTrackCount: 3 }]]))
    expect(twice.tracks[1]!.availability).toBe('none')
    expect(twice.albums[0]!.ownedTrackCount).toBe(3)
  })

  it('patches large arrays via index across consecutive updates and shared nested ids', () => {
    const items = Array.from({ length: 120 }, (_, i) => ({
      id: uuid(i + 1),
      liked: false,
      album: { id: uuid(1000 + (i % 10)), title: `Album ${i % 10}` },
    }))
    const data = { pages: [{ items }] }
    const p1 = patchEntities(data, new Map([[uuid(75), { liked: true }]]))
    expect(p1.pages[0]!.items[74]!.liked).toBe(true)
    expect(p1.pages[0]!.items[0]).toBe(items[0])
    const p2 = patchEntities(p1, new Map([[uuid(1004), { title: 'Updated' }]]))
    expect(p2.pages[0]!.items[4]!.album.title).toBe('Updated')
    expect(p2.pages[0]!.items[14]!.album.title).toBe('Updated')
    expect(p2.pages[0]!.items[74]!.album.title).toBe('Updated')
    expect(p2.pages[0]!.items[74]!.liked).toBe(true)
    expect(p2.pages[0]!.items[0]).toBe(items[0])
    // Changing an id re-indexes properly on subsequent patches.
    const p3 = patchEntities(p2, new Map([[uuid(1), { id: uuid(9999) }]]))
    const p4 = patchEntities(p3, new Map([[uuid(9999), { liked: true }]]))
    expect(p4.pages[0]!.items[0]!.liked).toBe(true)
  })

  it('patches a single occurrence after a repeated song in the same indexed batch', () => {
    const items = Array.from({ length: 64 }, (_, i) => ({ id: uuid(i === 0 ? 1 : i), blocked: false }))
    const next = patchEntities(items, new Map([
      [uuid(1), { blocked: true }],
      [uuid(2), { blocked: true }],
    ]))
    expect(next.slice(0, 3).map((item) => item.blocked)).toEqual([true, true, true])
    expect(next[3]).toBe(items[3])
  })

  it('reindexes nested replacements and removals through a large indexed array', () => {
    const parent = { id: uuid(100), children: [{ id: uuid(101), name: 'Old' }], featured: { id: uuid(102), name: 'Featured' } }
    const rows = [...Array.from({ length: 63 }, (_, i) => ({ id: uuid(i) })), parent]
    const old = { rows }
    const replaced = patchEntities(old, new Map([[parent.id, {
      children: [{ id: uuid(103), name: 'New' }], featured: null,
    }]]))
    expect(entityIds(replaced)).not.toContain(uuid(101))
    expect(entityIds(replaced)).not.toContain(uuid(102))
    const patched = patchEntities(replaced, new Map([[uuid(103), { name: 'Updated' }]]))
    expect(patched.rows[63]).toMatchObject({ children: [{ id: uuid(103), name: 'Updated' }], featured: null })
    expect(patched.rows[0]).toBe(rows[0])
  })
})

describe('entityIds', () => {
  it('lists every id at any depth, once per answer', () => {
    const answer = { pages: [{ items: [{ id: uuid(1), album: { id: uuid(2), artists: [{ id: uuid(3) }] } }] }], pageParams: [null] }
    const ids = entityIds(answer)
    expect([...ids].sort()).toEqual([uuid(1), uuid(2), uuid(3)])
    expect(entityIds(answer)).toBe(ids)
    expect(entityIds(null).size).toBe(0)
    expect(entityIds('text').size).toBe(0)
  })

  it('tells whether an answer names any of the ids', () => {
    const answer = [{ id: uuid(1) }, { id: uuid(2) }]
    expect(mentionsAny(answer, [uuid(5), uuid(2)])).toBe(true)
    expect(mentionsAny(answer, [uuid(5)])).toBe(false)
    expect(mentionsAny(undefined, [uuid(1)])).toBe(false)
    const largeSet = new Set(Array.from({ length: 200 }, (_, i) => uuid(1000 + i)))
    expect(mentionsAny(answer, largeSet)).toBe(false)
    largeSet.add(uuid(2))
    expect(mentionsAny(answer, largeSet)).toBe(true)
  })

  it('patches 50-item pages through the array index when patches outnumber cached ids', () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: uuid(i + 1), availability: 'on_demand' }))
    const page = { items, nextCursor: '50' }
    const patches = new Map(Array.from({ length: 500 }, (_, i) => [uuid(10_000 + i), { availability: 'none' }]))
    expect(patchEntities(page, patches)).toBe(page)
    patches.set(uuid(25), { availability: 'server' })
    const next = patchEntities(page, patches)
    expect(next.items[24]!.availability).toBe('server')
    expect(next.items[0]).toBe(page.items[0])
    expect(next.items[49]).toBe(page.items[49])
  })
})

describe('planChanges', () => {
  it('merges availability and patches by id, later values winning', () => {
    const changes: EntityChange[] = [
      { kind: 'availability', tracks: [{ id: uuid(1), availability: 'server' }], albums: [{ id: uuid(9), availability: 'full', trackCount: 1, ownedTrackCount: 1 }] },
      { kind: 'patch', entity: 'track', id: uuid(1), fields: { liked: true } },
      { kind: 'availability', tracks: [{ id: uuid(1), availability: 'none' }], albums: [] },
    ]
    const plan = planChanges(changes)
    expect(plan.patches.get(uuid(1))).toEqual({ availability: 'none', liked: true })
    expect(plan.patches.get(uuid(9))).toEqual({ availability: 'full', trackCount: 1, ownedTrackCount: 1 })
    expect(plan.fields).toEqual([{ entity: 'track', id: uuid(1), fields: { liked: true } }])
    expect(plan.refetch).toEqual([])
  })

  it('refetches updated pages and gives up deleted ones', () => {
    const plan = planChanges([
      { kind: 'updated', entity: 'album', ids: [uuid(9), uuid(9)] },
      { kind: 'updated', entity: 'playlist', ids: [uuid(3)] },
      { kind: 'deleted', entity: 'playlist', ids: [uuid(3)] },
    ])
    expect(plan.refetch).toEqual([queryKeys.album(uuid(9))])
    expect(plan.gone).toEqual([queryKeys.playlist(uuid(3))])
  })

  it('parses what the server sends', () => {
    expect(EntityChanges.parse({ changes: [{ kind: 'deleted', entity: 'playlist', ids: [uuid(3)] }] }).changes).toHaveLength(1)
  })
})

describe('coverKeys', () => {
  it('drops repeats and keys a shorter one covers', () => {
    expect(coverKeys([['library', 'albums'], ['home'], ['library'], ['home'], ['album', 'x']]))
      .toEqual([['home'], ['library'], ['album', 'x']])
  })

  it('handles empty keys, distinct primitive segment types, objects, and deep keys without collisions', () => {
    expect(coverKeys([])).toEqual([])
    expect(coverKeys([['only']])).toEqual([['only']])
    expect(coverKeys([['library', 'albums'], [], ['home']])).toEqual([[]])
    // Primitive types with identical stringification must stay distinct, while -0 matches 0.
    expect(coverKeys([
      ['k', 1], ['k', '1'], ['k', true], ['k', 'true'], ['k', null], ['k', 'null'],
      ['k', 0], ['k', -0], ['k', { sort: 'recent' }], ['k', { sort: 'recent' }, 'p1'],
    ])).toEqual([
      ['k', 1], ['k', '1'], ['k', true], ['k', 'true'], ['k', null], ['k', 'null'],
      ['k', 0], ['k', { sort: 'recent' }],
    ])
    // Keys deeper than 16 segments exercise the general length-sort fallback.
    const deepPrefix = Array.from({ length: 18 }, (_, i) => `seg-${i}`)
    const deepChild = [...deepPrefix, 'leaf']
    expect(coverKeys([deepChild, deepPrefix, deepPrefix])).toEqual([deepPrefix])
  })
})

describe('RealtimeBatch', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('hands a burst over once', () => {
    const flush = vi.fn()
    const batch = new RealtimeBatch(flush, 100)
    for (let n = 0; n < 20; n++) {
      batch.invalidate([['library'], ['album', uuid(n)]])
      batch.change([{ kind: 'availability', tracks: [{ id: uuid(n), availability: 'server' }], albums: [] }])
    }
    expect(flush).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(flush).toHaveBeenCalledTimes(1)
    const [{ keys, changes }] = flush.mock.calls[0]!
    expect(keys.get('refetch')).toHaveLength(21)
    expect(changes).toHaveLength(20)
    vi.advanceTimersByTime(1000)
    expect(flush).toHaveBeenCalledTimes(1)
  })
})
