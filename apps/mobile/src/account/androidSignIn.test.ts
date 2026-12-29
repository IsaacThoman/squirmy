// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AccountProvider, useAccount } from './AccountProvider';

const { login, dismiss } = vi.hoisted(() => ({ login: vi.fn(), dismiss: vi.fn() }));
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
vi.mock('../data/cache', () => ({
  cacheMaxAgeMs: 60000, stopRestoring() {}, restoreCache() {}, restorePages() {}, saveCache: () => ({ stop() {} }),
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
  const server = { url: 'http://local.test', name: 'Test' };
  return {
    createAccountStore: () => ({
      subscribe: () => () => {}, getSnapshot: () => accounts, follow() {},
      load: async () => ({ server, token: null, user: null }),
    }),
    keychain: { refused: false, onRefused: () => () => {} }, clientDevice: () => ({}),
  };
});

it('dismisses the Android keyboard when sign-in succeeds and leaves the password editable on error', async () => {
  vi.stubGlobal('__DEV__', false);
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
    vi.unstubAllGlobals();
  }
});
