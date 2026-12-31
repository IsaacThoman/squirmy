// @vitest-environment jsdom
import { useQueryClient } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recentSearchesStorageKey } from '@squirmy/client-core';
import { queryKeys, type User } from '@squirmy/contracts';
import { getCarPlayState, publishCarPlayState } from '../carplay/state';
import { restoreCache, restorePages, saveCache } from '../data/cache';
import { installPlayedOrdering, markPlayedOptimistically } from '../data/played';
import { recentSearchesJson, saveRecentSearches } from '../data/recentSearches';
import { track } from '../library-store/testRows';
import { accountKey, type AccountChoice } from './accounts';
import { AccountProvider, AddAccountProvider, useAccount } from './AccountProvider';
import type { Server } from './server';
import { rememberUsername } from './storage';

const serverA: Server = {
  url: 'https://a.example.com', name: 'Server A', version: '1.0.0', newAccounts: 'off',
  pendingMessage: '', wantlistEnabled: false, sharingEnabled: false, passkeysAvailable: false,
};
const serverB: Server = { ...serverA, url: 'https://b.example.com', name: 'Server B' };
const userA: User = {
  id: 'u-a', username: 'alice', displayName: 'Alice', role: 'member',
  canUpload: false, canAcquire: false, createdAt: '2026-01-01T00:00:00Z',
  disabled: false, explicitRestricted: false, allowsExplicit: true, blockedArtistIds: [],
};
const userB: User = { ...userA, id: 'u-b', username: 'bob', displayName: 'Bob' };
const keyA = accountKey(serverA.url, userA.id);
const keyB = accountKey(serverB.url, userB.id);

const mocks = vi.hoisted(() => ({
  clearMusicMemory: vi.fn(async () => undefined),
  clearMediaSuggestions: vi.fn(async () => undefined),
  clearCache: vi.fn(),
  removeFile: vi.fn(),
  removeAccountDownloads: vi.fn(async () => undefined),
  removeStreamingCache: vi.fn(async () => undefined),
  logout: vi.fn(async () => undefined),
  deleteAccount: vi.fn(async () => undefined),
  unauthorized: [] as Array<() => void>,
  loginExternal: vi.fn(),
  login: vi.fn(),
  createValidated: vi.fn(),
  createUnvalidated: vi.fn(),
  accounts: [] as AccountChoice[],
  tokens: new Map<string, string | null>(),
  initial: null as { server: Server | null; token: string | null; user: typeof userA | null; currentKey?: string } | null,
}));

vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove() {} }) },
  Keyboard: { dismiss: vi.fn() },
  Platform: { OS: 'ios' },
}));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('../../modules/passkeys', () => ({ getPasskey: vi.fn() }));
vi.mock('../../modules/app-intents', () => ({
  default: { clearMusicMemory: mocks.clearMusicMemory, clearMediaSuggestions: mocks.clearMediaSuggestions },
}));
vi.mock('../../modules/audio-engine', () => ({ default: { clearCache: mocks.clearCache } }));
vi.mock('../inlineFeedback', () => ({ announce: vi.fn() }));
vi.mock('../data/handoff', () => ({ clearHandoffs: vi.fn() }));
vi.mock('../data/prefetchQueue', () => ({ clearPrefetchQueue: vi.fn() }));
vi.mock('expo-sqlite/localStorage/install', () => ({}));
vi.mock('expo-sqlite/kv-store', () => ({ default: {} }));
vi.mock('../library-store/database', () => ({ removeLibrary: vi.fn() }));
vi.mock('../downloads/database', () => ({ removeAccountDownloads: mocks.removeAccountDownloads }));
vi.mock('../downloads/files', () => ({ downloadFiles: () => ({ remove: mocks.removeFile }) }));
vi.mock('../streamingCache/database', () => ({ removeStreamingCache: mocks.removeStreamingCache }));
vi.mock('../data/cache', () => ({
  cacheMaxAgeMs: 60_000,
  detailMemoryMs: 60_000,
  stopRestoring: vi.fn(),
  restoreCache: vi.fn(async () => undefined),
  restorePages: vi.fn(async () => undefined),
  removeCache: vi.fn(),
  saveCache: vi.fn(() => ({ flush: vi.fn(), stop: vi.fn() })),
}));
vi.mock('@squirmy/client-core', async original => {
  const makeClient = ({ onUnauthorized }: { onUnauthorized?: () => void }) => {
    if (onUnauthorized) mocks.unauthorized.push(onUnauthorized);
    return {
      auth: {
        logout: mocks.logout,
        login: mocks.login,
        deleteAccount: mocks.deleteAccount,
        me: vi.fn(async () => userA),
        setupStatus: vi.fn(async () => ({})),
      },
    };
  };
  return {
    ...await original<typeof import('@squirmy/client-core')>(),
    loginExternal: mocks.loginExternal,
    createApiClient: (options: { onUnauthorized?: () => void }) => {
      mocks.createValidated(options);
      return makeClient(options);
    },
    createUnvalidatedApiClient: (options: { onUnauthorized?: () => void }) => {
      mocks.createUnvalidated(options);
      return makeClient(options);
    },
  };
});
vi.mock('@tanstack/react-query', async original => {
  const query = await original<typeof import('@tanstack/react-query')>();
  const client = new query.QueryClient();
  return { ...query, useQuery: () => ({}), useQueryClient: () => client };
});
vi.mock('./storage', () => ({
  createAccountStore: () => ({
    subscribe: () => () => undefined,
    getSnapshot: () => mocks.accounts,
    follow: vi.fn(),
    load: async ({ onCurrent }: { onCurrent?: (key: string) => void }) => {
      const { currentKey, ...stored } = mocks.initial!;
      if (currentKey) onCurrent?.(currentKey);
      return stored;
    },
    account: (key: string) => mocks.accounts.find(a => a.key === key),
    token: (key: string) => mocks.tokens.get(key) ?? null,
    signOut: (key: string) => { mocks.tokens.set(key, null); },
    remove: (key: string) => { mocks.accounts = mocks.accounts.filter(a => a.key !== key); },
  }),
  keychain: { refused: false, onRefused: () => () => undefined },
  clientDevice: async () => ({ id: 'd1', name: 'iPhone', kind: 'ios' }),
  randomUUID: () => crypto.randomUUID(),
  externalStorage: () => ({ get: (key: string) => key === 'id.song' ? '42' : null, set: vi.fn() }),
  rememberUsername: vi.fn(),
}));

beforeEach(() => {
  vi.stubGlobal('__DEV__', false);
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  });
  mocks.clearMusicMemory.mockClear();
  mocks.clearMediaSuggestions.mockClear();
  mocks.clearCache.mockClear();
  mocks.removeAccountDownloads.mockClear();
  mocks.removeStreamingCache.mockClear();
  mocks.logout.mockClear();
  mocks.unauthorized = [];
  mocks.loginExternal.mockReset();
  mocks.login.mockReset();
  mocks.createValidated.mockClear();
  mocks.createUnvalidated.mockClear();
  mocks.deleteAccount.mockClear();
  vi.mocked(restorePages).mockClear();
  vi.mocked(saveCache).mockClear();
  mocks.accounts = [
    { id: 'acc-a', key: keyA, server: serverA, user: userA, usedAt: 2, current: true, signedIn: true },
    { id: 'acc-b', key: keyB, server: serverB, user: userB, usedAt: 1, current: false, signedIn: true },
  ];
  mocks.tokens = new Map([[keyA, 'token-a'], [keyB, 'token-b']]);
  mocks.initial = { server: serverA, token: 'token-a', user: userA };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AccountProvider', () => {
  it.each(['change server', 'dismiss pairing', 'finish'])('keeps a pending TV library restore with its pairing attempt on %s', async outcome => {
    mocks.initial = { server: serverA, token: null, user: null };
    const read = Promise.withResolvers<void>();
    const pairing = new AbortController();
    const view = renderHook(() => ({ account: useAccount(), client: useQueryClient() }), { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.account.state.status).toBe('signIn'));
      vi.mocked(rememberUsername).mockClear();
      vi.mocked(restoreCache).mockImplementationOnce(async (client, key, cancelled) => {
        await read.promise;
        if (!cancelled?.()) client.setQueryData(['home'], { profile: key });
      });
      const attempt = view.result.current.account.acceptTvSession({ token: 'tv-a', user: userA }, pairing.signal);
      if (outcome === 'change server') {
        act(() => view.result.current.account.addAccount());
        act(() => view.result.current.account.connect(serverB));
      }
      if (outcome === 'dismiss pairing') pairing.abort();
      await act(async () => {
        read.resolve();
        await attempt;
      });
      if (outcome === 'finish') {
        expect(view.result.current.account.state).toMatchObject({ status: 'signedIn', server: serverA, user: userA });
        expect(view.result.current.client.getQueryData(['home'])).toEqual({ profile: keyA });
        expect(rememberUsername).toHaveBeenCalledWith(serverA.url, userA.username);
      } else {
        expect(view.result.current.account.state).toMatchObject({ status: 'signIn', server: outcome === 'change server' ? serverB : serverA });
        expect(view.result.current.client.getQueryData(['home'])).toBeUndefined();
        expect(rememberUsername).not.toHaveBeenCalled();
      }
    } finally {
      read.resolve();
      view.result.current.client.clear();
      view.unmount();
    }
  });

  it.each(['before', 'after'])('discards lists loaded %s Keychain reports a missing token', async timing => {
    mocks.initial = { currentKey: keyA, server: serverA, token: null, user: null };
    mocks.tokens.delete(keyA);
    const read = Promise.withResolvers<void>();
    vi.mocked(restoreCache).mockImplementationOnce(async (client, key) => {
      if (timing === 'after') await read.promise;
      client.setQueryData(['home'], { profile: key });
    });
    const view = renderHook(() => ({ account: useAccount(), client: useQueryClient() }), { wrapper: AccountProvider });
    try {
      if (timing === 'after') {
        await act(async () => {});
        expect(view.result.current.account.state.status).toBe('restoring');
        await act(async () => read.resolve());
      }
      await waitFor(() => expect(view.result.current.account.state.status).toBe('signIn'));
      act(() => view.result.current.account.addAccount());
      await act(async () => { await view.result.current.account.switchTo(keyB); });
      expect(view.result.current.account.state).toMatchObject({ status: 'signedIn', user: userB });
      expect(view.result.current.client.getQueryData(['home'])).toBeUndefined();
    } finally {
      view.unmount();
    }
  });

  it('keeps the lists read alongside a valid Keychain token without loading them twice', async () => {
    mocks.initial = { currentKey: keyA, server: serverA, token: 'token-a', user: userA };
    vi.mocked(restoreCache).mockClear().mockImplementationOnce(async (client, key) => {
      client.setQueryData(['home'], { profile: key });
    });
    const view = renderHook(() => ({ account: useAccount(), client: useQueryClient() }), { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.account.state.status).toBe('signedIn'));
      expect(restoreCache).toHaveBeenCalledOnce();
      expect(view.result.current.client.getQueryData(['home'])).toEqual({ profile: keyA });
    } finally {
      view.result.current.client.clear();
      view.unmount();
    }
  });

  it.each(['plex', 'jellyfin', 'emby', 'subsonic'] as const)('keeps cached lists but reads %s settings from local storage after launch and profile switches', async kind => {
    const server: Server = { ...serverA, protocol: kind, external: {
      kind, serverId: 'srv', userId: 'listener', username: 'alice', deviceId: 'd1',
      serverName: 'Living Room', version: '1', canDownload: true, libraries: [],
    } };
    mocks.initial = { currentKey: keyA, server, token: 'key:secret', user: userA };
    mocks.accounts[0]!.server = server;
    const snapshot = { qualityWifi: 'data_saver' };
    vi.mocked(restoreCache).mockImplementation(async (client, key) => {
      client.setQueryData(['home'], { profile: key });
      client.setQueryData(queryKeys.settings(), snapshot);
    });
    const view = renderHook(() => ({ account: useAccount(), client: useQueryClient() }), { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.account.state.status).toBe('signedIn'));
      const { client } = view.result.current;
      const checkExternal = async () => {
        expect(client.getQueryData(['home'])).toEqual({ profile: keyA });
        const settings = await client.fetchQuery({
          queryKey: queryKeys.settings(), queryFn: () => view.result.current.account.api!.userdata.settings(), staleTime: 30_000,
        });
        expect(settings.qualityWifi).toBe('original');
      };
      await checkExternal();
      await act(async () => { await view.result.current.account.switchTo(keyB); });
      expect(client.getQueryData(queryKeys.settings())).toEqual(snapshot);
      await act(async () => { await view.result.current.account.switchTo(keyA); });
      await checkExternal();
    } finally {
      vi.mocked(restoreCache).mockReset();
      view.result.current.client.clear();
      view.unmount();
    }
  });

  it.each(['plex', 'jellyfin', 'emby', 'subsonic'] as const)('shortens stalled %s reads only in CarPlay and preserves edits', async kind => {
    const server: Server = { ...serverA, protocol: kind, external: {
      kind, serverId: 'srv', userId: 'listener', username: 'alice', deviceId: 'd1', extensions: ['formPost'],
      serverName: 'Living Room', version: '1', canDownload: true, libraryId: '1', libraries: [{ id: '1', name: 'Music' }],
    } };
    mocks.initial = { server, token: 'key:secret', user: userA };
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', (_url: string, { signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      return new Promise(() => undefined);
    });
    const initial = getCarPlayState();
    const view = renderHook(useAccount, { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.state.status).toBe('signedIn'));
      const { api, reach } = view.result.current;
      vi.useFakeTimers();
      publishCarPlayState({ ...initial, connected: true, active: true });
      const edit = api!.userdata.like('track', 'song').catch(error => error);
      await vi.advanceTimersByTimeAsync(0);
      const editSignal = signals.shift();
      // Both PlaybackInfo (POST) and the parallel item request (GET) must give up.
      const playback = kind === 'jellyfin' || kind === 'emby';
      const car = (playback ? api!.streaming.playback('song') : api!.auth.me()).catch(error => error);
      await vi.advanceTimersByTimeAsync(3999);
      expect(reach.failedAt).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(signals).toHaveLength(playback ? 2 : 1);
      expect(signals.every(signal => signal.aborted)).toBe(true);
      expect(editSignal?.aborted).toBe(false);
      expect(reach.failedAt).toBeDefined();
      expect(await car).toMatchObject({ status: 0 });
      publishCarPlayState(initial);
      const phone = api!.auth.me().catch(error => error);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(await edit).toMatchObject({ status: 0 });
      expect(signals.at(-1)?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(signals.at(-1)?.aborted).toBe(true);
      expect(await phone).toMatchObject({ status: 0 });
    } finally {
      publishCarPlayState(initial);
      vi.useRealTimers();
      view.unmount();
    }
  });

  it.each(['cancel', 'back', 'change server', 'success', 'reauthentication'])('isolates an Add Account sheet through %s', async outcome => {
    const sameProfile = outcome === 'reauthentication';
    const user = sameProfile ? userA : userB;
    const token = sameProfile ? 'renewed-token-a' : 'token-b';
    const close = vi.fn();
    const result = Promise.withResolvers<{ user: User; token: string }>();
    mocks.login.mockReturnValueOnce(result.promise);
    let parent: ReturnType<typeof useAccount>;
    function Sheet({ children }: React.PropsWithChildren) {
      parent = useAccount();
      return parent.state.status === 'signedIn' ? <AddAccountProvider close={close}>{children}</AddAccountProvider> : null;
    }
    const view = renderHook(useAccount, { wrapper: ({ children }) => <AccountProvider><Sheet>{children}</Sheet></AccountProvider> });
    try {
      await waitFor(() => expect(view.result.current?.state.status).toBe('connect'));
      act(() => view.result.current.connect(sameProfile ? serverA : serverB));
      expect(parent!.state).toMatchObject({ status: 'signedIn', token: 'token-a' });
      const attempt = view.result.current.signIn(user.username, 'secret');
      await waitFor(() => expect(mocks.login).toHaveBeenCalled());
      if (outcome === 'cancel') act(() => view.result.current.cancelAdd?.());
      if (outcome === 'back') act(() => view.result.current.cancelLogin());
      if (outcome === 'change server') act(() => view.result.current.addAccount());
      await act(async () => {
        result.resolve({ user, token });
        await attempt;
      });
      expect(close).toHaveBeenCalledTimes(outcome === 'cancel' ? 1 : 0);
      const completed = outcome === 'success' || sameProfile;
      expect(parent!.state).toMatchObject({ status: 'signedIn', token: completed ? token : 'token-a' });
      expect(mocks.clearMusicMemory).toHaveBeenCalledTimes(completed ? 1 : 0);
      expect(mocks.clearMediaSuggestions).toHaveBeenCalledTimes(outcome === 'success' ? 1 : 0);
    } finally {
      view.unmount();
    }
  });

  it('keeps Recently Viewed on switch and sign-out, and forgets only the removed account on disk and in memory', async () => {
    const view = renderHook(useAccount, { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.state.status).toBe('signedIn'));
      saveRecentSearches(keyA, [{ type: 'track', track: track('a', null) }]);
      saveRecentSearches(keyB, [{ type: 'track', track: track('b', null) }]);
      const first = recentSearchesJson(keyA);
      const second = recentSearchesJson(keyB);
      expect(first).toContain('Song a');
      expect(second).toContain('Song b');

      await act(async () => { await view.result.current.switchTo(keyB); });
      expect(recentSearchesJson(keyA)).toBe(first);
      expect(localStorage.getItem(recentSearchesStorageKey(keyA))).toBe(first);

      act(() => view.result.current.forget(keyA));
      expect(localStorage.getItem(recentSearchesStorageKey(keyA))).toBeNull();
      expect(recentSearchesJson(keyA)).toBeNull();

      act(() => view.result.current.signOut());
      expect(recentSearchesJson(keyB)).toBe(second);
      expect(localStorage.getItem(recentSearchesStorageKey(keyB))).toBe(second);
    } finally {
      view.unmount();
    }
  });

  it('clears Recently Viewed only after account deletion succeeds', async () => {
    const view = renderHook(useAccount, { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.state.status).toBe('signedIn'));
      saveRecentSearches(keyA, [{ type: 'track', track: track('a', null) }]);
      const request = { currentPassword: 'secret' };
      mocks.deleteAccount.mockRejectedValueOnce(new Error('refused'));
      await act(async () => { await expect(view.result.current.deleteAccount(request)).rejects.toThrow('refused'); });
      expect(mocks.removeAccountDownloads).not.toHaveBeenCalled();
      expect(mocks.removeStreamingCache).not.toHaveBeenCalled();
      expect(recentSearchesJson(keyA)).toContain('Song a');
      expect(localStorage.getItem(recentSearchesStorageKey(keyA))).toContain('Song a');

      await act(async () => { await view.result.current.deleteAccount(request); });
      expect(localStorage.getItem(recentSearchesStorageKey(keyA))).toBeNull();
      expect(recentSearchesJson(keyA)).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('ignores an old unauthorized response when the new account uses the same secret', async () => {
    mocks.tokens.set(keyB, 'token-a');
    const view = renderHook(useAccount, { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.state.status).toBe('signedIn'));
      const expired = mocks.unauthorized.at(-1)!;
      await act(async () => { await view.result.current.switchTo(keyB); });
      act(() => expired());
      expect(mocks.tokens.get(keyB)).toBe('token-a');
      expect(view.result.current.state).toMatchObject({ status: 'signedIn', user: userB });
      act(() => mocks.unauthorized.at(-1)!());
      expect(mocks.tokens.get(keyB)).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('opens only the chosen Plex library after linking from Connect and ignores cancelled selections', async () => {
    mocks.initial = { server: null, token: null, user: null };
    const choice = {
      url: 'https://plex.test', name: 'Living Room',
      login: async () => ({
        token: 'plex:secret',
        account: { kind: 'plex' as const, serverId: 'srv', userId: 'listener', username: 'alice',
          deviceId: 'd1', serverName: 'Living Room', version: '1', canDownload: true,
          libraries: [{ id: '1', name: 'Music' }, { id: '2', name: 'Concerts' }] },
      }),
    };
    const view = renderHook(() => ({ ...useAccount(), client: useQueryClient() }), { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.state.status).toBe('connect'));
      const link = () => view.result.current.linkPlex(choice, new AbortController().signal);
      const first = await link();
      first?.choose.cancel();
      await first?.choose.select('1');
      expect(view.result.current.state.status).toBe('connect');
      const result = await link();
      vi.mocked(restoreCache).mockImplementationOnce(async client => {
        client.setQueryData(queryKeys.settings(), { qualityWifi: 'data_saver' });
      });
      await act(async () => { await result?.choose.select('2'); });
      expect(view.result.current.client.getQueryData(queryKeys.settings())).toBeUndefined();
      expect(view.result.current.state).toMatchObject({
        status: 'signedIn', token: 'plex:secret', user: { username: 'alice' },
        server: { url: choice.url, protocol: 'plex', external: { kind: 'plex', libraryId: '2' } },
      });
    } finally {
      view.unmount();
    }
  });

  it('uses distinct Jellyfin device IDs and logs out a cancelled library choice', async () => {
    mocks.initial = { server: { ...serverA, protocol: 'jellyfin' }, token: null, user: null };
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    mocks.loginExternal.mockImplementation(async (_kind, { deviceId }) => ({
      token: 'session',
      account: { kind: 'jellyfin', deviceId, userId: 'user', username: 'alice', serverName: 'Jellyfin',
        version: '12', canDownload: true, libraries: [{ id: '1', name: 'Music' }, { id: '2', name: 'Concerts' }] },
    }));
    const view = renderHook(useAccount, { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.state.status).toBe('signIn'));
      const first = await view.result.current.signIn('alice', 'password');
      first?.choose?.cancel();
      await first?.choose?.select('1');
      expect(view.result.current.state.status).toBe('signIn');
      expect(fetch).toHaveBeenCalledWith(serverA.url + '/Sessions/Logout', expect.objectContaining({ method: 'POST' }));
      await view.result.current.signIn('alice', 'password');
      expect(mocks.loginExternal.mock.calls[0]![1].deviceId).not.toBe(mocks.loginExternal.mock.calls[1]![1].deviceId);

      fetch.mockClear();
      const late = view.result.current.signIn('alice', 'password');
      act(() => view.result.current.addAccount());
      expect(await late).toBeUndefined();
      expect(fetch).toHaveBeenCalledWith(serverA.url + '/Sessions/Logout', expect.objectContaining({ method: 'POST' }));
    } finally {
      view.unmount();
    }
  });

  it('preserves addingFrom and cancelAdd when tapping Change server during Add Account', async () => {
    const view = renderHook(useAccount, { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.state.status).toBe('signedIn'));
      expect(view.result.current.cancelAdd).toBeNull();

      // Start Add Account from signed-in account A.
      act(() => view.result.current.addAccount());
      expect(view.result.current.state.status).toBe('connect');
      expect(view.result.current.cancelAdd).not.toBeNull();

      // Connect to Server B -> lands on SignInScreen (`current` is now null).
      act(() => view.result.current.connect(serverB));
      expect(view.result.current.state.status).toBe('signIn');
      expect(view.result.current.cancelAdd).not.toBeNull();

      // Tap "Change" server on SignInScreen (calls `addAccount()` while `current === null`):
      // must keep `addingFrom` intact so Cancel still returns to account A!
      act(() => view.result.current.addAccount());
      expect(view.result.current.state.status).toBe('connect');
      expect(view.result.current.cancelAdd).not.toBeNull();

      await act(async () => { view.result.current.cancelAdd?.(); });
      await waitFor(() => expect(view.result.current.state.status).toBe('signedIn'));
      if (view.result.current.state.status === 'signedIn') {
        expect(view.result.current.state.user.id).toBe(userA.id);
      }
    } finally {
      view.unmount();
    }
  });

  it('clears donated Siri media when switching directly between signed-in accounts', async () => {
    const view = renderHook(useAccount, { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.state.status).toBe('signedIn'));
      await act(async () => { await view.result.current.switchTo(keyA); });
      expect(mocks.clearMediaSuggestions).not.toHaveBeenCalled();

      await act(async () => { await view.result.current.switchTo(keyB); });
      expect(view.result.current.state).toMatchObject({ status: 'signedIn', user: { id: userB.id } });
      expect(mocks.clearMediaSuggestions).toHaveBeenCalledTimes(1);

      act(() => view.result.current.forget(keyA));
      expect(mocks.clearMediaSuggestions).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('clears Siri MusicMemory on sign-out, account switch, deletion and removal, and clears native cache on account removal', async () => {
    const view = renderHook(useAccount, { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.state.status).toBe('signedIn'));
      expect(mocks.clearMusicMemory).not.toHaveBeenCalled();

      // Switch to account B clears Siri memory.
      await act(async () => { await view.result.current.switchTo(keyB); });
      expect(mocks.clearMusicMemory).toHaveBeenCalledTimes(1);

      // Forgetting account A clears Siri memory and account A's native playback cache.
      act(() => view.result.current.forget(keyA));
      expect(mocks.clearMusicMemory).toHaveBeenCalledTimes(2);
      expect(mocks.clearCache).toHaveBeenCalledWith(`${keyA}:`);

      // Signing out of account B clears Siri memory again.
      act(() => view.result.current.signOut());
      expect(mocks.clearMusicMemory).toHaveBeenCalledTimes(3);
    } finally {
      view.unmount();
    }
  });

  it.each(['signedIn', 'pending'])('removes only the deleted account’s cache after its final writes (%s)', async status => {
    if (status === 'pending') mocks.initial!.user = { ...userA, role: 'pending' };
    const view = renderHook(useAccount, { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.state.status).toBe(status));
      const stop = vi.fn();
      await act(async () => { await view.result.current.deleteAccount({ currentPassword: 'secret' }, stop); });
      expect(stop).toHaveBeenCalledBefore(mocks.removeAccountDownloads);
      expect(stop).toHaveBeenCalledBefore(mocks.removeStreamingCache);
      expect(mocks.removeAccountDownloads).toHaveBeenCalledExactlyOnceWith(keyA, mocks.removeFile);
      expect(mocks.removeStreamingCache).toHaveBeenCalledExactlyOnceWith(keyA);
      expect(mocks.clearCache).toHaveBeenCalledWith(`${keyA}:`);
      expect(mocks.clearMusicMemory).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('keeps the new account open when deletion of the previous account finishes late', async () => {
    const done = Promise.withResolvers<undefined>();
    mocks.deleteAccount.mockReturnValueOnce(done.promise);
    const view = renderHook(useAccount, { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.state.status).toBe('signedIn'));
      const deleting = view.result.current.deleteAccount({ currentPassword: 'secret' });
      await act(async () => { await view.result.current.switchTo(keyB); });
      await act(async () => { done.resolve(undefined); await deleting; });
      expect(mocks.removeAccountDownloads).toHaveBeenCalledExactlyOnceWith(keyA, mocks.removeFile);
      expect(mocks.removeStreamingCache).toHaveBeenCalledExactlyOnceWith(keyA);
      expect(view.result.current.state).toMatchObject({ status: 'signedIn', token: 'token-b' });
      expect(mocks.clearMusicMemory).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('uses createUnvalidatedApiClient in production builds and handles two-factor challenges inline', async () => {
    mocks.initial = { server: serverA, token: null, user: null };
    const { ApiError } = await import('@squirmy/client-core');
    mocks.login.mockRejectedValueOnce(new ApiError(401, 'two_factor_required', 'Code needed', {
      challenge: 'tok-123',
      expiresAt: '2026-12-31T00:00:00.000Z',
    }));
    const view = renderHook(useAccount, { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.state.status).toBe('signIn'));
      expect(mocks.createUnvalidated).toHaveBeenCalled();
      expect(mocks.createValidated).not.toHaveBeenCalled();
      const res = await view.result.current.signIn('alice', 'secret');
      expect(res).toEqual({ twoFactor: 'tok-123' });
    } finally {
      view.unmount();
    }
  });

  it('resumes saving and reading offline pages after signing back into the same profile', async () => {
    const view = renderHook(useAccount, { wrapper: AccountProvider });
    try {
      await waitFor(() => expect(view.result.current.state.status).toBe('signedIn'));
      const savers = vi.mocked(saveCache).mock.results;
      expect(savers).toHaveLength(1);
      expect(restorePages).toHaveBeenCalledExactlyOnceWith(expect.anything(), keyA);

      // A queued list read resolves immediately, so React can batch both actions into one render.
      await act(async () => { await view.result.current.activate(serverA, 'renewed-token-a', userA); });
      expect(view.result.current.state).toMatchObject({ status: 'signedIn', token: 'renewed-token-a', user: userA });
      expect(savers[0]!.value.flush).toHaveBeenCalledTimes(1);
      expect(savers[0]!.value.stop).toHaveBeenCalled();
      expect(savers).toHaveLength(2);
      expect(saveCache).toHaveBeenLastCalledWith(expect.anything(), keyA);
      expect(restorePages).toHaveBeenCalledTimes(2);
      expect(restorePages).toHaveBeenLastCalledWith(expect.anything(), keyA);

      act(() => view.result.current.signOut());
      expect(savers[1]!.value.flush).toHaveBeenCalledTimes(1);
      expect(savers[1]!.value.stop).toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it('keeps pending plays from the old account out of the next account’s Home', async () => {
    const view = renderHook(() => ({ account: useAccount(), client: useQueryClient() }), { wrapper: AccountProvider });
    const { client } = view.result.current;
    try {
      await waitFor(() => expect(view.result.current.account.state.status).toBe('signedIn'));
      installPlayedOrdering(client);
      const settle = markPlayedOptimistically(client, { type: 'liked', id: null, title: 'Liked Songs' })!;
      await act(async () => { await view.result.current.account.switchTo(keyB); });
      expect(view.result.current.account.state).toMatchObject({ status: 'signedIn', user: userB });

      const home = { sections: [] };
      await client.fetchQuery({ queryKey: queryKeys.home(), queryFn: async () => home });
      expect(client.getQueryData(queryKeys.home())).toEqual(home);
      settle(false);
      expect(client.getQueryState(queryKeys.home())?.isInvalidated).toBe(false);
    } finally {
      client.clear();
      view.unmount();
    }
  });
});
