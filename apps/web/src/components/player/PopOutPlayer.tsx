import {
  AudioFeatureExtractor,
  computeBeatState,
  createVisualizerFrame,
  synthesizeVisualizerFrame,
  TelemetryJitterBuffer,
} from '@squirmy/visualizers'
import { Heart, SkipBack, SkipForward } from 'lucide-react'
import { useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Cover } from '@/components/music/Cover'
import { IconButton } from '@/components/ui/icon-button'
import { apiArtUrl, ArtUrlContext, serverArtUrl, useArtUrl } from '@/lib/artwork'
import { formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useEngine } from '@/player/engine/engine-context'
import { useLibraryCommands } from '@/player/library-context'
import { playingElsewhere, PositionContext, usePlayer, usePosition } from '@/player/player-context'
import { useLoadingSpinner } from '@/player/use-still-loading'
import { useVisualizerSettings } from '@/player/visualizer-settings'
import { useVisualizerTelemetry } from '@/player/visualizer-telemetry'
import { PlayerStatusLine } from './PlayerStatus'
import { progressPosition } from './progress'
import { setWindowTitle } from './pop-out'
import { PlayPauseButton } from './Transport'

/** The player in its own window: the artwork, the song, the live scope, the transport and the heart. */
export function PopOutPlayer({ target }: { target: Window }) {
  // The service worker does not control the window, so its covers come from the server's route.
  const pageArtUrl = useArtUrl()
  return createPortal(
    <ArtUrlContext value={pageArtUrl === apiArtUrl ? serverArtUrl : pageArtUrl}>
      <PopOutContent target={target} />
    </ArtUrlContext>,
    target.document.body,
  )
}

function PopOutContent({ target }: { target: Window }) {
  const { state, controls } = usePlayer()
  const { popOutScope } = useVisualizerSettings()
  const library = useLibraryCommands()
  const item = state.current
  const track = item?.track
  const loading = useLoadingSpinner(item?.entry, state.waiting)
  const transport = Boolean(item)

  // Space plays and pauses there too; the window has no other controls that want it.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Not `keyIsTaken`: the window's elements are not this window's `Element`s.
      const focused = event.target as { closest?: (selector: string) => unknown } | null
      if (!transport || event.key !== ' ' || event.repeat || event.metaKey || event.ctrlKey || event.altKey || focused?.closest?.('button, a[href], input')) return
      event.preventDefault()
      controls.togglePlay()
    }
    target.addEventListener('keydown', onKeyDown)
    return () => target.removeEventListener('keydown', onKeyDown)
  }, [target, controls, transport])

  useEffect(() => setWindowTitle(target, track ? `${track.title} · ${track.artistCredit}` : 'Squirmy'), [target, track])

  return (
    <div className="flex h-dvh select-none flex-col gap-3 bg-sidebar p-3 text-sidebar-foreground [--accent:var(--sidebar-accent)]">
      <div className="flex min-h-0 flex-1 items-center justify-center [container-type:size]">
        <Cover artwork={track?.album?.artwork ?? null} size={600} className="size-[min(100cqw,100cqh)] rounded-lg shadow-lg" />
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1">
          <p title={track?.title} className={cn('truncate text-sm font-medium', !track && 'text-muted-foreground')}>{track?.title ?? 'Nothing playing'}</p>
          {track && <p title={track.artistCredit} className="truncate text-xs text-muted-foreground">{track.artistCredit}</p>}
          <PlayerStatusLine status={state.status} />
        </div>
        {track && (
          <IconButton
            label={track.liked ? `Remove ${track.title} from library` : `Save ${track.title} to library`}
            tooltip={false}
            size="sm"
            pressed={track.liked}
            onClick={() => void library.setSaved({ type: 'track', id: track.id, title: track.title }, !track.liked)}
          >
            <Heart fill={track.liked ? 'currentColor' : 'none'} />
          </IconButton>
        )}
      </div>
      {popOutScope && <PopOutScope playing={state.playing} localAudio={!playingElsewhere(state)} />}
      <Progress durationMs={item?.entry.durationMs ?? 0} />
      <div className="flex items-center justify-center gap-2">
        <IconButton label="Previous" tooltip={false} shape="round" disabled={!transport} onClick={controls.previous} className="text-foreground"><SkipBack fill="currentColor" /></IconButton>
        <PlayPauseButton playing={state.playing} loading={loading} disabled={!transport} onClick={controls.togglePlay} />
        <IconButton label="Next" tooltip={false} shape="round" disabled={!transport} onClick={controls.next} className="text-foreground"><SkipForward fill="currentColor" /></IconButton>
      </div>
    </div>
  )
}

const SCOPE_BARS = 32

/**
 * Compact 36 px live oscilloscope & mirrored spectrum strip rendered inside the PiP window.
 * Strictly uses `canvas.ownerDocument.defaultView` (never global `window`) for rAF, DPR, styles,
 * and `matchMedia` so it runs natively inside Document Picture-in-Picture windows.
 */
function PopOutScope({ playing, localAudio }: { playing: boolean; localAudio: boolean }) {
  const engine = useEngine()
  const clock = useContext(PositionContext)
  const telemetry = useVisualizerTelemetry()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const jitterRef = useRef<TelemetryJitterBuffer | null>(null)
  const stateRef = useRef({ playing, localAudio })
  useLayoutEffect(() => {
    stateRef.current = { playing, localAudio }
  }, [playing, localAudio])

  useEffect(() => {
    const jitter = (jitterRef.current ??= new TelemetryJitterBuffer())
    if (localAudio || !playing || !telemetry) {
      jitter.clear()
      return
    }
    const unsub = telemetry.watchVisualizer(raw => jitter.push(raw))
    return () => {
      unsub()
      jitter.clear()
    }
  }, [localAudio, playing, telemetry])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const doc = canvas.ownerDocument
    const view = doc.defaultView
    if (!view) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const extractor = new AudioFeatureExtractor()
    const frame = createVisualizerFrame()
    let freqDb = new Float32Array(0)
    let wave = new Float32Array(0)
    let timeSec = 0
    let rafId = 0
    let lastMs: number | null = null

    const mq = typeof view.matchMedia === 'function' ? view.matchMedia('(prefers-reduced-motion: reduce)') : null
    const isReduced = () => Boolean(mq?.matches)

    const drawFrame = (dtSec: number) => {
      const { playing: isPlaying, localAudio: isLocal } = stateRef.current
      const reduced = isReduced()
      const cssW = canvas.clientWidth || 240
      const cssH = canvas.clientHeight || 36
      const dpr = Math.min(view.devicePixelRatio || 1, 2)
      const w = Math.max(1, Math.round(cssW * dpr))
      const h = Math.max(1, Math.round(cssH * dpr))
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }

      timeSec += isPlaying && !reduced ? dtSec : 0
      const analyser = isLocal && isPlaying && engine?.getStatus().state === 'playing'
        ? engine.analyser?.() ?? null
        : null

      if (analyser && !reduced) {
        if (freqDb.length !== analyser.frequencyBinCount) freqDb = new Float32Array(analyser.frequencyBinCount)
        if (wave.length !== analyser.fftSize) wave = new Float32Array(analyser.fftSize)
        analyser.getFloatFrequencyData(freqDb)
        analyser.getFloatTimeDomainData(wave)
        extractor.updateFromDb(freqDb, analyser.context.sampleRate, wave, null, dtSec, frame)
      } else if (!isLocal && isPlaying && !reduced && telemetry && jitterRef.current?.sample(telemetry.serverNow(), dtSec, frame)) {
        // Frame populated from live telemetry.
      } else {
        const beat = computeBeatState(clock.get(), engine?.activeTiming?.() ?? null)
        synthesizeVisualizerFrame(frame, timeSec, beat, isPlaying && !reduced, dtSec)
      }

      const style = view.getComputedStyle(canvas)
      const color = style.color || '#ffffff'

      ctx.clearRect(0, 0, w, h)

      // Mirrored 32-band subtle spectrum bars behind the oscilloscope trace
      const step = w / SCOPE_BARS
      const midY = h * 0.5
      ctx.fillStyle = color
      ctx.globalAlpha = isPlaying ? 0.24 : 0.1
      for (let i = 0; i < SCOPE_BARS; i++) {
        const mag = (frame.spectrum[i * 2]! + frame.spectrum[i * 2 + 1]!) * 0.5
        const halfH = Math.max(dpr, mag * h * 0.44)
        const x = i * step + dpr * 0.5
        const bw = Math.max(dpr, step - dpr * 1.5)
        ctx.fillRect(x, midY - halfH, bw, halfH * 2)
      }

      // Live oscilloscope waveform ribbon across center
      ctx.strokeStyle = color
      ctx.globalAlpha = isPlaying ? 0.92 : 0.35
      ctx.lineWidth = Math.max(1.25, 1.5 * dpr)
      ctx.lineJoin = 'round'
      ctx.lineCap = 'round'
      ctx.beginPath()
      const samples = frame.waveformL
      const n = samples.length
      for (let i = 0; i < n; i++) {
        const x = (i / (n - 1)) * w
        const y = midY + samples[i]! * h * 0.38
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      }
      ctx.stroke()
      ctx.globalAlpha = 1
    }

    const schedule = () => {
      if (doc.hidden || !stateRef.current.playing || isReduced()) {
        drawFrame(1 / 60)
        return
      }
      const tick = (nowMs: number) => {
        if (doc.hidden || !stateRef.current.playing || isReduced()) {
          rafId = 0
          return
        }
        const dtSec = lastMs === null ? 1 / 60 : Math.min(Math.max((nowMs - lastMs) / 1000, 1 / 240), 0.1)
        lastMs = nowMs
        drawFrame(dtSec)
        rafId = view.requestAnimationFrame(tick)
      }
      lastMs = null
      rafId = view.requestAnimationFrame(tick)
    }

    const restart = () => {
      if (rafId) {
        view.cancelAnimationFrame(rafId)
        rafId = 0
      }
      schedule()
    }

    doc.addEventListener('visibilitychange', restart)
    mq?.addEventListener?.('change', restart)
    schedule()

    return () => {
      if (rafId) view.cancelAnimationFrame(rafId)
      doc.removeEventListener('visibilitychange', restart)
      mq?.removeEventListener?.('change', restart)
    }
  }, [engine, clock, telemetry, playing, localAudio])

  return (
    <div aria-hidden="true" className="h-9 w-full shrink-0 overflow-hidden rounded-md bg-foreground/[0.06] text-primary">
      <canvas ref={canvasRef} data-slot="pop-out-scope" className="block h-full w-full" />
    </div>
  )
}

/** How far the song is, with the time on either side: to read, not to drag (the main window seeks). */
function Progress({ durationMs }: { durationMs: number }) {
  const position = usePosition(positionMs => Math.floor(progressPosition(positionMs, durationMs) / 1000) * 1000)
  const share = Math.min(1, Math.max(0, position / Math.max(durationMs, 1)))
  return (
    <div className="flex items-center gap-2 text-[11px] tabular text-muted-foreground">
      <span className="min-w-8 text-right">{formatDuration(position)}</span>
      <div aria-hidden className="h-1 flex-1 overflow-hidden rounded-full bg-input">
        <div className="h-full origin-left rounded-full bg-foreground" style={{ transform: `scaleX(${share})` }} />
      </div>
      <span className="min-w-8">{durationMs ? formatDuration(durationMs) : '–'}</span>
    </div>
  )
}
