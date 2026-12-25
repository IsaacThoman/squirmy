import type { SearchItem } from '@squirmy/client-core'
import type { ReactNode } from 'react'
import { ExplicitBadge } from '@/components/ui/feedback'
import { cn } from '@/lib/utils'
import { Monogram } from './Cards'
import { MixCover, PlaylistCover } from './CollectionArt'
import { Cover } from './Cover'

/** The artwork of a result, at the size `className` gives it. */
export function SearchItemArt({ item, dimmed, className }: { item: SearchItem; dimmed?: boolean; className: string }) {
  switch (item.type) {
    case 'artist':
      return item.artist.image
        ? <Cover artwork={item.artist.image} round dimmed={dimmed} size={96} className={className} />
        : <Monogram name={item.artist.name} className={cn(className, 'shrink-0 text-sm', dimmed && 'opacity-55')} />
    case 'album': return <Cover artwork={item.album.artwork} dimmed={dimmed} size={96} className={cn(className, 'rounded-cover-sm')} />
    case 'track': return <Cover artwork={item.track.album?.artwork ?? null} dimmed={dimmed} size={96} className={cn(className, 'rounded-cover-sm')} />
    case 'playlist': return <PlaylistCover artworks={item.playlist.artworks} name={item.playlist.name} size={96} className={cn(className, 'rounded-cover-sm')} />
    case 'mix': return <MixCover artworks={item.mix.artworks} name={item.mix.name} custom={item.mix.custom} className={cn(className, 'rounded-cover-sm')} />
  }
}

type SearchRowBodyProps = {
  art: ReactNode
  title: string
  detail?: string
  /** Bold title: results, not places to go. */
  strong?: boolean
  dimmed?: boolean
  /** The song is the current one: its title takes the accent color. */
  current?: boolean
  explicit?: boolean
  /** The reason for dimming, also in the row control's accessible name. */
  reason?: string
  /** Said to screen readers after the title. */
  note?: string
  /** The detail line's id, for the row's control to be described by it. */
  detailId?: string
  snippet?: string
}

/**
 * The inside of a result row: artwork, then the title over "Kind · Artist". The search
 * dialog and the search page both draw their rows with it, so the two read the same.
 */
export function SearchRowBody({ art, title, detail, strong = true, dimmed, current, explicit, note, detailId, snippet, reason }: SearchRowBodyProps) {
  return (
    <>
      {art}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span dir="auto" title={title} className={cn('truncate', strong && 'font-medium', dimmed && 'text-muted-foreground', current && 'text-primary')}>{title}</span>
          {explicit && <ExplicitBadge />}
          {note && <span className="sr-only">({note})</span>}
        </span>
        <span id={detailId} className="text-xs text-muted-foreground">
          {detail && <span dir="auto" className="block truncate">{reason && <span aria-hidden>{reason} · </span>}{detail}</span>}
          {snippet && <span dir="auto" className="block truncate">{snippet}</span>}
        </span>
      </span>
    </>
  )
}
