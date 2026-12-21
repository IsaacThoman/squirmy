import {
  createTimelineSample,
  VisualizerClock,
  VisualizerMotion,
  visualizerEnvelopeUrl,
  visualizerPalette,
} from '@squirmy/client-core'
import { subscribeVisualizer, subscribeVisualizerSync } from '@squirmy/client-core/socket'
import { queryKeys } from '@squirmy/contracts/runtime'
import { useQuery } from '@tanstack/react-query'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ServicesContext } from '@/api/services'
import type { GuestPlayer } from '@/jam/RemoteView'
import { useEngine } from '@/player/engine/engine-context'
import { PlaybackVisibilityContext, PlayerContext, playingElsewhere, PositionContext } from '@/player/player-context'
import { AudioFrame, VisualizerTap } from '@/player/visualizer-audio'
import {
  acquireVisualizerEnvelope,
  peekVisualizerEnvelope,
  prefetchVisualizerEnvelope,
  type EnvelopeHandle,
} from '@/player/visualizer-envelope'
import { useRealtime } from '@/realtime/realtime-context'
import { useVisualizerSyncOffset } from '../use-visualizer-preference'
import type { createRenderer } from './gpu'

type Props = { dim?: number; guest?: GuestPlayer }
type Renderer = ReturnType<typeof createRenderer>

export function Visualizer({ dim = 0, guest }: Props) {
  const player = useContext(PlayerContext)
  const clock = useContext(PositionContext)
  const visible = useContext(PlaybackVisibilityContext)
  const services = useContext(ServicesContext)
  const engine = useEngine()
  const { socket } = useRealtime()
  const [syncOffsetMs] = useVisualizerSyncOffset()
  const state = guest?.state ?? player?.state
  const entry = state?.current?.entry
  const track = state?.current?.track
  const artwork = track?.album?.artwork
  const signal = guest ? null : player?.state.signal
  const remote = !!guest || !!player && playingElsewhere(player.state)
  const guestSource = guest?.subscribeVisualizer
  const guestSyncSource = guest?.subscribeVisualizerSync
  const guestEnvelopeRequest = guest?.visualizerEnvelopeRequest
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
  const [failedEnvelopeKey, setFailedEnvelopeKey] = useState<string | null>(null)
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
  const [visClock] = useState(() => new VisualizerClock())
  const [motion] = useState(() => new VisualizerMotion())
  const [sample] = useState(() => createTimelineSample())
  const [scratch] = useState(() => createTimelineSample())
  const envelopeRef = useRef<EnvelopeHandle | null>(null)
  const trackId = track?.id ?? null
  const entryId = entry?.id ?? null
  const albumId = track?.album?.id ?? null
  const fileId = signal?.fileId ?? null
  const serverNow = state?.serverNow
  const nextTrack = state?.manual[0]?.track ?? state?.queue[0]?.track ?? state?.autoplayQueue[0]?.track ?? null
  const envelopeKey = !enabled || !remote || !trackId || !entryId
    ? null
    : guestEnvelopeRequest
      ? `guest:${entryId}:${trackId}`
      : player?.state.singleDevice
        ? null
        : fileId ? `file:${fileId}` : `track:${trackId}:${albumId ?? ''}`
  const fallbackFrames = envelopeKey === null ? Boolean(enabled && remote && playing && player?.state.singleDevice) : failedEnvelopeKey === envelopeKey

  useEffect(() => {
    visClock.setOffsetMs(syncOffsetMs)
  }, [visClock, syncOffsetMs])

  // Keep fallback playhead aligned to session state until precision beacons arrive.
  useEffect(() => {
    if (!remote) return
    const now = performance.now()
    const srvNow = serverNow ? serverNow() : Date.now()
    visClock.setFallback(
      entryId,
      fileId,
      clock.get(),
      srvNow,
      playing ? (state?.rate ?? 1) : 0,
      srvNow,
      now,
    )
  }, [remote, visClock, entryId, fileId, clock, state?.rate, playing, serverNow])

  // Subscribe to precision playhead beacons when visualizing a remote device.
  useEffect(() => {
    if (!enabled || !remote || !playing) return
    const onSync = (sync: Parameters<VisualizerClock['setSync']>[0]) => {
      const srvNow = serverNow ? serverNow() : Date.now()
      visClock.setSync(sync, srvNow, performance.now())
    }
    const unsubscribe = guestSyncSource
      ? guestSyncSource(onSync)
      : socket && subscribeVisualizerSync(socket, onSync)
    return () => { unsubscribe?.() }
  }, [enabled, remote, playing, guestSyncSource, socket, serverNow, visClock])

  // Fetch the binary SVIS envelope progressively (and fall back to legacy live frames if unavailable).
  useEffect(() => {
    if (!envelopeKey || !trackId) {
      envelopeRef.current?.release()
      envelopeRef.current = null
      return
    }
    let cancelled = false
    const handle: EnvelopeHandle = guestEnvelopeRequest
      ? (() => {
          const req = guestEnvelopeRequest()
          return acquireVisualizerEnvelope(envelopeKey, req.url, req.init)
        })()
      : acquireVisualizerEnvelope(envelopeKey, visualizerEnvelopeUrl('', trackId, { fileId, albumId }), { credentials: 'include' })
    envelopeRef.current?.release()
    envelopeRef.current = handle
    void handle.ready.then(ok => {
      if (!cancelled && !ok) setFailedEnvelopeKey(envelopeKey)
    })
    return () => {
      cancelled = true
      handle.release()
      if (envelopeRef.current === handle) envelopeRef.current = null
    }
  }, [envelopeKey, trackId, fileId, albumId, guestEnvelopeRequest])

  // Prefetch the next track's envelope so track transitions have zero delay.
  useEffect(() => {
    if (!enabled || !remote || !playing || !nextTrack || guest || player?.state.singleDevice) return
    const nextAlbumId = nextTrack.album?.id ?? null
    const url = visualizerEnvelopeUrl('', nextTrack.id, { albumId: nextAlbumId })
    prefetchVisualizerEnvelope(`track:${nextTrack.id}:${nextAlbumId ?? ''}`, url, { credentials: 'include' })
  }, [enabled, remote, playing, nextTrack, guest, player?.state.singleDevice])

  // Legacy 25 Hz live-frame fallback only if the server has no envelope for this track.
  useEffect(() => {
    if (!enabled || !remote || !playing || !fallbackFrames) return
    const listener = frame.remote.bind(frame)
    const unsubscribe = guestSource ? guestSource(listener) : socket && subscribeVisualizer(socket, listener)
    return () => {
      unsubscribe?.()
      frame.remote(null)
    }
  }, [enabled, remote, playing, fallbackFrames, frame, guestSource, socket])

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
    const bpm = timing?.bpm ?? sonic?.bpm ?? null
    const beatOffsetMs = timing?.beatOffsetMs ?? null
    let previous = 0, id = 0
    const draw = (now: number) => {
      const dt = previous ? Math.min(.1, (now - previous) / 1000) : 1 / 60
      previous = now
      try {
        renderer.resize(width, height)
        let position = clock.get()
        if (remote) {
          const playhead = visClock.positionAt(now)
          if (playhead.entryId === entryId) position = playhead.positionMs
          const envelope = envelopeRef.current?.envelope
          if (envelope && envelope.sampleAt(position, sample)) {
            if (playhead.crossfade) {
              const outgoing = peekVisualizerEnvelope(`file:${playhead.crossfade.fileId}`)
              outgoing?.blendInto(playhead.crossfade.positionMs, playhead.crossfade.mix, sample, scratch)
            }
            motion.step(sample, dt, position, bpm, beatOffsetMs)
          } else {
            motion.step(frame, dt, position, bpm, beatOffsetMs)
          }
        } else {
          const local = tap.current?.read(dt) ?? frame
          motion.step(local, dt, position, bpm, beatOffsetMs)
        }
        renderer.draw(dim, position, song, motion)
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
  }, [renderer, enabled, playing, remote, entryId, timing, sonic, palette, clock, visClock, motion, sample, scratch, dim, width, height, frame])

  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 size-full" style={{ background: 'radial-gradient(ellipse at 50% 40%, ' + (artwork?.color || '#513674') + ', #080810)' }}>
      <canvas ref={canvas} data-visualizer={0} className="block size-full" style={{ opacity: failed ? 0 : 1 }} />
      {failed && <span className="absolute inset-x-0 top-1/3 text-center text-sm text-white">Visualizer unavailable · WebGL 2 required</span>}
    </div>
  )
}
