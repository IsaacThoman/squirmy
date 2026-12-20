import type { Artwork } from '@squirmy/contracts'
import { lazy, Suspense, useSyncExternalStore } from 'react'
import { ArtworkBackdrop } from '@/components/music/ArtworkBackdrop'
import type { ThemeAppearance } from '@/lib/color-themes'
import { useMediaQuery } from '@/lib/use-media-query'
import { useEngine } from '@/player/engine/engine-context'
import { useTrackSonic } from '@/player/use-track-sonic'
import { useVisualizerSettings, type VisualizerQuality } from '@/player/visualizer-settings'

const VisualizerCanvas = lazy(() => import('./VisualizerCanvas').then(module => ({ default: module.VisualizerCanvas })))

function subscribeToVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}

function AmbientLiquidAura({
  artwork,
  appearance,
  playing,
  quality,
  trackId,
  localAudio,
}: {
  artwork: Artwork | null
  appearance: ThemeAppearance
  playing: boolean
  quality: VisualizerQuality
  trackId: string | null
  localAudio: boolean
}) {
  const engine = useEngine()
  const sonic = useTrackSonic(trackId, { enabled: Boolean(trackId) })
  const timing = localAudio ? engine?.activeTiming?.() ?? null : null
  return (
    <div aria-hidden className="absolute inset-0">
      <VisualizerCanvas
        mode="liquid-aura"
        artwork={artwork}
        playing={playing}
        localAudio={localAudio}
        sonic={sonic}
        timing={timing}
        ambient
        lightMode={appearance === 'light'}
        quality={quality}
      />
    </div>
  )
}

/**
 * Now Playing's backdrop: the playing song's cover's colors across the whole screen, the same
 * backdrop an album page sits on (`ArtworkBackdrop`), so the artwork palette reads over it. As on
 * the Apple TV (`tv/player/Ambience.tsx`) it turns slowly, in two layers against each other,
 * which keeps every pixel in the backdrop's band. It stops turning while the music is paused or
 * the page is hidden, and stands still under reduced motion. A new song's colors fade in over
 * the last song's; with nothing playing it is the backdrop's own flat color.
 *
 * When the user opts into the reactive Liquid Aura backdrop (and reduced motion is off), a
 * lazy-loaded WebGL2 fluid shader layers seamlessly over the backdrop.
 */
export function AmbientArtwork({
  artwork,
  appearance,
  playing,
  trackId = null,
  localAudio = true,
}: {
  artwork: Artwork | null
  appearance: ThemeAppearance
  playing: boolean
  trackId?: string | null
  localAudio?: boolean
}) {
  const hidden = useSyncExternalStore(subscribeToVisibility, () => document.hidden, () => false)
  const { ambientBackdrop, quality } = useVisualizerSettings()
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const showReactive = ambientBackdrop && !reducedMotion

  return (
    <>
      <ArtworkBackdrop artwork={artwork} appearance={appearance} turning={playing && !hidden} empty="flat" />
      {showReactive && (
        <Suspense fallback={null}>
          <AmbientLiquidAura
            artwork={artwork}
            appearance={appearance}
            playing={playing}
            quality={quality}
            trackId={trackId}
            localAudio={localAudio}
          />
        </Suspense>
      )}
    </>
  )
}
