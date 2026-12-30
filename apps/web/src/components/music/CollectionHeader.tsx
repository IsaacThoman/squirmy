import type { Artwork, PlaybackContext, TrackSummary } from '@squirmy/contracts'
import { BookmarkCheck, BookmarkPlus, MoreHorizontal, Pause, Play, Shuffle } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { usePageBackdrop } from '@/components/layout/page-backdrop'
import { useAppearance } from '@/lib/appearance'
import { headerTints } from '@/lib/color-themes'
import { cn } from '@/lib/utils'
import { useLibraryFailure } from '@/player/library-context'
import { useCollectionPlayback, usePlayerControls } from '@/player/player-context'
import { Button } from '@/components/ui/button'
import { DropdownMenu, type MenuEntry } from '@/components/ui/menu'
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
  /** `PlayButtons`, while there is something to play. */
  playback?: ReactNode
  actions?: ReactNode
}

/**
 * Artwork beside the collection name on every screen. A phone has the actions above it,
 * opposite the sidebar and Back buttons, with long descriptions and then Play and Shuffle
 * spanning the whole width.
 * An artist tints the header. Albums, playlists, mixes and Liked Songs put the whole page
 * on the cover's colors, with text in white (black in light appearance) as on iOS.
 */
export function CollectionHeader({ kind, title, art, byline, meta, metaAction, details, description, tint, backdrop, playback, actions }: CollectionHeaderProps) {
  const { overrideBackdrop } = useAppearance()
  usePageBackdrop(backdrop)
  const tints = !backdrop && !overrideBackdrop && tint ? headerTints(tint) : null
  // Secondary words are a little nearer the text than muted text: over a strong tint, muted text drops under 4.5:1.
  const secondary = tints ? 'text-tint-muted-foreground' : 'text-muted-foreground'
  const style = tints ? { '--tint': tints.light, '--tint-dark': tints.dark } as CSSProperties : undefined
  return (
    <CollectionFrame art={art} playback={playback} actions={actions} className={tints ? 'album-tint' : undefined} style={style}>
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

type PlayButtonsProps = {
  context: PlaybackContext
  onPlay: (shuffle: boolean) => void
  /** Nothing to play yet: the songs are on their way. */
  disabled?: boolean
  /** The songs shown, while they are only some of the collection (see client-core's `collectionPlayback`). */
  within?: readonly TrackSummary[]
}

/**
 * Play and Shuffle for a whole collection. While it is what plays, Play is Pause; paused, it goes
 * on from where it was. Shuffle always starts it again, shuffled.
 */
export function PlayButtons({ context, onPlay, disabled, within }: PlayButtonsProps) {
  const controls = usePlayerControls()
  const playback = useCollectionPlayback(context, within)
  return <PlaybackPair title={context.title ?? ''} playing={playback === 'playing'} disabled={disabled} onPlay={() => (playback ? controls.togglePlay() : onPlay(false))} onShuffle={() => onPlay(true)} />
}

/** The buttons alone: disabled, they keep their place on a page still loading. Their names say what they play, apart from the player's own. */
export function PlaybackPair({ title, playing = false, disabled, onPlay, onShuffle }: { title: string; playing?: boolean; disabled?: boolean; onPlay?: () => void; onShuffle?: () => void }) {
  return (
    <>
      <Button variant="primary" size="lg" className="rounded-full" aria-label={`${playing ? 'Pause' : 'Play'} ${title}`} disabled={disabled} onClick={onPlay}>
        {playing ? <Pause className="fill-current" /> : <Play className="fill-current" />}{playing ? 'Pause' : 'Play'}
      </Button>
      <Button size="lg" className="rounded-full bg-accent/80 text-foreground hover:bg-accent" aria-label={`Shuffle ${title}`} disabled={disabled} onClick={onShuffle}>
        <Shuffle />Shuffle
      </Button>
    </>
  )
}

/** The ⋯ menu beside a collection's heart: everything but Play and Shuffle. */
export function CollectionMenu({ entries, open, onOpenChange }: { entries: MenuEntry[]; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  return <DropdownMenu open={open} onOpenChange={onOpenChange} align="start" entries={entries} trigger={<IconButton label="More options" size="lg"><MoreHorizontal /></IconButton>} />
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

/** The collection's heart and Want, with room for the ⋯ menu. */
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
