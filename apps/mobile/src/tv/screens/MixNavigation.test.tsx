// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { Fragment, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { pageHref } from '../../library/links';
import { id, mix, track } from '../../library-store/testRows';
import { focusMemory } from '../Focusable';
import { SongsPage } from '../pages/Songs';
import { SearchScreen } from './Search';
import type { SearchRow } from './searchRows';

const preset = { ...mix('1', []), presetSlug: 'mood:acoustic-vibe' };
const artist = mix('2', [], { seed: { type: 'artist', id: id('a1') } });
const saved = mix('3', [track('1', '2')], { seed: artist.seed });
const mocks = vi.hoisted(() => ({
  push: vi.fn(), viewed: vi.fn(), useArtist: vi.fn(() => ({})), useMix: vi.fn(() => ({})),
  usePresetMix: vi.fn(() => ({})), useSimilarMix: vi.fn(() => ({})),
  focusEffect: vi.fn<(effect: () => () => void) => void>(),
  addListener: vi.fn((_event: string, _listener: (event: object) => void) => () => {}),
}));

vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles }, useWindowDimensions: () => ({ height: 1080 }),
  View: ({ children }: { children: ReactNode }) => children, Text: () => null,
  TVFocusGuideView: ({ children, autoFocus }: { children: ReactNode; autoFocus?: boolean }) =>
    autoFocus ? <div data-testid="guide">{children}</div> : children,
  FlatList: ({ data, renderItem, onFocus }: { data: SearchRow[]; renderItem: (props: { item: SearchRow }) => ReactNode; onFocus: () => void }) =>
    <div onFocus={onFocus}>{data.map(item => <Fragment key={item.key}>{renderItem({ item })}</Fragment>)}</div>,
}));
vi.mock('expo-router', () => ({
  useFocusEffect: mocks.focusEffect, useIsFocused: () => true,
  useNavigation: () => ({ addListener: mocks.addListener }), useRouter: () => ({ push: mocks.push }),
}));
vi.mock('expo-linear-gradient', () => ({}));
vi.mock('../../../modules/tv-search', () => ({ nativeTVSearch: () => null }));
vi.mock('../../data/library', () => ({ useLibraryActions: () => ({}), useLiked: vi.fn(), useLikeFailure: vi.fn() }));
vi.mock('../../data/queries', () => ({ ...mocks, useGenres: () => ({}), useGenreCovers: () => [] }));
vi.mock('../../data/realtime', () => ({ useRealtime: () => ({ offline: false }) }));
vi.mock('../../downloads/DownloadsProvider', () => ({}));
vi.mock('../../account/AccountProvider', () => ({ useAccount: () => ({ state: { status: 'signedIn', server: {} } }) }));
vi.mock('../../library/queued', () => ({}));
vi.mock('../../library/shared', async () => ({ ...await import('../../library/collections'), useCollectionDim: () => (item: unknown) => item }));
vi.mock('../../library/useMixCommands', () => ({ useMixCommands: () => ({}) }));
vi.mock('../../library/useSearchList', () => ({
  useSearchList: () => ({}),
  useRecentSearches: () => ({ list: [preset, artist, saved, mix('4', [])].map(mix => ({ type: 'mix', mix })), add: mocks.viewed }),
}));
vi.mock('../../playback', () => ({}));
vi.mock('../../ui', () => ({}));
vi.mock('../Artwork', () => ({}));
vi.mock('../Button', () => ({ Button: () => null }));
vi.mock('../Focusable', () => ({ focusMemory: { last: null } }));
vi.mock('../menus', () => ({ useCollectionMenu: () => vi.fn(), useOpenPage: vi.fn() }));
vi.mock('../OfflineMark', () => ({ OfflineMark: () => null }));
vi.mock('../Page', () => ({ Backdrop: () => null, QueryPageState: () => 'Loading' }));
vi.mock('../Sidebar', () => ({ TabRoot: ({ children }: { children: ReactNode }) => children, SidebarEdgeTrigger: () => null, SidebarPill: () => null }));
vi.mock('../pages/CollectionArt', () => ({}));
vi.mock('../pages/TrackListPage', () => ({}));
vi.mock('../routes', () => ({ useNavigate: () => ({ tab: 'search', open: (page: 'songs', id: string) => mocks.push(pageHref('search', page, id)) }) }));
vi.mock('./ResultCard', () => ({ ResultCard: ({ title, onPress }: { title: string; onPress: () => void }) => <button onClick={onPress}>{title}</button> }));
vi.mock('./useTabScroll', () => ({ useTabScroll: vi.fn() }));

afterEach(() => { cleanup(); focusMemory.last = null; vi.clearAllMocks(); });

it('restores the focused card after the return transition and cancels a pending restore on blur', () => {
  const screen = render(<SearchScreen />);
  const focus = mocks.focusEffect.mock.calls[0]![0];
  const blur = focus();
  const card = { requestTVFocus: vi.fn() };
  focusMemory.last = card;
  fireEvent.focus(screen.getByRole('button', { name: saved.name }));
  blur();
  focusMemory.last = null;
  const leave = focus();
  expect(card.requestTVFocus).not.toHaveBeenCalled();
  mocks.addListener.mock.calls.find(([event]) => event === 'transitionEnd')![1]({ data: { closing: false } });
  expect(card.requestTVFocus).toHaveBeenCalledOnce();
  expect(focusMemory.last).toBe(card);
  leave();
  const cancel = focus();
  cancel();
  mocks.addListener.mock.calls.at(-1)![1]({ data: { closing: false } });
  expect(card.requestTVFocus).toHaveBeenCalledOnce();
});

it('guides the remote to a lone search result while preserving column navigation in full rows', () => {
  const screen = render(<SearchScreen />);
  const buttons = screen.getAllByRole('button');
  expect(buttons.map(card => Boolean(card.closest('[data-testid="guide"]')))).toEqual([false, false, false, true]);
});

it.each([
  { kind: 'preset', summary: preset, hook: mocks.usePresetMix, key: preset.presetSlug },
  { kind: 'artist seed', summary: artist, hook: mocks.useSimilarMix, key: artist.seed },
  { kind: 'existing artist mix', summary: saved, hook: mocks.useMix, key: saved.id },
])('opens $kind from a TV Search card through the songs page', ({ summary, hook, key }) => {
  const screen = render(<SearchScreen />);
  fireEvent.click(screen.getByRole('button', { name: summary.name }));
  expect(mocks.viewed).toHaveBeenCalledWith({ type: 'mix', mix: summary });
  const [href] = mocks.push.mock.calls[0]!;
  expect(href.pathname).toBe('/(tabs)/(search)/songs/[id]');
  screen.rerender(<SongsPage id={href.params.id} />);
  expect(hook).toHaveBeenCalledWith(key);
  expect(mocks.useArtist).not.toHaveBeenCalled();
});

it('waits for the preset songs before offering actions on a preview', () => {
  mocks.usePresetMix.mockReturnValueOnce({ data: preset, isPlaceholderData: true });
  const screen = render(<SongsPage id={`preset~${preset.presetSlug}`} />);
  expect(mocks.usePresetMix).toHaveBeenCalledWith(preset.presetSlug);
  expect(screen.getByText('Loading')).toBeTruthy();
});
