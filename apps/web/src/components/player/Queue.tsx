import { addedByName, MANUAL_QUEUE_TITLE, nextFromTitle, previousFromTitle, readsUnavailable, type SessionOutage } from '@squirmy/client-core'
import { ArrowDownToLine, ArrowUpToLine, ChevronDown, ChevronUp, Heart, Infinity as InfinityIcon, ListMusic, ListPlus, Plus, Repeat, Repeat1, Shuffle, Trash2, X } from 'lucide-react'
import type { QueueMoveList } from '@squirmy/contracts'
import { createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentPropsWithRef, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { CurrentUserContext } from '@/auth/session'
import { Equalizer } from '@/components/music/Equalizer'
import { Cover } from '@/components/music/Cover'
import { SaveHeart } from '@/components/music/LibrarySave'
import { SelectionContext, useSelected, useSelectionSize, type Selection } from '@/components/music/selection'
import { SelectionBar, type BarAction } from '@/components/music/SelectionBar'
import { songsLabel } from '@/components/music/track-menu'
import { FetchMark } from '@/components/music/FetchMark'
import { useTrackRowMenu, type AnchoredMenuState } from '@/components/music/TrackRowMenu'
import { commandKey, focusRow, useListSelection } from '@/components/music/use-list-selection'
import { useVirtualRows } from '@/components/music/use-virtual-rows'
import { ConfirmDialog } from '@/components/ui/dialog'
import { AnchoredMenu, type MenuEntry } from '@/components/ui/menu'
import { Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Switch } from '@/components/ui/switch'
import { draggedMusic } from '@/lib/drag'
import { dropIndex } from '@/lib/reorder'
import { blockedLabel, explicitBlocked, isPlayable, isTrackBlocked, TRACK_BLOCKED_LABEL, UNAVAILABLE_LABEL, unavailableLabel } from '@/lib/catalog'
import { useFetchStatus, useViewer } from '@/player/on-demand-context'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/api/errors'
import { LibraryContext } from '@/player/library-context'
import { useDroppedMusic } from '@/player/use-dropped-music'
import { JamContext, PlayerControlsContext, type Player, type QueueItem } from '@/player/player-context'
import { useLoadingSpinner } from '@/player/use-still-loading'
import { MemberAvatar } from './ListenTogether'
import { GuestQueueContext } from './queue-guest'
import { QueueRowHeight } from './queue-row-height'
import { useSongMenuEntries } from './use-song-menu'

const toggleClass = 'inline-flex h-8 pointer-coarse:h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-accent/70 px-3 text-xs font-medium text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5'

type QueueContentProps = {
  player: {
    state: Pick<Player['state'], 'current' | 'playing' | 'waiting' | 'outage' | 'shuffle' | 'repeat' | 'autoplay' | 'context' | 'manual' | 'queue' | 'history' | 'previous' | 'autoplayQueue'>
    controls: Pick<Player['controls'], 'retryQueueSummaries' | 'setShuffle' | 'cycleRepeat' | 'setAutoplay' | 'playEntry' | 'moveEntry' | 'removeEntry' | 'clearQueue'>
      & Partial<Pick<Player['controls'], 'clearHistory'>>
  }
  /**
   * Shuffle and repeat in the row of toggles, for where the transport is not right there. Without
   * them, Autoplay's switch is beside its heading.
   */
  modes?: boolean
  /** The queue is on screen. Shown again (as a pane of Now Playing is), it goes back to the song playing. */
  shown?: boolean
  /** Before a song's menu goes to its album or artist: Now Playing closes over the page. */
  onNavigate?: () => void
  className?: string
}

/** The lists whose headings the bar above the queue takes over once they scroll away. */
type QueueSection = 'history' | 'previous' | 'manual' | 'next' | 'autoplay'

/** Only the slice of `PlayerState` rendered by `QueueContent`, so volume drags and status notices do not re-render a large queue. */
function sameQueueProps(prev: QueueContentProps, next: QueueContentProps): boolean {
  if (
    prev.modes !== next.modes
    || prev.shown !== next.shown
    || prev.onNavigate !== next.onNavigate
    || prev.className !== next.className
    || prev.player.controls !== next.player.controls
  ) return false
  const a = prev.player.state
  const b = next.player.state
  return (
    a === b || (
      a.current === b.current
      && a.playing === b.playing
      && a.waiting === b.waiting
      && a.outage === b.outage
      && a.shuffle === b.shuffle
      && a.repeat === b.repeat
      && a.autoplay === b.autoplay
      && a.context === b.context
      && a.manual === b.manual
      && a.queue === b.queue
      && a.history === b.history
      && a.previous === b.previous
      && a.autoplayQueue === b.autoplayQueue
    )
  )
}


/**
 * The whole queue, laid out as the iOS app's: the history at the top, oldest first, then
 * Previous from (the entries behind the song playing in this cycle, so scrolling up matches
 * what Previous steps back to), then the song playing with the toggles under it, then Next in
 * queue (the songs added by hand, while there are any), Next from (the rest of what is
 * playing, under its name) and the Autoplay suggestions. It opens on the song playing, with
 * the history and previous songs above, out of view until scrolled to; as songs finish and
 * move above it the view keeps its place. The bar above the queue says where it is: "Queue",
 * or, once a list's heading has scrolled away, that list's heading, so the list scrolls under
 * nothing.
 */
export const QueueContent = memo(function QueueContent({ player, modes = true, shown = true, onNavigate, className }: QueueContentProps) {
  const { state, controls } = player
  const { retryQueueSummaries } = controls
  const guest = useContext(GuestQueueContext)
  const loading = useLoadingSpinner(state.current?.entry, state.waiting)
  useEffect(() => { if (shown) retryQueueSummaries() }, [shown, retryQueueSummaries])
  const id = useId()
  const [clearingHistory, setClearingHistory] = useState(false)
  const home = useRef<HTMLDivElement>(null)
  const above = useRef<HTMLDivElement>(null)
  const historyList = useRef<HTMLElement>(null)
  const previousList = useRef<HTMLElement>(null)
  const viewHeight = useQueuePlacement(home, above, shown, state.history, state.previous, !modes && !state.manual.length && !state.queue.length && state.autoplay && Boolean(state.current?.entry.autoplay || state.autoplayQueue.length > 0))
  const manualList = useRef<HTMLElement>(null)
  const dropArea = useRef<HTMLDivElement>(null)
  const nextList = useRef<HTMLElement>(null)
  const autoplayList = useRef<HTMLElement>(null)
  const sourceExhausted = !state.queue.length && state.autoplay && Boolean(state.current?.entry.autoplay || state.autoplayQueue.length > 0)
  const autoplayOnly = sourceExhausted && !state.manual.length
  const promotedAutoplay = autoplayOnly && !modes
  const { section, inPast } = useScrolledSection(home, { history: historyList, previous: previousList, manual: manualList, next: nextList, autoplay: autoplayList }, promotedAutoplay)
  const autoplaySwitch = <Switch checked={state.autoplay} onCheckedChange={controls.setAutoplay} aria-label="Autoplay" />
  const headings: Record<QueueSection, { title: string; detail?: string | null; icon?: ReactNode }> = {
    history: { title: 'History' },
    previous: { title: previousFromTitle(state.context) },
    manual: { title: MANUAL_QUEUE_TITLE, detail: songsLabel(state.manual.length) },
    next: {
      title: nextFromTitle(state.context),
      detail: state.queue.length ? songsLabel(state.queue.length) : state.manual.length ? null
        : 'Songs you add to the queue appear here.',
    },
    autoplay: {
      title: 'Autoplay',
      detail: state.autoplay ? 'Similar music will keep playing.' : 'Turn on Autoplay to keep listening.',
      icon: <InfinityIcon aria-hidden className={cn('size-4 shrink-0', state.autoplay ? 'text-primary' : 'text-muted-foreground')} />,
    },
  }
  const shownHeading = section && !(section === 'next' && sourceExhausted) && !(section === 'autoplay' && promotedAutoplay) ? headings[section] : null
  const toolbarSwitch = promotedAutoplay && !inPast && !shownHeading
  const drop = useQueueDrop(dropArea, state.manual.length)
  const hasAbove = state.history.length > 0 || state.previous.length > 0
  const jump = () => {
    const target = inPast ? home.current : above.current
    const scroller = scrollParent(target, { overflowing: false })
    if (target && scroller) scroller.scrollTop += target.getBoundingClientRect().top - scroller.getBoundingClientRect().top
  }
  const [moves] = useState(createQueueMoves)
  // Every song of what plays next moves, between the lists too, while there is another to move past.
  const movable = state.manual.length + state.queue.length + (state.autoplay ? state.autoplayQueue.length : 0) > 1
  return (
    <QueueMovesContext value={moves}>
      <div className={cn('flex min-h-0 flex-col', className)}>
        <div className="queue-toolbar flex h-12 shrink-0 items-center gap-2 border-b border-foreground/10 px-2">
          {/* The list scrolled to, in the place of "Queue": its heading in the list says the same to a screen reader. */}
          <div className="grid min-w-0 flex-1 [&>*]:col-start-1 [&>*]:row-start-1">
            {promotedAutoplay ? (
              <div className={cn('min-w-0 self-center transition-opacity duration-150', (shownHeading || inPast) && 'opacity-0')}>
                <div className="flex items-center gap-1.5">
                  {headings.autoplay.icon}
                  <h2 id={`${id}-autoplay`} className="truncate text-sm font-semibold">{headings.autoplay.title}</h2>
                </div>
                {headings.autoplay.detail && <p className="truncate text-xs text-muted-foreground">{headings.autoplay.detail}</p>}
              </div>
            ) : (
              <h2 className={cn('queue-toolbar-title flex items-center gap-1.5 self-center text-sm font-semibold transition-opacity duration-150', shownHeading && 'opacity-0')}>
                {autoplayOnly ? <>{headings.autoplay.icon}<span className="truncate">Autoplay</span></> : 'Queue'}
              </h2>
            )}
            {shownHeading && (
              <div aria-hidden className="min-w-0 self-center">
                <div className="flex items-center gap-1.5">
                  {shownHeading.icon}
                  <p className="truncate text-sm font-semibold">{shownHeading.title}</p>
                </div>
                {shownHeading.detail && <p className="truncate text-xs text-muted-foreground">{shownHeading.detail}</p>}
              </div>
            )}
          </div>
          {toolbarSwitch && <span className="flex shrink-0 items-center">{autoplaySwitch}</span>}
          {hasAbove && (
            <button type="button" className="touch-target relative inline-flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" onClick={jump}>
              {inPast
                ? <>Up next <ChevronDown aria-hidden className="size-4" /></>
                : <>{state.history.length ? 'History' : 'Previous songs'} <ChevronUp aria-hidden className="size-4" /></>}
            </button>
          )}
        </div>
        <ScrollArea className="min-h-0 flex-1">
          {/* The queue keeps its own place as the lists above grow (`useQueuePlacement`); the browser's scroll anchoring would move it twice. */}
          <div data-drop-target="" className="flex flex-col pb-4 [overflow-anchor:none]" {...drop.handlers}>
            {hasAbove && (
              <div ref={above}>
                {state.history.length > 0 && (
                  <section ref={historyList} aria-labelledby={`${id}-history`} className="pb-3">
                    <QueueHeading id={`${id}-history`} action={!guest && <ClearButton label="Clear queue history" onClick={() => setClearingHistory(true)} />}>
                      History
                    </QueueHeading>
                    <QueueRows items={state.history} onPlay={controls.playEntry} onNavigate={onNavigate} />
                  </section>
                )}
                {state.previous.length > 0 && (
                  <section ref={previousList} aria-labelledby={`${id}-previous`} className="pb-3">
                    <QueueHeading id={`${id}-previous`}>
                      {headings.previous.title}
                    </QueueHeading>
                    <QueueRows items={state.previous} onPlay={controls.playEntry} onNavigate={onNavigate} />
                  </section>
                )}
                {/* When Autoplay is promoted to the toolbar, keep an inline separator above home so scrolling up into past songs still marks where Autoplay begins. */}
                {promotedAutoplay && (
                  <div aria-hidden className="pt-2">
                    <QueueHeading id={`${id}-autoplay-separator`} icon={headings.autoplay.icon} detail={headings.autoplay.detail}>
                      Autoplay
                    </QueueHeading>
                  </div>
                )}
              </div>
            )}

            {/* At least a screen from the song playing down, so the queue can rest on it with the lists above out of view, however short the queue is. */}
            <div style={{ minHeight: hasAbove ? viewHeight : undefined }}>
              <div ref={home}>
                {/* Now Playing already shows the current song, its menu and the transport. */}
                {modes && state.current && (
                  <section aria-label="Now playing">
                    <QueueRow item={state.current} current playing={state.playing} waiting={state.waiting} loading={loading} outage={state.outage} onNavigate={onNavigate} />
                  </section>
                )}
              </div>
              {modes && (
                <div className="flex h-11 items-center gap-2 px-2 pointer-coarse:h-14">
                  <button type="button" aria-pressed={state.shuffle} onClick={() => controls.setShuffle(!state.shuffle)} className={toggleClass}>
                    <Shuffle aria-hidden />Shuffle
                  </button>
                  <button type="button" aria-pressed={state.repeat !== 'off'} onClick={controls.cycleRepeat} className={toggleClass}>
                    {state.repeat === 'one' ? <Repeat1 aria-hidden /> : <Repeat aria-hidden />}{state.repeat === 'one' ? 'Repeat one' : 'Repeat'}
                  </button>
                  <button type="button" aria-pressed={state.autoplay} onClick={() => controls.setAutoplay(!state.autoplay)} className={toggleClass}>
                    <InfinityIcon aria-hidden />Autoplay
                  </button>
                </div>
              )}

              {/* Songs dragged onto the queue join Next in queue: the line shows where, above Next from while it is empty. */}
              <div ref={dropArea} className="relative">
                {drop.at && <div aria-hidden className="pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-primary" style={{ top: drop.at.top - 1 }} />}
                {state.manual.length > 0 && (
                  <section ref={manualList} aria-labelledby={`${id}-manual`} className="pt-2">
                    <QueueHeading
                      id={`${id}-manual`}
                      detail={headings.manual.detail}
                      action={<ClearButton label="Clear queue" onClick={controls.clearQueue} />}
                    >
                      {headings.manual.title}
                    </QueueHeading>
                    <SortableQueue items={state.manual} moveList="manual" label={headings.manual.title} movable={movable} moves onMove={controls.moveEntry} onRemove={controls.removeEntry} onPlay={controls.playEntry} onNavigate={onNavigate} />
                  </section>
                )}
              </div>

              {!sourceExhausted && (
                <section ref={nextList} aria-labelledby={`${id}-next`} className="pt-2">
                  <QueueHeading id={`${id}-next`} detail={headings.next.detail}>
                    {headings.next.title}
                  </QueueHeading>
                  {state.queue.length > 0 && <SortableQueue items={state.queue} moveList="queue" label={headings.next.title} movable={movable} onMove={controls.moveEntry} onRemove={controls.removeEntry} onPlay={controls.playEntry} onNavigate={onNavigate} />}
                </section>
              )}

              <section ref={autoplayList} aria-labelledby={`${id}-autoplay`} className={promotedAutoplay ? 'pt-2' : 'pt-3'}>
                {!promotedAutoplay && (
                  <QueueHeading
                    id={`${id}-autoplay`}
                    icon={headings.autoplay.icon}
                    detail={headings.autoplay.detail}
                    action={!modes && autoplaySwitch}
                  >
                    Autoplay
                  </QueueHeading>
                )}
                {state.autoplay && <SortableQueue items={state.autoplayQueue} moveList="autoplayQueue" label="Autoplay" movable={movable} onMove={controls.moveEntry} onRemove={controls.removeEntry} onPlay={controls.playEntry} onNavigate={onNavigate} />}
              </section>
              {/* Nothing brings a cleared history back, so it is asked first. */}
              <ConfirmDialog
                open={clearingHistory}
                onOpenChange={setClearingHistory}
                title="Clear queue history?"
                description="This can’t be undone. Recently played won’t change."
                confirmLabel="Clear history"
                onConfirm={async () => controls.clearHistory?.()}
              />
            </div>
          </div>
        </ScrollArea>
      </div>
    </QueueMovesContext>
  )
}, sameQueueProps)

/**
 * Which list the queue is scrolled into: the one whose heading has scrolled up out of view while
 * some of its songs are still in view. Null on the song playing and the toggles, and above.
 */
function useScrolledSection(inside: RefObject<HTMLElement | null>, lists: Record<QueueSection, RefObject<HTMLElement | null>>, layoutKey: boolean) {
  const [section, setSection] = useState<QueueSection | null>(null)
  const [inPast, setInPast] = useState(false)
  // The lists' refs never change, so those of the first render serve.
  const latest = useRef(lists)
  useEffect(() => {
    const scroller = scrollParent(inside.current, { overflowing: false })
    if (!scroller) return
    let frame = 0
    const measure = () => {
      frame = 0
      const top = scroller.getBoundingClientRect().top + 0.5
      setInPast((inside.current?.getBoundingClientRect().top ?? top) > top)
      let found: QueueSection | null = null
      for (const [key, ref] of Object.entries(latest.current) as [QueueSection, RefObject<HTMLElement | null>][]) {
        const list = ref.current
        const heading = list?.firstElementChild?.classList.contains('queue-heading') ? list.firstElementChild : null
        if (list && heading && heading.getBoundingClientRect().bottom <= top && list.getBoundingClientRect().bottom > top) found = key
      }
      setSection(found)
    }
    const onScroll = () => { frame ||= requestAnimationFrame(measure) }
    measure()
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      scroller.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
    }
  }, [inside, layoutKey])
  return { section, inPast }
}

/**
 * Where the queue scrolls to. Each time it is shown it rests on the song playing (`home`), with
 * the history and previous songs above out of view. While the song playing is in view or
 * scrolled past, anything joining or leaving those lists moves everything down or up, and the
 * view follows, so the reader keeps their place; up in the history or previous songs, nothing
 * moves.
 */
function useQueuePlacement(home: RefObject<HTMLElement | null>, above: RefObject<HTMLElement | null>, shown: boolean, history: readonly QueueItem[], previous: readonly QueueItem[], promotedAutoplay: boolean) {
  const rowHeight = useContext(QueueRowHeight)
  const aboveHeight = useRef<number | null>(null)
  // How tall the scroller's view is: the part from the song playing down is at least that.
  const [viewHeight, setViewHeight] = useState(0)
  useLayoutEffect(() => {
    const scroller = scrollParent(home.current, { overflowing: false })
    if (!scroller) return
    const measure = () => setViewHeight(scroller.clientHeight)
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(scroller)
    return () => observer?.disconnect()
  }, [home])
  // Placed once each time it is shown, after the view is measured: until then the part below the song playing may be too short to rest on it.
  const placed = useRef(false)
  useLayoutEffect(() => {
    if (!shown) {
      placed.current = false
      return
    }
    const scroller = scrollParent(home.current, { overflowing: false })
    if (placed.current || !scroller || !home.current || !viewHeight) return
    placed.current = true
    scroller.scrollTop += home.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top
  }, [home, shown, viewHeight])
  useLayoutEffect(() => {
    const syncAbove = () => {
      const height = above.current?.offsetHeight ?? 0
      const before = aboveHeight.current
      aboveHeight.current = height
      const grown = before === null ? 0 : height - before
      const scroller = scrollParent(home.current, { overflowing: false })
      if (!grown || !scroller || !home.current) return
      // Where the song playing was drawn before the lists above it changed height.
      const homeTop = home.current.getBoundingClientRect().top - grown
      if (homeTop <= scroller.getBoundingClientRect().top + 1) scroller.scrollTop += grown
    }
    syncAbove()
    const target = above.current
    const observer = target && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncAbove) : null
    if (target) observer?.observe(target)
    return () => observer?.disconnect()
  }, [home, above, history, previous, rowHeight, promotedAutoplay])
  return viewHeight
}

function QueueHeading({ id, children, detail, action, icon }: {
  id: string; children: ReactNode; detail?: string | null; action?: ReactNode; icon?: ReactNode
}) {
  return (
    <div className="queue-heading flex min-h-11 items-center gap-2 px-2 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          {icon}
          <h3 id={id} className="truncate text-sm font-semibold">{children}</h3>
        </div>
        {detail && <p className="truncate text-xs text-muted-foreground">{detail}</p>}
      </div>
      {action && <span className="flex shrink-0 items-center">{action}</span>}
    </div>
  )
}

function ClearButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className="-mr-1.5 h-6 rounded-md px-1.5 pointer-coarse:h-11 pointer-coarse:min-w-11 text-xs font-medium text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
      Clear
    </button>
  )
}

type QueueRowProps = {
  item: QueueItem
  /** Why playback stopped on the current entry: the one held in an outage does not read as unavailable. */
  outage?: SessionOutage | null
  current?: boolean
  playing?: boolean
  /** The current entry has no sound yet (`PlayerState.waiting`). */
  waiting?: boolean
  /** Waiting long enough to show a spinner (`useLoadingSpinner`): the current row spins. */
  loading?: boolean
  onPlay?: () => void
  /** The entry's place in Next in queue, for its menu's moves. */
  queued?: { index: number; count: number }
  /** In Next from or Autoplay: its menu's Play next and Add to queue move it into Next in queue. */
  joins?: boolean
  onNavigate?: () => void
  onRemove?: () => void
  rowButton?: ComponentPropsWithRef<'button'>
  /** Picked in the queue: its menu is the picked songs' (`menu`), and it has the full fill. */
  selected?: boolean
  /** Replaces the song's own menu, for one of several picked songs. */
  menu?: () => MenuEntry[] | null
  /** A long press picks the song up to move it (the queue), so it does not open the menu. */
  longPress?: boolean
  /** ⌘/Ctrl-click or Shift-click: picks the song instead of playing it. */
  onPick?: (event: MouseEvent) => void
}

/** A row's own buttons beyond the heart wait for its hover where a pointer hovers, and stay while their menu is open. */
const revealed = 'opacity-0 focus-visible:opacity-100 data-[state=open]:opacity-100 group-hover/queue:opacity-100 pointer-coarse:size-11 pointer-coarse:opacity-100'

function QueueRowMenuHost({ menuProps, track, unavailable, queued, joins, onNavigate, onRemove, menu }: {
  menuProps: AnchoredMenuState
  track: QueueItem['track']
  unavailable: boolean
  queued?: { entryId: string; index: number; count: number }
  joins?: string
  onNavigate?: () => void
  onRemove?: () => void
  menu?: () => MenuEntry[] | null
}) {
  const songMenu = useSongMenuEntries({
    track, unavailable, queued, joins, onNavigate,
    extraMenu: onRemove ? [
      { kind: 'separator' },
      { label: 'Remove from queue', icon: <Trash2 />, danger: true, onSelect: onRemove },
    ] : undefined,
  })
  return <AnchoredMenu {...menuProps} entries={menu?.() ?? songMenu()} />
}

/**
 * A song in the queue. One still to be fetched has a small cloud and says how its fetch is
 * going, as in a track list; the current one shows the spinner while its music is on its way. One that could not be had is gray, says
 * "Not available" and does not play.
 */
function QueueRow({ item, current, playing = false, waiting = false, loading = false, outage = null, onPlay: play, queued, joins = false, onNavigate, onRemove, rowButton, selected = false, menu, longPress = true, onPick }: QueueRowProps) {
  const { track, entry } = item
  const guest = useContext(GuestQueueContext)
  const library = useContext(LibraryContext)
  const jam = useContext(JamContext)
  const userId = useContext(CurrentUserContext)?.id ?? null
  const addedBy = guest ? guest.addedBy(item) : jam ? addedByName({ jam }, entry, userId) : null
  // Built and mounted when it opens, from its button or a right-click, as a track list row's.
  const { rowProps, trigger, menuProps } = useTrackRowMenu({ longPress })
  const viewer = useViewer()
  // An explicit song queued before explicit content was turned off, or a blocked song (or one by a blocked artist), is gray too: the server refuses it.
  const blocked = Boolean(entry.blocked) || isTrackBlocked(track, viewer)
  const failed = readsUnavailable(entry, outage) || blocked || explicitBlocked(track, viewer) || Boolean(guest && !isPlayable(track, viewer))
  // The session marks an entry blocked a moment before the song's own flag arrives: it is the song's block then.
  const failedText = blocked ? blockedLabel(track, viewer) ?? TRACK_BLOCKED_LABEL : readsUnavailable(entry, outage) ? UNAVAILABLE_LABEL : unavailableLabel(track, viewer)
  // A ready entry's file is on the server, whatever the song's summary said when it was queued.
  const status = useFetchStatus(entry.state === 'ready' ? { id: track.id, availability: 'server' } : track, current && playing ? (waiting ? 'waiting' : 'audible') : null)
  const fetch = guest || failed ? null : status
  const showSpinner = Boolean(current && (loading || (playing && (fetch === 'waiting' || fetch === 'getting'))))
  const onPlay = failed ? undefined : play
  const body = (
    <>
      <div className="queue-row-cover relative size-9 shrink-0">
        <Cover artwork={track.album?.artwork ?? null} size={96} className={cn('size-9 rounded-cover-sm', failed && 'grayscale')} />
        {current && (
          <div className="absolute inset-0 flex items-center justify-center rounded-cover-sm bg-black/50">
            {showSpinner ? <Spinner label="Loading" className="size-4 text-white" /> : <Equalizer playing={playing} className="h-3 text-white" />}
          </div>
        )}
      </div>
      <span className="min-w-0 flex-1 text-left">
        <span className="flex min-w-0 items-center gap-1.5">
          <span title={track.title} className={cn('truncate text-sm', failed && 'text-muted-foreground')}>{track.title}</span>
          <FetchMark status={fetch} />
        </span>
        <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
          {addedBy && <span title={`Added by ${addedBy}`} className="flex shrink-0"><MemberAvatar name={addedBy} className="size-4 text-[8px]" /><span className="sr-only">Added by {addedBy}, </span></span>}
          <span className="truncate">{failed ? failedText : track.artistCredit}</span>
        </span>
        {selected && <span className="sr-only">(selected)</span>}
      </span>
    </>
  )
  return (
    <div {...rowProps} title={failed ? failedText : undefined} className={cn('queue-song group/queue flex h-[var(--queue-row,3rem)] items-center rounded-lg pr-1 transition-colors data-[state=open]:bg-accent/60', onPlay && 'hover:bg-accent/60', selected && 'bg-accent hover:bg-accent')}>
      {onPlay || rowButton
        ? <button type="button" aria-label={onPlay ? `Play ${track.title}` : track.title} onClick={event => (onPick && (commandKey(event) || event.shiftKey) ? onPick(event) : onPlay?.())} {...rowButton} className={cn('flex min-w-0 flex-1 items-center gap-3 self-stretch rounded-lg px-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring', rowButton?.className)}>{body}</button>
        : <div className="flex min-w-0 flex-1 items-center gap-3 px-2">{body}</div>}
      {/*
        * Every song row has its heart, here as anywhere, and it never gives way to a narrow panel:
        * the title is what truncates. Unsaved, it waits for the row's hover where a pointer hovers.
        */}
      {guest ? guest.heart(item) : library && <SaveHeart
        id={track.id}
        liked={track.liked}
        onToggle={() => library.setSaved({ type: 'track', id: track.id, title: track.title }, !track.liked)}
        title={track.title}
        tooltip={false}
        size="sm"
        className={cn('pointer-coarse:size-11', !track.liked && 'md:pointer-fine:opacity-0 md:pointer-fine:group-hover/queue:opacity-100 md:pointer-fine:group-focus-within/queue:opacity-100')}
      />}
      {trigger(track.title, current ? 'pointer-coarse:size-11' : revealed)}
      {menuProps && (guest
        ? <AnchoredMenu {...menuProps} entries={menu?.() ?? guest.menu(item, queued, joins)} />
        : <QueueRowMenuHost
          menuProps={menuProps}
          track={track}
          unavailable={failed}
          queued={queued && { entryId: entry.id, ...queued }}
          joins={joins ? entry.id : undefined}
          onNavigate={onNavigate}
          onRemove={onRemove}
          menu={menu}
        />
      )}
      {onRemove && (
        <IconButton label={`Remove ${track.title} from queue`} tooltip={false} size="sm" onClick={onRemove} className={cn(revealed, 'queue-remove')}>
          <X />
        </IconButton>
      )}
    </div>
  )
}

/**
 * Songs, or an album or playlist card, dragged from the page onto the queue: they go into Next in
 * queue where the line shows, between its songs under the pointer (at the top of it from above
 * it, at its end from below). They show up there; a collection that does not load says so on the
 * player's status line.
 */
function useQueueDrop(area: RefObject<HTMLElement | null>, count: number) {
  const rowHeight = useContext(QueueRowHeight)
  const controls = useContext(PlayerControlsContext)
  const guest = useContext(GuestQueueContext)
  const songsOf = useDroppedMusic()
  const [at, setAt] = useState<{ index: number; top: number } | null>(null)
  const place = (clientY: number) => {
    const section = area.current
    if (!section || !Number.isFinite(clientY)) return { index: count, top: section?.scrollHeight ?? 0 }
    const rows = section.querySelector('ul')
    const box = section.getBoundingClientRect()
    if (!rows) return { index: 0, top: section.scrollHeight }
    const top = rows.getBoundingClientRect().top
    const index = Math.max(0, Math.min(count, Math.round((clientY - top) / rowHeight)))
    return { index, top: top - box.top + index * rowHeight }
  }
  const handlers = {
    onDragOver: (event: DragEvent) => {
      if (!draggedMusic(event)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      const next = place(event.clientY)
      setAt(current => (current?.index === next.index && current.top === next.top ? current : next))
    },
    onDragLeave: (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setAt(null)
    },
    onDrop: (event: DragEvent) => {
      const music = draggedMusic(event)
      setAt(null)
      if (!music || !controls) return
      event.preventDefault()
      const { index } = place(event.clientY)
      songsOf(music).then(
        tracks => controls.enqueue(tracks, 'last', index),
        (error: unknown) => controls.tell({ message: 'Couldn’t add to the queue', detail: errorMessage(error), tone: 'error' }),
      )
    },
  }
  return { at, handlers: guest ? {} : handlers }
}

/** How close to the scroller's top or bottom edge a dragged row starts it scrolling, in px. */
const AUTOSCROLL_EDGE = 48
/** How far it scrolls per frame with the pointer at the very edge, in px. */
const AUTOSCROLL_SPEED = 14

/**
 * The nearest ancestor that scrolls vertically: the queue's scroll area, or Now Playing's pane.
 * Unless `overflowing` is false, only one with more to scroll than it shows.
 */
function scrollParent(element: HTMLElement | null, { overflowing = true } = {}): HTMLElement | null {
  // A scroll area says it scrolls only once its scrollbar has mounted, after the queue's first layout.
  const viewport = element?.closest<HTMLElement>('[data-radix-scroll-area-viewport], [data-now-playing-scroll]')
  if (viewport && (!overflowing || viewport.scrollHeight > viewport.clientHeight)) return viewport
  for (let node = element?.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if ((overflowY === 'auto' || overflowY === 'scroll') && (!overflowing || node.scrollHeight > node.clientHeight)) return node
  }
  return null
}

/** Where a song dragged out of its list would land in another: that list, and its place among the songs it shows. */
type QueueMoveTarget = { list: QueueMoveList; index: number }

/**
 * Next in queue, Next from and Autoplay as a song dragged out of one of them sees the others:
 * where each is on the page and how many songs it shows, and where the song is over now, for
 * the list it is over to draw where it would go.
 */
function createQueueMoves() {
  const lists = new Map<QueueMoveList, { element: HTMLElement; count: number; label: string }>()
  let over: (QueueMoveTarget & { entryId: string }) | null = null
  let focus: string | null = null
  const listeners = new Set<() => void>()
  const order: QueueMoveList[] = ['manual', 'queue', 'autoplayQueue']
  return {
    register(list: QueueMoveList, element: HTMLElement, count: number, label: string) {
      const entry = { element, count, label }
      lists.set(list, entry)
      return () => { if (lists.get(list) === entry) lists.delete(list) }
    },
    /** The lists showing songs, top to bottom. */
    shown: () => order.flatMap(list => {
      const entry = lists.get(list)
      return entry && entry.count > 0 ? [{ list, ...entry }] : []
    }),
    over: () => over,
    setOver(next: (QueueMoveTarget & { entryId: string }) | null) {
      if (next === over || (next && over && next.list === over.list && next.index === over.index && next.entryId === over.entryId)) return
      over = next
      for (const listener of listeners) listener()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /** A song moved into another list by the keyboard keeps the focus there, once that list draws it. */
    refocus(entryId: string | null) { focus = entryId },
    takeFocus(has: (entryId: string) => boolean) {
      if (!focus || !has(focus)) return null
      const entryId = focus
      focus = null
      return entryId
    },
  }
}

type QueueMoves = ReturnType<typeof createQueueMoves>
const QueueMovesContext = createContext<QueueMoves | null>(null)
const noMoves = { subscribe: () => () => {}, over: () => null }

type SortableQueueProps = {
  items: QueueItem[]
  /** Which list of what plays next this is: a song dragged out of it can land in another (`QueueMovesContext`). */
  moveList?: QueueMoveList
  /** The list's heading, for what a screen reader hears when a song moves into it. */
  label?: string
  /** Songs can be dragged: there is another song up next, in this list or another. Alone, while this list has two. */
  movable?: boolean
  /**
   * The songs added by hand: a row's menu moves it within them (Play next, Move to end). A song
   * of the context offers to add it to the queue instead, as anywhere else.
   */
  moves?: boolean
  onMove: Player['controls']['moveEntry']
  onRemove: (entryId: string) => void
  onPlay: (entryId: string) => void
  onNavigate?: () => void
}

type QueueRowsProps = Pick<SortableQueueProps, 'items' | 'onPlay' | 'onNavigate'> & {
  /** Autoplay's suggestions: a row's Play next and Add to queue move it into Next in queue. */
  joins?: boolean
}

function useQueueRows(items: QueueItem[], pinned?: number) {
  const rowHeight = useContext(QueueRowHeight)
  const list = useRef<HTMLUListElement>(null)
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const [focusedId, setFocusedId] = useState<string>()
  const indexes = useMemo(() => new Map(items.map(({ entry }, index) => [entry.id, index])), [items])
  const getItemKey = useCallback((index: number) => items[index].entry.id, [items])
  useLayoutEffect(() => setScroller(scrollParent(list.current, { overflowing: false })), [])
  const rows = useVirtualRows({
    list, scroller, count: items.length, rowHeight, focused: focusedId === undefined ? undefined : indexes.get(focusedId), pinned, getItemKey,
  })
  return { list, rows, setFocusedId, scroller }
}

const QueueRows = memo(function QueueRows({ items, joins = false, onPlay, onNavigate }: QueueRowsProps) {
  const rowHeight = useContext(QueueRowHeight)
  const { list, rows, setFocusedId } = useQueueRows(items)
  return (
    <ul ref={list} className="relative" style={{ height: rows.getTotalSize() }}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(undefined)
      }}>
      {rows.getVirtualItems().map(({ index, key }) => {
        const item = items[index]
        return (
          <li key={key} className="absolute inset-x-0" style={{ top: index * rowHeight }}
            aria-posinset={index + 1} aria-setsize={items.length}
            onFocus={() => setFocusedId(item.entry.id)}>
            <QueueRow item={item} onPlay={() => onPlay(item.entry.id)} joins={joins} onNavigate={onNavigate} />
          </li>
        )
      })}
    </ul>
  )
})

const DRAG_THRESHOLD = 6
const TOUCH_HOLD_MS = 350

type QueuePointer = {
  entryId: string
  pointerId: number
  button: HTMLButtonElement
  startX: number
  startY: number
  y: number
  scroller: HTMLElement | null
  startScroll: number
  touch: boolean
  active: boolean
  timer?: number
}

/**
 * Drag the song row itself, or focus it and move it with the arrow keys: within the list, or
 * into Next in queue, Next from or Autoplay above or below it (`moveList`).
 */
export const SortableQueue = memo(function SortableQueue({ items, moveList, label, movable, moves = false, onMove, onRemove, onPlay, onNavigate }: SortableQueueProps) {
  const rowHeight = useContext(QueueRowHeight)
  const [drag, setDrag] = useState<{ entryId: string; offset: number; across: QueueMoveTarget | null } | null>(null)
  const lists = useContext(QueueMovesContext)
  const others = moveList ? lists : null
  const pointer = useRef<QueuePointer | null>(null)
  const suppressClick = useRef(false)
  const dragging = drag !== null
  const [announcement, setAnnouncement] = useState('')
  const helpId = useId()
  const refocus = useRef<string | null>(null)
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  const dropPositions = useRef<Map<Element, number> | null>(null)
  const origin = drag ? items.findIndex(item => item.entry.id === drag.entryId) : -1
  // Over another list, the rows here stay put: the line there shows where it would go.
  const target = drag && origin >= 0 ? drag.across ? origin : dropIndex(origin, drag.offset, rowHeight, items.length) : -1
  // A song dragged out of another list is over this one here (-1: not over it).
  const overIndex = useSyncExternalStore(others?.subscribe ?? noMoves.subscribe, () => {
    const over = (others ?? noMoves).over()
    return over && over.list === moveList ? over.index : -1
  })
  const { list, rows, setFocusedId, scroller } = useQueueRows(items, origin)
  const keys = useMemo(() => items.map(item => item.entry.id), [items])
  const { rows: selection, onListKeyDown } = useListSelection(keys, list)
  const canDrag = movable ?? items.length > 1

  useLayoutEffect(() => {
    if (!others || !moveList || !list.current) return
    return others.register(moveList, list.current, items.length, label ?? '')
  }, [others, moveList, list, items.length, label])

  useLayoutEffect(() => {
    if (drag || !dropPositions.current) return
    const positions = dropPositions.current
    dropPositions.current = null
    // The DOM is now in queue order. Animate from where each row was actually painted before the drop.
    const offsets = [...positions].flatMap(([row, top]) => {
      if (!row.isConnected) return []
      const delta = top - row.getBoundingClientRect().top
      return Math.abs(delta) > 0.5 ? [{ row, delta }] : []
    })
    for (const { row, delta } of offsets) {
      const animation = row.animate?.([{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }], {
        duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      })
      if (animation) animation.id = 'queue-drop'
    }
  }, [drag, items])

  // A moved row's DOM node can lose focus as it is reinserted; give it back, here or in the list it moved into.
  useEffect(() => {
    refocus.current ??= others?.takeFocus(entryId => buttons.current.has(entryId)) ?? null
    if (!refocus.current) return
    const button = buttons.current.get(refocus.current)
    // Use the actual row once the optimistic move updates its position, including across a window edge.
    button?.focus()
    button?.scrollIntoView?.({ block: 'nearest' })
    refocus.current = null
  }, [items, others])

  useEffect(() => {
    const element = list.current
    // A swipe scrolls normally until a long press has picked up a song.
    const preventScroll = (event: TouchEvent) => {
      if (pointer.current?.active && event.cancelable) event.preventDefault()
    }
    element?.addEventListener('touchmove', preventScroll, { passive: false })
    return () => {
      element?.removeEventListener('touchmove', preventScroll)
      window.clearTimeout(pointer.current?.timer)
    }
  }, [list])

  const move = (item: QueueItem, to: number) => {
    onMove(item.entry.id, to)
    setAnnouncement(`${item.track.title} moved to position ${to + 1} of ${items.length}`)
  }

  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const to = event.key === 'ArrowUp' ? index - 1 : event.key === 'ArrowDown' ? index + 1 : null
    if (to === null) return
    event.preventDefault()
    // Shift+arrows pick songs, as in a track list; the arrows alone move this one.
    if (event.shiftKey) {
      const reached = selection.selection.extend(index, to > index ? 1 : -1)
      if (reached !== undefined) focusRow(list.current, reached)
      return
    }
    if (to >= 0 && to < items.length) {
      refocus.current = items[index].entry.id
      move(items[index], to)
      return
    }
    // Past the top or the end of the list: into the end of the list above, or the start of the one below.
    const shown = others?.shown() ?? []
    const at = shown.findIndex(other => other.list === moveList)
    const next = at < 0 ? undefined : shown[to < 0 ? at - 1 : at + 1]
    if (!next) return
    const item = items[index]
    if (onMove(item.entry.id, to < 0 ? next.count : 0, next.list) === false) return
    others?.refocus(item.entry.id)
    setAnnouncement(`${item.track.title} moved to ${next.label}`)
  }

  const offsetOf = (at: QueuePointer) => at.y - at.startY + (at.scroller?.scrollTop ?? 0) - at.startScroll

  /**
   * Where the held row is: its offset, and the other list it is over, if one of their places is
   * nearer its middle than any of its own list's.
   */
  const aim = (at: QueuePointer) => {
    const offset = offsetOf(at)
    const from = items.findIndex(item => item.entry.id === at.entryId)
    let across: QueueMoveTarget | null = null
    if (others && list.current && from >= 0) {
      const own = list.current.getBoundingClientRect()
      const middle = own.top + from * rowHeight + offset + rowHeight / 2
      const place = (top: number, index: number) => Math.abs(middle - (top + index * rowHeight + rowHeight / 2))
      let nearest = place(own.top, dropIndex(from, offset, rowHeight, items.length))
      for (const other of others.shown()) {
        if (other.list === moveList) continue
        const box = other.element.getBoundingClientRect()
        const index = Math.max(0, Math.min(other.count, Math.round((middle - box.top - rowHeight / 2) / rowHeight)))
        if (place(box.top, index) < nearest) {
          nearest = place(box.top, index)
          across = { list: other.list, index }
        }
      }
    }
    others?.setOver(across && { ...across, entryId: at.entryId })
    setDrag({ entryId: at.entryId, offset, across })
  }
  const aimLatest = useRef(aim)
  useLayoutEffect(() => { aimLatest.current = aim })

  const beginDrag = (at: QueuePointer) => {
    if (pointer.current !== at || !at.button.isConnected) return
    for (const row of list.current?.children ?? []) {
      row.getAnimations?.().find(animation => animation.id === 'queue-drop')?.cancel()
    }
    at.active = true
    at.button.setPointerCapture(at.pointerId)
    aim(at)
  }

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>, entryId: string) => {
    if (!canDrag || event.button !== 0 || pointer.current) return
    const at: QueuePointer = {
      entryId, pointerId: event.pointerId, button: event.currentTarget,
      startX: event.clientX, startY: event.clientY, y: event.clientY,
      scroller, startScroll: scroller?.scrollTop ?? 0, touch: event.pointerType === 'touch', active: false,
    }
    pointer.current = at
    if (at.touch) at.timer = window.setTimeout(() => beginDrag(at), TOUCH_HOLD_MS)
  }

  const endDrag = (event: PointerEvent, drop = false) => {
    const at = pointer.current
    if (!at || at.pointerId !== event.pointerId) return
    pointer.current = null
    window.clearTimeout(at.timer)
    if (!at.active) return
    suppressClick.current = true
    if (list.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      dropPositions.current = new Map(Array.from(list.current.children, row => [row, row.getBoundingClientRect().top]))
    }
    const over = others?.over()
    others?.setOver(null)
    setDrag(null)
    if (!drop) return
    const from = items.findIndex(item => item.entry.id === at.entryId)
    if (from < 0) return
    if (over && over.entryId === at.entryId) {
      if (onMove(at.entryId, over.index, over.list) === false) return
      setAnnouncement(`${items[from].track.title} moved to ${others?.shown().find(other => other.list === over.list)?.label ?? 'another list'}`)
      return
    }
    const to = dropIndex(from, offsetOf(at), rowHeight, items.length)
    if (to !== from) move(items[from], to)
  }

  const onPointerMove = (event: PointerEvent) => {
    const at = pointer.current
    if (!at || at.pointerId !== event.pointerId) return
    at.y = event.clientY
    if (at.active) {
      aim(at)
    } else if (Math.hypot(event.clientX - at.startX, event.clientY - at.startY) >= DRAG_THRESHOLD) {
      if (at.touch) endDrag(event)
      else beginDrag(at)
    }
  }

  // The rows' handlers, the same functions on every render, so a row the drag does not move is not rendered again.
  const latest = useRef({ onKeyDown, onPointerDown, onPlay, onRemove, onNavigate, items })
  useLayoutEffect(() => { latest.current = { onKeyDown, onPointerDown, onPlay, onRemove, onNavigate, items } })
  const [actions] = useState<SortableRowActions>(() => ({
    register: (entryId, element) => {
      if (element) buttons.current.set(entryId, element)
      else buttons.current.delete(entryId)
    },
    onKeyDown: (event, index) => latest.current.onKeyDown(event, index),
    onPointerDown: (event, entryId) => latest.current.onPointerDown(event, entryId),
    onContextMenu: event => { if (pointer.current?.touch) event.preventDefault() },
    onPlay: entryId => latest.current.onPlay(entryId),
    onRemove: entryId => latest.current.onRemove(entryId),
    onNavigate: () => latest.current.onNavigate?.(),
    onPick: (index, event) => selection.onRowClick(index, event),
    picked: () => {
      const indexes = selection.selection.indexes()
      return indexes.length > 1 ? indexes.map(index => latest.current.items[index]) : null
    },
  }))

  // Held near the top or bottom of the queue, the list scrolls, so a row can go anywhere.
  useEffect(() => {
    if (!dragging) return
    let frame = 0
    const step = () => {
      const at = pointer.current
      const scroller = at?.scroller
      if (at && scroller) {
        const box = scroller.getBoundingClientRect()
        const into = at.y < box.top + AUTOSCROLL_EDGE ? at.y - (box.top + AUTOSCROLL_EDGE) : at.y > box.bottom - AUTOSCROLL_EDGE ? at.y - (box.bottom - AUTOSCROLL_EDGE) : 0
        const by = Math.round((Math.max(-AUTOSCROLL_EDGE, Math.min(AUTOSCROLL_EDGE, into)) / AUTOSCROLL_EDGE) * AUTOSCROLL_SPEED)
        const before = scroller.scrollTop
        if (by) scroller.scrollTop = before + by
        if (scroller.scrollTop !== before) aimLatest.current(at)
      }
      frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [dragging])
  return (
    <SelectionContext value={selection}>
      <ul ref={list} className="relative" style={{ height: rows.getTotalSize() }}
        onKeyDown={onListKeyDown}
        onBlur={event => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(undefined)
        }}
        onPointerDownCapture={() => { suppressClick.current = false }}
        onClickCapture={event => {
          if (!suppressClick.current || event.detail === 0) return
          suppressClick.current = false
          event.preventDefault()
          event.stopPropagation()
        }}
        onPointerMove={onPointerMove}
        onPointerUp={event => endDrag(event, true)}
        onPointerCancel={event => endDrag(event)}
        onLostPointerCapture={event => endDrag(event)}
        onPointerLeave={event => {
          if (!pointer.current?.active) endDrag(event)
        }}>
        {rows.getVirtualItems().map(({ index, key }) => {
          const item = items[index]
          const held = drag?.entryId === item.entry.id
          let shift = 0
          if (origin >= 0 && !held) {
            if (index > origin && index <= target) shift = -rowHeight
            if (index < origin && index >= target) shift = rowHeight
          }
          return <SortableQueueRow key={key} item={item} index={index} count={items.length} moves={moves} grabs={canDrag} y={held ? drag.offset : shift} held={held} dragging={dragging} helpId={helpId} actions={actions} onFocusRow={setFocusedId} />
        })}
        {/* Where a song dragged out of another list would go in this one. */}
        {overIndex >= 0 && <li aria-hidden className="pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-primary" style={{ top: overIndex * rowHeight - 1 }} />}
      </ul>
      <p id={helpId} className="sr-only">Use the up and down arrow keys to move this song, and Shift with them to select songs.</p>
      <p aria-live="polite" className="sr-only">{announcement}</p>
      <QueueSelectionBar selection={selection.selection} items={items} />
    </SelectionContext>
  )
})

/** What the picked songs of the queue offer: moved to the top or the end, saved, added to a playlist, or taken out. */
function useQueueSelectionEntries(count: number) {
  const guest = useContext(GuestQueueContext)
  const player = useContext(PlayerControlsContext)
  const controls = guest?.controls ?? player
  const library = useContext(LibraryContext)
  if (!controls) throw new Error('A queue needs playback controls')
  return (picked: QueueItem[]) => {
    const tracks = picked.map(item => item.track)
    const allSaved = tracks.every(track => track.liked)
    const toTop = () => picked.forEach((item, offset) => controls.moveEntry(item.entry.id, offset))
    const toEnd = () => picked.forEach(item => controls.moveEntry(item.entry.id, count - 1))
    const remove = () => controls.removeEntries(picked.map(item => item.entry.id))
    const moves: BarAction[] = [
      { key: 'top', label: 'Move to top', icon: <ArrowUpToLine />, onSelect: toTop },
      { key: 'end', label: 'Move to end', icon: <ArrowDownToLine />, onSelect: toEnd },
    ]
    const removal: BarAction = { key: 'remove', label: 'Remove from queue', icon: <Trash2 />, danger: true, onSelect: remove }
    if (guest || !library) {
      const add = guest?.addToPlaylist
      const actions = [...moves]
      if (add && tracks.length <= 1000) actions.push({ key: 'playlist', label: 'Add to playlist…', icon: <ListPlus />, onSelect: () => add(tracks) })
      actions.push(removal)
      return { actions, menu: actions, playlists: undefined }
    }
    const save = () => Promise.all(tracks.filter(track => track.liked === allSaved).map(track => library.setSaved({ type: 'track', id: track.id, title: track.title }, !allSaved)))
    const add = (playlistId: string | null) => {
      const playlist = library.playlists.find(candidate => candidate.id === playlistId)
      if (!playlist) return library.newPlaylist(tracks)
      return library.addToPlaylist(playlist, tracks)
    }
    const saving: BarAction = { key: 'save', label: allSaved ? 'Remove from library' : 'Save to library', done: allSaved ? 'Removed from library' : 'Saved to library', icon: <Heart fill={allSaved ? 'currentColor' : 'none'} className={allSaved ? 'text-primary' : undefined} />, onSelect: save }
    const actions: BarAction[] = [...moves, saving, removal]
    const playlists: MenuEntry[] = [
      { label: 'New playlist…', icon: <Plus />, onSelect: () => add(null) },
      ...(library.playlists.length ? [{ kind: 'separator' as const }] : []),
      ...library.playlists.map(playlist => ({ label: playlist.name, icon: <ListMusic />, onSelect: () => add(playlist.id), done: `Added to ${playlist.name}` })),
    ]
    const menu: MenuEntry[] = [
      { kind: 'label', label: `${songsLabel(picked.length)} selected` },
      ...moves,
      { kind: 'submenu', label: 'Add to playlist', icon: <ListPlus />, items: playlists },
      { kind: 'separator' },
      saving,
      { kind: 'separator' },
      removal,
    ]
    return { actions, playlists, menu }
  }
}

function QueueSelectionBar({ selection, items }: { selection: Selection; items: QueueItem[] }) {
  const size = useSelectionSize(selection)
  const entriesFor = useQueueSelectionEntries(items.length)
  const live = <span aria-live="polite" className="sr-only">{size ? `${songsLabel(size)} selected` : ''}</span>
  if (!size) return live
  const picked = selection.indexes().map(index => items[index]).filter(Boolean)
  // The panel is narrow: Add to playlist is under More rather than a button of its own.
  const { actions, menu } = entriesFor(picked)
  return (
    <>
      {live}
      <SelectionBar summary={songsLabel(size)} actions={actions} menu={menu} onClear={() => selection.clear()} />
    </>
  )
}

type SortableRowActions = {
  register: (entryId: string, element: HTMLButtonElement | null) => void
  onKeyDown: (event: KeyboardEvent, index: number) => void
  onPointerDown: (event: PointerEvent<HTMLButtonElement>, entryId: string) => void
  onContextMenu: (event: MouseEvent) => void
  onPlay: (entryId: string) => void
  onRemove: (entryId: string) => void
  onNavigate: () => void
  onPick: (index: number, event: MouseEvent) => void
  /** The picked songs, when this row is one of several. */
  picked: () => QueueItem[] | null
}

type SortableQueueRowProps = {
  item: QueueItem
  index: number
  count: number
  moves: boolean
  /** It can be picked up and dragged. */
  grabs: boolean
  /** How far the row is drawn from its place: the held row follows the pointer, the others make room. */
  y: number
  held: boolean
  dragging: boolean
  helpId: string
  actions: SortableRowActions
  onFocusRow: (entryId: string) => void
}

/** A song of `SortableQueue`. A drag renders only the rows it moves, not the whole queue on every pointer move. */
const SortableQueueRow = memo(function SortableQueueRow({ item, index, count, moves, grabs, y, held, dragging, helpId, actions, onFocusRow }: SortableQueueRowProps) {
  const rowHeight = useContext(QueueRowHeight)
  const entryId = item.entry.id
  const selected = useSelected(entryId)
  const entriesFor = useQueueSelectionEntries(count)
  return (
    <li
      data-row-index={index}
      aria-posinset={index + 1}
      aria-setsize={count}
      onFocus={() => onFocusRow(entryId)}
      style={{ top: index * rowHeight, transform: `translateY(${y}px)` }}
      className={cn(
        'absolute inset-x-0 rounded-lg',
        held ? 'z-10 bg-accent shadow-md' : dragging && 'motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out',
      )}
    >
      <QueueRow
        item={item}
        onPlay={() => actions.onPlay(entryId)}
        queued={moves ? { index, count } : undefined}
        joins={!moves}
        onNavigate={actions.onNavigate}
        selected={selected}
        longPress={false}
        onPick={event => actions.onPick(index, event)}
        menu={() => {
          const picked = selected ? actions.picked() : null
          return picked && entriesFor(picked).menu
        }}
        onRemove={() => actions.onRemove(entryId)}
        rowButton={{
          ref: element => actions.register(entryId, element),
          'aria-describedby': helpId,
          'aria-description': `Position ${index + 1} of ${count}`,
          onKeyDown: event => actions.onKeyDown(event, index),
          onPointerDown: event => actions.onPointerDown(event, entryId),
          onContextMenu: actions.onContextMenu,
          className: cn('select-none [-webkit-touch-callout:none]', grabs && (held ? 'cursor-grabbing' : 'cursor-grab')),
        }}
      />
    </li>
  )
})
