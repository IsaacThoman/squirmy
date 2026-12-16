import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetLoadedArt, isArtUrlLoaded, loadedArtUrl, MAX_ARTWORK_CACHE, rememberLoadedArt } from './artwork'

afterEach(() => vi.unstubAllGlobals())

describe('artwork cache bounds', () => {
  it('caps remembered artwork URLs with LRU eviction', () => {
    rememberLoadedArt('lru-keep', '/art/lru-keep?size=96')
    rememberLoadedArt('lru-evict', '/art/lru-evict?size=96')
    // Touch lru-keep so lru-evict is older.
    expect(loadedArtUrl('lru-keep')).toBe('/art/lru-keep?size=96')

    for (let i = 0; i < MAX_ARTWORK_CACHE - 1; i++) {
      rememberLoadedArt(`fill-${i}`, `/art/fill-${i}?size=96`)
    }

    expect(loadedArtUrl('lru-evict')).toBeUndefined()
    expect(isArtUrlLoaded('lru-evict', '/art/lru-evict?size=96')).toBe(false)
    expect(loadedArtUrl('lru-keep')).toBe('/art/lru-keep?size=96')
    expect(isArtUrlLoaded('lru-keep', '/art/lru-keep?size=96')).toBe(true)
  })

  it('retains multiple sizes per artwork and matches warm 2x srcSet without guessing DPR', () => {
    const id = 'multi-size-art'
    const thumbSrc = `/art/${id}/96`
    const thumbSet = `/art/${id}/96 1x, /art/${id}/300 2x`
    const cardSrc = `/art/${id}/300`
    const cardSet = `/art/${id}/300 1x, /art/${id}/600 2x`
    const largeSrc = `/art/${id}/600`
    const largeSet = `/art/${id}/600 1x, /art/${id}/1200 2x`
    const maxSrc = `/art/${id}/1200`
    const maxSet = `/art/${id}/1200 1x, /art/${id}/1200 2x`

    // Thumbnail loaded its 2x candidate (300) as an absolute currentSrc.
    rememberLoadedArt(id, `${window.location.origin}/art/${id}/300`, thumbSet)
    expect(isArtUrlLoaded(id, thumbSrc, thumbSet)).toBe(true)
    // Overlapping card size (300 1x, 600 2x) must NOT falsely claim loaded before 600 is observed.
    expect(isArtUrlLoaded(id, cardSrc, cardSet)).toBe(false)

    // Large size loads its 2x candidate (1200) without clobbering the thumbnail.
    rememberLoadedArt(id, `${window.location.origin}/art/${id}/1200`, largeSet)
    expect(isArtUrlLoaded(id, largeSrc, largeSet)).toBe(true)
    expect(isArtUrlLoaded(id, thumbSrc, thumbSet)).toBe(true)
    // When every candidate in srcSet is already loaded (1200 1x, 1200 2x), it hits immediately.
    expect(isArtUrlLoaded(id, maxSrc, maxSet)).toBe(true)
    expect(loadedArtUrl(id)).toBe(`${window.location.origin}/art/${id}/1200`)

    // Changing DPR invalidates the srcSet observation rather than blindly reusing the old DPR's pick.
    vi.stubGlobal('devicePixelRatio', 2)
    expect(isArtUrlLoaded(id, thumbSrc, thumbSet)).toBe(false)
    // All-candidate match (1200) still holds across DPR changes.
    expect(isArtUrlLoaded(id, maxSrc, maxSet)).toBe(true)
  })

  it('forgets only the failed rendition and bounds per-artwork renditions', () => {
    const id = 'forget-and-bound'
    const thumbSet = `/art/${id}/96 1x, /art/${id}/300 2x`
    const largeSet = `/art/${id}/600 1x, /art/${id}/1200 2x`
    rememberLoadedArt(id, `${window.location.origin}/art/${id}/300`, thumbSet)
    rememberLoadedArt(id, `${window.location.origin}/art/${id}/1200`, largeSet)

    forgetLoadedArt(id, `/art/${id}/96`, thumbSet)
    expect(isArtUrlLoaded(id, `/art/${id}/96`, thumbSet)).toBe(false)
    expect(isArtUrlLoaded(id, `/art/${id}/600`, largeSet)).toBe(true)
    expect(loadedArtUrl(id)).toBe(`${window.location.origin}/art/${id}/1200`)

    // Per-artwork cache stays bounded even across many synthetic URLs.
    const boundedId = 'per-art-bounded'
    for (let i = 0; i < 32; i++) {
      rememberLoadedArt(boundedId, `/art/${boundedId}/v${i}`)
    }
    expect(isArtUrlLoaded(boundedId, `/art/${boundedId}/v0`)).toBe(false)
    expect(isArtUrlLoaded(boundedId, `/art/${boundedId}/v31`)).toBe(true)
  })
})
