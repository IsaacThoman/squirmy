import type { Artwork, PlaybackTiming, TrackSonic } from '@squirmy/contracts'
import {
  AudioFeatureExtractor,
  computeBeatState,
  createVisualizerFrame,
  defaultVisualizerPalette,
  extractVisualizerPalette,
  getVisualizerMode,
  synthesizeVisualizerFrame,
  TelemetryJitterBuffer,
  type RgbColor,
  type VisualizerModeId,
  type VisualizerPalette,
} from '@squirmy/visualizers'
import { createVisualizerRenderer, type Canvas2DVisualizerRenderer, type WebGL2VisualizerRenderer } from '@squirmy/visualizers/webgl2'
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { thumbHashToRGBA } from 'thumbhash'
import { useArtUrl } from '@/lib/artwork'
import { cn } from '@/lib/utils'
import { useEngine } from '@/player/engine/engine-context'
import type { StereoAnalysers } from '@/player/engine/output'
import { PlaybackVisibilityContext, PositionContext } from '@/player/player-context'
import { beatInputFromSonic } from '@/player/use-track-sonic'
import type { VisualizerQuality } from '@/player/visualizer-settings'
import { useVisualizerTelemetry, type VisualizerTelemetrySource } from '@/player/visualizer-telemetry'

export type VisualizerAudioSource = 'local' | 'telemetry' | 'synthetic'

export type VisualizerLiveMetrics = {
  readonly vocal: number
  readonly rmsL: number
  readonly rmsR: number
  readonly stereoWidth: number
  readonly source: VisualizerAudioSource
}

export type VisualizerCanvasProps = {
  mode: VisualizerModeId
  artwork: Artwork | null
  playing: boolean
  /** True when audio plays on this device so local Web Audio analysers can drive the shaders directly. */
  localAudio?: boolean
  sonic?: TrackSonic | null
  timing?: PlaybackTiming | null
  /** Smoothly animates shader `overlayDim` so overlaid lyrics or controls keep >= 8:1 contrast. */
  dimOverlay?: boolean
  /** Subtle ambient fluid backdrop mode behind Now Playing. */
  ambient?: boolean
  /** Light appearance flag forwarded to the shaders. */
  lightMode?: boolean
  quality?: VisualizerQuality
  visible?: boolean
  /** Overrides `VisualizerTelemetryContext` (e.g. Listen Together guest `/jam-visualizer` socket). */
  telemetry?: VisualizerTelemetrySource | null
  /** Called at rAF cadence with live audio metrics (must not trigger React re-renders per frame). */
  onMetrics?: (metrics: VisualizerLiveMetrics) => void
  className?: string
}

type CoverSource = HTMLImageElement | { rgba: Uint8Array; width: number; height: number } | null
type VisualizerRenderer = WebGL2VisualizerRenderer | Canvas2DVisualizerRenderer

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'
const PAUSED_MIN_FRAME_MS = 50 // ~20 fps gentle breathing while paused

function decodeThumbHash(hash: string | null | undefined): { rgba: Uint8Array; width: number; height: number } | null {
  if (!hash) return null
  try {
    const bytes = Uint8Array.from(atob(hash), char => char.charCodeAt(0))
    const { w, h, rgba } = thumbHashToRGBA(bytes)
    return { rgba, width: w, height: h }
  } catch {
    return null
  }
}

function qualityConfig(quality: VisualizerQuality): { maxDpr: number; minFrameMs: number; shaderQuality: number } {
  switch (quality) {
    case 'low':
      return { maxDpr: 1, minFrameMs: 1000 / 30, shaderQuality: 0.5 }
    case 'high':
      return { maxDpr: 2, minFrameMs: 0, shaderQuality: 1 }
    default:
      return { maxDpr: 1.5, minFrameMs: 1000 / 60, shaderQuality: 0.8 }
  }
}

function clonePalette(p: VisualizerPalette): {
  ground: [number, number, number]
  primary: [number, number, number]
  secondary: [number, number, number]
  accent: [number, number, number]
} {
  return {
    ground: [p.ground[0], p.ground[1], p.ground[2]],
    primary: [p.primary[0], p.primary[1], p.primary[2]],
    secondary: [p.secondary[0], p.secondary[1], p.secondary[2]],
    accent: [p.accent[0], p.accent[1], p.accent[2]],
  }
}

function lerpRgb(current: [number, number, number], target: RgbColor, t: number): void {
  current[0] += (target[0] - current[0]) * t
  current[1] += (target[1] - current[1]) * t
  current[2] += (target[2] - current[2]) * t
}

function uploadCoverSafely(renderer: VisualizerRenderer | null, source: CoverSource): void {
  if (!renderer) return
  try {
    renderer.setCoverImage(source)
  } catch {
    // Ignore cross-origin taint errors and keep the decoded ThumbHash texture.
  }
}

/**
 * Lazy-loaded WebGL2 (with Canvas2D fallback) GPU visualizer canvas.
 * Drives all 6 shader modes from local Web Audio FFT + lazy stereo analysers, remote/guest live
 * 48-byte telemetry via `TelemetryJitterBuffer`, or TrackSonic beat-grid synthesis.
 */
export function VisualizerCanvas({
  mode,
  artwork,
  playing,
  localAudio = true,
  sonic = null,
  timing = null,
  dimOverlay = false,
  ambient = false,
  lightMode = false,
  quality = 'auto',
  visible = true,
  telemetry: givenTelemetry,
  onMetrics,
  className,
}: VisualizerCanvasProps) {
  const engine = useEngine()
  const positionClock = useContext(PositionContext)
  const contextVisible = useContext(PlaybackVisibilityContext)
  const contextTelemetry = useVisualizerTelemetry()
  const telemetrySource = givenTelemetry !== undefined ? givenTelemetry : contextTelemetry
  const artUrl = useArtUrl()

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rendererRef = useRef<VisualizerRenderer | null>(null)
  const contextLostRef = useRef(false)
  const coverSourceRef = useRef<CoverSource>(null)
  const stereoRef = useRef<StereoAnalysers | null>(null)
  const sizeRef = useRef({ width: 320, height: 180 })

  const [docHidden, setDocHidden] = useState(false)
  const [inView, setInView] = useState(true)
  const [reducedMotion, setReducedMotion] = useState(false)
  const [sizeEpoch, setSizeEpoch] = useState(0)

  const decodedHash = useMemo(() => decodeThumbHash(artwork?.thumbhash), [artwork?.thumbhash])
  const targetPalette = useMemo(
    () => (artwork ? extractVisualizerPalette(decodedHash?.rgba ?? null, artwork.color) : defaultVisualizerPalette()),
    [artwork, decodedHash],
  )
  const beatInput = useMemo(() => beatInputFromSonic(sonic, timing), [sonic, timing])
  const modeInfo = getVisualizerMode(mode)

  // Keep latest render parameters in refs so the rAF loop runs smoothly without restarts on prop tweaks.
  const paramsRef = useRef({
    mode,
    playing,
    localAudio,
    dimOverlay,
    ambient,
    lightMode,
    quality,
    reducedMotion,
    beatInput,
    targetPalette,
    telemetrySource,
    usesStereo: modeInfo.usesStereo,
    onMetrics,
  })
  useLayoutEffect(() => {
    paramsRef.current = {
      mode,
      playing,
      localAudio,
      dimOverlay,
      ambient,
      lightMode,
      quality,
      reducedMotion,
      beatInput,
      targetPalette,
      telemetrySource,
      usesStereo: modeInfo.usesStereo,
      onMetrics,
    }
  })

  // Reusable DSP / animation state (zero per-frame allocations).
  const dspRef = useRef({
    extractor: new AudioFeatureExtractor(),
    frame: createVisualizerFrame(),
    jitter: new TelemetryJitterBuffer(),
    freqDb: new Float32Array(0),
    waveL: new Float32Array(0),
    waveR: new Float32Array(0),
    palette: clonePalette(targetPalette),
    overlayDim: dimOverlay ? 1 : 0,
    timeSec: 0,
  })

  // Track ownerDocument visibility, reduced motion, IntersectionObserver, and ResizeObserver (PiP-window safe).
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const doc = canvas.ownerDocument
    const view = doc.defaultView ?? window

    setDocHidden(Boolean(doc.hidden))
    const onVisibility = () => setDocHidden(Boolean(doc.hidden))
    doc.addEventListener('visibilitychange', onVisibility)

    const mq = typeof view.matchMedia === 'function' ? view.matchMedia(REDUCED_MOTION_QUERY) : null
    setReducedMotion(Boolean(mq?.matches))
    const onMotion = () => setReducedMotion(Boolean(mq?.matches))
    mq?.addEventListener?.('change', onMotion)

    let intersection: IntersectionObserver | null = null
    const IO = view.IntersectionObserver ?? (typeof IntersectionObserver !== 'undefined' ? IntersectionObserver : undefined)
    if (IO) {
      intersection = new IO(entries => {
        const latest = entries[entries.length - 1]
        if (latest) setInView(latest.isIntersecting)
      })
      intersection.observe(canvas)
    }

    const measure = () => {
      const w = canvas.clientWidth || sizeRef.current.width
      const h = canvas.clientHeight || sizeRef.current.height
      if (w !== sizeRef.current.width || h !== sizeRef.current.height) {
        sizeRef.current = { width: w, height: h }
        setSizeEpoch(v => v + 1)
      }
    }
    measure()
    const RO = view.ResizeObserver ?? (typeof ResizeObserver !== 'undefined' ? ResizeObserver : undefined)
    const resize = RO ? new RO(measure) : null
    resize?.observe(canvas)

    return () => {
      doc.removeEventListener('visibilitychange', onVisibility)
      mq?.removeEventListener?.('change', onMotion)
      intersection?.disconnect()
      resize?.disconnect()
    }
  }, [])

  // Initialize WebGL2 (or Canvas2D fallback) renderer and handle context loss/restoration.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const initRenderer = () => {
      rendererRef.current?.dispose()
      const created = createVisualizerRenderer(canvas)
      rendererRef.current = created
      if (coverSourceRef.current) uploadCoverSafely(created, coverSourceRef.current)
    }
    initRenderer()

    const onContextLost = (event: Event) => {
      event.preventDefault()
      contextLostRef.current = true
      rendererRef.current?.dispose()
      rendererRef.current = null
    }
    const onContextRestored = () => {
      contextLostRef.current = false
      initRenderer()
    }

    canvas.addEventListener('webglcontextlost', onContextLost)
    canvas.addEventListener('webglcontextrestored', onContextRestored)
    return () => {
      canvas.removeEventListener('webglcontextlost', onContextLost)
      canvas.removeEventListener('webglcontextrestored', onContextRestored)
      rendererRef.current?.dispose()
      rendererRef.current = null
    }
  }, [])

  // Upload ThumbHash immediately for instant frame-0 Cover Stage god-rays, then upgrade to crisp 300px cover art.
  useEffect(() => {
    if (!artwork) {
      coverSourceRef.current = null
      uploadCoverSafely(rendererRef.current, null)
      return
    }
    if (decodedHash) {
      coverSourceRef.current = decodedHash
      uploadCoverSafely(rendererRef.current, decodedHash)
    }
    const url = artUrl(artwork, 300)
    if (!url) return
    let cancelled = false
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.referrerPolicy = 'no-referrer'
    image.decoding = 'async'
    image.onload = () => {
      if (cancelled) return
      coverSourceRef.current = image
      uploadCoverSafely(rendererRef.current, image)
    }
    image.src = url
    return () => {
      cancelled = true
      image.onload = null
    }
  }, [artwork, decodedHash, artUrl])

  const active = visible && contextVisible && !docHidden && inView

  // Lazily attach stereo L/R analysers ONLY while active, playing locally, and using a stereo mode.
  const wantStereo = active && playing && localAudio && modeInfo.usesStereo && !reducedMotion
  useEffect(() => {
    if (!wantStereo || !engine?.acquireStereoAnalysers) {
      stereoRef.current?.release()
      stereoRef.current = null
      return
    }
    stereoRef.current = engine.acquireStereoAnalysers()
    return () => {
      stereoRef.current?.release()
      stereoRef.current = null
    }
  }, [wantStereo, engine])

  // Subscribe to remote / Listen Together telemetry ONLY when active and audio is not playing locally.
  const watchRemote = active && !localAudio && Boolean(telemetrySource)
  useEffect(() => {
    const jitter = dspRef.current.jitter
    if (!watchRemote || !telemetrySource) {
      jitter.clear()
      return
    }
    const unsubscribe = telemetrySource.watchVisualizer(raw => {
      jitter.push(raw)
    })
    return () => {
      unsubscribe()
      jitter.clear()
    }
  }, [watchRemote, telemetrySource])

  // Main render loop (runs on ownerDocument.defaultView rAF; renders a single crisp frame under reduced motion).
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !active) return
    const view = canvas.ownerDocument.defaultView ?? window

    const renderStep = (dtSec: number) => {
      if (contextLostRef.current) return
      const renderer = rendererRef.current
      if (!renderer) return

      const p = paramsRef.current
      const dsp = dspRef.current
      const dt = Math.min(Math.max(dtSec, 1 / 240), 0.1)
      dsp.timeSec += p.playing && !p.reducedMotion ? dt : dt * 0.25

      const beat = computeBeatState(positionClock.get(), p.beatInput)
      let source: VisualizerAudioSource = 'synthetic'

      // 1. Local playing audio via Web Audio AnalyserNode (+ lazy stereo analysers when needed)
      const analyser = p.localAudio && p.playing && engine?.getStatus().state === 'playing'
        ? engine.analyser?.() ?? null
        : null
      if (analyser) {
        if (p.usesStereo && !p.reducedMotion && !stereoRef.current && engine?.acquireStereoAnalysers) {
          stereoRef.current = engine.acquireStereoAnalysers()
        }
        if (dsp.freqDb.length !== analyser.frequencyBinCount) {
          dsp.freqDb = new Float32Array(analyser.frequencyBinCount)
        }
        analyser.getFloatFrequencyData(dsp.freqDb)

        let leftBuf: Float32Array | null = null
        let rightBuf: Float32Array | null = null
        const stereo = p.usesStereo ? stereoRef.current : null
        if (stereo) {
          if (dsp.waveL.length !== stereo.left.fftSize) dsp.waveL = new Float32Array(stereo.left.fftSize)
          if (dsp.waveR.length !== stereo.right.fftSize) dsp.waveR = new Float32Array(stereo.right.fftSize)
          stereo.left.getFloatTimeDomainData(dsp.waveL)
          stereo.right.getFloatTimeDomainData(dsp.waveR)
          leftBuf = dsp.waveL
          rightBuf = dsp.waveR
        } else {
          if (dsp.waveL.length !== analyser.fftSize) dsp.waveL = new Float32Array(analyser.fftSize)
          analyser.getFloatTimeDomainData(dsp.waveL)
          leftBuf = dsp.waveL
        }

        dsp.extractor.updateFromDb(dsp.freqDb, analyser.context.sampleRate, leftBuf, rightBuf, dt, dsp.frame)
        source = 'local'
      } else if (!p.localAudio && p.telemetrySource && dsp.jitter.sample(p.telemetrySource.serverNow(), dt, dsp.frame)) {
        // 2. Remote / Listen Together live telemetry
        source = 'telemetry'
      } else {
        // 3. Zero-bandwidth TrackSonic beat-grid fallback (Dolby Atmos / paused / remote without telemetry)
        synthesizeVisualizerFrame(dsp.frame, dsp.timeSec, beat, p.playing && !p.reducedMotion, dt)
        source = 'synthetic'
      }

      // Smoothly animate overlayDim and palette transitions
      const dimTarget = p.dimOverlay ? 1 : 0
      const dimAlpha = p.reducedMotion ? 1 : 1 - Math.exp(-dt * 7)
      dsp.overlayDim += (dimTarget - dsp.overlayDim) * dimAlpha

      const palAlpha = p.reducedMotion ? 1 : 1 - Math.exp(-dt * 4)
      lerpRgb(dsp.palette.ground, p.targetPalette.ground, palAlpha)
      lerpRgb(dsp.palette.primary, p.targetPalette.primary, palAlpha)
      lerpRgb(dsp.palette.secondary, p.targetPalette.secondary, palAlpha)
      lerpRgb(dsp.palette.accent, p.targetPalette.accent, palAlpha)

      const q = qualityConfig(p.quality)
      const dpr = Math.min(view.devicePixelRatio || 1, q.maxDpr)
      const renderW = Math.max(1, Math.round(sizeRef.current.width * dpr))
      const renderH = Math.max(1, Math.round(sizeRef.current.height * dpr))

      renderer.render(renderW, renderH, dpr, {
        mode: p.mode,
        timeSec: dsp.timeSec,
        dtSec: dt,
        playing: p.playing,
        reducedMotion: p.reducedMotion,
        overlayDim: dsp.overlayDim,
        ambient: p.ambient,
        lightMode: p.lightMode,
        quality: q.shaderQuality,
        frame: dsp.frame,
        beat,
        palette: dsp.palette,
      })

      p.onMetrics?.({
        vocal: dsp.frame.vocal,
        rmsL: dsp.frame.rmsL,
        rmsR: dsp.frame.rmsR,
        stereoWidth: dsp.frame.stereoWidth,
        source,
      })
    }

    if (reducedMotion) {
      renderStep(1 / 60)
      return
    }

    let rafId = 0
    let lastDrawMs: number | null = null
    const tick = (nowMs: number) => {
      rafId = view.requestAnimationFrame(tick)
      const p = paramsRef.current
      const q = qualityConfig(p.quality)
      const minFrameMs = p.playing ? q.minFrameMs : Math.max(q.minFrameMs, PAUSED_MIN_FRAME_MS)
      if (lastDrawMs !== null && minFrameMs > 0 && nowMs - lastDrawMs < minFrameMs * 0.92) {
        return
      }
      const dtSec = lastDrawMs === null ? 1 / 60 : (nowMs - lastDrawMs) / 1000
      lastDrawMs = nowMs
      renderStep(dtSec)
    }

    rafId = view.requestAnimationFrame(tick)
    return () => view.cancelAnimationFrame(rafId)
  }, [active, reducedMotion, mode, playing, localAudio, dimOverlay, ambient, lightMode, quality, targetPalette, beatInput, engine, positionClock, sizeEpoch])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-slot="visualizer-canvas"
      data-mode={mode}
      className={cn('block h-full w-full', className)}
    />
  )
}
