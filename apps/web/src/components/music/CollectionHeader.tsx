import type { Artwork } from '@squirmy/contracts'
import { BookmarkCheck, BookmarkPlus, ChevronDown } from 'lucide-react'
import type { ComponentProps, CSSProperties, ReactNode } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { usePageBackdrop } from '@/components/layout/page-backdrop'
import { useAppearance } from '@/lib/appearance'
import { headerTints } from '@/lib/color-themes'
import { usePageTitle } from '@/lib/document-title'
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
  /** Optional inline control after `meta` on the same line (such as Most played's time-range menu). */
  metaAction?: ReactNode
  /** Lines under `meta`: an album's quality and its song count. */
  details?: ReactNode
  /** A few lines about the collection: a playlist's description. */
  description?: string | null
  /** The artwork's dominant color; tints the header. */
  tint?: string | null
  /**
   * The artwork whose colors the whole page sits on (`usePageBackdrop`), in place of `tint`: an
   * album, a playlist, a mix, Liked Songs.
   */
  backdrop?: Artwork | null
  actions?: ReactNode
}

/**
 * Artwork beside the collection name on every screen. A phone has the actions above it,
 * opposite the sidebar and Back buttons, with long descriptions spanning the whole width.
 * An artist tints the header. Albums, playlists, mixes and Liked Songs put the whole page
 * on the cover's colors, with text in white (black in light appearance) as on iOS.
 */
export function CollectionHeader({ kind, title, art, byline, meta, metaAction, details, description, tint, backdrop, actions }: CollectionHeaderProps) {
  const { overrideBackdrop } = useAppearance()
  usePageBackdrop(backdrop)
  usePageTitle(title)
  const tints = !backdrop && !overrideBackdrop && tint ? headerTints(tint) : null
  // Secondary words are a little nearer the text than muted text: over a strong tint, muted text drops under 4.5:1.
  const secondary = tints ? 'text-tint-muted-foreground' : 'text-muted-foreground'
  const style = tints ? { '--tint': tints.light, '--tint-dark': tints.dark } as CSSProperties : undefined
  return (
    <CollectionFrame art={art} actions={actions} className={tints ? 'album-tint' : undefined} style={style}>
      <div className="flex min-w-0 flex-col items-start gap-1 md:gap-1.5 short-landscape:flex-row short-landscape:flex-wrap short-landscape:items-baseline short-landscape:gap-x-3! short-landscape:gap-y-1!">
        {kind && <span className={cn('text-[11px] font-medium uppercase tracking-wider', secondary)}>{kind}</span>}
        <h1 dir="auto" className={cn('text-balance font-bold tracking-tight md:font-semibold short-landscape:basis-full short-landscape:text-xl! short-landscape:leading-tight!', title.length > 40 ? 'text-lg leading-tight md:text-2xl lg:text-3xl' : 'text-xl leading-tight min-[375px]:text-2xl md:text-3xl lg:text-4xl')}>{title}</h1>
        {byline && <div className="text-base font-medium md:text-lg [&_a]:relative [&_a]:touch-target">{byline}</div>}
        {(meta?.some(Boolean) || metaAction) && (
          <p className={cn('text-sm', secondary)}>
            {meta?.filter(Boolean).join(' · ')}
            {meta?.some(Boolean) && metaAction ? ' · ' : null}
            {metaAction}
          </p>
        )}
        {details}
      </div>
      {description && <p className={cn('col-span-2 max-w-2xl text-pretty text-sm', secondary)}>{description}</p>}
    </CollectionFrame>
  )
}

/** A short line in small spaced capitals under a header's title, as "11 SONGS · 41 MIN". */
export function HeaderCaps({ children }: { children: ReactNode }) {
  return <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{children}</p>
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
