import { backdropPixels } from '@squirmy/client-core'
import type { Artwork } from '@squirmy/contracts'
import { useEffect, useMemo, useState } from 'react'
import { rgbaToThumbHash, thumbHashToAverageRGBA, thumbHashToRGBA } from 'thumbhash'
import { useArtUrl, type ArtUrlBuilder } from '@/lib/artwork'
import { rgbToHex } from '@/lib/color'
import type { ThemeAppearance } from '@/lib/color-themes'

const drawnSide = 24

/**
 * OpenSubsonic and Jellyfin supply the cover, without Squirmy's color and ThumbHash.
 * Only the page or player using its colors samples the small rendition. An appearance
 * change can reuse the unmodified hash, and an unmounted page retains no image URLs.
 */
function useSampledHash(artwork: Artwork | null, artUrl: ArtUrlBuilder) {
  const [drawn, setDrawn] = useState<{ id: string; hash: Uint8Array } | null>(null)
  const id = artwork?.id
  const source = artwork && drawn?.id !== id ? artUrl(artwork, 96) : ''
  useEffect(() => {
    if (!id || !source) return
    const image = new Image()
    // A cover can display in an <img> but taint a canvas. Opt into CORS before
    // setting src so a server that allows the web app's origin can supply pixels.
    image.crossOrigin = 'anonymous'
    image.referrerPolicy = 'no-referrer'
    image.decoding = 'async'
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = drawnSide
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) return
      try {
        context.drawImage(image, 0, 0, drawnSide, drawnSide)
        const pixels = context.getImageData(0, 0, drawnSide, drawnSide)
        setDrawn({ id, hash: rgbaToThumbHash(drawnSide, drawnSide, pixels.data) })
      } catch {
        // Keep the flat layer if the browser disallows pixel access.
      }
    }
    image.src = source
    return () => { image.onload = null }
  }, [source, id])
  return drawn && drawn.id === id ? drawn.hash : null
}

/** The artist header takes the server's color when available. */
export function useArtworkTint(artwork: Artwork | null) {
  const hash = useSampledHash(artwork?.color ? null : artwork, useArtUrl())
  if (!hash) return artwork?.color
  const { r, g, b, a } = thumbHashToAverageRGBA(hash)
  if (!a) return null
  return rgbToHex([r, g, b])
}

function backdrop(hash: Uint8Array, appearance: ThemeAppearance, vibrant = false) {
  const { w, h, rgba } = thumbHashToRGBA(hash)
  const pixels = new Uint8ClampedArray(rgba)
  backdropPixels(pixels, appearance, { vibrant })
  return new ImageData(pixels, w, h)
}

/** A cover's blurred colors in the band where the artwork palette reads. Null until drawn. */
export function useArtworkPixels(artwork: Artwork, artUrl: ArtUrlBuilder, appearance: ThemeAppearance, vibrant = false): ImageData | null {
  const hash = artwork.thumbhash
  const fromHash = useMemo(() => {
    if (!hash || typeof ImageData === 'undefined') return null
    try {
      return backdrop(Uint8Array.from(atob(hash), char => char.charCodeAt(0)), appearance, vibrant)
    } catch {
      return null
    }
  }, [hash, appearance, vibrant])
  const sampled = useSampledHash(fromHash ? null : artwork, artUrl)
  return useMemo(() => fromHash ?? (sampled && typeof ImageData !== 'undefined' ? backdrop(sampled, appearance, vibrant) : null),
    [fromHash, sampled, appearance, vibrant])
}
