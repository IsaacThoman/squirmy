import { artTone, likedCoverTone, madeCoverCount, mixCoverName, mosaicCovers } from '@squirmy/client-core'
import type { ArtSize, Artwork } from '@squirmy/contracts'
import { Heart } from 'lucide-react'
import { halfSize } from '@/lib/artwork'
import { cn } from '@/lib/utils'
import { Cover } from './Cover'

/**
 * The covers of lists, the same pictures as the iPhone's, Android's, the TV's and the watch's
 * (client-core's `cover-art`): a playlist's mosaic or its one cover, Liked Songs' white heart on
 * one flat purple, and a made cover for a mix, a Home section or a list with no covers. Fixed
 * pictures: the same in every theme and appearance.
 */

const edge = 'pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-foreground/10'

/**
 * Up to four covers in a grid; one cover alone fills the square. A playlist with no covers has a
 * made cover of its name, on a deep neutral.
 */
export function PlaylistCover({ artworks, name, size = 300, className }: { artworks: Artwork[]; name: string; size?: ArtSize; className?: string }) {
  const covers = mosaicCovers(artworks)
  if (covers.length >= 4) {
    const tileSize = halfSize(size)
    return (
      // One hairline around the mosaic instead of one around each of its covers.
      <div className={cn('relative grid aspect-square shrink-0 grid-cols-2 overflow-hidden rounded-cover [&>*>[data-edge]]:hidden', className)}>
        {covers.slice(0, 4).map(artwork => <Cover key={artwork.id} artwork={artwork} size={tileSize} className="rounded-none" />)}
        <span aria-hidden className={edge} />
      </div>
    )
  }
  if (covers[0]) return <Cover artwork={covers[0]} size={size} className={className} />
  return <MadeCover name={name} artworks={[]} className={className} />
}

/**
 * A mix: its made cover. A daily mix wears its label as a title ("Indie Folk Mix"), a custom mix
 * its own name, over a row of its first covers on their colour; never one album's cover alone.
 */
export function MixCover({ artworks, name, custom, className }: { artworks: Artwork[]; name: string; custom?: boolean; className?: string }) {
  return <MadeCover name={mixCoverName(name, custom)} artworks={artworks} className={className} />
}

/**
 * A cover made for a list nobody drew one for (a mix, a Home section, an empty playlist): its
 * name in white at the top left on one colour of its first cover (`artTone`, or a deep neutral
 * without covers), over a row of up to three of its covers, in the proportions of client-core's
 * `madeCoverLayout`. It scales with its box (container units), from a card to a page's header;
 * in a row too small to read a name in (under 72px, the sidebar's), its name gives way and the
 * rest of the picture stays: its colour over its row of covers.
 */
export function MadeCover({ name, artworks, className }: { name: string; artworks: Artwork[]; className?: string }) {
  const covers = mosaicCovers(artworks)
  const row = covers.slice(0, madeCoverCount)
  return (
    // Its name is the card's or page's title, which is read there: the cover is a picture.
    <div aria-hidden className={cn('@container relative aspect-square shrink-0 overflow-hidden rounded-cover', className)} style={{ backgroundColor: artTone(covers[0] ?? null) }}>
      <span
        className={cn(
          'absolute left-[8.5cqw] right-[8.5cqw] top-[8cqw] line-clamp-3 text-[13.5cqw] font-bold leading-[1.08] text-white wrap-break-word hyphens-auto',
          '@max-[4.5rem]:hidden',
        )}
      >
        {name}
      </span>
      {row.length > 0 && (
        <div className="absolute bottom-[8.5cqw] left-[8.5cqw] flex gap-[3cqw]">
          {row.map(artwork => <Cover key={artwork.id} artwork={artwork} size={96} className="w-[calc((100cqw-17cqw-6cqw)/3)] rounded-[max(2px,2.5cqw)]" />)}
        </div>
      )}
      <span aria-hidden className={edge} />
    </div>
  )
}

/** The Liked Songs cover: its heart in white on one flat purple, as on every other device. */
export function LikedCover({ className }: { className?: string }) {
  return (
    <div aria-hidden className={cn('@container relative flex aspect-square shrink-0 items-center justify-center overflow-hidden rounded-cover text-white', className)} style={{ backgroundColor: likedCoverTone }}>
      {/* 28% of the cover, as the phone's, but never under 18px while that is at most half of it. */}
      <Heart className="size-[max(28cqw,min(18px,50cqw))]" fill="currentColor" strokeWidth={0} />
      <span aria-hidden className={edge} />
    </div>
  )
}
