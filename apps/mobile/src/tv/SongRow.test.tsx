// @vitest-environment jsdom
import type { TrackSummary } from '@squirmy/contracts';
import { cleanup, fireEvent, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { MenuAction } from './Menu';
import { OwnPlaylistsProvider } from './menus';
import { SongRow } from './SongRow';

type MenuProps = {
  title: string;
  actions: MenuAction[];
  onAction: (event: { nativeEvent: { id: string } }) => void;
  children: ReactNode;
};

const fake = vi.hoisted(() => ({
  menus: new Map<string, MenuProps>(),
  playlists: [] as { id: string; ownerId: string; name: string }[],
  add: vi.fn(async () => ({ added: 1, skipped: 0 })),
}));

vi.mock('../../modules/tv-menu', () => ({
  nativeTVMenu: () => (props: MenuProps) => {
    fake.menus.set(props.title, props);
    return props.children;
  },
}));
vi.mock('react-native', () => ({
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock('./Focusable', () => ({
  focusClock: { previous: 0 },
  Focusable: ({ onFocusChange, accessibilityLabel }: { onFocusChange: (focused: boolean) => void; accessibilityLabel: string }) =>
    <button onFocus={() => onFocusChange(true)} onBlur={() => onFocusChange(false)}>{accessibilityLabel}</button>,
}));
vi.mock('./Artwork', () => ({}));
vi.mock('./ExplicitMark', () => ({}));
vi.mock('./NowIndicator', () => ({}));
vi.mock('../ui', () => ({}));
vi.mock('expo-router', () => ({ useRouter: () => ({}), useNavigationContainerRef: () => ({}) }));
vi.mock('../account/AccountProvider', () => ({ useAccount: () => ({ state: { status: 'signedIn', user: { id: 'me' } } }) }));
vi.mock('../data/cache', () => ({ cacheLifetime: () => () => true }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: false }) }));
vi.mock('../data/library', () => ({ usePlaylistActions: () => ({ add: fake.add, isCurrentSession: () => true }) }));
vi.mock('../data/queries', () => ({ useAllPlaylists: () => ({ items: fake.playlists }) }));
vi.mock('../downloads/DownloadsProvider', () => ({ useCanPlay: () => true, useViewer: () => null }));
vi.mock('../library/collectionActions', () => ({}));
vi.mock('../library/capabilities', () => ({}));
vi.mock('../library/useMixCommands', () => ({}));
vi.mock('../library/trackActions', () => ({
  useTrackActions: () => [{ id: 'playlist' }, { id: 'like', title: 'Save to library' }],
  trackActionKey: (action: MenuAction) => action.id,
}));
vi.mock('../playback', () => ({ usePlaybackActions: () => ({}), useTrackLoading: () => 'none', useCurrentTrackState: () => null }));
vi.mock('../player/usePlaybackStatus', () => ({ playbackStatus: { report: vi.fn() } }));

afterEach(() => {
  cleanup();
  fake.menus.clear();
  fake.add.mockClear();
});

const first = { id: 'a', title: 'First' } as TrackSummary;
const second = { id: 'b', title: 'Second' } as TrackSummary;
const playlist = { id: 'p', ownerId: 'me', name: 'Night' };
const choices = (title: string) => fake.menus.get(title)!.actions.find(item => item.id === 'playlist')!.children!.filter(item => !item.disabled);

it('only sends playlist choices to the focused song and updates just that menu when playlists change', () => {
  fake.playlists = [playlist];
  const onFocus = vi.fn();
  const rows = <><SongRow track={first} onPress={vi.fn()} onFocus={onFocus} /><SongRow track={second} onPress={vi.fn()} /></>;
  const view = render(<OwnPlaylistsProvider>{rows}</OwnPlaylistsProvider>);
  const a = view.getByText(first.title);
  const b = view.getByText(second.title);
  fireEvent.focus(a);
  expect(onFocus).toHaveBeenCalledOnce();
  expect(choices(first.title)).toMatchObject([{ title: 'Night' }]);
  expect(choices(second.title)).toHaveLength(0);
  const inactive = fake.menus.get(second.title);
  fake.playlists = [playlist, { ...playlist, id: 'q', name: 'Morning' }];
  view.rerender(<OwnPlaylistsProvider>{rows}</OwnPlaylistsProvider>);
  expect(choices(first.title)).toHaveLength(2);
  expect(fake.menus.get(second.title)).toBe(inactive);
  fireEvent.blur(a);
  fireEvent.focus(b);
  expect(choices(first.title)).toHaveLength(0);
  expect(choices(second.title)).toHaveLength(2);
});

it('resolves a native menu selection against current playlists after the row blurs', () => {
  fake.playlists = [playlist, { ...playlist, id: 'q', name: 'Morning' }];
  const row = <SongRow track={first} onPress={vi.fn()} />;
  const view = render(<OwnPlaylistsProvider>{row}</OwnPlaylistsProvider>);
  const button = view.getByText(first.title);
  fireEvent.focus(button);
  const [chosen, removed] = choices(first.title);
  fireEvent.blur(button);
  const renamed = { ...playlist, name: 'Evening' };
  fake.playlists = [renamed];
  view.rerender(<OwnPlaylistsProvider>{row}</OwnPlaylistsProvider>);
  const menu = fake.menus.get(first.title)!;
  menu.onAction({ nativeEvent: { id: chosen!.id } });
  menu.onAction({ nativeEvent: { id: removed!.id } });
  expect(fake.add).toHaveBeenCalledExactlyOnceWith(renamed, [first]);
});
