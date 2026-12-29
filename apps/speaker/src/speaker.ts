import { SessionClient } from '@squirmy/client-core'
import { createUnvalidatedApiClient } from '@squirmy/client-core/api-unvalidated'
import { createSocketTransport, publishVisualizer, type SquirmySocket } from '@squirmy/client-core/socket'
import type { ClientDevice, StreamQuality, TrackSummary, UserSettings } from '@squirmy/contracts'
import { queryKeys } from '@squirmy/contracts/runtime'
import { io } from 'socket.io-client'
import type { DiscordPresence } from './discord.js'
import type { PcmEngine } from './engine.js'

/**
 * Codecs the speaker decodes (everything ffmpeg does). With `containers=fmp4` and the native
 * engine, the server then sends originals as they are, and FLAC in fragmented MP4 (`flac_mp4`)
 * for a lossless file in any other codec; at High or Data saver, Opus in fragmented MP4.
 */
export const SPEAKER_CODECS = 'flac,alac,wav,aiff,mp3,aac,opus,vorbis'

/** Songs in a row that fail before the speaker stops skipping and pauses. */
const FAILURES_BEFORE_PAUSE = 3

export type SpeakerOptions = {
  server: string
  token: string
  device: ClientDevice
  engine: PcmEngine
  /** Unset: the account's Wi-Fi quality setting. */
  quality?: StreamQuality
  /** Hardware volume. Unset: volume scales the samples. */
  mixer?: { set(volume: number): void; close?(): void } | null
  /** The session's and the engine's clock. Defaults to `Date.now`. */
  now?: () => number
  /** The server rejected the sign-in: the speaker was signed out (or the account disabled). */
  onSignedOut: () => void
  onLog: (message: string, error?: unknown) => void
  /** Replaces socket.io's own (for tests). */
  socket?: (server: string, token: string) => SquirmySocket
  reportIntervalMs?: number
  discord?: Pick<DiscordPresence, 'update'>
}

export type Speaker = {
  client: SessionClient
  socket: SquirmySocket
  stop(): void
}

/**
 * Runs the speaker as a Squirmy Connect device: a `SessionClient` that can play, with the PCM
 * engine as its output, on a socket that reconnects by itself. It never starts playing on its
 * own; it plays when someone transfers the session to it, and does what the session says.
 */
export function startSpeaker(options: SpeakerOptions): Speaker {
  const { server, token, device, engine, onLog } = options
  let signedOut = false
  const signOut = () => {
    if (signedOut) return
    signedOut = true
    options.onSignedOut()
  }
  const api = createUnvalidatedApiClient({ baseUrl: server, getToken: () => token, client: 'speaker', onUnauthorized: signOut })
  const socket: SquirmySocket = options.socket?.(server, token) ?? io(server, {
    path: '/socket.io', transports: ['websocket'], auth: { token }, autoConnect: false,
    reconnectionDelay: 1000, reconnectionDelayMax: 15_000,
  })
  let quality: StreamQuality = options.quality ?? 'original'
  let failures = 0

  const client = new SessionClient({
    transport: createSocketTransport(socket),
    device,
    now: options.now,
    reportIntervalMs: options.reportIntervalMs,
    player: {
      engine,
      baseUrl: server,
      // Gains are applied to integer samples with no limiter after them, so normalization is
      // held to each song's peak and never turns a song up.
      canBoost: false,
      limiter: false,
      // Keep volume out of each entry's gain. The speaker writes the next song to
      // the sink before SessionClient can update its gain at the gapless boundary.
      systemVolume: true,
      resolvePlayback: entry => api.streaming.playback(entry.trackId, {
        albumId: entry.albumId ?? undefined, quality, codecs: SPEAKER_CODECS, containers: 'fmp4', engine: 'native',
      }).then(descriptor => ({ ...descriptor, cacheKey: null })),
      onLoadError: (entry, error, willRetry) => {
        onLog(`Could not get ${entry.trackId} from the server${willRetry ? '; retrying' : ''}`, error)
        if (!willRetry) skip(entry.id)
      },
    },
  })

  /** Moves past a song that cannot play, as the apps do, unless several in a row failed. */
  function skip(entryId: string) {
    const { session, isActiveDevice } = client.getSnapshot()
    if (!isActiveDevice || session.current?.id !== entryId) return
    failures++
    if (failures >= FAILURES_BEFORE_PAUSE) {
      onLog(`${failures} songs in a row could not play; pausing`)
      failures = 0
      client.dispatch({ type: 'pause' })
      return
    }
    client.dispatch({ type: 'next' })
  }

  const cleanup: (() => void)[] = []
  cleanup.push(publishVisualizer(socket, {
    sync: (send, entryId) => {
      const emit = () => {
        const status = engine.getStatus()
        if (status.entryId !== entryId || status.state !== 'playing') return
        const snap = client.getSnapshot()
        send({
          entryId,
          fileId: snap.signal?.fileId,
          positionMs: status.positionMs,
          at: client.serverNow(),
          rate: snap.session.rate ?? 1,
        })
      }
      emit()
      const unsub = engine.subscribe(() => emit())
      const beacon = setInterval(emit, 1500)
      beacon.unref()
      const resync = setInterval(() => client.resyncClock(), 60_000)
      resync.unref()
      return () => {
        unsub()
        clearInterval(beacon)
        clearInterval(resync)
      }
    },
    frames: (send, entryId) => engine.observeVisualizer(entryId, send),
  }))
  cleanup.push(engine.subscribe(event => {
    if (event.type === 'error') {
      onLog(`Could not play entry ${event.entryId}: ${event.message}`)
      skip(event.entryId)
    }
    if (event.type === 'status' && event.status.state === 'playing') failures = 0
  }))

  const applySettings = (settings: UserSettings) => {
    client.setNormalization(settings.normalization)
    client.setNormalizationTarget(settings.normalizationTarget)
    if (!options.quality && quality !== settings.qualityWifi) {
      quality = settings.qualityWifi
      // Resolved streams include the old quality. Leave the current song playing.
      client.forgetPlayback()
    }
  }
  let settingsGeneration = 0
  const loadSettings = () => {
    const generation = ++settingsGeneration
    return api.userdata.settings().then(
      settings => {
        if (generation === settingsGeneration) applySettings(settings)
      },
      (error: unknown) => {
        if (generation === settingsGeneration) onLog('Could not read the account’s settings', error)
      },
    )
  }
  const settingsKey = queryKeys.settings()[0]
  const onInvalidate = ({ keys }: { keys: readonly (readonly unknown[])[] }) => {
    if (keys.some(key => key[0] === settingsKey)) void loadSettings()
  }
  const onConnect = () => void loadSettings()
  socket.on('invalidate', onInvalidate)
  socket.on('connect', onConnect)
  cleanup.push(() => {
    settingsGeneration++
    socket.off('invalidate', onInvalidate)
    socket.off('connect', onConnect)
  })
  // Socket.IO leaves a server-disconnected socket closed. Reauthenticate so a role
  // change rejoins the session and a revoked token sends the speaker back to pairing.
  const reconnect = (reason: string) => {
    if (reason === 'io server disconnect' && !signedOut) socket.connect()
  }
  socket.on('disconnect', reconnect)
  cleanup.push(() => socket.off('disconnect', reconnect))
  socket.on('connect_error', error => {
    if (error.message === 'unauthorized') signOut()
    else onLog(`Could not reach ${server}: ${error.message}`)
  })

  if (options.mixer) {
    const mixer = options.mixer
    cleanup.push(() => mixer.close?.())
    let volume: number | undefined
    cleanup.push(client.subscribe(() => {
      const next = client.getSnapshot().session.volumes[device.id]
      if (next === undefined || next === volume) return
      volume = next
      mixer.set(next)
    }))
  } else {
    cleanup.push(client.subscribe(() => engine.setVolume(client.getSnapshot().session.volumes[device.id] ?? 1)))
  }

  const discord = options.discord
  if (discord) {
    type PlayingTrack = { id: string; track: TrackSummary | null; publishedStart: number | null }
    let playing: PlayingTrack | null = null

    const refresh = () => {
      const { session, isActiveDevice } = client.getSnapshot()
      const audio = engine.getStatus()
      const entry = isActiveDevice && session.playing && audio.state === 'playing'
        && session.current?.id === audio.entryId ? session.current : null
      if (!entry) {
        playing = null
        discord.update(null)
        return
      }
      if (entry.id !== playing?.id) {
        const pending: PlayingTrack = { id: entry.id, track: null, publishedStart: null }
        playing = pending
        discord.update(null)
        void api.catalog.track(entry.trackId, { albumId: entry.albumId ?? undefined }).then(summary => {
          if (playing !== pending) return
          pending.track = summary
          refresh()
        }, () => {})
        return
      }
      const { track, publishedStart } = playing
      const startedAt = Date.now() - audio.positionMs
      if (!track || (publishedStart !== null && Math.abs(publishedStart - startedAt) < 2000)) return
      playing.publishedStart = startedAt
      discord.update({
        title: track.title, artist: track.artistCredit, album: track.album?.title ?? null,
        startedAt, endsAt: entry.durationMs ? startedAt + entry.durationMs : null,
      })
    }

    cleanup.push(client.subscribe(refresh), engine.subscribe(event => {
      if (event.type === 'status') refresh()
    }), () => {
      playing = null
      discord.update(null)
    })
  }

  client.start()
  socket.connect()
  return {
    client,
    socket,
    stop() {
      for (const undo of cleanup.splice(0)) undo()
      client.dispose()
      engine.stop()
      socket.disconnect()
    },
  }
}
