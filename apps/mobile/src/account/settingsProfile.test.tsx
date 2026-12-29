// @vitest-environment jsdom
import { queryKeys } from '@squirmy/contracts/runtime';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { resetSettingsErrorsForTest, useSettingsScreen } from './settings';

const api = vi.hoisted(() => ({
  announce: vi.fn(), update: vi.fn(),
  scrobble: { connectListenBrainz: vi.fn(), disconnectLastFm: vi.fn() },
}));
vi.mock('./AccountProvider', () => ({
  useSignedInApi: () => api,
  useAccount: () => ({ state: { status: 'signedIn', user: {} } }),
  useAccountKey: () => 'first',
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn() }));
vi.mock('expo-linking', () => ({}));
vi.mock('../inlineFeedback', () => ({ announce: api.announce }));
vi.mock('../dialog', () => ({
  showAlert: (_title: string, _message: string, buttons: { onPress?: () => void }[]) => buttons[1]!.onPress!(),
}));
vi.mock('../data/queries', async () => {
  const { useQuery } = await import('@tanstack/react-query');
  return {
    useScrobbling: () => useQuery({ queryKey: queryKeys.scrobbling(), queryFn: async () => ({ services: [] }), enabled: false }),
    useUserSettings: () => ({}),
    useUpdateSettings: () => ({ mutateAsync: api.update }),
  };
});

afterEach(() => { cleanup(); resetSettingsErrorsForTest(); vi.clearAllMocks(); });

const status = (account: string) => ({ services: [{ target: 'listenbrainz', connected: true, account }] });

function mount() {
  const client = new QueryClient();
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const screen = renderHook(useSettingsScreen, { wrapper });
  return { client, screen };
}

it.each(['connect', 'disconnect'])('keeps a late %s response from showing the previous profile’s username', async action => {
  const { client, screen } = mount();
  const response = Promise.withResolvers<ReturnType<typeof status>>();
  const request = action === 'connect' ? api.scrobble.connectListenBrainz : api.scrobble.disconnectLastFm;
  request.mockReturnValueOnce(response.promise);
  await act(async () => {
    if (action === 'connect') screen.result.current.connectListenBrainz('test');
    else screen.result.current.disconnect('lastfm');
  });
  expect(request).toHaveBeenCalledOnce();
  screen.unmount();
  client.clear();
  client.setQueryData(queryKeys.scrobbling(), status('next-listener'));
  await act(async () => response.resolve(status('first-listener')));
  expect(client.getQueryData(queryKeys.scrobbling())).toEqual(status('next-listener'));
});

it('keeps a connection made on the same profile after leaving settings', async () => {
  const { client, screen } = mount();
  const response = Promise.withResolvers<ReturnType<typeof status>>();
  api.scrobble.connectListenBrainz.mockReturnValueOnce(response.promise);
  await act(async () => screen.result.current.connectListenBrainz('test'));
  screen.unmount();
  await act(async () => response.resolve(status('first-listener')));
  expect(client.getQueryData(queryKeys.scrobbling())).toEqual(status('first-listener'));
});

it('drops an old ListenBrainz connection even after returning to the first account', async () => {
  const { client, screen } = mount();
  const response = Promise.withResolvers<ReturnType<typeof status>>();
  api.scrobble.connectListenBrainz.mockReturnValueOnce(response.promise);
  await act(async () => screen.result.current.connectListenBrainz('test'));
  screen.unmount();
  client.clear();
  client.setQueryData(queryKeys.scrobbling(), status('other'));
  client.clear();
  client.setQueryData(queryKeys.scrobbling(), status('new-account-name'));
  await act(async () => response.resolve(status('old-account-name')));
  expect(client.getQueryData(queryKeys.scrobbling())).toEqual(status('new-account-name'));
});

it('does not recreate private service details after signing out while disconnecting Last.fm', async () => {
  const { client, screen } = mount();
  const response = Promise.withResolvers<ReturnType<typeof status>>();
  api.scrobble.disconnectLastFm.mockReturnValueOnce(response.promise);
  await act(async () => screen.result.current.disconnect('lastfm'));
  screen.unmount();
  client.clear();
  await act(async () => response.resolve(status('first-listener')));
  expect(client.getQueryState(queryKeys.scrobbling())).toBeUndefined();
});

it.each(['success', 'failure'])('ignores a delayed toggle %s after a switch', async outcome => {
  const { client, screen } = mount();
  const response = Promise.withResolvers<void>();
  api.update.mockReturnValueOnce(response.promise);
  await act(async () => screen.result.current.setScrobbling('lastfm', false));
  screen.unmount();
  client.clear();
  client.setQueryData(queryKeys.scrobbling(), status('next-listener'));
  await act(async () => {
    if (outcome === 'success') response.resolve();
    else response.reject(new Error('refused'));
  });
  expect(client.getQueryState(queryKeys.scrobbling())?.isInvalidated).toBe(false);
  expect(api.announce).not.toHaveBeenCalled();
});

it('does not announce a refused connection to the next listener', async () => {
  const { client, screen } = mount();
  const response = Promise.withResolvers<never>();
  api.scrobble.connectListenBrainz.mockReturnValueOnce(response.promise);
  await act(async () => screen.result.current.connectListenBrainz('test'));
  screen.unmount();
  client.clear();
  client.setQueryData(queryKeys.scrobbling(), status('next-listener'));
  await act(async () => response.reject(new Error('refused')));
  expect(api.announce).not.toHaveBeenCalled();
});

it('still reports a refused toggle and refreshes the same profile after navigation', async () => {
  const { client, screen } = mount();
  const response = Promise.withResolvers<void>();
  api.update.mockReturnValueOnce(response.promise);
  await act(async () => screen.result.current.setScrobbling('lastfm', false));
  screen.unmount();
  await act(async () => response.reject(new Error('refused')));
  expect(client.getQueryState(queryKeys.scrobbling())?.isInvalidated).toBe(true);
  expect(api.announce).toHaveBeenCalledOnce();
});
