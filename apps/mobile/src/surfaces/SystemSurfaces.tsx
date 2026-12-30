import { ApiError, type CommandTracker } from '@squirmy/client-core';
import type { HomeResponse, TrackSummary } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { useQueryClient } from '@tanstack/react-query';
import * as Linking from 'expo-linking';
import { router, useRootNavigationState } from 'expo-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { scheduleOnUI } from 'react-native-worklets';
import AppIntents, { type IntentRequest } from '../../modules/app-intents';
import { useAccount, useAccountKey, useServerUrl, useSignedInApi } from '../account/AccountProvider';
import { PLAYBACK_READY_WAIT_MS } from '../carplay/readiness';
import { getCarPlayState } from '../carplay/state';
import { useTrackStore } from '../data/library';
import { useHome } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { onBackgroundFlush } from '../data/backgroundFlush';
import { useAvailabilityNow, useDownloadManager, useViewer } from '../downloads/DownloadsProvider';
import { useLibraryStore } from '../library-store/hooks';
import { pageHref } from '../library/links';
import { useCurrentTrack, usePlaybackActions, useSessionRuntime, useSessionSelection, type PlaybackActions } from '../playback';
import { present, settle, usePlayerTransition } from '../player/transition';
import { useStreamingCache } from '../streamingCache/context';
import { nextDownloadActivity, type DownloadActivity } from './downloadActivity';
import { donationFor, IntentRefusal, intentText, runIntent, type IntentDeps } from './intents';
import { widgetLink, type WidgetLink } from './links';
import { useMediaSuggestions } from './mediaSuggestions';
import { offlineMusic } from './offlineIntents';
import { snapshotKey, suggestedMediaItems, suggestedMediaKey, surfaceSnapshot } from './snapshot';
import { Waiters } from '../waiters';

type Native = NonNullable<typeof AppIntents>;

/** How long a request waits for the account and the session client of an app launched for it. */
const startWaitMs = 10_000;
/** How long a background/cold-start intent waits for `session:hello` before dispatching commands. */
const connectWaitMs = 6000;
/** How long an answer waits for a command to reach the server, and for a play to sound. */
const commandWaitMs = 6000;
const playbackWaitMs = 12_000;
/** How long an intent waits for the skipped track's summary before writing the updated widget snapshot. */
const trackSummaryWaitMs = 2500;
/** Widgets are written once the session has been still this long. */
const writeDelayMs = 400;
/** How long a cold-start `now-playing` deep link waits for the session to restore a current track. */
const nowPlayingLinkWaitMs = 5000;

type PendingWidgetLink = { link: WidgetLink; expiresAt?: number };

type NavRoute = { name: string; params?: Record<string, unknown>; state?: NavState };
type IntentBridge = {
  status: 'ready' | 'restoring' | 'stopped';
  pending: Map<string, { cancel: () => void; abortAccount: () => void }>;
};
type NavState = { key?: string; index?: number; routes?: readonly NavRoute[] };

/**
 * Squirmy outside the app, on iOS: answers Siri, Shortcuts and the widgets' buttons, writes
 * what the widgets show, tells Siri what was played, keeps the downloads Live Activity, and
 * follows the widgets' links. Renders nothing.
 *
 * Deep-link listeners stay mounted even while `AccountProvider` is restoring so cold-start
 * and headless-to-foreground widget taps are never dropped.
 */
export function SystemSurfaces({ phoneMounted }: { phoneMounted: boolean }) {
  const { state } = useAccount();
  const [incomingLink, setIncomingLink] = useState<{ link: WidgetLink; seq: number } | null>(null);
  const seq = useRef(0);
  const sawLiveUrl = useRef(false);
  const navigation = useRootNavigationState() as NavState | null | undefined;
  const ready = phoneMounted && Boolean(navigation?.key) && state.status !== 'restoring';
  const take = (url: string | null | undefined) => {
    const link = url && widgetLink(url);
    if (!link) return false;
    seq.current += 1;
    setIncomingLink({ link, seq: seq.current });
    return true;
  };

  useEffect(() => {
    if (!AppIntents) return;
    const subscription = Linking.addEventListener('url', ({ url }) => {
      sawLiveUrl.current = true;
      take(url);
    });
    return () => subscription.remove();
  }, []);

  // The native drain also releases queued URL contexts and universal links to Expo.
  // The car can start this component long before a phone navigator exists.
  const drained = useRef(false);
  useEffect(() => {
    if (!AppIntents || !ready || drained.current) return;
    drained.current = true;
    void Promise.all([
      AppIntents.takePendingURLs?.().catch(() => [] as string[]) ?? Promise.resolve([] as string[]),
      Linking.getInitialURL().catch(() => null),
    ]).then(([pendingUrls, initialUrl]) => {
      if (sawLiveUrl.current) return;
      for (let i = pendingUrls.length - 1; i >= 0; i -= 1) {
        if (take(pendingUrls[i])) return;
      }
      take(initialUrl);
    });
  }, [ready]);

  // A cached sign-in can replace the token without a restoring render. A disk read
  // unmounts Surfaces, but native requests can still arrive before passive cleanup.
  const account = useAccountKey();
  const token = state.status === 'signedIn' ? state.token : null;
  const [bridge] = useState<IntentBridge>(() => ({ status: 'stopped', pending: new Map() }));
  useLayoutEffect(() => {
    bridge.status = state.status === 'restoring' ? 'restoring' : 'ready';
    for (const entry of [...bridge.pending.values()]) entry.abortAccount();
    // On full shutdown let the native bridge cancel without a reply.
    return () => { bridge.status = 'stopped'; };
  }, [account, bridge, state.status, token]);

  if (!AppIntents || state.status === 'restoring') return null;
  return (
    <Surfaces
      native={AppIntents}
      account={account}
      bridge={bridge}
      rootNavState={ready ? navigation : null}
      incomingLink={incomingLink}
      onConsumeIncomingLink={consumedSeq => {
        setIncomingLink(current => (current?.seq === consumedSeq ? null : current));
      }}
    />
  );
}

function Surfaces({
  native,
  account,
  bridge,
  rootNavState,
  incomingLink,
  onConsumeIncomingLink,
}: {
  native: Native;
  account: string | null;
  bridge: IntentBridge;
  rootNavState: NavState | null | undefined;
  incomingLink: { link: WidgetLink; seq: number } | null;
  onConsumeIncomingLink: (seq: number) => void;
}) {
  const { state } = useAccount();
  const { pending } = bridge;
  const library = useLibraryStore();
  const api = useSignedInApi();
  const serverUrl = useServerUrl();
  const queryClient = useQueryClient();
  const { offline, holdOpen } = useRealtime();
  const viewer = useViewer();
  const { canPlay } = useAvailabilityNow();
  const tracks = useTrackStore();
  const runtime = useSessionRuntime();
  const actions = usePlaybackActions();
  const track = useCurrentTrack();
  // Read only what widgets and Siri donations show: queue edits, volume changes, audio route
  // updates and other devices' heartbeats do not re-render this root listener.
  const playback = useSessionSelection(snapshot => {
    const { session, devices, isActiveDevice, connection } = snapshot;
    const remoteDevice = session.activeDeviceId && !isActiveDevice
      ? devices.find(device => device.id === session.activeDeviceId)?.name ?? null
      : null;
    return {
      current: session.current,
      playing: session.playing,
      stalled: session.stalled,
      positionMs: session.positionMs,
      anchorAt: session.anchorAt,
      context: session.context,
      remoteDevice,
      connection,
    };
  }, (a, b) => a.current === b.current && a.playing === b.playing && a.stalled === b.stalled
    && a.positionMs === b.positionMs && a.anchorAt === b.anchorAt && a.context === b.context
    && a.remoteDevice === b.remoteDevice && a.connection === b.connection);
  const downloads = useDownloadManager();
  const cache = useStreamingCache();
  const mediaSuggestions = useMediaSuggestions();
  const suggestionsEnabled = Boolean(native.hasMediaSuggestions && mediaSuggestions);
  // Jump Back In needs fresh Home data even while the app shows another tab.
  const home = useHome(native.hasWidgets || suggestionsEnabled).data;
  const { motion, close } = usePlayerTransition();

  // Requests read the app as it is when they run, not as it was when they arrived.
  const latest = {
    state, account, api, serverUrl, offline, viewer, canPlay, tracks, runtime, actions, library, holdOpen,
    current: playback.current, playing: playback.playing, stalled: playback.stalled,
    positionMs: playback.positionMs, remoteDevice: playback.remoteDevice,
    track, home, downloads, cache,
  };
  const live = useRef(latest);
  useLayoutEffect(() => { live.current = latest; });
  const [waiters] = useState(() => new Waiters());
  useEffect(() => waiters.notify());

  // The widgets: written when what they show changes, Home's Jump back in included.
  const { current, playing, stalled, positionMs, anchorAt, context, remoteDevice, connection } = playback;
  const signedIn = state.status === 'signedIn';
  const written = useRef<string | null>(null);
  const hadMissingArtwork = useRef(false);
  const suggestionsWritten = useRef<string | null>(null);
  useLayoutEffect(() => {
    written.current = null;
    suggestionsWritten.current = null;
    hadMissingArtwork.current = false;
  }, [account]);
  const writeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const writeWidgets = useRef(async (_force = false) => undefined as void);
  writeWidgets.current = async (force = false) => {
    const cur = live.current;
    if (bridge.status !== 'ready' || !native.hasWidgets) return;
    const isSignedIn = cur.state.status === 'signedIn';

    // Always read live runtime/store state when available so intent completions never write
    // pre-command React render closures.
    const runtimeSnapshot = cur.runtime?.snapshot();
    const liveCurrent = runtimeSnapshot ? runtimeSnapshot.session.current : cur.current;
    const livePlaying = runtimeSnapshot
      ? (runtimeSnapshot.session.playing && !runtimeSnapshot.session.stalled)
      : (cur.playing && !cur.stalled);
    const liveRemoteDevice = runtimeSnapshot
      ? (runtimeSnapshot.session.activeDeviceId && !runtimeSnapshot.isActiveDevice
        ? runtimeSnapshot.devices.find(device => device.id === runtimeSnapshot.session.activeDeviceId)?.name ?? null
        : null)
      : cur.remoteDevice;
    const livePositionMs = cur.runtime?.positionMs() ?? cur.positionMs;
    const liveTrack = liveCurrent
      ? (cur.tracks.get?.(liveCurrent.trackId, liveCurrent.albumId)
        ?? (cur.track?.id === liveCurrent.trackId ? cur.track : undefined))
      : undefined;

    // While online and waiting for a newly skipped track's summary to load, skip transient
    // debounced writes so Now Playing does not briefly flash "Not Playing". Forced flushes
    // (e.g. after an intent finishes) and offline writes still proceed.
    if (!force && !cur.offline && isSignedIn && liveCurrent && !liveTrack) return;

    const liveHome = queryClient.getQueryData<HomeResponse>(queryKeys.home()) ?? cur.home;
    const built = surfaceSnapshot({
      signedIn: isSignedIn,
      serverUrl: cur.serverUrl,
      now: Date.now(),
      home: liveHome,
      playing: {
        current: liveCurrent,
        track: liveTrack,
        playing: livePlaying,
        positionMs: livePositionMs,
        device: liveRemoteDevice,
      },
      keptArtwork: artworkId => cur.downloads?.artworkUri(artworkId) ?? cur.cache?.artworkUri(artworkId) ?? null,
    });
    hadMissingArtwork.current = built.missingArtwork;
    const key = snapshotKey(built);
    if (!force && key === written.current) return;
    written.current = key;
    await native.setSnapshot(built.snapshot, built.artwork).catch(() => {
      if (live.current.account === cur.account && written.current === key) written.current = null;
    });
  };

  useEffect(() => {
    const answer = async ({ id, action, payload, expiresAt }: IntentRequest) => {
      if (bridge.status !== 'ready') {
        if (bridge.status === 'restoring') native.respond(id, null, intentText.failed);
        return;
      }
      const controller = new AbortController();
      const release = live.current.holdOpen();
      const { account } = live.current;
      const car = getCarPlayState();
      const lookup = action === 'search' || action === 'lookup';
      const selection = action === 'play' || action === 'playSuggestion' || action === 'playSearch' || action === 'shuffleLibrary';
      const inCar = car.connected && (lookup || selection);
      let commands: CommandTracker | undefined;
      let responded = false;
      // Native time includes a cold boot and time spent queued before JS attached.
      const remaining = (limit: number) => Math.max(0, Math.min(limit, expiresAt - Date.now() - 150));
      const isCurrent = () => !controller.signal.aborted && remaining(Infinity) > 0
        && live.current.account === account
        && (!inCar || (getCarPlayState().connected && getCarPlayState().generation === car.generation));
      const respond = (result: Record<string, unknown> | null, error: string | null) => {
        if (responded) return;
        responded = true;
        native.respond(id, result, error);
      };
      const cancel = () => {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        controller.abort();
        waiters.notify();
        commands?.dispose();
        release();
      };
      const abortAccount = () => {
        if (!pending.has(id)) return;
        respond(null, intentText.failed);
        cancel();
      };
      pending.set(id, { cancel, abortAccount });
      const timer = setTimeout(cancel, remaining(Infinity));
      try {
        if (live.current.state.status !== 'signedIn') throw new IntentRefusal(intentText.signedOut);
        if (!lookup || inCar) {
          await waiters.until(() => !isCurrent() || live.current.runtime !== null || (lookup && live.current.offline), remaining(startWaitMs));
          if (!isCurrent()) throw new IntentRefusal(intentText.failed);
        }
        const session = live.current.runtime;
        const stillCurrent = () => isCurrent() && (lookup || live.current.runtime === session);
        if (!lookup && !session) throw new IntentRefusal(intentText.offline);

        // Wait for session:hello before dispatching on a reconnecting socket. Offline CarPlay
        // requests still run against this account's files once the local indexes are ready.
        if ((!lookup || inCar) && session && !live.current.offline && session.snapshot().connection !== 'online') {
          const stop = session.subscribe(() => waiters.notify());
          try {
            await waiters.until(
              () => !stillCurrent() || live.current.offline || session.snapshot().connection === 'online',
              remaining(inCar ? PLAYBACK_READY_WAIT_MS : connectWaitMs),
            );
          } finally {
            stop();
          }
          if (!stillCurrent()) throw new IntentRefusal(intentText.failed);
        }
        if (inCar && live.current.offline) {
          const { downloads, cache, library } = live.current;
          await Promise.all([downloads?.ready, cache?.ready, library?.start()]);
        }
        const cur = live.current;
        if (!stillCurrent()) throw new IntentRefusal(intentText.failed);
        const canTrack = typeof session?.trackCommands === 'function';
        const runAction = <T,>(fn: () => T): T => {
          if (!stillCurrent()) throw new IntentRefusal(intentText.failed);
          if (!canTrack || !session) return fn();
          commands ??= session.trackCommands();
          return commands.capture(fn);
        };
        const trackedActions: IntentDeps['actions'] = {
          playPause: () => runAction(() => live.current.actions.playPause()),
          play: () => runAction(() => live.current.actions.play()),
          pause: () => runAction(() => live.current.actions.pause()),
          next: () => runAction(() => live.current.actions.next()),
          previous: () => runAction(() => live.current.actions.previous()),
          playTracks: (...args) => runAction(() => live.current.actions.playTracks(...args)),
          playHere: (...args) => runAction(() => live.current.actions.playHere(...args)),
          resumeHere: () => runAction(() => live.current.actions.resumeHere()),
        };
        const deps: IntentDeps = {
          ...intentDeps(cur, session?.snapshot()),
          actions: trackedActions,
          carPlay: inCar,
          local: inCar && cur.offline ? offlineMusic(queryClient, cur.library, cur.downloads, cur.cache, cur.canPlay) : undefined,
          signal: controller.signal,
          isCurrent: stillCurrent,
        };
        const outcome = await runIntent(action, payload, deps);
        if (outcome.wait !== 'none' && session) {
          if (canTrack && (!commands || commands.count === 0)) {
            throw new IntentRefusal(intentText.failed);
          }
          const wait = remaining(outcome.wait === 'playback' ? playbackWaitMs : commandWaitMs);
          const localPlay = action === 'resumeHere' || action === 'playSuggestion' || action === 'playSearch' || inCar;
          if (!wait || !await session.settled(outcome.wait, wait, {
            requireLocal: localPlay,
            signal: controller.signal,
            ...(commands ? { commands } : {}),
          }) || !stillCurrent()) {
            throw new IntentRefusal(intentText.failed);
          }
          const after = session.snapshot();
          if (localPlay && (!after.isActiveDevice || !after.session.playing || after.session.current?.state !== 'ready' || after.session.stalled)) {
            throw new IntentRefusal(intentText.failed);
          }
          if (native.hasWidgets) {
            // iOS reloads a widget once its button's intent is answered: it should find the change.
            const current = after.session.current;
            if (current && !live.current.offline) {
              await waitForTrackSummary(live.current.tracks, current.trackId, current.albumId, remaining(trackSummaryWaitMs), controller.signal);
            }
            if (stillCurrent()) await writeWidgets.current(true);
          }
        }
        if (!stillCurrent()) throw new IntentRefusal(intentText.failed);
        respond(outcome.result, null);
      } catch (error) {
        if (!controller.signal.aborted) respond(null, refusal(error));
      } finally {
        cancel();
      }
    };
    const subscription = native.addListener('onRequest', request => void answer(request));
    const cancellation = native.addListener('onCancel', ({ id }) => pending.get(id)?.cancel());
    native.setListening(true);
    return () => {
      native.setListening(false);
      subscription.remove();
      cancellation.remove();
      for (const entry of [...pending.values()]) entry.cancel();
    };
  }, [bridge, native, pending, queryClient, waiters]);

  useEffect(() => {
    clearTimeout(writeTimer.current);
    writeTimer.current = setTimeout(() => {
      writeTimer.current = undefined;
      void writeWidgets.current();
    }, writeDelayMs);
    return () => {
      clearTimeout(writeTimer.current);
      writeTimer.current = undefined;
    };
  }, [account, anchorAt, cache, current, downloads, home, native, offline, playing, positionMs, remoteDevice, serverUrl, signedIn, stalled, state.status, track]);

  // Flush any pending debounced snapshot when the app leaves the foreground so widgets stay current.
  useEffect(() => {
    if (!native.hasWidgets) return;
    return onBackgroundFlush(() => {
      clearTimeout(writeTimer.current);
      writeTimer.current = undefined;
      void writeWidgets.current();
    });
  }, [native.hasWidgets]);

  // Re-try artwork fetches when coming back online after a transient failure.
  const wasOffline = useRef(offline);
  useEffect(() => {
    const recovered = wasOffline.current && !offline;
    wasOffline.current = offline;
    if (recovered && native.hasWidgets) {
      written.current = null;
      void writeWidgets.current(true);
    }
  }, [native.hasWidgets, offline]);

  // Refresh widgets when local artwork is cached/downloaded (especially for external servers).
  useEffect(() => {
    if (!native.hasWidgets) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let downloadArtVersion = downloads?.getArtVersion?.();
    let cacheArtVersion = cache?.getArtVersion?.();
    const schedule = () => {
      if (!hadMissingArtwork.current) return;
      const nextDownloadArt = downloads?.getArtVersion?.();
      const nextCacheArt = cache?.getArtVersion?.();
      const versionTracked = nextDownloadArt !== undefined || nextCacheArt !== undefined;
      if (versionTracked && nextDownloadArt === downloadArtVersion && nextCacheArt === cacheArtVersion) return;
      downloadArtVersion = nextDownloadArt;
      cacheArtVersion = nextCacheArt;
      clearTimeout(timer);
      timer = setTimeout(() => void writeWidgets.current(), writeDelayMs);
    };
    const stopDownloads = downloads?.subscribeState?.(schedule) ?? downloads?.subscribe(schedule);
    const stopCache = cache?.subscribe?.(schedule);
    return () => {
      clearTimeout(timer);
      stopDownloads?.();
      stopCache?.();
    };
  }, [cache, downloads, native.hasWidgets]);

  // What the session plays from, for Siri's suggestions; not what a relaunch restored.
  const donated = useRef<string | null | undefined>(undefined);
  // The first context of a replacement player may be restored from disk.
  useEffect(() => { donated.current = undefined; }, [account, runtime]);
  const donationMeta = useRef({ current, track, home, serverUrl, downloads, cache });
  donationMeta.current = { current, track, home, serverUrl, downloads, cache };
  const sessionHydrated = Boolean(runtime && (connection === 'online' || offline));
  useEffect(() => {
    if (!signedIn) {
      donated.current = undefined;
      return;
    }
    if (!sessionHydrated) return;
    const {
      current: currentEntry,
      track: currentTrack,
      home: currentHome,
      serverUrl: currentServerUrl,
      downloads: currentDownloads,
      cache: currentCache,
    } = donationMeta.current;
    const matchingTrack = currentEntry && currentTrack?.id === currentEntry.trackId ? currentTrack : undefined;
    const item = donationFor(context, {
      track: matchingTrack,
      home: currentHome,
      serverUrl: currentServerUrl,
      keptArtwork: artworkId => currentDownloads?.artworkUri(artworkId) ?? currentCache?.artworkUri(artworkId) ?? null,
    });
    const key = item?.id ?? null;
    const first = donated.current === undefined;
    if (key === donated.current) return;
    donated.current = key;
    if (item && !first) {
      native.donate(item).catch(() => undefined);
      if (suggestionsEnabled) native.donateMediaSuggestion?.(item).catch(() => undefined);
    }
  }, [account, context, native, runtime, sessionHydrated, signedIn, suggestionsEnabled]);

  // SiriKit Lock Screen and Control Center media suggestions: Jump back in and Made for you when
  // opted in from Settings; cleared whenever turned off or signed out.
  useEffect(() => {
    if (!native.hasMediaSuggestions || state.status === 'restoring') return;
    if (!signedIn || !mediaSuggestions) {
      if (suggestionsWritten.current !== 'cleared') {
        suggestionsWritten.current = 'cleared';
        native.clearMediaSuggestions?.().catch(() => {
          if (live.current.account === account && suggestionsWritten.current === 'cleared') suggestionsWritten.current = null;
        });
      }
      return;
    }
    const timer = setTimeout(() => {
      // The profile can change before this effect's cleanup cancels the timer.
      if (bridge.status !== 'ready' || live.current.account !== account) return;
      const items = suggestedMediaItems({
        home,
        serverUrl,
        keptArtwork: artworkId => downloads?.artworkUri(artworkId) ?? cache?.artworkUri(artworkId) ?? null,
      });
      const key = suggestedMediaKey(items);
      if (key === suggestionsWritten.current) return;
      suggestionsWritten.current = key;
      native.setMediaSuggestions?.(items).catch(() => {
        if (live.current.account === account && suggestionsWritten.current === key) suggestionsWritten.current = null;
      });
    }, writeDelayMs);
    return () => clearTimeout(timer);
  }, [account, bridge, cache, downloads, home, mediaSuggestions, native, serverUrl, signedIn, state.status]);

  // The downloads Live Activity, from the manager's counts.
  // Starts `undefined` so cold launch still sends `null` once to dismiss any activity left behind.
  const activity = useRef<DownloadActivity | undefined>(undefined);
  useEffect(() => {
    if (!native.hasWidgets || state.status === 'restoring') return;
    const send = (next: DownloadActivity) => {
      const previous = activity.current;
      if (previous !== undefined && sameActivityState(next?.state ?? null, previous?.state ?? null)) return;
      activity.current = next;
      native.setDownloadActivity(next?.state ?? null).catch(() => undefined);
    };
    if (!downloads) return send(null);
    const update = () => {
      const summary = downloads.summary();
      // Live Activity only activates for active downloads; skip iterating every collection when idle.
      if (summary.pending === 0 && (!activity.current || activity.current.state.finished)) return send(null);
      send(nextDownloadActivity(activity.current ?? null, summary.collections.map(row => ({
        id: row.id, title: row.title, download: downloads.collection(row.id),
      }))));
    };
    update();
    // Live Activity shows song counts, not byte-level progress, so skip 4 Hz progress ticks.
    return downloads.subscribeState?.(update) ?? downloads.subscribe(update);
  }, [downloads, native, state.status]);

  // Links from the widgets and the Live Activity, followed once the app is signed in and its
  // screens are up: a tile's page in the Home tab, Downloads, Now Playing, or bare home.
  const navigationReady = Boolean(rootNavState?.key);
  const pendingLink = useRef<PendingWidgetLink | null>(null);
  const linkTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const followLink = useRef(() => undefined as void);
  followLink.current = () => {
    const pending = pendingLink.current;
    if (!pending || !navigationReady || state.status === 'restoring') return;
    if (state.status !== 'signedIn') {
      clearTimeout(linkTimer.current);
      pendingLink.current = null;
      return;
    }
    const { link } = pending;
    const nav = inspectRootNav(rootNavState);
    if (link.kind === 'nowPlaying') {
      if (pending.expiresAt !== undefined && Date.now() >= pending.expiresAt) {
        clearTimeout(linkTimer.current);
        pendingLink.current = null;
        return;
      }
      const liveCurrent = live.current.runtime?.snapshot().session.current ?? live.current.current;
      if (!liveCurrent) {
        // If the session is already hydrated and empty, drop immediately instead of popping open later.
        const hydrated = Boolean(live.current.runtime && (live.current.runtime.snapshot().connection === 'online' || live.current.offline));
        if (hydrated) {
          clearTimeout(linkTimer.current);
          pendingLink.current = null;
        }
        return;
      }
      clearTimeout(linkTimer.current);
      pendingLink.current = null;
      if (nav.hasOpenModal) router.dismissAll?.();
      scheduleOnUI(() => {
        'worklet';
        if (!motion.active.value) present(motion, null);
        settle(motion, true);
      });
      return;
    }
    clearTimeout(linkTimer.current);
    pendingLink.current = null;
    // Now Playing would cover the page.
    close();
    if (link.kind === 'home') {
      if (nav.hasOpenModal) router.dismissAll?.();
      return;
    }
    if (link.kind === 'downloads') {
      if (nav.topModalName === 'downloads') return;
      if (nav.hasOpenModal) router.dismissAll?.();
      router.push('/downloads');
      return;
    }
    if (nav.hasOpenModal) router.dismissAll?.();
    if (nav.homeTop?.page === link.page && nav.homeTop.id === link.id) {
      if (nav.activeTab && nav.activeTab !== '(home)') router.navigate?.(pageHref('home', link.page, link.id));
      return;
    }
    router.push(pageHref('home', link.page, link.id));
  };
  useEffect(() => followLink.current(), [navigationReady, state.status, current, connection, runtime, offline]);

  const lastIncomingSeq = useRef(0);
  useEffect(() => {
    if (!incomingLink || incomingLink.seq === lastIncomingSeq.current) return;
    lastIncomingSeq.current = incomingLink.seq;
    const { link, seq } = incomingLink;
    onConsumeIncomingLink(seq);
    clearTimeout(linkTimer.current);
    if (link.kind === 'nowPlaying') {
      pendingLink.current = { link, expiresAt: Date.now() + nowPlayingLinkWaitMs };
      linkTimer.current = setTimeout(() => {
        if (pendingLink.current?.link === link) pendingLink.current = null;
      }, nowPlayingLinkWaitMs);
    } else {
      pendingLink.current = { link };
    }
    followLink.current();
  }, [incomingLink, onConsumeIncomingLink]);

  useEffect(() => () => clearTimeout(linkTimer.current), []);

  return null;
}

type RootNavInspection = {
  hasOpenModal: boolean;
  topModalName: string | null;
  activeTab: string | null;
  homeTop: { page: string; id: string } | null;
};

/** Inspects Expo Router's root navigation state to avoid stacking modals or duplicate pages. */
export function inspectRootNav(state: NavState | null | undefined): RootNavInspection {
  const routes = state?.routes;
  if (!routes?.length) return { hasOpenModal: false, topModalName: null, activeTab: null, homeTop: null };
  // Expo Router may wrap the app stack in a `__root` container route.
  const rootTop = routes[state?.index ?? routes.length - 1];
  const unwrapped = rootTop?.name === '__root' && rootTop.state?.routes?.length ? rootTop.state : state;
  const stackRoutes = unwrapped?.routes ?? routes;
  const stackIndex = unwrapped?.index ?? stackRoutes.length - 1;
  const top = stackRoutes[stackIndex];
  const topName = top?.name ?? null;
  const hasOpenModal = Boolean(topName && topName !== '(tabs)');
  const tabsRoute = stackRoutes.find(route => route.name === '(tabs)');
  const tabRoutes = tabsRoute?.state?.routes;
  const activeTab = tabRoutes?.length ? (tabRoutes[tabsRoute?.state?.index ?? 0]?.name ?? null) : null;
  const homeRoute = tabRoutes?.find(route => route.name === '(home)');
  const homeRoutes = homeRoute?.state?.routes;
  const homeTopRoute = homeRoutes?.length ? homeRoutes[homeRoute?.state?.index ?? homeRoutes.length - 1] : undefined;
  const match = homeTopRoute?.name.match(/^(album|artist|playlist|songs)\/\[id\]$/);
  const homeTop = match && typeof homeTopRoute?.params?.id === 'string'
    ? { page: match[1]!, id: homeTopRoute.params.id }
    : null;
  return {
    hasOpenModal,
    topModalName: hasOpenModal ? topName : null,
    activeTab,
    homeTop,
  };
}

function waitForTrackSummary(
  tracks: ReturnType<typeof useTrackStore>,
  trackId: string,
  albumId: string | null,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<TrackSummary | undefined> {
  const existing = tracks.get(trackId, albumId);
  if (existing || signal?.aborted) return Promise.resolve(existing);
  const read = () => (tracks.peek ? tracks.peek(trackId, albumId) : tracks.get(trackId, albumId));
  return new Promise(resolve => {
    let finished = false;
    const finish = (found: TrackSummary | undefined) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      stop();
      resolve(found);
    };
    const onAbort = () => finish(undefined);
    const timer = setTimeout(() => finish(read()), timeoutMs);
    signal?.addEventListener('abort', onAbort);
    const stop = tracks.subscribe(() => {
      const found = read();
      if (found) finish(found);
    });
  });
}

type Live = {
  api: IntentDeps['api'];
  serverUrl: string;
  offline: boolean;
  viewer: IntentDeps['viewer'];
  canPlay: IntentDeps['canPlay'];
  playing: boolean;
  tracks: ReturnType<typeof useTrackStore>;
  actions: PlaybackActions;
};

function intentDeps(
  { api, serverUrl, offline, viewer, canPlay, playing, tracks, actions }: Live,
  snapshot: ReturnType<NonNullable<ReturnType<typeof useSessionRuntime>>['snapshot']> | undefined,
): IntentDeps {
  const hasCurrent = snapshot ? Boolean(snapshot.session.current) : undefined;
  const hasQueue = snapshot
    ? Boolean(
      snapshot.queue.manual.length
      || snapshot.queue.queue.length
      || (snapshot.session.autoplay && snapshot.queue.autoplayQueue.length),
    )
    : undefined;
  return {
    api,
    serverUrl,
    offline,
    viewer,
    canPlay,
    playing: snapshot ? snapshot.session.playing : playing,
    hasCurrent,
    hasQueue,
    prime: list => tracks.prime(list),
    actions,
  };
}

function sameActivityState(
  a: NonNullable<DownloadActivity>['state'] | null,
  b: NonNullable<DownloadActivity>['state'] | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.title === b.title && a.detail === b.detail && a.done === b.done && a.total === b.total && a.finished === b.finished;
}

/** What Siri says when a request fails. */
function refusal(error: unknown): string {
  if (error instanceof IntentRefusal) return error.message;
  if (error instanceof ApiError) {
    if (error.status === 0) return intentText.offline;
    if (error.status === 404 || error.status === 410) return intentText.notFound;
  }
  return intentText.unknown;
}
