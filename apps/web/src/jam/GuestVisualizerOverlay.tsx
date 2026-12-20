import { ApiError, LYRICS_FOLLOW_MS } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { QueueEntry, TrackSummary } from '@squirmy/contracts'
import { nextVisualizerMode, prevVisualizerMode } from '@squirmy/visualizers'
import { Minimize2 } from 'lucide-react'
import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react'
import { useApi } from '@/api/services'
import { SeekBar, TransportButtons } from '@/components/player/Transport'
import { LEAN_BACK_IDLE_MS, useIdle } from '@/components/player/use-idle'
import { VisualizerStage } from '@/components/player/VisualizerStage'
import { IconButton } from '@/components/ui/icon-button'
import { playerLyrics } from '@/lib/lyrics'
import { cn } from '@/lib/utils'
import { letterIsTaken } from '@/player/shortcuts'
import { getVisualizerSettings, setVisualizerSettings, useVisualizerSettings } from '@/player/visualizer-settings'
import type { VisualizerTelemetrySource } from '@/player/visualizer-telemetry'
import type { JamRemote } from './remote'
import { useDetail } from './use-detail'
import { createLazyJamVisualizerTelemetry } from './visualizer-socket'

export type GuestVisualizerOverlayProps = {
  remote: JamRemote
  playing: boolean
  connected: boolean
  entry: QueueEntry | null
  track: TrackSummary | null
  player: Parameters<typeof TransportButtons>[0]['player']
  onClose: () => void
}

/**
 * Full-screen Listen Together guest visualizer overlay.
 * Opens an isolated `/jam-visualizer` socket ONLY while mounted, streams host audio telemetry
 * in lockstep via `TelemetryJitterBuffer`, and queries `/api/v1/jam/tracks/:id/sonic` for BPM/key.
 */
export function GuestVisualizerOverlay({
  remote,
  playing,
  connected,
  entry,
  track,
  player,
  onClose,
}: GuestVisualizerOverlayProps) {
  const api = useApi()
  const settings = useVisualizerSettings()
  const [idle, wake] = useIdle(LEAN_BACK_IDLE_MS, !playing)
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true })
  }, [])

  const { guestToken, serverNow } = remote

  // Connect `/jam-visualizer` strictly while this overlay is open, connected, and watched.
  const telemetry = useMemo<VisualizerTelemetrySource | null>(
    () => (connected ? createLazyJamVisualizerTelemetry(guestToken, serverNow) : null),
    [connected, guestToken, serverNow],
  )

  // Fetch synced lyrics only when the guest has lyrics overlay enabled.
  const lyricsEnabled = Boolean(track && settings.showLyrics && track.hasLyrics !== false)
  const askLyrics = (wait: number, signal: AbortSignal) => api.catalog.lyrics(track!.id, { wait }, { signal }).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  })
  const lyricsDetail = useDetail(
    queryKeys.lyrics(track?.id ?? ''),
    askLyrics,
    answer => Boolean(answer?.pending),
    { enabled: lyricsEnabled, forMs: LYRICS_FOLLOW_MS },
  )
  const shownLyrics = playerLyrics({
    hasLyrics: track?.hasLyrics,
    answer: lyricsDetail.query.data,
    failed: lyricsDetail.late || (Boolean(lyricsDetail.query.error) && !lyricsDetail.query.isFetching),
    kept: null,
    offline: false,
  })

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    wake()
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.shiftKey || letterIsTaken(event.nativeEvent)) return
    const key = event.key.toLowerCase()
    if (key === 'v') {
      event.preventDefault()
      onClose()
    } else if (event.key === '[' || event.key === ']') {
      event.preventDefault()
      const current = getVisualizerSettings().mode
      setVisualizerSettings({ mode: event.key === ']' ? nextVisualizerMode(current) : prevVisualizerMode(current) })
    } else if (key === 'y') {
      event.preventDefault()
      setVisualizerSettings({ showLyrics: !getVisualizerSettings().showLyrics })
    }
  }

  const controls = (
    <>
      <SeekBar
        key={entry?.id ?? 'none'}
        stacked
        durationMs={entry?.durationMs ?? 0}
        onSeek={remote.controls.seek}
        disabled={!entry?.durationMs}
        className="mx-auto max-w-5xl"
      />
      <div data-own-keys="" className="relative mx-auto mt-3 flex max-w-5xl items-center justify-center">
        <TransportButtons player={player} large disabled={!entry} />
        <div className="absolute inset-y-0 right-0 flex items-center">
          <IconButton label="Close visualizer" size="lg" onClick={onClose} className="size-11 text-foreground">
            <Minimize2 />
          </IconButton>
        </div>
      </div>
    </>
  )

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label="Visualizer"
      data-player-keys=""
      data-lean-back=""
      data-idle={idle || undefined}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className={cn(
        'fixed inset-0 z-50 flex flex-col bg-[#09090e] text-white outline-none',
        idle && 'cursor-none',
      )}
    >
      <VisualizerStage
        track={track}
        artwork={track?.album?.artwork ?? null}
        playing={playing && connected}
        localAudio={false}
        lyrics={shownLyrics.lyrics}
        lyricsStatus={shownLyrics.status}
        onRetryLyrics={lyricsDetail.retry}
        onSeek={remote.controls.seek}
        controlsVisible={!idle}
        controls={controls}
        telemetry={telemetry}
      />
    </div>
  )
}
