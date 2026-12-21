import { runtimeTransportUrl } from '@/lib/desktop'
import { artworkUrl } from '@squirmy/client-core'
import { ART_SIZES } from '@squirmy/contracts/runtime'
import type { ArtSize, Artwork } from '@squirmy/contracts'
import { createContext, useContext } from 'react'
import { thumbHashToDataURL } from 'thumbhash'

export type ArtUrlBuilder = (artwork: Artwork, size: ArtSize) => string

/** The server's art route, in the form both clients ask for. */
export const serverArtUrl: ArtUrlBuilder = (artwork, size) => artworkUrl(runtimeTransportUrl(), artwork, size) ?? ''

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
/** Bounds per-artwork remembered renditions (5 ArtSizes plus potential DPR or path variants). */
const MAX_RENDITIONS_PER_ARTWORK = 16
const FALLBACK_ORIGIN = 'http://squirmy.local'
const FALLBACK_BASE = `${FALLBACK_ORIGIN}/`

function touchLru<V>(cache: Map<string, V>, key: string, value: V, max = MAX_ARTWORK_CACHE) {
  if (cache.has(key)) cache.delete(key)
  else if (cache.size >= max) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, value)
}

function urlKey(url: string): string {
  if (!url) return ''
  const hasOrigin = typeof location !== 'undefined' && Boolean(location.href) && Boolean(location.origin) && location.origin !== 'null'
  const origin = hasOrigin ? location.origin : FALLBACK_ORIGIN
  const base = hasOrigin ? location.href : FALLBACK_BASE
  try {
    const parsed = new URL(url, base)
    return parsed.origin === origin ? `${parsed.pathname}${parsed.search}` : `${parsed.origin}${parsed.pathname}${parsed.search}`
  } catch {
    return url
  }
}

function currentDpr(): number {
  return typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
    ? window.devicePixelRatio
    : 1
}

function srcSetKey(srcSet: string): string {
  return `${currentDpr()}|${srcSet}`
}

function srcSetCandidates(srcSet: string): string[] {
  const candidates: string[] = []
  for (const part of srcSet.split(',')) {
    const candidate = part.trim().split(/\s+/)[0]
    if (candidate) candidates.push(urlKey(candidate))
  }
  return candidates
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

/** The next larger rendition for high-density screens; the largest when already at the top. */
export function doubleSize(size: ArtSize): ArtSize {
  const index = ART_SIZES.indexOf(size)
  return ART_SIZES[index >= 0 && index + 1 < ART_SIZES.length ? index + 1 : ART_SIZES.length - 1]!
}

/** One step smaller rendition (e.g. for a 2×2 mosaic quadrant); the smallest when already at the bottom. */
export function halfSize(size: ArtSize): ArtSize {
  const index = ART_SIZES.indexOf(size)
  return ART_SIZES[index > 0 ? index - 1 : 0]!
}

type LoadedArtwork = {
  /** Most recently shown URL, used as a placeholder while another rendition loads. */
  latest: string
  /** Normalized URL -> raw URL for each rendition loaded for this artwork. */
  urls: Map<string, string>
  /** `${dpr}|${srcSet}` -> normalized actual `currentSrc` the browser selected. */
  srcSets: Map<string, string>
}

const loaded = new Map<string, LoadedArtwork>()

/** Notes a rendition the browser has shown, so a larger one can start from it and remounts skip the fade. */
export function rememberLoadedArt(artworkId: string, url: string, srcSet?: string) {
  if (!url) return
  const key = urlKey(url)
  const entry = loaded.get(artworkId) ?? { latest: url, urls: new Map(), srcSets: new Map() }
  entry.latest = url
  touchLru(entry.urls, key, url, MAX_RENDITIONS_PER_ARTWORK)
  if (srcSet) touchLru(entry.srcSets, srcSetKey(srcSet), key, MAX_RENDITIONS_PER_ARTWORK)
  touchLru(loaded, artworkId, entry)
}

/** Drops a rendition that failed to load so future mounts do not treat it as warm. */
export function forgetLoadedArt(artworkId: string, url?: string, srcSet?: string) {
  const entry = loaded.get(artworkId)
  if (!entry) return
  const keysToDrop = new Set<string>()
  if (url) keysToDrop.add(urlKey(url))
  if (srcSet) {
    const sKey = srcSetKey(srcSet)
    const observed = entry.srcSets.get(sKey)
    if (observed) keysToDrop.add(observed)
    entry.srcSets.delete(sKey)
  }
  for (const key of keysToDrop) entry.urls.delete(key)
  for (const [sKey, target] of entry.srcSets) {
    if (keysToDrop.has(target)) entry.srcSets.delete(sKey)
  }
  if (entry.urls.size === 0) {
    loaded.delete(artworkId)
    return
  }
  if (keysToDrop.has(urlKey(entry.latest))) {
    let latest = ''
    for (const value of entry.urls.values()) latest = value
    entry.latest = latest
  }
}

/** A rendition of this artwork already in the browser's cache, to show while another size loads. */
export function loadedArtUrl(artworkId: string): string | undefined {
  const entry = loaded.get(artworkId)
  if (entry === undefined) return undefined
  touchLru(loaded, artworkId, entry)
  return entry.latest
}

/**
 * Whether the rendition this image will show was already loaded in this session.
 * When `srcSet` is supplied, matches the actual URL previously chosen by the browser for this
 * `srcSet` at the current DPR (or succeeds when every candidate in `srcSet` is already loaded),
 * rather than guessing from DPR.
 */
export function isArtUrlLoaded(artworkId: string, src: string, srcSet?: string): boolean {
  const entry = loaded.get(artworkId)
  if (!entry) return false
  let hit = false
  if (srcSet) {
    const observed = entry.srcSets.get(srcSetKey(srcSet))
    if (observed && entry.urls.has(observed)) {
      hit = true
    } else {
      const candidates = srcSetCandidates(srcSet)
      if (candidates.length > 0 && candidates.every(candidate => entry.urls.has(candidate))) {
        hit = true
      }
    }
  } else {
    hit = entry.urls.has(urlKey(src))
  }
  if (hit) touchLru(loaded, artworkId, entry)
  return hit
}

/** Clears remembered artwork URLs when switching or disconnecting accounts. */
export function clearLoadedArt(): void {
  loaded.clear()
}
