import type { CommandTracker, ConnectionStatus, SessionClientSnapshot } from '@squirmy/client-core';
import type { QueueEntry, RepeatMode, TrackSummary } from '@squirmy/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAccount, useAccountKey, useSignedInApi } from '../account/AccountProvider';
import { useLibraryActions, useLiked, useTrackStore } from '../data/library';
import { useRealtime } from '../data/realtime';
import { useAvailabilityNow, useDownloadManager, useViewer } from '../downloads/DownloadsProvider';
import { useLibraryStore } from '../library-store/hooks';
import { useCurrentTrack, usePlaybackActions, useSessionRuntime, useSessionSelection } from '../playback';
import { useStreamingCache } from '../streamingCache/context';
import { CarPlay, getCarPlayState, useCarPlayState, type CarPlaySelection, type CarPlayState, type MediaIntent, type MediaMatch } from './bridge';
import { useCarPlayBrowse, useCarPlayQueue } from './browse';
import { isPlaybackReady, PLAYBACK_READY_WAIT_MS, ReadinessGate } from './readiness';
import { playMedia, resolveMedia, type MediaContext } from './siri';
import { pendingApprovalMessage, queueLoadingPage, signInMessage, type BrowsePage, type BrowseRoute, type CarPlayList } from './templates';

type Native = NonNullable<typeof CarPlay>;
type Screen = { id: string; route: BrowseRoute | null };
const queueId = 'up-next';
const noScreens: Screen[] = [];
const emptyEntries: readonly QueueEntry[] = [];

type CarPlaySessionHeader = {
  activeDeviceId: string | null;
  connection: ConnectionStatus;
  current: QueueEntry | null;
  shuffle: boolean;
  repeat: RepeatMode;
  autoplay: boolean;
  hasUpcoming: boolean;
};

function selectSessionHeader(snapshot: SessionClientSnapshot): CarPlaySessionHeader {
  const { session, queue, connection } = snapshot;
  const hasUpcoming = queue.manual.length > 0 || queue.queue.length > 0 || (session.autoplay && queue.autoplayQueue.length > 0);
  return {
    activeDeviceId: session.activeDeviceId,
    connection,
    current: session.current,
    shuffle: session.shuffle,
    repeat: session.repeat,
    autoplay: session.autoplay,
    hasUpcoming,
  };
}

function sameSessionHeader(a: CarPlaySessionHeader, b: CarPlaySessionHeader): boolean {
  return a.activeDeviceId === b.activeDeviceId
    && a.connection === b.connection
    && a.current?.id === b.current?.id
    && a.current?.trackId === b.current?.trackId
    && a.current?.albumId === b.current?.albumId
    && a.shuffle === b.shuffle
    && a.repeat === b.repeat
    && a.autoplay === b.autoplay
    && a.hasUpcoming === b.hasUpcoming;
}

type QueueSlices = {
  manual: readonly QueueEntry[];
  queue: readonly QueueEntry[];
  autoplayQueue: readonly QueueEntry[];
  autoplay: boolean;
};

const emptyQueueSlices: QueueSlices = { manual: emptyEntries, queue: emptyEntries, autoplayQueue: emptyEntries, autoplay: false };

function sameQueueSlices(a: QueueSlices, b: QueueSlices): boolean {
  return a.manual === b.manual && a.queue === b.queue && a.autoplayQueue === b.autoplayQueue && a.autoplay === b.autoplay;
}

function sendRoot(native: Native, lists: CarPlayList[], json: string, reset: boolean): Promise<boolean> {
  return native.setRootJson ? native.setRootJson(json, reset) : native.setRoot(lists, reset);
}

function sendPush(native: Native, list: CarPlayList, json: string, finishRequestId?: string): Promise<boolean> {
  return native.pushJson ? native.pushJson(json, finishRequestId) : native.push(list, finishRequestId);
}

function sendUpdate(native: Native, list: CarPlayList, json: string): Promise<void> {
  return native.updateJson ? native.updateJson(json) : native.update(list);
}

/** One controller for the car surface and Siri. The phone, CarPlay and Siri use the same playback runtime. */
export function CarPlayController() {
  return CarPlay ? <CarPlayRoot native={CarPlay} /> : null;
}

/**
 * Thin always-mounted shell: listens for CarPlay connection and Siri media intents without
 * subscribing to playback, availability, likes or library queries while CarPlay is idle.
 */
function CarPlayRoot({ native }: { native: Native }) {
  const car = useCarPlayState();
  const account = useAccountKey();
  const accountRef = useRef(account);
  accountRef.current = account;

  const [intents, setIntents] = useState<MediaIntent[]>([]);
  const intentOwners = useRef(new Map<string, string | null>());

  useEffect(() => {
    let mounted = true;
    const add = (intent: MediaIntent) => {
      if (intent.expiresAt <= Date.now() || intentOwners.current.has(intent.id)) return;
      intentOwners.current.set(intent.id, accountRef.current);
      setIntents(current => [...current, intent]);
    };
    const subscription = native.addListener('onMediaIntent', add);
    void native.takeMediaIntents().then(pending => {
      if (mounted) pending.forEach(add);
    }).catch(() => undefined);
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, [native]);

  const removeIntent = useCallback((id: string) => {
    intentOwners.current.delete(id);
    setIntents(current => current.filter(item => item.id !== id));
  }, []);

  const ownIntent = useCallback((id: string, owner: string | null) => {
    intentOwners.current.set(id, owner);
  }, []);

  const intent = intents[0];
  return <>
    {(car.connected || car.active) && <CarPlaySession native={native} car={car} />}
    {intent && <MediaIntentRunner native={native} intent={intent} owners={intentOwners}
      onOwn={ownIntent} onRemove={removeIntent} />}
  </>;
}

/** Mounted only while CarPlay is connected or active, so normal phone browsing pays none of its subscriptions. */
function CarPlaySession({ native, car }: { native: Native; car: CarPlayState }) {
  const { state } = useAccount();
  const account = useAccountKey();
  const api = useSignedInApi();
  const { offline } = useRealtime();
  const viewer = useViewer();
  const { canPlay, downloaded } = useAvailabilityNow();
  const cache = useStreamingCache();
  const { setLiked } = useLibraryActions();
  const trackStore = useTrackStore();
  const actions = usePlaybackActions();
  const runtime = useSessionRuntime();
  const thisDeviceId = runtime?.thisDeviceId ?? '';
  const header = useSessionSelection(selectSessionHeader, sameSessionHeader);
  const track = useCurrentTrack();
  const likedCurrent = useLiked('track', track?.id, track?.liked);

  const [screens, setScreens] = useState<Screen[]>(noScreens);
  const screensRef = useRef(screens);
  const navigate = useCallback((next: Screen[]) => {
    screensRef.current = next;
    setScreens(next);
  }, []);
  const top = screens.at(-1);
  const queueOpen = top?.id === queueId;
  const enabled = car.connected;
  const playingHere = Boolean(thisDeviceId && header.activeDeviceId === thisDeviceId);
  const currentTrackId = playingHere ? header.current?.trackId : undefined;
  const { tabs, page, buildInitialPage } = useCarPlayBrowse({ enabled, limits: car, route: top?.route ?? null, currentTrackId });
  const [queueOffset, setQueueOffset] = useState(0);
  const selectQueue = useCallback(
    (snapshot: SessionClientSnapshot): QueueSlices => (queueOpen
      ? { manual: snapshot.queue.manual, queue: snapshot.queue.queue, autoplayQueue: snapshot.queue.autoplayQueue, autoplay: snapshot.session.autoplay }
      : emptyQueueSlices),
    [queueOpen],
  );
  const queueSlices = useSessionSelection(selectQueue, sameQueueSlices);
  const upcoming = useMemo(
    () => (queueOpen
      ? [...queueSlices.manual, ...queueSlices.queue, ...(queueSlices.autoplay ? queueSlices.autoplayQueue : [])]
      : emptyEntries),
    [queueOpen, queueSlices],
  );
  const upNext = useCarPlayQueue({
    enabled: enabled && queueOpen, limits: car, current: header.current, entries: upcoming,
    offset: queueOffset, onPage: setQueueOffset,
  });

  // Retain the latest rendered page for every screen currently on the stack so popping Back or
  // re-opening an existing lower screen never drops actions or flashes "Loading…".
  const renderedPagesRef = useRef(new Map<string, BrowsePage>());
  const visiblePage = queueOpen ? upNext : page;
  const pages = useMemo(() => {
    const map = renderedPagesRef.current;
    const keepIds = new Set([...tabs.map(tab => tab.list.id), ...screens.map(screen => screen.id)]);
    for (const id of map.keys()) {
      if (!keepIds.has(id)) map.delete(id);
    }
    for (const tab of tabs) map.set(tab.list.id, tab);
    if (visiblePage) map.set(visiblePage.list.id, visiblePage);
    return [...map.values()];
  }, [screens, tabs, visiblePage]);

  const favorite = track ? { available: true, active: likedCurrent } : { available: false, active: false };
  const albumId = header.current?.albumId ?? track?.album?.id;
  const artist = track?.artists[0];
  const nowPlaying = {
    shuffle: header.shuffle, repeat: header.repeat,
    liked: favorite.available ? favorite.active : null,
    hasTrack: playingHere && Boolean(header.current),
    upNext: Boolean(header.current || header.hasUpcoming), album: Boolean(albumId || artist),
  };

  // Track root readiness independently from incremental tab updates so an in-flight update
  // never flips `ready` back to `false` and drops taps; retry cleanly if `setRoot` fails.
  const rootApplied = useRef<{ generation: number; account: string | null; json: string; ready: boolean } | null>(null);
  const [rootRetry, setRootRetry] = useState(0);
  const lastSentPageJson = useRef(new Map<string, string>());
  useEffect(() => {
    if (!enabled) {
      rootApplied.current = null;
      lastSentPageJson.current.clear();
      navigate(noScreens);
      return;
    }
    // Native `_launch` already shows "Opening Squirmy…" while the account restores; avoid
    // replacing the root template and destroying the renderer before sign-in state is known.
    if (state.status === 'restoring') return;
    const lists = tabs.map(tab => tab.list);
    if (!lists.length) return;
    const json = JSON.stringify(lists);
    const before = rootApplied.current;
    const reset = !before || before.generation !== car.generation || before.account !== account;
    if (!reset && before.json === json && before.ready) return;
    if (reset) {
      lastSentPageJson.current.clear();
      navigate(noScreens);
    }
    const request = { generation: car.generation, account, json, ready: !reset && Boolean(before?.ready) };
    rootApplied.current = request;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    void sendRoot(native, lists, json, reset).then(ok => {
      if (rootApplied.current?.generation !== car.generation || rootApplied.current.account !== account) return;
      if (ok) {
        rootApplied.current.ready = true;
      } else if (rootApplied.current === request) {
        rootApplied.current = null;
        retryTimer = setTimeout(() => setRootRetry(value => value + 1), 300);
      }
    }, () => {
      if (rootApplied.current === request) {
        rootApplied.current = null;
        retryTimer = setTimeout(() => setRootRetry(value => value + 1), 300);
      }
    });
    return () => clearTimeout(retryTimer);
  }, [native, car.generation, enabled, account, state.status, tabs, navigate, rootRetry]);

  const pageJson = visiblePage ? JSON.stringify(visiblePage.list) : undefined;
  useEffect(() => {
    if (!enabled || !visiblePage || !pageJson) return;
    if (lastSentPageJson.current.get(visiblePage.list.id) === pageJson) return;
    lastSentPageJson.current.set(visiblePage.list.id, pageJson);
    void sendUpdate(native, visiblePage.list, pageJson).catch(() => undefined);
  }, [native, enabled, visiblePage, pageJson]);

  const { shuffle, repeat, liked, hasTrack, upNext: hasQueue, album } = nowPlaying;
  useEffect(() => {
    if (enabled) void native.setNowPlaying({ shuffle, repeat, liked, hasTrack, upNext: hasQueue, album }).catch(() => undefined);
  }, [native, enabled, car.generation, shuffle, repeat, liked, hasTrack, hasQueue, album]);

  const alerted = useRef<number | null>(null);
  useEffect(() => {
    if (state.status === 'signedIn' && alerted.current !== null) {
      alerted.current = null;
      void native.dismissAlert?.().catch(() => undefined);
      return;
    }
    if (!car.active || state.status === 'restoring' || state.status === 'signedIn' || alerted.current === car.generation) return;
    alerted.current = car.generation;
    const title = state.status === 'pending' ? 'Waiting for approval' : 'Sign in on your iPhone';
    const detail = state.status === 'pending' ? pendingApprovalMessage : signInMessage;
    void native.showAlert(title, detail).catch(() => undefined);
  }, [native, car.active, car.generation, state.status]);

  const hasLocalTrack = useCallback((tracks: readonly TrackSummary[]) =>
    tracks.some(song => downloaded(song.id) || Boolean(cache?.has(song.id))), [cache, downloaded]);

  const live = useRef({
    account, api, pages, actions, current: header.current, track, favorite, offline, viewer, canPlay, hasLocalTrack,
    albumId, artist, connection: header.connection, thisDeviceId, buildInitialPage,
  });
  live.current = {
    account, api, pages, actions, current: header.current, track, favorite, offline, viewer, canPlay, hasLocalTrack,
    albumId, artist, connection: header.connection, thisDeviceId, buildInitialPage,
  };
  // Screen ids whose `native.push` is still in flight; an earlier delayed `onTemplateAppear`
  // (e.g. from a tab switch or pop) must never prune them out of `screensRef` and leave them stuck on "Loading…".
  const pendingPushesRef = useRef(new Set<string>());
  const [gate] = useState(() => new ReadinessGate());
  useEffect(() => gate.notify());
  useEffect(() => {
    let disposed = false;
    let selectionInFlight: CarPlaySelection | undefined;
    let visibleTemplate: string | undefined;
    const pendingPushes = pendingPushesRef.current;

    const appear = native.addListener('onTemplateAppear', ({ templateId, stack, generation }) => {
      if (generation !== getCarPlayState().generation) return;
      visibleTemplate = templateId;
      gate.notify();
      const previous = screensRef.current;
      const next = previous.filter(screen => stack.includes(screen.id) || pendingPushes.has(screen.id));
      if (next.length !== previous.length) navigate(next);
    });

    const open = async (route: BrowseRoute | null, finishRequestId?: string) => {
      const initialPage = route ? live.current.buildInitialPage(route) : queueLoadingPage();
      const id = initialPage.list.id;
      const previous = screensRef.current;
      const existing = previous.findIndex(screen => screen.id === id);
      if (existing >= 0) {
        const rendered = renderedPagesRef.current.get(id) ?? initialPage;
        const json = JSON.stringify(rendered.list);
        lastSentPageJson.current.set(id, json);
        await sendPush(native, rendered.list, json, finishRequestId);
        return;
      }
      if (!route) setQueueOffset(0);
      renderedPagesRef.current.set(id, initialPage);
      const initialJson = JSON.stringify(initialPage.list);
      lastSentPageJson.current.set(id, initialJson);
      pendingPushes.add(id);
      navigate([...previous, { id, route }]);
      try {
        if (!(await sendPush(native, initialPage.list, initialJson, finishRequestId))) {
          lastSentPageJson.current.delete(id);
          if (screensRef.current.at(-1)?.id === id) navigate(previous);
          return;
        }
        // Only send a post-push update if newer data rendered while the push was in flight.
        const rendered = renderedPagesRef.current.get(id);
        if (rendered) {
          const nextJson = JSON.stringify(rendered.list);
          if (nextJson !== lastSentPageJson.current.get(id)) {
            lastSentPageJson.current.set(id, nextJson);
            await sendUpdate(native, rendered.list, nextJson);
          }
        }
      } catch (error) {
        lastSentPageJson.current.delete(id);
        if (screensRef.current.at(-1)?.id === id) navigate(previous);
        throw error;
      } finally {
        pendingPushes.delete(id);
      }
    };

    const select = async (event: CarPlaySelection) => {
      const { generation, requestId, templateId, itemId } = event;
      const { account, api, actions } = live.current;
      const valid = () => !disposed && getCarPlayState().connected && getCarPlayState().generation === generation
        && live.current.account === account && live.current.api === api && rootApplied.current?.account === account && rootApplied.current.ready;
      // An incoming native selection proves `templateId` was visible when tapped; update
      // `visibleTemplate` immediately so fast taps after tab switches aren't rejected by a lagging event.
      visibleTemplate = templateId;
      const stillVisible = () => valid() && (!visibleTemplate || visibleTemplate === templateId);
      const expires = Date.now() + 10_000;
      let releaseSelection: ReturnType<typeof setTimeout> | undefined;
      let playing = false;
      let finishedNativeSelection = !requestId;
      try {
        if (!valid() || selectionInFlight?.generation === generation) return;
        selectionInFlight = event;
        releaseSelection = setTimeout(() => {
          if (selectionInFlight === event) selectionInFlight = undefined;
        }, 10_000);
        if (templateId === 'now-playing') {
          const { albumId, artist, track, favorite } = live.current;
          switch (itemId) {
            case 'shuffle': return actions.toggleShuffle();
            case 'repeat': return actions.cycleRepeat();
            case 'like': if (track && favorite.available) setLiked('track', track.id, !favorite.active, track.title); return;
            case 'up-next': return await open(null);
            case 'album':
              if (albumId) return await open({ type: 'album', id: albumId, title: track?.album?.title ?? 'Album' });
              if (artist) return await open({ type: 'artist', id: artist.id, title: artist.name });
              return;
          }
        }

        const action = renderedPagesRef.current.get(templateId)?.actions[itemId]
          ?? live.current.pages.find(page => page.list.id === templateId)?.actions[itemId];
        if (!action) return;
        const canContinue = () => stillVisible() && Date.now() < expires;
        const readyFor = (localReady: boolean) => () => canContinue() && isPlaybackReady({
          thisDeviceId: live.current.thisDeviceId,
          connection: live.current.connection,
          offline: live.current.offline,
          localReady,
        });
        const waitForReady = (localReady: boolean) => gate.wait(
          readyFor(localReady),
          canContinue,
          Math.min(PLAYBACK_READY_WAIT_MS, Math.max(0, expires - Date.now())),
        );
        if (action.type === 'open') {
          finishedNativeSelection = true;
          await open(action.route, requestId || undefined);
          return;
        }
        if (action.type === 'run') {
          await action.run();
          return;
        }
        const initialLocalReady = action.type === 'play'
          ? live.current.hasLocalTrack(action.tracks)
          : live.current.hasLocalTrack([action.track]);
        if (!await waitForReady(initialLocalReady)) {
          if (canContinue()) await native.showAlert('Connecting to playback', 'Try again in a moment.');
          return;
        }
        switch (action.type) {
          case 'play': {
            const tracks = action.loadTracks ? await action.loadTracks() : action.tracks;
            const localReady = live.current.hasLocalTrack(tracks);
            if (action.loadTracks && !await waitForReady(localReady)) {
              if (canContinue()) await native.showAlert('Connecting to playback', 'Try again in a moment.');
              return;
            }
            if (readyFor(localReady)()) {
              trackStore.prime(tracks);
              playing = live.current.actions.playHere(tracks, action.options);
            }
            break;
          }
          case 'queue':
            playing = live.current.actions.playQueueEntryHere(action.entryId, action.track);
            break;
        }
        if (!playing && canContinue()) {
          await native.showAlert('Nothing to play', 'Choose a song that’s available on this iPhone.');
        }
      } catch {
        if (stillVisible() && Date.now() < expires) await native.showAlert('Couldn’t complete that action', 'Check your server connection and try again.').catch(() => undefined);
      } finally {
        clearTimeout(releaseSelection);
        if (!finishedNativeSelection && requestId) {
          finishedNativeSelection = true;
          void native.finishSelection(requestId).catch(() => undefined);
        }
        if (playing && valid()) {
          await native.showNowPlaying().catch(() => undefined);
        }
        if (selectionInFlight === event) selectionInFlight = undefined;
      }
    };
    const selection = native.addListener('onSelect', event => { void select(event); });
    return () => {
      disposed = true;
      gate.notify();
      selection.remove();
      appear.remove();
    };
  }, [gate, native, navigate, setLiked, trackStore]);

  return null;
}

/** Mounted only while a Siri media intent is being answered. */
function MediaIntentRunner({ native, intent, owners, onOwn, onRemove }: {
  native: Native;
  intent: MediaIntent;
  owners: React.RefObject<Map<string, string | null>>;
  onOwn: (id: string, account: string | null) => void;
  onRemove: (id: string) => void;
}) {
  const { state } = useAccount();
  const account = useAccountKey();
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const libraryStore = useLibraryStore();
  const downloads = useDownloadManager();
  const cache = useStreamingCache();
  const { offline, holdOpen } = useRealtime();
  const viewer = useViewer();
  const { canPlay } = useAvailabilityNow();
  const trackStore = useTrackStore();
  const actions = usePlaybackActions();
  const runtime = useSessionRuntime();
  const connection = useSessionSelection(snapshot => snapshot.connection, Object.is);
  const restoring = state.status === 'restoring';
  const [gate] = useState(() => new ReadinessGate());
  const current = { account, api, actions, canPlay, offline, viewer, libraryStore, downloads, cache, runtime, connection, queryClient, trackStore };
  const live = useRef(current);
  live.current = current;
  useEffect(() => gate.notify());

  useEffect(() => {
    const release = holdOpen();
    return () => {
      // Keep the socket open between Siri's resolve and handle phases.
      if (intent.resolve) setTimeout(release, 5_000);
      else release();
    };
  }, [intent, holdOpen]);

  // One lifetime per request and account. A runtime appearing, a token refresh or the socket
  // reconnecting can wake a waiter, but must never restart a search or dispatch a second play.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let trackedSession: typeof live.current.runtime = null;
    let commands: CommandTracker | undefined;
    let dispatchFailed = false;
    const deadline = Math.min(intent.expiresAt - 250, Date.now() + 10_000);
    const remaining = () => deadline - Date.now();
    const isCurrent = () => !signal.aborted && remaining() > 0 && live.current.account === account;
    const finish = (success: boolean, match?: MediaMatch) => {
      if (signal.aborted) return;
      clearTimeout(timer);
      commands?.dispose();
      controller.abort();
      gate.notify();
      void native.completeMediaIntent(intent.id, success, match).catch(() => undefined);
      onRemove(intent.id);
    };
    const timer = setTimeout(() => finish(false), Math.max(0, remaining()));
    const wait = (ready: () => boolean) => gate.wait(ready, isCurrent, remaining());
    const runAction = <T,>(fn: () => T): T => {
      const currentRuntime = live.current.runtime;
      if (!currentRuntime) {
        dispatchFailed = true;
        throw new Error('Missing playback runtime');
      }
      if (trackedSession && trackedSession !== currentRuntime) {
        dispatchFailed = true;
        throw new Error('Playback runtime changed');
      }
      if (typeof currentRuntime.trackCommands !== 'function') return fn();
      if (!trackedSession) {
        trackedSession = currentRuntime;
        commands = currentRuntime.trackCommands();
      }
      const before = commands!.count;
      const result = commands!.capture(fn);
      if (commands!.count === before) dispatchFailed = true;
      return result;
    };
    const answer = async () => {
      const owner = owners.current.get(intent.id);
      if (owner && owner !== account) return finish(false);
      if (restoring) return;
      if (!account || !live.current.api || !isCurrent()) return finish(false);
      onOwn(intent.id, account);
      if (!intent.resolve && !await wait(() => Boolean(live.current.runtime?.thisDeviceId))) return finish(false);
      // A headless launch can reach this point before the indexes are read. They are local
      // reads and can complete long before realtime decides that the phone is offline.
      if (live.current.offline || live.current.connection !== 'online') {
        const { downloads, cache, libraryStore } = live.current;
        await Promise.all([downloads?.ready, cache?.ready, libraryStore?.start()]);
      }
      if (!isCurrent()) return;
      const { api, viewer, offline, queryClient, libraryStore, downloads, cache, connection } = live.current;
      if (!api) return finish(false);
      const ready = () => isPlaybackReady({
        thisDeviceId: live.current.runtime?.thisDeviceId ?? '',
        offline: live.current.offline, connection: live.current.connection,
      });
      const context: MediaContext = {
        api, viewer, offline, queryClient, libraryStore, downloads, cache,
        preferLocal: !offline && connection !== 'online',
        canPlay: track => live.current.canPlay(track), isCurrent, signal,
        actions: {
          playHere: (...args) => runAction(() => live.current.actions.playHere(...args)),
          resumeHere: () => runAction(() => live.current.actions.resumeHere()),
          enqueue: (...args) => runAction(() => live.current.actions.enqueue(...args)),
          setRepeat: mode => runAction(() => live.current.actions.setRepeat(mode)),
        },
        waitForConnection: () => wait(ready),
        prime: tracks => live.current.trackStore.prime(tracks),
      };
      if (intent.resolve) {
        const match = await resolveMedia(intent, context);
        return finish(Boolean(match) && isCurrent(), match);
      }
      if (!intent.mediaId && !intent.query && intent.resume && !ready()) {
        const snapshot = live.current.runtime?.snapshot();
        const entry = snapshot?.session.current ?? snapshot?.queue.manual[0] ?? snapshot?.queue.queue[0];
        const local = entry && (downloads?.isDownloaded(entry.trackId) || cache?.has(entry.trackId));
        if (!local && !await wait(ready)) return finish(false);
      }
      const started = await playMedia(intent, context);
      const session = live.current.runtime;
      if (!started || dispatchFailed || !session || !isCurrent() || (trackedSession && trackedSession !== session)) return finish(false);
      const queued = Boolean(intent.placement);
      const done = await session.settled(queued ? 'command' : 'playback', remaining(), {
        requireLocal: !queued,
        signal,
        ...(commands ? { commands } : {}),
      });
      const snapshot = session.snapshot();
      const sameRuntime = Boolean(live.current.runtime) && (!trackedSession || live.current.runtime === session);
      finish(done && isCurrent() && sameRuntime && (queued || (snapshot.session.playing && snapshot.isActiveDevice)));
    };
    void answer().catch(() => finish(false));
    return () => {
      clearTimeout(timer);
      commands?.dispose();
      controller.abort();
      gate.notify();
    };
  }, [account, restoring, gate, intent, native, onOwn, onRemove, owners]);

  return null;
}
