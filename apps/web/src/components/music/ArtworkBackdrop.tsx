import type { Artwork } from '@squirmy/contracts'
import { backdropColor } from '@/lib/ambient'
import { useArtUrl } from '@/lib/artwork'
import type { ThemeAppearance } from '@/lib/color-themes'
import { ArtworkCanvas } from './ArtworkCanvas'
import { useArtworkPixels } from './use-artwork-pixels'

/**
 * The cover's colors behind an album page's header, as iOS draws them behind the whole page
 * (`ArtworkBackdrop` there): its ThumbHash, twice as colorful, held in a band of brightness where
 * white text reads (black in light appearance; `ARTWORK_TEXT`). The browser scales its few dozen
 * pixels up smoothly, which is the blur, so nothing runs per frame and it stands still. It fades
 * into the page at its foot (`.artwork-backdrop`). Before it is drawn, and for a cover with no
 * picture to draw, the cover's color held the same way stands in.
 */
export function ArtworkBackdrop({ artwork, appearance }: { artwork: Artwork; appearance: ThemeAppearance }) {
  const pixels = useArtworkPixels(artwork, useArtUrl(), appearance)
  return (
    <div aria-hidden data-slot="artwork-backdrop" className="artwork-backdrop" style={{ backgroundColor: artwork.color ? backdropColor(artwork.color, appearance) : undefined }}>
      {pixels && <ArtworkCanvas pixels={pixels} className="size-full object-cover" />}
    </div>
  )
}
