import type { Artwork } from '@squirmy/contracts'
import { useEffect, useMemo, useState } from 'react'
import { thumbHashToRGBA } from 'thumbhash'
import { backdropPixels, saturatePixels } from '@/lib/ambient'
import type { ArtUrlBuilder } from '@/lib/artwork'
import type { ThemeAppearance } from '@/lib/color-themes'

/** The side of the picture the colors are drawn from, in pixels, for a cover without a ThumbHash. */
const drawnSide = 24

/**
 * The cover's colors at a few dozen pixels, made more colorful: its ThumbHash, which is already
 * a blur of the cover, or for a cover without one, the cover drawn that small. Null until drawn.
 * `held` also keeps them in that appearance's band of brightness (`backdropPixels`), for text
 * over them: an album page's backdrop. Now Playing's turning backdrop is held by its opacity instead.
 */
export function useArtworkPixels(artwork: Artwork, artUrl: ArtUrlBuilder, held?: ThemeAppearance): ImageData | null {
  const [drawn, setDrawn] = useState<{ key: string; pixels: ImageData } | null>(null)
  const hash = artwork.thumbhash
  const key = `${artwork.id}:${held ?? ''}`
  const fromHash = useMemo(() => {
    if (!hash || typeof ImageData === 'undefined') return null
    try {
      const { w, h, rgba } = thumbHashToRGBA(Uint8Array.from(atob(hash), char => char.charCodeAt(0)))
      const pixels = new Uint8ClampedArray(rgba)
      if (held) backdropPixels(pixels, held)
      else saturatePixels(pixels)
      return new ImageData(pixels, w, h)
    } catch {
      return null
    }
  }, [hash, held])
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
        if (held) backdropPixels(pixels.data, held)
        else saturatePixels(pixels.data)
        setDrawn({ key, pixels })
      } catch {
        // An image from another origin cannot be read back; the cover's color stands in.
      }
    }
    image.src = artUrl(artwork, 96)
    return () => { live = false }
  }, [needsDrawing, artwork, artUrl, held, key])
  return fromHash ?? (drawn?.key === key ? drawn.pixels : null)
}
