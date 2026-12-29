import type { ConnectionStatus, SessionClientSnapshot } from '@squirmy/client-core';
import type { QueueEntry, RepeatMode, TrackSummary } from '@squirmy/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useAccount, useAccountKey, useSignedInApi } from '../account/AccountProvider';
import { useLibraryActions, useLiked, useTrackStore } from '../data/library';
import { useRealtime } from '../data/realtime';
import { useAvailabilityNow, useDownloadManager, useViewer } from '../downloads/DownloadsProvider';
import { useLibraryStore } from '../library-store/hooks';
import { useCurrentTrack, usePlaybackActions, useSessionRuntime, useSessionSelection } from '../playback';
import { useStreamingCache } from '../streamingCache/context';
import { CarPlay, getCarPlayState, useCarPlayState, type CarPlaySelection, type CarPlayState, type MediaIntent, type MediaMatch } from './bridge';
import { useCarPlayBrowse, useCarPlayQueue } from './browse';
import { useNativeSync } from './nativeSync';
import { canStartLocally, isPlaybackReady, PLAYBACK_READY_WAIT_MS, ReadinessGate } from './readiness';
import { playMedia, resolveMedia, type MediaContext } from './siri';
import { pendingApprovalMessage, signInMessage, type BrowsePage, type BrowseRoute, type CarPlayList } from './templates';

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
    && a.current?.state === b.current?.state
    && a.current?.blocked === b.current?.blocked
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

/** Native reveals an existing template by popping to it, otherwise it pushes. */
function reveal(stack: Screen[], screen: Screen): Screen[] {
  const existing = stack.findIndex(item => item.id === screen.id);
  return [...(existing < 0 ? stack : stack.slice(0, existing)), screen];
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
    {car.connected && <CarPlaySession key={car.generation} native={native} car={car} />}
    {intent && <MediaIntentRunner native={native} intent={intent} owners={intentOwners}
      onOwn={ownIntent} onRemove={removeIntent} />}
  </>;
}

/** Keep native writes ordered across account changes, but never reuse another account's pages or selections. */
function CarPlaySession({ native, car }: { native: Native; car: CarPlayState }) {
  const { state } = useAccount();
  const account = useAccountKey();
  const roots = useRef(Promise.resolve());
  const alerted = useRef<string | null>(null);
  const notice = state.status === 'pending' ? 'pending' : state.status === 'signIn' || state.status === 'connect' ? 'signIn' : null;
  useNativeSync(notice && !car.active ? null : notice ?? 'dismiss', async current => {
    if (notice === alerted.current) return true;
    if (alerted.current && native.dismissAlert && !await native.dismissAlert()) return false;
    alerted.current = null;
    if (!notice || !current()) return true;
    const ok = notice === 'pending'
      ? await native.showAlert('Waiting for approval', pendingApprovalMessage)
      : await native.showAlert('Sign in on your iPhone', signInMessage);
    if (ok) alerted.current = notice;
    return ok;
  });

  return <CarPlayContent key={account} native={native} car={car} roots={roots} />;
}

function CarPlayContent({ native, car, roots }: {
  native: Native; car: CarPlayState; roots: React.RefObject<Promise<void>>;
}) {
  const { state } = useAccount();
  const { offline } = useRealtime();
  const { canPlay, downloaded, fileAllowed } = useAvailabilityNow();
  const cache = useStreamingCache();
  const { setLiked } = useLibraryActions();
  const trackStore = useTrackStore();
  const actions = usePlaybackActions();
  const runtime = useSessionRuntime();
  const thisDeviceId = runtime?.thisDeviceId ?? '';
  const header = useSessionSelection(selectSessionHeader, sameSessionHeader);
  const track = useCurrentTrack();
  const liked = useLiked('track', track?.id, track?.liked);
  const [gate] = useState(() => new ReadinessGate());

  // Native appearances prune only the confirmed stack. Keep a push separate until it
  // succeeds, including a re-open of an id whose Back event hasn't arrived yet.
  const [stack, setStack] = useState<Screen[]>(noScreens);
  const [opening, setOpening] = useState<Screen>();
  const screens = useMemo(() => opening ? reveal(stack, opening) : stack, [opening, stack]);
  const top = screens.at(-1);
  const queueOpen = top?.id === queueId;
  const playingHere = Boolean(thisDeviceId && header.activeDeviceId === thisDeviceId
    && header.current && header.current.state !== 'failed' && !header.current.blocked);
  const currentTrackId = playingHere ? header.current?.trackId : undefined;
  const { tabs, page, buildInitialPage } = useCarPlayBrowse({
    enabled: car.connected, limits: car, route: top?.route ?? null, currentTrackId, ...{ screens },
  });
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
  const upNext: (BrowsePage & { offset?: number }) | null = useCarPlayQueue({
    enabled: car.connected && queueOpen, limits: car, current: header.current, entries: upcoming,
    offset: queueOffset, onPage: setQueueOffset, ...{ playingHere },
  });
  const shownOffset = upNext?.offset;
  useLayoutEffect(() => {
    if (shownOffset !== undefined && shownOffset !== queueOffset) setQueueOffset(shownOffset);
  }, [queueOffset, shownOffset]);

  const ready = useRef(false);
  const lists = useMemo(() => tabs.map(tab => tab.list), [tabs]);
  const rootJson = useMemo(() => state.status !== 'restoring' && lists.length ? JSON.stringify(lists) : null, [lists, state.status]);
  useNativeSync(rootJson, async () => {
    if (!rootJson || !await sendRoot(native, lists, rootJson, !ready.current)) return false;
    ready.current = true;
    gate.notify();
    return true;
  }, roots);

  // Store actions by screen instance, only after React commits. A failed reveal can
  // then return to the previous instance without replacing its actions or offset.
  const pages = useRef(new WeakMap<Screen, BrowsePage>());
  const sent = useRef(new WeakMap<Screen, string>());
  const visible = queueOpen ? upNext : page;
  useLayoutEffect(() => {
    if (top && visible?.list.id === top.id) pages.current.set(top, visible);
  }, [top, visible]);
  const pageJson = !opening && visible && top?.id === visible.list.id ? JSON.stringify(visible.list) : null;
  useNativeSync(pageJson, async () => {
    if (!top || !visible || !pageJson || sent.current.get(top) === pageJson) return true;
    await sendUpdate(native, visible.list, pageJson);
    sent.current.set(top, pageJson);
    return true;
  });

  const albumId = header.current?.albumId ?? track?.album?.id;
  const artist = track?.artists[0];
  const nowPlaying = {
    shuffle: header.shuffle, repeat: header.repeat,
    liked: track ? liked : null, hasTrack: playingHere,
    upNext: Boolean(header.current || header.hasUpcoming), album: Boolean(albumId || artist),
  };
  const nowPlayingJson = JSON.stringify(nowPlaying);
  const applied = useRef<string | null>(null);
  useNativeSync(nowPlayingJson, async () => {
    await native.setNowPlaying(nowPlaying);
    applied.current = nowPlayingJson;
    gate.notify();
    return true;
  });

  const snapshot = {
    actions, trackStore, setLiked, track, liked, albumId, artist, playingHere, nowPlayingJson,
    thisDeviceId, offline, connection: header.connection, canPlay,
    local: (id: string) => (downloaded(id) || Boolean(cache?.has(id))) && fileAllowed(id),
    tabs, screens, buildInitialPage,
  };
  const live = useRef(snapshot);
  useLayoutEffect(() => {
    live.current = snapshot;
    gate.notify();
  });

  useLayoutEffect(() => {
    let disposed = false;
    let pushing = false;
    let lastPush: Screen | undefined;
    let selection: { templateId: string; navigating: boolean; cancel: () => void } | undefined;
    const connected = () => !disposed && getCarPlayState().connected && getCarPlayState().generation === car.generation;
    const alert = (title: string, detail: string) => {
      if (connected()) void native.showAlert(title, detail).catch(() => undefined);
    };
    const navigationFailed = () => alert('Couldn’t open that screen', 'Go back and try again.');

    const appear = native.addListener('onTemplateAppear', ({ templateId, stack, generation }) => {
      if (!connected() || generation !== car.generation) return;
      if (selection && templateId !== selection.templateId && !selection.navigating) selection.cancel();
      // A Back event may reach JS after the push promise, followed by the real
      // appearance of that same template. Retain one target to reconcile either order.
      const shown = lastPush?.id === templateId ? lastPush : undefined;
      setStack(previous => {
        const next = previous.every(screen => stack.includes(screen.id))
          ? previous : previous.filter(screen => stack.includes(screen.id));
        return shown && !next.includes(shown) ? reveal(next, shown) : next;
      });
      gate.notify();
    });

    const open = async (route: BrowseRoute | null, requestId?: string): Promise<boolean> => {
      if (pushing) return false;
      pushing = true;
      try {
        if (!ready.current && !await gate.wait(() => ready.current, connected, PLAYBACK_READY_WAIT_MS)) {
          navigationFailed();
          return false;
        }
        if (!connected()) return false;
        const initial = route ? live.current.buildInitialPage(route) : null;
        const screen = { id: initial?.list.id ?? queueId, route };
        if (initial) {
          const previous = live.current.screens.find(item => item.id === screen.id);
          const cached = previous && pages.current.get(previous);
          pages.current.set(screen, cached && !cached.list.loading ? cached : initial);
        } else {
          setQueueOffset(0);
        }
        setOpening(screen);
        // Up Next subscribes only while open. Let its first committed render supply
        // the actual first page, even when we are re-opening a paged queue.
        if (!initial) await gate.wait(() => pages.current.has(screen), connected, 1000);
        const first = pages.current.get(screen);
        if (!connected()) return false;
        if (!first) {
          navigationFailed();
          return false;
        }
        const json = JSON.stringify(first.list);
        if (!await sendPush(native, first.list, json, requestId)) {
          navigationFailed();
          return false;
        }
        if (connected()) {
          lastPush = screen;
          sent.current.set(screen, json);
          setStack(previous => reveal(previous, screen));
        }
        return true;
      } catch {
        navigationFailed();
        return false;
      } finally {
        pushing = false;
        if (!disposed) setOpening(undefined);
      }
    };

    const control = async (itemId: string) => {
      const { actions, track, albumId, artist } = live.current;
      if (!live.current.playingHere) return;
      switch (itemId) {
        case 'shuffle': return actions.toggleShuffle();
        case 'repeat': return actions.cycleRepeat();
        case 'like':
          if (track) {
            // Another tap can arrive before React commits the optimistic heart.
            live.current.liked = !live.current.liked;
            live.current.setLiked('track', track.id, live.current.liked, track.title);
          }
          return;
        case 'up-next': return open(null);
        case 'album':
          if (albumId) {
            // CPListTemplate's navigation title is immutable. Give the playing
            // track's summary time to arrive before creating the template.
            const title = () => live.current.track?.album?.id === albumId ? live.current.track.album.title : undefined;
            const current = () => connected() && live.current.playingHere && live.current.albumId === albumId;
            if (!title()) await gate.wait(() => Boolean(title()), current, 1500);
            if (current()) return open({ type: 'album', id: albumId, title: title() ?? 'Album' });
          } else if (artist) return open({ type: 'artist', id: artist.id, title: artist.name });
          return;
      }
    };

    const select = async ({ generation, requestId, templateId, itemId }: CarPlaySelection) => {
      let finished = !requestId;
      const finish = () => {
        if (finished) return;
        finished = true;
        void native.finishSelection(requestId).catch(() => undefined);
      };
      if (!connected() || generation !== car.generation) return finish();
      if (templateId === 'now-playing') {
        try {
          await control(itemId);
        } catch {
          alert('Couldn’t complete that action', 'Try again in a moment.');
        } finally {
          finish();
        }
        return;
      }
      if (!ready.current || selection || pushing) return finish();
      const screen = live.current.screens.find(item => item.id === templateId);
      const rendered = screen ? pages.current.get(screen) : live.current.tabs.find(tab => tab.list.id === templateId);
      const action = rendered?.actions[itemId];
      if (!action) return finish();

      const controller = new AbortController();
      const expires = Date.now() + 10_000;
      let loadTimer: ReturnType<typeof setTimeout> | undefined;
      const canContinue = () => connected() && selection?.cancel === cancel && Date.now() < expires;
      const cancel = () => {
        clearTimeout(timer);
        clearTimeout(loadTimer);
        if (selection?.cancel === cancel) selection = undefined;
        controller.abort();
        gate.notify();
        finish();
      };
      const timer = setTimeout(cancel, 10_000);
      selection = { templateId, navigating: action.type === 'open', cancel };
      try {
        if (action.type === 'open') {
          // Native finishes the row on a successful push. Keep the fallback for
          // exceptions before dispatch, decode errors, and rejected navigation.
          if (await open(action.route, requestId || undefined)) finished = true;
          return;
        }
        if (action.type === 'run') {
          await action.run();
          return;
        }
        let start = action.type === 'play' ? action.options.start : 0;
        const shuffle = action.type === 'play' && action.options.shuffle;
        let tracks = action.type === 'play' ? action.tracks : [action.track];
        const readyFor = () => {
          const { thisDeviceId, connection, offline, canPlay, local } = live.current;
          return isPlaybackReady({
            thisDeviceId, connection, offline,
            localReady: connection !== 'online' && !offline && canStartLocally(tracks, { start, shuffle }, canPlay, local),
          });
        };
        const waitForReady = async () => {
          const ok = await gate.wait(readyFor, canContinue, Math.min(PLAYBACK_READY_WAIT_MS, expires - Date.now()));
          if (!ok && canContinue()) alert('Connecting to playback', 'Try again in a moment.');
          return ok && canContinue();
        };
        if (!await waitForReady()) return;
        let playing: boolean;
        if (action.type === 'play') {
          if (action.loadTracks && !live.current.offline && live.current.connection === 'online') {
            const load: (signal?: AbortSignal) => Promise<readonly TrackSummary[]> = action.loadTracks;
            const selected = start === undefined ? undefined : tracks[start]?.id;
            // Leave time to play a saved song if the server stops answering mid-page.
            loadTimer = setTimeout(() => controller.abort(), Math.max(0, expires - Date.now() - 500));
            try {
              tracks = await load(controller.signal);
            } catch (error) {
              if (!canContinue()) return;
              tracks = tracks.filter(track => live.current.canPlay(track) && live.current.local(track.id));
              if (!tracks.length) throw error;
            } finally {
              clearTimeout(loadTimer);
            }
            if (!canContinue()) return;
            // An offline fallback can filter earlier rows. Never play the song
            // that happened to inherit the index of the tapped row.
            if (start !== undefined && tracks[start]?.id !== selected) {
              start = tracks.findIndex(track => track.id === selected);
              if (start < 0) {
                alert('Song unavailable', 'Choose a song that’s available on this iPhone.');
                return;
              }
            }
            if (!await waitForReady()) return;
          }
          live.current.trackStore.prime(tracks);
          playing = live.current.actions.playHere(tracks, { ...action.options, start });
        } else {
          playing = live.current.actions.playQueueEntryHere(action.entryId, action.track);
        }
        if (!playing) {
          if (canContinue()) alert('Nothing to play', 'Choose a song that’s available on this iPhone.');
          return;
        }
        finish();
        const published = () => live.current.playingHere && applied.current === live.current.nowPlayingJson;
        if (await gate.wait(published, canContinue, PLAYBACK_READY_WAIT_MS) && canContinue()) {
          if (!await native.showNowPlaying().catch(() => false)) navigationFailed();
        }
      } catch {
        if (canContinue()) alert('Couldn’t complete that action', 'Check your server connection and try again.');
      } finally {
        cancel();
      }
    };
    const listener = native.addListener('onSelect', event => { void select(event); });
    return () => {
      disposed = true;
      selection?.cancel();
      gate.notify();
      listener.remove();
      appear.remove();
    };
  }, [car.generation, gate, native]);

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
  const { offline, holdOpen } = useRealtime();
  const viewer = useViewer();
  const { canPlay } = useAvailabilityNow();
  const trackStore = useTrackStore();
  const actions = usePlaybackActions();
  const runtime = useSessionRuntime();
  const connection = useSessionSelection(snapshot => snapshot.connection, Object.is);
  const thisDeviceId = runtime?.thisDeviceId ?? '';

  const live = useRef({ account, actions, canPlay, offline, viewer, libraryStore, downloads });
  live.current = { account, actions, canPlay, offline, viewer, libraryStore, downloads };

  useEffect(() => {
    const timer = setTimeout(() => onRemove(intent.id), Math.max(0, intent.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [intent, onRemove]);

  useEffect(() => {
    const release = holdOpen();
    return () => {
      // Keep the socket held briefly after a Siri `resolve` phase so BackgroundPresence doesn't
      // park and disconnect the socket right before Siri's follow-up `handle` phase arrives.
      if (intent.resolve) {
        setTimeout(release, 5_000);
      } else {
        release();
      }
    };
  }, [intent, holdOpen]);

  const settled = state.status !== 'restoring' && (!api || intent.resolve || isPlaybackReady({ thisDeviceId, connection, offline }));
  useEffect(() => {
    const owner = owners.current.get(intent.id);
    if (owner && owner !== account) {
      void native.completeMediaIntent(intent.id, false).catch(() => undefined);
      onRemove(intent.id);
      return;
    }
    if (!settled) return;
    onOwn(intent.id, account);
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && Date.now() < intent.expiresAt && live.current.account === account;
    if (!isCurrent()) return;
    const finish = (success: boolean, match?: MediaMatch) => {
      clearTimeout(timer);
      if (!isCurrent()) return;
      controller.abort();
      void native.completeMediaIntent(intent.id, success, match).catch(() => undefined);
      onRemove(intent.id);
    };
    const timer = setTimeout(() => finish(false), Math.min(10_000, Math.max(0, intent.expiresAt - Date.now() - 250)));
    const { viewer, offline } = live.current;
    const answer = async () => {
      if (!api) return finish(false);
      const context: MediaContext = {
        api, viewer, offline, queryClient,
        libraryStore: live.current.libraryStore,
        downloads: live.current.downloads,
        canPlay: track => live.current.canPlay(track), isCurrent, signal: controller.signal,
        actions: {
          playHere: (...args) => live.current.actions.playHere(...args),
          resumeHere: () => live.current.actions.resumeHere(),
        },
        prime: tracks => trackStore.prime(tracks),
      };
      if (intent.resolve) {
        const match = await resolveMedia(intent, context);
        return finish(Boolean(match), match);
      }
      const started = await playMedia(intent, context);
      if (!started || !isCurrent()) return finish(false);
      if (offline) return finish(true);
      const remaining = intent.expiresAt - Date.now() - 250;
      const ready = runtime && remaining > 0 && await runtime.settled('playback', remaining);
      const snapshot = runtime?.snapshot();
      finish(Boolean(ready && snapshot?.session.playing && snapshot.isActiveDevice));
    };
    void answer().catch(() => finish(false));
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [account, api, intent, native, onOwn, onRemove, owners, queryClient, runtime, settled, trackStore]);

  return null;
}
