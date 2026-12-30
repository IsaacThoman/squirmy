import { DownloadedBadge } from '@/offline/DownloadedBadge'
import { useOffline } from '@/offline/context'
import { useDownloadMenu } from '@/offline/use-download-menu'
import { MemberAvatar } from '@/components/player/ListenTogether'
import type { AlbumDisc, PlaybackContext, TrackSummary } from '@squirmy/contracts'
import { ArrowDownFromLine, Clock3, Disc3, Music2, Pause, Play } from 'lucide-react'
import { Fragment, memo, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type MouseEvent } from 'react'
import { useNavigate } from 'react-router'
import { useScrollContainer } from '@/components/layout/scroll-context'
import { ExplicitBadge, Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { AnchoredMenu, type MenuEntry } from '@/components/ui/menu'
import { isPlayable, UNAVAILABLE_LABEL, unavailableLabel } from '@/lib/catalog'
import { dragBadge, draggedTracks, endTrackDrag, startTrackDrag } from '@/lib/drag'
import { TRACK_ROW_HEIGHT, useDensity } from '@/lib/density'
import { formatDuration, formatRelative } from '@/lib/format'
import { useEventCallback } from '@/lib/use-event-callback'
import { cn } from '@/lib/utils'
import { useFetchStatus, useViewer } from '@/player/on-demand-context'
import { PlayerControlsContext, useCurrentElsewhere, useTrackPlayback, useTrackSound } from '@/player/player-context'
import { ArtistLinks } from './ArtistLinks'
import { Cover } from './Cover'
import { Equalizer } from './Equalizer'
import { FetchMark } from './FetchMark'
import { SaveHeart } from './LibrarySave'
import { PrefetchLink } from './PrefetchLink'
import { onControl, SelectionContext, useSelected, useSelectionSize } from './selection'
import { songsLabel, trackMenuEntries } from './track-menu'
import { usePickedTracks, useTrackSelection, type TrackBatch } from './track-selection'
import { useTrackRowMenu, type AnchoredMenuState } from './TrackRowMenu'
import { useVirtualRows } from './use-virtual-rows'
import { useEndReached } from './use-end-reached'
import { observeWholeLinks } from './whole-links'

/**
 * `like` is the heart, which saves the track to the library or takes it out. `add-to:<playlist id>`
 * adds the track to a playlist; `add-to:new` starts one with it.
 */
export type TrackAction = 'play-next' | 'enqueue' | 'like' | 'cache-pin' | 'want' | 'similar-songs' | 'share' | 'download-file' | 'remove' | 'move-up' | 'move-down' | `add-to:${string}` | `rate:${number}` | `block-artist:${string}` | `unblock-artist:${string}` | 'block-track' | 'unblock-track'

export type PlaylistChoice = { id: string; name: string }

/**
 * - `album`: track numbers, no artwork, and the artists only on songs whose credit differs from
 *   the album's (`albumCredit`), as the iOS app does; for album pages.
 * - `playlist`: running numbers, artwork, album and (when the rows have `addedAt`) date added columns.
 * - `compact`: artwork instead of numbers, album column on wide screens; search and top tracks.
 */
export type TrackListVariant = 'album' | 'playlist' | 'compact'

type SharedProps = {
  variant?: TrackListVariant
  isWanted?: (track: TrackSummary) => boolean
  isCachePinned?: (track: TrackSummary) => boolean
  onPlay: (index: number) => void
  /** Resolves (or rejects) for the actions that answer later: the menu entry waits for those. */
  onAction?: (action: TrackAction, track: TrackSummary, index: number) => void | Promise<unknown>
  /** Playlists the track menu offers to add to. */
  playlists?: PlaylistChoice[]
  /** The menu offers star ratings (the user turned them on). */
  ratings?: boolean
  /** Makes the rows reorderable by dragging and from the menu (a playlist the user owns). */
  onMove?: (from: number, to: number) => void
  /** On an album page, the album's credit: a song credited the same says nothing under its title. */
  albumCredit?: string
  /** The server lets members make public links, so the menu offers Share. */
  canShare?: boolean
  /** The server lets this user download original audio files to disk. */
  canDownloadFile?: boolean
  /** Whether the server supports blocking songs and artists. */
  canBlock?: boolean
  /** What can be done to the rows picked with a click, ⌘/Ctrl-click, Shift-click or Shift+arrows. */
  batch?: TrackBatch
  /** Forces every row to appear grayed out and unplayable with this reason (e.g. on a blocked artist's page). */
  forceUnavailable?: string
  /**
   * Where the list plays from. The row of the song playing from another list starts this one
   * when clicked, rather than pausing, and offers to continue from it (`onContinue`).
   */
  context?: PlaybackContext
  /** Makes this list what plays after the song playing, which is the row at `index`, without stopping it. */
  onContinue?: (index: number) => void
}

/**
 * A row is its own size container, and its columns follow its width rather than the window's: the
 * sidebar, the queue and a page's own columns all change how much room a list has. As a row
 * narrows it gives up the album first, then the date added, then the duration; the title and
 * artist truncate; the heart and the menu never go. From 36rem a compact row's album gets a
 * column; a playlist's date added does from 42rem and its album from 56rem (from 42rem when it has
 * no dates). Durations appear from 20rem (28rem on a playlist). On the smallest
 * playlists the cover makes way for the song and artist.
 */
const columns: Record<TrackListVariant, string> = {
  album: 'grid-cols-[2rem_minmax(0,1fr)_auto]',
  playlist: 'grid-cols-[2rem_minmax(0,1fr)_auto] @2xl:grid-cols-[2rem_minmax(0,1fr)_7rem_auto] @4xl:grid-cols-[2rem_minmax(0,6fr)_minmax(0,4fr)_7rem_auto]',
  compact: 'grid-cols-[minmax(0,1fr)_auto] @xl:grid-cols-[minmax(0,6fr)_minmax(0,4fr)_auto]',
}

/** A playlist's rows have a date added column only when they know the date. */
const columnsOf = (variant: TrackListVariant, dated: boolean) => cn(
  variant === 'playlist' && !dated ? undatedColumns : columns[variant],
  // Give numbered tracks 16 more pixels for the title on phones. The number
  // keeps its column and neither of the trailing 44 px touch targets shrinks.
  variant !== 'compact' && '@max-sm:gap-x-1.5 @max-sm:-mr-1',
)
const undatedColumns = 'grid-cols-[2rem_minmax(0,1fr)_auto] @2xl:grid-cols-[2rem_minmax(0,6fr)_minmax(0,4fr)_auto]'

/** The column a variant's rows give the album from the width that has room for it. */
const albumColumns = { album: undefined, playlist: 'hidden @2xl:block', compact: 'hidden @xl:block' } satisfies Record<TrackListVariant, string | undefined>
/** A dated playlist keeps its dates longer than its albums. */
const albumColumnOf = (variant: TrackListVariant, dated: boolean) => (variant === 'playlist' && dated ? 'hidden @4xl:block' : albumColumns[variant])

/**
 * The last column: like, duration, menu. The header's has the same width, so the columns between
 * line up with the rows'.
 */
const actionsColumn = (variant: TrackListVariant) => cn(
  'flex shrink-0 items-center justify-end gap-1 pointer-coarse:gap-0',
  // On phone playlists the cover and number both take space before the title.
  variant === 'playlist' ? '@md:min-w-28 pointer-coarse:@md:min-w-32' : '@xs:min-w-28 pointer-coarse:@xs:min-w-32',
)
const durationVisible = (variant: TrackListVariant) => variant === 'playlist' ? '@md:block' : '@xs:block'

/**
 * Room in the last column for "Continue from here", kept on every row and on the header of a list
 * that can show it, from the width at which a column follows the title. The button shows on one
 * row only, and a wider last column on that row alone would move its album and date off the
 * others'. Narrower rows have nothing after the title to line up, so the title keeps that room.
 */
const continueRoom = {
  album: undefined,
  playlist: '@2xl:min-w-37 pointer-coarse:@2xl:min-w-43',
  compact: '@xl:min-w-37 pointer-coarse:@xl:min-w-43',
} satisfies Record<TrackListVariant, string | undefined>

/**
 * Controls that appear when their row is hovered, has the keyboard's focus anywhere in it or has
 * its menu open. Phones and touch screens, which cannot hover, always show them.
 */
const revealed = 'md:pointer-fine:opacity-0 md:pointer-fine:group-hover/row:opacity-100 md:pointer-fine:group-data-[state=open]/row:opacity-100 md:pointer-fine:group-has-[:focus-visible]/row:opacity-100 md:pointer-fine:group-has-[[data-state=open]]/row:opacity-100'

/**
 * The hairline under a row, as Apple's lists have: it starts under the title, past the number
 * and the cover, and gives way where a row has a fill (hovered, playing, picked, its menu open)
 * on that row and the one above it, so it never cuts across a fill's rounded corners.
 */
const ruleBase = 'after:pointer-events-none after:absolute after:bottom-0 after:left-(--rule-start) after:right-2 after:h-px after:bg-border/70 last:after:hidden hover:after:opacity-0 data-[state=open]:after:opacity-0 [&[aria-current]]:after:opacity-0 data-selected:after:opacity-0 [&:has(+li:hover)]:after:opacity-0 [&:has(+li[aria-current])]:after:opacity-0 [&:has(+li[data-selected])]:after:opacity-0 [&:has(+li[data-state=open])]:after:opacity-0'
const rule: Record<TrackListVariant, string> = {
  // The padding, the number and the gap.
  album: cn(ruleBase, '[--rule-start:3.25rem] @max-sm:[--rule-start:2.875rem]'),
  // The padding, the number, the cover (smaller in the compact density) and the gaps.
  playlist: cn(ruleBase,
    '[--rule-start:2.875rem] @xs:[--rule-start:5.625rem] @xs:compact:[--rule-start:5.375rem]',
    '@sm:[--rule-start:6rem] @sm:compact:[--rule-start:5.75rem]',
  ),
  // The padding, the cover and the gap.
  compact: cn(ruleBase, '[--rule-start:3.25rem] compact:[--rule-start:3rem]'),
}

/** The heart and the menu button: a finger's 44 px on touch screens, with no gap between them. */
const rowAction = 'pointer-coarse:size-11'

function useWholeLinks(track: TrackSummary, showArtists: boolean, showAlbum: boolean) {
  const creditLine = useRef<HTMLDivElement>(null)
  const albumLine = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => observeWholeLinks([creditLine.current, albumLine.current]),
    [track.artistCredit, track.artists, track.album?.title, showArtists, showAlbum])
  return { creditLine, albumLine }
}

/** Where a row dragged within its list would land: before or after the row under the pointer. */
type DropTarget = { index: number; side: 'before' | 'after' }
type Reorder = { list: string; count: number; targetRef: { current: DropTarget | null }; setTarget: (target: DropTarget | null) => void; onMove: (from: number, to: number) => void }

type TrackRowProps = Omit<SharedProps, 'onPlay' | 'isWanted' | 'isCachePinned' | 'onMove' | 'batch'> & {
  track: TrackSummary
  index: number
  /** The row's key in its list's selection. */
  selectionKey?: string
  /** The number in the first column; defaults to the row's position. */
  number?: number
  movementName?: string
  addedAt?: string
  addedByName?: string | null
  wanted?: boolean
  cachePinned?: boolean
  onPlay: () => void
  /** Owners such as the queue add their own entries to the menu. */
  extraMenu?: MenuEntry[]
  reorder?: Reorder
  dropSide?: 'before' | 'after'
  style?: CSSProperties
  setSize?: number
  onFocusRow?: (index: number) => void
  onDragRow?: (index: number | undefined) => void
  onMenuRow?: (index: number | undefined) => void
  /** False inside `TrackList`/`VirtualTrackList`, which share one `@container` wrapper for all rows. */
  contained?: boolean
}

type TrackRowMenuHostProps = {
  menuProps: AnchoredMenuState
  track: TrackSummary
  index: number
  selected: boolean
  picked: ReturnType<typeof usePickedTracks>
  unavailable: boolean
  forceUnavailable?: string
  wanted?: boolean
  cachePinned?: boolean
  playlists?: PlaylistChoice[]
  ratings?: boolean
  act: (action: TrackAction) => void | Promise<unknown>
  canShare?: boolean
  canDownloadFile?: boolean
  canBlock?: boolean
  extraMenu?: MenuEntry[]
  reorder?: Reorder
  onAlbumPage: boolean
  continueHere?: () => void
}

/** Mounted only while a track row's menu is open, so closed rows subscribe to nothing menu-only. */
function TrackRowMenuHost({ menuProps, track, index, selected, picked, unavailable, forceUnavailable, wanted, cachePinned, playlists, ratings, act, canShare, canDownloadFile, canBlock, extraMenu, reorder, onAlbumPage, continueHere }: TrackRowMenuHostProps) {
  const navigate = useNavigate()
  const viewer = useViewer()
  const offline = useOffline()
  const download = useDownloadMenu({ kind: 'track', summary: track }, () => [track], !forceUnavailable && track.availability === 'server' && isPlayable(track, viewer))
  const selectionSize = useSelectionSize(picked?.selection)
  const entries = selected && picked && selectionSize > 1
    ? picked.menu()
    : trackMenuEntries(track, { unavailable, wanted, cachePinned, playlists, ratings, act, navigate, canShare, canDownloadFile, canBlock, offline, extraMenu: [...download, ...(extraMenu ?? [])], reorder: reorder && { index, count: reorder.count }, onAlbumPage, blockedArtistIds: viewer?.blockedArtistIds, continueHere })
  return <AnchoredMenu {...menuProps} entries={entries} />
}

/**
 * One song. One on the server, the normal state, says nothing of it; one that playing would
 * fetch has a small cloud, and says how its fetch is going. One that does not play is gray and
 * says "Not available".
 */
export function TrackRow({ track, index, selectionKey, number, movementName, addedAt, addedByName, variant = 'album', wanted, cachePinned, onPlay, onAction, playlists, ratings, extraMenu, reorder, dropSide, style, albumCredit, canShare, canDownloadFile, canBlock, forceUnavailable, context, onContinue, setSize, onFocusRow, onDragRow, onMenuRow, contained = true }: TrackRowProps) {
  const { rowProps, trigger, menuProps, present } = useTrackRowMenu()
  useLayoutEffect(() => {
    if (!present || !onMenuRow) return
    onMenuRow(index)
    return () => onMenuRow(undefined)
  }, [present, index, onMenuRow])
  const viewer = useViewer()
  const controls = useContext(PlayerControlsContext)
  const rowSelection = useContext(SelectionContext)
  const picked = usePickedTracks()
  const selected = useSelected(selectionKey)
  // Only this row's part of the session: it renders again when it becomes or stops being the current track, or that track plays, pauses or waits.
  const playback = useTrackPlayback(track.id)
  const { liked } = track
  const fetch = useFetchStatus(track, useTrackSound(track.id))
  const playable = isPlayable(track, viewer)
  const unavailable = Boolean(forceUnavailable) || playback === 'failed' || !playable
  // A song that failed to play says so; one gray for being explicit or blocked says that.
  const unavailableText = forceUnavailable ?? (playback === 'failed' ? (fetch === 'failed' && playable ? 'Failed' : UNAVAILABLE_LABEL) : unavailableLabel(track, viewer))
  const current = playback !== null && playback !== 'failed'
  const playing = playback === 'playing' || playback === 'loading'
  // A song still being fetched is not playing yet, so its row does not look as if it were.
  const loading = playback === 'loading' || (playback === 'playing' && (fetch === 'waiting' || fetch === 'getting'))
  // The song playing, from another list: this list starts from it, rather than the row pausing it.
  const elsewhere = useCurrentElsewhere(track.id, context)
  const play = current && !elsewhere ? controls?.togglePlay ?? onPlay : onPlay
  const continueHere = elsewhere && onContinue && !unavailable ? () => onContinue(index) : undefined
  const act = (action: TrackAction) => onAction?.(action, track, index)
  /**
   * A finger cannot hover to find the play button over the number or the artwork, so on a touch
   * screen a tap anywhere on the row plays it, as music apps do; the links and buttons in the
   * row keep their own taps. A mouse keeps the double-click, so a click can select text or a row.
   */
  const pointer = useRef<string | null>(null)
  const onRowClick = (event: MouseEvent) => {
    if (present || !event.currentTarget.contains(event.target as Node) || onControl(event.target, event.currentTarget)) return
    // A mouse picks rows, as in a desktop music app: a click, ⌘/Ctrl-click and Shift-click.
    if (pointer.current !== 'touch') return rowSelection?.onRowClick(index, event)
    if (!unavailable) play()
  }

  const onDragOver = (event: DragEvent) => {
    const drag = draggedTracks(event)
    if (!reorder || drag?.list !== reorder.list) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const side = drag.index < index ? 'after' : 'before'
    const target = drag.index === index ? null : { index, side } as const
    const currentTarget = reorder.targetRef.current
    if (target?.index !== currentTarget?.index || target?.side !== currentTarget?.side) reorder.setTarget(target)
  }
  const onDrop = (event: DragEvent) => {
    const drag = draggedTracks(event)
    if (!reorder || drag?.list !== reorder.list) return
    event.preventDefault()
    reorder.setTarget(null)
    if (drag.index !== index) reorder.onMove(drag.index, index)
  }

  const album = variant === 'album'
  // Over artwork the button and the markers are white; in the number column they take the text's colors.
  const playButton = (overArt: boolean) => !unavailable && (
    <button
      type="button"
      data-slot="row-play"
      aria-label={playing && !elsewhere ? `Pause ${track.title}` : `Play ${track.title}`}
      onClick={play}
      className={cn(
        'peer absolute inset-0 flex items-center justify-center opacity-0 outline-none transition-opacity focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover/row:opacity-100 group-data-[state=open]/row:opacity-100',
        overArt ? 'rounded-cover-sm text-white' : 'rounded-md text-foreground',
        !overArt && current && !playing && 'pointer-coarse:opacity-100',
      )}
    >
      {playing && !elsewhere ? <Pause className="size-3.5" fill="currentColor" /> : <Play className="size-3.5" fill="currentColor" />}
    </button>
  )
  const marker = (overArt: boolean) => (loading
    ? <Spinner label="Loading" className={cn('size-4', overArt ? 'text-white' : 'text-primary')} />
    : current ? <Equalizer playing={playing} className={cn(overArt && 'text-white')} /> : null)
  /**
   * What the play button replaces while the row is hovered or the button has focus. Faded out it
   * still paints over the button (its opacity makes it a layer of its own), so it lets clicks through.
   */
  const resting = cn('pointer-events-none transition-opacity', variant !== 'compact' && current && !playing && 'pointer-coarse:opacity-0', !unavailable && 'group-hover/row:opacity-0 group-data-[state=open]/row:opacity-0 peer-focus-visible:opacity-0')

  const title = (
    <div className="flex min-w-0 items-center gap-1.5">
      <span title={track.title} className={cn('truncate text-sm', unavailable && 'text-muted-foreground')}>{movementName ?? track.title}</span>
      <DownloadedBadge track={track} />
      {!unavailable && <FetchMark status={fetch} />}
      {track.explicit && <ExplicitBadge />}
      {unavailable && <span className="sr-only">({unavailableText})</span>}
      {selected && <span className="sr-only">(selected)</span>}
    </div>
  )
  // Under the title. On an album page only where they are not the album's own (a featured artist):
  // a column repeating the album's artist on every row says nothing.
  const showArtists = !album || albumCredit === undefined || track.artistCredit !== albumCredit
  const albumColumn = albumColumnOf(variant, addedAt !== undefined)
  const { creditLine, albumLine } = useWholeLinks(track, showArtists, Boolean(albumColumn))
  // A link the ellipsis cuts leaves the Tab order (`useWholeLinks`); the tooltip has the whole credit.
  const artists = (
    <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      {unavailable && <span aria-hidden className="max-w-full shrink-0 truncate">{unavailableText}</span>}
      {showArtists && (
        <div ref={creditLine} title={track.artistCredit} className="min-w-0 truncate">
          {unavailable && <span aria-hidden>· </span>}
          <ArtistLinks credit={track} plain={unavailable} />
        </div>
      )}
      {addedByName && <span title={`Added by ${addedByName}`} className="flex min-w-0 items-center gap-1">
        <MemberAvatar name={addedByName} className="size-3.5 text-[8px]" />
        <span className="truncate"><span className="sr-only">Added by </span>{addedByName}</span>
      </span>}
    </div>
  )

  return (
    <li
      {...rowProps}
      onKeyDown={event => {
        rowProps.onKeyDown?.(event)
        rowSelection?.onRowKeyDown(index, event)
      }}
      data-slot="track-row"
      data-row-index={index}
      data-selected={selected || undefined}
      aria-posinset={setSize === undefined ? undefined : index + 1}
      aria-setsize={setSize}
      onFocus={() => onFocusRow?.(index)}
      aria-current={current ? 'true' : undefined}
      // Only playing is unavailable, and the title says so to screen readers; the heart and the
      // menu still work, so the row is not marked disabled (that would disable them too).
      title={unavailable ? unavailableText : undefined}
      onDoubleClick={event => {
        if (unavailable || !event.currentTarget.contains(event.target as Node) || onControl(event.target, event.currentTarget)) return
        play()
      }}
      onPointerDown={event => {
        pointer.current = event.pointerType
        rowProps.onPointerDown?.(event)
      }}
      onClick={onRowClick}
      draggable
      onDragStart={event => {
        onDragRow?.(index)
        // A picked row takes the others picked with it, in the list's order; they are not reordered.
        const several = selected ? picked?.several() : null
        startTrackDrag(event, { tracks: several ?? [track], list: several ? null : reorder?.list ?? null, index })
        if (several) dragBadge(event, songsLabel(several.length))
      }}
      onDragEnd={() => {
        onDragRow?.(undefined)
        endTrackDrag()
        reorder?.setTarget(null)
      }}
      onDragOver={reorder && onDragOver}
      onDrop={reorder && onDrop}
      data-drop={dropSide}
      style={style}
      className={cn(
        'group/row relative select-none [-webkit-touch-callout:none] rounded-md px-2 transition-colors data-[state=open]:bg-accent/60',
        contained && '@container',
        rule[variant],
        'data-[drop=after]:shadow-[inset_0_-2px_0_var(--primary)] data-[drop=before]:shadow-[inset_0_2px_0_var(--primary)]',
        // Unavailable songs still have readable credits and active links.
        unavailable ? 'text-muted-foreground' : 'hover:bg-accent/60 has-[:focus-visible]:bg-accent/60 has-[[data-state=open]]:bg-accent/60 pointer-coarse:active:bg-accent/60',
        // The playing song also has a quiet fill: in themes whose action color is close to the
        // text (Pulpo's near-white or near-black) its title's color alone does not stand out.
        current && 'bg-accent/40',
        // A picked row has the full fill, as hover's fill is a lighter one of the same color.
        selected && 'bg-accent hover:bg-accent has-[:focus-visible]:bg-accent',
      )}
    >
      <div className={cn('grid h-11 content-center items-center gap-x-3 compact:h-9', columnsOf(variant, addedAt !== undefined))}>
        {variant === 'compact' ? null : (
          <div className="relative flex h-8 items-center justify-center text-sm tabular text-muted-foreground">
            {playButton(false)}
            <span className={resting}>{marker(false) ?? number ?? index + 1}</span>
          </div>
        )}

        {album ? <div className="min-w-0">{title}{(showArtists || unavailable) && artists}</div> : (
          <div className="flex min-w-0 items-center gap-3">
            <div className={cn('relative size-8 shrink-0 compact:size-7', variant === 'playlist' && '@max-xs:hidden')}>
              <Cover artwork={track.album?.artwork ?? null} size={96} dimmed={unavailable} className="size-8 rounded-cover-sm compact:size-7" />
              {variant === 'compact' && (
                <div className={cn('absolute inset-0 flex items-center justify-center rounded-cover-sm transition-colors', current ? 'bg-black/50' : !unavailable && 'group-hover/row:bg-black/50 group-data-[state=open]/row:bg-black/50 has-[:focus-visible]:bg-black/50')}>
                  {playButton(true)}
                  <span className={resting}>{marker(true)}</span>
                </div>
              )}
            </div>
            <div className="min-w-0">
              {title}
              {artists}
            </div>
          </div>
        )}

        {albumColumn && (
          <div ref={albumLine} className={cn('min-w-0 truncate text-sm text-muted-foreground', albumColumn)}>
            {track.album && <PrefetchLink kind="album" id={track.album.id} to={`/album/${track.album.id}`} title={track.album.title} className={cn('hover:underline', !unavailable && 'hover:text-foreground')}>{track.album.title}</PrefetchLink>}
          </div>
        )}
        {variant === 'playlist' && addedAt !== undefined && <div className="hidden truncate text-sm text-muted-foreground @2xl:block">{formatRelative(addedAt)}</div>}

        <div className={cn(actionsColumn(variant), onContinue && continueRoom[variant])}>
          {continueHere && (
            <IconButton label="Continue from here" size="sm" className={cn(rowAction, '@max-md:hidden')} onClick={continueHere}>
              <ArrowDownFromLine />
            </IconButton>
          )}
          {onAction && <SaveHeart id={track.id} liked={liked} onToggle={() => act('like')} title={track.title} tooltip={false} size="sm" className={cn(rowAction, !liked && revealed)} />}
          <span className={cn('hidden min-w-10 shrink-0 whitespace-nowrap text-right text-xs tabular text-muted-foreground', durationVisible(variant))}>{track.durationMs ? formatDuration(track.durationMs) : '–'}</span>
          {trigger(track.title, cn(rowAction, revealed))}
          {menuProps && (
            <TrackRowMenuHost
              menuProps={menuProps}
              track={track}
              index={index}
              selected={selected}
              picked={picked}
              unavailable={unavailable}
              forceUnavailable={forceUnavailable}
              wanted={wanted}
              cachePinned={cachePinned}
              playlists={playlists}
              ratings={ratings}
              act={act}
              canShare={canShare}
              canDownloadFile={canDownloadFile}
              canBlock={canBlock}
              extraMenu={extraMenu}
              reorder={reorder}
              onAlbumPage={variant === 'album'}
              continueHere={continueHere}
            />
          )}
        </div>
      </div>
    </li>
  )
}

/** The names of the columns, laid out as a row is so that they sit over them. */
function ListHeader({ variant, dated, continuable, className }: { variant: TrackListVariant; dated: boolean; continuable: boolean; className?: string }) {
  return (
    <div aria-hidden className={cn('mb-1 border-b px-2 text-[11px] font-medium uppercase tracking-wider text-muted-foreground', className)}>
      <div className={cn('grid h-8 items-center gap-x-3', columnsOf(variant, dated))}>
        {variant !== 'compact' && <span className="text-center">#</span>}
        <span>Title</span>
        {albumColumnOf(variant, dated) && <span className={albumColumnOf(variant, dated)}>Album</span>}
        {variant === 'playlist' && dated && <span className="hidden @2xl:block">Added</span>}
        {/* The clock sits over the durations, which end where the menu button starts. */}
        <span className={cn(actionsColumn(variant), continuable && continueRoom[variant], 'pr-9 pointer-coarse:pr-11')}><Clock3 className={cn('hidden size-3.5', durationVisible(variant))} /></span>
      </div>
    </div>
  )
}

export function DiscHeader({ disc, title, style }: { disc: number; title: string | null; style?: CSSProperties }) {
  return (
    <li style={style} className="flex h-10 items-end gap-3 px-2 pb-2 text-xs font-medium text-muted-foreground first:h-8">
      <span className="flex w-8 justify-center"><Disc3 aria-hidden className="size-3.5" /></span>
      <span>Disc {disc}{title && <span className="font-normal"> · {title}</span>}</span>
    </li>
  )
}

/** Lists larger than this auto-virtualize so box sets and large wantlists mount in constant time. */
const AUTO_VIRTUALIZE_AT = 80

type FlatTrackEntry =
  | { kind: 'disc'; key: string; disc: number; title: string | null }
  | { kind: 'work'; key: string; title: string }
  | { kind: 'track'; key: string; track: TrackSummary; index: number; number?: number; movementName?: string }

type TrackListProps = SharedProps & {
  tracks: TrackSummary[]
  /** Album pages pass their discs to get a header per disc when there is more than one. */
  discs?: AlbumDisc[]
  /** Parallel to `tracks`; the playlist variant shows it. */
  addedAt?: string[]
  addedByNames?: (string | null | undefined)[]
  header?: boolean
  label: string
}

/** Drag state for lists whose rows can be reordered. Keeps one identity across scroll frames. */
function useReorder(count: number, onMove: SharedProps['onMove']): { reorder: Reorder; target: DropTarget | null } | undefined {
  const list = useId()
  const [target, setTargetState] = useState<DropTarget | null>(null)
  const targetRef = useRef<DropTarget | null>(null)
  const stableMove = useEventCallback((from: number, to: number) => onMove?.(from, to))
  const setTarget = useEventCallback((next: DropTarget | null) => {
    targetRef.current = next
    setTargetState(next)
  })
  const hasMove = Boolean(onMove)
  const reorder = useMemo<Reorder | undefined>(() => (
    hasMove ? { list, count, targetRef, setTarget, onMove: stableMove } : undefined
  ), [hasMove, list, count, setTarget, stableMove])
  return reorder ? { reorder, target } : undefined
}

/** A row's key in its list's selection: a playlist's item id, else the song's. */
function useSelectionKeys(tracks: TrackSummary[], getItemKey?: (index: number) => string) {
  return useMemo(() => tracks.map((track, index) => getItemKey?.(index) ?? track.id), [tracks, getItemKey])
}

export function TrackList(props: TrackListProps) {
  if (props.tracks.length > AUTO_VIRTUALIZE_AT) return <AutoVirtualTrackList {...props} />
  return <PlainTrackList {...props} />
}

function PlainTrackList({ tracks, discs, addedAt, addedByNames, header = true, label, variant = 'album', isWanted, isCachePinned, onPlay, onMove, batch, ...rest }: TrackListProps) {
  const reorderState = useReorder(tracks.length, onMove)
  const list = useRef<HTMLOListElement>(null)
  const keys = useSelectionKeys(tracks)
  const selection = useTrackSelection({ tracks, keys, batch, list, onAlbumPage: variant === 'album' })
  const showDiscs = discs && discs.length > 1
  const starts = discs?.map((_, index) => discs.slice(0, index).reduce((sum, disc) => sum + disc.tracks.length, 0)) ?? []
  const workCounts = new Map<string, number>()
  if (variant === 'album') {
    for (const track of tracks) {
      if (track.works?.length !== 1) continue
      const id = track.works[0]!.id
      workCounts.set(id, (workCounts.get(id) ?? 0) + 1)
    }
  }
  const rows = (items: TrackSummary[], start: number) => items.map((track, i) => {
    const work = track.works?.length === 1 ? track.works[0] : undefined
    const grouped = work && (workCounts.get(work.id) ?? 0) > 1 ? work : undefined
    const previous = items[i - 1]?.works
    const heading = grouped && !(previous?.length === 1 && previous[0]?.id === grouped.id)
    return (
      <Fragment key={`${track.id}-${start + i}`}>
        {heading && (
          <li className="flex items-center gap-3 px-2 pb-2 pt-4 text-sm font-medium text-muted-foreground">
            <span className="flex w-8 shrink-0 justify-center"><Music2 aria-hidden className="size-3.5" /></span>
            <h3>{grouped.title}</h3>
          </li>
        )}
        <TrackRow
          track={track}
          index={start + i}
          selectionKey={keys[start + i]}
          number={variant === 'album' ? grouped?.movementNumber ?? track.position ?? start + i + 1 : undefined}
          movementName={grouped?.movementName}
          addedAt={addedAt?.[start + i]}
          addedByName={addedByNames?.[start + i]}
          variant={variant}
          wanted={isWanted?.(track)}
          cachePinned={isCachePinned?.(track)}
          onPlay={() => onPlay(start + i)}
          reorder={reorderState?.reorder}
          dropSide={reorderState?.target?.index === start + i ? reorderState.target.side : undefined}
          contained={false}
          {...rest}
        />
      </Fragment>
    )
  })
  return selection.provide(
    <div className="px-2">
      <div className="@container">
        {header && <ListHeader variant={variant} dated={addedAt !== undefined} continuable={rest.onContinue !== undefined} className="-mx-2" />}
        <ol ref={list} aria-label={label} onKeyDown={selection.onListKeyDown} className="-mx-2 flex flex-col">
          {showDiscs
            ? discs.map((disc, index) => (
              <Fragment key={disc.disc}>
                <DiscHeader disc={disc.disc} title={disc.title} />
                {rows(disc.tracks, starts[index])}
              </Fragment>
            ))
            : rows(tracks, 0)}
        </ol>
      </div>
      {selection.bar}
    </div>,
  )
}

/** Auto-virtualized `TrackList` for large albums (box sets), wantlists, and search song lists. */
function AutoVirtualTrackList({ tracks, discs, addedAt, addedByNames, header = true, label, variant = 'album', isWanted, isCachePinned, onPlay, onMove, batch, ...rest }: TrackListProps) {
  const scroller = useScrollContainer()
  const list = useRef<HTMLOListElement>(null)
  const reorderState = useReorder(tracks.length, onMove)
  const keys = useSelectionKeys(tracks)
  const selection = useTrackSelection({ tracks, keys, batch, list, onAlbumPage: variant === 'album' })
  const [focused, setFocused] = useState<number>()
  const [dragged, setDragged] = useState<number>()
  const [menuRow, setMenuRow] = useState<number>()
  const rowHeight = TRACK_ROW_HEIGHT[useDensity()]

  const { entries, trackToEntry } = useMemo(() => {
    const built: FlatTrackEntry[] = []
    const toEntry = new Int32Array(tracks.length)
    const showDiscs = Boolean(discs && discs.length > 1)
    const workCounts = new Map<string, number>()
    if (variant === 'album') {
      for (const track of tracks) {
        if (track.works?.length !== 1) continue
        const id = track.works[0]!.id
        workCounts.set(id, (workCounts.get(id) ?? 0) + 1)
      }
    }
    const pushRows = (items: TrackSummary[], start: number) => {
      for (let i = 0; i < items.length; i += 1) {
        const track = items[i]!
        const work = variant === 'album' && track.works?.length === 1 ? track.works[0] : undefined
        const grouped = work && (workCounts.get(work.id) ?? 0) > 1 ? work : undefined
        const previous = items[i - 1]?.works
        const heading = grouped && !(previous?.length === 1 && previous[0]?.id === grouped.id)
        if (heading) built.push({ kind: 'work', key: `work-${grouped.id}-${start + i}`, title: grouped.title })
        const trackIndex = start + i
        toEntry[trackIndex] = built.length
        built.push({
          kind: 'track',
          key: `${track.id}-${trackIndex}`,
          track,
          index: trackIndex,
          number: variant === 'album' ? grouped?.movementNumber ?? track.position ?? trackIndex + 1 : undefined,
          movementName: grouped?.movementName,
        })
      }
    }
    if (showDiscs && discs) {
      let start = 0
      for (const disc of discs) {
        built.push({ kind: 'disc', key: `disc-${disc.disc}`, disc: disc.disc, title: disc.title })
        pushRows(disc.tracks, start)
        start += disc.tracks.length
      }
    } else {
      pushRows(tracks, 0)
    }
    return { entries: built, trackToEntry: toEntry }
  }, [tracks, discs, variant])

  const getItemKey = useCallback((index: number) => entries[index]!.key, [entries])
  const onFocusTrack = useCallback((trackIndex: number) => setFocused(trackToEntry[trackIndex]), [trackToEntry])
  const onDragTrack = useCallback((trackIndex: number | undefined) => setDragged(trackIndex === undefined ? undefined : trackToEntry[trackIndex]), [trackToEntry])
  const onMenuTrack = useCallback((trackIndex: number | undefined) => setMenuRow(trackIndex === undefined ? undefined : trackToEntry[trackIndex]), [trackToEntry])
  const virtualizer = useVirtualRows({
    list,
    scroller,
    count: entries.length,
    rowHeight,
    focused,
    pinned: dragged ?? menuRow,
    getItemKey,
  })
  const items = virtualizer.getVirtualItems()

  return selection.provide(
    <div className="px-2">
      <div className="@container">
        {header && <ListHeader variant={variant} dated={addedAt !== undefined} continuable={rest.onContinue !== undefined} className="-mx-2" />}
        <ol
          ref={list}
          aria-label={label}
          className="relative -mx-2"
          style={{ height: virtualizer.getTotalSize() }}
          onKeyDown={selection.onListKeyDown}
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined)
          }}
        >
          {items.map(item => {
            const entry = entries[item.index]!
            const y = item.start - virtualizer.options.scrollMargin
            if (entry.kind === 'disc') {
              return <DiscHeader key={item.key} disc={entry.disc} title={entry.title} style={{ position: 'absolute', insetInline: 0, top: 0, height: rowHeight, transform: `translateY(${y}px)` }} />
            }
            if (entry.kind === 'work') {
              return (
                <li key={item.key} style={{ position: 'absolute', insetInline: 0, top: 0, height: rowHeight, transform: `translateY(${y}px)` }} className="flex items-end gap-3 px-2 pb-2 text-sm font-medium text-muted-foreground">
                  <span className="flex w-8 shrink-0 justify-center"><Music2 aria-hidden className="size-3.5" /></span>
                  <h3 className="truncate">{entry.title}</h3>
                </li>
              )
            }
            return (
              <VirtualTrackRow
                key={item.key}
                track={entry.track}
                index={entry.index}
                selectionKey={keys[entry.index]}
                number={entry.number}
                movementName={entry.movementName}
                y={y}
                variant={variant}
                addedAt={addedAt?.[entry.index]}
                addedByName={addedByNames?.[entry.index]}
                wanted={isWanted?.(entry.track)}
                cachePinned={isCachePinned?.(entry.track)}
                onPlayAt={onPlay}
                reorder={reorderState?.reorder}
                dropSide={reorderState?.target?.index === entry.index ? reorderState.target.side : undefined}
                setSize={tracks.length}
                onFocusRow={onFocusTrack}
                onDragRow={onDragTrack}
                onMenuRow={onMenuTrack}
                contained={false}
                {...rest}
              />
            )
          })}
        </ol>
      </div>
      {selection.bar}
    </div>,
  )
}


/** The same rows, rendered only near the viewport. */
type VirtualTrackListProps = Omit<TrackListProps, 'variant' | 'discs' | 'header'> & {
  /** The variants whose rows are one height at every width. */
  variant?: Exclude<TrackListVariant, 'album'>
  getItemKey?: (index: number) => string
  /** Called as the last rows come into view, to load the next page. */
  onEndReached?: () => void
}

export function VirtualTrackList({ tracks, label, addedAt, addedByNames, variant = 'compact', isWanted, isCachePinned, onPlay, onMove, onEndReached, getItemKey, batch, ...rest }: VirtualTrackListProps) {
  const scroller = useScrollContainer()
  const list = useRef<HTMLOListElement>(null)
  const reorderState = useReorder(tracks.length, onMove)
  const keys = useSelectionKeys(tracks, getItemKey)
  const selection = useTrackSelection({ tracks, keys, batch, list })
  const [focused, setFocused] = useState<number>()
  const [dragged, setDragged] = useState<number>()
  const [menuRow, setMenuRow] = useState<number>()
  // The height the rows are drawn at (`h-11`, or `compact:h-9`), which the virtualizer places them by.
  const rowHeight = TRACK_ROW_HEIGHT[useDensity()]
  const virtualizer = useVirtualRows({
    list, scroller, count: tracks.length, rowHeight, focused, pinned: dragged ?? menuRow, getItemKey,
    // A playlist can replace its whole visible range with every key. Keep a
    // smaller buffer there and preserve the fetch lead on paged lists.
    overscan: variant === 'playlist' && !onEndReached ? 4 : undefined,
  })
  const items = virtualizer.getVirtualItems()
  const range = virtualizer.range
  // Fetch ahead with overscan, ignoring rows kept mounted for focus, menus and dragging.
  useEndReached(range ? range.endIndex + virtualizer.options.overscan : -1, tracks.length, onEndReached)

  return selection.provide(
    <div className="px-2">
      <div className="@container">
        <ListHeader variant={variant} dated={addedAt !== undefined} continuable={rest.onContinue !== undefined} className="-mx-2" />
        <ol
          ref={list}
          aria-label={label}
          className="relative -mx-2"
          style={{ height: virtualizer.getTotalSize() }}
          onKeyDown={selection.onListKeyDown}
          onBlur={event => {
            // The browser dispatches blur before focusing the next row. Keep it mounted in between.
            if (!event.currentTarget.contains(event.relatedTarget)) setFocused(undefined)
          }}
        >
          {items.map(item => {
            const track = tracks[item.index]
            return (
              <VirtualTrackRow
                key={item.key}
                track={track}
                index={item.index}
                selectionKey={keys[item.index]}
                y={item.start - virtualizer.options.scrollMargin}
                variant={variant}
                addedAt={addedAt?.[item.index]}
                addedByName={addedByNames?.[item.index]}
                wanted={isWanted?.(track)}
                cachePinned={isCachePinned?.(track)}
                onPlayAt={onPlay}
                reorder={reorderState?.reorder}
                dropSide={reorderState?.target?.index === item.index ? reorderState.target.side : undefined}
                setSize={tracks.length}
                onFocusRow={setFocused}
                onDragRow={setDragged}
                onMenuRow={setMenuRow}
                contained={false}
                {...rest}
              />
            )
          })}
        </ol>
      </div>
      {selection.bar}
    </div>,
  )
}

type VirtualTrackRowProps = Omit<TrackRowProps, 'onPlay' | 'style'> & { y: number; onPlayAt: (index: number) => void }

/**
 * A row of `VirtualTrackList`. The virtualizer renders the list on every scroll event; a row
 * whose song and place are the same is not rendered again, so a scroll frame costs only the
 * rows coming into view.
 */
const VirtualTrackRow = memo(function VirtualTrackRow({ y, onPlayAt, index, ...props }: VirtualTrackRowProps) {
  return (
    <TrackRow
      {...props}
      index={index}
      onPlay={() => onPlayAt(index)}
      style={{ position: 'absolute', insetInline: 0, top: 0, transform: `translateY(${y}px)` }}
    />
  )
})
