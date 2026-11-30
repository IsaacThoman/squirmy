import { backdropPixels } from '@squirmy/client-core'
import type { Artwork } from '@squirmy/contracts'
import { useEffect, useMemo, useState } from 'react'
import { thumbHashToRGBA } from 'thumbhash'
import type { ArtUrlBuilder } from '@/lib/artwork'
import type { ThemeAppearance } from '@/lib/color-themes'

/** The side of the picture the colors are drawn from, in pixels, for a cover without a ThumbHash. */
const drawnSide = 24

/**
 * A cover's backdrop at a few dozen pixels (client-core's `backdropPixels`: twice as colorful,
 * held in `appearance`'s band of brightness): its ThumbHash, which is already a blur of the
 * cover, or for a cover without one, the cover drawn that small. Null until drawn.
 */
export function useArtworkPixels(artwork: Artwork, artUrl: ArtUrlBuilder, appearance: ThemeAppearance): ImageData | null {
  const [drawn, setDrawn] = useState<{ key: string; pixels: ImageData } | null>(null)
  const hash = artwork.thumbhash
  const key = `${artwork.id}:${appearance}`
  const fromHash = useMemo(() => {
    if (!hash || typeof ImageData === 'undefined') return null
    try {
      const { w, h, rgba } = thumbHashToRGBA(Uint8Array.from(atob(hash), char => char.charCodeAt(0)))
      const pixels = new Uint8ClampedArray(rgba)
      backdropPixels(pixels, appearance)
      return new ImageData(pixels, w, h)
    } catch {
      return null
    }
  }, [hash, appearance])
  const needsDrawing = !fromHash && drawn?.key !== key
  useEffect(() => {
    if (!needsDrawing) return
    let live = true
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => {
      if (!live) return
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = drawnSide
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) return
      context.drawImage(image, 0, 0, drawnSide, drawnSide)
      try {
        const pixels = context.getImageData(0, 0, drawnSide, drawnSide)
        backdropPixels(pixels.data, appearance)
        setDrawn({ key, pixels })
      } catch {
        // An image from another origin cannot be read back; the cover's color stands in.
      }
    }
    image.src = artUrl(artwork, 96)
    return () => { live = false }
  }, [needsDrawing, artwork, artUrl, appearance, key])
  return fromHash ?? (drawn?.key === key ? drawn.pixels : null)
}
