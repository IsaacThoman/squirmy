import { visualizerPalette } from '@squirmy/client-core'
import { subscribeVisualizer } from '@squirmy/client-core/socket'
import { queryKeys } from '@squirmy/contracts/runtime'
import { useQuery } from '@tanstack/react-query'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ServicesContext } from '@/api/services'
import type { GuestPlayer } from '@/jam/RemoteView'
import { useEngine } from '@/player/engine/engine-context'
import { PlaybackVisibilityContext, PlayerContext, playingElsewhere, PositionContext } from '@/player/player-context'
import { AudioFrame, VisualizerTap } from '@/player/visualizer-audio'
import { useRealtime } from '@/realtime/realtime-context'
import type { createRenderer } from './gpu'

type Props = { scene: number; dim?: number; guest?: GuestPlayer }
type Renderer = ReturnType<typeof createRenderer>

export function Visualizer({ scene, dim = 0, guest }: Props) {
  const player = useContext(PlayerContext)
  const clock = useContext(PositionContext)
  const visible = useContext(PlaybackVisibilityContext)
  const services = useContext(ServicesContext)
  const engine = useEngine()
  const { socket } = useRealtime()
  const state = guest?.state ?? player?.state
  const track = state?.current?.track
  const artwork = track?.album?.artwork
  const signal = guest ? null : player?.state.signal
  const remote = !!guest || !!player && playingElsewhere(player.state)
  const guestSource = guest?.subscribeVisualizer
  const palette = useMemo(() => visualizerPalette(artwork), [artwork])
  const { data: sonic } = useQuery({
    queryKey: [...queryKeys.track(track?.id ?? ''), 'sonic'],
    queryFn: () => services!.api.catalog.sonic(track!.id),
    enabled: !!track && !!services && !guest && !player?.state.singleDevice,
    retry: false,
    staleTime: 60_000,
  })
  const timing = guest?.timing ?? signal?.timing
  const canvas = useRef<HTMLCanvasElement>(null)
  const [renderer, setRenderer] = useState<Renderer | null>(null)
  const [active, setActive] = useState(false)
  const [moving, setMoving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [size, setSize] = useState([0, 0])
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
      setSize([Math.round(el.clientWidth * scale), Math.round(el.clientHeight * scale)])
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

  const [width, height] = size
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

  const tap = useRef<VisualizerTap | null>(null)
  useEffect(() => {
    if (!enabled || !playing || remote || !engine) return
    const connect = () => {
      const node = engine.analyser?.()
      if (node !== tap.current?.node) tap.current = node ? new VisualizerTap(node) : null
    }
    connect()
    const unsubscribe = engine.subscribe(connect)
    return () => { unsubscribe(); tap.current = null }
  }, [engine, enabled, playing, remote])

  useEffect(() => {
    if (!renderer || !enabled) return
    const win = canvas.current!.ownerDocument.defaultView!
    const song = { timing, sonic, palette }
    let previous = 0, id = 0
    const draw = (now: number) => {
      const dt = previous ? Math.min(.1, (now - previous) / 1000) : 1 / 60
      previous = now
      try {
        renderer.resize(width, height)
        renderer.draw(scene, dim, clock.get(), song, tap.current?.read(dt) ?? frame)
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
  }, [renderer, enabled, playing, timing, sonic, palette, clock, scene, dim, width, height, frame])

  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 size-full" style={{ background: 'radial-gradient(ellipse at 50% 40%, ' + (artwork?.color || '#513674') + ', #080810)' }}>
      <canvas ref={canvas} data-visualizer={scene} className="block size-full" style={{ opacity: failed ? 0 : 1 }} />
      {failed && <span className="absolute inset-x-0 top-1/3 text-center text-sm text-white">Visualizer unavailable · WebGL 2 required</span>}
    </div>
  )
}
