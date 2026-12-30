// @vitest-environment jsdom
import { queryKeys } from '@squirmy/contracts/runtime';
import { hashKey, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { act, render } from '../test/render';
import { BrowseIndex } from './BrowseRoutes';
import { refreshAfterReconnect } from './data/reconnect';
import { ChangeRefetch } from './data/refetchThrottle';
import { PhoneSceneActive } from './phoneScene';
import { isShownQuery, useScreenQueries } from './screenVisibility';

vi.mock('expo-router', () => ({ useRouter: () => ({}) }));
vi.mock('expo-router/react-navigation', () => ({
  useNavigation: () => ({}),
  useRoute: () => ({ key: 'library' }),
  useNavigationState: () => true,
}));
vi.mock('react-native-safe-area-context', () => ({}));
vi.mock('./tabChrome', () => ({ useTabChrome: () => ({}) }));
vi.mock('./theme', () => ({}));
vi.mock('./material/MaterialTheme', () => ({ useChromeFront: () => {} }));
vi.mock('./library/Pages', () => ({
  AlbumScreen: null, ArtistScreen: null, PlaylistScreen: null, GenreScreen: null, ReleasesScreen: null, SongsScreen: null,
}));
vi.mock('./Library', () => ({
  LibraryScreen: () => {
    useScreenQueries(phone.queryKey, shared.queryKey);
    useQuery(phone);
    useQuery(shared);
    return null;
  },
}));

const phone = { queryKey: queryKeys.libraryAlbums(), queryFn: vi.fn(async () => 1), initialData: 0 };
const shared = { queryKey: queryKeys.libraryItems(), queryFn: vi.fn(async () => 1), initialData: 0 };

function CarPlay() {
  useScreenQueries(shared.queryKey);
  useQuery(shared);
  return null;
}

it('defers phone-only refetches while CarPlay keeps the app active and catches up on unlock', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const changes = new ChangeRefetch(client, isShownQuery);
  const tree = (active: boolean) => <QueryClientProvider client={client}>
    <CarPlay />
    <PhoneSceneActive value={active}><BrowseIndex tab="library" /></PhoneSceneActive>
  </QueryClientProvider>;
  const view = render(tree(true));
  try {
    view.rerender(tree(false));
    await act(async () => changes.changed([queryKeys.library()]));
    expect(shared.queryFn).toHaveBeenCalledOnce();
    expect(phone.queryFn).not.toHaveBeenCalled();
    await act(async () => refreshAfterReconnect(client));
    expect(shared.queryFn).toHaveBeenCalledTimes(2);
    expect(phone.queryFn).not.toHaveBeenCalled();
    expect(client.getQueryState(phone.queryKey)?.isInvalidated).toBe(true);
    await act(async () => view.rerender(tree(true)));
    expect(phone.queryFn).toHaveBeenCalledOnce();
    expect(shared.queryFn).toHaveBeenCalledTimes(2);
  } finally {
    changes.dispose();
  }
});

it('keeps the selected tab visible without a phone scene module', () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  render(<QueryClientProvider client={client}><BrowseIndex tab="library" /></QueryClientProvider>);
  expect(isShownQuery(hashKey(phone.queryKey))).toBe(true);
});
