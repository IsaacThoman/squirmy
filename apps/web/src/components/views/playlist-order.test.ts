import type { PlaylistItem } from '@squirmy/contracts'
import { describe, expect, it, vi } from 'vitest'
import { track } from '@/fixtures/catalog'
import { matches } from './library-state'
import { playlistOrder, playlistQueryKey, type PlaylistSort } from './playlist-order'

const item = (slug: string, title: string, artistCredit: string, album: string | null, addedAt: string, durationMs: number, disc = 1, position = 1): PlaylistItem => {
  const base = track(slug)
  return {
    itemId: `${base.id}-${title}`,
    addedAt,
    track: {
      ...base,
      title,
      artistCredit,
      durationMs,
      disc,
      position,
      album: album === null ? null : base.album && { ...base.album, title: album },
    },
  }
}

const items = [
  item('amber', 'Zebra', 'The Kites', 'Paper Sky', '2026-01-03T00:00:00.000Z', 200_000),
  item('static-bloom', 'apple', 'Mira Vale', 'Blue Hour', '2026-01-01T00:00:00.000Z', 100_000),
  item('night-swimming', 'Éclair', 'Björk', 'Homogenic', '2026-01-02T00:00:00.000Z', 300_000),
]

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
const sortable = (value: string) => value.replace(/^(the|a|an)\s+/i, '')
const referenceOrder = (list: readonly PlaylistItem[], query: string, sort: PlaylistSort): number[] => {
  const kept = list.flatMap((entry, index) => (!query.trim() || matches(query, entry.track.title, entry.track.artistCredit, entry.track.album?.title ?? '') ? [index] : []))
  if (sort === 'custom') return kept
  return kept.sort((a, b) => {
    const left = list[a]!
    const right = list[b]!
    let diff = 0
    if (sort === 'title') diff = collator.compare(sortable(left.track.title), sortable(right.track.title))
    else if (sort === 'artist') {
      diff = collator.compare(sortable(left.track.artistCredit), sortable(right.track.artistCredit))
        || collator.compare(left.track.album?.title ?? '', right.track.album?.title ?? '')
        || (left.track.disc ?? 0) - (right.track.disc ?? 0) || (left.track.position ?? 0) - (right.track.position ?? 0)
    } else if (sort === 'album') {
      diff = collator.compare(sortable(left.track.album?.title ?? ''), sortable(right.track.album?.title ?? ''))
        || (left.track.disc ?? 0) - (right.track.disc ?? 0) || (left.track.position ?? 0) - (right.track.position ?? 0)
    } else if (sort === 'added') diff = right.addedAt.localeCompare(left.addedAt)
    else if (sort === 'duration') diff = left.track.durationMs - right.track.durationMs
    return diff || a - b
  })
}

describe('playlistOrder', () => {
  it('keeps the playlist’s order until asked for another', () => {
    expect(playlistOrder(items, '', 'custom')).toEqual([0, 1, 2])
  })

  it('sorts by title, artist, album, date added and length', () => {
    expect(playlistOrder(items, '', 'title')).toEqual([1, 2, 0])
    // "The Kites" sorts under K.
    expect(playlistOrder(items, '', 'artist')).toEqual([2, 0, 1])
    expect(playlistOrder(items, '', 'album')).toEqual([1, 2, 0])
    expect(playlistOrder(items, '', 'added')).toEqual([0, 2, 1])
    expect(playlistOrder(items, '', 'duration')).toEqual([1, 0, 2])
  })

  it('finds songs by every word typed, ignoring case and accents, and sorts what it finds', () => {
    expect(playlistOrder(items, 'bjork', 'custom')).toEqual([2])
    expect(playlistOrder(items, 'eclair homo', 'custom')).toEqual([2])
    expect(playlistOrder(items, 'blue', 'title')).toEqual([1])
    expect(playlistOrder(items, 'nothing like it', 'custom')).toEqual([])
  })

  it('matches reference semantics across narrowing, widening, ties, accents, null albums, and all sorts', () => {
    const rich = [
      item('amber', 'The Zebra 10', 'Björk', 'Homogenic', '2026-01-03T00:00:00.000Z', 200_000, 1, 2),
      item('amber', 'The Zebra 2', 'Björk', 'Homogenic', '2026-01-03T00:00:00.000Z', 200_000, 1, 1),
      item('static-bloom', 'A Quiet Storm', 'Sigur Rós', 'Ágætis byrjun', '2026-01-05T00:00:00.000Z', 150_000, 2, 1),
      item('night-swimming', 'Éclair', 'Sigur Rós', null, '2026-01-04T00:00:00.000Z', 300_000, 1, 3),
      item('amber', 'An Encore', 'The Kites', 'The Blue Hour', '2026-01-01T00:00:00.000Z', 150_000, 1, 1),
    ]
    const sorts: PlaylistSort[] = ['custom', 'title', 'artist', 'album', 'added', 'duration']
    const queries = ['', '   ', '\u0301', 'b', 'bj', 'bjo', 'bjork', 'bjork ', 'bjork h', 'bjork', 's', 'sigur', 'sigur ros', 'eclair', 'e\u0301clair', 'zebra', 'nope']

    for (const sort of sorts) {
      for (const query of queries) {
        const result = playlistOrder(rich, query, sort)
        expect(result).toEqual(referenceOrder(rich, query, sort))
        // Mutating the returned array must not corrupt cached order or refinement state.
        result.reverse()
      }
    }
    expect(playlistQueryKey('  Éclair   HOMO ')).toBe('eclair homo')
    expect(playlistQueryKey('   ')).toBe('')
  })

  it('avoids repeated Unicode normalization and resorting while typing on stable items', () => {
    const unicodeItems = [
      item('night-swimming', 'Éclair', 'Björk', 'Homogenic', '2026-01-02T00:00:00.000Z', 300_000),
      item('static-bloom', 'Hoppípolla', 'Sigur Rós', 'Ágætis byrjun', '2026-01-03T00:00:00.000Z', 210_000),
      item('amber', 'Café del Mar', 'Ólafur Arnalds', 'Re:member', '2026-01-01T00:00:00.000Z', 180_000),
    ]
    const normalizeSpy = vi.spyOn(String.prototype, 'normalize')
    try {
      // Empty query does not normalize item text.
      expect(playlistOrder(unicodeItems, '', 'title')).toEqual([2, 0, 1])
      expect(normalizeSpy).not.toHaveBeenCalled()

      // First non-empty query normalizes each non-ASCII item once.
      expect(playlistOrder(unicodeItems, 'b', 'title')).toEqual([2, 0, 1])
      const afterFirstQuery = normalizeSpy.mock.calls.length
      expect(afterFirstQuery).toBe(unicodeItems.length)

      // Subsequent ASCII keystrokes reuse cached normalized item text (zero extra normalize calls).
      expect(playlistOrder(unicodeItems, 'bj', 'title')).toEqual([0])
      expect(playlistOrder(unicodeItems, 'bjo', 'title')).toEqual([0])
      expect(playlistOrder(unicodeItems, 'bjork', 'title')).toEqual([0])
      expect(playlistOrder(unicodeItems, 'sigur', 'title')).toEqual([1])
      expect(playlistOrder(unicodeItems, 'sigur', 'added')).toEqual([1])
      expect(normalizeSpy.mock.calls.length).toBe(afterFirstQuery)

      // A new items array reflects updated tracks immediately.
      const updated = [unicodeItems[2]!, unicodeItems[0]!]
      expect(playlistOrder(updated, 'bjork', 'custom')).toEqual([1])
    } finally {
      normalizeSpy.mockRestore()
    }
  })

  it('reuses cached sort orders and search text across non-ordering patches, and invalidates on metadata edits', () => {
    const base = [
      item('night-swimming', 'Éclair', 'Björk', 'Homogenic', '2026-01-02T00:00:00.000Z', 300_000),
      item('static-bloom', 'Hoppípolla', 'Sigur Rós', 'Ágætis byrjun', '2026-01-03T00:00:00.000Z', 210_000),
      item('amber', 'Café del Mar', 'Ólafur Arnalds', 'Re:member', '2026-01-01T00:00:00.000Z', 180_000),
    ]
    const normalizeSpy = vi.spyOn(String.prototype, 'normalize')
    try {
      expect(playlistOrder(base, 'bjork', 'title')).toEqual([0])
      expect(playlistOrder(base, '', 'title')).toEqual([2, 0, 1])
      expect(playlistOrder(base, '', 'artist')).toEqual([0, 2, 1])
      const warmNormalizes = normalizeSpy.mock.calls.length

      // Heart / rating / availability patch clones the items array and one track without changing sort/search fields.
      const patched = [
        { ...base[0]!, track: { ...base[0]!.track, liked: !base[0]!.track.liked, rating: 5, availability: 'remote' as const } },
        base[1]!,
        base[2]!,
      ]
      expect(playlistOrder(patched, '', 'title')).toEqual([2, 0, 1])
      expect(playlistOrder(patched, '', 'artist')).toEqual([0, 2, 1])
      expect(playlistOrder(patched, 'bjork', 'title')).toEqual([0])
      expect(normalizeSpy.mock.calls.length).toBe(warmNormalizes)

      // Metadata edits (title, artist, album, duration, addedAt) invalidate and re-sort cleanly.
      const retitled = [
        { ...patched[0]!, track: { ...patched[0]!.track, title: 'Aardvark' } },
        patched[1]!,
        patched[2]!,
      ]
      expect(playlistOrder(retitled, '', 'title')).toEqual([0, 2, 1])
      expect(playlistOrder(retitled, 'aardvark', 'title')).toEqual([0])

      const reArtist = [
        { ...patched[0]!, track: { ...patched[0]!.track, artistCredit: 'Zed' } },
        patched[1]!,
        patched[2]!,
      ]
      expect(playlistOrder(reArtist, '', 'artist')).toEqual([2, 1, 0])

      const reAlbum = [
        { ...patched[0]!, track: { ...patched[0]!.track, album: { ...patched[0]!.track.album!, title: 'Zero' } } },
        patched[1]!,
        patched[2]!,
      ]
      expect(playlistOrder(reAlbum, '', 'album')).toEqual([1, 2, 0])

      const reDuration = [
        { ...patched[0]!, track: { ...patched[0]!.track, durationMs: 50_000 } },
        patched[1]!,
        patched[2]!,
      ]
      expect(playlistOrder(reDuration, '', 'duration')).toEqual([0, 2, 1])

      const reAdded = [
        { ...patched[0]!, addedAt: '2026-02-01T00:00:00.000Z' },
        patched[1]!,
        patched[2]!,
      ]
      expect(playlistOrder(reAdded, '', 'added')).toEqual([0, 1, 2])
    } finally {
      normalizeSpy.mockRestore()
    }
  })
})
