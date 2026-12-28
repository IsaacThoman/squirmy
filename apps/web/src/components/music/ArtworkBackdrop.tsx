import type { Artwork } from '@squirmy/contracts'
import { useEffect } from 'react'
import { useAppearancePreferences } from '@/lib/appearance'
import { useArtUrl } from '@/lib/artwork'
import { BACKDROP_FADE_MS, backdropFlat } from '@/lib/backdrop'
import type { ThemeAppearance } from '@/lib/color-themes'
import { cn } from '@/lib/utils'
import { ArtworkCanvas } from './ArtworkCanvas'
import { useArtworkPixels, useArtworkTint } from './use-artwork-pixels'
import { useCrossfade } from './use-crossfade'
import './backdrop.css'

type ArtworkBackdropProps = {
  /** Null shows `empty`. */
  artwork: Artwork | null
  appearance: ThemeAppearance
  /**
   * Now Playing's slow turn: true while it turns, false while it holds (paused music, a hidden
   * tab). Left out, the backdrop stands still, as a page's does.
   */
  turning?: boolean
  /** With no artwork: the theme's page (`page`, what a page fades back to), or the backdrop's flat fallback color. */
  empty?: 'page' | 'flat'
  className?: string
}

/** External servers may supply only an image. Sample it once for its average color. */
function SolidLayer({ artwork, appearance, fading }: { artwork: Artwork; appearance: ThemeAppearance; fading: boolean }) {
  const color = useArtworkTint(artwork)
  return <div className={cn('backdrop-layer', fading && 'backdrop-fade')} style={{ backgroundColor: backdropFlat({ ...artwork, color: color ?? null }, appearance) }} />
}

/** One cover's backdrop: its flat color at once, then its picture over it once drawn. It fades in over the one before (`fading`). */
function Layer({ artwork, appearance, turning, fading }: { artwork: Artwork; appearance: ThemeAppearance; turning: boolean; fading: boolean }) {
  const { vibrant } = useAppearancePreferences()
  const pixels = useArtworkPixels(artwork, useArtUrl(), appearance, vibrant)
  return (
    <div className={cn('backdrop-layer', fading && 'backdrop-fade')} style={{ backgroundColor: backdropFlat(artwork, appearance) }}>
      {pixels && (turning
        ? (
          <>
            <ArtworkCanvas pixels={pixels} className="backdrop-turn backdrop-turn-forward" />
            <ArtworkCanvas pixels={pixels} className="backdrop-turn backdrop-turn-back" />
          </>
        )
        : <ArtworkCanvas pixels={pixels} className="backdrop-still" />)}
    </div>
  )
}

/**
 * A cover's colors behind a whole pane, as iOS draws them behind an album page and Now Playing
 * (`ArtworkBackdrop` there): client-core's backdrop, the cover's ThumbHash twice as colorful and
 * held in a band of brightness where the artwork palette reads (`artworkVariables`). It fills
 * the positioned element it is put in. It is drawn once per cover, a few dozen pixels the browser
 * scales up, so nothing is painted while the page scrolls or the backdrop turns. A new cover's
 * colors fade in over the last ones (`BACKDROP_FADE_MS`), and at once under reduced motion.
 */
export function ArtworkBackdrop({ artwork, appearance, turning, empty = 'page', className }: ArtworkBackdropProps) {
  const { artwork: mode } = useAppearancePreferences()
  const Background = mode === 'solid' ? SolidLayer : Layer
  const { layers, fading, shown } = useCrossfade(artwork, BACKDROP_FADE_MS)
  // A cover's flat color is there at once, so its fade starts now.
  const id = artwork?.id ?? null
  useEffect(() => { shown(id) }, [id, shown])
  if (mode === 'off') return null
  const turns = mode !== 'solid' && turning !== undefined
  return (
    <div
      aria-hidden
      data-slot="artwork-backdrop"
      data-turning={turns ? turning : undefined}
      className={cn('backdrop', className)}
      style={{ ['--backdrop-fade' as string]: `${BACKDROP_FADE_MS}ms` }}
    >
      {layers.map((layer, index) => {
        const top = fading && index === layers.length - 1
        return layer
          ? <Background key={layer.id} artwork={layer} appearance={appearance} turning={turns} fading={top} />
          : <div key="none" className={cn('backdrop-layer', top && 'backdrop-fade', empty === 'page' && 'bg-background')} style={empty === 'flat' ? { backgroundColor: backdropFlat(null, appearance) } : undefined} />
      })}
    </div>
  )
}
