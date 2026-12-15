import { artworkUrl } from '@squirmy/client-core'
import { ART_SIZES, type ArtSize, type Artwork } from '@squirmy/contracts'
import { createContext, useContext } from 'react'
import { thumbHashToDataURL } from 'thumbhash'

export type ArtUrlBuilder = (artwork: Artwork, size: ArtSize) => string

/** The server's art route, in the form both clients ask for. */
export const serverArtUrl: ArtUrlBuilder = (artwork, size) => artworkUrl('', artwork, size) ?? ''

/**
 * The art URL for the page: under the service worker, its `/art/…` path, which the worker keeps
 * for offline use and fetches from the server's route. Only documents the worker controls can
 * use that path; the server answers it with the app's page. External server URLs pass through unchanged.
 */
export const apiArtUrl: ArtUrlBuilder = (artwork, size) => {
  const url = serverArtUrl(artwork, size)
  if (!url) return ''
  return navigator.serviceWorker?.controller && url.startsWith('/api/v1/') ? url.replace(/^\/api\/v1/, '') : url
}

/** How `Cover` turns artwork into an image URL. Defaults to the server's art route. */
export const ArtUrlContext = createContext<ArtUrlBuilder>(apiArtUrl)

export function useArtUrl() {
  return useContext(ArtUrlContext)
}

/** External resolvers return absolute URLs. Squirmy's own images use relative routes. */
export function externalArtSource(src: string): boolean {
  return /^https?:\/\//i.test(src)
}

/** Bounds in-memory artwork caches across long browsing sessions. */
export const MAX_ARTWORK_CACHE = 2000

function touchLru(cache: Map<string, string>, key: string, value: string, max = MAX_ARTWORK_CACHE) {
  if (cache.has(key)) cache.delete(key)
  else if (cache.size >= max) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, value)
}

const placeholders = new Map<string, string>()

/** Decodes a base64 ThumbHash into a tiny data URL, once per hash. */
export function thumbhashUrl(hash: string): string | undefined {
  let url = placeholders.get(hash)
  if (url === undefined) {
    try {
      url = thumbHashToDataURL(Uint8Array.from(atob(hash), char => char.charCodeAt(0)))
    } catch {
      url = ''
    }
    touchLru(placeholders, hash, url)
  } else {
    touchLru(placeholders, hash, url)
  }
  return url || undefined
}

/** The smallest size at least twice as large, for high-density screens; the largest when none is. */
export function doubleSize(size: ArtSize): ArtSize {
  return ART_SIZES.find(candidate => candidate >= size * 2) ?? ART_SIZES[ART_SIZES.length - 1]!
}

const loaded = new Map<string, string>()

/** Notes a rendition the browser has shown, so a larger one can start from it. */
export function rememberLoadedArt(artworkId: string, url: string) {
  if (url) touchLru(loaded, artworkId, url)
}

/** A rendition of this artwork already in the browser's cache, to show while another size loads. */
export function loadedArtUrl(artworkId: string): string | undefined {
  const url = loaded.get(artworkId)
  if (url !== undefined) touchLru(loaded, artworkId, url)
  return url
}

/** Whether a rendition of this artwork (matching `src`) was already loaded in this session. */
export function isArtUrlLoaded(artworkId: string, src: string): boolean {
  const existing = loaded.get(artworkId)
  return Boolean(existing && (existing === src || existing.endsWith(src)))
}

/** Clears remembered artwork URLs when switching or disconnecting accounts. */
export function clearLoadedArt(): void {
  loaded.clear()
}
