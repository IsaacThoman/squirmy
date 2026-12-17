import { artTone, likedCoverTone, madeCoverCount, mixCoverName, mosaicCovers } from '@squirmy/client-core'
import type { ArtSize, Artwork } from '@squirmy/contracts'
import { Heart } from 'lucide-react'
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
    return (
      // One hairline around the mosaic instead of one around each of its covers.
      <div className={cn('relative grid aspect-square shrink-0 grid-cols-2 overflow-hidden rounded-cover [&>*>[data-edge]]:hidden', className)}>
        {covers.slice(0, 4).map(artwork => <Cover key={artwork.id} artwork={artwork} size={size} className="rounded-none" />)}
        <span aria-hidden className={edge} />
      </div>
    )
  }
  if (covers[0]) return <Cover artwork={covers[0]} size={size} className={className} />
  return <MadeCover name={name} artworks={[]} className={className} />
}

/** A mix uses its first three covers. Its name lives in the caption. */
export function MixCover({ artworks, name, custom, className }: { artworks: Artwork[]; name: string; custom?: boolean; className?: string }) {
  return <MadeCover name={mixCoverName(name, custom)} artworks={artworks} className={className} />
}

// Stagger the sleeves around a common centre, including in the tiny sidebar version.
export function MadeCover({ name, artworks, className }: { name: string; artworks: Artwork[]; className?: string }) {
  const row = mosaicCovers(artworks).slice(0, madeCoverCount)
  return (
    <div aria-hidden className={cn('@container relative grid aspect-square shrink-0 place-items-center overflow-hidden rounded-cover', className)} style={{ backgroundColor: artTone(row[0] ?? null) }}>
      {row.length === 0 && <span className="line-clamp-3 px-[8cqw] text-[13cqw] font-bold leading-tight text-white wrap-anywhere">{name}</span>}
      {row.map((artwork, index) => (
        <div
          key={artwork.id}
          className="absolute w-[58%] shadow-[0_4cqw_10cqw_#0006]"
          style={{ transform: `translateX(${(index - (row.length - 1) / 2) * 30}%) rotate(${(index - (row.length - 1) / 2) * 10}deg)` }}
        >
          <Cover artwork={artwork} size={160} className="rounded-[max(1px,3cqw)]" />
        </div>
      ))}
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
