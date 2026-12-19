// @vitest-environment jsdom
import type { PlaylistSummary, SignalPath, TrackSummary } from '@squirmy/contracts';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { act, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type AlertButton = { text?: string; style?: string; onPress?: () => void };

const harness = vi.hoisted(() => ({
  os: 'ios' as 'ios' | 'android',
  systemVolumeSlider: null as null | (() => ReactNode),
  closeSheet: vi.fn(),
  replace: vi.fn(),
  showAlert: vi.fn((title: string, message: string | undefined, buttons: AlertButton[]) => {
    harness.alerts.push({ title, message, buttons });
  }),
  alerts: [] as { title: string; message: string | undefined; buttons: AlertButton[] }[],
  playback: {
    track: undefined as TrackSummary | undefined,
    signal: null as SignalPath | null,
    output: { id: 'phone', name: 'This phone', subtitle: 'This device', icon: 'iphone', active: true, canPlay: true, isThisDevice: true, reconnecting: null },
    volume: 0.7,
    session: { activeDeviceId: 'phone' as string | null, playing: false },
    queue: { manual: [], queue: [], history: [], playedInCycle: [], autoplayQueue: [] },
    current: null as { id: string; trackId: string; albumId: string | null; state: 'ready' | 'preparing' | 'failed'; durationMs: number } | null,
    devices: [] as unknown[],
    allDevices: [] as unknown[],
    thisDeviceId: 'phone',
    detached: false,
    canDetach: true,
    jam: undefined,
    canJam: false,
    actions: {
      jam: vi.fn(),
      setVolume: vi.fn(),
      attach: vi.fn(async () => ({ ok: true as const })),
      detach: vi.fn(async () => ({ ok: true as const })),
      transfer: vi.fn(),
    },
  },
  trackFile: undefined as SignalPath['source'] | undefined,
  external: undefined as 'subsonic' | 'jellyfin' | undefined,
  sonic: vi.fn(() => ({ data: undefined })),
  versions: vi.fn(() => ({ data: undefined })),
  offline: false,
  playlistsList: [] as PlaylistSummary[],
  playlistActions: {
    has: vi.fn(),
    repeated: vi.fn(),
    add: vi.fn(),
  },
  song: undefined as TrackSummary | undefined,
  renderedSliders: [] as { label: string; value: number }[],
  renderedFacts: [] as { title: string; rows: readonly { label: string; value: string }[] }[],
  renderedNotes: [] as string[],
}));

vi.mock('react-native', () => ({
  Platform: {
    get OS() { return harness.os; },
    isTV: false,
  },
}));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn(() => Promise.resolve()) }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn(), replace: harness.replace, back: vi.fn() }) }));
vi.mock('./account/AccountProvider', () => ({
  useAccount: () => ({ state: {
    status: 'signedIn', user: { id: 'u1', username: 'user' },
    server: { external: harness.external && { kind: harness.external, canDownload: true } },
  } }),
}));
vi.mock('./closeSheet', () => ({ closeSheet: harness.closeSheet }));
vi.mock('./data/library', () => ({
  usePlaylistActions: () => harness.playlistActions,
  useTrack: () => harness.song,
}));
vi.mock('./data/realtime', () => ({ useRealtime: () => ({ offline: harness.offline }) }));
vi.mock('./downloads/DownloadsProvider', () => ({ useCanPlay: () => true, useViewer: () => null }));
vi.mock('./downloads/model', () => ({ unavailableReason: () => '' }));
vi.mock('./data/albums', () => ({ awaitsTrackList: () => false }));
vi.mock('./data/queries', () => ({
  useAlbum: () => ({ query: { data: undefined } }),
  useAllPlaylists: () => ({ items: harness.playlistsList }),
  useTrackFile: (_trackId: unknown, _albumId: unknown, options?: { enabled?: boolean }) => ({
    data: options?.enabled === false ? undefined : harness.trackFile,
  }),
  useTrackSonic: harness.sonic,
  useTrackVersions: harness.versions,
}));
vi.mock('./library/shared', () => ({
  CollectionCover: () => null,
  matches: () => true,
}));
vi.mock('./library/trackActionList', () => ({ creditEntries: () => [] }));
vi.mock('./library/trackActions', () => ({
  trackActionKey: (action: { id: string }) => action.id,
  useRunTrackAction: () => vi.fn(),
  useTrackActionRunner: () => ({ open: vi.fn() }),
  useTrackActions: () => [],
}));
vi.mock('./playback', () => ({ usePlaybackState: () => harness.playback, usePlaybackActions: () => harness.playback.actions }));
vi.mock('./player/destination', () => ({ showRoutePickerAt: vi.fn() }));
vi.mock('./player/useAudioRoute', () => ({ useAudioRoute: () => null }));
vi.mock('./player/volume', () => ({ useVolumeSlider: (value: number, onChange: (v: number) => void) => [value, onChange] as const }));
vi.mock('../modules/now-playing', () => ({
  default: null,
  OutputSwitcher: null,
  get SystemVolumeSlider() { return harness.systemVolumeSlider; },
}));
vi.mock('./SheetUI', () => ({
  SheetFrame: ({ title, children }: { title: string; children?: ReactNode }) => <div data-sheet={title}>{children}</div>,
  SheetInfo: ({ title }: { title?: string }) => <div>{title}</div>,
  SheetLoading: () => <div data-loading="true" />,
  SheetRows: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SheetRow: ({ title, onPress }: { title: string; onPress?: () => void }) => <button type="button" onClick={onPress}>{title}</button>,
  SheetAction: ({ title, disabled, onPress }: { title: string; disabled?: boolean; onPress?: () => void }) => (
    <button type="button" disabled={disabled} onClick={onPress}>{title}</button>
  ),
  SheetFacts: (props: { title: string; rows: readonly { label: string; value: string }[] }) => {
    harness.renderedFacts.push(props);
    return <div data-facts={props.title} />;
  },
  SheetField: () => null,
  SheetNote: ({ children }: { children?: ReactNode }) => {
    harness.renderedNotes.push(String(children ?? ''));
    return <div>{children}</div>;
  },
  SheetScroll: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  SheetSlider: ({ label, value }: { label: string; value: number }) => {
    harness.renderedSliders.push({ label, value });
    return <div data-slider={label} />;
  },
  SheetSystemVolume: ({ label }: { label: string }) => <div data-system-volume={label} />,
  TrackSummary: () => null,
}));
vi.mock('./inlineFeedback', () => ({ announce: vi.fn() }));
vi.mock('./library/useVersionPick', () => ({ useVersionPick: () => vi.fn() }));
vi.mock('./theme', () => ({ radii: { rowCover: 4 }, useColors: () => ({ accent: '#f00', text: '#fff' }) }));
vi.mock('./thisDevice', () => ({ deviceNoun: () => 'phone' }));
vi.mock('./dialog', () => ({ showAlert: harness.showAlert }));

const sampleTrack: TrackSummary = {
  id: 'track-1',
  mbid: null,
  title: 'Midnight Rain',
  artistCredit: 'Artist',
  artists: [],
  durationMs: 180_000,
  album: { id: 'album-1', title: 'Midnights', artwork: null },
  disc: 1,
  position: 1,
  availability: 'server',
  liked: false,
  explicit: null,
  hasLyrics: false,
  inLibrary: false,
  rating: null,
  blocked: false,
};

const samplePlaylist = (id: string, name: string): PlaylistSummary => ({
  id,
  name,
  description: null,
  ownerId: 'u1',
  ownerName: 'user',
  isPublic: false,
  trackCount: 3,
  durationMs: 500_000,
  artworks: [],
  updatedAt: '2026-01-01T00:00:00Z',
  collaboratorRole: null,
});

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); });
};

beforeEach(() => {
  vi.resetModules();
  harness.os = 'ios';
  harness.systemVolumeSlider = null;
  harness.closeSheet.mockReset();
  harness.showAlert.mockClear();
  harness.alerts.length = 0;
  harness.renderedSliders.length = 0;
  harness.renderedFacts.length = 0;
  harness.renderedNotes.length = 0;
  harness.offline = false;
  harness.trackFile = undefined;
  harness.external = undefined;
  harness.sonic.mockClear();
  harness.versions.mockClear();
  harness.song = sampleTrack;
  harness.playlistsList = [samplePlaylist('pl-1', 'Favorites'), samplePlaylist('pl-2', 'Road Trip')];
  harness.playlistActions.has.mockReset().mockReturnValue(false);
  harness.playlistActions.repeated.mockReset().mockResolvedValue([]);
  harness.playlistActions.add.mockReset().mockResolvedValue({ skipped: false });
  harness.playback.detached = false;
  harness.playback.canJam = false;
  harness.playback.actions.jam.mockReset().mockResolvedValue({ ok: true });
  harness.replace.mockReset();
  harness.playback.signal = null;
  harness.playback.track = sampleTrack;
  harness.playback.session = { activeDeviceId: 'phone', playing: false };
  harness.playback.current = { id: 'e1', trackId: 'track-1', albumId: 'album-1', state: 'ready', durationMs: 180_000 };
});

afterEach(() => {
  cleanup();
});

describe('SessionSheets', () => {
  it('opens the guest code after a single tap on Listen together, keeping failures in the device sheet', async () => {
    harness.os = 'android';
    harness.playback.canJam = true;
    harness.playback.actions.jam.mockResolvedValueOnce({ ok: false, error: 'offline' });
    const { DeviceSheet } = await import('./SessionSheets');
    const view = render(<DeviceSheet />);
    fireEvent.click(view.getByText('Listen together'));
    await flush();
    expect(harness.playback.actions.jam).toHaveBeenCalledWith({ action: 'start' });
    expect(view.getByText('Can’t do that while offline.')).toBeTruthy();
    expect(harness.replace).not.toHaveBeenCalled();
    fireEvent.click(view.getByText('Listen together'));
    await flush();
    expect(harness.replace).toHaveBeenCalledWith({ pathname: '/listen-together', params: { from: 'devices' } });
  });

  it('renders a SheetSlider volume fallback on Android while detached', async () => {
    harness.os = 'android';
    harness.systemVolumeSlider = null;
    harness.playback.detached = true;
    harness.playback.canJam = true;
    const { DeviceSheet } = await import('./SessionSheets');
    const view = render(<DeviceSheet />);
    expect(view.queryByText('Listen together')).toBeNull();
    expect(harness.renderedSliders).toEqual([{ label: 'Volume on this phone', value: 0.7 }]);
  });

  it('shows fallback File details and paused note in TrackInfoSheet when signal is absent', async () => {
    harness.trackFile = {
      codec: 'flac', lossless: true, bitrate: 950_000, sampleRate: 44_100, bitDepth: 16, channels: 2, bytes: 25_000_000, versionId: null,
    };
    const { TrackInfoSheet } = await import('./SessionSheets');
    render(<TrackInfoSheet />);
    expect(harness.renderedFacts.map(section => section.title)).toEqual(['Playing on', 'File']);
    expect(harness.renderedNotes).toContain('Playback details appear once the song plays.');
    expect(harness.versions).toHaveBeenCalled();
  });

  it.each(['subsonic', 'jellyfin'] as const)('queries supported analysis and skips version lookups on %s', async kind => {
    harness.external = kind;
    const { TrackInfoSheet } = await import('./SessionSheets');
    render(<TrackInfoSheet />);
    expect(harness.sonic).toHaveBeenCalledWith(kind === 'subsonic' ? sampleTrack.id : undefined);
    expect(harness.versions).not.toHaveBeenCalled();
  });

  it('separates New Playlist from the rows with cover art on iOS', async () => {
    const { AddToPlaylistSheet } = await import('./SessionSheets');
    const view = render(<AddToPlaylistSheet trackId="track-1" />);
    const playlists = view.getByText('Favorites').parentElement;
    expect(view.getByText('Road Trip').parentElement).toBe(playlists);
    expect(view.getByText('New Playlist').parentElement).not.toBe(playlists);
  });

  it('prompts Add Anyway when server skips a duplicate on iOS and keeps sheet open on Don’t Add', async () => {
    harness.os = 'ios';
    harness.playlistActions.add.mockResolvedValueOnce({ skipped: true }).mockResolvedValueOnce({ skipped: false });
    const { AddToPlaylistSheet } = await import('./SessionSheets');
    const view = render(<AddToPlaylistSheet trackId="track-1" albumId="album-1" />);

    fireEvent.click(view.getByText('Favorites'));
    fireEvent.click(view.getByText('Add'));
    await flush();

    // Server reported `{ skipped: true }`: sheet must prompt "Add Anyway?" rather than closing silently.
    expect(harness.alerts).toHaveLength(1);
    expect(harness.closeSheet).not.toHaveBeenCalled();

    // Tapping "Don't Add" must keep the sheet open without calling closeSheet.
    harness.alerts[0]!.buttons.find(b => b.text === 'Don’t Add')!.onPress!();
    await flush();
    expect(harness.closeSheet).not.toHaveBeenCalled();
    expect(harness.playlistActions.add).toHaveBeenCalledTimes(1);

    // Selecting again and tapping "Add Anyway" on server skip actually adds and closes the sheet.
    harness.alerts.length = 0;
    harness.playlistActions.add.mockReset().mockResolvedValueOnce({ skipped: true }).mockResolvedValueOnce({ skipped: false });
    fireEvent.click(view.getByText('Favorites'));
    fireEvent.click(view.getByText('Add'));
    await flush();
    expect(harness.alerts).toHaveLength(1);
    harness.alerts[0]!.buttons.find(b => b.text === 'Add Anyway')!.onPress!();
    await flush();
    expect(harness.playlistActions.add).toHaveBeenLastCalledWith(harness.playlistsList[0], [sampleTrack], { anyway: true });
    expect(harness.closeSheet).toHaveBeenCalledTimes(1);
  });

  it('does not close the iOS AddToPlaylistSheet when Don’t Add is chosen on a known duplicate', async () => {
    harness.os = 'ios';
    harness.playlistActions.has.mockReturnValue(true);
    const { AddToPlaylistSheet } = await import('./SessionSheets');
    const view = render(<AddToPlaylistSheet trackId="track-1" albumId="album-1" />);

    fireEvent.click(view.getByText('Favorites'));
    fireEvent.click(view.getByText('Add'));
    await flush();

    expect(harness.alerts).toHaveLength(1);
    harness.alerts[0]!.buttons.find(b => b.text === 'Don’t Add')!.onPress!();
    await flush();
    expect(harness.playlistActions.add).not.toHaveBeenCalled();
    expect(harness.closeSheet).not.toHaveBeenCalled();
  });

  it('recovers instead of locking up when playlists.repeated rejects on iOS', async () => {
    harness.os = 'ios';
    harness.playlistActions.has.mockReturnValue(undefined);
    harness.playlistActions.repeated.mockRejectedValueOnce(new Error('network error')).mockResolvedValueOnce([]);
    harness.playlistActions.add.mockResolvedValueOnce({ skipped: false });
    const { AddToPlaylistSheet } = await import('./SessionSheets');
    const view = render(<AddToPlaylistSheet trackId="track-1" albumId="album-1" />);

    fireEvent.click(view.getByText('Favorites'));
    fireEvent.click(view.getByText('Add'));
    await flush();

    // First attempt failed during duplicate check; confirm button must be re-enabled for retry.
    const addButton = view.getByText('Add') as HTMLButtonElement;
    expect(addButton.disabled).toBe(false);
    expect(harness.closeSheet).not.toHaveBeenCalled();

    fireEvent.click(addButton);
    await flush();
    expect(harness.playlistActions.add).toHaveBeenCalledTimes(1);
    expect(harness.closeSheet).toHaveBeenCalledTimes(1);
  });
});
