import { formatSampleRate, streamFormat, visualizerArtwork } from '@squirmy/client-core'
import { subscribeVisualizer } from '@squirmy/client-core/socket'
import { queryKeys } from '@squirmy/contracts/runtime'
import { useQuery } from '@tanstack/react-query'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useUserSettings } from '@/api/queries'
import { ServicesContext } from '@/api/services'
import { CurrentUserContext } from '@/auth/session'
import type { GuestPlayer } from '@/jam/RemoteView'
import { useArtUrl } from '@/lib/artwork'
import { outputEqualizer, readOutputKey, useAudioSettings } from '@/player/audio-settings'
import { useEngine, useOutputDevice } from '@/player/engine/engine-context'
import { EQ_PRESETS } from '@/player/engine/equalizer'
import { attachScopeMeter } from '@/player/engine/scope-meter'
import { PlaybackVisibilityContext, PlayerContext, playingElsewhere, PositionContext } from '@/player/player-context'
import { AudioFrame, VisualizerTap } from '@/player/visualizer-audio'
import { useRealtime } from '@/realtime/realtime-context'
import type { createRenderer } from './gpu'

type Props = { mode: number; dim?: number; guest?: GuestPlayer; className?: string }
type Renderer = ReturnType<typeof createRenderer>

function EqualizerLabel({ userId }: { userId: string }) {
  const settings = useAudioSettings()
  const key = readOutputKey(userId, useOutputDevice())
  const { profile, equalizer, choice } = outputEqualizer(settings, key, useUserSettings().data?.equalizerProfiles)
  const name = !choice.draft && profile ? profile.name : EQ_PRESETS.find(p => p.id === equalizer.preset)?.label ?? 'Custom'
  return <> · EQ {name}</>
}

export function Visualizer({ mode, dim = 0, guest, className = 'pointer-events-none absolute inset-0 size-full' }: Props) {
  const player = useContext(PlayerContext)
  const clock = useContext(PositionContext)
  const visible = useContext(PlaybackVisibilityContext)
  const services = useContext(ServicesContext)
  const user = useContext(CurrentUserContext)
  const engine = useEngine()
  const { socket } = useRealtime()
  const state = guest?.state ?? player?.state
  const track = state?.current?.track
  const artwork = track?.album?.artwork
  const signal = guest ? null : player?.state.signal
  const format = signal?.delivery
  const remote = !!guest || !!player && playingElsewhere(player.state)
  const guestSource = guest?.subscribeVisualizer
  const artUrl = useArtUrl()
  const cover = mode === 5 && artwork ? artUrl(artwork, 1200) : ''
  const { palette } = useMemo(() => visualizerArtwork(artwork), [artwork])
  const { data: sonic } = useQuery({
    queryKey: [...queryKeys.track(track?.id ?? ''), 'sonic'],
    queryFn: () => services!.api.catalog.sonic(track!.id),
    enabled: !!track && !!services && !guest && !player?.state.singleDevice,
    retry: false,
    staleTime: 60_000,
  })
  const timing = guest?.timing ?? signal?.timing
  const canvas = useRef<HTMLCanvasElement>(null)
  const level = useRef<HTMLSpanElement>(null)
  const [renderer, setRenderer] = useState<Renderer | null>(null)
  const [active, setActive] = useState(false)
  const [moving, setMoving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [size, setSize] = useState([0, 0, 0])
  const playing = !!state?.playing && !state.waiting && !player?.state.blocked && moving

  useEffect(() => {
    const el = canvas.current!
    const doc = el.ownerDocument
    const win = doc.defaultView!
    const reduce = win.matchMedia('(prefers-reduced-motion: reduce)')
    let onScreen = true
    const update = () => {
      setMoving(!reduce.matches)
      setActive(visible && !doc.hidden && onScreen)
      // Cap fill rate on Retina and 4K displays.
      const scale = Math.min(win.devicePixelRatio, 1920 / Math.max(1, el.clientWidth, el.clientHeight))
      setSize([Math.round(el.clientWidth * scale), Math.round(el.clientHeight * scale), el.clientWidth])
    }
    const resize = new ResizeObserver(update)
    const view = new IntersectionObserver(([entry]) => {
      onScreen = entry.isIntersecting
      update()
    })
    resize.observe(el)
    view.observe(el)
    reduce.addEventListener('change', update)
    doc.addEventListener('visibilitychange', update)
    update()
    return () => {
      resize.disconnect()
      view.disconnect()
      reduce.removeEventListener('change', update)
      doc.removeEventListener('visibilitychange', update)
    }
  }, [visible])

  useEffect(() => {
    const el = canvas.current!
    let current: Renderer | null = null
    let stopped = false
    function setup() {
      void import('./gpu').then(({ createRenderer }) => {
        if (stopped) return
        current = createRenderer(el)
        setRenderer(current)
        setFailed(false)
      }).catch(() => { if (!stopped) setFailed(true) })
    }
    function lost(event: Event) {
      event.preventDefault()
      current = null
      setRenderer(null)
      setFailed(true)
    }
    el.addEventListener('webglcontextlost', lost)
    el.addEventListener('webglcontextrestored', setup)
    setup()
    return () => {
      stopped = true
      current?.dispose()
      el.removeEventListener('webglcontextlost', lost)
      el.removeEventListener('webglcontextrestored', setup)
    }
  }, [])

  const [artVersion, setArtVersion] = useState(0)
  useEffect(() => {
    if (!renderer) return
    renderer.artwork(null)
    if (!cover) return
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.referrerPolicy = 'no-referrer'
    image.onload = () => {
      try {
        renderer.artwork(image)
        setArtVersion(v => v + 1)
      } catch { /* A non-CORS cover still has an Aura and a palette. */ }
    }
    image.src = cover
    return () => { image.onload = null }
  }, [cover, renderer])

  const [width, height, cssWidth] = size
  const enabled = active && !!renderer && !failed && width > 0 && height > 0
  const [frame] = useState(() => new AudioFrame())
  useEffect(() => {
    if (!enabled || !remote || !playing) return
    const listener = frame.remote.bind(frame)
    const unsubscribe = guestSource ? guestSource(listener) : socket && subscribeVisualizer(socket, listener)
    return () => {
      unsubscribe?.()
      frame.remote(null)
    }
  }, [enabled, remote, playing, frame, guestSource, socket])

  const meter = useRef(new Float32Array(4))
  const tap = useRef<VisualizerTap | null>(null)
  useEffect(() => {
    if (!enabled || !playing || remote || !engine) return
    let stopMeter: (() => void) | undefined
    const release = () => {
      stopMeter?.()
      tap.current?.dispose()
      tap.current = null
      meter.current.fill(0)
      if (level.current) level.current.textContent = ''
    }
    const connect = () => {
      const node = engine.analyser?.()
      if (node === tap.current?.node) return
      release()
      if (!node) return
      tap.current = new VisualizerTap(node)
      if (mode === 2) {
        stopMeter = attachScopeMeter(node, (lufs, peak) => {
          meter.current.set([lufs, peak, 1])
          if (level.current) level.current.textContent = lufs.toFixed(1) + ' LUFS · ' + peak.toFixed(1) + ' dBTP'
        })
      }
    }
    connect()
    const unsubscribe = engine.subscribe(connect)
    return () => { unsubscribe(); release() }
  }, [engine, enabled, playing, mode, remote])

  useEffect(() => {
    if (!renderer || !enabled) return
    const win = canvas.current!.ownerDocument.defaultView!
    const song = { timing, sonic, palette, remote }
    let previous = 0, id = 0
    const draw = (now: number) => {
      const dt = previous ? Math.min(.1, (now - previous) / 1000) : 1 / 60
      previous = now
      try {
        renderer.resize(width, height)
        renderer.draw(mode, dim, dt, clock.get(), song, tap.current?.read(dt) ?? frame, meter.current)
        if (playing) id = win.requestAnimationFrame(draw)
      } catch {
        setFailed(true)
      }
    }
    const unsubscribe = playing ? clock.subscribe(() => {}) : undefined
    id = win.requestAnimationFrame(draw)
    return () => {
      win.cancelAnimationFrame(id)
      unsubscribe?.()
    }
  }, [renderer, enabled, playing, timing, sonic, palette, remote, clock, mode, dim, width, height, frame, artVersion])

  return (
    <div aria-hidden className={className} style={{ background: 'radial-gradient(ellipse at 50% 40%, ' + (artwork?.color || '#513674') + ', #080810)' }}>
      <canvas ref={canvas} data-visualizer={mode} className="block size-full" style={{ opacity: failed ? 0 : 1 }} />
      {failed && <span className="absolute inset-x-0 top-1/3 text-center text-sm text-white">Visualizer unavailable · WebGL 2 required</span>}
      {mode === 2 && cssWidth >= 550 && !failed && dim === 0 && (
        <div className="absolute inset-x-0 bottom-[2%] flex justify-center gap-6 truncate font-mono text-xs text-white/70">
          <span>{remote && 'Remote · Stereo balance and spectrum'}{remote && format && ' · '}{[streamFormat(signal)?.label, format?.sampleRate && formatSampleRate(format.sampleRate), format?.bitDepth && format.bitDepth + ' bit'].filter(Boolean).join(' · ')}
            {!remote && user && <EqualizerLabel userId={user.id} />}
          </span>
          <span ref={level} />
        </div>
      )}
    </div>
  )
}
