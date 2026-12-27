import type { RepeatMode } from '@squirmy/contracts'
import { Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume, Volume1, Volume2, VolumeX } from 'lucide-react'
import { memo, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { Slider } from '@/components/ui/slider'
import { formatDuration, formatPlaybackPosition, formatRemaining } from '@/lib/format'
import { cn } from '@/lib/utils'
import { rememberVolume, toggleMute } from './mute'
import { PlaybackVisibilityContext, PositionContext, type Player } from '@/player/player-context'
import { useLoadingSpinner } from '@/player/use-still-loading'
import { progressPercent, progressPosition, seekBarPosition } from './progress'

/** Desktop-sized buttons grow to a 44px target where the pointer is a finger (a tablet). */
export const touchTarget = 'pointer-coarse:size-11'

type TransportButtonsProps = {
  player: {
    state: Pick<Player['state'], 'current' | 'playing' | 'waiting' | 'shuffle' | 'repeat'>
    controls: Pick<Player['controls'], 'previous' | 'togglePlay' | 'next' | 'setShuffle' | 'cycleRepeat'>
  }
  large?: boolean
  disabled?: boolean
  /** In a compact landscape bar, these move to More player controls. */
  hideModes?: boolean
}

/** Shuffle, previous, play or pause, next and repeat. */
export function TransportButtons({ player, large, disabled, hideModes }: TransportButtonsProps) {
  const { state, controls } = player
  const loading = useLoadingSpinner(state.current?.entry, state.waiting)
  return (
    <div className={cn('flex items-center justify-center', large ? 'gap-2 short-landscape:gap-1' : 'gap-1')}>
      {!hideModes && <ShuffleButton player={player} disabled={disabled} large={large} />}
      <IconButton label="Previous" size={large ? 'xl' : 'sm'} shape="round" disabled={disabled} onClick={controls.previous} className={cn('text-foreground', !large && touchTarget)}>
        <SkipBack fill="currentColor" />
      </IconButton>
      <PlayPauseButton playing={state.playing} loading={loading} onClick={controls.togglePlay} large={large} disabled={disabled} className={large ? 'mx-2 short-landscape:mx-1' : cn('mx-1', touchTarget)} />
      <IconButton label="Next" size={large ? 'xl' : 'sm'} shape="round" disabled={disabled} onClick={controls.next} className={cn('text-foreground', !large && touchTarget)}>
        <SkipForward fill="currentColor" />
      </IconButton>
      {!hideModes && <RepeatButton repeat={state.repeat} onClick={controls.cycleRepeat} large={large} disabled={disabled} />}
    </div>
  )
}

type PlayPauseButtonProps = { playing: boolean; loading?: boolean; onClick: () => void; large?: boolean; disabled?: boolean; className?: string }

/**
 * The one round, filled button of the player. While the music is on its way it spins, as for
 * buffering; it still pauses.
 */
export function PlayPauseButton({ playing, loading = false, onClick, large, disabled, className }: PlayPauseButtonProps) {
  return (
    <IconButton
      label={playing ? 'Pause' : 'Play'}
      variant="contrast"
      shape="round"
      size={large ? 'xl' : 'md'}
      disabled={disabled}
      aria-busy={loading || undefined}
      onClick={onClick}
      className={cn(large && 'size-14', className)}
    >
      {loading ? <Spinner label="Loading" className="text-current" /> : playing ? <Pause fill="currentColor" /> : <Play className="translate-x-px" fill="currentColor" />}
    </IconButton>
  )
}

const repeatLabels: Record<RepeatMode, string> = { off: 'Repeat', all: 'Repeat one', one: 'Turn off repeat' }

export function ShuffleButton({ player: { state, controls }, large, disabled }: Pick<TransportButtonsProps, 'player' | 'large' | 'disabled'>) {
  return (
    <IconButton label={state.shuffle ? 'Turn off shuffle' : 'Shuffle'} size={large ? 'lg' : 'sm'} shape="round" pressed={state.shuffle} disabled={disabled} onClick={() => controls.setShuffle(!state.shuffle)} className={large ? 'size-11' : touchTarget}>
      <Shuffle />
    </IconButton>
  )
}

export function RepeatButton({ repeat, onClick, large, disabled }: { repeat: RepeatMode; onClick: () => void; large?: boolean; disabled?: boolean }) {
  return (
    <IconButton label={repeatLabels[repeat]} size={large ? 'lg' : 'sm'} shape="round" pressed={repeat !== 'off'} disabled={disabled} onClick={onClick} className={large ? 'size-11' : touchTarget}>
      {repeat === 'one' ? <Repeat1 /> : <Repeat />}
    </IconButton>
  )
}

type SeekBarProps = {
  durationMs: number
  onSeek: (ms: number) => void
  disabled?: boolean
  /** The times go under the slider's ends instead of beside it. */
  stacked?: boolean
  /** Between the stacked times: the format pill in Now Playing. */
  center?: ReactNode
  className?: string
}

/** Elapsed time, the seek slider and the time left. Drives playback progress via DOM refs so continuous playback causes zero React renders. */
export const SeekBar = memo(function SeekBar({ durationMs, onSeek, disabled, stacked, center, className }: SeekBarProps) {
  const clock = useContext(PositionContext)
  const visible = useContext(PlaybackVisibilityContext)
  const [draft, setDraft] = useState<number | null>(null)
  const sliderBoxRef = useRef<HTMLDivElement>(null)
  const elapsedRef = useRef<HTMLSpanElement>(null)
  const leftRef = useRef<HTMLSpanElement>(null)

  const shown = Math.min(draft ?? seekBarPosition(clock.get(), durationMs), durationMs)
  const elapsed = formatDuration(shown)
  // Nothing loaded shows as 0:00 at both ends, not as "−0:00" left.
  const left = durationMs ? formatRemaining(shown, durationMs) : formatDuration(0)

  useLayoutEffect(() => {
    if (draft !== null) return
    const root = sliderBoxRef.current?.firstElementChild as HTMLElement | null
    const range = root?.firstElementChild?.firstElementChild as HTMLElement | null
    const thumb = root?.querySelector<HTMLElement>('[role="slider"]') ?? null
    const wrapper = thumb?.parentElement ?? null
    const rtl = root ? getComputedStyle(root).direction === 'rtl' : false
    const thumbWidth = thumb?.offsetWidth ?? 0
    let lastBar: number | null = null
    let lastElapsed: string | null = null
    let lastLeft: string | null = null
    const paint = () => {
      const raw = Math.min(Math.max(0, clock.get()), durationMs)
      const barPos = progressPosition(raw, durationMs)

      if (barPos !== lastBar) {
        lastBar = barPos
        const percent = progressPercent(barPos, durationMs)
        if (range) {
          if (rtl) range.style.left = `${100 - percent}%`
          else range.style.right = `${100 - percent}%`
        }
        if (wrapper) {
          const offset = thumbWidth ? (thumbWidth / 2) * (1 - percent / 50) : 0
          if (rtl) wrapper.style.right = `calc(${percent}% + ${offset}px)`
          else wrapper.style.left = `calc(${percent}% + ${offset}px)`
        }
      }

      const nextElapsed = formatDuration(raw)
      const nextLeft = durationMs ? formatRemaining(raw, durationMs) : formatDuration(0)
      if (nextElapsed !== lastElapsed || nextLeft !== lastLeft) {
        if (nextElapsed !== lastElapsed) {
          lastElapsed = nextElapsed
          if (elapsedRef.current) elapsedRef.current.textContent = nextElapsed
        }
        if (nextLeft !== lastLeft) {
          lastLeft = nextLeft
          if (leftRef.current) leftRef.current.textContent = nextLeft
        }
        if (thumb) {
          thumb.setAttribute('aria-valuenow', String(Math.min(Math.round(seekBarPosition(raw, durationMs)), durationMs)))
          thumb.setAttribute('aria-valuetext', formatPlaybackPosition(raw, durationMs))
        }
      }
    }
    paint()
    if (visible) return clock.subscribe(paint)
  }, [clock, durationMs, draft, visible])

  // Because React's `value` prop does not re-render on every clock tick, step keyboard seeks from
  // the live clock position so Arrow/Page/Home/End always act relative to what is playing now.
  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled || draft !== null) return
    const root = sliderBoxRef.current?.firstElementChild as HTMLElement | null
    const rtl = root ? getComputedStyle(root).direction === 'rtl' : false
    const step = event.shiftKey ? 10_000 : 1000
    const current = Math.min(Math.max(0, clock.get()), durationMs)
    let next: number | null = null
    switch (event.key) {
      case 'ArrowRight':
        next = rtl ? Math.max(0, Math.round(current) - step) : Math.min(durationMs, Math.round(current) + step)
        break
      case 'ArrowLeft':
        next = rtl ? Math.min(durationMs, Math.round(current) + step) : Math.max(0, Math.round(current) - step)
        break
      case 'ArrowUp':
        next = Math.min(durationMs, Math.round(current) + step)
        break
      case 'ArrowDown':
        next = Math.max(0, Math.round(current) - step)
        break
      case 'PageUp':
        next = Math.min(durationMs, Math.round(current) + 10_000)
        break
      case 'PageDown':
        next = Math.max(0, Math.round(current) - 10_000)
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = durationMs
        break
    }
    if (next === null) return
    event.preventDefault()
    event.stopPropagation()
    onSeek(next)
  }

  const slider = (
    <div ref={sliderBoxRef} onKeyDownCapture={onKeyDownCapture} className="min-w-0 flex-1">
      <Slider
        label="Seek"
        value={shown}
        max={Math.max(durationMs, 1)}
        step={1000}
        disabled={disabled}
        valueText={formatPlaybackPosition(shown, durationMs)}
        onValueChange={setDraft}
        onValueCommit={value => {
          onSeek(value)
          setDraft(null)
        }}
      />
    </div>
  )
  if (stacked) {
    return (
      <div className={cn('w-full', className)}>
        {slider}
        {/* As tall as the pill (18 px) and a little more, so it sits on the times' line without spilling toward the slider or the buttons. */}
        <div className="relative mt-1.5 pointer-coarse:mt-3 flex h-5 items-center justify-between text-xs tabular text-muted-foreground">
          <span ref={elapsedRef} aria-hidden>{elapsed}</span>
          {center && <div className="absolute inset-y-0 left-1/2 flex -translate-x-1/2 items-center">{center}</div>}
          <span ref={leftRef} aria-hidden>{left}</span>
        </div>
      </div>
    )
  }
  return (
    <div className={cn('flex w-full items-center gap-2 text-xs tabular text-muted-foreground', className)}>
      <span ref={elapsedRef} aria-hidden className="min-w-9 shrink-0 text-right">{elapsed}</span>
      {slider}
      <span ref={leftRef} aria-hidden className="min-w-9 shrink-0">{left}</span>
    </div>
  )
})


/** A mute toggle and a volume slider for `deviceId`'s volume. */
export function VolumeControl({ volume, onChange, deviceId, label = 'Volume', fill, className }: { volume: number; onChange: (volume: number) => void; deviceId: string; label?: string; fill?: boolean; className?: string }) {
  const [draft, setDraft] = useState<{ pct: number; baseVolume: number; deviceId: string } | null>(null)
  const dragging = useRef(false)
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(settleTimer.current), [])
  useEffect(() => {
    if (volume > 0) rememberVolume(deviceId, volume)
  }, [deviceId, volume])
  const activeDraft = draft && draft.deviceId === deviceId && draft.baseVolume === volume ? draft.pct : null
  const shownPct = activeDraft ?? Math.round(volume * 100)
  const shownVolume = activeDraft !== null ? activeDraft / 100 : volume
  const Icon = shownVolume === 0 ? VolumeX : shownVolume < 0.34 ? Volume : shownVolume < 0.67 ? Volume1 : Volume2
  return (
    <div
      className={cn('flex items-center gap-1 pointer-coarse:gap-2', className)}
      onPointerDownCapture={() => { dragging.current = true }}
    >
      <IconButton
        label={shownVolume === 0 ? 'Unmute' : 'Mute'}
        size="sm"
        onClick={() => {
          dragging.current = false
          clearTimeout(settleTimer.current)
          setDraft(null)
          toggleMute(volume, deviceId, onChange)
        }}
      >
        <Icon />
      </IconButton>
      <Slider
        label={label}
        value={shownPct}
        max={100}
        step={5}
        valueText={`${shownPct}%`}
        onValueChange={value => {
          if (dragging.current) {
            clearTimeout(settleTimer.current)
            setDraft({ pct: value, baseVolume: volume, deviceId })
          }
          onChange(value / 100)
        }}
        onValueCommit={() => {
          dragging.current = false
          clearTimeout(settleTimer.current)
          settleTimer.current = setTimeout(() => setDraft(null), 150)
        }}
        className={fill ? 'flex-1' : 'w-20'}
      />
    </div>
  )
}
