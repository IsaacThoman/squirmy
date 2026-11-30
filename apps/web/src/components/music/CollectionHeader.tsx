import type { Artwork } from '@squirmy/contracts'
import { BookmarkCheck, BookmarkPlus } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { ARTWORK_TEXT } from '@/lib/ambient'
import { useAppearance } from '@/lib/appearance'
import { headerTints } from '@/lib/color-themes'
import { cn } from '@/lib/utils'
import { useLibraryFailure } from '@/player/library-context'
import { ArtworkBackdrop } from './ArtworkBackdrop'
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
  /** The artwork's dominant color; tints the header. */
  tint?: string | null
  /** The artwork whose colors the header sits on (`ArtworkBackdrop`), in place of `tint`: an album page. */
  backdrop?: Artwork | null
  actions?: ReactNode
}

/**
 * The top of an album, artist or playlist page: the artwork, and beside it from tablet width
 * (above it on a phone) the title, what it is by, a line or two about it and its buttons, which
 * end level with the artwork. A playlist's or artist's is tinted with its artwork's color; an
 * album's sits on the cover's own colors, with text in white (black in light appearance) as on
 * iOS. These pages have no header bar, so on phones it starts below the button that opens the sidebar.
 */
export function CollectionHeader({ kind, title, art, byline, meta, details, description, tint, backdrop, actions }: CollectionHeaderProps) {
  const appearance = useAppearance().resolved
  const onArtwork = Boolean(backdrop)
  const tints = !onArtwork && tint ? headerTints(tint) : null
  // Secondary words are a little nearer the text than muted text: over a strong tint, muted text drops under 4.5:1.
  const secondary = tints ? 'text-tint-muted-foreground' : 'text-muted-foreground'
  const text = ARTWORK_TEXT[appearance]
  const style = onArtwork
    // The theme's text colors give way to the backdrop's in the header, for everything in it that uses them.
    ? { '--foreground': text.text, '--muted-foreground': text.muted, '--accent': text.hover, '--border': text.border } as CSSProperties
    : tints ? { '--tint': tints.light, '--tint-dark': tints.dark } as CSSProperties : undefined
  return (
    <header
      className={cn('px-(--gutter) pb-6 pt-[calc(3rem+var(--breadcrumb-space,0px))] md:pb-8 md:pt-[calc(2.5rem+var(--breadcrumb-space,0px))]', tints && 'album-tint', onArtwork && 'relative isolate text-foreground')}
      style={style}
    >
      {backdrop && <ArtworkBackdrop artwork={backdrop} appearance={appearance} />}
      <div className="flex flex-col items-center gap-5 text-center md:flex-row md:items-end md:gap-7 md:text-left">
        {/* Covers here, a playlist's mosaic too, take a big cover's corners (`--radius-cover-lg`). */}
        <div className="w-[min(56vw,13rem)] shrink-0 [--cover-radius:12px] md:w-48 lg:w-56 [&>*]:shadow-cover">{art}</div>
        {/* A name with no spaces (a long unbroken title) breaks anywhere rather than run past the edge. */}
        <div className="flex min-w-0 max-w-full flex-col items-center gap-1.5 wrap-anywhere md:items-start">
          {kind && <span className={cn('text-[11px] font-medium uppercase tracking-wider', secondary)}>{kind}</span>}
          {/* A very long title steps down a size, so it does not run to four lines. */}
          <h1 dir="auto" className={cn('text-balance font-semibold tracking-tight', title.length > 40 ? 'text-2xl lg:text-3xl' : 'text-3xl lg:text-4xl')}>{title}</h1>
          {/* Each link in the byline (an album's artists) is pressed as 44 px on a touch screen; the lines around it are words. */}
          {byline && <div className="text-base font-medium md:text-lg [&_a]:relative [&_a]:touch-target">{byline}</div>}
          {meta?.some(Boolean) && <p className={cn('text-sm', secondary)}>{meta.filter(Boolean).join(' · ')}</p>}
          {details}
          {description && <p className={cn('max-w-2xl text-pretty text-sm', secondary)}>{description}</p>}
          {/* On a touch screen the 44 px targets of the 40 px buttons keep a gap between them. */}
          {actions && <div className="-ml-2 mt-3 flex items-center justify-center gap-1 pointer-coarse:gap-2 max-md:ml-0 md:justify-start">{actions}</div>}
        </div>
      </div>
    </header>
  )
}

/** A short line in small spaced capitals under a header's title, as "11 SONGS · 41 MIN". */
export function HeaderCaps({ children }: { children: ReactNode }) {
  return <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{children}</p>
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
