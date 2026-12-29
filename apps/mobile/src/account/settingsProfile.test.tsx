// @vitest-environment jsdom
import { queryKeys } from '@squirmy/contracts/runtime';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { resetSettingsErrorsForTest, useSettingsScreen } from './settings';

const api = vi.hoisted(() => ({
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
vi.mock('../inlineFeedback', () => ({ announce: vi.fn() }));
vi.mock('../dialog', () => ({
  showAlert: (_title: string, _message: string, buttons: { onPress?: () => void }[]) => buttons[1]!.onPress!(),
}));
vi.mock('../data/queries', async () => {
  const { useQuery } = await import('@tanstack/react-query');
  return {
    useScrobbling: () => useQuery({ queryKey: queryKeys.scrobbling(), queryFn: async () => ({ services: [] }), enabled: false }),
    useUserSettings: () => ({}),
    useUpdateSettings: () => ({}),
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
