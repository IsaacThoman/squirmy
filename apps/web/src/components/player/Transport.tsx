import type { RepeatMode } from '@squirmy/contracts'
import { Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Volume, Volume1, Volume2, VolumeX } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { Slider } from '@/components/ui/slider'
import { formatDuration, formatPlaybackPosition, formatRemaining } from '@/lib/format'
import { cn } from '@/lib/utils'
import { rememberVolume, toggleMute } from './mute'
import { usePosition, type Player } from '@/player/player-context'
import { useLoadingSpinner } from '@/player/use-still-loading'
import { seekBarPosition } from './progress'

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

/** Elapsed time, the seek slider and the time left. Reads the clock itself so only it re-renders. */
export function SeekBar({ durationMs, onSeek, disabled, stacked, center, className }: SeekBarProps) {
  const position = usePosition(positionMs => seekBarPosition(positionMs, durationMs))
  const [draft, setDraft] = useState<number | null>(null)
  const shown = Math.min(draft ?? position, durationMs)
  const elapsed = formatDuration(shown)
  // Nothing loaded shows as 0:00 at both ends, not as "−0:00" left.
  const left = durationMs ? formatRemaining(shown, durationMs) : formatDuration(0)
  const slider = (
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
  )
  if (stacked) {
    return (
      <div className={cn('w-full', className)}>
        {slider}
        {/* As tall as the pill (18 px) and a little more, so it sits on the times' line without spilling toward the slider or the buttons. */}
        <div className="relative mt-1.5 pointer-coarse:mt-3 flex h-5 items-center justify-between text-xs tabular text-muted-foreground">
          <span aria-hidden>{elapsed}</span>
          {center && <div className="absolute inset-y-0 left-1/2 flex -translate-x-1/2 items-center">{center}</div>}
          <span aria-hidden>{left}</span>
        </div>
      </div>
    )
  }
  return (
    <div className={cn('flex w-full items-center gap-2 text-xs tabular text-muted-foreground', className)}>
      <span aria-hidden className="min-w-9 shrink-0 text-right">{elapsed}</span>
      {slider}
      <span aria-hidden className="min-w-9 shrink-0">{left}</span>
    </div>
  )
}


/** A mute toggle and a volume slider for `deviceId`'s volume. */
export function VolumeControl({ volume, onChange, deviceId, label = 'Volume', fill, className }: { volume: number; onChange: (volume: number) => void; deviceId: string; label?: string; fill?: boolean; className?: string }) {
  useEffect(() => {
    if (volume > 0) rememberVolume(deviceId, volume)
  }, [deviceId, volume])
  const Icon = volume === 0 ? VolumeX : volume < 0.34 ? Volume : volume < 0.67 ? Volume1 : Volume2
  return (
    <div className={cn('flex items-center gap-1 pointer-coarse:gap-2', className)}>
      <IconButton
        label={volume === 0 ? 'Unmute' : 'Mute'}
        size="sm"
        onClick={() => toggleMute(volume, deviceId, onChange)}
      >
        <Icon />
      </IconButton>
      <Slider label={label} value={Math.round(volume * 100)} max={100} step={5} valueText={`${Math.round(volume * 100)}%`} onValueChange={value => onChange(value / 100)} className={fill ? 'flex-1' : 'w-20'} />
    </div>
  )
}
