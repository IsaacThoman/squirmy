import type { ArtSize, Artwork } from '@squirmy/contracts'
import { useEffect } from 'react'
import { doubleSize, externalArtSource, rememberLoadedArt, useArtUrl } from '@/lib/artwork'
import type { PlayerState } from '@/player/player-context'

/** The renditions the player draws a cover at: the bar's and mini-player's, and Now Playing's while it is open. */
const barSize: ArtSize = 96
const nowPlayingSize: ArtSize = 1200

function firstArtwork(list: readonly { track: { album?: { artwork: Artwork | null } | null } }[]): Artwork | null {
  for (let i = 0; i < list.length; i += 1) {
    const artwork = list[i]!.track.album?.artwork
    if (artwork) return artwork
  }
  return null
}

/** The cover that comes after the current one: the next in the queue, or Autoplay's when the queue is done. */
export function nextArtwork(state: Pick<PlayerState, 'current' | 'manual' | 'queue' | 'autoplayQueue'>): Artwork | null {
  const current = state.current?.track.album?.artwork?.id
  const next = firstArtwork(state.manual) ?? firstArtwork(state.queue) ?? firstArtwork(state.autoplayQueue)
  return next && next.id !== current ? next : null
}

/**
 * Loads the next song's cover into the browser's cache before the song starts, at the sizes the
 * player shows it, so the crossfade to it starts at once rather than after a download.
 */
export function usePreloadNextArtwork(state: Pick<PlayerState, 'current' | 'manual' | 'queue' | 'autoplayQueue'>, nowPlayingOpen: boolean) {
  const artUrl = useArtUrl()
  const artwork = nextArtwork(state)
  const id = artwork?.id ?? null
  // The same candidates as `Cover`'s, so the browser picks (and caches) the one it will show; one string, so only a change loads again.
  const sets = artwork
    ? [barSize, ...(nowPlayingOpen ? [nowPlayingSize] : [])].flatMap(size => {
      const src = artUrl(artwork, size)
      // External artwork can be unresolved during logout or offline restoration.
      if (!src) return []
      const large = artUrl(artwork, doubleSize(size))
      return large ? [`${src} 1x, ${large} 2x`] : [`${src} 1x`]
    }).join('\n')
    : ''
  useEffect(() => {
    if (!id || !sets) return
    const images = sets.split('\n').map((srcset) => {
      const image = new Image()
      if (externalArtSource(srcset)) {
        image.crossOrigin = 'anonymous'
        image.referrerPolicy = 'no-referrer'
      }
      image.decoding = 'async'
      image.onload = () => rememberLoadedArt(id, image.currentSrc)
      image.srcset = srcset
      image.src = srcset.split(' ')[0]!
      return image
    })
    return () => { for (const image of images) image.onload = null }
  }, [id, sets])
}
