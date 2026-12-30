import {
  AdaptiveBitrate, adaptivePlayback, addedByName, ApiError, artworkUrl, collectionPlayback, createInitialSession, isOtherContext, isTrackBlocked, playableIfUnblocked, queuedCount, randomSeed, refreshFetchedTracks, SessionClient, sleepTimerAccessibilityLabel, sleepTimerChoiceId,
  LocalSessionTransport, sleepTimerChoices, sleepTimerLabel, splitSession,
  type CommandTracker, type JamResult, type PlaybackNotice, type PlayerEngine, type SessionClientSnapshot, type SessionMoveResult, type SessionPlayer, type SleepTimerChoice,
} from '@squirmy/client-core';
import { createSocketTransport } from '@squirmy/client-core/socket';
import { COMMAND_TRACK_LIMIT, queryKeys, QUEUE_LIMIT } from '@squirmy/contracts/runtime';
import type {
  ClientDevice, DeviceInfo, JamInfo, JamRequest, LyricWord, PlaybackContext, QueueEntry, QueueMoveList, QueueSeed, SessionCommand, SleepTimer, SleepTimerRequest,
  RepeatMode, TrackSummary,
} from '@squirmy/contracts';
import * as Network from 'expo-network';
import { useQueryClient } from '@tanstack/react-query';
import {
  createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type PropsWithChildren, type RefObject,
} from 'react';
import { AppState, Platform } from 'react-native';
import { useAccount, useAccountKey, useServerUrl, useSignedInApi, type Api } from './account/AccountProvider';
import { PhoneSceneActive } from './phoneScene';
import { cancelPendingPlay } from './library/pending';
import { clientDevice } from './account/storage';
import { atmosCapable, audioFormatsKey } from './audioFormats';
import { getCarPlayState, subscribeCarPlay } from './carplay/bridge';
import { onBackgroundFlush } from './data/backgroundFlush';
import { useLibraryActions, useLikeChanges, useTrack, useTrackStore } from './data/library';
import { useUserSettings } from './data/queries';
import { useRealtime } from './data/realtime';
import { useAvailabilityNow, useDownloadManager } from './downloads/DownloadsProvider';
import { connectAudioSession, connectNowPlaying, createPlayerEngine, playbackRequest, startEngine, supportedCodecs, type AppEngine } from './player/engine';
import NativeAudio from '../modules/audio-engine';
import { offerVisualizer } from './player/visualizerTelemetry';
import { AndroidArtwork } from './player/engine/androidArtwork';
import { followRecentSession } from './player/engine/androidResumption';
import { favoriteState } from './player/engine/favorite';
import { runLaunchCheck } from './player/engine/launchCheck';
import { connectEqualizer, setEqualizerProfiles, setOutputPort } from './player/engine/equalizerStore';
import { followOutputSettings } from './player/engine/output';
import { activeLine, nextWordDelayMs, wordsStarted, type LyricLine } from './player/lyrics';
import { loadSession, pendingPlaysItem, sessionSaver } from './player/savedSession';
import { ExternalPlays } from './player/externalPlays';
import {
  currentRowRestart, deviceRows, findEntry, hasNextPlayable, isRemote, matchesCurrentEntry, nextDownloaded, nextRepeat, outputDevice, playableSeeds,
  qualityFor, type PlaybackNetwork,
} from './player/session';
import { watchLoading, type LoadingPhase, type LoadingWatch } from './player/loading';
import { backgroundHoldState, CarPlayResume } from './player/backgroundHold';
import { createNoticeReporter } from './player/playbackNotices';
import { PendingSeek } from './player/pendingSeek';
import { nextClock, type Clock, type ClockReading } from './player/clock';
import type { ReportOptions } from './player/playbackStatus';
import { playbackStatus } from './player/usePlaybackStatus';
import { syncSystemVolume } from './player/systemVolume';
import { followOutputPort, useAudioRoute } from './player/useAudioRoute';
import NowPlaying, { SystemVolume } from '../modules/now-playing';
import { useStreamingCache } from './streamingCache/context';
import { markPlayedOptimistically } from './data/played';
import { resolvePlayback } from './streamingCache/resolve';
import { followSession } from './streamingCache/session';
import { useShownSubscription } from './screenVisibility';
import { deviceKind, deviceNoun } from './thisDevice';

export type { QueueEntry };

type Runtime = {
  api: Api;
  client: SessionClient; device: ClientDevice; engine: AppEngine; loading: LoadingWatch; seeks: PendingSeek;
  isOffline: () => boolean;
  hasLocalFile: (trackId: string) => boolean;
  updateStreamQuality: () => void;
  /** The engine turns quiet songs up with normalization, which takes its limiter. */
  boosts: boolean;
  /** The engine has the equalizer. */
  equalizer: boolean;
  /** The engine crossfades, and its crossfades can follow the songs' outro and intro. */
  crossfade: boolean;
};
export type PlayOptions = { start?: number; shuffle?: boolean; context?: PlaybackContext; prepare?: boolean };

/** A command that starts new audio, which CarPlay and Siri start on this phone. */
type StartHereCommand = Extract<SessionCommand, { type: 'playTracks' | 'playQueueEntry' | 'play' }>;

/** Two failures this close together mean the server, not the file, is the problem. */
const errorSkipWindowMs = 8000;
const lockScreenArtSize = 600;
/**
 * The session is saved at most this long after a change, and when the app leaves the screen.
 * Measured from the first change since the last save, not the latest: the client changes
 * every second or so while it reconnects or plays, which would put a save off for good, and a
 * force-stop then restores whatever played minutes before.
 */
const saveDelayMs = 2000;

const idle: SessionClientSnapshot = (() => {
  const { state, queue } = splitSession(createInitialSession());
  return { session: state, queue, devices: [], connection: 'offline', isActiveDevice: false, detached: false, canDetach: false, canSetSleepTimer: false, canSetRate: false, canUndo: false, canJam: false, outage: null, away: null, signal: null };
})();
const idleSnapshot = () => idle;
const noSubscription = () => () => undefined;

const RuntimeContext = createContext<Runtime | null>(null);
type Availability = ReturnType<typeof useAvailabilityNow>;
type AvailabilityRef = { readonly current: Availability | null };
/**
 * Which tracks can play, as of the last render, for commands to read as they run. A ref that
 * never changes: holding the session's commands does not re-render a screen each time a file
 * reaches the streaming cache or a download finishes.
 */
const AvailabilityContext = createContext<AvailabilityRef>({ current: null });

const emptyLikes: ReadonlyMap<string, boolean> = new Map();

/**
 * Keeps the lock-screen star in sync with heart changes without calling `useLikeChanges()`
 * in `PlaybackProvider`, which would re-render the entire app tree on every like change.
 */
const LikeChangesSync = memo(function LikeChangesSync({
  likesRef,
  onLikesRef,
}: {
  likesRef: RefObject<ReadonlyMap<string, boolean>>;
  onLikesRef: RefObject<(() => void) | null>;
}) {
  const likes = useLikeChanges();
  likesRef.current = likes ?? emptyLikes;
  useEffect(() => onLikesRef.current?.(), [likes, onLikesRef]);
  return null;
});

/**
 * The user's playback session, local to the phone on an external server and shared on
 * Squirmy. A `SessionClient` applies commands optimistically and drives the
 * phone's audio engine while this phone is the active device; otherwise the phone is a
 * remote and stays silent. Lock screen and Control Center buttons become session
 * commands too.
 *
 * Downloaded tracks play from their files, and so do tracks in the streaming cache, which
 * follows the session to fetch what plays next. The session is saved as it changes, so a
 * relaunch with no connection shows it (and the commands made offline still reach the
 * server). Offline, an entry that is neither downloaded nor cached is skipped.
 */
export function PlaybackProvider({ children }: PropsWithChildren) {
  const api = useSignedInApi();
  const external = api?.external;
  const queryClient = useQueryClient();
  const account = useAccountKey();
  const { state: auth } = useAccount();
  useEffect(() => {
    if (Platform.OS === 'android' && auth.status !== 'restoring' && !account) NativeAudio?.forgetMediaSession?.();
  }, [account, auth.status]);
  const serverUrl = useServerUrl();
  const { socket, offline, setPlayingHere, holdOpen } = useRealtime();
  const tracks = useTrackStore();
  const downloads = useDownloadManager();
  const cache = useStreamingCache();
  const { setLiked } = useLibraryActions();
  const settings = useUserSettings().data;
  useEffect(() => {
    connectEqualizer(account);
    if (account && Platform.OS === 'ios' && !Platform.isTV) return followOutputPort(setOutputPort);
  }, [account]);
  useEffect(() => {
    if (account && settings) setEqualizerProfiles(account, settings.equalizerProfiles ?? []);
  }, [account, settings]);
  // Read when a command runs: following every file the caches keep would re-render the provider each time.
  const availability = useAvailabilityNow();
  const [playable] = useState<{ current: Availability | null }>(() => ({ current: availability }));
  playable.current = availability;
  const networkRef = useRef<PlaybackNetwork>('other');
  const qualityWifi = qualityFor(settings, 'wifi');
  const qualityCellular = qualityFor(settings, 'cellular');
  const adaptiveQuality = settings?.adaptiveQuality ?? true;
  // The format order picks which copy of an album plays, so a change resolves what is loaded again.
  const audioFormats = audioFormatsKey(settings?.audioFormats);
  // Cleanup runs after the new profile commits. Until its player opens, expose the
  // idle snapshot and inert controls, never the previous session's player.
  const [opened, setRuntime] = useState<(Runtime & { account: string; socket: typeof socket }) | null>(null);
  const runtime = opened && opened.account === account && opened.socket === socket && opened.api.external === external
    ? opened : null;
  const runtimeRef = useRef<Runtime | null>(null);
  runtimeRef.current = runtime;
  const stream = useRef({ qualityWifi, qualityCellular, adaptiveQuality, network: networkRef.current, audioFormats });
  stream.current = { qualityWifi, qualityCellular, adaptiveQuality, network: networkRef.current, audioFormats };
  // Follow network type without holding it in provider state, so initial resolution does not re-render the app tree.
  useEffect(() => {
    const mapType = (type: Network.NetworkStateType | undefined): PlaybackNetwork => (
      type === Network.NetworkStateType.CELLULAR ? 'cellular' : type === Network.NetworkStateType.WIFI ? 'wifi' : 'other'
    );
    const apply = (type: Network.NetworkStateType | undefined) => {
      const next = mapType(type);
      if (next === networkRef.current) return;
      networkRef.current = next;
      // The runtime compares against the previous settings object to detect a return to Wi-Fi.
      stream.current = { ...stream.current, network: next };
      runtimeRef.current?.updateStreamQuality();
    };
    let active = true;
    void Network.getNetworkStateAsync().then(state => { if (active) apply(state.type); }, () => undefined);
    const sub = Network.addNetworkStateListener(state => apply(state.type));
    return () => {
      active = false;
      sub.remove();
    };
  }, []);
  const normalization = settings?.normalization;
  const normalizationTarget = settings?.normalizationTarget;
  // Read through refs so the runtime outlives a new API client or store:
  // rebuilding it stops the music.
  const likesRef = useRef<ReadonlyMap<string, boolean>>(emptyLikes);
  const live = useRef({ account, downloads, cache, offline, api, tracks, setLiked, normalization, normalizationTarget });
  live.current = { account, downloads, cache, offline, api, tracks, setLiked, normalization, normalizationTarget };
  const onOffline = useRef<((offline: boolean) => void) | null>(null);
  useEffect(() => onOffline.current?.(offline), [offline]);
  // A heart changed, here or on another device: the lock screen's star follows.
  const onLikes = useRef<(() => void) | null>(null);
  // Only under CI's launch smoke test: starts the engine without a server.
  useEffect(runLaunchCheck, []);

  // Listen before enabling idle Play. This listener also bridges runtime replacements:
  // a car can request Play before the socket, device identity or engine is ready.
  const resume = useRef<CarPlayResume | null>(null);
  useEffect(() => {
    if (!account || !NowPlaying) return;
    const request = new CarPlayResume(holdOpen, () => live.current.offline);
    resume.current = request;
    const idlePlay = NowPlaying.addListener('onIdlePlay', () => {
      if (resume.current === request && live.current.account === account && getCarPlayState().connected) request.request();
    });
    let generation = getCarPlayState().generation;
    const sync = () => {
      const car = getCarPlayState();
      if (!car.connected || generation !== car.generation) request.cancel();
      generation = car.generation;
      void NowPlaying?.setCarPlayConnected(car.connected);
    };
    const stop = subscribeCarPlay(sync);
    sync();
    return () => {
      stop();
      void NowPlaying?.setCarPlayConnected(false);
      idlePlay.remove();
      request.cancel();
      resume.current = null;
    };
  }, [account, holdOpen]);
  const refreshCover = useRef<(() => void) | null>(null);
  useEffect(() => {
    resume.current?.check();
    if (!offline) refreshCover.current?.();
  }, [offline]);

  // Pre-warm device identity and native engine startup in parallel while restoring or
  // waiting for the realtime socket, reusing the same promises once playback starts.
  const warmupRef = useRef<Promise<[ClientDevice, boolean]> | null>(null);
  const warmRuntime = useCallback(() => {
    if (!warmupRef.current) {
      const pending = Promise.all([clientDevice(), startEngine()]);
      warmupRef.current = pending;
      void pending.catch(() => {
        if (warmupRef.current === pending) warmupRef.current = null;
      });
    }
    return warmupRef.current;
  }, []);
  useEffect(() => {
    if (account || auth.status === 'restoring') void warmRuntime();
  }, [account, auth.status, warmRuntime]);

  useEffect(() => {
    if ((!socket && !external) || !live.current.api || !account) return;
    const { tracks, api } = live.current;
    // What playback has to say shows in the player, in place of the artist (`playbackStatus`).
    const report = (notice: PlaybackNotice, options?: ReportOptions) => playbackStatus.report(notice, options);
    let cancelled = false;
    const closed = () => cancelled || live.current.account !== account;
    let teardown: (() => void) | undefined;
    // The engine starts off the JavaScript thread while the device id is read.
    void warmRuntime().then(async ([device]) => {
      if (closed()) return;
      // Expo starts volume observation asynchronously. A local file can load before its first event.
      if (SystemVolume?.refreshAvailability) {
        await SystemVolume.refreshAvailability().catch(() => undefined);
        if (closed()) return;
      }
      const send = (command: SessionCommand) => client.dispatch(command);
      const engine = createPlayerEngine({
        onInterrupted: entryId => {
          const { session, isActiveDevice } = client.getSnapshot();
          if (isActiveDevice && matchesCurrentEntry(session.current, entryId)) send({ type: 'pause' });
        },
        // Only the entry the call paused, and only if nothing has moved playback since.
        onResumed: entryId => {
          const { session, isActiveDevice } = client.getSnapshot();
          if (isActiveDevice && !session.playing && matchesCurrentEntry(session.current, entryId)) send({ type: 'play' });
        },
      });
      const stopAudioSession = connectAudioSession();
      const stopOutput = followOutputSettings(engine);
      const saved = loadSession(account);
      if (saved) tracks.prime(saved.tracks);
      // Keep the sender bound to this account through disposal, even if live.current
      // already points to the next account when the last play is submitted.
      const plays = external && ExternalPlays.forAccount(account, pendingPlaysItem(account), async play => {
        await external.report(play);
        if (play.state !== 'stopped' || closed()) return;
        void queryClient.invalidateQueries({ queryKey: queryKeys.history() });
        void queryClient.invalidateQueries({ queryKey: queryKeys.home(), refetchType: 'none' });
      });
      plays?.setOffline(live.current.offline);
      let configured = stream.current;
      const abr = new AdaptiveBitrate(qualityFor(configured, configured.network), configured.adaptiveQuality);
      const local = external && new LocalSessionTransport({
        restore: saved?.session,
        report: play => plays?.report(play),
        suggest: async trackId => {
          if (closed() || live.current.offline || !external.radio?.trackMix) return [];
          const { tracks: songs } = await external.radio.trackMix(trackId);
          if (closed()) return [];
          tracks.prime(songs);
          return playableSeeds(songs, 0, song => Boolean(playable.current?.canPlay(song))).seeds;
        },
      });
      const hasLocalFile = (id: string) => {
        const { downloads, cache } = live.current;
        return Boolean((downloads?.isDownloaded(id) || cache?.has(id)) && playable.current?.fileAllowed(id));
      };
      const client: SessionClient = new SessionClient({
        transport: local ?? createSocketTransport(socket!),
        device,
        restore: external ? undefined : saved?.session,
        reportIntervalMs: external ? 15_000 : undefined,
        onCollectionPlay: context => markPlayedOptimistically(queryClient, context),
        onDetachedEnded: reason => {
          const here = `This ${deviceNoun()}`;
          report({ message: reason === 'expired'
            ? `${here} was away for over a week, so it’s playing with your other devices again.`
            : `${here} is playing with your other devices again.` });
        },
        player: {
          engine: adaptivePlayback(engine, abr, () => performance.now(), () => client.forgetPlayback()),
          // Starting even a muted output activates AVAudioSession before the transfer.
          prepareHandoffPaused: Platform.OS === 'ios',
          baseUrl: serverUrl,
          canBoost: engine.canBoost,
          limiter: engine.limiter,
          // The server fetches Dolby Atmos on demand only for a device that decodes it (iOS's E-AC-3).
          atmosCapable: atmosCapable(supportedCodecs()),
          // On iOS, and Apple TV on routes with controllable output volume, the system
          // applies volume and the player stays at full volume.
          systemVolume: SystemVolume?.isAvailable?.() ?? (SystemVolume !== null),
          normalization: live.current.normalization,
          normalizationTarget: live.current.normalizationTarget,
          onLoadError: (entry, error, willRetry) => loadFailed(entry, error, willRetry),
          onEngineError: (entry, message) => failed(entry.id, message),
          // Evict any cached stream (and recheck downloads) from an earlier format before `resolvePlayback` loads a newly fetched entry.
          onEntryReady: trackIds => {
            live.current.cache?.forget(trackIds);
            live.current.downloads?.recheck(trackIds);
          },
          canPreload: id => playable.current?.fileAllowed(id) ?? false,
          resolvePlayback: async entry => {
            const connecting = client.getSnapshot().connection !== 'online';
            // Downloads and the streaming cache read their indexes off the JavaScript thread at
            // launch; a song started meanwhile still plays from its file.
            await Promise.all([live.current.downloads?.ready, live.current.cache?.ready]);
            if (closed()) throw new Error('Playback closed');
            const { downloads, cache, api, offline } = live.current;
            return resolvePlayback(entry, abr.quality, {
              fileAllowed: id => playable.current?.fileAllowed(id) ?? false,
              downloaded: (trackId, any) => downloads?.playback(trackId, any) ?? null,
              cached: (trackId, quality, any) => cache?.playback(trackId, quality, any) ?? null,
              server: (item, quality) => {
                if (!api || closed()) return Promise.reject(new Error('Signed out'));
                if (external && offline) return Promise.reject(new ApiError(0, 'network_error', 'Server unreachable'));
                return api.streaming.playback(item.trackId, { albumId: item.albumId ?? undefined, quality, ...playbackRequest() })
                  .then(descriptor => {
                    if (closed()) throw new Error('Playback closed');
                    // When a local copy skipped for a re-check still matches file and profile, play it locally without re-downloading.
                    const kept = downloads?.confirm(item.trackId, descriptor)
                      ?? cache?.confirm(item.trackId, quality, descriptor);
                    if (kept) return kept;
                    // The native engine keeps what it streams, under the key the cache gives the stream.
                    return { ...descriptor, cacheKey: cache?.streamKey(item, quality, descriptor) ?? null };
                  });
              },
            }, offline || (connecting && hasLocalFile(entry.trackId)));
          },
        },
      });
      const updateStreamQuality = () => {
        const next = stream.current;
        const formatsChanged = configured.audioFormats !== null && next.audioFormats !== null && configured.audioFormats !== next.audioFormats;
        const reset = (next.network === 'wifi' && configured.network !== 'wifi')
          || configured.qualityWifi !== next.qualityWifi || configured.qualityCellular !== next.qualityCellular;
        configured = next;
        const changed = abr.configure(qualityFor(next, next.network), next.adaptiveQuality);
        if (reset && !changed) abr.reset();
        if (reset || changed || formatsChanged) client.forgetPlayback();
      };
      // Seeks from the app and the lock screen alike: one made while the server fetches the song waits for it.
      const seeks = new PendingSeek(client);

      // The entry and summary on the lock screen, to notice when that summary is replaced.
      let shown: { entryId: string; track: TrackSummary } | null = null;
      const trackOf = (entryId: string) => {
        const { session, queue } = client.getSnapshot();
        const entry = findEntry({ ...session, ...queue }, entryId);
        return (entry && tracks.peek(entry.trackId, entry.albumId)) ?? (shown?.entryId === entryId ? shown.track : undefined);
      };
      const carPlayResume = resume.current;
      const privateCovers = external && engine.androidNowPlaying ? new AndroidArtwork(() => nowPlaying.refresh()) : null;
      const coverUri = (track: TrackSummary): string | undefined => {
        const art = track.album?.artwork;
        const kept = art && (live.current.downloads?.artworkUri(art.id) ?? live.current.cache?.artworkUri(art.id));
        const url = art && !kept ? artworkUrl(serverUrl, art, lockScreenArtSize) : undefined;
        if (art && url) return privateCovers ? privateCovers.uri(art.id, url) : url;
        // No remote cover needed. Stop any pending retry for the previous notification.
        privateCovers?.clear();
        return kept ?? undefined;
      };
      const describe = (entry: QueueEntry, track: TrackSummary) => ({
        title: track.title,
        artist: track.artistCredit,
        album: track.album?.title,
        artworkUrl: coverUri(track),
        durationMs: entry.durationMs || track.durationMs,
      });

      // A lock-screen or headset command supersedes a song still being looked up.
      const transport = (command: SessionCommand) => {
        carPlayResume?.cancel();
        cancelPendingPlay(api);
        return send(command);
      };
      const nowPlaying = connectNowPlaying(engine, entryId => {
        const { session, queue } = client.getSnapshot();
        const entry = findEntry({ ...session, ...queue }, entryId);
        const track = entry && tracks.get(entry.trackId, entry.albumId);
        shown = track ? { entryId, track } : null;
        if (!track) return null;
        return describe(entry, track);
      }, {
        snapshot: () => client.getSnapshot(),
        carPlayConnected: () => getCarPlayState().connected,
        onHide: () => {
          shown = null;
          privateCovers?.clear();
        },
        onPlay: () => {
          const snapshot = client.getSnapshot();
          if (engine.androidNowPlaying) {
            if (snapshot.isActiveDevice || !snapshot.session.activeDeviceId) transport({ type: 'play', playHere: true });
            return;
          }
          if (getCarPlayState().connected) return carPlayResume?.request();
          if (snapshot.isActiveDevice || !snapshot.session.activeDeviceId) transport({ type: 'play' });
        },
        onPause: () => transport({ type: 'pause' }),
        onNext: () => transport({ type: 'next' }),
        onPrevious: () => transport({ type: 'previous' }),
        onSeek: positionMs => seeks.seek(positionMs),
        onShuffle: value => send({ type: 'setShuffle', value, seed: randomSeed() }),
        onRepeat: value => send({ type: 'setRepeat', value }),
        favoriteFor: entryId => favoriteState(trackOf(entryId), likesRef.current),
        // The in-app heart's path: shown at once, sent (or queued offline), set back with a
        // failure on the heart if the server refuses. The app may be in the background; it still runs.
        onFavorite: (entryId, saved) => {
          const track = trackOf(entryId);
          if (track) live.current.setLiked('track', track.id, saved, track.title);
        },
      });
      onLikes.current = nowPlaying.refreshFavorite;
      const stopWaiting = tracks.subscribe(() => {
        if (nowPlaying.waitingForItem) {
          nowPlaying.refresh();
          return;
        }
        if (!shown) return;
        // A summary fetched again (a song the server just fetched gained its cover) replaces it.
        const { session, queue } = client.getSnapshot();
        const entry = findEntry({ ...session, ...queue }, shown.entryId);
        const latest = entry && tracks.peek(entry.trackId, entry.albumId);
        if (latest && latest !== shown.track) nowPlaying.refresh();
        else nowPlaying.refreshFavorite();
      });

      // While this phone is actively playing, keep its audio session held across
      // preparing -> ready -> resolvePlayback -> load and retry gaps so iOS does not
      // deactivate AVAudioSession or suspend the backgrounded app (e.g. in CarPlay).
      let holdingAudioSession = false;
      let holdingBackgroundTime: string | null = null;
      const expiration = NowPlaying?.addListener('onBackgroundTimeExpired', ({ entryId }) => {
        if (holdingBackgroundTime === entryId) holdingBackgroundTime = null;
      });
      const holdWhilePlaying = () => {
        const hold = backgroundHoldState(client.getSnapshot(), engine.getStatus());
        if (hold.audioSession !== holdingAudioSession) {
          holdingAudioSession = hold.audioSession;
          engine.holdAudioSession(hold.audioSession);
        }
        nowPlaying.hold(hold.entryId);
        const loadingEntry = hold.backgroundTime ? hold.entryId : null;
        if (loadingEntry !== holdingBackgroundTime) {
          holdingBackgroundTime = loadingEntry;
          void NowPlaying?.holdBackgroundTime(loadingEntry);
        }
      };
      const stopCarPlay = subscribeCarPlay(holdWhilePlaying);
      // Retry a missed cover even when reconnecting did not replace the track summary.
      refreshCover.current = () => { if (shown) nowPlaying.refresh(); };
      const stopHolding = client.subscribe(holdWhilePlaying);
      const stopHoldingEngine = engine.subscribe(holdWhilePlaying);

      // A server fetch can add an album and cover. Opening a local copy while disconnected
      // also changes the current entry to ready, but there is no new server summary.
      const stopRefreshing = refreshFetchedTracks(client, {
        refresh: (trackId, albumId) => {
          if (!live.current.offline && client.getSnapshot().connection === 'online') tracks.refresh(trackId, albumId);
        },
      });

      // What to say when the server could not fetch songs, worded as on the web (`createNoticeReporter`).
      const notices = createNoticeReporter({
        failureOf: trackId => client.failureOf(trackId),
        titleOf: (trackId, albumId) => tracks.get(trackId, albumId)?.title,
        status: playbackStatus,
      });
      notices(client.getSnapshot());
      const stopWatching = client.subscribe(() => notices(client.getSnapshot()));
      const stopSeeking = client.subscribe(() => seeks.update());
      const loading = watchLoading(client, engine);
      const systemVolume = SystemVolume;
      const stopVolume = systemVolume ? syncSystemVolume({
        system: {
          get: () => systemVolume.getVolume(),
          set: volume => void systemVolume.setVolume(volume).catch(() => undefined),
          subscribe: listener => {
            const subscription = systemVolume.addListener('onVolumeChange', ({ volume }) => listener(volume));
            return () => subscription.remove();
          },
          isAvailable: () => systemVolume.isAvailable?.() ?? true,
          subscribeAvailability: listener => {
            const subscription = systemVolume.addListener('onAvailabilityChange', ({ available }) => listener(available));
            return () => subscription.remove();
          },
        },
        session: client,
        deviceId: device.id,
        send,
        onAvailabilityChange: available => client.setSystemVolume(available),
      }) : () => undefined;

      // A file that will not play is skipped. When the next one fails as well, the
      // connection is the likelier cause, so playback pauses instead.
      let lastSkip = -Infinity;
      // Offline, only downloads and cached tracks can play. Said once per spell offline.
      let toldOffline = false;
      /**
       * Moves past an entry that can't be streamed offline, straight to the next download
       * in one command (walking there with `next` replays every step), or pauses when
       * there is none. False when the current entry is a download, which plays anyway.
       */
      const skipToDownload = (pauseIfNone: boolean) => {
        const { session, queue, isActiveDevice } = client.getSnapshot();
        const current = session.current;
        if (!isActiveDevice || !session.playing || !current) return false;
        if (!current.blocked && current.state !== 'failed' && hasLocalFile(current.trackId)) {
          if (current.state === 'preparing') client.playLocalFile(current.id);
          return false;
        }
        const target = nextDownloaded({ ...queue, ...session }, hasLocalFile);
        if (!target && !pauseIfNone) return false;
        // With nothing left to play, the song itself can't: an aside about it (`PlaybackStatus`).
        if (!toldOffline) {
          report(
            { message: target ? 'Skipped songs that aren’t downloaded or cached.' : 'Only downloaded or cached songs play offline.' },
            target ? undefined : { lasting: true, aside: true, entryId: current.id },
          );
        }
        // A transient network error can skip a song without ever entering offline mode.
        toldOffline = live.current.offline;
        send(target ? { type: 'playQueueEntry', entryId: target.id } : { type: 'pause' });
        return true;
      };
      // A restored local queue has no server snapshot to replace its saved heart and cover.
      // Show the saved copy immediately and refresh only the current entry when reachable.
      const refreshCurrent = () => {
        if (!external) return;
        const { current } = client.getSnapshot().session;
        if (current) tracks.refresh(current.trackId, current.albumId);
      };
      onOffline.current = offline => {
        plays?.setOffline(offline);
        if (!offline) {
          refreshCurrent();
          local?.retrySuggestions();
          toldOffline = false;
          playbackStatus.reconnected();
          return;
        }
        // The server can't finish fetching a song for a phone it can't reach.
        const { session } = client.getSnapshot();
        if (session.playing && session.current?.state === 'preparing') skipToDownload(true);
      };
      const stopPreparing = client.subscribe(() => {
        const { session } = client.getSnapshot();
        if (live.current.offline && session.playing && session.current?.state === 'preparing') skipToDownload(true);
      });

      const failed = (entryId: string | null | undefined, message: string) => {
        const { session, queue, connection, isActiveDevice } = client.getSnapshot();
        // A muted handoff receiver reports preparation failure through SessionClient.
        // Its engine can hold the exact entry still playing on the source.
        if (!isActiveDevice || !session.playing) return;
        if (!matchesCurrentEntry(session.current, entryId) || (live.current.offline && skipToDownload(true))) return;
        const title = tracks.get(session.current.trackId, session.current.albumId)?.title;
        const notice = title ? { message: `Couldn’t play “${title}”`, detail: message } : { message };
        if (connection === 'online' && hasNextPlayable({ ...session, ...queue }) && Date.now() - lastSkip > errorSkipWindowMs) {
          lastSkip = Date.now();
          report(notice);
          send({ type: 'next' });
        } else {
          report(notice, { lasting: true, entryId: session.current.id });
          send({ type: 'pause' });
        }
      };
      const loadFailed: NonNullable<SessionPlayer['onLoadError']> = (entry, error, willRetry) => {
        if (!willRetry) return failed(entry.id, refusalMessage(error));
        // A stream the phone can't reach: offline, a download plays instead. Otherwise
        // the client keeps trying, so a short drop resumes where it was.
        if (error instanceof ApiError && error.status === 0 && client.getSnapshot().session.current?.id === entry.id) {
          skipToDownload(live.current.offline);
        }
      };

      let saveTimer: ReturnType<typeof setTimeout> | undefined;
      const saveSession = sessionSaver(account, client, tracks);
      const save = () => {
        clearTimeout(saveTimer);
        saveTimer = undefined;
        saveSession();
      };
      const scheduleSave = () => { saveTimer ??= setTimeout(save, saveDelayMs); };
      const stopSaving = client.subscribe(scheduleSave);
      const stopSavingSummaries = external ? tracks.subscribe(scheduleSave) : undefined;
      const stopFlushing = onBackgroundFlush(save);
      // In the background the socket stays open only while this phone plays (`BackgroundPresence`).
      // A phone still loading a song it was told to play, or stuck on one, counts as playing:
      // closed, its socket would let the server give up on it and pause everyone's session
      // while it could still start the song.
      const followPlaying = () => {
        const { isActiveDevice, session } = client.getSnapshot();
        setPlayingHere(isActiveDevice && (session.playing || engine.isTryingToPlay()));
      };
      const stopFollowing = client.subscribe(followPlaying);
      const stopFollowingEngine = engine.subscribe(followPlaying);

      const android = engine.androidNowPlaying;
      android?.attachMediaSession(account);
      const stopVisualizer = socket ? offerVisualizer(socket, NativeAudio, engine, {
        serverNow: () => client.serverNow(),
        getRate: () => client.getSnapshot().session.rate ?? 1,
        getFileId: () => client.getSnapshot().signal?.fileId,
        resyncClock: () => client.resyncClock(),
        subscribeEngine: listener => engine.subscribe(() => listener()),
      }) : undefined;
      client.start();
      const stopResume = carPlayResume?.follow(client);
      if (saved && !live.current.offline) refreshCurrent();
      const stopRecent = android && followRecentSession(android, account, client, tracks, describe);
      followPlaying();
      holdWhilePlaying();
      setRuntime({
        account, socket, client, api, device, engine, loading, seeks, isOffline: () => live.current.offline, hasLocalFile, updateStreamQuality,
        boosts: engine.canBoost && engine.limiter, equalizer: engine.equalizer === true,
        crossfade: engine.crossfade === true,
      });
      teardown = () => {
        // Saved for the account as it leaves (sign-out or a switch keeps what it saved), so
        // opening it again offline finds the queue as it was.
        const leaving = client.getSnapshot();
        if (saveTimer !== undefined || external || (leaving.isActiveDevice && leaving.session.playing)) save();
        stopFlushing();
        stopFollowing();
        stopFollowingEngine();
        setPlayingHere(false);
        stopSaving();
        stopSavingSummaries?.();
        stopPreparing();
        stopHolding();
        stopHoldingEngine();
        stopRefreshing();
        if (holdingAudioSession) {
          holdingAudioSession = false;
          engine.holdAudioSession(false);
        }
        expiration?.remove();
        if (holdingBackgroundTime) void NowPlaying?.holdBackgroundTime(null);
        stopAudioSession();
        stopOutput();
        onOffline.current = null;
        onLikes.current = null;
        stopWatching();
        stopSeeking();
        playbackStatus.clear();
        loading.dispose();
        stopVolume();
        stopWaiting();
        stopCarPlay();
        refreshCover.current = null;
        stopResume?.();
        stopRecent?.();
        stopVisualizer?.();
        android?.detachMediaSession();
        nowPlaying.disconnect();
        privateCovers?.clear();
        client.dispose();
        engine.dispose?.();
      };
    }, () => undefined);
    return () => {
      cancelled = true;
      teardown?.();
      setRuntime(null);
    };
  }, [account, external, holdOpen, queryClient, serverUrl, setPlayingHere, socket, warmRuntime]);

  // Artist blocks and explicit settings can change without a download or queue update.
  // DownloadsProvider keeps the viewer stable until its playback permissions change.
  const viewer = availability?.viewer;
  const previousViewer = useRef(viewer);
  useEffect(() => {
    if (viewer !== previousViewer.current) {
      previousViewer.current = viewer;
      runtime?.client.forgetPlayback();
    }
  }, [runtime, viewer]);

  // Where a track plays from changed: resolve entries again.
  useEffect(() => {
    if (runtime && downloads) return downloads.onFilesChanged(() => runtime.client.forgetPlayback());
  }, [downloads, runtime]);

  // The streaming cache fetches what the session plays next, and has the client forget a track whose file came or went.
  useEffect(() => {
    if (runtime && cache) return followSession(cache, runtime.client);
  }, [cache, runtime]);

  useEffect(() => runtime?.updateStreamQuality(), [runtime, qualityWifi, qualityCellular, adaptiveQuality, audioFormats]);

  useEffect(() => {
    if (runtime && normalization) runtime.client.setNormalization(normalization);
  }, [normalization, runtime]);
  useEffect(() => {
    if (runtime && normalizationTarget !== undefined) runtime.client.setNormalizationTarget(normalizationTarget);
  }, [normalizationTarget, runtime]);

  return <RuntimeContext.Provider value={runtime}>
    <AvailabilityContext.Provider value={playable}>
      <LikeChangesSync likesRef={likesRef} onLikesRef={onLikes} />
      {children}
    </AvailabilityContext.Provider>
  </RuntimeContext.Provider>;
}

/** What the server said when it refused to serve a track. */
function refusalMessage(error: unknown): string {
  if (error instanceof ApiError && (error.status === 404 || error.status === 410)) return 'The server couldn’t find this track.';
  return 'The server wouldn’t play this track.';
}

function useSnapshot(): SessionClientSnapshot {
  const runtime = useContext(RuntimeContext);
  return useSyncExternalStore(useShownSubscription(runtime?.client.subscribe ?? noSubscription), runtime?.client.getSnapshot ?? idleSnapshot);
}

function createActions(runtime: Runtime | null, availability: AvailabilityRef) {
  const send = (command: SessionCommand) => {
    if (!runtime) return;
    if (command.type === 'enqueue') {
      // The reducer refuses the whole addition when it won't fit, but dispatch still returns
      // an id. Don't announce success or advance/remove a song on the strength of that id.
      const { queue } = runtime.client.getSnapshot();
      if (command.tracks.length > COMMAND_TRACK_LIMIT) {
        playbackStatus.report({ message: 'Too many songs to queue at once', detail: `Add up to ${COMMAND_TRACK_LIMIT.toLocaleString()} songs at a time.` });
        return null;
      }
      if (queuedCount(queue) + command.tracks.length > QUEUE_LIMIT) {
        playbackStatus.report({ message: 'Not enough room in the queue', detail: 'Remove some songs and try again.' });
        return null;
      }
    }
    // A later explicit transport choice supersedes a slow collection. Enqueuing,
    // reshuffling and changing the volume can still happen while it loads.
    switch (command.type) {
      case 'playTracks': case 'continueFrom': case 'playQueueEntry':
      case 'next': case 'previous': case 'pause': case 'play':
        cancelPendingPlay(runtime.api);
    }
    return runtime.client.dispatch(command);
  };
  const session = () => (runtime?.client.getSnapshot() ?? idle).session;
  const canPlay = (track: TrackSummary) => availability.current?.canPlay(track) ?? false;
  const keepBlocked = (track: TrackSummary) => {
    const viewer = availability.current?.viewer;
    return isTrackBlocked(track, viewer) && playableIfUnblocked(track, viewer);
  };
  // Offline, canPlay only admits files on this device. A stale catalog entry mustn't
  // make the engine wait for a server update before it opens the file.
  const seedState = (prepare = false, playHere = false): QueueSeed['state'] => {
    if (runtime && availability.current?.offline) {
      const current = session();
      if (playHere || !isRemote(current, runtime.device.id)) return 'ready';
    }
    return prepare ? 'preparing' : undefined;
  };
  const enqueue = (tracks: readonly TrackSummary[], placement: 'next' | 'last'): string | null => {
    // Read one extra eligible song so the capacity check can reject the whole edit.
    const { seeds } = playableSeeds(tracks, 0, canPlay, tracks.length > 1 ? keepBlocked : undefined, seedState(), COMMAND_TRACK_LIMIT + 1);
    return seeds.length ? (send({ type: 'enqueue', tracks: seeds, placement }) ?? null) : null;
  };
  /** Sends a queue edit and, where the server can take it back, says so in the player with Undo. */
  const undoable = (command: SessionCommand, notice: PlaybackNotice) => {
    const commandId = send(command);
    if (!commandId || !runtime?.client.getSnapshot().canUndo) return commandId;
    const id = playbackStatus.report({ ...notice, action: { label: 'Undo', run: () => {
      playbackStatus.withdraw(id);
      send({ type: 'undo', commandId });
    } } });
    return commandId;
  };
  // `playHere` makes this phone the output in the same command that starts the new audio.
  const startHere = (command: StartHereCommand) => {
    if (!runtime || !send({ ...command, playHere: true })) return false;
    // A command id alone doesn't mean the reducer could play the requested entry.
    const { session, isActiveDevice, connection } = runtime.client.getSnapshot();
    const entry = session.current;
    if (!isActiveDevice || !session.playing || !entry || entry.blocked || entry.state === 'failed') return false;
    if (command.type === 'playQueueEntry' && entry.id !== command.entryId) return false;
    // A car can select a local song before the socket's hello or the offline timer.
    if (connection !== 'online' && runtime.hasLocalFile(entry.trackId)) {
      runtime.client.playLocalFile(entry.id);
    }
    return true;
  };
  const tracksCommand = (tracks: readonly TrackSummary[], { start, shuffle, context, prepare }: PlayOptions, playHere = false) => {
    const byName = start !== undefined && !shuffle;
    if (byName && (!tracks[start] || !canPlay(tracks[start]!))) return null;
    const { seeds, startIndex } = playableSeeds(tracks, start, canPlay, keepBlocked, seedState(prepare, playHere), COMMAND_TRACK_LIMIT);
    if (!seeds.length) return null;
    return {
      type: 'playTracks', tracks: seeds, seed: randomSeed(), shuffle, context: context ?? null,
      startIndex: shuffle && start === undefined ? undefined : startIndex,
      // A row names its song; a header's Play or Shuffle can skip an unavailable first song.
      startedFrom: byName ? 'song' : 'collection',
    } satisfies SessionCommand;
  };
  return {
    playPause: () => send({ type: session().playing ? 'pause' : 'play' }),
    play: () => send({ type: 'play' }),
    pause: () => send({ type: 'pause' }),
    /** Seeks now, or once the server has fetched the current song (`PendingSeek`). */
    seek: (positionMs: number) => runtime?.seeks.seek(Math.max(0, positionMs)),
    next: () => send({ type: 'next' }),
    previous: () => send({ type: 'previous' }),
    /** Back to the song before, however far into this one; nothing when there is none. */
    previousTrack: () => send({ type: 'previous', restart: false }),
    setVolume: (deviceId: string, value: number) => send({ type: 'setVolume', deviceId, value: Math.min(1, Math.max(0, value)) }),
    /** Moves playback to `deviceId`, which carries on from the current position. */
    transfer: (deviceId: string) => send({ type: 'transfer', deviceId }),
    /** Takes this phone out of the shared session into one of its own. Resolves once the server has answered. */
    detach: (): Promise<SessionMoveResult> => runtime?.client.detach() ?? Promise.resolve({ ok: false, error: 'offline' }),
    /** Puts this phone back in the shared session; `bringQueue` makes the shared session what it was playing. */
    attach: (options?: { bringQueue?: boolean }): Promise<SessionMoveResult> =>
      runtime?.client.attach(options) ?? Promise.resolve({ ok: false, error: 'offline' }),
    toggleShuffle: () => send({ type: 'setShuffle', value: !session().shuffle, seed: randomSeed() }),
    cycleRepeat: () => send({ type: 'setRepeat', value: nextRepeat(session().repeat) }),
    setRepeat: (value: RepeatMode) => send({ type: 'setRepeat', value }),
    toggleAutoplay: () => send({ type: 'setAutoplay', value: !session().autoplay }),
    /** Sets the session's sleep timer, which stops whichever device plays; null turns it off. */
    setSleepTimer: (timer: SleepTimerRequest | null) => send({ type: 'setSleepTimer', timer }),
    /**
     * Replaces the queue with the playable tracks of a list, starting at `start` (an
     * index into `tracks`). `shuffle` left out keeps the session's shuffle setting.
     */
    playTracks: (tracks: readonly TrackSummary[], options: PlayOptions = {}) => {
      const command = tracksCommand(tracks, options);
      if (command) send(command);
    },
    /** Starts, manages or ends a listening session. Resolves once the server has answered. */
    jam: (request: JamRequest): Promise<JamResult> => runtime?.client.jam(request) ?? Promise.resolve({ ok: false, error: 'offline' }),
    /** Explicit selections in the car or through Siri belong on this phone. */
    playHere: (tracks: readonly TrackSummary[], options: PlayOptions = {}) => {
      const command = tracksCommand(tracks, options, true);
      return Boolean(command && startHere(command));
    },
    playQueueEntryHere: (entryId: string, track: TrackSummary) => {
      if (!runtime) return false;
      const { queue, session: current } = runtime.client.getSnapshot();
      const entry = [...queue.manual, ...queue.queue, ...queue.autoplayQueue].find(entry => entry.id === entryId);
      return Boolean(entry && entry.trackId === track.id && !entry.blocked && canPlay(track) && entry.state !== 'failed' && (current.autoplay || !queue.autoplayQueue.includes(entry))
        && startHere({ type: 'playQueueEntry', entryId }));
    },
    resumeHere: () => {
      if (!runtime) return false;
      const { session: current, queue } = runtime.client.getSnapshot();
      if (current.playing && current.activeDeviceId !== runtime.device.id) return false;
      const entry = current.current;
      if (entry && !entry.blocked && entry.state !== 'failed') {
        if (runtime.isOffline() && !runtime.hasLocalFile(entry.trackId)) return false;
      } else if (runtime.isOffline() ? !nextDownloaded({ ...current, ...queue }, runtime.hasLocalFile) : !hasNextPlayable({ ...current, ...queue })) {
        return false;
      }
      return startHere({ type: 'play' });
    },
    /** Plays one track now and keeps the queue: it goes to the front, then playback moves to it. */
    playNow: (track: TrackSummary) => {
      if (!enqueue([track], 'next')) return null;
      return send({ type: 'next' }) ?? null;
    },
    /** A blocked but otherwise playable song still occupies a place in a collection's queue. */
    countsForQueue: (track: TrackSummary) => canPlay(track) || keepBlocked(track),
    enqueue,
    playQueueEntry: (entryId: string) => send({ type: 'playQueueEntry', entryId }),
    removeFromQueue: (entryId: string) => send({ type: 'removeFromQueue', entryId }),
    /**
     * Takes an entry out of the queue (or the queue's history, `from`) as the listener asked,
     * offering Undo. `title`: the song's, for the line.
     */
    removeWithUndo: (entryId: string, title?: string, from: 'queue' | 'history' = 'queue') => {
      const message = from === 'history' ? 'Removed from history' : 'Removed from queue';
      undoable({ type: 'removeFromQueue', entryId }, title ? { message, detail: title } : { message });
    },
    /**
     * Moves an entry within its list, or into another of Next in queue (`manual`), Next from
     * (`queue`) and the suggestions (`autoplayQueue`) with `toList`. `undo`: what the line with
     * Undo on the player says, for a move the listener should be able to take back.
     */
    moveInQueue: (entryId: string, toIndex: number, toList?: QueueMoveList, undo?: PlaybackNotice) => {
      const command: SessionCommand = { type: 'moveInQueue', entryId, toIndex: Math.max(0, toIndex), ...toList ? { toList } : {} };
      return undo ? undoable(command, undo) : send(command);
    },
    /**
     * Plays an entry of the queue next: one of Next in queue moves to its front; one of another
     * list (`joins`: the rest of the context, a suggestion) moves into Next in queue.
     */
    promote: (entry: QueueEntry, track: TrackSummary | undefined, joins: boolean) => {
      if (!joins) return send({ type: 'moveInQueue', entryId: entry.id, toIndex: 0 }) ?? null;
      if (entry.blocked) return null;
      const enqueued = track ? enqueue([track], 'next') : send({
        type: 'enqueue', tracks: [{ trackId: entry.trackId, albumId: entry.albumId, durationMs: entry.durationMs }], placement: 'next',
      });
      if (!enqueued) return null;
      return send({ type: 'removeFromQueue', entryId: entry.id }) ?? null;
    },
    /**
     * Loads songs again from the server the next time they start (every song, or one track's),
     * for when the copy they play from changed: the user picked another version. What plays now goes on.
     */
    forgetPlayback: (trackId?: string, options?: { reloadCurrent?: boolean; albumId?: string }) => runtime?.client.forgetPlayback(trackId, options),
    clearHistory: () => send({ type: 'clearHistory' }),
    clearQueue: () => {
      if ((runtime?.client.getSnapshot() ?? idle).queue.manual.length) undoable({ type: 'clearQueue' }, { message: 'Queue cleared' });
      else send({ type: 'clearQueue' });
    },
    /**
     * Makes `tracks` (from `context`) what plays after the song playing, which is `tracks[index]`,
     * without stopping it: "Continue from here" on that song's row in another list.
     */
    continueFrom: (tracks: readonly TrackSummary[], index: number, context: PlaybackContext) => {
      const current = session();
      if (tracks[index]?.id !== current.current?.trackId) return;
      // The row's own song plays already, whatever the list's others are.
      const { seeds, startIndex } = playableSeeds(tracks, index, track => track === tracks[index] || canPlay(track), keepBlocked, seedState(), COMMAND_TRACK_LIMIT);
      if (seeds.length) send({ type: 'continueFrom', tracks: seeds, index: startIndex, seed: randomSeed(), context });
    },
    /**
     * Restarts `trackId` from the beginning when it is the current song (playing or paused),
     * keeping the queue; false when it is not (or it failed), so the tap plays it instead. A row
     * of another list than the one playing (`context`) plays that list from the song instead.
     */
    restartIfCurrent: (trackId: string, context?: PlaybackContext) => {
      const action = currentRowRestart(runtime?.client.getSnapshot() ?? idle, runtime?.device.id, trackId, context);
      if (!action) return false;
      // If the connection dropped during preparation, let the row open the
      // downloaded file. Seeking the unprepared entry would keep waiting.
      if (session().current?.state === 'preparing' && seedState() === 'ready') return false;
      if (runtime) cancelPendingPlay(runtime.api);
      runtime?.seeks.seek(0);
      if (action === 'restart-and-play') send({ type: 'play' });
      return true;
    },
  };
}

export function usePlaybackSpeed() {
  const runtime = useContext(RuntimeContext);
  const rate = useSessionValue(({ session }) => session.rate);
  const available = useSessionValue(snapshot => snapshot.canSetRate);
  return { rate, available, setRate: (value: number) => runtime?.client.dispatch({ type: 'setRate', rate: value }) };
}

export type PlaybackActions = ReturnType<typeof createActions>;

/**
 * The session as the screens show it: the current entry and its track, the queue, the
 * devices, and the commands. Position is not included; `usePosition` reads it.
 */
export function usePlaybackState() {
  const runtime = useContext(RuntimeContext);
  const localOnly = Boolean(useSignedInApi()?.external);
  const snapshot = useSnapshot();
  const { session, queue, devices, away } = snapshot;
  const current = session.current;
  const track = useTrack(current?.trackId, current?.albumId);
  const actions = usePlaybackActions();
  const device = runtime?.device;
  const rows = useDeviceRows(device, devices, session.activeDeviceId, session.playing, away);
  const output = outputDevice(rows);
  return {
    session,
    queue,
    current,
    track,
    /** The current entry's length, from the session or, while it is unknown there, the track. */
    durationMs: current?.durationMs || track?.durationMs || 0,
    connection: snapshot.connection,
    // Keep this output for system volume, AirPlay and Bluetooth. Only Squirmy exposes
    // the list of session devices that can take playback over.
    devices: localOnly ? [] : rows,
    output,
    volume: session.volumes[output.id] ?? 1,
    /** Another device plays; this phone only controls it. */
    remote: isRemote(session, device?.id ?? ''),
    /** This phone plays its own session, apart from the user's other devices. */
    detached: snapshot.detached,
    /** This phone can play separately: hide the control otherwise. */
    canDetach: snapshot.canDetach,
    /** The listening session this account is hosting, if any. */
    jam: session.jam,
    /** The server can listen together: offer it. */
    canJam: snapshot.canJam,
    /** Every device the user has connected, the detached ones included, for the "Playing separately" group. */
    allDevices: devices,
    thisDeviceId: device?.id ?? '',
    /** What the device playing says it plays: the file, the stream and normalization (see `SessionClientSnapshot.signal`). */
    signal: snapshot.signal,
    actions,
  };
}

/** The user's devices as the device sheet and the player list them, this one included. */
function useDeviceRows(
  device: ClientDevice | undefined, devices: SessionClientSnapshot['devices'], activeDeviceId: string | null, playing: boolean,
  away: SessionClientSnapshot['away'],
) {
  const route = useAudioRoute();
  return useMemo(() => {
    const self: DeviceInfo = {
      id: device?.id ?? '', name: device?.name ?? deviceNoun(),
      kind: device?.kind ?? deviceKind(), canPlay: true, isActive: false, isCurrent: true,
      // Its own row never says how long it has been quiet.
      lastSeenAt: 0,
    };
    return deviceRows(devices, self, { activeDeviceId, playing, away, onTv: Platform.isTV, onTablet: deviceNoun() === 'tablet', route: Platform.isTV ? null : route });
  }, [activeDeviceId, away, device, devices, playing, route]);
}

/**
 * Where playback sounds, as `usePlaybackState` has it, read narrowly: a song change, a seek or
 * a queue edit does not re-render the caller.
 */
export function usePlaybackOutput() {
  const runtime = useContext(RuntimeContext);
  const deviceId = runtime?.device.id ?? '';
  const devices = useSessionValue(snapshot => snapshot.devices);
  const activeDeviceId = useSessionValue(({ session }) => session.activeDeviceId);
  const playing = useSessionValue(({ session }) => session.playing);
  const away = useSessionValue(snapshot => snapshot.away);
  const output = outputDevice(useDeviceRows(runtime?.device, devices, activeDeviceId, playing, away));
  return {
    output,
    volume: useSessionValue(({ session }) => session.volumes[output.id] ?? 1),
    /** Another device plays; this phone only controls it. */
    remote: isRemote({ activeDeviceId }, deviceId),
    /** This phone plays its own session, apart from the user's other devices. */
    detached: useSessionValue(snapshot => snapshot.detached),
  };
}

/** The current entry's id, or null when nothing is loaded. */
export function useCurrentEntryId(): string | null {
  return useSessionValue(({ session }) => session.current?.id ?? null);
}

/** Whether the song playing is one of Autoplay's suggestions rather than the context's. */
export function useCurrentFromAutoplay(): boolean {
  return useSessionValue(({ session }) => session.current?.autoplay === true);
}

/** Whether the song playing was queued by hand (Play next, Add to queue) rather than coming from the context. */
export function useCurrentFromManual(): boolean {
  return useSessionValue(({ session }) => session.fromManual);
}

/** The current entry's track, once its summary has loaded; re-renders only when that changes. */
export function useCurrentTrack(): TrackSummary | undefined {
  const trackId = useSessionValue(({ session }) => session.current?.trackId);
  const albumId = useSessionValue(({ session }) => session.current?.albumId);
  return useTrack(trackId, albumId);
}

/** The queue half of the session (history, Up next, Autoplay), which keeps its identity while it is unchanged. */
export function useSessionQueue(): SessionClientSnapshot['queue'] {
  return useSessionValue(snapshot => snapshot.queue);
}

/** The session's play order settings and what it plays from, as the queue shows them. */
export function usePlaybackModes() {
  const shuffle = useSessionValue(({ session }) => session.shuffle);
  const repeat = useSessionValue(({ session }) => session.repeat);
  const autoplay = useSessionValue(({ session }) => session.autoplay);
  const context = useSessionValue(({ session }) => session.context);
  return useMemo(() => ({ shuffle, repeat, autoplay, context }), [autoplay, context, repeat, shuffle]);
}

/** What the device playing says it plays (`SessionClientSnapshot.signal`). */
export function usePlaybackSignal(): SessionClientSnapshot['signal'] {
  return useSessionValue(snapshot => snapshot.signal);
}

/**
 * A value the caller makes from the session, kept while `equal` finds the next one the same,
 * so a selection that builds a new object (two entries out of the queue) re-renders only when
 * what it picked changes.
 */
export function useSessionSelection<T>(select: (snapshot: SessionClientSnapshot) => T, equal: (a: T, b: T) => boolean): T {
  const runtime = useContext(RuntimeContext);
  const last = useRef<{ value: T } | null>(null);
  return useSyncExternalStore(useShownSubscription(runtime?.client.subscribe ?? noSubscription), () => {
    const next = select(runtime?.client.getSnapshot() ?? idle);
    if (last.current && equal(last.current.value, next)) return last.current.value;
    last.current = { value: next };
    return next;
  });
}

/**
 * The session client for a request from outside the app (Siri, Shortcuts, a widget's button):
 * null until it runs. Online, `settled` waits for command acknowledgments. A playback
 * request also needs the engine to start here or a playing session on another device.
 * With `requireLocal`, only this device counts and a file can start before reconnect.
 */
export function useSessionRuntime() {
  const runtime = useContext(RuntimeContext);
  return useMemo(() => runtime && {
    thisDeviceId: runtime.device.id,
    snapshot: () => runtime.client.getSnapshot(),
    subscribe: (listener: () => void) => runtime.client.subscribe(listener),
    positionMs: () => runtime.seeks.position(),
    serverNow: () => runtime.client.serverNow(),
    trackCommands: () => runtime.client.trackCommands(),
    settled: (wait: 'command' | 'playback', timeoutMs: number, options?: SettleOptions) => settled(runtime, wait, timeoutMs, options),
  }, [runtime]);
}

export type SettleRuntime = {
  client: Pick<SessionClient, 'getSnapshot' | 'subscribe' | 'save'>
    & Partial<Pick<SessionClient, 'hasUnackedCommands' | 'onCommandSettled' | 'isDisposed' | 'isLoadingEntry'>>;
  engine: Pick<PlayerEngine, 'getStatus' | 'subscribe'>;
  loading: { subscribe: (listener: () => void) => () => void };
  isOffline: () => boolean;
};

export type SettleOptions = { requireLocal?: boolean; signal?: AbortSignal; commands?: CommandTracker };

export function settled(
  runtime: SettleRuntime,
  wait: 'command' | 'playback',
  timeoutMs: number,
  { requireLocal, signal, commands }: SettleOptions = {},
): Promise<boolean> {
  let sawErrorEntryId: string | null = null;
  const evaluate = (): 'wait' | 'done' | 'abort' => {
    const commandStatus = commands?.status();
    if (signal?.aborted || runtime.client.isDisposed?.() || commandStatus === 'failed' || commandStatus === 'idle') return 'abort';
    const { connection, session, isActiveDevice } = runtime.client.getSnapshot();
    const offline = runtime.isOffline();
    if ((offline || requireLocal) && !isActiveDevice) return 'abort';
    // An explicit local play can start from a file before the first socket hello.
    const offlineLocal = isActiveDevice && (offline || (requireLocal && connection !== 'online'));
    if (commandStatus === 'pending') {
      if (!offlineLocal) return 'wait';
    } else if (commandStatus === undefined) {
      const hasUnacked = runtime.client.hasUnackedCommands
        ? runtime.client.hasUnackedCommands()
        : runtime.client.save().pending.some(pending => pending.ackVersion === null);
      if (!offlineLocal && (connection !== 'online' || hasUnacked)) {
        return 'wait';
      }
    }
    if (wait === 'command') return 'done';
    if (!session.playing || !session.current || session.current.state === 'failed' || session.current.blocked) return 'abort';
    if (!isActiveDevice) return session.activeDeviceId ? 'done' : 'abort';
    if (sawErrorEntryId === session.current.id) return 'abort';
    if (session.current.state !== 'ready' || session.stalled) return 'wait';
    const status = runtime.engine.getStatus();
    if (status.entryId === session.current.id && status.state === 'error' && !runtime.client.isLoadingEntry?.(session.current.id)) {
      return 'abort';
    }
    return status.entryId === session.current.id && status.state === 'playing' ? 'done' : 'wait';
  };
  return new Promise(resolve => {
    let finished = false;
    const stops: (() => void)[] = [];
    const finish = (value: boolean) => {
      if (finished) return;
      finished = true;
      stops.forEach(stop => stop());
      resolve(value);
    };
    const check = () => {
      const outcome = evaluate();
      if (outcome === 'done') finish(true);
      else if (outcome === 'abort') finish(false);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    signal?.addEventListener('abort', check);
    stops.push(
      () => signal?.removeEventListener('abort', check),
      () => clearTimeout(timer),
      runtime.client.subscribe(check),
      ...(runtime.client.onCommandSettled ? [runtime.client.onCommandSettled(check)] : []),
      runtime.loading.subscribe(check),
      runtime.engine.subscribe(event => {
        if (event.type === 'error') {
          sawErrorEntryId = event.entryId ?? runtime.client.getSnapshot().session.current?.id ?? null;
        }
        check();
      }),
    );
    check();
  });
}

// One object, not a new one per read: `useSyncExternalStore` compares snapshots by identity.
const notLoading = { trackId: null, phase: 'none' as const };
const noLoading = () => notLoading;

/**
 * Whether the current entry waits for audio while it should play, fetched or buffering
 * alike: `loading` shows the buffering spinner, `slow` (after 8 seconds) also the subtitle
 * "Still loading…". Re-renders only when that changes.
 */
export function useLoading(): LoadingPhase {
  const runtime = useContext(RuntimeContext);
  return useSyncExternalStore(useShownSubscription(runtime?.loading.subscribe ?? noSubscription), runtime?.loading.getSnapshot ?? noLoading).phase;
}

/**
 * Whether this device's engine turns quiet songs up with normalization (the native engine,
 * with its limiter) rather than only down, for Settings to say so. False before playback starts.
 */
export function useNormalizationBoosts(): boolean {
  return useContext(RuntimeContext)?.boosts ?? false;
}

/** Whether this device's engine has the equalizer (the native one), for Settings to offer it. False before playback starts. */
export function useEqualizerAvailable(): boolean {
  return useContext(RuntimeContext)?.equalizer ?? false;
}

/** Whether this device's engine crossfades (the native one), for Settings to offer it. False before playback starts. */
export function useCrossfadeAvailable(): boolean {
  return useContext(RuntimeContext)?.crossfade ?? false;
}

/** Whether the current entry has been loading long enough to say "Still loading…" (`useLoading`'s `slow`). */
export function useSlowLoading(): boolean {
  const runtime = useContext(RuntimeContext);
  return useSyncExternalStore(useShownSubscription(runtime?.loading.subscribe ?? noSubscription), () => runtime?.loading.getSnapshot().phase === 'slow');
}

/** `useLoading` for a row: its phase while `trackId` is the current entry's track, otherwise `none`. */
export function useTrackLoading(trackId: string | undefined): LoadingPhase {
  const runtime = useContext(RuntimeContext);
  return useSyncExternalStore(useShownSubscription(runtime?.loading.subscribe ?? noSubscription), () => {
    const loading = runtime?.loading.getSnapshot();
    return loading && trackId && loading.trackId === trackId ? loading.phase : 'none';
  });
}

/** Shared AppState store so every `useAppActive()` caller shares a single native listener. */
let appActive = AppState.currentState === 'active';
const appActiveListeners = new Set<() => void>();
let appActiveSub: ReturnType<typeof AppState.addEventListener> | null = null;
function subscribeAppActive(listener: () => void): () => void {
  appActiveListeners.add(listener);
  if (!appActiveSub) {
    appActive = AppState.currentState === 'active';
    appActiveSub = AppState.addEventListener('change', status => {
      const next = status === 'active';
      if (next === appActive) return;
      appActive = next;
      for (const notify of [...appActiveListeners]) notify();
    });
  }
  return () => {
    appActiveListeners.delete(listener);
    if (appActiveListeners.size === 0 && appActiveSub) {
      appActiveSub.remove();
      appActiveSub = null;
    }
  };
}
const getAppActive = () => appActive;

/** Whether the app is on screen (not in the background or the app switcher). */
export function useAppActive(): boolean {
  const phone = useContext(PhoneSceneActive);
  const app = useSyncExternalStore(subscribeAppActive, getAppActive, getAppActive);
  return phone ?? app;
}

/**
 * The current entry's position in milliseconds, read from the session client four times
 * a second while it moves, the app is on screen and `enabled`. Only the component calling
 * this re-renders as it ticks.
 */
export function usePosition(enabled = true): number {
  // Read again on what moves the clock (a seek, a new song, play and pause), not on every session
  // broadcast: a queue edit or a device's heartbeat leaves the position where it was.
  return usePositionValue(250, enabled, identityPosition);
}

/**
 * The current entry's clock, for a view that keeps time itself (the native scrubber), capped
 * at `durationMs`. It changes only when the clock moves (a seek, a new song, play and pause, a
 * stall), so nothing re-renders as it ticks. While it moves, the app is on screen and
 * `enabled`, the position is read again every second and the clock set again only if it has
 * drifted (`nextClock`): an engine that started late, or buffers without the session saying so.
 */
export function usePositionClock(durationMs: number, enabled = true): Clock {
  const runtime = useContext(RuntimeContext);
  const moving = useSessionValue(({ session }) => session.playing && !session.stalled);
  const rate = useSessionValue(({ session }) => session.rate ?? 1);
  const key = useSessionValue(clockKey);
  const active = useAppActive();
  const [clock, setClock] = useState(() => {
    const at = Date.now();
    return { positionMs: runtime?.seeks.position() ?? 0, at, rate: moving ? rate : 0, durationMs };
  });
  // Read a new song's clock synchronously on the render that shows it so its progress never
  // shows the previous song's position for a frame while the effect runs, allowing Scrubber to
  // stay mounted across track changes without tearing down its native views.
  const [song, setSong] = useState(() => songKey(key));
  if (songKey(key) !== song) {
    setSong(songKey(key));
    setClock(() => ({ positionMs: runtime?.seeks.position() ?? 0, at: Date.now(), rate: moving ? rate : 0, durationMs }));
  }
  useEffect(() => {
    let before: ClockReading | undefined;
    const read = (checking: boolean) => {
      const reading = { positionMs: runtime?.seeks.position() ?? 0, at: Date.now() };
      setClock(current => nextClock(current, reading, moving ? rate : 0, durationMs, checking ? before : undefined));
      before = reading;
    };
    read(false);
    if (!runtime) return;
    // A seek kept for a song still being fetched moves the position without a session change.
    const stopSeeks = runtime.seeks.subscribe(() => read(false));
    if (!enabled || !active || !moving) return stopSeeks;
    const timer = setInterval(() => read(true), 1000);
    return () => {
      stopSeeks();
      clearInterval(timer);
    };
  }, [active, durationMs, enabled, key, moving, rate, runtime]);
  return clock;
}

/** The song part of `clockKey`. */
const songKey = (key: string) => key.slice(0, key.indexOf(':'));

/** What moves the clock: a seek, a new song, play and pause; not every session broadcast. */
function clockKey({ session, isActiveDevice }: SessionClientSnapshot): string {
  const { current, positionMs, anchorAt, rate } = session;
  return `${current?.id ?? ''}:${current?.state ?? ''}:${current?.durationMs ?? 0}:${positionMs}:${anchorAt}:${rate}:${isActiveDevice}`;
}

// Narrow subscriptions. A component that shows one fact about the session reads it here
// and re-renders only when that fact changes, not on every session broadcast.

/** Who added the entry, by name, while the session is in a jam; null for the viewer's own entries or outside a jam. */
export function useAddedBy(entry: Pick<QueueEntry, 'addedBy'>): string | null {
  const jam = useJam();
  const { state } = useAccount();
  const userId = state.status === 'signedIn' ? state.user.id : null;
  return jam ? addedByName({ jam }, entry, userId) : null;
}

/** The host and guests, used to show who added a song. */
export function useJam(): JamInfo | undefined {
  return useSessionValue(({ session }) => session.jam);
}

/** Reads one value from the session client; re-renders only when it changes (compared with `Object.is`). */
function useSessionValue<T>(select: (snapshot: SessionClientSnapshot) => T): T {
  const runtime = useContext(RuntimeContext);
  return useSyncExternalStore(useShownSubscription(runtime?.client.subscribe ?? noSubscription), () => select(runtime?.client.getSnapshot() ?? idle));
}

/** Whether the session is playing (on whichever device plays it). */
export function useIsPlaying(): boolean {
  return useSessionValue(snapshot => snapshot.session.playing);
}

/** The current entry's track, if any. */
export function useCurrentTrackId(): string | null {
  return useSessionValue(({ session }) => session.current?.trackId ?? null);
}

/** `playing` or `paused` while `trackId` is the current entry's track, otherwise null. */
export function useCurrentTrackState(trackId: string | undefined): 'playing' | 'paused' | null {
  return useSessionValue(({ session }) => !trackId || session.current?.trackId !== trackId ? null : session.playing ? 'playing' : 'paused');
}

/**
 * Whether `trackId` is the current song and `context`, the list its row is in, is another one
 * than the session plays from (client-core's `isOtherContext`): its row then starts that list
 * rather than restarting, and offers "Continue from here".
 */
export function useCurrentElsewhere(trackId: string | undefined, context: PlaybackContext | undefined): boolean {
  return useSessionValue(({ session }) => Boolean(trackId) && session.current?.trackId === trackId && isOtherContext(context, session.context));
}

/**
 * How `context`, a page's collection, stands in the session, for its Play button (client-core's
 * `collectionPlayback`): `playing`, `paused`, or null when Play starts it.
 */
export function useCollectionPlayback(context: PlaybackContext | null, within?: readonly { id: string }[]): 'playing' | 'paused' | null {
  return useSessionValue(({ session }) => collectionPlayback(context, session, within));
}

/**
 * The session's commands. The object changes only with the session runtime, and holding it
 * subscribes to nothing else, so passing it down does not re-render anything; which tracks are
 * playable is read when a command runs.
 */
export function usePlaybackActions(): PlaybackActions {
  const runtime = useContext(RuntimeContext);
  const playable = useContext(AvailabilityContext);
  return useMemo(() => createActions(runtime, playable), [playable, runtime]);
}

/**
 * The current entry's position, read every `intervalMs` while it moves, the app is on
 * screen and `enabled`.
 */
export function usePositionEvery(intervalMs: number, enabled = true): number {
  return usePositionValue(intervalMs, enabled, identityPosition);
}

const identityPosition = (position: number) => position;

/** Reads the lyrics' clock at its usual cadence, drawing the page only when the sung line changes. */
export function useActiveLyricLine(lines: readonly LyricLine[] | undefined, intervalMs: number, enabled: boolean): number {
  const project = useCallback((position: number) => lines ? activeLine(lines, position) : -1, [lines]);
  return usePositionValue(intervalMs, enabled, project);
}

function usePositionValue(intervalMs: number, enabled: boolean, project: (position: number) => number): number {
  const runtime = useContext(RuntimeContext);
  const moving = useSessionValue(({ session }) => session.playing && !session.stalled);
  const clock = useSessionValue(clockKey);
  const active = useAppActive();
  const [reading, setReading] = useState(() => ({ project, enabled, value: project(runtime?.seeks.position() ?? 0) }));
  useEffect(() => {
    let previous: number | undefined;
    const read = () => {
      const next = project(runtime?.seeks.position() ?? 0);
      if (next === previous) return;
      previous = next;
      setReading(current => current.project === project && current.enabled === enabled && current.value === next ? current : { project, enabled, value: next });
    };
    read();
    if (!runtime) return;
    // A seek kept for a song still being fetched moves the position without a session change.
    const stopSeeks = runtime.seeks.subscribe(read);
    if (!enabled || !active || !moving) return stopSeeks;
    const timer = setInterval(read, intervalMs);
    return () => {
      stopSeeks();
      clearInterval(timer);
    };
  }, [active, clock, enabled, intervalMs, moving, project, runtime]);
  // New lyrics, or waking up after being paused while hidden, can move the line between reads; use it on that first render.
  return reading.project === project && (reading.enabled || !enabled) ? reading.value : project(runtime?.seeks.position() ?? 0);
}

/**
 * How many of `words` have started, read again just as the next one starts rather than on a
 * steady tick: the sung line re-renders once a word, and nothing else does.
 */
export function useWordsStarted(words: readonly Pick<LyricWord, 'startMs'>[] | undefined, enabled = true): number {
  const runtime = useContext(RuntimeContext);
  const moving = useSessionValue(({ session }) => session.playing && !session.stalled);
  const rate = useSessionValue(({ session }) => session.rate ?? 1);
  // Seeks and track changes move the clock without a word starting.
  const anchor = useSessionValue(({ session }) => `${session.current?.id ?? ''}:${session.positionMs}:${session.anchorAt}`);
  const active = useAppActive();
  const [reading, setReading] = useState(() => ({ words, enabled, count: words ? wordsStarted(words, runtime?.seeks.position() ?? 0).count : 0 }));
  useEffect(() => {
    if (!words?.length || !runtime) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      clearTimeout(timer);
      const at = runtime.seeks.position();
      const { count, nextAt } = wordsStarted(words, at);
      setReading(current => current.words === words && current.enabled === enabled && current.count === count ? current : { words, enabled, count });
      if (enabled && active && moving && nextAt !== null) timer = setTimeout(read, nextWordDelayMs(at, nextAt, rate));
    };
    read();
    const stopSeeks = runtime.seeks.subscribe(read);
    return () => {
      stopSeeks();
      clearTimeout(timer);
    };
  }, [active, anchor, enabled, moving, rate, runtime, words]);
  return reading.words === words && (reading.enabled || !enabled)
    ? reading.count
    : (words ? wordsStarted(words, runtime?.seeks.position() ?? 0).count : 0);
}

export type SleepTimerState = {
  /** The server takes a sleep timer: offer one. */
  canSet: boolean;
  timer: SleepTimer | undefined;
  /** What a menu offers, in order, and the id of the one set (null for none, or a length none has). */
  choices: SleepTimerChoice[];
  chosen: string | null;
  /** The time left (`12:04`) or what it waits for, and how VoiceOver says it; null while none is set. */
  label: string | null;
  spoken: string | null;
};

/**
 * The session's sleep timer as the player shows it, read again every second while one is set
 * and the app is on screen. Only the component calling this re-renders as it counts down. With
 * `ticking` false it doesn't count down (its time left is as of the last render) and reads the
 * time afresh when it is true again: for what nobody can see meanwhile.
 */
export function useSleepTimer(ticking = true): SleepTimerState {
  const runtime = useContext(RuntimeContext);
  const timer = useSessionValue(({ session }) => session.sleepTimer);
  const canSet = useSessionValue(snapshot => snapshot.canSetSleepTimer);
  const context = useSessionValue(({ session }) => session.context);
  const active = useAppActive();
  const [now, setNow] = useState(() => runtime?.client.serverNow() ?? Date.now());
  useEffect(() => {
    if (!timer || !active || !ticking) return;
    const read = () => setNow(runtime?.client.serverNow() ?? Date.now());
    read();
    const interval = setInterval(read, 1000);
    return () => clearInterval(interval);
  }, [active, runtime, ticking, timer]);
  const choices = useMemo(() => sleepTimerChoices(context), [context]);
  const snapshot = runtime?.client.getSnapshot() ?? idle;
  const view = { ...snapshot.session, manual: snapshot.queue.manual, queue: snapshot.queue.queue };
  const positionMs = runtime?.seeks.position();
  return {
    canSet, timer, choices, chosen: sleepTimerChoiceId(timer),
    label: sleepTimerLabel(view, now, positionMs), spoken: sleepTimerAccessibilityLabel(view, now, positionMs),
  };
}

/** The current entry's length, from the session or, while it is unknown there, the track. */
export function useCurrentDurationMs(): number {
  const durationMs = useSessionValue(({ session }) => session.current?.durationMs ?? 0);
  const trackId = useSessionValue(({ session }) => session.current?.trackId);
  const albumId = useSessionValue(({ session }) => session.current?.albumId);
  const track = useTrack(trackId, albumId);
  return durationMs || track?.durationMs || 0;
}
