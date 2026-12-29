// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { COMMAND_TRACK_LIMIT, queryKeys } from '@squirmy/contracts';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachLibraryStore } from '../library-store/registry';
import { mix, playlist, track } from '../library-store/testRows';
import { useCollectionMenu } from '../tv/menus';
import { useCollectionActions } from './collectionActions';
import { likedCollection, mixCollection, playlistCollection, recentCollection } from './collections';

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(), playTracks: vi.fn(), announce: vi.fn(), haptic: vi.fn(), push: vi.fn(), share: vi.fn(),
  history: vi.fn(), playlist: vi.fn(), likes: vi.fn(), likedTracks: vi.fn(), prime: vi.fn(),
  platform: { OS: 'android', isTV: false }, presetMix: vi.fn(), artistMix: vi.fn(), mix: vi.fn(), snapshot: vi.fn(),
  storedPlaylist: vi.fn(), serves: vi.fn(() => true),
}));

const account = vi.hoisted(() => ({ api: {
  radio: { presetMix: mocks.presetMix, artistMix: mocks.artistMix, mix: mocks.mix },
  userdata: { history: mocks.history, playlist: mocks.playlist, likes: mocks.likes },
  external: undefined as { kind: 'subsonic' | 'jellyfin'; canDownload: boolean } | undefined,
} }));
const library = vi.hoisted(() => ({
  serves: mocks.serves, index: { mix: vi.fn(), likedTracks: mocks.likedTracks, playlist: mocks.storedPlaylist },
  patch: vi.fn(), covers: vi.fn(),
}));

vi.mock('react-native', () => ({ Platform: mocks.platform }));
vi.mock('../tv/Focusable', () => ({ focusClock: { previous: 0 } }));
vi.mock('./trackActions', () => ({}));
vi.mock('expo-router', () => ({ useNavigationContainerRef: () => ({}), useRouter: () => ({ push: mocks.push }) }));
vi.mock('expo-haptics', () => ({ notificationAsync: mocks.haptic, NotificationFeedbackType: { Success: 'success' } }));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: 'signedIn', server: { external: account.api.external } }, api: account.api }),
  useSignedInApi: () => account.api,
  useServerUrl: () => 'https://music.example',
}));
vi.mock('../library-store/hooks', () => ({ useLibraryStore: () => account.api.external ? null : library }));
vi.mock('../data/cache', () => ({ cacheLifetime: () => () => true }));
vi.mock('../data/library', () => ({ usePlaylistActions: () => ({}), useTrackStore: () => ({ prime: mocks.prime }) }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: false }) }));
vi.mock('../downloads/DownloadsProvider', () => ({ useViewer: () => null }));
vi.mock('../playback', () => ({ usePlaybackActions: () => ({
  enqueue: mocks.enqueue, playTracks: mocks.playTracks, countsForQueue: (song: typeof first) => song.availability !== 'none',
}) }));
vi.mock('../dialog', () => ({ showAlert: vi.fn() }));
vi.mock('../inlineFeedback', () => ({ announce: mocks.announce }));
vi.mock('./links', () => ({ useCurrentTab: () => 'library' }));
vi.mock('./shareLink', () => ({ useShareChoices: () => mocks.share }));
vi.mock('./useMixCommands', () => ({ useMixCommands: () => ({ snapshot: mocks.snapshot }) }));

const link = (page: string, id: string) => `/${page}/${id}`;
const first = track('1', '2');
const second = track('3', '2');

function renderMenu(queryClient = new QueryClient()) {
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return renderHook(useCollectionActions, { wrapper });
}

afterEach(() => {
  cleanup();
  mocks.platform.OS = 'android';
  account.api.external = undefined;
  vi.resetAllMocks();
});

describe('unopened discovery mixes', () => {
  const slug = 'mood:chill';
  const summary = mix('7', [], { liked: false, presetSlug: slug, presetCategory: 'mood' });
  const generated = { ...summary, trackCount: 1, tracks: [first] };

  it.each(['Play', 'Shuffle', 'Play next', 'Add to queue', 'Save as Playlist'])('generates a preset before %s from the iOS row menu', async title => {
    mocks.platform.OS = 'ios';
    const request = Promise.withResolvers<typeof generated>();
    mocks.presetMix.mockReturnValueOnce(request.promise);
    mocks.mix.mockRejectedValue(new Error('No such mix'));
    const { result } = renderMenu(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    const action = result.current(mixCollection(summary, link)).find(entry => entry.title === title)!;
    act(() => { action.onPress(); });
    expect(mocks.presetMix).toHaveBeenCalledExactlyOnceWith(slug);
    expect(mocks.mix).not.toHaveBeenCalled();
    expect(mocks.snapshot).not.toHaveBeenCalled();
    await act(async () => { request.resolve(generated); });
    if (title === 'Save as Playlist') {
      expect(mocks.snapshot).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: generated.id }), expect.any(Function));
    } else if (title === 'Play' || title === 'Shuffle') {
      expect(mocks.playTracks).toHaveBeenCalledExactlyOnceWith([first], {
        shuffle: title === 'Shuffle', context: { type: 'mix', id: generated.id, title: generated.name },
      });
    } else {
      expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith([first], title === 'Play next' ? 'next' : 'last');
    }
  });

  const seed = { type: 'artist' as const, id: 'artist-1' };
  const preview = mix('8', [], { liked: false, seed });
  const artistMix = { ...mix('9', [first], { seed }), tracks: [first] };

  it('shares a generated artist mix across playback, queue and save, using its real id', async () => {
    mocks.platform.OS = 'ios';
    mocks.artistMix.mockResolvedValueOnce(artistMix);
    mocks.mix.mockRejectedValue(new Error('No such mix'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderMenu(client);
    const actions = result.current(mixCollection(preview, link));
    for (const title of ['Play', 'Play next', 'Save as Playlist']) {
      await act(async () => { actions.find(action => action.title === title)!.onPress(); });
    }
    expect(mocks.artistMix).toHaveBeenCalledExactlyOnceWith(seed.id);
    expect(mocks.mix).not.toHaveBeenCalled();
    expect(client.getQueryData(queryKeys.similarMix(seed.type, seed.id))).toEqual(artistMix);
    expect(mocks.playTracks).toHaveBeenCalledWith([first], {
      shuffle: false, context: { type: 'mix', id: artistMix.id, title: artistMix.name },
    });
    expect(mocks.enqueue).toHaveBeenCalledWith([first], 'next');
    expect(mocks.snapshot).toHaveBeenCalledWith(expect.objectContaining({ id: artistMix.id }), expect.any(Function));
  });

  it('opens a materialized artist mix by its existing id', async () => {
    mocks.platform.OS = 'ios';
    mocks.mix.mockResolvedValueOnce(artistMix);
    const { result } = renderMenu();
    const menu = result.current(mixCollection(artistMix, link));
    await act(async () => { menu.find(action => action.title === 'Play')!.onPress(); });
    expect(mocks.mix).toHaveBeenCalledExactlyOnceWith(artistMix.id);
    expect(mocks.artistMix).not.toHaveBeenCalled();
  });

  it.each([
    ['preset', summary, generated, mocks.presetMix],
    ['artist', preview, artistMix, mocks.artistMix],
  ] as const)('waits for the %s preview before saving from the TV tile menu', async (_, tile, resolved, generate) => {
    const client = new QueryClient();
    const request = Promise.withResolvers<typeof resolved>();
    generate.mockReturnValueOnce(request.promise);
    const { result } = renderHook(useCollectionMenu, {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    const menu = result.current(mixCollection(tile, link));
    act(() => { menu.onAction(menu.actions.find(action => action.title === 'Save as playlist')!.id); });
    expect(mocks.snapshot).not.toHaveBeenCalled();
    await act(async () => { request.resolve(resolved); });
    expect(mocks.snapshot).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: resolved.id }), expect.any(Function));
  });

  it('joins a cover prefetch and ignores the save after switching accounts', async () => {
    mocks.platform.OS = 'ios';
    const client = new QueryClient();
    const request = Promise.withResolvers<typeof generated>();
    const prefetch = client.prefetchQuery({ queryKey: queryKeys.presetMix(slug), queryFn: () => request.promise });
    const { result, rerender } = renderMenu(client);
    const save = result.current(mixCollection(summary, link)).find(entry => entry.title === 'Save as Playlist')!;
    act(() => { save.onPress(); });
    account.api = { ...account.api };
    rerender();
    await act(async () => { request.resolve(generated); await prefetch; });
    expect(mocks.presetMix).not.toHaveBeenCalled();
    expect(mocks.snapshot).not.toHaveBeenCalled();
  });
});

describe('Android collection actions', () => {
  it('keeps the latest play across screens and leaves an explicit queue edit independent', async () => {
    const remote = playlist('remote', [first]);
    const cached = playlist('local', [second]);
    const request = Promise.withResolvers<unknown>();
    mocks.playlist.mockReturnValueOnce(request.promise);
    mocks.storedPlaylist.mockImplementation(id => id === cached.id ? { ...cached, items: [{ track: second }] } : undefined);
    const home = renderMenu().result;
    const library = renderMenu().result;
    const play = (screen: typeof home, list: typeof remote) =>
      screen.current(playlistCollection(list, link)).find(action => action.title === 'Play')!.onPress();
    act(() => { play(home, remote); });
    const queue = Promise.withResolvers<unknown>();
    mocks.history.mockReturnValueOnce(queue.promise);
    act(() => { home.current(recentCollection(link)).find(action => action.title === 'Play next')!.onPress(); });
    await act(async () => { play(library, cached); });
    await act(async () => {
      request.resolve({ ...remote, items: [{ track: first }] });
      queue.resolve({ items: [{ track: first }], nextCursor: null });
    });
    expect(mocks.playTracks).toHaveBeenCalledExactlyOnceWith([second], expect.anything());
    expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith([first], 'next');
  });

  it('counts a repeated song only once across history pages when adding to the queue', async () => {
    const { result } = renderMenu();
    mocks.history.mockResolvedValueOnce({ items: Array(COMMAND_TRACK_LIMIT).fill({ track: first }), nextCursor: 'more' })
      .mockResolvedValueOnce({ items: [{ track: first }, { track: second }], nextCursor: null });
    const next = result.current(recentCollection(link)).find(action => action.title === 'Play next')!;
    await act(async () => { next.onPress(); });
    expect(mocks.history).toHaveBeenCalledTimes(2);
    expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith([first, second], 'next');
  });

  it('shuffles Liked Songs from the local library and can still open it', async () => {
    const { result } = renderMenu();
    const liked = likedCollection(link);
    mocks.likedTracks.mockReturnValueOnce([first, second]);
    const entries = result.current(liked);
    await act(async () => { entries.find(action => action.title === 'Shuffle')!.onPress(); });
    expect(mocks.playTracks).toHaveBeenCalledExactlyOnceWith([first, second], {
      shuffle: true, context: { type: 'liked', id: null, title: 'Liked Songs' },
    });
    entries.find(action => action.title === 'Open')!.onPress();
    expect(mocks.push).toHaveBeenCalledWith(liked.href);
    expect(mocks.share).not.toHaveBeenCalled();
  });

  it('queues each recent song once and gives one haptic and one complete announcement', async () => {
    const { result } = renderMenu();
    mocks.history.mockResolvedValueOnce({ items: [{ track: first }, { track: second }, { track: first }], nextCursor: null });
    mocks.enqueue.mockReturnValueOnce('cmd-1');
    const next = result.current(recentCollection(link)).find(action => action.title === 'Play next')!;
    await act(async () => { next.onPress(); next.onPress(); });
    expect(mocks.history).toHaveBeenCalledOnce();
    expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith([first, second], 'next');
    expect(mocks.haptic).toHaveBeenCalledExactlyOnceWith('success');
    expect(mocks.announce).toHaveBeenCalledExactlyOnceWith('Playing next. Recently Played');
  });

  it('keeps the last eligible song in a large cached list and detects an oversized queue request', async () => {
    const { result } = renderMenu();
    const songs = [{ ...first, availability: 'none' }, ...Array(COMMAND_TRACK_LIMIT - 1).fill(first), second, first, first];
    mocks.likedTracks.mockReturnValueOnce(songs).mockReturnValueOnce(songs);
    const entries = result.current(likedCollection(link));
    await act(async () => { entries.find(action => action.title === 'Play')!.onPress(); });
    expect(mocks.playTracks.mock.calls[0]![0]).toHaveLength(COMMAND_TRACK_LIMIT);
    expect(mocks.playTracks.mock.calls[0]![0].at(-1)).toBe(second);
    await act(async () => { entries.find(action => action.title === 'Add to queue')!.onPress(); });
    expect(mocks.enqueue.mock.calls[0]![0]).toHaveLength(COMMAND_TRACK_LIMIT + 1);
  });

  it.each(['Play', 'Add to queue'])('counts eligible songs while paging Liked Songs for %s', async title => {
    const { result } = renderMenu();
    const unavailable = { ...first, availability: 'none' };
    mocks.likes.mockResolvedValueOnce({ items: [unavailable, ...Array(COMMAND_TRACK_LIMIT - 1).fill(first)], nextCursor: 'last' })
      .mockResolvedValueOnce({ items: [second], nextCursor: 'extra' })
      .mockResolvedValueOnce({ items: [second], nextCursor: 'not-needed' });
    const action = result.current(likedCollection(link)).find(entry => entry.title === title)!;
    await act(async () => { action.onPress(); });
    if (title === 'Play') {
      expect(mocks.likes).toHaveBeenCalledTimes(2);
      expect(mocks.playTracks.mock.calls[0]![0].at(-1)).toBe(second);
    } else {
      expect(mocks.likes).toHaveBeenCalledTimes(3);
      expect(mocks.enqueue.mock.calls[0]![0]).toHaveLength(COMMAND_TRACK_LIMIT + 1);
      expect(mocks.announce).not.toHaveBeenCalled();
    }
  });

  it('distinguishes an unavailable liked song from an empty list', async () => {
    const { result } = renderMenu();
    mocks.likes.mockResolvedValueOnce({ items: [{ ...first, availability: 'none' }], nextCursor: null });
    const play = result.current(likedCollection(link)).find(action => action.title === 'Play')!;
    await act(async () => { play.onPress(); });
    expect(mocks.playTracks).not.toHaveBeenCalled();
    expect(mocks.announce).toHaveBeenCalledExactlyOnceWith('No liked songs are available to play');
  });

  it('plays edits already visible on the playlist page while the library still holds the old order', async () => {
    const client = new QueryClient();
    const list = playlist('4', [first, second]);
    client.setQueryData(queryKeys.playlist(list.id), { ...list, items: [{ track: second }, { track: first }] });
    mocks.storedPlaylist.mockReturnValue({ ...list, items: [{ track: first }, { track: second }] });
    const { result } = renderMenu(client);
    const play = result.current(playlistCollection(list, link)).find(action => action.title === 'Play')!;
    await act(async () => { play.onPress(); });
    expect(mocks.playTracks).toHaveBeenCalledExactlyOnceWith([second, first], {
      shuffle: false, context: { type: 'playlist', id: list.id, title: list.name },
    });
    expect(mocks.playlist).not.toHaveBeenCalled();
  });

  it('fetches the playlist when library sync has fallen behind', async () => {
    const list = playlist('4', [first]);
    mocks.serves.mockReturnValueOnce(false);
    mocks.storedPlaylist.mockReturnValue({ ...list, items: [{ track: first }] });
    mocks.playlist.mockResolvedValueOnce({ ...list, items: [{ track: second }] });
    const { result } = renderMenu();
    const next = result.current(playlistCollection(list, link)).find(action => action.title === 'Play next')!;
    await act(async () => { next.onPress(); });
    expect(mocks.playlist).toHaveBeenCalledExactlyOnceWith(list.id);
    expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith([second], 'next');
  });

  it.each(['subsonic', 'jellyfin'] as const)('queues the current %s playlist even when an older page is cached', async kind => {
    account.api.external = { kind, canDownload: true };
    const client = new QueryClient();
    const list = playlist('4', [first]);
    client.setQueryData(queryKeys.playlist(list.id), { ...list, items: [{ track: first }] });
    mocks.playlist.mockResolvedValueOnce({ ...list, items: [{ track: second }] });
    const { result } = renderMenu(client);
    const next = result.current(playlistCollection(list, link)).find(action => action.title === 'Play next')!;
    await act(async () => { next.onPress(); });
    expect(mocks.playlist).toHaveBeenCalledExactlyOnceWith(list.id);
    expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith([second], 'next');
  });

  it.each(['success', 'failure'])('ignores a previous account’s playlist %s', async outcome => {
    const list = playlist('4', [first]);
    const request = Promise.withResolvers<unknown>();
    mocks.playlist.mockReturnValueOnce(request.promise);
    const { result, rerender } = renderMenu();
    const add = result.current(playlistCollection(list, link)).find(action => action.title === 'Add to queue')!;
    act(() => { add.onPress(); });
    expect(mocks.playlist).toHaveBeenCalledOnce();
    account.api = { ...account.api };
    rerender();
    await act(async () => {
      if (outcome === 'success') request.resolve({ ...list, items: [{ track: first }] });
      else request.reject(new Error('Signed out'));
    });
    expect(mocks.prime).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.haptic).not.toHaveBeenCalled();
    expect(mocks.announce).not.toHaveBeenCalled();
  });

  it('allows the new account to start its own history while the old request is pending', async () => {
    const previous = Promise.withResolvers<unknown>();
    mocks.history.mockReturnValueOnce(previous.promise)
      .mockResolvedValueOnce({ items: [{ track: second }], nextCursor: null });
    const { result, rerender } = renderMenu();
    const play = () => result.current(recentCollection(link)).find(action => action.title === 'Play')!.onPress();
    act(() => { play(); });
    account.api = { ...account.api };
    rerender();
    await act(async () => { play(); });
    await act(async () => { previous.resolve({ items: [{ track: first }], nextCursor: null }); });
    expect(mocks.history).toHaveBeenCalledTimes(2);
    expect(mocks.prime).toHaveBeenCalledExactlyOnceWith([second]);
    expect(mocks.playTracks).toHaveBeenCalledExactlyOnceWith([second], expect.anything());
  });

  it('stops paging and skips playback after the account’s library is detached', async () => {
    const client = new QueryClient();
    const detach = attachLibraryStore(client, library);
    const request = Promise.withResolvers<unknown>();
    mocks.history.mockReturnValueOnce(request.promise);
    const { result, unmount } = renderMenu(client);
    const play = result.current(recentCollection(link)).find(action => action.title === 'Play')!;
    act(() => { play.onPress(); });
    unmount();
    detach();
    await act(async () => { request.resolve({ items: [{ track: first }], nextCursor: 'more' }); });
    expect(mocks.history).toHaveBeenCalledOnce();
    expect(mocks.prime).not.toHaveBeenCalled();
    expect(mocks.playTracks).not.toHaveBeenCalled();
    expect(mocks.announce).not.toHaveBeenCalled();
  });

  it('finishes a pending play when the rail scrolls out of view on the same account', async () => {
    const client = new QueryClient();
    const detach = attachLibraryStore(client, library);
    const request = Promise.withResolvers<unknown>();
    mocks.history.mockReturnValueOnce(request.promise);
    const { result, unmount } = renderMenu(client);
    const play = result.current(recentCollection(link)).find(action => action.title === 'Play')!;
    act(() => { play.onPress(); });
    unmount();
    await act(async () => { request.resolve({ items: [{ track: first }], nextCursor: null }); });
    detach();
    expect(mocks.playTracks).toHaveBeenCalledExactlyOnceWith([first], expect.anything());
  });

  it('does not claim a rejected playlist was queued or use iOS share choices', async () => {
    const { result } = renderMenu();
    const list = playlist('4', [first]);
    mocks.playlist.mockResolvedValueOnce({ ...list, items: [{ track: first }] });
    mocks.enqueue.mockReturnValueOnce(null);
    const entries = result.current(playlistCollection(list, link));
    expect(mocks.share).not.toHaveBeenCalled();
    await act(async () => { entries.find(action => action.title === 'Add to queue')!.onPress(); });
    expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith([first], 'last');
    expect(mocks.haptic).not.toHaveBeenCalled();
    expect(mocks.announce).not.toHaveBeenCalled();
  });

  it('explains an empty list discovered on load and leaves the queue alone', async () => {
    const { result } = renderMenu();
    mocks.likedTracks.mockReturnValueOnce([]);
    const add = result.current(likedCollection(link)).find(action => action.title === 'Add to queue')!;
    await act(async () => { add.onPress(); });
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.haptic).not.toHaveBeenCalled();
    expect(mocks.announce).toHaveBeenCalledExactlyOnceWith('No liked songs yet');
  });
});
