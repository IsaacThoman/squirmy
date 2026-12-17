import type { Artwork } from '@squirmy/contracts'
import { BookmarkCheck, BookmarkPlus, ChevronDown } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { usePageBackdrop } from '@/components/layout/page-backdrop'
import { useArtworkTint } from './use-artwork-pixels'
import { cn } from '@/lib/utils'
import { useLibraryFailure } from '@/player/library-context'
import { Button } from '@/components/ui/button'
import { CollectionFrame } from './CollectionFrame'
import { SaveHeart } from './LibrarySave'

type CollectionHeaderProps = {
  /** "Playlist", "Artist"…; an album's page says nothing, as "Album" goes without saying there. */
  kind?: string
  title: string
  art: ReactNode
  /** The line under the title: artist links, owner. */
  byline?: ReactNode
  meta?: (string | null | undefined | false)[]
  /** Lines under `meta`: an album's quality and its song count. */
  details?: ReactNode
  /** A few lines about the collection: a playlist's description. */
  description?: string | null
  /** The artwork whose flat tint fills the content pane. */
  backdrop?: Artwork | null
  actions?: ReactNode
}

/**
 * Artwork beside the collection name on every screen. A phone has the actions above it,
 * opposite the sidebar and Back buttons, with long descriptions spanning the whole width.
 * Collections and artists put the whole page
 * on the cover's colors, with text in white (black in light appearance) as on iOS.
 */
export function CollectionHeader({ kind, title, art, byline, meta, details, description, backdrop, actions }: CollectionHeaderProps) {
  const tint = useArtworkTint(backdrop ?? null)
  usePageBackdrop(backdrop && { ...backdrop, color: tint ?? null })
  const secondary = 'text-muted-foreground'
  return (
    <CollectionFrame art={art} actions={actions}>
      <div className="flex min-w-0 flex-col items-start gap-1 md:gap-1.5 short-landscape:flex-row short-landscape:flex-wrap short-landscape:items-baseline short-landscape:gap-x-3! short-landscape:gap-y-1!">
        {kind && <span className={cn('text-sm font-medium', secondary)}>{kind}</span>}
        <h1 dir="auto" className={cn('text-balance font-bold tracking-tight md:font-semibold short-landscape:basis-full short-landscape:text-xl! short-landscape:leading-tight!', title.length > 40 ? 'text-lg leading-tight md:text-2xl lg:text-3xl' : 'text-xl leading-tight min-[375px]:text-2xl md:text-3xl lg:text-4xl')}>{title}</h1>
        {byline && <div className="text-base font-medium md:text-lg [&_a]:relative [&_a]:touch-target">{byline}</div>}
        {meta?.some(Boolean) && <p className={cn('text-sm', secondary)}>{meta.filter(Boolean).join(' · ')}</p>}
        {details}
      </div>
      {description && <p className={cn('col-span-2 max-w-2xl text-pretty text-sm', secondary)}>{description}</p>}
    </CollectionFrame>
  )
}

/** The collection size under its title. */
export function HeaderCaps({ children }: { children: ReactNode }) {
  return <p className="text-sm font-medium text-muted-foreground">{children}</p>
}

/** One action menu, as on the phone. Make it clear where to start or shuffle the collection. */
export function CollectionMenuButton(props: ComponentProps<'button'>) {
  return (
    <Button type="button" size="sm" className="rounded-full bg-accent/80 text-[13px] text-foreground hover:bg-accent" {...props}>
      Play &amp; more <ChevronDown aria-hidden className="size-4" />
    </Button>
  )
}

type PlayActionsProps = {
  /** The heart: saved to the user's library. */
  liked?: boolean
  onLike?: () => void
  wanted?: boolean
  onWant?: () => void
  /** The album or artist: a heart or Wantlist change the server refuses says so beside its button. */
  id?: string
  children?: ReactNode
}

/** The collection's heart and Want, with room for playback and overflow controls. */
export function PlayActions({ liked = false, onLike, wanted, onWant, id, children }: PlayActionsProps) {
  const wantFailure = useLibraryFailure(id === undefined ? undefined : `want:${id}`)
  return (
    <>
      {onLike && <SaveHeart id={id} liked={liked} onToggle={onLike} size="lg" />}
      {onWant && (
        <IconButton label={wanted ? 'Remove from Wantlist' : 'Add to Wantlist'} size="lg" onClick={onWant} failure={wantFailure} className={cn(wanted && 'text-primary hover:text-primary')}>
          {wanted ? <BookmarkCheck /> : <BookmarkPlus />}
        </IconButton>
      )}
      {children}
    </>
  )
}
