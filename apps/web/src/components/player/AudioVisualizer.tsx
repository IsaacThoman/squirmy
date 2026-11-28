import { AudioWaveform } from 'lucide-react'
import { useEffect, useRef, type CSSProperties } from 'react'
import { IconButton } from '@/components/ui/icon-button'
import { useAppearance } from '@/lib/appearance'
import { useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { setAudioSettings, useAudioSettings } from '@/player/audio-settings'
import { useEngine } from '@/player/engine/engine-context'
import type { AnalyserTap } from '@/player/engine/output'

const BAR_COUNT = 36
const WAVE_SEGMENTS = 96
const CAP_DENSITY = 2

/** Local audio only. The canvas is decorative, and stays static while paused or with reduced motion. */
export function AudioVisualizer({
  mode, tint, playing, className,
}: { mode: 'spectrum' | 'wave'; tint?: string | null; playing: boolean; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const engine = useEngine()
  const { resolved, theme } = useAppearance()
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  useEffect(() => {
    const canvas = ref.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    let width = 0
    let height = 0
    let frame = 0
    let tap: AnalyserTap | undefined
    const samples = new Uint8Array(256)
    let color: string
    let gradient: CanvasGradient
    const draw = () => {
      ctx.clearRect(0, 0, width, height)
      if (mode === 'spectrum') {
        tap?.node.getByteFrequencyData(samples)
        const step = width / BAR_COUNT
        ctx.fillStyle = gradient
        for (let bar = 0; bar < BAR_COUNT; bar++) {
          // More room for lows and mids, where most of the music's energy is.
          const bin = Math.round(2 ** (bar / (BAR_COUNT - 1) * 6.8) - 1)
          const level = tap ? (samples[bin] ?? 0) / 255 : 0
          const barHeight = 3 + Math.sqrt(level) * Math.max(0, height - 7)
          ctx.beginPath()
          ctx.roundRect(bar * step + 1, height - barHeight - 2, Math.max(1, step - 3), barHeight, 2)
          ctx.fill()
        }
      } else {
        if (tap) tap.node.getByteTimeDomainData(samples)
        else samples.fill(128)
        // A quiet recording still has a readable contour. The floor keeps silence and tiny
        // quantization changes from sending a full-height wave across the screen.
        let peak = 8
        for (const sample of samples) peak = Math.max(peak, Math.abs(sample - 128))
        ctx.strokeStyle = color
        ctx.lineWidth = 2
        for (const [offset, amplitude, alpha] of [[-0.08, 0.23, 0.35], [0, 0.36, 0.8], [0.08, -0.24, 0.48]] as const) {
          ctx.globalAlpha = alpha
          ctx.beginPath()
          for (let point = 0; point <= WAVE_SEGMENTS; point++) {
            const t = point / WAVE_SEGMENTS
            const value = (samples[Math.round(t * (samples.length - 1))]! - 128) / peak
            const y = height * (0.5 + offset + value * amplitude * Math.sin(Math.PI * t))
            if (point === 0) ctx.moveTo(0, y)
            else ctx.lineTo(t * width, y)
          }
          ctx.stroke()
        }
        ctx.globalAlpha = 1
      }
    }
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, CAP_DENSITY)
      width = canvas.clientWidth
      height = canvas.clientHeight
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      color = getComputedStyle(canvas).color
      gradient = ctx.createLinearGradient(0, height, 0, 0)
      gradient.addColorStop(0, color)
      gradient.addColorStop(1, 'transparent')
      draw()
    }
    const tick = () => {
      draw()
      frame = requestAnimationFrame(tick)
    }
    const stop = () => {
      cancelAnimationFrame(frame)
      frame = 0
      tap?.release()
      tap = undefined
    }
    const sync = () => {
      if (reducedMotion || !playing || document.hidden) {
        stop()
        draw()
      } else if (!tap) {
        tap = engine?.tapAnalyser?.()
        if (tap) frame = requestAnimationFrame(tick)
      }
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resize()
    sync()
    const unsubscribe = playing && !reducedMotion ? engine?.subscribe(sync) : undefined
    document.addEventListener('visibilitychange', sync)
    return () => {
      unsubscribe?.()
      observer.disconnect()
      document.removeEventListener('visibilitychange', sync)
      stop()
    }
  }, [engine, mode, playing, reducedMotion, tint, resolved, theme])

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className={cn('pointer-events-none block w-full text-primary', className)}
      style={tint ? { color: `color-mix(in oklab, var(--primary) 58%, ${tint})` } as CSSProperties : undefined}
    />
  )
}

export function VisualizerToggle({ className }: { className?: string }) {
  const { visualizer } = useAudioSettings()
  return (
    <IconButton
      label="Audio visualizer"
      pressed={visualizer}
      className={className}
      onClick={() => setAudioSettings({ visualizer: !visualizer })}
    >
      <AudioWaveform />
    </IconButton>
  )
}
