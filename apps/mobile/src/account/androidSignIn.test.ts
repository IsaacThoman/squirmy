// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccountProvider, useAccount } from './AccountProvider';
import { accountKey } from './accounts';
import type { Server } from './server';

const { login, dismiss, readCache } = vi.hoisted(() => ({ login: vi.fn(), dismiss: vi.fn(), readCache: vi.fn() }));
const serverA: Server = {
  url: 'https://a.example.com', name: 'Server A', version: '1.0.0', newAccounts: 'off',
  pendingMessage: '', wantlistEnabled: false, sharingEnabled: false,
};
const serverB = { ...serverA, url: 'https://b.example.com', name: 'Server B' };
const alice = { id: 'alice', role: 'member' };
const bob = { id: 'bob', role: 'member' };
const keyB = accountKey(serverB.url, bob.id);

vi.mock('react-native', () => ({ AppState: { addEventListener: () => ({ remove() {} }) }, Dimensions: { get: () => ({ width: 400, height: 800 }) }, Keyboard: { dismiss }, Platform: { OS: 'android' } }));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('../../modules/passkeys', () => ({}));
vi.mock('../../modules/app-intents', () => ({ default: null }));
vi.mock('../../modules/audio-engine', () => ({ default: null }));
vi.mock('../inlineFeedback', () => ({}));
vi.mock('../data/handoff', () => ({ clearHandoffs() {} }));
vi.mock('../data/accountStorage', () => ({}));
vi.mock('../library-store/database', () => ({}));
vi.mock('../downloads/database', () => ({}));
vi.mock('../downloads/files', () => ({}));
vi.mock('../streamingCache/database', () => ({}));
vi.mock('expo-sqlite/kv-store', () => ({ default: { getItemAsync: readCache } }));
vi.mock('../data/cache', async original => ({
  ...await original<typeof import('../data/cache')>(),
  restorePages() {}, saveCache: () => ({ stop() {} }),
}));
vi.mock('@squirmy/client-core', async original => ({
  ...await original<typeof import('@squirmy/client-core')>(),
  createApiClient: () => ({ auth: { login } }),
  createUnvalidatedApiClient: () => ({ auth: { login } }),
}));
vi.mock('@tanstack/react-query', async original => {
  const query = await original<typeof import('@tanstack/react-query')>();
  const client = new query.QueryClient();
  return { ...query, useQuery: () => ({}), useQueryClient: () => client };
});
vi.mock('./storage', () => {
  const accounts: unknown[] = [];
  return {
    createAccountStore: () => ({
      subscribe: () => () => {}, getSnapshot: () => accounts, follow() {},
      load: async () => ({ server: serverA, token: null, user: null }),
      account: (key: string) => key === keyB ? { server: serverB, user: bob } : undefined,
      token: (key: string) => key === keyB ? 'token-b' : null,
    }),
    keychain: { refused: false, onRefused: () => () => {} }, clientDevice: () => ({}),
  };
});

beforeEach(() => {
  vi.stubGlobal('__DEV__', false);
  vi.clearAllMocks();
});

afterEach(() => { vi.unstubAllGlobals(); });

it('dismisses the Android keyboard when sign-in succeeds and leaves the password editable on error', async () => {
  const view = renderHook(useAccount, { wrapper: AccountProvider });
  try {
    await waitFor(() => expect(view.result.current.state.status).toBe('signIn'));
    login.mockRejectedValueOnce(new Error('Incorrect password'));
    await act(async () => { await expect(view.result.current.signIn('demo', 'wrong')).rejects.toThrow(); });
    expect(dismiss).not.toHaveBeenCalled();
    login.mockResolvedValueOnce({ token: 'test', user: { id: 'test', role: 'admin' } });
    await act(async () => { await view.result.current.signIn('demo', 'right'); });
    expect(view.result.current.state.status).toBe('signedIn');
    expect(dismiss).toHaveBeenCalledOnce();
  } finally {
    view.unmount();
  }
});

it('ignores a late login after Change server and accepts the next login', async () => {
  const response = Promise.withResolvers<{ user: typeof alice; token: string }>();
  login.mockReturnValueOnce(response.promise);
  const view = renderHook(useAccount, { wrapper: AccountProvider });
  try {
    await waitFor(() => expect(view.result.current.state.status).toBe('signIn'));
    const attempt = view.result.current.signIn('alice', 'secret');
    await waitFor(() => expect(login).toHaveBeenCalled());
    act(() => view.result.current.addAccount());
    act(() => view.result.current.connect(serverB));
    await act(async () => {
      response.resolve({ user: alice, token: 'token-a' });
      await attempt;
    });
    expect(view.result.current.state).toMatchObject({ status: 'signIn', server: serverB });
    expect(dismiss).not.toHaveBeenCalled();
    expect(readCache).not.toHaveBeenCalled();

    login.mockResolvedValueOnce({ user: bob, token: 'token-b' });
    await act(async () => { await view.result.current.signIn('bob', 'secret'); });
    expect(view.result.current.state).toMatchObject({ status: 'signedIn', server: serverB, user: bob });
  } finally {
    view.unmount();
  }
});

it('drops a late library read after leaving sign-in for a saved account', async () => {
  const keyA = accountKey(serverA.url, alice.id);
  const lists = Promise.withResolvers<string>();
  login.mockResolvedValueOnce({ user: alice, token: 'token-a' });
  readCache.mockReturnValueOnce(lists.promise);
  const view = renderHook(() => ({ account: useAccount(), client: useQueryClient() }), { wrapper: AccountProvider });
  try {
    await waitFor(() => expect(view.result.current.account.state.status).toBe('signIn'));
    const attempt = view.result.current.account.signIn('alice', 'secret');
    await waitFor(() => expect(readCache).toHaveBeenCalledWith(expect.stringContaining(keyA)));
    act(() => view.result.current.account.addAccount());
    await act(async () => { await view.result.current.account.switchTo(keyB); });
    await act(async () => {
      const header = { buster: keyA, timestamp: Date.now() };
      const home = { queryKey: ['home'], queryHash: '["home"]', state: { data: 'Alice', status: 'success', dataUpdatedAt: Date.now() } };
      lists.resolve(JSON.stringify(header) + '\n' + JSON.stringify(home));
      await attempt;
    });
    expect(view.result.current.account.state).toMatchObject({ status: 'signedIn', user: bob });
    expect(view.result.current.client.getQueryData(['home'])).toBeUndefined();
  } finally {
    view.unmount();
  }
});
