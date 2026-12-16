// @vitest-environment jsdom
import { EventEmitter } from 'node:events';
import { TrackStore } from '@squirmy/client-core';
import { queryKeys, type EntityChange } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { track } from '../library-store/testRows';
import { HttpReach } from './reachability';
import { RealtimeProvider, useRealtime, useScanProgress } from './realtime';

const mocks = vi.hoisted(() => ({ account: vi.fn(), io: vi.fn(), network: vi.fn(), app: vi.fn() }));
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
  currentState: 'active',
  addEventListener: (_event: string, listener: (state: string) => void) => {
    mocks.app.mockImplementation(listener);
    return { remove: () => mocks.app.mockReset() };
  },
} }));
vi.mock('./nativeSocket', () => ({ socketTransports: () => undefined }));
vi.mock('../carplay/bridge', () => ({ getCarPlayState: () => ({ connected: false }), subscribeCarPlay: () => () => undefined }));

class Socket extends EventEmitter {
  readonly io = new EventEmitter();

  connect() { this.emit('connect'); }
  disconnect() { this.emit('disconnect', 'io client disconnect'); }
  change(changes: EntityChange[], seq?: string) { this.emit('changes', { changes, seq }); }
}

async function setup() {
  const reach = new HttpReach();
  const socket = new Socket();
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, gcTime: Infinity } } });
  const song = track('1', null, { availability: 'on_demand', liked: true });
  const store = new TrackStore(async () => ({ tracks: [], requestedIds: [] }));
  const applied = vi.fn();
  store.prime([song]);
  client.setQueryData(queryKeys.track(song.id), song);
  let expectEcho!: ReturnType<typeof useRealtime>['expectEcho'];
  function Queue() {
    const realtime = useRealtime();
    expectEcho = realtime.expectEcho;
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
  return { availability, client, song, socket, store, applied, expectEcho, render, close: () => act(() => root.unmount()) };
}

describe('realtime entity batches', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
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
