// @vitest-environment jsdom
import { EventEmitter } from 'node:events';
import { TrackStore } from '@squirmy/client-core';
import { queryKeys, type EntityChange } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, useEffect, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCarPlayState, publishCarPlayState } from '../carplay/state';
import { track } from '../library-store/testRows';
import { PARK_DELAY_MS } from './presence';
import { HttpReach, offlineTiming } from './reachability';
import { RealtimeProvider, useRealtime, useScanProgress } from './realtime';

const mocks = vi.hoisted(() => ({ account: vi.fn(), io: vi.fn(), network: vi.fn(), app: vi.fn(), appState: 'active' }));
vi.mock('../account/AccountProvider', () => ({ useAccount: mocks.account }));
vi.mock('socket.io-client', () => ({ io: mocks.io }));
vi.mock('expo-network', () => ({
  addNetworkStateListener: (listener: (state: { isConnected: boolean }) => void) => {
    mocks.network.mockImplementation(listener);
    return { remove: () => mocks.network.mockReset() };
  },
  getNetworkStateAsync: async () => ({ isConnected: true }),
}));
vi.mock('react-native', () => ({ AppState: {
  get currentState() { return mocks.appState; },
  addEventListener: (_event: string, listener: (state: string) => void) => {
    mocks.app.mockImplementation(listener);
    return { remove: () => mocks.app.mockReset() };
  },
} }));
vi.mock('./nativeSocket', () => ({ socketTransports: () => undefined }));
vi.mock('../carplay/bridge', () => import('../carplay/state'));

function car(active: boolean, connected = true) {
  publishCarPlayState({ ...getCarPlayState(), connected, active });
}

class Socket extends EventEmitter {
  readonly io = new EventEmitter();
  connected = false;

  finishConnect() { this.connected = true; this.emit('connect'); }
  connect = vi.fn(() => this.finishConnect());
  disconnect = vi.fn(() => {
    if (!this.connected) return;
    this.connected = false;
    this.emit('disconnect', 'io client disconnect');
  });
  change(changes: EntityChange[], seq?: string) { this.emit('changes', { changes, seq }); }
}

async function setup(socket = new Socket()) {
  const reach = new HttpReach();
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  const song = track('1', null, { availability: 'on_demand', liked: true });
  const store = new TrackStore(async () => ({ tracks: [], requestedIds: [] }));
  const applied = vi.fn();
  store.prime([song]);
  client.setQueryData(queryKeys.track(song.id), song);
  let realtime!: ReturnType<typeof useRealtime>;
  function Queue() {
    realtime = useRealtime();
    useEffect(() => realtime.onChanges((plan, info) => {
      store.patch(plan.patches);
      applied(plan, info);
    }), [realtime]);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  const render = async (token: string, next: Socket) => {
    mocks.account.mockReturnValue({ state: { status: 'signedIn', server: { url: 'http://localhost' }, token }, reach });
    mocks.io.mockReturnValue(next);
    await act(async () => root.render(<QueryClientProvider client={client}>
      <RealtimeProvider><Queue /></RealtimeProvider>
    </QueryClientProvider>));
  };
  await render('first', socket);
  const availability = (value: 'server' | 'none'): EntityChange => ({
    kind: 'availability', tracks: [{ id: song.id, availability: value }], albums: [],
  });
  return {
    availability, client, song, socket, store, applied, expectEcho: realtime.expectEcho, render,
    get realtime() { return realtime; }, close: () => act(() => root.unmount()),
  };
}

describe('RealtimeProvider', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
  });

  afterEach(() => {
    mocks.appState = 'active';
    car(false, false);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(['squirmy', 'external'])('does not carry an offline %s connection into the first commit of another profile', async kind => {
    const client = new QueryClient();
    const root = createRoot(document.createElement('div'));
    const reach = new HttpReach();
    const commits: boolean[] = [];
    const first = new Socket();
    function Probe() {
      const { offline } = useRealtime();
      useLayoutEffect(() => { commits.push(offline); });
      return null;
    }
    const render = async (token: string) => {
      const external = kind === 'external' ? { kind: 'subsonic' } : undefined;
      mocks.account.mockReturnValue({
        state: { status: 'signedIn', server: { url: 'https://example.test', external }, token },
        api: { auth: { me: vi.fn().mockResolvedValue({}) } }, reach,
      });
      mocks.io.mockReturnValue(token === 'first' ? first : new Socket());
      await act(async () => root.render(<QueryClientProvider client={client}>
        <RealtimeProvider><Probe /></RealtimeProvider>
      </QueryClientProvider>));
    };
    try {
      await render('first');
      if (kind === 'external') await act(async () => { mocks.network({ isConnected: false }); });
      else await act(async () => {
        first.disconnect();
        await vi.advanceTimersByTimeAsync(offlineTiming.afterMs);
      });
      expect(commits.at(-1)).toBe(true);
      commits.length = 0;
      await render('second');
      expect(commits[0]).toBe(false);
    } finally {
      act(() => root.unmount());
    }
  });

  it('makes one cold CarPlay connection even if the network, app and an intent wake during the handshake', async () => {
    mocks.appState = 'background';
    car(true);
    const socket = new Socket();
    socket.connect.mockImplementation(() => undefined);
    const view = await setup(socket);
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PARK_DELAY_MS);
        mocks.network({ type: 'wifi', isConnected: true });
        mocks.app('active');
        const release = view.realtime.holdOpen();
        release();
        socket.finishConnect();
      });
      expect(socket.disconnect).not.toHaveBeenCalled();
      expect(socket.connect).toHaveBeenCalledOnce();
      expect(view.realtime.offline).toBe(false);
    } finally {
      view.close();
    }
  });

  it('parks behind Maps only after playback and holds end, then gives one fresh handshake a reconnect window', async () => {
    mocks.appState = 'background';
    car(true);
    const view = await setup();
    const { socket, realtime } = view;
    try {
      socket.connect.mockClear();
      socket.disconnect.mockClear();
      realtime.setPlayingHere(true);
      car(false);
      vi.advanceTimersByTime(PARK_DELAY_MS);
      expect(socket.disconnect).not.toHaveBeenCalled();
      const release = realtime.holdOpen();
      realtime.setPlayingHere(false);
      vi.advanceTimersByTime(PARK_DELAY_MS);
      expect(socket.disconnect).not.toHaveBeenCalled();
      release();
      vi.advanceTimersByTime(PARK_DELAY_MS);
      expect(socket.disconnect).toHaveBeenCalledOnce();
      expect(view.realtime.offline).toBe(false);
      socket.connect.mockImplementation(() => undefined);
      await act(async () => {
        const finish = realtime.holdOpen();
        car(true);
        finish();
      });
      expect(socket.connect).toHaveBeenCalledOnce();
      expect(socket.disconnect).toHaveBeenCalledOnce();
      await act(async () => { await vi.advanceTimersByTimeAsync(offlineTiming.afterMs); });
      expect(view.realtime.offline).toBe(true);
      await act(async () => { socket.finishConnect(); });
      expect(view.realtime.offline).toBe(false);
    } finally {
      view.close();
    }
  });

  it.each(['intent', 'playback'])('renews a suspended socket on %s before the delayed park can run', async wake => {
    mocks.appState = 'background';
    car(true);
    const { socket, realtime, close } = await setup();
    try {
      socket.connect.mockClear();
      socket.disconnect.mockClear();
      car(false);
      // iOS suspended the process before its parking timer fired. TCP still looks up.
      vi.setSystemTime(Date.now() + 60_000);
      socket.connect.mockImplementation(() => undefined);
      await act(async () => {
        const release = wake === 'intent' ? realtime.holdOpen() : undefined;
        if (wake === 'playback') realtime.setPlayingHere(true);
        expect(socket.disconnect).toHaveBeenCalledOnce();
        expect(socket.connect).toHaveBeenCalledOnce();
        const second = realtime.holdOpen();
        car(true);
        mocks.app('active');
        second();
        release?.();
      });
      expect(socket.connect).toHaveBeenCalledOnce();
      await act(async () => { socket.finishConnect(); });
      vi.advanceTimersByTime(PARK_DELAY_MS);
      expect(socket.disconnect).toHaveBeenCalledOnce();
    } finally {
      close();
    }
  });

  it('trusts a recent ping on wake and still renews when the network changes', async () => {
    const { socket, realtime, close } = await setup();
    try {
      vi.setSystemTime(Date.now() + 60_000);
      socket.io.emit('ping');
      mocks.network({ type: 'wifi', isConnected: true });
      car(true);
      const release = realtime.holdOpen();
      realtime.setPlayingHere(true);
      release();
      expect(socket.disconnect).not.toHaveBeenCalled();
      await act(async () => { mocks.network({ type: 'cellular', isConnected: true }); });
      expect(socket.disconnect).toHaveBeenCalledOnce();
      expect(socket.connect).toHaveBeenCalledTimes(2);
    } finally {
      close();
    }
  });

  it('allows an automatic reconnect to finish but replaces it if it was suspended mid-handshake', async () => {
    const { socket, realtime, close } = await setup();
    try {
      await act(async () => {
        socket.connected = false;
        socket.emit('disconnect', 'transport close');
        socket.io.emit('reconnect_attempt', 1);
        car(true);
        expect(socket.disconnect).not.toHaveBeenCalled();
        vi.setSystemTime(Date.now() + 60_000);
        const release = realtime.holdOpen();
        release();
      });
      expect(socket.disconnect).toHaveBeenCalledOnce();
      expect(socket.connect).toHaveBeenCalledTimes(2);
    } finally {
      close();
    }
  });

  it.each(['phone', 'car'])('refreshes external queries once when the %s wakes first and once again after a network recovery', async first => {
    mocks.appState = 'background';
    car(false);
    const me = vi.fn().mockResolvedValue({});
    mocks.account.mockReturnValue({
      state: { status: 'signedIn', server: { url: 'https://example.test', external: { kind: 'subsonic' } }, token: 'example' },
      api: { auth: { me } }, reach: new HttpReach(),
    });
    const client = new QueryClient();
    const refresh = vi.spyOn(client, 'refetchQueries');
    const root = createRoot(document.createElement('div'));
    const wake = async () => {
      await act(async () => { if (first === 'car') car(true); else mocks.app('active'); });
      await act(async () => { if (first === 'phone') car(true); else mocks.app('active'); });
    };
    try {
      await act(async () => root.render(<QueryClientProvider client={client}><RealtimeProvider /></QueryClientProvider>));
      await wake();
      expect(refresh).toHaveBeenCalledOnce();
      await act(async () => {
        car(false);
        mocks.app('background');
        mocks.network({ isConnected: false });
        mocks.network({ isConnected: true });
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(me).not.toHaveBeenCalled();
      await wake();
      expect(me).toHaveBeenCalledOnce();
      expect(refresh).toHaveBeenCalledTimes(2);
    } finally {
      act(() => root.unmount());
    }
  });

  it('keeps an external server online while idle and recovers from a network change without opening a socket', async () => {
    const reach = new HttpReach();
    const me = vi.fn().mockResolvedValue({});
    mocks.io.mockClear();
    mocks.account.mockReturnValue({
      state: { status: 'signedIn', server: { url: 'https://example.test', external: { kind: 'subsonic' } }, token: 'example' },
      api: { auth: { me } }, reach,
    });
    const client = new QueryClient();
    let last!: ReturnType<typeof useRealtime>;
    function Probe() {
      last = useRealtime();
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => root.render(<QueryClientProvider client={client}>
        <RealtimeProvider><Probe /></RealtimeProvider>
      </QueryClientProvider>));
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
      expect(mocks.io).not.toHaveBeenCalled();
      expect(last).toMatchObject({ socket: null, offline: false });
      const notify = last.emitExternalInvalidation;
      const listener = vi.fn();
      const unsubscribe = last.onInvalidate(listener);
      const changes = [queryKeys.playlists()];
      notify(changes);
      expect(listener).toHaveBeenCalledWith(changes, { own: false });
      unsubscribe();
      await act(async () => { mocks.network({ isConnected: false }); });
      expect(last.offline).toBe(true);
      expect(last.emitExternalInvalidation).toBe(notify);
      notify(changes);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(me).not.toHaveBeenCalled();
      await act(async () => { mocks.network({ isConnected: true }); });
      expect(me).toHaveBeenCalledOnce();
      expect(last.offline).toBe(false);
      const fail = reach.watch(async () => { throw new TypeError('Network unavailable'); });
      await act(async () => {
        await fail('/album', { method: 'GET', headers: {}, credentials: 'omit' }).catch(() => undefined);
      });
      expect(last.offline).toBe(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(me).toHaveBeenCalledTimes(2);
      expect(last.offline).toBe(false);
      await act(async () => {
        mocks.app('background');
        mocks.network({ isConnected: false });
        mocks.network({ isConnected: true });
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(me).toHaveBeenCalledTimes(2);
      expect(last.offline).toBe(true);
      await act(async () => { last.setPlayingHere(true); });
      expect(me).toHaveBeenCalledTimes(3);
      expect(last.offline).toBe(false);
      await act(async () => {
        mocks.network({ isConnected: false });
        mocks.network({ isConnected: true });
      });
      expect(me).toHaveBeenCalledTimes(4);
      expect(last.offline).toBe(false);
    } finally {
      act(() => root.unmount());
    }
  });

  it('applies remote, local and remote patches in arrival order with independent refetch policy', async () => {
    const { availability, client, song, socket, store, applied, expectEcho, close } = await setup();
    const ownMix = queryKeys.mix('own');
    const remoteMix = queryKeys.mix('remote');
    const ownFetch = vi.fn(async () => 'own mix');
    const remoteFetch = vi.fn(async () => 'remote mix');
    client.setQueryData(ownMix, 'old');
    client.setQueryData(remoteMix, 'old');
    const stopOwn = new QueryObserver(client, { queryKey: ownMix, queryFn: ownFetch }).subscribe(() => undefined);
    const stopRemote = new QueryObserver(client, { queryKey: remoteMix, queryFn: remoteFetch }).subscribe(() => undefined);
    try {
      socket.change([{ kind: 'patch', entity: 'track', id: song.id, fields: { liked: false } }], '101');
      expectEcho(['track', song.id]);
      socket.change([
        { kind: 'patch', entity: 'track', id: song.id, fields: { liked: true } },
        { kind: 'updated', entity: 'mix', ids: ['own'] },
      ], '102');
      socket.change([availability('server'), { kind: 'updated', entity: 'mix', ids: ['remote'] }]);
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });

      expect(store.peek(song.id)).toMatchObject({ liked: true, availability: 'server' });
      expect(client.getQueryData(queryKeys.track(song.id))).toMatchObject({ liked: true, availability: 'server' });
      expect(applied).toHaveBeenCalledOnce();
      expect(applied.mock.calls[0]?.[1]).toEqual({ seq: '102', remoteLikes: [] });
      expect(ownFetch).not.toHaveBeenCalled();
      expect(client.getQueryState(ownMix)?.isInvalidated).toBe(true);
      expect(remoteFetch).toHaveBeenCalledOnce();
    } finally {
      stopOwn();
      stopRemote();
      close();
    }
  });

  it('applies queued availability before reconnect refresh and drops queued work on a session switch', async () => {
    const { availability, client, song, socket, store, applied, render, close } = await setup();
    const homeKey = queryKeys.home();
    const observed = vi.fn(async () => store.peek(song.id)?.availability);
    client.setQueryData(homeKey, 'on_demand');
    const stop = new QueryObserver(client, { queryKey: homeKey, queryFn: observed }).subscribe(() => undefined);
    try {
      socket.change([availability('server')]);
      expect(store.peek(song.id)?.availability).toBe('on_demand');
      await act(async () => { socket.emit('disconnect', 'io server disconnect'); });
      expect(store.peek(song.id)?.availability).toBe('server');
      expect(client.getQueryData(homeKey)).toBe('server');
      expect(observed).toHaveBeenCalledOnce();
      expect(applied).toHaveBeenCalledOnce();

      socket.change([availability('none')]);
      await render('second', new Socket());
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(store.peek(song.id)?.availability).toBe('server');
      expect(applied).toHaveBeenCalledOnce();
    } finally {
      stop();
      close();
    }
  });

  it('clears scan progress when switching sessions', async () => {
    const reach = new HttpReach();
    const first = new Socket();
    const second = new Socket();
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
    let progress: ReturnType<typeof useScanProgress> = null;
    function Probe() {
      progress = useScanProgress();
      return null;
    }
    const root = createRoot(document.createElement('div'));
    const render = async (token: string, socket: Socket) => {
      mocks.account.mockReturnValue({ state: { status: 'signedIn', server: { url: 'http://localhost' }, token }, reach });
      mocks.io.mockReturnValue(socket);
      await act(async () => root.render(<QueryClientProvider client={client}>
        <RealtimeProvider><Probe /></RealtimeProvider>
      </QueryClientProvider>));
    };
    try {
      await render('first', first);
      await act(async () => {
        first.emit('event', { type: 'scan.progress', rootId: 'r1', phase: 'scanning', processed: 4, total: 10 });
      });
      expect(progress).toMatchObject({ processed: 4, total: 10 });

      await render('second', second);
      expect(progress).toBeNull();
    } finally {
      act(() => root.unmount());
    }
  });
});
