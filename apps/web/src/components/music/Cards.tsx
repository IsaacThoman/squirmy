import { DownloadedBadge } from '@/offline/DownloadedBadge'
import type { DownloadTarget } from '@/lib/offline-downloads'
import { mixRefreshPhrase } from '@squirmy/client-core'
import type { AlbumSummary, ArtistSummary, MixSummary, PlaylistSummary } from '@squirmy/contracts'
import { BookmarkCheck, BookmarkPlus, Pin, PinOff, Play } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { usePrefetch, type PrefetchHandlers } from '@/api/prefetch'
import { AnchoredMenu, type MenuEntry } from '@/components/ui/menu'
import { Tooltip } from '@/components/ui/tooltip'
import { albumPresentation, ARTIST_BLOCKED_LABEL, artistBlocked, canFetch, isArtistBlocked, releaseSubtitle, UNAVAILABLE_LABEL } from '@/lib/catalog'
import { mixPath } from '@/lib/mix-recipe'
import { cn } from '@/lib/utils'
import { useLibraryFailure } from '@/player/library-context'
import { useViewer } from '@/player/on-demand-context'
import { useAlbumMenu } from '@/player/use-album-menu'
import { usePlaylistMenu } from '@/player/use-playlist-menu'
import { endTrackDrag, startCollectionDrag, type CollectionDrag } from '@/lib/drag'
import { useResultMenus } from './result-menus'
import { LikedCover, MixCover, PlaylistCover } from './CollectionArt'
import { Cover } from './Cover'
import { appendMenuEntries, useTrackRowMenu, type AnchoredMenuState } from './TrackRowMenu'

type CardProps = {
  /** A short tile for Jump back in. The artwork, link and menu behave as on a full card. */
  compact?: boolean
  to: string
  title: string
  subtitle: ReactNode
  art: ReactNode
  onPlay?: () => void
  /** For music that does not play: a bookmark that adds it (`id`) to the Wantlist, shown while wanted. */
  want?: { id: string; wanted: boolean; onChange: (wanted: boolean) => void }
  dimmed?: boolean
  /** Nothing on it plays for this user: said in words, not only by the gray. */
  unavailable?: boolean | string
  /** Round artwork with centered text, for artists. */
  round?: boolean
  /** Starts loading the linked page when the card is hovered, focused or pressed. */
  prefetch?: PrefetchHandlers
  /** A menu, from the ⋯ button by the title and from a right-click on the card. */
  menu?: CardMenu
  /** The menu from a right-click (or a long press) alone, with no ⋯ button: cards that never had one keep their look. */
  contextOnly?: boolean
  pin?: CardPin
  download?: DownloadTarget
  /** An album or playlist dragged onto a sidebar playlist, the queue or the player brings its songs. */
  drag?: CollectionDrag
}

/** What a card's or row's menu offers. `render` mounts its hooks only once the menu opens. */
export type CardMenu =
  | { entries: MenuEntry[]; onOpenChange?: (open: boolean) => void }
  | { render: (menuProps: AnchoredMenuState, append: MenuEntry[]) => ReactNode }

/**
 * Pinning to the top of the Library's All, where the card is listed there: a pin by the
 * subtitle while pinned, and Pin or Unpin at the end of the menu.
 */
export type CardPin = { pinned: boolean; onToggle: () => void | Promise<unknown> }

/** The pin entry appended to a card's menu, if any. */
function pinEntry(pin: CardPin | undefined): MenuEntry[] {
  if (!pin) return []
  return [pin.pinned
    ? { label: 'Unpin', icon: <PinOff />, onSelect: pin.onToggle }
    : { label: 'Pin to top', icon: <Pin />, onSelect: pin.onToggle }]
}

/** The mark of a pinned card or row, before its subtitle. */
function PinnedMark() {
  return <><Pin aria-hidden className="mr-1 inline size-3 -translate-y-px fill-current text-primary" /><span className="sr-only">Pinned, </span></>
}

/** A button over the corner of a card's artwork. It rises in when the card is hovered or it takes focus. */
const overArt = 'absolute bottom-2 right-2 z-10 flex size-10 items-center justify-center rounded-full outline-none transition duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const revealed = 'translate-y-1 opacity-0 focus-visible:translate-y-0 focus-visible:opacity-100 group-hover/card:translate-y-0 group-hover/card:opacity-100'
/** The ⋯ button: shown while the card is hovered, it or the menu has focus, or the menu is open; always on touch screens. */
const menuRevealed = 'md:pointer-fine:opacity-0 md:pointer-fine:group-hover/card:opacity-100 md:pointer-fine:focus-visible:opacity-100 md:pointer-fine:data-[state=open]:opacity-100'

/**
 * A finger cannot hover, so a revealed button would be an invisible target over the artwork, and
 * a tap there would play instead of open. Touch screens leave it out: the art opens the page,
 * which has its own Play.
 */
const hoverOnly = 'hidden pointer-fine:flex'

/** The round play button over a card's artwork, and over a row's in the list layout. */
function PlayButton({ title, onPlay, className }: { title: string; onPlay: () => void; className?: string }) {
  return (
    <button type="button" aria-label={`Play ${title}`} onClick={onPlay} className={cn(overArt, revealed, hoverOnly, 'bg-primary text-primary-foreground shadow-lg hover:bg-primary/90 active:scale-95', className)}>
      <Play className="size-4 translate-x-px" fill="currentColor" />
    </button>
  )
}

/**
 * What an unavailable card or row says, as a track row does: the gray alone is a color cue, so the
 * subtitle leads with the words, and the link's name carries them for screen readers.
 */
function UnavailableNote({ label = UNAVAILABLE_LABEL }: { label?: string }) {
  return <span aria-hidden>{label} · </span>
}
const unavailableName = (label = UNAVAILABLE_LABEL) => <span className="sr-only"> ({label})</span>

function renderCardMenu(menu: CardMenu | undefined, pin: CardPin | undefined, menuProps: AnchoredMenuState | null): ReactNode {
  if (!menuProps) return null
  const append = pinEntry(pin)
  if (!menu) return <AnchoredMenu {...menuProps} entries={append} />
  if ('render' in menu) return menu.render(menuProps, append)
  return (
    <AnchoredMenu
      {...menuProps}
      onOpenChange={next => {
        menuProps.onOpenChange(next)
        menu.onOpenChange?.(next)
      }}
      entries={appendMenuEntries(menu.entries, append)}
    />
  )
}

function AlbumAnchoredMenu({ album, onPlay, append, menuProps }: { album: AlbumSummary; onPlay?: () => void; append: MenuEntry[]; menuProps: AnchoredMenuState }) {
  const { entries, onOpenChange } = useAlbumMenu(album, onPlay, menuProps.open)
  return (
    <AnchoredMenu
      {...menuProps}
      onOpenChange={next => {
        menuProps.onOpenChange(next)
        onOpenChange(next)
      }}
      entries={appendMenuEntries(entries, append)}
    />
  )
}

export function ArtistAnchoredMenu({ artist, append, menuProps }: { artist: ArtistSummary; append: MenuEntry[]; menuProps: AnchoredMenuState }) {
  const menus = useResultMenus()
  return <AnchoredMenu {...menuProps} entries={appendMenuEntries(menus({ type: 'artist', artist }), append)} />
}

function PlaylistAnchoredMenu({ playlist, onPlay, append, menuProps }: { playlist: PlaylistSummary; onPlay?: () => void; append: MenuEntry[]; menuProps: AnchoredMenuState }) {
  const { entries } = usePlaylistMenu(playlist, onPlay)
  return <AnchoredMenu {...menuProps} entries={appendMenuEntries(entries, append)} />
}

/** Artwork, a title and a subtitle, linking to a page. The whole card is the link. */
function Card({ compact, to, title, subtitle, art, onPlay, want, dimmed, unavailable, round, prefetch, menu: own, contextOnly = false, pin, drag, download }: CardProps) {
  const hasMenu = Boolean(own || pin)
  const { rowProps, trigger, menuProps } = useTrackRowMenu({ enabled: hasMenu })
  const unavailableLabel = typeof unavailable === 'string' ? unavailable : UNAVAILABLE_LABEL
  return (
    <div
      {...rowProps}
      // The card is a link, which the browser lets be dragged; this adds what the app's drop targets read.
      onDragStart={drag && (event => startCollectionDrag(event, drag))}
      onDragEnd={drag && endTrackDrag}
      className={cn(
        'group/card relative flex min-w-0',
        hasMenu && '[-webkit-touch-callout:none]',
        compact
          ? '@container/tile items-center gap-2 rounded-lg bg-muted/80 pr-2 transition-colors hover:bg-accent sm:gap-3'
          : cn('flex-col', round && 'items-center text-center'),
      )}
    >
      <div className={cn('relative', compact ? 'w-12 shrink-0 min-[360px]:w-14 md:w-16' : 'w-full', compact && round && 'p-1.5')}>
        {art}
        <div aria-hidden className={cn('pointer-events-none absolute inset-0 transition-colors duration-150 group-hover/card:bg-black/10', round ? 'rounded-full' : 'rounded-cover', compact && round && 'inset-1.5')} />
        {onPlay && <PlayButton title={title} onPlay={onPlay} className={compact ? 'inset-0 m-auto' : undefined} />}
        {want && !onPlay && <WantButton title={title} want={want} />}
      </div>
      <div className={compact ? 'min-w-0 flex-1' : 'contents'}>
        <div className={cn('flex w-full min-w-0 items-center gap-1', !compact && 'mt-2')}>
          <Link
            to={to}
            title={title}
            {...prefetch}
            className={cn(
              'min-w-0 flex-1 text-sm font-medium outline-none after:absolute after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring',
              compact ? 'after:inset-0' : 'after:-inset-1',
              dimmed && 'text-muted-foreground',
            )}
          >
            <span className={cn(
              'line-clamp-2 wrap-anywhere',
              compact ? 'text-[13px] font-semibold leading-tight max-[360px]:line-clamp-3 max-[360px]:text-xs/3.5 @min-[15rem]/tile:text-sm/5' : 'md:line-clamp-1',
            )}>{title}</span>
            {Boolean(unavailable) && unavailableName(unavailableLabel)}
          </Link>
          {download && <DownloadedBadge target={download} />}
          {!compact && hasMenu && (!contextOnly || pin) && trigger(title, cn('relative z-10 -my-1 -mr-1 size-6 [&_svg]:size-4', menuRevealed))}
        </div>
        {/*
          * Words, not a target: a press on them belongs to the card's link (its pseudo-element
          * covers the card). Faded, the line is a layer of its own and would take the press.
          */}
        <div className={cn('pointer-events-none w-full truncate text-xs text-muted-foreground', compact && !unavailable && '@max-[15rem]/tile:sr-only', dimmed && 'opacity-70')}>{pin?.pinned && <PinnedMark />}{Boolean(unavailable) && <UnavailableNote label={unavailableLabel} />}{subtitle}</div>
      </div>
      {compact && hasMenu && trigger(title, cn('z-10 hidden size-8 @min-[15rem]/tile:inline-flex', menuRevealed))}
      {renderCardMenu(own, pin, menuProps)}
    </div>
  )
}

/**
 * The card's Wantlist bookmark. A change the server refuses goes back, and says so beside the
 * bookmark for a few seconds, which stays in sight meanwhile.
 */
function WantButton({ title, want }: { title: string; want: NonNullable<CardProps['want']> }) {
  const failure = useLibraryFailure(`want:${want.id}`)
  const label = want.wanted ? `Remove ${title} from Wantlist` : `Add ${title} to Wantlist`
  // Always in a tooltip, open only for a failure: the button stays the same element, and keeps focus, when one comes.
  return (
    <Tooltip label={failure ?? label} open={Boolean(failure)} tone="error">
      <button
        type="button"
        aria-label={label}
        aria-pressed={want.wanted}
        onClick={() => want.onChange(!want.wanted)}
        className={cn(overArt, 'border bg-popover shadow-md hover:bg-accent', want.wanted || failure ? 'text-primary' : cn(revealed, hoverOnly, 'text-popover-foreground'), failure && 'opacity-100')}
      >
        {want.wanted ? <BookmarkCheck className="size-4" /> : <BookmarkPlus className="size-4" />}
      </button>
    </Tooltip>
  )
}

type AlbumCardProps = {
  compact?: boolean
  album: AlbumSummary
  onPlay?: () => void
  /** Offered on albums that do not play, while the server has the Wantlist on. */
  wanted?: boolean
  onWant?: (wanted: boolean) => void
  /**
   * What the line under the title says. Artist pages show the year instead of the artist, and
   * the artist with the year on a record of someone else's that credits them.
   */
  subtitle?: 'artist' | 'year' | 'artist-year'
  pin?: CardPin
  /** Forces the album card grayed out and unplayable with this reason (e.g. on a blocked artist's page). */
  forceDimmed?: string
}

/**
 * An album that plays looks the same whether the server has all of it, part of it or none of it
 * yet: availability does not add a badge or count. It is dimmed only when nothing on it would play for this user.
 */
export function AlbumCard({ album, onPlay, wanted = false, onWant, subtitle = 'artist', pin, forceDimmed, compact }: AlbumCardProps) {
  const viewer = useViewer()
  const blockedReason = forceDimmed ?? (artistBlocked(album, viewer) ? ARTIST_BLOCKED_LABEL : undefined)
  const dimmed = Boolean(blockedReason) || albumPresentation(album, viewer) === 'dimmed'
  const prefetch = usePrefetch({ kind: 'album', id: album.id })
  const menu: CardMenu = {
    render: (menuProps, append) => <AlbumAnchoredMenu album={album} onPlay={dimmed ? undefined : onPlay} append={append} menuProps={menuProps} />,
  }
  return (
    <Card
      compact={compact}
      to={`/album/${album.id}`}
      prefetch={prefetch}
      title={album.title}
      download={{ kind: 'album', summary: album }}
      subtitle={subtitle === 'year'
        ? releaseSubtitle(album)
        : subtitle === 'artist-year' ? [album.artistCredit, album.year].filter(Boolean).join(' · ') : album.artistCredit}
      art={<Cover artwork={album.artwork} size={compact ? 96 : 160} dimmed={dimmed} />}
      onPlay={dimmed ? undefined : onPlay}
      want={dimmed && !blockedReason && onWant ? { id: album.id, wanted, onChange: onWant } : undefined}
      dimmed={dimmed}
      unavailable={dimmed ? (blockedReason ?? true) : false}
      menu={menu}
      pin={pin}
      drag={{ kind: 'album', id: album.id, title: album.title }}
    />
  )
}

export function ArtistCard({ artist, pin, compact }: { compact?: boolean; artist: ArtistSummary; pin?: CardPin }) {
  const prefetch = usePrefetch({ kind: 'artist', id: artist.id })
  const viewer = useViewer()
  const blocked = Boolean(artist.blocked) || isArtistBlocked(artist.id, viewer)
  // A requester plays any artist; for others, one with nothing in their library has little that plays.
  const dimmed = blocked || (!artist.inLibrary && !canFetch(viewer))
  const menu: CardMenu = {
    render: (menuProps, append) => <ArtistAnchoredMenu artist={artist} append={append} menuProps={menuProps} />,
  }
  return (
    <Card
      compact={compact}
      to={`/artist/${artist.id}`}
      prefetch={prefetch}
      title={artist.name}
      subtitle={blocked ? 'Artist · Blocked' : 'Artist'}
      round
      dimmed={dimmed}
      pin={pin}
      menu={menu}
      contextOnly
      art={artist.image ? <Cover artwork={artist.image} size={compact ? 96 : 160} round dimmed={dimmed} /> : <Monogram name={artist.name} className={cn(compact && 'text-lg', dimmed && 'opacity-55')} />}
    />
  )
}

/** A round initial for artists with no image. A `className` sets its size and the size of its letter. */
export function Monogram({ name, className }: { name: string; className?: string }) {
  return (
    <div aria-hidden className={cn('flex aspect-square w-full select-none items-center justify-center rounded-full bg-muted text-4xl font-medium text-muted-foreground ring-1 ring-inset ring-foreground/10', className)}>
      {name.slice(0, 1).toUpperCase()}
    </div>
  )
}

/** "Playlist · Mira". */
function PlaylistKind({ playlist }: { playlist: PlaylistSummary }) {
  return `Playlist · ${playlist.ownerName}`
}

export function PlaylistRow({ playlist, onPlay, className, pin }: { playlist: PlaylistSummary; onPlay?: () => void; className?: string; pin?: CardPin }) {
  const menu: CardMenu = {
    render: (menuProps, append) => <PlaylistAnchoredMenu playlist={playlist} onPlay={onPlay} append={append} menuProps={menuProps} />,
  }
  return (
    <CollectionRow
      to={`/playlist/${playlist.id}`}
      title={playlist.name}
      download={{ kind: 'playlist', summary: playlist }}
      drag={{ kind: 'playlist', id: playlist.id, title: playlist.name }}
      subtitle={<PlaylistKind playlist={playlist} />}
      art={<PlaylistCover artworks={playlist.artworks} name={playlist.name} size={96} className={className} />}
      onPlay={playlist.trackCount ? onPlay : undefined}
      menu={menu}
      pin={pin}
    />
  )
}

export function PlaylistCard({ playlist, onPlay, pin, compact }: { compact?: boolean; playlist: PlaylistSummary; onPlay?: () => void; pin?: CardPin }) {
  const menu: CardMenu = {
    render: (menuProps, append) => <PlaylistAnchoredMenu playlist={playlist} onPlay={onPlay} append={append} menuProps={menuProps} />,
  }
  return (
    <Card
      compact={compact}
      to={`/playlist/${playlist.id}`}
      title={playlist.name}
      download={{ kind: 'playlist', summary: playlist }}
      subtitle={<PlaylistKind playlist={playlist} />}
      art={<PlaylistCover artworks={playlist.artworks} name={playlist.name} size={compact ? 96 : 160} />}
      onPlay={playlist.trackCount ? onPlay : undefined}
      pin={pin}
      menu={menu}
      contextOnly
      drag={{ kind: 'playlist', id: playlist.id, title: playlist.name }}
    />
  )
}

/**
 * What a mix's card says under its name: its leading artists, or for a custom mix when it
 * refreshes (or that its last refresh failed), which also tells it from a mix saved from Home.
 */
function mixSubtitle(mix: MixSummary): string {
  if (!mix.custom) return mix.description
  return mix.lastRunError ? 'Last refresh failed' : mixRefreshPhrase(mix.schedule) ?? mix.description
}

/** A mix (Home's Made for you, saved in Library, discoverable preset, or the user's own): its cover, name and subtitle. */
export function MixCard({ mix, onPlay, menu, pin, compact }: { compact?: boolean; mix: MixSummary; onPlay?: () => void; menu?: CardMenu; pin?: CardPin }) {
  const playable = mix.trackCount > 0 || Boolean(mix.presetSlug) || mix.seed?.type === 'artist'
  return (
    <Card
      compact={compact}
      to={mixPath(mix)}
      title={mix.name}
      subtitle={mixSubtitle(mix)}
      art={<MixCover artworks={mix.artworks} name={mix.name} custom={mix.custom} />}
      onPlay={playable ? onPlay : undefined}
      pin={pin}
      menu={menu}
      drag={mix.trackCount ? { kind: 'mix', id: mix.id, title: mix.name } : undefined}
    />
  )
}

/** A mix as a row, for the Library's list layout. */
export function MixRow({ mix, onPlay, menu, className, pin }: { mix: MixSummary; onPlay?: () => void; menu?: CardMenu; className?: string; pin?: CardPin }) {
  const subtitle = ['Mix', mixSubtitle(mix)].filter(Boolean).join(' · ')
  const playable = mix.trackCount > 0 || Boolean(mix.presetSlug) || mix.seed?.type === 'artist'
  return (
    <CollectionRow
      to={mixPath(mix)}
      title={mix.name}
      subtitle={subtitle}
      art={<MixCover artworks={mix.artworks} name={mix.name} custom={mix.custom} className={className} />}
      onPlay={playable ? onPlay : undefined}
      menu={menu}
      pin={pin}
      drag={mix.trackCount ? { kind: 'mix', id: mix.id, title: mix.name } : undefined}
    />
  )
}

/** Liked Songs as a card, beside the playlists. `count` is "24 songs". */
export function LikedCard({ count, onPlay, pin, compact }: { compact?: boolean; count?: string; onPlay?: () => void; pin?: CardPin }) {
  return <Card compact={compact} to="/liked" title="Liked Songs" subtitle={count ? `Playlist · ${count}` : 'Playlist'} art={<LikedCover />} onPlay={onPlay} pin={pin} />
}

type CollectionRowProps = {
  to: string
  title: string
  subtitle: ReactNode
  /** Square artwork, round for artists; the row sizes it. */
  art: ReactNode
  dimmed?: boolean
  /** Nothing on it plays for this user, as on a card. */
  unavailable?: boolean | string
  prefetch?: PrefetchHandlers
  drag?: CollectionDrag
  /** The card's play button, over the artwork. */
  onPlay?: () => void
  menu?: CardMenu
  pin?: CardPin
  download?: DownloadTarget
}

/**
 * A card laid out as a row: small artwork, the title and a subtitle. The Library's list view. It
 * keeps the card's controls: the play button over the artwork, and its menu.
 */
export function CollectionRow({ to, title, subtitle, art, dimmed, unavailable, prefetch, drag, onPlay, menu: own, pin, download }: CollectionRowProps) {
  const hasMenu = Boolean(own || pin)
  const { rowProps, trigger, menuProps } = useTrackRowMenu({ enabled: hasMenu })
  const unavailableLabel = typeof unavailable === 'string' ? unavailable : UNAVAILABLE_LABEL
  return (
    <div {...rowProps} className={cn('group/card relative flex h-14 items-center gap-3 rounded-md px-2 transition-colors hover:bg-accent/60 has-[:focus-visible]:bg-accent/60 has-[[data-state=open]]:bg-accent/60 data-[state=open]:bg-accent/60', hasMenu && '[-webkit-touch-callout:none]')}>
      <div className="relative size-11 shrink-0">
        {art}
        {onPlay && <PlayButton title={title} onPlay={onPlay} className="inset-0 m-auto size-8 shadow-md" />}
      </div>
      <Link
        to={to}
        title={title}
        {...prefetch}
        draggable={Boolean(drag)}
        onDragStart={drag && (event => startCollectionDrag(event, drag))}
        onDragEnd={drag && endTrackDrag}
        className="min-w-0 flex-1 outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring"
      >
        <div dir="auto" className={cn('truncate text-sm font-medium', dimmed && 'text-muted-foreground')}>{title}{Boolean(unavailable) && unavailableName(unavailableLabel)}</div>
        {/* Words, not a target, as on a card: a press on them belongs to the row's link. */}
        <div className={cn('pointer-events-none truncate text-xs text-muted-foreground', dimmed && 'opacity-70')}>{pin?.pinned && <PinnedMark />}{Boolean(unavailable) && <UnavailableNote label={unavailableLabel} />}{subtitle}</div>
      </Link>
      {download && <DownloadedBadge target={download} />}
      {hasMenu && trigger(title, cn('relative z-10 size-8 [&_svg]:size-4', menuRevealed))}
      {renderCardMenu(own, pin, menuProps)}
    </div>
  )
}

/** An album as a row, with the card's play button and menu. */
export function AlbumRow({ album, onPlay, className, pin }: { album: AlbumSummary; onPlay?: () => void; className?: string; pin?: CardPin }) {
  const viewer = useViewer()
  const prefetch = usePrefetch({ kind: 'album', id: album.id })
  const blockedReason = artistBlocked(album, viewer) ? ARTIST_BLOCKED_LABEL : undefined
  const dimmed = Boolean(blockedReason) || albumPresentation(album, viewer) === 'dimmed'
  const menu: CardMenu = {
    render: (menuProps, append) => <AlbumAnchoredMenu album={album} onPlay={dimmed ? undefined : onPlay} append={append} menuProps={menuProps} />,
  }
  const subtitle = ['Album', album.artistCredit, album.year].filter(Boolean).join(' · ')
  return (
    <CollectionRow
      to={`/album/${album.id}`}
      title={album.title}
      download={{ kind: 'album', summary: album }}
      subtitle={subtitle}
      dimmed={dimmed}
      unavailable={dimmed ? (blockedReason ?? true) : false}
      prefetch={prefetch}
      onPlay={dimmed ? undefined : onPlay}
      menu={menu}
      pin={pin}
      drag={{ kind: 'album', id: album.id, title: album.title }}
      art={<Cover artwork={album.artwork} size={96} dimmed={dimmed} className={className} />}
    />
  )
}

/** A responsive grid of cards that fills the width. */
export function CardGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] compact:sm:grid-cols-[repeat(auto-fill,minmax(8rem,1fr))]', className)}>{children}</div>
}

/** A colored tile for browsing a genre, with a cover tilted into the corner, or a record where there is none. */
export function GenreTile({ name, color, art, onClick }: { name: string; color: string; art?: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Browse ${name}`}
      style={{ backgroundColor: color }}
      className="group relative h-24 overflow-hidden rounded-xl p-3.5 text-left outline-none transition-[filter] duration-150 hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <span className="relative z-10 line-clamp-2 max-w-[70%] text-base font-semibold leading-snug text-white">{name}</span>
      {art
        ? <div className="absolute -bottom-2 -right-2 w-16 rotate-12 shadow-cover">{art}</div>
        : (
          <span aria-hidden className="absolute -bottom-9 -right-9 flex size-28 items-center justify-center rounded-full border border-white/15 bg-white/5">
            <span className="flex size-[4.5rem] items-center justify-center rounded-full border border-white/15">
              <span className="size-7 rounded-full bg-white/15" />
            </span>
          </span>
        )}
    </button>
  )
}
