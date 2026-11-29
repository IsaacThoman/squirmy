import type { Artwork } from '@squirmy/contracts'
import { useEffect, useSyncExternalStore } from 'react'
import { ArtworkCanvas } from '@/components/music/ArtworkCanvas'
import { useArtworkPixels } from '@/components/music/use-artwork-pixels'
import { useCrossfade } from '@/components/music/use-crossfade'
import { AMBIENT_HOLD } from '@/lib/ambient'
import { useAppearance } from '@/lib/appearance'
import { useArtUrl } from '@/lib/artwork'
import { cn } from '@/lib/utils'
import './ambient.css'

/** The colors fade from one song's to the next's over this long, in ms (as on the Apple TV). */
const fadeMs = 900

function subscribeToVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}

/**
 * One song's backdrop: its colors, turning, over its dominant color, which shows at once. It
 * fades in over the song before it (`fading`).
 */
function AmbientLayer({ artwork, fading }: { artwork: Artwork; fading: boolean }) {
  const artUrl = useArtUrl()
  const pixels = useArtworkPixels(artwork, artUrl)
  return (
    <div className={cn('ambient-layer', fading && 'ambient-fade')} style={{ backgroundColor: artwork.color ?? undefined, ['--ambient-fade' as string]: `${fadeMs}ms` }}>
      {pixels && (
        <>
          <ArtworkCanvas pixels={pixels} className="ambient-turn ambient-turn-forward" />
          <ArtworkCanvas pixels={pixels} className="ambient-turn ambient-turn-back" />
        </>
      )}
    </div>
  )
}

/**
 * Now Playing's backdrop, as on the Apple TV (`tv/player/Ambience.tsx`): the cover's colors
 * spread across the screen, blurred past recognition, in two layers turning slowly against
 * each other, held toward the theme's background so its text reads over any cover
 * (`AMBIENT_HOLD`, checked in color-themes.test.ts).
 *
 * It is cheap to draw: each layer is a canvas of a few dozen pixels (the ThumbHash) that the
 * compositor scales up and turns, so no blur or other filter runs, and nothing is painted while
 * it moves. It stops turning while the music is paused or the page is hidden, and stands still
 * under reduced motion. A new song's colors fade in over the last song's.
 */
export function AmbientArtwork({ artwork, playing, className }: { artwork: Artwork | null; playing: boolean; className?: string }) {
  const { layers, fading, shown } = useCrossfade(artwork, fadeMs)
  // The new song's color is there at once, so its fade starts now.
  const id = artwork?.id ?? null
  useEffect(() => { shown(id) }, [id, shown])
  const hidden = useSyncExternalStore(subscribeToVisibility, () => document.hidden, () => false)
  const { opacity, shade } = AMBIENT_HOLD[useAppearance().resolved]
  return (
    <div aria-hidden data-turning={playing && !hidden} className={cn('ambient', className)}>
      <div className="absolute inset-0" style={{ opacity }}>
        {layers.map((layer, index) => layer
          ? <AmbientLayer key={layer.id} artwork={layer} fading={fading && index === layers.length - 1} />
          : <div key="none" className={cn('ambient-layer', fading && 'ambient-fade')} />)}
        {shade > 0 && <div className="ambient-shade bg-black" style={{ opacity: shade }} />}
      </div>
    </div>
  )
}
