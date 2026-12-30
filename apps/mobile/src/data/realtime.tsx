import { RealtimeBatch, type ChangePlan } from '@squirmy/client-core';
import type { SquirmySocket } from '@squirmy/client-core/socket';
import type { EntityChange, ServerEvent } from '@squirmy/contracts';
import { changedEntityKey, HEARTBEAT_INTERVAL_MS, HEARTBEAT_TIMEOUT_MS, queryKeys } from '@squirmy/contracts/runtime';
import { useQueryClient } from '@tanstack/react-query';
import * as Network from 'expo-network';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type PropsWithChildren } from 'react';
import { AppState } from 'react-native';
import { io } from 'socket.io-client';
import { useAccount } from '../account/AccountProvider';
import { socketAddress } from '../account/address';
import { getCarPlayState, subscribeCarPlay } from '../carplay/bridge';
import { EntityChangeBatch, type EntityChangeInfo } from './changes';
import { Echoes } from './echoes';
import { socketTransports } from './nativeSocket';
import { BackgroundPresence } from './presence';
import { offlineAt, type SocketLink } from './reachability';
import { libraryStoreOf } from '../library-store/registry';
import { refreshAfterReconnect } from './reconnect';
import { ChangeRefetch } from './refetchThrottle';
import { isShownQuery } from '../screenVisibility';
import { scanRoots, scanTotal, type ScanProgress, type ScanRoots } from './scanProgress';

type Keys = readonly (readonly unknown[])[];
/**
 * `own`: the echo of a change this device made, whose result it already shows. `seq`: where
 * the server's sync log stood once it recorded the message (the library store catches up to it).
 */
type TrackFavorite = { trackId: string; liked: boolean };
type MessageInfo = { own: boolean; seq?: string; favorite?: TrackFavorite };
type InvalidateListener = (keys: Keys, info: MessageInfo) => void;
/** Called after the cache took the changes in, with what they set. */
type ChangesListener = (plan: ChangePlan, info: EntityChangeInfo) => void;

type Realtime = {
  /** The signed-in Squirmy user's socket. External accounts keep a local session. */
  socket: SquirmySocket | null;
  /**
   * The socket has been down for a few seconds and no request since was answered; only
   * downloads play. False while signed out.
   */
  offline: boolean;
  /** Calls `listener` with the keys of every `invalidate` the server sends. */
  onInvalidate: (listener: InvalidateListener) => () => void;
  /** Deliver changes to local subscribers for accounts with no server socket. */
  emitExternalInvalidation: (keys: Keys, favorite?: TrackFavorite) => void;
  /** Calls `listener` for every batch of `changes` the server sends, once the cache has them. */
  onChanges: (listener: ChangesListener) => () => void;
  /**
   * A request this device sends will make the server invalidate `key`. Its echo only marks
   * the cached data stale: the caller has already updated it. Cancel the expectation on failure.
   */
  expectEcho: Echoes['expect'];
  /** Playback on this phone keeps the socket open even with both screens hidden. */
  setPlayingHere: (playing: boolean) => void;
  /**
   * Keeps the socket open in the background until the returned function is called, for a
   * request from Siri, Shortcuts or a widget (`BackgroundPresence.hold`).
   */
  holdOpen: () => () => void;
};

/** Retry delay after the server refused the handshake, which socket.io does not retry itself. */
const refusedRetryMs = 5000;
const connectTimeoutMs = 6000;
/** The server pings every few seconds; a socket that heard none for longer than it waits for an answer was suspended with the app. */
const staleAfterMs = HEARTBEAT_INTERVAL_MS + HEARTBEAT_TIMEOUT_MS;

const RealtimeContext = createContext<Realtime>({
  socket: null, offline: false, onInvalidate: () => () => undefined, onChanges: () => () => undefined, expectEcho: () => () => undefined, setPlayingHere: () => undefined,
  emitExternalInvalidation: () => undefined,
  holdOpen: () => () => undefined,
});

/** Separate from `RealtimeContext` so opening the socket on launch does not re-render screens that only read `offline`. */
const OfflineContext = createContext(false);

/** How long invalidations are collected, so a burst refetches each query once. */
const batchMs = 100;

function initiallyVisible(): boolean {
  return AppState.currentState !== 'background' || getCarPlayState().active;
}

/** A covered CarPlay scene stays connected even when iOS can suspend the app. */
function followVisibility(changed: (visible: boolean) => void): () => void {
  let phone = AppState.currentState !== 'background';
  let car = getCarPlayState().active;
  const app = AppState.addEventListener('change', status => {
    // Ignore inactive (e.g. Control Center) until the app actually backgrounds.
    if (status !== 'active' && status !== 'background') return;
    phone = status === 'active';
    if (phone || !car) changed(phone);
  });
  const stopCarPlay = subscribeCarPlay(() => {
    const { active } = getCarPlayState();
    if (active === car) return;
    car = active;
    if (car || !phone) changed(car);
  });
  return () => {
    stopCarPlay();
    app.remove();
  };
}

/**
 * One socket.io connection while signed in, authenticated with the session token.
 * `invalidate` messages refresh the matching queries on screen (collected for `batchMs`, then
 * at most once every few seconds each, see `ChangeRefetch`), and
 * `changes` patch the entities they name where they are cached; a reconnect refreshes what is on
 * screen, since messages may have been missed meanwhile. The connection is renewed when the app returns from being suspended and when
 * the network changes, since iOS drops sockets silently in both cases. While it stays
 * down the app is offline, unless the server answers requests meanwhile (`offlineAt`):
 * a cold start's first connection can take seconds while requests already succeed. In the
 * background with nothing playing here it is closed on purpose (`BackgroundPresence`),
 * which is not offline.
 */
export function RealtimeProvider({ children }: PropsWithChildren) {
  const { state, reach, api } = useAccount();
  const queryClient = useQueryClient();
  const serverUrl = state.status === 'signedIn' ? state.server.url : null;
  const external = state.status === 'signedIn' && state.server.external ? api : null;
  const token = state.status === 'signedIn' && !state.server.external ? state.token : null;
  // Tagged with the session it was opened for: in the render that switches accounts the old
  // one is still in state, and nothing may be built on it for the new account.
  const [opened, setOpened] = useState<{ socket: SquirmySocket; session: string } | null>(null);
  const session = serverUrl && token ? `${serverUrl}\n${token}` : null;
  const socket = opened && opened.session === session ? opened.socket : null;
  // An account switch commits before the previous connection's cleanup runs.
  const [offlineSource, setOfflineSource] = useState<SquirmySocket | typeof external>(null);
  const offline = offlineSource !== null && offlineSource === (external ?? socket);
  const [listeners] = useState(() => new Set<InvalidateListener>());
  const [emitExternalInvalidation] = useState(() => (keys: Keys, favorite?: TrackFavorite) => {
    for (const listener of [...listeners]) listener(keys, { own: false, favorite });
  });
  const [changeListeners] = useState(() => new Set<ChangesListener>());
  const [echoes] = useState(() => new Echoes());
  const playingHere = useRef(false);
  const presence = useRef<BackgroundPresence | null>(null);
  const resumeChecks = useRef<(() => void) | null>(null);
  const [setPlayingHere] = useState(() => (playing: boolean) => {
    const started = !playingHere.current && playing;
    playingHere.current = playing;
    presence.current?.setPlaying(playing);
    if (started) resumeChecks.current?.();
  });
  // Holds outlive a new socket: each is taken on the one open when it was asked for, and on the next.
  const holds = useRef(new Set<{ releases: (() => void)[] }>());
  const [holdOpen] = useState(() => () => {
    const hold = { releases: presence.current ? [presence.current.hold()] : [] };
    holds.current.add(hold);
    resumeChecks.current?.();
    return () => {
      holds.current.delete(hold);
      hold.releases.forEach(release => release());
    };
  });

  // External accounts have no socket heartbeat. Only a failed request or a disconnected
  // network makes them offline. A quiet server can stay reachable indefinitely, including
  // over a LAN that has no internet access.
  useEffect(() => {
    if (!external) return;
    let disposed = false;
    let checking = false;
    let disconnected = false;
    let visible = initiallyVisible();
    let unavailable = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // A download can keep playing through a dead zone with the screen locked. Resume
    // streaming and submit the plays as soon as the network returns, even in the car.
    const active = () => visible || playingHere.current || holds.current.size > 0;
    const check = () => {
      if (disposed || disconnected || checking || !active()) return;
      checking = true;
      void external.auth.me().then(() => update(false), () => update(true)).finally(() => { checking = false; });
    };
    const update = (down: boolean) => {
      if (disposed) return;
      clearTimeout(retry);
      down ||= disconnected;
      const recovered = unavailable && !down;
      unavailable = down;
      setOfflineSource(down ? external : null);
      if (recovered) void refreshAfterReconnect(queryClient);
      if (unavailable && active() && !disconnected) retry = setTimeout(check, 15_000);
    };
    resumeChecks.current = () => { if (unavailable) check(); };
    const follow = () => update((reach.failedAt ?? -1) > (reach.answeredAt ?? -1));
    const answers = reach.subscribe(follow);
    follow();
    const stopVisibility = followVisibility(next => {
      // Either scene can wake first. Refresh just once, when the first becomes visible.
      if (visible === next) return;
      visible = next;
      if (visible) {
        if (unavailable) check();
        else void refreshAfterReconnect(queryClient);
      } else if (!active()) clearTimeout(retry);
    });
    const networkChanged = ({ isConnected }: Network.NetworkState) => {
      if (disposed || isConnected === undefined) return;
      disconnected = !isConnected;
      if (disconnected) update(true);
      else if (unavailable) check();
    };
    let notified = false;
    const network = Network.addNetworkStateListener(state => {
      notified = true;
      networkChanged(state);
    });
    void Network.getNetworkStateAsync().then(state => {
      if (!notified) networkChanged(state);
    }).catch(() => undefined);
    return () => {
      disposed = true;
      resumeChecks.current = null;
      stopVisibility();
      clearTimeout(retry);
      answers();
      network.remove();
      setOfflineSource(null);
    };
  }, [external, queryClient, reach]);

  useEffect(() => {
    if (!serverUrl || !token) return;
    const { origin, path } = socketAddress(serverUrl);
    // WebSocket first; long-polling when it cannot open, e.g. behind a proxy that does not
    // pass on the upgrade. The web app gets the same fallback from socket.io's defaults. On
    // iOS the WebSocket is the app's own, off the main thread (`socketTransports`).
    const next: SquirmySocket = io(origin, {
      path, auth: { token }, transports: socketTransports() ?? ['websocket', 'polling'], tryAllTransports: true, autoConnect: false, timeout: connectTimeoutMs,
    });
    // Stale either way, so the next screen to show the data refetches it; only another
    // device's change is refetched at once.
    const changes = new ChangeRefetch(queryClient, isShownQuery);
    const batch = new RealtimeBatch<'own' | 'others'>(({ keys }) => {
      for (const queryKey of keys.get('own') ?? []) void queryClient.invalidateQueries({ queryKey, refetchType: 'none' });
      changes.changed(keys.get('others') ?? []);
    }, batchMs);
    // Split `changes` packets arrive in bursts during scans and deliveries; gather them over
    // `batchMs` so each burst does one cache pass and one library-store catch-up check.
    const entities = new EntityChangeBatch(queryClient, keys => changes.changed(keys), (plan, info) => {
      for (const listener of [...changeListeners]) listener(plan, info);
    }, batchMs, (entity, id) => echoes.hasPending(changedEntityKey(entity, id)));
    let link: SocketLink = { connected: false, downSince: Date.now(), everConnected: false };
    let lastHeard = Date.now();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let goingOffline: ReturnType<typeof setTimeout> | undefined;
    const heard = () => { lastHeard = Date.now(); };
    // Runs whenever the socket or a request says something new, and again when the wait runs out.
    const updateOffline = () => {
      clearTimeout(goingOffline);
      if (parking.parked) return;
      const at = offlineAt(link, reach);
      const wait = at === null ? null : at - Date.now();
      setOfflineSource(wait !== null && wait <= 0 ? next : null);
      if (wait !== null && wait > 0) goingOffline = setTimeout(updateOffline, wait);
    };
    const markDisconnected = () => {
      link = { ...link, connected: false, downSince: Date.now() };
      updateOffline();
    };
    // A refused handshake usually means the session ended; asking for `me` lets a 401 sign out.
    const recheckSession = () => void queryClient.invalidateQueries({ queryKey: queryKeys.me() });
    // A wake can deliver several events before the handshake completes. Give each attempt
    // its full timeout, but replace even a pending attempt after a long suspension.
    let connectingSince: number | undefined;
    const connecting = () => { connectingSince = Date.now(); };
    const connect = () => {
      clearTimeout(retry);
      connecting();
      next.connect();
    };
    const resume = (networkChanged = false) => {
      if (parking.parked) return;
      if (!networkChanged) {
        if (next.connected && Date.now() - lastHeard <= staleAfterMs) return;
        if (connectingSince !== undefined && Date.now() - connectingSince < connectTimeoutMs) return;
      }
      next.disconnect();
      connect();
    };
    const parking = new BackgroundPresence({
      connect: () => {
        // Parking skipped the disconnect update; unparking starts a fresh reconnect window.
        markDisconnected();
        connect();
      },
      disconnect: () => {
        clearTimeout(goingOffline);
        next.disconnect();
      },
    }, initiallyVisible());
    parking.setPlaying(playingHere.current);
    for (const hold of holds.current) hold.releases.push(parking.hold());
    presence.current = parking;
    resumeChecks.current = resume;

    next.on('connect', () => {
      connectingSince = undefined;
      heard();
      if (link.everConnected) {
        entities.run();
        batch.run();
        const store = libraryStoreOf(queryClient);
        void refreshAfterReconnect(queryClient, store ? key => store.covers(key) : undefined);
      }
      link = { ...link, connected: true, everConnected: true };
      updateOffline();
    });
    next.on('disconnect', reason => {
      connectingSince = undefined;
      // Closed on purpose in the background: nobody is looking, and it opens on return.
      if (parking.parked) return;
      markDisconnected();
      if (reason === 'io server disconnect') {
        recheckSession();
        connect();
      }
    });
    next.on('connect_error', () => {
      connectingSince = undefined;
      if (next.active || parking.parked) return;
      recheckSession();
      clearTimeout(retry);
      retry = setTimeout(() => {
        if (!parking.parked) connect();
      }, refusedRetryMs);
    });
    next.on('invalidate', ({ keys, seq }) => {
      const own = echoes.isOwn(keys);
      batch.invalidate(keys, own ? 'own' : 'others');
      for (const listener of [...listeners]) listener(keys, { own, seq });
    });
    next.on('changes', ({ changes: incoming, seq }: { changes: EntityChange[]; seq?: string }) => {
      // A like or save made here comes back as a patch of that item.
      const own = echoes.isOwn(incoming.flatMap(change => change.kind === 'patch' ? [[change.entity, change.id]] : []));
      entities.add({ changes: incoming, own, seq });
    });
    next.io.on('ping', heard);
    next.io.on('reconnect_attempt', connecting);

    const answers = reach.subscribe(updateOffline);
    updateOffline();
    connect();
    const stopVisibility = followVisibility(visible => {
      parking.setForeground(visible);
      if (visible) resume();
    });
    let networkType: Network.NetworkStateType | undefined;
    let networkNotified = false;
    const network = Network.addNetworkStateListener(({ type, isConnected }) => {
      networkNotified = true;
      const changed = networkType !== undefined && type !== networkType;
      networkType = type;
      if (isConnected) resume(changed);
    });
    void Network.getNetworkStateAsync().then(({ type }) => {
      if (!networkNotified && networkType === undefined) networkType = type;
    }).catch(() => undefined);

    setOpened({ socket: next, session: `${serverUrl}\n${token}` });
    return () => {
      clearTimeout(retry);
      clearTimeout(goingOffline);
      setOfflineSource(null);
      answers();
      batch.clear();
      entities.clear();
      changes.dispose();
      stopVisibility();
      parking.dispose();
      presence.current = null;
      resumeChecks.current = null;
      network.remove();
      next.removeAllListeners();
      next.io.off('ping', heard);
      next.io.off('reconnect_attempt', connecting);
      next.disconnect();
      setOpened(null);
    };
  }, [changeListeners, echoes, listeners, queryClient, reach, serverUrl, token]);

  const onInvalidate = useCallback<Realtime['onInvalidate']>(listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, [listeners]);
  const onChanges = useCallback<Realtime['onChanges']>(listener => {
    changeListeners.add(listener);
    return () => { changeListeners.delete(listener); };
  }, [changeListeners]);

  const value = useMemo<Realtime>(() => ({
    socket,
    offline,
    emitExternalInvalidation,
    onInvalidate,
    onChanges,
    expectEcho: echoes.expect,
    setPlayingHere,
    holdOpen,
  }), [echoes, emitExternalInvalidation, holdOpen, offline, onChanges, onInvalidate, setPlayingHere, socket]);

  return (
    <OfflineContext.Provider value={offline}>
      <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>
    </OfflineContext.Provider>
  );
}

export function useRealtime(): Realtime {
  return useContext(RealtimeContext);
}

/** Narrow subscription to offline state alone, unaffected when the socket instance opens or reconnects. */
export function useOffline(): boolean {
  return useContext(OfflineContext);
}

/**
 * How far the server's scan of its library folders has come, as web's Home shows it. The
 * server tells only admins, so for anyone else this stays null.
 */
export function useScanProgress(): ScanProgress | null {
  const { socket } = useContext(RealtimeContext);
  const [roots, setRoots] = useState<ScanRoots>({});
  useEffect(() => {
    setRoots({});
    if (!socket) return;
    const onEvent = (event: ServerEvent) => {
      if (event.type === 'scan.progress') setRoots(current => scanRoots(current, event));
    };
    socket.on('event', onEvent);
    return () => { socket.off('event', onEvent); };
  }, [socket]);
  return scanTotal(roots);
}
