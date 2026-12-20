import { formatGain, formatSampleRate, streamFormat } from '@squirmy/client-core'
import type { Artwork, Lyrics, SignalPath, TrackSonic, TrackSummary } from '@squirmy/contracts'
import { VISUALIZER_MODES, type VisualizerModeId } from '@squirmy/visualizers'
import { MessageSquareQuote, Radio } from 'lucide-react'
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Cover } from '@/components/music/Cover'
import { IconButton } from '@/components/ui/icon-button'
import { artworkVariables } from '@/lib/backdrop'
import { cn } from '@/lib/utils'
import { useAudioSettings, useEqualizerPreview } from '@/player/audio-settings'
import { useEngine } from '@/player/engine/engine-context'
import { equalizerCurve, isFlat, isFlatParametric, type EqualizerCurve } from '@/player/engine/equalizer'
import type { LyricsStatus } from '@/player/player-context'
import { useTrackSonic } from '@/player/use-track-sonic'
import { setVisualizerSettings, useVisualizerSettings } from '@/player/visualizer-settings'
import type { VisualizerTelemetrySource } from '@/player/visualizer-telemetry'
import { LyricsPane } from './Lyrics'
import { VisualizerCanvas, type VisualizerAudioSource, type VisualizerLiveMetrics } from './VisualizerCanvas'

export type VisualizerStageProps = {
  track: TrackSummary | null
  artwork: Artwork | null
  playing: boolean
  localAudio: boolean
  signal?: SignalPath | null
  lyrics?: Lyrics | null
  lyricsStatus?: LyricsStatus
  onRetryLyrics?: () => void
  onSeek: (positionMs: number) => void
  /** False when idle in LeanBack/fullscreen so floating controls and mode bar fade out cleanly. */
  controlsVisible: boolean
  /** Transport / seek / exit controls placed inside `[data-lean-back-controls]`. */
  controls: ReactNode
  /** Optional wrapper (e.g. `SongContextMenu`) around the Cover Stage cover art. */
  renderCover?: (cover: ReactNode) => ReactNode
  /** Opens Track Info when clicking the Studio Scope signal-path readout. */
  onInfo?: () => void
  /** Optional custom telemetry source (Listen Together guest `/jam-visualizer` socket). */
  telemetry?: VisualizerTelemetrySource | null
  /** Optional pre-fetched TrackSonic override; otherwise fetched via `useTrackSonic`. */
  sonic?: TrackSonic | null
  /** Optional status line rendered below track title in Cover Stage. */
  statusLine?: ReactNode
}

type HudMetrics = {
  source: VisualizerAudioSource
  rmsL: number
  rmsR: number
  stereoWidth: number
}

const DARK_STAGE_VARS = artworkVariables('dark', '#09090e') as CSSProperties
const HUD_UPDATE_MS = 120

function isActiveCurve(curve: EqualizerCurve | null): boolean {
  if (!curve) return false
  if (curve.mode === 'graphic') return !isFlat(curve.bandsDb) || Boolean(curve.preampDb)
  return !isFlatParametric(curve.filters) || Boolean(curve.preampDb)
}

function useLocalEqActive(localAudio: boolean): boolean {
  const audio = useAudioSettings()
  const preview = useEqualizerPreview()
  if (!localAudio) return false
  if (preview !== null) return isActiveCurve(preview)
  if (isActiveCurve(equalizerCurve(audio.equalizer))) return true
  return Object.values(audio.equalizers).some(choice => {
    if (choice.profileId) return true
    if (choice.draft && isActiveCurve(equalizerCurve(choice.draft))) return true
    return isActiveCurve(equalizerCurve(choice.local))
  })
}

/**
 * Full-screen GPU visualizer stage for LeanBack and Listen Together guests.
 * Layers mode-specific polish (Studio Scope signal-path HUD, Cover Stage floating art +
 * vocal-reactive word-by-word lyrics, optional synced lyrics over all modes) and a floating
 * auto-hiding mode switcher bar inside `[data-lean-back-controls]`.
 */
export function VisualizerStage({
  track,
  artwork,
  playing,
  localAudio,
  signal = null,
  lyrics = null,
  lyricsStatus,
  onRetryLyrics,
  onSeek,
  controlsVisible,
  controls,
  renderCover,
  onInfo,
  telemetry,
  sonic: givenSonic,
  statusLine,
}: VisualizerStageProps) {
  const settings = useVisualizerSettings()
  const engine = useEngine()
  const fetchedSonic = useTrackSonic(track?.id, { enabled: Boolean(track) && givenSonic === undefined })
  const sonic = givenSonic !== undefined ? givenSonic : fetchedSonic
  const timing = localAudio ? engine?.activeTiming?.() ?? null : null
  const eqActive = useLocalEqActive(localAudio)

  const resolvedLyricsStatus = lyricsStatus ?? (track?.hasLyrics ? 'ready' : 'none')
  const hasLyrics = Boolean(
    lyrics && !lyrics.instrumental && ((lyrics.lines && lyrics.lines.length > 0) || lyrics.plain),
  ) || resolvedLyricsStatus === 'failed' || (resolvedLyricsStatus === 'loading' && track?.hasLyrics === true)
  const lyricsVisible = settings.showLyrics && hasLyrics

  const coverLyricsRef = useRef<HTMLDivElement | null>(null)
  const hudUpdateRef = useRef(0)
  const modeRef = useRef<VisualizerModeId>(settings.mode)
  useLayoutEffect(() => {
    modeRef.current = settings.mode
  }, [settings.mode])

  const [hud, setHud] = useState<HudMetrics>({ source: localAudio ? 'local' : 'synthetic', rmsL: 0, rmsR: 0, stereoWidth: 0 })

  const onMetrics = useCallback((metrics: VisualizerLiveMetrics) => {
    // Drive Cover Stage word-by-word vocal glow directly on DOM without React re-renders.
    const vocalNode = coverLyricsRef.current
    if (vocalNode) {
      vocalNode.style.setProperty('--vocal-glow', metrics.vocal.toFixed(3))
    }

    const now = performance.now()
    setHud(prev => {
      const sourceChanged = prev.source !== metrics.source
      if (!sourceChanged && modeRef.current !== 'studio-scope') return prev
      if (!sourceChanged && now - hudUpdateRef.current < HUD_UPDATE_MS) return prev
      hudUpdateRef.current = now
      return {
        source: metrics.source,
        rmsL: metrics.rmsL,
        rmsR: metrics.rmsR,
        stereoWidth: metrics.stereoWidth,
      }
    })
  }, [])

  const dimOverlay = lyricsVisible || controlsVisible
  const isCoverStage = settings.mode === 'cover-stage'
  const isStudioScope = settings.mode === 'studio-scope'

  const coverElement = useMemo(() => (
    <Cover
      artwork={artwork}
      size={1200}
      crossfade
      className={cn(
        'rounded-2xl shadow-[0_32px_96px_-20px_rgb(0_0_0/0.85)] ring-1 ring-white/15',
        lyricsVisible ? 'size-[min(56vh,36vw)]' : 'size-[min(60vh,52vw)]',
      )}
    />
  ), [artwork, lyricsVisible])

  return (
    <div
      data-slot="visualizer-stage"
      data-visualizer-mode={settings.mode}
      style={DARK_STAGE_VARS}
      className="relative flex min-h-0 flex-1 flex-col overflow-clip bg-[#09090e] text-foreground"
    >
      {/* Full-bleed WebGL2 / Canvas2D GPU shader canvas */}
      <div className="absolute inset-0">
        <VisualizerCanvas
          mode={settings.mode}
          artwork={artwork}
          playing={playing}
          localAudio={localAudio}
          sonic={sonic}
          timing={timing}
          dimOverlay={dimOverlay}
          lightMode={false}
          quality={settings.quality}
          telemetry={telemetry}
          onMetrics={onMetrics}
        />
      </div>

      {/* Mode-specific overlays */}
      {isStudioScope && (
        <StudioScopeHud
          signal={signal}
          sonic={sonic}
          eqActive={eqActive}
          metrics={hud}
          onInfo={onInfo}
        />
      )}

      {isCoverStage ? (
        <div
          className={cn(
            'relative z-10 grid min-h-0 flex-1 items-center gap-[5vw] px-[6vw] pb-[clamp(9rem,21vh,14rem)] pt-[6vh]',
            lyricsVisible ? 'grid-cols-[minmax(0,5fr)_minmax(0,6fr)]' : 'justify-items-center',
          )}
        >
          <div className={cn('flex min-w-0 flex-col gap-[2.5vh]', !lyricsVisible && 'items-center text-center')}>
            {renderCover ? renderCover(coverElement) : coverElement}
            <div className={cn('min-w-0', lyricsVisible ? 'max-w-[min(56vh,36vw)]' : 'max-w-[min(60vh,52vw)]')}>
              <h2 className="truncate text-[clamp(1.6rem,3.2vh,2.75rem)] font-semibold tracking-tight drop-shadow-[0_2px_12px_rgb(0_0_0/0.75)]">
                {track?.title ?? 'Nothing playing'}
              </h2>
              {track && (
                <p className="truncate text-[clamp(1.05rem,2.2vh,1.75rem)] text-white/75 drop-shadow-[0_2px_10px_rgb(0_0_0/0.75)]">
                  {track.artistCredit}
                </p>
              )}
              {statusLine}
            </div>
          </div>
          {lyricsVisible && (
            <div
              ref={coverLyricsRef}
              data-slot="visualizer-lyrics"
              className={cn(
                'h-[min(74vh,100%)] min-h-0 min-w-0 rounded-2xl bg-black/25 px-4 backdrop-blur-[2px]',
                '[&_[role=option]]:text-[clamp(1.75rem,4.2vh,3.5rem)] [&_[role=option]]:leading-tight',
                'motion-safe:[&_[data-active]]:[text-shadow:0_0_calc(10px+var(--vocal-glow,0)*26px)_rgba(255,255,255,0.65)]',
              )}
            >
              <LyricsPane lyrics={lyrics} status={resolvedLyricsStatus} onRetry={onRetryLyrics} onSeek={onSeek} />
            </div>
          )}
        </div>
      ) : (
        <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center px-[6vw] pb-[clamp(9rem,21vh,14rem)] pt-[7vh]">
          {lyricsVisible && (
            <div
              data-slot="visualizer-lyrics"
              className={cn(
                'h-[min(72vh,100%)] w-full max-w-3xl min-h-0 rounded-2xl bg-black/35 px-6 backdrop-blur-[3px]',
                '[&_[role=option]]:max-w-none [&_[role=option]]:text-center [&_[role=option]]:text-[clamp(1.75rem,4vh,3.25rem)] [&_[role=option]]:leading-tight',
                '[&_[role=option]]:drop-shadow-[0_2px_12px_rgb(0_0_0/0.9)]',
              )}
            >
              <LyricsPane lyrics={lyrics} status={resolvedLyricsStatus} onRetry={onRetryLyrics} onSeek={onSeek} />
            </div>
          )}
        </div>
      )}

      {/* Auto-hiding floating mode switcher + transport controls */}
      <div
        data-lean-back-controls=""
        className={cn(
          'absolute inset-x-0 bottom-0 z-20 px-[6vw] pb-[max(3.5vh,env(safe-area-inset-bottom))] pt-20 transition-[opacity,translate] duration-500 ease-out',
          'bg-linear-to-t from-black/90 via-black/65 to-transparent',
          !controlsVisible && 'pointer-events-none translate-y-3 opacity-0',
        )}
      >
        {/* Track badge (for non-Cover Stage modes) + Mode Switcher Bar */}
        <div className="mx-auto mb-4 flex max-w-5xl flex-wrap items-center justify-between gap-3">
          {!isCoverStage && track ? (
            <div className="flex min-w-0 items-center gap-3">
              <Cover artwork={artwork} size={96} crossfade className="size-10 shrink-0 rounded-md ring-1 ring-white/15" />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-white">{track.title}</p>
                <p className="truncate text-xs text-white/70">{track.artistCredit}</p>
              </div>
            </div>
          ) : <div className="hidden sm:block" />}

          <div className="flex flex-wrap items-center gap-2">
            {hud.source === 'telemetry' && (
              <span
                data-slot="visualizer-live-sync"
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-200 backdrop-blur-md"
              >
                <Radio aria-hidden className="size-3 animate-pulse text-emerald-300" />
                Live sync
              </span>
            )}

            <div
              role="radiogroup"
              aria-label="Visualizer mode"
              data-own-keys=""
              className="flex items-center gap-0.5 rounded-full border border-white/15 bg-black/55 p-1 backdrop-blur-md"
            >
              {VISUALIZER_MODES.map(mode => {
                const selected = settings.mode === mode.id
                return (
                  <button
                    key={mode.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    title={mode.name}
                    onClick={() => setVisualizerSettings({ mode: mode.id })}
                    className={cn(
                      'rounded-full px-3 py-1 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white',
                      selected
                        ? 'bg-white text-black shadow-xs'
                        : 'text-white/75 hover:bg-white/10 hover:text-white',
                    )}
                  >
                    {mode.shortName}
                  </button>
                )
              })}
            </div>

            <IconButton
              label={settings.showLyrics ? 'Hide lyrics' : 'Show lyrics'}
              size="sm"
              pressed={settings.showLyrics}
              onClick={() => setVisualizerSettings({ showLyrics: !settings.showLyrics })}
              className="size-9 rounded-full border border-white/15 bg-black/55 text-white backdrop-blur-md hover:bg-white/15"
            >
              <MessageSquareQuote />
            </IconButton>
          </div>
        </div>

        {controls}
      </div>
    </div>
  )
}

function StudioScopeHud({
  signal,
  sonic,
  eqActive,
  metrics,
  onInfo,
}: {
  signal: SignalPath | null
  sonic: TrackSonic | null
  eqActive: boolean
  metrics: HudMetrics
  onInfo?: () => void
}) {
  const format = streamFormat(signal)
  const sampleRate = signal?.delivery.sampleRate ?? (!signal?.delivery.transcoded ? signal?.source?.sampleRate : null) ?? null
  const bitDepth = signal?.delivery.bitDepth ?? (!signal?.delivery.transcoded ? signal?.source?.bitDepth : null) ?? null
  const norm = signal?.normalization
  const normLabel = norm
    ? norm.applied && norm.gainDb !== null
      ? `NORM ${formatGain(norm.gainDb)}`
      : norm.mode === 'off' ? 'NORM OFF' : 'NORM 0.0 dB'
    : null

  const bpmLabel = sonic?.bpm ? `${Math.round(sonic.bpm)} BPM` : null
  const keyLabel = sonic?.camelot
    ? (sonic.key ? `${sonic.camelot} · ${sonic.key}` : sonic.camelot)
    : sonic?.key ?? null

  const sourceLabel = metrics.source === 'telemetry'
    ? 'LIVE SYNC'
    : metrics.source === 'synthetic'
      ? 'BEAT GRID'
      : metrics.stereoWidth > 0.04 ? 'STEREO' : 'MONO'

  const pathParts = [
    format?.label ?? null,
    sampleRate ? formatSampleRate(sampleRate) : null,
    bitDepth ? `${bitDepth}-bit` : null,
  ].filter(Boolean)

  return (
    <div
      data-slot="studio-scope-hud"
      aria-label="Audio signal telemetry"
      className="pointer-events-auto absolute left-5 top-5 z-20 flex max-w-[calc(100%-2.5rem)] flex-wrap items-center gap-2 font-mono text-[11px] tracking-wider text-white/90"
    >
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/15 bg-black/60 px-3 py-1.5 backdrop-blur-md">
        {pathParts.length > 0 && (
          onInfo ? (
            <button
              type="button"
              onClick={onInfo}
              className="font-semibold text-white outline-none hover:underline focus-visible:ring-2 focus-visible:ring-white"
            >
              {pathParts.join(' · ')}
            </button>
          ) : (
            <span className="font-semibold text-white">{pathParts.join(' · ')}</span>
          )
        )}
        {normLabel && (
          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/80">{normLabel}</span>
        )}
        {eqActive && (
          <span className="rounded bg-emerald-400/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-200">EQ ON</span>
        )}
        {bpmLabel && (
          <span className="text-white/80 tabular-nums">{bpmLabel}</span>
        )}
        {keyLabel && (
          <span className="text-white/75">{keyLabel}</span>
        )}
      </div>

      {/* Compact stereo L/R meter + source indicator */}
      <div className="flex items-center gap-2.5 rounded-lg border border-white/15 bg-black/60 px-2.5 py-1.5 backdrop-blur-md">
        <div className="flex flex-col gap-1" aria-hidden="true">
          <div className="flex items-center gap-1.5">
            <span className="w-2 text-[9px] text-white/60">L</span>
            <div className="h-1.5 w-14 overflow-hidden rounded-full bg-white/15">
              <div
                className="h-full origin-left rounded-full bg-emerald-300 transition-transform duration-75"
                style={{ transform: `scaleX(${Math.min(1, Math.max(0.02, metrics.rmsL))})` }}
              />
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 text-[9px] text-white/60">R</span>
            <div className="h-1.5 w-14 overflow-hidden rounded-full bg-white/15">
              <div
                className="h-full origin-left rounded-full bg-cyan-300 transition-transform duration-75"
                style={{ transform: `scaleX(${Math.min(1, Math.max(0.02, metrics.rmsR))})` }}
              />
            </div>
          </div>
        </div>
        <span className="text-[10px] font-semibold text-white/75">{sourceLabel}</span>
      </div>
    </div>
  )
}
