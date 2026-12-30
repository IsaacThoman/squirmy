import { availableLyricAlternates, LYRIC_GAP, shownLyricAlternates } from '@squirmy/client-core'
import type { Lyrics, LyricWord } from '@squirmy/contracts'
import { MessageSquareQuote } from 'lucide-react'
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { EmptyState, Skeleton } from '@/components/ui/feedback'
import { Button } from '@/components/ui/button'
import { LoadError } from '@/components/ui/query-state'
import { activeLine, lineLook, resumeFollowMs, syncedLines, wordProgress } from '@/lib/lyrics'
import { scrollBehavior } from '@/lib/motion'
import { cn } from '@/lib/utils'
import { PlayerContext, PositionContext, usePosition, type LyricsStatus } from '@/player/player-context'
import './lyrics.css'

type LyricsPaneProps = {
  lyrics: Lyrics | null
  onSeek: (ms: number) => void
  /** Where the lyrics are; the player's by default. Without either, lyrics are there or there are none. */
  status?: LyricsStatus
  onRetry?: () => void
  /** A pane that stays mounted between visits only follows playback while it is visible. */
  visible?: boolean
  /** Smaller lines, for the narrow panel beside the page. */
  compact?: boolean
}

/**
 * The sung line's words, lit as they are sung: a word fills with the text's color from its start
 * to its end, over the dim color of the words to come. The clock's frames set one CSS variable on
 * the word being sung (`--sung`, 0 to 1) and nothing re-renders; only that word is painted again.
 * Under reduced motion a word lights whole as it starts.
 */
function SungWords({ words, visible }: { words: readonly LyricWord[]; visible: boolean }) {
  const clock = useContext(PositionContext)
  const spans = useRef<(HTMLSpanElement | null)[]>([])
  useEffect(() => {
    const stepped = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const shown: (string | null)[] = []
    const paint = () => {
      const { index, fraction } = wordProgress(words, clock.get())
      for (const [i, span] of spans.current.entries()) {
        const value = i < index ? '1' : i > index ? '0' : stepped ? '1' : fraction.toFixed(3)
        if (!span || shown[i] === value) continue
        shown[i] = value
        span.style.setProperty('--sung', value)
      }
    }
    paint()
    if (visible) return clock.subscribe(paint)
  }, [clock, words, visible])
  return <span className="lyric-words">
    {words.map((word, index) => <span key={index} ref={element => { spans.current[index] = element }} className="lyric-word">{word.text}</span>)}
  </span>
}

/**
 * Synced lyrics follow the clock and seek on click; plain lyrics just scroll. As in the iOS app,
 * the sung line is bright and sharp and the others dim and blur more the farther they are, while
 * the list follows the song, holding the sung line (before it, the first) at the middle of the
 * pane, as the iPad and Apple TV do beside the cover, and again when the pane changes size. An
 * instrumental gap is a line of its own (`LYRIC_GAP`). A reader who scrolls by hand sees every
 * line sharp, and a few seconds after they stop the list goes back to the sung line. Reduced motion or transparency
 * keeps the dimming and drops the blur, and the line under the pointer or the keyboard is sharp. Lyrics with
 * word times light the sung line word by word (`SungWords`), and a line's translation is under it. Synced lines are
 * one stop for Tab, a list the arrow keys move through (Home and End go to the ends), and Enter
 * or Space seeks to the focused line, so the keyboard reaches what comes after them without
 * passing every line of the song. "No lyrics" is said
 * only once the server said so: while they load the pane shows lines to come, and a failure offers
 * a retry, since the song may well have lyrics.
 */
export const LyricsPane = memo(function LyricsPane(props: LyricsPaneProps) {
  // Only subscribe to `PlayerContext` while lyrics are missing and status/retry must fall back to it;
  // once lyrics or explicit status are supplied, player updates (e.g. volume drags) skip this subtree.
  if (!props.lyrics && (props.status === undefined || (props.status === 'failed' && props.onRetry === undefined))) {
    return <PlayerLyricsFallback {...props} />
  }
  return (
    <LyricsPaneContent
      lyrics={props.lyrics}
      onSeek={props.onSeek}
      status={props.status ?? (props.lyrics ? 'ready' : 'none')}
      onRetry={props.onRetry}
      visible={props.visible}
      compact={props.compact}
    />
  )
})

function PlayerLyricsFallback({ lyrics, onSeek, status: given, onRetry: givenRetry, visible, compact }: LyricsPaneProps) {
  const player = useContext(PlayerContext)
  const status = given ?? player?.state.lyricsStatus ?? (lyrics ? 'ready' : 'none')
  const onRetry = givenRetry ?? player?.state.retryLyrics
  return <LyricsPaneContent lyrics={lyrics} onSeek={onSeek} status={status} onRetry={onRetry} visible={visible} compact={compact} />
}

function LyricsPaneContent({ lyrics, onSeek, status, onRetry, visible = true, compact = false }: Omit<LyricsPaneProps, 'status'> & { status: LyricsStatus }) {
  const lines = useMemo(() => syncedLines(lyrics), [lyrics])
  const alternates = useMemo(() => availableLyricAlternates(lines), [lines])
  const [shown, setShown] = useState({ translation: true, romanized: false })
  const active = usePosition(position => activeLine(lines, position), visible)
  // The line the keyboard is on while it is in the list; out of it, Tab comes back to the line playing.
  // Keyed to the current lyrics object so switching tracks immediately clears stale cursor/scroll state.
  const [cursorState, setCursorState] = useState<{ lyrics: Lyrics | null; index: number } | null>(null)
  const cursor = cursorState?.lyrics === lyrics && cursorState.index < lines.length ? cursorState.index : null
  const setCursor = (index: number | null) => setCursorState(index === null ? null : { lyrics, index })
  const tabStop = lines.length ? Math.max(0, Math.min(lines.length - 1, cursor ?? Math.max(0, active))) : -1
  const lineRefs = useRef<(HTMLElement | null)[]>([])
  // Scrolling by hand: the lines are all sharp, and the list stops following until it rests a while.
  const [scrollingFor, setScrollingFor] = useState<Lyrics | null>(null)
  const scrolling = scrollingFor === lyrics
  const resume = useRef<number | undefined>(undefined)
  const browsing = scrolling || cursor !== null
  const clearScroll = () => {
    window.clearTimeout(resume.current)
    resume.current = undefined
    setScrollingFor(null)
  }
  const onReaderScroll = () => {
    setScrollingFor(lyrics)
    window.clearTimeout(resume.current)
    resume.current = window.setTimeout(() => setScrollingFor(null), resumeFollowMs)
  }
  useEffect(() => () => window.clearTimeout(resume.current), [lyrics])

  // The box the lines scroll in. Its size says where the sung line belongs, and changes with the window.
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const attachScroller = useCallback((node: HTMLDivElement | null) => {
    scrollerRef.current = node
    setScroller(node)
  }, [])
  const [size, setSize] = useState('')
  const [blurRadiusInLines, setBlurRadiusInLines] = useState(8)
  useEffect(() => {
    if (!scroller) return
    const observer = new ResizeObserver(() => {
      setSize(`${scroller.clientWidth}x${scroller.clientHeight}`)
      // Full-screen lyrics extend beyond the viewport to reveal extra lines on idle.
      setBlurRadiusInLines(scroller.clientHeight > window.innerHeight ? 12 : 8)
    })
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [scroller])

  // The lyrics the list was last put in place for, and the size it had then.
  const placed = useRef<{ lyrics: Lyrics | null; lines: typeof lines; size: string } | null>(null)
  useEffect(() => {
    // While the keyboard moves through the lines, or a reader scrolls, the list stays where they put it.
    if (!visible || browsing || !scroller) return
    if (!lines.length) {
      if (placed.current?.lyrics !== lyrics) {
        placed.current = { lyrics, lines, size }
        if (scrollerRef.current) scrollerRef.current.scrollTop = 0
      }
      return
    }
    // The list glides from line to line. New lyrics, or a new size, are put in place at once: there
    // is nothing to glide from, and a browser may drop a glide begun as the page goes full screen.
    const behavior = placed.current?.lines === lines && placed.current.size === size ? scrollBehavior() : 'auto'
    placed.current = { lyrics, lines, size }
    lineRefs.current[Math.max(0, active)]?.scrollIntoView({ block: 'center', behavior })
  }, [active, browsing, lines, lyrics, scroller, shown, size, visible])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = lines.length - 1
    if (last < 0) return
    const at = Math.max(0, Math.min(last, cursor ?? tabStop))
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: last, PageDown: at + 5, PageUp: at - 5 }[event.key]
    if (to !== undefined) {
      event.preventDefault()
      const next = Math.max(0, Math.min(last, to))
      setCursor(next)
      lineRefs.current[next]?.focus()
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onSeek(lines[at]!.startMs)
    }
  }

  if (status === 'loading' && !lyrics) {
    return (
      <div role="status" aria-label="Loading lyrics" className="flex h-full flex-col justify-center gap-5 px-1">
        {['w-3/4', 'w-1/2', 'w-2/3', 'w-2/5'].map(width => <Skeleton key={width} className={cn('h-7 max-w-xl', width)} />)}
      </div>
    )
  }
  if (status === 'failed' && !lyrics && onRetry) {
    return <div className="flex h-full flex-col justify-center"><LoadError title="The lyrics did not load" onRetry={onRetry} /></div>
  }
  if (!lyrics || lyrics.instrumental || (!lines.length && !lyrics.plain)) {
    return <EmptyState icon={<MessageSquareQuote />} title={lyrics?.instrumental ? 'Instrumental' : 'No lyrics for this song'} className="h-full justify-center" />
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {alternates.length > 0 && <div className="flex flex-wrap gap-2 px-1">
        {alternates.map(({ field, label }) => <Button key={field} size="sm" variant={shown[field] ? 'secondary' : 'ghost'}
          aria-pressed={shown[field]} onClick={() => setShown(current => ({ ...current, [field]: !current[field] }))}>
          {label}
        </Button>)}
      </div>}
      {/* The room above the first line and below the last is a share of the pane's own height, never of
          the screen's, so it stays within the space between the title and the controls. The pane places
          the list itself: Chromium's scroll anchoring would move it by that room again going full screen. */}
      <div
        ref={attachScroller}
        onWheel={onReaderScroll}
        onTouchMove={onReaderScroll}
        className={cn(
          lines.length > 0 && !alternates.length && 'lyrics-follow',
          'scrollbar-none min-h-0 flex-1 overflow-y-auto px-1 before:block after:block [overflow-anchor:none] [mask-image:linear-gradient(transparent,black_18%,black_82%,transparent)]',
          // Half the pane above and below synced lines, so the first and the last reach its middle too.
          lines.length ? 'before:h-1/2 after:h-1/2' : 'before:h-2/5 after:h-2/5',
        )}
      >
        {lines.length
          ? (
            <div
              role="listbox"
              aria-label="Lyrics"
              onKeyDown={onKeyDown}
              onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setCursor(null) }}
            >
              {lines.map((line, index) => {
                const look = lineLook(index - active, browsing)
                // Cap CSS blur layers and filter transitions to lines near the viewport around the active line.
                const near = Math.abs(index - Math.max(0, active)) <= blurRadiusInLines
                return <div
                  key={`${line.startMs}-${index}`}
                  ref={element => { lineRefs.current[index] = element }}
                  role="option"
                  tabIndex={index === tabStop ? 0 : -1}
                  aria-selected={index === active}
                  data-active={index === active || undefined}
                  onFocus={() => setCursor(index)}
                  onClick={() => {
                    onSeek(line.startMs)
                    // A click seeks and leaves the lyrics following the music.
                    setCursor(null)
                    clearScroll()
                  }}
                  style={near
                    ? { '--lyric-opacity': look.opacity, '--lyric-blur': `${look.blur}px` } as CSSProperties
                    : { '--lyric-opacity': look.opacity } as CSSProperties}
                  className={cn(
                    'block max-w-xl cursor-pointer rounded-md py-2 text-left font-semibold leading-snug tracking-tight text-balance text-foreground outline-none opacity-(--lyric-opacity) duration-500 ease-out hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring',
                    compact ? 'text-xl' : 'text-2xl lg:text-3xl lg:leading-snug',
                    near
                      ? cn('transition-[opacity,filter]', look.blur > 0 && '[filter:blur(var(--lyric-blur))] hover:[filter:none] focus-visible:[filter:none] motion-reduce:[filter:none] [@media(prefers-reduced-transparency:reduce)]:[filter:none]')
                      : 'transition-opacity [content-visibility:auto] [contain-intrinsic-size:auto_3rem]',
                  )}
                >
                  {index === active && line.words?.length ? <SungWords words={line.words} visible={visible} /> : line.text || LYRIC_GAP}
                  {shownLyricAlternates(line, shown).map((text, alternate) => <span key={alternate} className={cn('mt-1 block font-medium leading-snug tracking-normal text-muted-foreground', compact ? 'text-base' : 'text-lg lg:text-xl')}>{text}</span>)}
                </div>
              })}
            </div>
          )
          : <p className={cn('max-w-xl whitespace-pre-line font-medium leading-relaxed', compact ? 'text-base' : 'text-xl')}>{lyrics.plain}</p>}
        <p className="mt-8 text-xs text-muted-foreground">Lyrics from {lyrics.source}</p>
      </div>
    </div>
  )
}
