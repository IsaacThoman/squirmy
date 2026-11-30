import type { Artwork } from '@squirmy/contracts'
import { useSyncExternalStore } from 'react'
import { ArtworkBackdrop } from '@/components/music/ArtworkBackdrop'
import type { ThemeAppearance } from '@/lib/color-themes'

function subscribeToVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}

/**
 * Now Playing's backdrop: the playing song's cover's colors across the whole screen, the same
 * backdrop an album page sits on (`ArtworkBackdrop`), so the artwork palette reads over it. As on
 * the Apple TV (`tv/player/Ambience.tsx`) it turns slowly, in two layers against each other,
 * which keeps every pixel in the backdrop's band. It stops turning while the music is paused or
 * the page is hidden, and stands still under reduced motion. A new song's colors fade in over
 * the last song's; with nothing playing it is the backdrop's own flat color.
 */
export function AmbientArtwork({ artwork, appearance, playing }: { artwork: Artwork | null; appearance: ThemeAppearance; playing: boolean }) {
  const hidden = useSyncExternalStore(subscribeToVisibility, () => document.hidden, () => false)
  return <ArtworkBackdrop artwork={artwork} appearance={appearance} turning={playing && !hidden} empty="flat" />
}
