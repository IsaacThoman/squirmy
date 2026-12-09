import { describe, expect, it } from 'vitest'
import { isArtUrlLoaded, loadedArtUrl, MAX_ARTWORK_CACHE, rememberLoadedArt } from './artwork'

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
})
