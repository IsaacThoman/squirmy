import {
  AdaptiveBitrate, adaptivePlayback, ApiError, followsJam, LocalSessionTransport, LYRICS_FOLLOW_MS, MANUAL_QUEUE_TITLE, memberMay, nextFromTitle, PlaybackNoticeWatcher, planChanges, queueBehind, queuedCount, randomSeed, refreshFetchedTracks, SessionClient, sitOutNotice, skipNotice, startsPreparing, TrackStore, unavailableNotice, type ApiClient, type CallOptions, type PlaybackNotice, type SessionClientSnapshot,
} from '@squirmy/client-core'
import { createSocketTransport, type SquirmySocket } from '@squirmy/client-core/socket'
import { COMMAND_TRACK_LIMIT, QUEUE_LIMIT, queryKeys, type ClientDevice, type DetailQuery, type EntityChanges, type QueueEntry, type QueueMoveList, type QueueSeed, type SessionCommand, type StreamQuality, type TrackSummary, type UserSettings, UNDO_LIMIT } from '@squirmy/contracts'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { use, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useFollowPending } from '@/api/follow-pending'
import { useUserSettings } from '@/api/queries'
import { useApi } from '@/api/services'
import { useExternalSession, type ExternalSession } from '@/auth/external'
import { hasQueryCredentials } from '@/auth/external-url'
import { useCurrentUser } from '@/auth/session'
import { apiArtUrl } from '@/lib/artwork'
import { explicitBlocked, isPlayable, isTrackBlocked, playableIfUnblocked } from '@/lib/catalog'
import { browserName, claimTabDevice, saveBrowserName } from '@/lib/device'
import { useDocumentTitle } from '@/lib/document-title'
import { playerLyrics } from '@/lib/lyrics'
import { downloadedTrack, emptyDownloads, type DownloadIndex } from '@/lib/offline-downloads'
import { useEventCallback } from '@/lib/use-event-callback'
import { useDownloadIndex, useOffline, useOfflineDownloads } from '@/offline/context'
import { OfflinePlayback } from '@/offline/playback'
import { useRealtime } from '@/realtime/realtime-context'
import { getAudioSettings, outputEqualizer, readOutputKey, subscribeAudioSettings } from './audio-settings'
import { useEngine, useOutputDevice } from './engine/engine-context'
import { eqGains } from './engine/equalizer'
import { AUDIO_BLOCKED_MESSAGE } from './engine/errors'
import type { BrowserEngine } from './engine/types'
import { MediaSessionAdapter, mediaArtwork, type MediaSessionTrack } from './engine/media-session'
import { externalPlaybackReports } from './external-playback'
import { Listening, type Audible } from './listening'
import { markPlayedOptimistically } from './played'
import {
  JamContext, NowPlayingContext, PlayerContext, PlayerControlsContext, PositionClock, PositionContext, useNowPlayingStore, type JamInvite, type PlayerControls, type PlayerState,
  type QueueItem,
} from './player-context'
import { useShortcuts } from './shortcuts'
import { STATUS_ERROR_MS, STATUS_EVENT_MS, STATUS_UNDO_MS, StatusLine, type PlayerStatus } from './status'

/** The invite to a jam shown, until it is answered or dismissed. */
class InviteBox {
  private value: JamInvite | null = null
  private readonly listeners = new Set<() => void>()
  get = (): JamInvite | null => this.value
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  set(value: JamInvite | null): void {
    this.value = value
    for (const listener of [...this.listeners]) listener()
  }
}

/** The entry the listener started by name (a song clicked in a list or the queue), while it is current. */
class Picked {
  private entryId: string | null = null
  set(entryId: string | null): void { this.entryId = entryId }
  is(entryId: string): boolean { return this.entryId === entryId }
}

/** "Couldn't play …", for a song that will not play here. */
function couldNotPlay(title: string | undefined, detail?: string): PlaybackNotice {
  return { message: title ? `Couldn’t play “${title}”` : 'Couldn’t play this song', ...(detail && { detail }) }
}

/**
 * What happens when this tab cannot play the current song: the song the listener just picked
 * stays, paused, and the player says why (pressing Play tries again); any other is skipped,
 * as continuous playback goes on. In someone else's jam, where skipping and pausing are the
 * host's, this tab sits the song out silently and plays along again from the next one
 * (explicit songs, for a listener who has them off, end up here).
 */
function failCurrent(client: SessionClient, status: StatusLine, picked: Picked, entryId: string, title: string | undefined, why?: string, error?: unknown) {
  if (followsJam(client.getSnapshot().session)) {
    status.show({ ...sitOutNotice(title, error), tone: 'info', key: NOTICE_STATUS }, STATUS_ERROR_MS)
    return
  }
  if (picked.is(entryId)) {
    status.show({ ...couldNotPlay(title, why), tone: 'error', key: STOP_STATUS })
    client.dispatch({ type: 'pause' })
    return
  }
  status.show({ ...couldNotPlay(title, why ? `${why} Skipped.` : 'Skipped.'), tone: 'info', key: NOTICE_STATUS }, STATUS_EVENT_MS)
  client.dispatch({ type: 'next' })
}

/**
 * The session client of this tab. Downloads play from their blobs, and server streams
 * resolve at the current adaptive quality.
 */
function createSession(api: ApiClient, socket: SquirmySocket | null, external: ExternalSession | null, device: ClientDevice, engine: BrowserEngine, store: TrackStore, status: StatusLine, picked: Picked, invites: InviteBox, offline: OfflinePlayback, settings: UserSettings | undefined, queryClient: QueryClient) {
  const abr = new AdaptiveBitrate(settings?.qualityWifi ?? 'original', settings?.adaptiveQuality ?? true)
  const atmosCapable = (engine.playbackQuery().codecs?.split(',').map(codec => codec.trim().toLowerCase()) ?? []).includes('eac3')
  const reports = external && externalPlaybackReports(external.api.external.report)
  const transport = external
    ? new LocalSessionTransport({
        report: reports?.report,
        suggest: async trackId => {
          if (!external.api.external.radio?.trackMix) return []
          const mix = await external.api.radio.trackMix(trackId)
          store.prime(mix.tracks)
          return mix.tracks
            .filter(track => track.id !== trackId && track.availability !== 'none')
            .map(track => seedOf(track))
        },
      })
    : createSocketTransport(socket!)
  const client: SessionClient = new SessionClient({
    transport,
    device,
    onCollectionPlay: context => markPlayedOptimistically(queryClient, context),
    onJamEvent: event => {
      if (event.type === 'jam.invite') return invites.set({ jamId: event.jamId, hostName: event.hostName })
      status.show({
        message: event.reason === 'ended' ? 'The listening session ended' : 'You were removed from the listening session',
        detail: 'Paused where it was. Play to carry on by yourself.',
        tone: 'info',
        key: NOTICE_STATUS,
      }, STATUS_ERROR_MS)
    },
    onDetachedEnded: reason => status.show({
      message: 'Playing with your other devices again',
      detail: reason === 'expired' ? 'This tab was away for over a week, so its own queue was cleared.' : 'Its own queue had already been cleared.',
      tone: 'info',
      key: NOTICE_STATUS,
    }, STATUS_ERROR_MS),
    player: {
      engine: adaptivePlayback(engine, abr, () => performance.now(), () => client.forgetPlayback()),
      baseUrl: '',
      canBoost: engine.canBoost,
      limiter: engine.limiter,
      atmosCapable,
      resolvePlayback: entry => offline.resolve(entry, () =>
        api.streaming.playback(entry.trackId, { albumId: entry.albumId ?? undefined, quality: abr.quality, ...engine.playbackQuery() })),
      // A failure that may pass is retried by the client. A track the server refused to stream
      // (gone, or not allowed) is told once and skipped, as one the browser cannot play.
      onLoadError: (entry, error, willRetry) => {
        if (willRetry || client.getSnapshot().session.current?.id !== entry.id) return
        failCurrent(client, status, picked, entry.id, store.get(entry.trackId, entry.albumId)?.title, error instanceof ApiError && error.code === 'offline_missing' ? error.message : undefined, error)
      },
    },
  })
  return {
    client,
    reports,
    setQuality: (target: StreamQuality, enabled: boolean) => {
      if (abr.configure(target, enabled)) client.forgetPlayback()
    },
    resetQuality: () => {
      abr.reset()
      client.forgetPlayback()
    },
  }
}

/**
 * Reuses `{ entry, track }` wrappers while neither object changed, so memoized queue rows skip
 * re-rendering when another entry moves or a summary arrives elsewhere in the queue.
 */
const hydratedItems = new WeakMap<QueueEntry, WeakMap<TrackSummary, QueueItem>>()

function hydrate(store: TrackStore, entries: readonly QueueEntry[]): QueueItem[] {
  const result: QueueItem[] = []
  for (const entry of entries) {
    const track = store.get(entry.trackId, entry.albumId)
    if (!track) continue
    let byTrack = hydratedItems.get(entry)
    if (!byTrack) {
      byTrack = new WeakMap()
      hydratedItems.set(entry, byTrack)
    }
    let item = byTrack.get(track)
    if (!item) {
      item = { entry, track }
      byTrack.set(track, item)
    }
    result.push(item)
  }
  return result
}

function useHydratedQueue(store: TrackStore, entries: readonly QueueEntry[], summariesVersion: number): QueueItem[] {
  return useMemo(() => {
    void summariesVersion
    return hydrate(store, entries)
  }, [store, entries, summariesVersion])
}

/** What the session needs of a track. The server looks up the rest and drops what cannot play. */
function seedOf(track: TrackSummary, blocked = false, prepare = false): QueueSeed {
  return {
    trackId: track.id,
    albumId: track.album?.id ?? null,
    durationMs: track.durationMs,
    state: prepare || startsPreparing(track) ? 'preparing' : 'ready',
    ...(blocked ? { blocked: true } : {}),
  }
}

/**
 * The player of the signed-in app: one `SessionClient` on the user's socket, driving the
 * page's audio engine while this tab is the active device and following the session
 * otherwise. It hydrates entries through a `TrackStore`, resolves playback with the
 * user's quality and this browser's codecs, mirrors the session on the system's media
 * controls and the tab title, and answers the keyboard.
 */
export function PlayerProvider({ children }: { children: ReactNode }) {
  const api = useApi()
  const external = useExternalSession()
  const queryClient = useQueryClient()
  const { socket } = useRealtime()
  const pageEngine = useEngine()
  const tab = use(claimTabDevice())
  const settings = useUserSettings().data
  const viewer = useCurrentUser()
  const offline = useOffline()
  const downloads = useOfflineDownloads()?.store
  const downloadIndex = useDownloadIndex()
  const [offlinePlayback] = useState(() => new OfflinePlayback(downloads))
  useEffect(() => { offlinePlayback.setExplicitAllowed(viewer.allowsExplicit !== false) }, [offlinePlayback, viewer.allowsExplicit])
  const blockedKey = (viewer.blockedArtistIds ?? []).join(',')
  useEffect(() => {
    offlinePlayback.setBlockedArtists(viewer.blockedArtistIds)
  }, [offlinePlayback, viewer.blockedArtistIds, blockedKey])
  // The page's own engine; the dev page's instrumented replacement is not the session's.
  const [engine] = useState(() => {
    if (!pageEngine || (!socket && !external)) throw new Error('PlayerProvider needs an engine and a session transport')
    return pageEngine
  })
  // The engine outlives sign-in. Only the signed-in player can resolve a saved profile.
  const outputKey = readOutputKey(viewer.id, useOutputDevice())
  const profiles = settings?.equalizerProfiles
  useEffect(() => {
    const apply = () => {
      const { equalizer } = outputEqualizer(getAudioSettings(), outputKey, profiles)
      engine.setEqualizer(eqGains(equalizer), equalizer.preset === 'custom' ? equalizer.preampDb : null)
    }
    apply()
    return subscribeAudioSettings(apply)
  }, [engine, outputKey, profiles])
  const [store] = useState(() => new TrackStore(request => {
    if (navigator.onLine) return api.catalog.trackSummaries(request)
    const index = downloads?.getIndex() ?? emptyDownloads
    const tracks = request.tracks.flatMap(({ id, albumId }) => downloadedTrack(index, id, albumId)?.track ?? [])
    return Promise.resolve({ tracks, requestedIds: tracks.map(track => track.id) })
  }))
  const [status] = useState(() => new StatusLine())
  const [picked] = useState(() => new Picked())
  const [invites] = useState(() => new InviteBox())
  const [{ client, reports, setQuality, resetQuality }] = useState(() => createSession(api, socket, external, tab.device, engine, store, status, picked, invites, offlinePlayback, settings, queryClient))
  const jamInvite = useSyncExternalStore(invites.subscribe, invites.get)
  const [listening] = useState(() => new Listening(client, engine))
  const [clock] = useState(() => new PositionClock(() => listening.position()))
  const serverNow = useMemo(() => () => client.serverNow(), [client])
  const snapshot = useSyncExternalStore(client.subscribe, client.getSnapshot)
  // What can be heard follows the engine as well as the session: the session says playing long before the first sample.
  const subscribeAudible = useCallback((listener: () => void) => {
    const unsubscribe = [client.subscribe(listener), engine.subscribe(listener)]
    return () => unsubscribe.forEach(undo => undo())
  }, [client, engine])
  const audible = useSyncExternalStore(subscribeAudible, () => listening.audible())
  const [summariesVersion, summariesArrived] = useReducer((count: number) => count + 1, 0)

  useEffect(() => {
    // LocalSessionTransport cannot be restarted after dispose. Start it once
    // the StrictMode replay has settled, keeping socket startup synchronous.
    let cancelled = false
    let started = false
    const start = () => {
      if (cancelled) return
      client.start()
      started = true
    }
    if (reports) queueMicrotask(start)
    else start()
    return () => {
      cancelled = true
      if (started) client.dispose()
      offlinePlayback.dispose()
    }
  }, [client, offlinePlayback, reports])
  const pastDownloads = useRef<DownloadIndex>(emptyDownloads)
  useEffect(() => {
    const previous = pastDownloads.current.tracks
    const next = downloadIndex.tracks
    pastDownloads.current = downloadIndex
    const changed = new Set<string>()
    for (const [key, track] of Object.entries(previous)) {
      if (track.cacheKey !== next[key]?.cacheKey) changed.add(track.track.id)
    }
    for (const [key, track] of Object.entries(next)) {
      if (track.cacheKey !== previous[key]?.cacheKey) changed.add(track.track.id)
    }
    for (const id of changed) client.forgetPlayback(id)
  }, [client, downloadIndex])
  useEffect(() => {
    if (offline) client.forgetPlayback()
    else void reports?.flush()
  }, [client, offline, reports])
  const previousBlockedKey = useRef(blockedKey)
  useEffect(() => {
    if (previousBlockedKey.current !== blockedKey) {
      previousBlockedKey.current = blockedKey
      client.forgetPlayback()
    }
  }, [client, blockedKey])
  useEffect(() => () => status.dispose(), [status])
  const statusLine = useSyncExternalStore(status.subscribe, status.get)
  useEffect(() => store.subscribe(summariesArrived), [store])

  useEffect(() => {
    if (!settings) return
    client.setNormalization(settings.normalization)
    client.setNormalizationTarget(settings.normalizationTarget ?? -18)
  }, [client, settings])
  const qualityWifi = settings?.qualityWifi ?? 'original'
  const adaptiveQuality = settings?.adaptiveQuality ?? true
  useEffect(() => setQuality(qualityWifi, adaptiveQuality), [setQuality, qualityWifi, adaptiveQuality])
  const audioFormatsKey = settings?.audioFormats ? settings.audioFormats.map(rule => `${rule.tier}:${rule.acquireOnDemand ? 1 : 0}`).join(',') : ''
  const previousAudioFormatsKey = useRef(audioFormatsKey)
  useEffect(() => {
    if (previousAudioFormatsKey.current && audioFormatsKey && previousAudioFormatsKey.current !== audioFormatsKey) {
      client.forgetPlayback()
    }
    if (audioFormatsKey) previousAudioFormatsKey.current = audioFormatsKey
  }, [client, audioFormatsKey])
  useEffect(() => {
    window.addEventListener('online', resetQuality)
    return () => window.removeEventListener('online', resetQuality)
  }, [resetQuality])

  const { session, queue } = snapshot
  useEffect(() => {
    listening.update()
    clock.sync()
    // The clock runs only while there is sound, so it never counts through silence.
    clock.setRunning(audible === 'playing')
  }, [listening, clock, session, audible])
  useEffect(() => engine.subscribe(() => clock.sync()), [engine, clock])
  useEffect(() => () => clock.setRunning(false), [clock])

  const current = session.current
  const local = current ? downloadedTrack(downloadIndex, current.trackId, current.albumId) : undefined
  const stored = current ? store.get(current.trackId, current.albumId) ?? local?.track : undefined
  // The current track's own query, so its heart follows likes from anywhere.
  const fresh = useQuery({
    queryKey: [...queryKeys.track(current?.trackId ?? ''), current?.albumId ?? null],
    queryFn: () => api.catalog.track(current!.trackId, { albumId: current!.albumId ?? undefined }),
    enabled: Boolean(current) && !offline,
  })
  const track = current && (fresh.data?.id === current.trackId ? fresh.data : stored)
  // Asked for unless the server said the track has none: a track whose lyrics were never looked
  // up (`hasLyrics: null`) has the server look, and a 404 is its answer that there are none.
  // While it is still looking (`pending`) the lookup is followed with `wait`.
  const askLyrics = (trackId: string, query?: DetailQuery, options?: CallOptions) => api.catalog.lyrics(trackId, query, options).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  })
  const lyricsEnabled = Boolean(track) && track?.hasLyrics !== false && !offline
  const lyrics = useQuery({
    queryKey: queryKeys.lyrics(track?.id ?? ''),
    queryFn: () => askLyrics(track!.id),
    enabled: lyricsEnabled,
    staleTime: Infinity,
  })
  useFollowPending({
    queryKey: queryKeys.lyrics(track?.id ?? ''), pending: Boolean(lyrics.data?.pending), enabled: lyricsEnabled, forMs: LYRICS_FOLLOW_MS,
    ask: (wait, signal) => askLyrics(track!.id, { wait }, { signal }),
    isPending: answer => Boolean(answer?.pending),
  })
  const shownLyrics = playerLyrics({
    hasLyrics: track?.hasLyrics, answer: lyrics.data, kept: local?.lyrics, offline, failed: Boolean(lyrics.error) && !lyrics.isFetching,
  })

  const behind = useMemo(() => queueBehind(queue.history, queue.playedInCycle), [queue.history, queue.playedInCycle])
  const manual = useHydratedQueue(store, queue.manual, summariesVersion)
  const nextQueue = useHydratedQueue(store, queue.queue, summariesVersion)
  const history = useHydratedQueue(store, behind.history, summariesVersion)
  const previous = useHydratedQueue(store, behind.previous, summariesVersion)
  const autoplayQueue = useHydratedQueue(store, queue.autoplayQueue, summariesVersion)
  const retryQueueSummaries = useEventCallback(() => {
    const lists = [
      [queue.manual, manual], [queue.queue, nextQueue], [behind.history, history],
      [behind.previous, previous], [queue.autoplayQueue, autoplayQueue],
    ] as const
    for (const [entries, items] of lists) {
      if (entries.length === items.length) continue
      // `get` retries failed requests and skips cached, in-flight and confirmed missing entries.
      for (const entry of entries) store.get(entry.trackId, entry.albumId)
    }
  })

  // A choice belongs to this session across page changes. A jam member's picks are
  // independent queue additions, and should never start playing when the jam ends.
  const pendingPlay = useRef<AbortController | null>(null)
  const cancelPendingPlay = useCallback(() => {
    pendingPlay.current?.abort()
    pendingPlay.current = null
  }, [])
  useLayoutEffect(() => cancelPendingPlay, [cancelPendingPlay, viewer.id, snapshot.detached, session.jam?.id, session.jam?.role])
  const dispatch = useCallback((command: SessionCommand) => {
    switch (command.type) {
      case 'playTracks': case 'continueFrom': case 'playQueueEntry':
      case 'next': case 'previous': case 'pause': case 'play':
        if (!followsJam(client.getSnapshot().session)) cancelPendingPlay()
    }
    // Play from a click or a media key can release audio the browser held back.
    if (command.type === 'play' && engine.isBlocked()) {
      engine.unlock()
      return null
    }
    return client.dispatch(command)
  }, [client, engine, cancelPendingPlay])

  const controls = useMemo<PlayerControls>(() => {
    const latest = () => client.getSnapshot()
    const shown = (entries: readonly QueueEntry[]) => entries.filter(entry => store.get(entry.trackId, entry.albumId))
    const playable = (track: TrackSummary) => navigator.onLine
      ? isPlayable(track, viewer)
      : !explicitBlocked(track, viewer) && !isTrackBlocked(track, viewer) && !!downloadedTrack(downloads?.getIndex() ?? emptyDownloads, track.id, track.album?.id)
    /** Available apart from blocking (the song's or its artist's): kept in collection queues marked `blocked: true` so it shows grayed out and is skipped. */
    const keepInQueue = (track: TrackSummary) => playable(track) || (
      isTrackBlocked(track, viewer) && (navigator.onLine
        ? playableIfUnblocked(track, viewer)
        : !explicitBlocked(track, viewer) && !!downloadedTrack(downloads?.getIndex() ?? emptyDownloads, track.id, track.album?.id))
    )
    const titleOf = (entry: QueueEntry | undefined) => entry && store.get(entry.trackId, entry.albumId)?.title
    // Dispatch can return an id even when the reducer refused the edit. Check the full lists
    // (including entries whose summaries haven't arrived) before offering Undo or moving songs.
    const hasRoom = (count: number, to: QueueMoveList = 'manual') => {
      if (count > COMMAND_TRACK_LIMIT) {
        status.show({ message: 'Too many songs to queue at once', detail: `Add up to ${COMMAND_TRACK_LIMIT.toLocaleString()} songs at a time.`, tone: 'error', key: ACTION_STATUS }, STATUS_ERROR_MS)
        return false
      }
      const { queue } = latest()
      const autoplay = to === 'autoplayQueue'
      if ((autoplay ? queue.autoplayQueue.length : queuedCount(queue)) + count <= QUEUE_LIMIT) return true
      status.show({ message: autoplay ? 'Not enough room in Autoplay' : 'Not enough room in the queue', detail: 'Remove some songs and try again.', tone: 'error', key: ACTION_STATUS }, STATUS_ERROR_MS)
      return false
    }
    /** Sends a queue edit and, where the server can take it back, says so on the status line with Undo. */
    const undoable = (command: SessionCommand, message: string, undo = (commandId: string) => void dispatch({ type: 'undo', commandId })) => {
      const commandId = dispatch(command)
      if (!commandId || !latest().canUndo) return
      const run = () => {
        status.clear(UNDO_STATUS)
        undo(commandId)
      }
      status.show({ message, tone: 'info', key: UNDO_STATUS, action: { label: 'Undo', run } }, STATUS_UNDO_MS)
    }
    /**
     * In someone's jam only the host chooses what plays: what would (a radio, a queued song picked)
     * says so rather than doing nothing. Buttons for it are dimmed; this is for menus and the like.
     */
    const hostChooses = () => {
      if (!followsJam(latest().session)) return false
      status.show({ message: 'Only the host can choose what plays', detail: 'You can still add songs to the queue if they let everyone.', tone: 'error', key: ACTION_STATUS }, STATUS_ERROR_MS)
      return true
    }
    const self: PlayerControls = {
      retryQueueSummaries,
      beginPlay: () => {
        if (!followsJam(latest().session)) cancelPendingPlay()
        pendingPlay.current ??= new AbortController()
        return pendingPlay.current.signal
      },
      togglePlay: () => {
        dispatch({ type: latest().session.playing && !engine.isBlocked() ? 'pause' : 'play' })
      },
      next: () => dispatch({ type: 'next' }),
      previous: () => dispatch({ type: 'previous' }),
      seek: positionMs => {
        // The jam's host seeks; this device keeps to the jam's clock (a lyric line pressed included).
        if (followsJam(latest().session)) return
        listening.seek(Math.max(0, Math.round(positionMs)))
        clock.sync()
      },
      setVolume: (volume, deviceId = latest().session.activeDeviceId ?? tab.device.id) =>
        dispatch({ type: 'setVolume', deviceId, value: Math.min(1, Math.max(0, volume)) }),
      setShuffle: value => dispatch({ type: 'setShuffle', value, seed: randomSeed() }),
      cycleRepeat: () => {
        const { repeat } = latest().session
        dispatch({ type: 'setRepeat', value: repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off' })
      },
      setAutoplay: value => dispatch({ type: 'setAutoplay', value }),
      setRate: rate => dispatch({ type: 'setRate', rate }),
      setSleepTimer: timer => dispatch({ type: 'setSleepTimer', timer }),
      playTracks: (tracks, startIndex = 0, context, options = {}) => {
        // A song by name stays put if it cannot be had; a list played whole moves on past it.
        const byName = !options.shuffle && !options.collection
        if (byName && (!tracks[startIndex] || !playable(tracks[startIndex]!))) return
        const candidates = tracks.flatMap((track, index) => (keepInQueue(track) ? [{ track, index, blocked: isTrackBlocked(track, viewer) }] : []))
        // The requested track, or the first playable one after it.
        const firstAfter = candidates.findIndex(candidate => candidate.index >= startIndex && !candidate.blocked)
        const start = firstAfter >= 0 ? firstAfter : candidates.findIndex(candidate => !candidate.blocked)
        if (start < 0) return
        const { session } = latest()
        if (!navigator.onLine && session.activeDeviceId && session.activeDeviceId !== tab.device.id && !followsJam(session)) {
          dispatch({ type: 'transfer', deviceId: tab.device.id, play: false })
        }
        if (followsJam(session)) {
          // In someone's jam only the host picks what plays; a member's pick joins the queue instead.
          if (!memberMay(session.jam, 'enqueue')) {
            return status.show({ message: 'Only the host can choose what plays', detail: 'They chose who can add songs, too.', tone: 'error', key: ACTION_STATUS }, STATUS_ERROR_MS)
          }
          return self.enqueue(byName ? [candidates[start]!.track] : tracks, 'last')
        }
        store.prime(tracks)
        const fits = candidates.length <= COMMAND_TRACK_LIMIT
        const sent = options.shuffle || fits ? candidates.slice(0, COMMAND_TRACK_LIMIT) : candidates.slice(start, start + COMMAND_TRACK_LIMIT)
        dispatch({
          type: 'playTracks',
          tracks: sent.map(candidate => seedOf(candidate.track, candidate.blocked, Boolean(options.prepare))),
          startIndex: options.shuffle ? undefined : fits ? start : 0,
          shuffle: options.shuffle || undefined,
          seed: randomSeed(),
          context: context ?? null,
          startedFrom: byName ? 'song' : 'collection',
        })
        picked.set(byName ? latest().session.current?.id ?? null : null)
      },
      continueFrom: (tracks, index, context) => {
        if (hostChooses()) return
        const current = latest().session.current
        if (!current || tracks[index]?.id !== current.trackId) return
        // The row's own song stays whatever it is: it is playing.
        const candidates = tracks.flatMap((track, at) => (at === index || keepInQueue(track) ? [{ track, at, blocked: at !== index && isTrackBlocked(track, viewer) }] : []))
        const row = candidates.findIndex(candidate => candidate.at === index)
        // Too long for one command, the list goes on from the row, as playTracks does.
        const from = candidates.length <= COMMAND_TRACK_LIMIT ? 0 : row
        const sent = candidates.slice(from, from + COMMAND_TRACK_LIMIT)
        store.prime(tracks)
        dispatch({ type: 'continueFrom', tracks: sent.map(candidate => seedOf(candidate.track, candidate.blocked)), index: row - from, seed: randomSeed(), context })
      },
      enqueue: (tracks, placement, toIndex) => {
        const unblocked = tracks.filter(playable)
        if (!unblocked.length) return Promise.resolve(false)
        const { session } = latest()
        if (!memberMay(session.jam, 'enqueue')) {
          status.show({ message: 'Only the host adds songs', detail: 'They chose who can add songs.', tone: 'error', key: ACTION_STATUS }, STATUS_ERROR_MS)
          return Promise.resolve(false)
        }
        const kept = tracks.length > 1 && !followsJam(session) ? tracks.filter(keepInQueue) : unblocked
        if (!hasRoom(kept.length)) return Promise.resolve(false)
        const seeds = kept.map(track => seedOf(track, isTrackBlocked(track, viewer)))
        store.prime(tracks)
        const first = unblocked[0]!
        if (followsJam(session)) {
          // A member adds where the jam's policy lets them, and only at either end: moving songs is the host's.
          const next = toIndex === 0 || (toIndex === undefined && placement === 'next')
          if (!dispatch({ type: 'enqueue', tracks: seeds, placement: next ? 'next' : 'last' })) return Promise.resolve(false)
          return status.show({ message: seeds.length > 1 ? `Added ${seeds.length} songs for everyone` : `Added “${first.title}” for everyone`, tone: 'info', key: ACTION_STATUS }, STATUS_EVENT_MS)
        }
        const manual = latest().queue.manual
        const before = shown(manual)
        const at = toIndex === undefined ? undefined : Math.max(0, Math.min(toIndex, before.length))
        // The session adds only before or after Next in queue; a place between is the moves that follow.
        const where = at === 0 ? 'next' : at === undefined ? placement : 'last'
        const message = unblocked.length > 1
          ? (where === 'next' ? `Playing next · ${unblocked.length} songs` : `Added ${unblocked.length} songs to the queue`)
          : where === 'next' ? `“${first.title}” plays next` : `Added “${first.title}” to the queue`
        let added: QueueEntry[] = []
        let moves = 0
        // One Undo takes the whole drop back. Undoing the enqueue removes its entries by id
        // wherever they were moved, so the moves need no undo of their own. Each move is an edit
        // on the server's stack too, so past `UNDO_LIMIT` of them the enqueue has fallen off it,
        // and Undo takes the songs out itself.
        undoable({ type: 'enqueue', tracks: seeds, placement: where }, message, commandId => {
          if (moves < UNDO_LIMIT) {
            dispatch({ type: 'undo', commandId })
            return
          }
          const still = new Set(latest().queue.manual.map(entry => entry.id))
          for (const entry of added) if (still.has(entry.id)) dispatch({ type: 'removeFromQueue', entryId: entry.id })
        })
        if (at === undefined || at === 0 || at === before.length) return
        // A drop in the middle appended the new songs after every existing one, even hidden rows.
        added = latest().queue.manual.slice(manual.length)
        added.forEach((entry, offset) => {
          const list = latest().queue.manual
          const target = shown(list)[at + offset]
          if (target && target.id !== entry.id) {
            dispatch({ type: 'moveInQueue', entryId: entry.id, toIndex: list.indexOf(target) })
            moves += 1
          }
        })
      },
      queueEntry: (entryId, track, placement) => {
        const before = latest().queue.manual.length
        const result = self.enqueue([track], placement)
        // The song leaves its own list once it is in Next in queue, rather than playing twice.
        // In someone's jam that is the host's, so a member's pick stays a copy.
        if (latest().queue.manual.length > before && !followsJam(latest().session)) dispatch({ type: 'removeFromQueue', entryId })
        return result
      },
      playEntry: entryId => {
        if (hostChooses()) return
        const { queue: lists } = latest()
        const { previous } = queueBehind(lists.history, lists.playedInCycle)
        const inPrevious = previous.some(entry => entry.id === entryId)
        const past = inPrevious ? undefined : lists.history.find(entry => entry.id === entryId)
        if (!past) dispatch({ type: 'playQueueEntry', entryId })
        else {
          // History is not playable in place: queue the track again and play that entry.
          if (!hasRoom(1)) return
          if (!dispatch({ type: 'enqueue', tracks: [{ trackId: past.trackId, albumId: past.albumId, durationMs: past.durationMs }], placement: 'next' })) return
          const added = latest().queue.manual[0]
          if (added) dispatch({ type: 'playQueueEntry', entryId: added.id })
        }
        picked.set(latest().session.current?.id ?? null)
      },
      removeEntry: entryId => {
        const { queue: lists } = latest()
        const title = titleOf([...lists.manual, ...lists.queue, ...lists.autoplayQueue].find(entry => entry.id === entryId))
        undoable({ type: 'removeFromQueue', entryId }, title ? `Removed “${title}”` : 'Removed from the queue')
      },
      removeEntries: entryIds => {
        if (!entryIds.length) return
        if (entryIds.length === 1) return self.removeEntry(entryIds[0]!)
        const { queue: lists } = latest()
        const present = new Set([...lists.manual, ...lists.queue, ...lists.autoplayQueue].map(entry => entry.id))
        const existing = entryIds.filter(id => present.has(id))
        if (!existing.length) return
        if (existing.length === 1) return self.removeEntry(existing[0]!)
        const commandIds: string[] = []
        for (const entryId of existing) {
          const commandId = dispatch({ type: 'removeFromQueue', entryId })
          if (commandId) commandIds.push(commandId)
        }
        if (!commandIds.length) return
        const message = `Removed ${commandIds.length} songs`
        if (!latest().canUndo || commandIds.length > UNDO_LIMIT) {
          status.show({ message, tone: 'info', key: ACTION_STATUS }, STATUS_EVENT_MS)
          return
        }
        const run = () => {
          status.clear(UNDO_STATUS)
          // Undo in reverse order so each entry reinserts after the predecessor that was present when it left.
          for (const commandId of [...commandIds].reverse()) dispatch({ type: 'undo', commandId })
        }
        status.show({ message, tone: 'info', key: UNDO_STATUS, action: { label: 'Undo', run } }, STATUS_UNDO_MS)
      },
      moveEntry: (entryId, toIndex, toList) => {
        const { queue: lists, session } = latest()
        const named = { manual: lists.manual, queue: lists.queue, autoplayQueue: lists.autoplayQueue }
        const from = (Object.keys(named) as QueueMoveList[]).find(name => named[name].some(entry => entry.id === entryId))
        if (!from) return
        const list = named[toList ?? from]
        const target = shown(list)[toIndex]
        if (!toList || toList === from) {
          if (target) dispatch({ type: 'moveInQueue', entryId, toIndex: list.indexOf(target) })
          return
        }
        // Into another list: before the entry shown at `toIndex`, or after them all.
        if ((from === 'autoplayQueue' || toList === 'autoplayQueue') && !hasRoom(1, toList)) return false
        const heading = toList === 'manual' ? MANUAL_QUEUE_TITLE : toList === 'queue' ? nextFromTitle(session.context) : 'Autoplay'
        const title = titleOf(named[from].find(entry => entry.id === entryId))
        undoable({ type: 'moveInQueue', entryId, toIndex: target ? list.indexOf(target) : list.length, toList }, title ? `Moved “${title}” to ${heading}` : `Moved to ${heading}`)
      },
      clearQueue: () => {
        if (followsJam(latest().session)) return
        if (latest().queue.manual.length) undoable({ type: 'clearQueue' }, 'Queue cleared')
        else dispatch({ type: 'clearQueue' })
      },
      clearHistory: () => {
        if (followsJam(latest().session) || !latest().queue.history.length) return
        dispatch({ type: 'clearHistory' })
        status.show({ message: 'History cleared', tone: 'info', key: ACTION_STATUS }, STATUS_EVENT_MS)
      },
      transfer: deviceId => dispatch({ type: 'transfer', deviceId }),
      prepareHere: () => client.prepareTakeover(),
      jam: request => client.jam(request),
      dismissJamInvite: () => invites.set(null),
      detach: () => client.detach(),
      attach: options => client.attach(options),
      renameDevice: name => {
        saveBrowserName(name)
        client.rename(browserName())
      },
      forgetPlayback: (trackId, options) => client.forgetPlayback(trackId, options),
      tell: ({ tone, ...line }) => status.show({ ...line, tone, key: ACTION_STATUS }, tone === 'error' ? STATUS_ERROR_MS : STATUS_EVENT_MS),
    }
    return self
  }, [client, engine, listening, clock, store, tab, viewer, picked, status, invites, downloads, retryQueueSummaries, cancelPendingPlay, dispatch])

  usePlaybackNotices(client, store, status)
  useFreshSummaries(client, store, socket)
  useEngineErrors(engine, client, store, status, picked)
  useMediaSession(dispatch, controls, snapshot, audible, clock, track ?? null)
  useShortcuts(controls, clock, snapshot, tab.device.id)

  useDocumentTitle(track ?? null, session.playing && audible !== 'blocked')

  const thisDeviceId = tab.device.id
  const currentItem = useMemo(() => (current && track ? { entry: current, track } : null), [current, track])
  const devices = useMemo(() => [...snapshot.devices], [snapshot.devices])
  const retryLyrics = useEventCallback(() => void lyrics.refetch())
  const playing = session.playing && audible !== 'blocked'
  const waiting = audible === 'waiting'
  const blocked = audible === 'blocked'
  const volume = session.volumes[session.activeDeviceId ?? thisDeviceId] ?? 1
  const state = useMemo<PlayerState>(() => ({
    current: currentItem,
    playing,
    waiting,
    blocked,
    volume,
    volumes: session.volumes,
    shuffle: session.shuffle,
    repeat: session.repeat,
    autoplay: session.autoplay,
    context: session.context,
    manual,
    queue: nextQueue,
    history,
    previous,
    autoplayQueue,
    devices,
    thisDeviceId,
    activeDeviceId: session.activeDeviceId,
    away: snapshot.away,
    lyrics: shownLyrics.lyrics,
    lyricsStatus: shownLyrics.status,
    retryLyrics,
    detached: snapshot.detached,
    canDetach: snapshot.canDetach,
    status: statusLine,
    outage: snapshot.outage,
    signal: snapshot.signal,
    rate: session.rate,
    canSetRate: snapshot.canSetRate,
    sleepTimer: session.sleepTimer,
    canSetSleepTimer: snapshot.canSetSleepTimer,
    serverNow,
    jam: session.jam,
    canJam: snapshot.canJam,
    jamInvite,
    singleDevice: external !== null,
  }), [
    currentItem, playing, waiting, blocked, volume, session.volumes, session.shuffle, session.repeat,
    session.autoplay, session.context, manual, nextQueue, history, previous, autoplayQueue, devices,
    thisDeviceId, session.activeDeviceId, snapshot.away, shownLyrics.lyrics, shownLyrics.status,
    retryLyrics, snapshot.detached, snapshot.canDetach, statusLine, snapshot.outage, snapshot.signal,
    session.rate, snapshot.canSetRate, session.sleepTimer, snapshot.canSetSleepTimer, serverNow,
    session.jam, snapshot.canJam, jamInvite, external,
  ])
  const playerValue = useMemo(() => ({ state, controls }), [state, controls])
  const nowPlaying = useNowPlayingStore(state)

  return (
    <PlayerControlsContext value={controls}>
      <PlayerContext value={playerValue}>
        <NowPlayingContext value={nowPlaying}>
          <JamContext value={session.jam}>
            <PositionContext value={clock}>{children}</PositionContext>
          </JamContext>
        </NowPlayingContext>
      </PlayerContext>
    </PlayerControlsContext>
  )
}

/**
 * Status keys: a line about one song, a stop (kept until playback resumes),
 * and what a command from elsewhere in the app said (`tell`).
 */
const NOTICE_STATUS = 'notice'
const STOP_STATUS = 'stop'
const ACTION_STATUS = 'action'
const UNDO_STATUS = 'undo'
/**
 * How long a skipped song's notice waits. When the provider is down the server fails the
 * current and next songs in one moment and then stops, and the stop's one notice says it
 * all: the songs' own notices are dropped if it comes within this time.
 */
const STOP_GRACE_MS = 1500

/**
 * Says when music could not be had, worded as on every client (client-core's
 * `PlaybackNoticeWatcher`), on the player's status line: a line per song skipped as its turn
 * came, one that counts a run of songs the provider does not have, and one when playback
 * stops on a failure instead (an outage, failures in a row, or nothing left that is
 * available) or stays on a song that could not play. A stop stays until playback resumes or
 * moves on; the rest go away by themselves. A skipped song is told a moment late, so the
 * songs an outage fails just before it stops are not told beside the stop.
 */
function usePlaybackNotices(client: SessionClient, store: TrackStore, status: StatusLine) {
  useEffect(() => {
    const watcher = new PlaybackNoticeWatcher(trackId => client.failureOf(trackId))
    const tell = (notice: PlaybackNotice, key: string, tone: PlayerStatus['tone'] = 'info') =>
      status.show({ ...notice, tone, key }, key === STOP_STATUS ? undefined : STATUS_EVENT_MS)
    const held = new Set<ReturnType<typeof setTimeout>>()
    /** The current entry a stop was told on, while it shows. */
    let stoppedOn: string | null | undefined
    const look = () => {
      const snapshot = client.getSnapshot()
      if (stoppedOn !== undefined && (snapshot.session.playing || (snapshot.session.current?.id ?? null) !== stoppedOn)) {
        stoppedOn = undefined
        status.clear(STOP_STATUS)
      }
      const stop = (notice: PlaybackNotice, tone: PlayerStatus['tone'] = 'info') => {
        stoppedOn = snapshot.session.current?.id ?? null
        tell(notice, STOP_STATUS, tone)
      }
      const { skipped, unavailable, stopped } = watcher.update(snapshot)
      for (const { entry, failure, held: stayed } of skipped) {
        const notice = skipNotice(store.get(entry.trackId, entry.albumId)?.title, failure, stayed)
        if (stayed) {
          stop(notice, 'error')
          continue
        }
        const timer = setTimeout(() => {
          held.delete(timer)
          tell(notice, NOTICE_STATUS)
        }, STOP_GRACE_MS)
        held.add(timer)
      }
      // One line for a run of songs not to be had, and for the stop that may end it.
      if (unavailable) tell(unavailableNotice(unavailable, store.get(unavailable.entry.trackId, unavailable.entry.albumId)?.title), NOTICE_STATUS)
      if (stopped) {
        for (const timer of held) clearTimeout(timer)
        held.clear()
        stop(stopped)
      }
    }
    look()
    const unsubscribe = client.subscribe(look)
    return () => {
      unsubscribe()
      for (const timer of held) clearTimeout(timer)
    }
  }, [client, store, status])
}

/**
 * Keeps tracks' summaries current: a song it just fetched is read again (its album and cover
 * come with the file), as is any track an invalidation names, and the values the server's
 * `changes` carry (availability, so a song that could not be had turns gray in the queue too;
 * hearts and library membership) are set on the stored summaries without a request. The
 * queue, the player and the system's media controls all show the store's summaries.
 */
function useFreshSummaries(client: SessionClient, store: TrackStore, socket: SquirmySocket | null) {
  useEffect(() => refreshFetchedTracks(client, store), [client, store])
  useEffect(() => {
    if (!socket) return
    const refresh = ({ keys }: { keys: readonly (readonly unknown[])[] }) => store.refreshInvalidated(keys)
    const patch = ({ changes }: EntityChanges) => store.patch(planChanges(changes).patches)
    socket.on('invalidate', refresh)
    socket.on('changes', patch)
    return () => {
      socket.off('invalidate', refresh)
      socket.off('changes', patch)
    }
  }, [socket, store])
}

/** A track the browser cannot play (gone, or a format it refuses) is reported and skipped, unless it was just picked. */
function useEngineErrors(engine: BrowserEngine, client: SessionClient, store: TrackStore, status: StatusLine, picked: Picked) {
  useEffect(() => engine.subscribe(event => {
    if (event.type !== 'error' || event.message === AUDIO_BLOCKED_MESSAGE) return
    const { session, isActiveDevice } = client.getSnapshot()
    if (!isActiveDevice || session.current?.id !== event.entryId) return
    failCurrent(client, status, picked, session.current.id, store.get(session.current.trackId, session.current.albumId)?.title, event.message)
  }), [engine, client, store, status, picked])
}

/** The system's media controls show what this tab plays, and drive the session. */
function useMediaSession(dispatch: (command: SessionCommand) => void, controls: PlayerControls, snapshot: SessionClientSnapshot, audible: Audible, clock: PositionClock, track: TrackSummary | null) {
  const adapter = useRef<MediaSessionAdapter | null>(null)
  useEffect(() => {
    const created = new MediaSessionAdapter({
      play: () => dispatch({ type: 'play' }),
      pause: () => dispatch({ type: 'pause' }),
      next: controls.next,
      previous: controls.previous,
      seek: controls.seek,
    })
    adapter.current = created
    return () => created.dispose()
  }, [dispatch, controls])

  const shown = snapshot.isActiveDevice ? track : null
  const metadata = useMemo<MediaSessionTrack | null>(() => {
    if (!shown) return null
    const artwork = shown.album?.artwork
    return {
      title: shown.title,
      artist: shown.artistCredit,
      album: shown.album?.title ?? '',
      // Check each rendition before sharing a URL with OS media controls.
      artwork: artwork ? mediaArtwork(size => {
        const path = apiArtUrl(artwork, size)
        return path && !hasQueryCredentials(path) ? new URL(path, window.location.origin).href : ''
      }) : [],
    }
  }, [shown])

  const { session } = snapshot
  useEffect(() => {
    adapter.current?.update({
      track: metadata,
      // The system's clock runs on its own while it is told playing, so only sound counts.
      playing: audible === 'playing',
      positionMs: clock.get(),
      durationMs: session.current?.durationMs ?? 0,
      playbackRate: session.rate,
    })
  }, [clock, metadata, session, audible])
}
