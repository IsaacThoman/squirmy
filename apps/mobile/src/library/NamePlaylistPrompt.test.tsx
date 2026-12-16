// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import type { AlbumDetail, PlaylistSummary, TrackSummary } from '@squirmy/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type PromptButton = { text?: string; style?: string; isPreferred?: boolean; onPress?: (text?: string) => void };
type AlertButton = { text?: string; style?: string; isPreferred?: boolean; onPress?: () => void };

const harness = {
  prompts: [] as { title: string; value?: string; buttons: PromptButton[] }[],
  alerts: [] as { title: string; message?: string; buttons: AlertButton[] }[],
  close: vi.fn(),
  navigate: vi.fn(),
  offline: false,
  track: undefined as TrackSummary | undefined,
  trackRefresh: vi.fn(),
  albumQuery: {
    data: undefined as AlbumDetail | undefined,
    isError: false,
    isFetching: false,
    isPlaceholderData: false,
    fetchStatus: 'idle' as 'fetching' | 'paused' | 'idle',
  },
  checkAgain: vi.fn(),
  playlists: {
    create: vi.fn<(name: string) => Promise<PlaylistSummary>>(),
    rename: vi.fn<(id: string, name: string) => Promise<PlaylistSummary>>(),
    add: vi.fn<(playlist: PlaylistSummary, tracks: readonly TrackSummary[]) => Promise<{ skipped: boolean }>>(),
  },
};

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', isTV: false },
  Alert: {
    prompt: (title: string, _message: string | undefined, buttons: PromptButton[], _type?: string, value?: string) => {
      harness.prompts.push({ title, value, buttons });
    },
    alert: (title: string, message: string | undefined, buttons: AlertButton[]) => {
      harness.alerts.push({ title, message, buttons });
    },
  },
}));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn(() => Promise.resolve()) }));
vi.mock('expo-router', () => ({ useRouter: () => ({ navigate: harness.navigate }) }));
vi.mock('../closeSheet', () => ({ useCloseOwnSheet: () => harness.close }));
vi.mock('./links', () => ({ usePageLinks: () => (kind: string, id: string) => `/${kind}/${id}` }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: harness.offline }) }));
vi.mock('../data/library', () => ({
  usePlaylistActions: () => harness.playlists,
  useTrack: () => harness.track,
  useTrackStore: () => ({ refresh: harness.trackRefresh }),
}));
vi.mock('../data/queries', () => ({
  useAlbum: () => ({ query: harness.albumQuery, checkAgain: harness.checkAgain }),
}));

import { NamePlaylistPrompt, SONG_LOAD_TIMEOUT_MS } from './NamePlaylistPrompt';

const song = (id: string): TrackSummary => ({ id, title: `Song ${id}`, artistCredit: 'Artist', artists: [], album: { id: 'alb-1', title: 'Album', artwork: null } } as unknown as TrackSummary);
const playlistSummary = (id: string, name: string): PlaylistSummary => ({ id, name, trackCount: 0 } as unknown as PlaylistSummary);
const albumWith = (tracks: TrackSummary[], detailPending = false): AlbumDetail => ({
  id: 'alb-1', title: 'Album', discs: tracks.length ? [{ disc: 1, title: null, tracks }] : [], detailPending,
} as unknown as AlbumDetail);

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

const pressPrompt = (label: string, text?: string) => {
  const prompt = harness.prompts.at(-1);
  if (!prompt) throw new Error('expected Alert.prompt');
  const button = prompt.buttons.find(item => item.text === label);
  if (!button) throw new Error(`missing prompt button ${label}`);
  act(() => { button.onPress?.(text); });
};

const pressAlert = (label: string) => {
  const alert = harness.alerts.at(-1);
  if (!alert) throw new Error('expected Alert.alert');
  const button = alert.buttons.find(item => item.text === label);
  if (!button) throw new Error(`missing alert button ${label}`);
  act(() => { button.onPress?.(); });
};

beforeEach(() => {
  vi.useRealTimers();
  harness.prompts = [];
  harness.alerts = [];
  harness.close.mockReset();
  harness.navigate.mockReset();
  harness.offline = false;
  harness.track = undefined;
  harness.trackRefresh.mockReset();
  harness.albumQuery = { data: undefined, isError: false, isFetching: false, isPlaceholderData: false, fetchStatus: 'idle' };
  harness.checkAgain.mockReset();
  harness.playlists.create.mockReset().mockImplementation(async name => playlistSummary('pl-1', name));
  harness.playlists.rename.mockReset().mockImplementation(async (id, name) => playlistSummary(id, name));
  harness.playlists.add.mockReset().mockResolvedValue({ skipped: false });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('NamePlaylistPrompt', () => {
  it('saves all the songs from an artist list in their displayed order', async () => {
    const tracks = [song('b'), song('a'), song('c')];
    render(<NamePlaylistPrompt mode="create" name="Artist · Most Listened" initialTracks={tracks} />);
    expect(harness.prompts[0]?.value).toBe('Artist · Most Listened');
    pressPrompt('Create', 'Favorites');
    await flush();
    expect(harness.playlists.add).toHaveBeenCalledWith(playlistSummary('pl-1', 'Favorites'), tracks);
    expect(harness.close).toHaveBeenCalledOnce();
    expect(harness.navigate).not.toHaveBeenCalled();
  });

  it('creates an empty playlist and navigates to it when opened without songs', async () => {
    render(<NamePlaylistPrompt mode="create" />);
    expect(harness.prompts).toHaveLength(1);
    expect(harness.prompts[0]?.title).toBe('New Playlist');

    pressPrompt('Create', '  Late Night  ');
    await flush();

    expect(harness.playlists.create).toHaveBeenCalledWith('Late Night');
    expect(harness.playlists.add).not.toHaveBeenCalled();
    expect(harness.close).toHaveBeenCalledTimes(1);
    expect(harness.navigate).toHaveBeenCalledWith('/playlist/pl-1');
  });

  it('waits for a loading album tracklist and then creates and populates the playlist', async () => {
    harness.albumQuery = { data: undefined, isError: false, isFetching: true, isPlaceholderData: false, fetchStatus: 'fetching' };
    const { rerender } = render(<NamePlaylistPrompt mode="create" name="Album" albumId="alb-1" />);

    pressPrompt('Create', 'Road Trip');
    await flush();
    expect(harness.playlists.create).not.toHaveBeenCalled();
    expect(harness.alerts).toHaveLength(0);

    const tracks = [song('t1'), song('t2')];
    harness.albumQuery = { data: albumWith(tracks), isError: false, isFetching: false, isPlaceholderData: false, fetchStatus: 'idle' };
    rerender(<NamePlaylistPrompt mode="create" name="Album" albumId="alb-1" />);
    await flush();

    expect(harness.playlists.create).toHaveBeenCalledWith('Road Trip');
    expect(harness.playlists.add).toHaveBeenCalledWith(expect.objectContaining({ id: 'pl-1' }), tracks);
    expect(harness.close).toHaveBeenCalledTimes(1);
    expect(harness.navigate).not.toHaveBeenCalled();
  });

  it('does not treat placeholder album data as an empty loaded tracklist', async () => {
    harness.albumQuery = { data: albumWith([]), isError: false, isFetching: true, isPlaceholderData: true, fetchStatus: 'fetching' };
    const { rerender } = render(<NamePlaylistPrompt mode="create" name="Album" albumId="alb-1" />);

    pressPrompt('Create', 'Road Trip');
    await flush();
    expect(harness.playlists.create).not.toHaveBeenCalled();

    const tracks = [song('t1')];
    harness.albumQuery = { data: albumWith(tracks), isError: false, isFetching: false, isPlaceholderData: false, fetchStatus: 'idle' };
    rerender(<NamePlaylistPrompt mode="create" name="Album" albumId="alb-1" />);
    await flush();

    expect(harness.playlists.create).toHaveBeenCalledWith('Road Trip');
    expect(harness.playlists.add).toHaveBeenCalledWith(expect.objectContaining({ id: 'pl-1' }), tracks);
  });

  it('shows a failure alert and closes on Cancel when album loading already errored', () => {
    harness.albumQuery = { data: undefined, isError: true, isFetching: false, isPlaceholderData: false, fetchStatus: 'idle' };
    render(<NamePlaylistPrompt mode="create" name="Album" albumId="alb-1" />);

    pressPrompt('Create', 'Road Trip');
    expect(harness.playlists.create).not.toHaveBeenCalled();
    expect(harness.alerts).toHaveLength(1);
    expect(harness.alerts[0]?.title).toBe('Couldn’t Load the Album’s Songs');

    pressAlert('Cancel');
    expect(harness.close).toHaveBeenCalledTimes(1);
  });

  it('shows a failure alert when album loading fails after submitting and retries cleanly', async () => {
    harness.albumQuery = { data: undefined, isError: false, isFetching: true, isPlaceholderData: false, fetchStatus: 'fetching' };
    const { rerender } = render(<NamePlaylistPrompt mode="create" name="Album" albumId="alb-1" />);

    pressPrompt('Create', 'Road Trip');
    expect(harness.alerts).toHaveLength(0);

    harness.albumQuery = { data: undefined, isError: true, isFetching: false, isPlaceholderData: false, fetchStatus: 'idle' };
    rerender(<NamePlaylistPrompt mode="create" name="Album" albumId="alb-1" />);
    expect(harness.alerts).toHaveLength(1);

    // Retry starts a refetch and re-opens the prompt with the user's entered name.
    pressAlert('Try Again');
    expect(harness.checkAgain).toHaveBeenCalledTimes(1);
    expect(harness.prompts).toHaveLength(2);
    expect(harness.prompts[1]?.value).toBe('Road Trip');

    // While the refetch is in flight, isError remains true in TanStack Query; submitting again waits rather than failing immediately.
    harness.albumQuery = { data: undefined, isError: true, isFetching: true, isPlaceholderData: false, fetchStatus: 'fetching' };
    rerender(<NamePlaylistPrompt mode="create" name="Album" albumId="alb-1" />);
    pressPrompt('Create', 'Road Trip');
    expect(harness.alerts).toHaveLength(1);

    const tracks = [song('t1')];
    harness.albumQuery = { data: albumWith(tracks), isError: false, isFetching: false, isPlaceholderData: false, fetchStatus: 'idle' };
    rerender(<NamePlaylistPrompt mode="create" name="Album" albumId="alb-1" />);
    await flush();

    expect(harness.playlists.create).toHaveBeenCalledWith('Road Trip');
    expect(harness.playlists.add).toHaveBeenCalledWith(expect.objectContaining({ id: 'pl-1' }), tracks);
    expect(harness.close).toHaveBeenCalledTimes(1);
  });

  it('shows a failure alert and closes on Cancel when album loading pauses offline', () => {
    harness.albumQuery = { data: undefined, isError: false, isFetching: true, isPlaceholderData: false, fetchStatus: 'fetching' };
    const { rerender } = render(<NamePlaylistPrompt mode="create" name="Album" albumId="alb-1" />);

    pressPrompt('Create', 'Offline Album');
    harness.albumQuery = { data: undefined, isError: false, isFetching: false, isPlaceholderData: false, fetchStatus: 'paused' };
    rerender(<NamePlaylistPrompt mode="create" name="Album" albumId="alb-1" />);

    expect(harness.alerts).toHaveLength(1);
    expect(harness.alerts[0]?.title).toBe('Couldn’t Load the Album’s Songs');
    pressAlert('Cancel');
    expect(harness.close).toHaveBeenCalledTimes(1);
  });

  it('does not hang indefinitely when a detailPending album tracklist stalls', () => {
    vi.useFakeTimers();
    harness.albumQuery = { data: albumWith([], true), isError: false, isFetching: false, isPlaceholderData: false, fetchStatus: 'idle' };
    render(<NamePlaylistPrompt mode="create" name="Pending Album" albumId="alb-1" />);

    pressPrompt('Create', 'Pending Album');
    expect(harness.alerts).toHaveLength(0);

    act(() => { vi.advanceTimersByTime(SONG_LOAD_TIMEOUT_MS); });
    expect(harness.alerts).toHaveLength(1);
    expect(harness.alerts[0]?.title).toBe('Couldn’t Load the Album’s Songs');

    pressAlert('Cancel');
    expect(harness.close).toHaveBeenCalledTimes(1);
  });

  it('waits for an unhydrated trackId instead of silently creating an empty playlist', async () => {
    harness.track = undefined;
    const { rerender } = render(<NamePlaylistPrompt mode="create" name="One Song" trackId="t1" albumId="alb-1" />);

    pressPrompt('Create', 'One Song');
    await flush();
    expect(harness.playlists.create).not.toHaveBeenCalled();

    const loaded = song('t1');
    harness.track = loaded;
    rerender(<NamePlaylistPrompt mode="create" name="One Song" trackId="t1" albumId="alb-1" />);
    await flush();

    expect(harness.playlists.create).toHaveBeenCalledWith('One Song');
    expect(harness.playlists.add).toHaveBeenCalledWith(expect.objectContaining({ id: 'pl-1' }), [loaded]);
    expect(harness.close).toHaveBeenCalledTimes(1);
  });

  it('shows a failure alert and refreshes the track store when an unhydrated trackId is offline', () => {
    harness.offline = true;
    harness.track = undefined;
    render(<NamePlaylistPrompt mode="create" name="One Song" trackId="t1" albumId="alb-1" />);

    pressPrompt('Create', 'One Song');
    expect(harness.playlists.create).not.toHaveBeenCalled();
    expect(harness.alerts).toHaveLength(1);
    expect(harness.alerts[0]?.title).toBe('Couldn’t Load the Song');

    pressAlert('Try Again');
    expect(harness.trackRefresh).toHaveBeenCalledWith('t1', 'alb-1');
    expect(harness.prompts).toHaveLength(2);
    expect(harness.prompts[1]?.value).toBe('One Song');

    pressPrompt('Cancel');
    expect(harness.close).toHaveBeenCalledTimes(1);
  });

  it('shows a failure alert if an unhydrated trackId times out while online', () => {
    vi.useFakeTimers();
    harness.track = undefined;
    render(<NamePlaylistPrompt mode="create" name="Missing Song" trackId="t-missing" />);

    pressPrompt('Create', 'Missing Song');
    expect(harness.playlists.create).not.toHaveBeenCalled();

    act(() => { vi.advanceTimersByTime(SONG_LOAD_TIMEOUT_MS); });
    expect(harness.alerts).toHaveLength(1);
    expect(harness.alerts[0]?.title).toBe('Couldn’t Load the Song');

    pressAlert('Cancel');
    expect(harness.close).toHaveBeenCalledTimes(1);
  });

  it('renames a playlist and handles rename failure with Cancel and Try Again', async () => {
    harness.playlists.rename.mockRejectedValueOnce(new Error('offline'));
    render(<NamePlaylistPrompt mode="rename" id="pl-9" name="Old Name" />);
    expect(harness.prompts[0]?.title).toBe('Rename Playlist');

    pressPrompt('Save', 'New Name');
    await flush();
    expect(harness.playlists.rename).toHaveBeenCalledWith('pl-9', 'New Name');
    expect(harness.alerts).toHaveLength(1);
    expect(harness.alerts[0]?.title).toBe('Couldn’t Rename the Playlist');

    pressAlert('Try Again');
    expect(harness.prompts).toHaveLength(2);
    expect(harness.prompts[1]?.value).toBe('New Name');

    pressPrompt('Save', 'New Name');
    await flush();
    expect(harness.playlists.rename).toHaveBeenCalledTimes(2);
    expect(harness.close).toHaveBeenCalledTimes(1);
  });
});
