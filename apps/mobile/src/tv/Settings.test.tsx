// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExternalKind } from '@squirmy/client-core';
import type { MenuAction } from './Menu';

const mocks = vi.hoisted(() => ({
  kind: undefined as ExternalKind | undefined,
  disconnect: vi.fn(),
  switchProfile: vi.fn(),
  profiles: vi.fn((): unknown[] => []),
  menus: new Map<string, { actions: MenuAction[]; onAction: (id: string) => void }>(),
}));

vi.mock('react-native', () => {
  const host = (tag: string) => ({ children }: { children?: ReactNode }) => createElement(tag, null, children);
  return {
    ActivityIndicator: host('div'),
    Alert: { alert: vi.fn() },
    Platform: { OS: 'ios', isTV: true },
    ScrollView: host('div'),
    StyleSheet: { create: <T,>(styles: T) => styles },
    Text: host('span'),
    View: host('div'),
  };
});

vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn() }));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
vi.mock('expo-linking', () => ({ createURL: () => 'squirmy://settings' }));
vi.mock('../dialog', () => ({ showAlert: vi.fn() }));
vi.mock('../inlineFeedback', () => ({ announce: vi.fn() }));
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '1.0.0' }, platform: { ios: { buildNumber: '1' } } } }));
vi.mock('expo-router', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({ choice: 'equalizer' }),
}));
vi.mock('../BrandMark', () => ({ BrandMark: () => null }));
vi.mock('../ui', () => ({ Icon: () => null }));
vi.mock('./Sidebar', () => ({ TabRoot: ({ children }: { children?: ReactNode }) => createElement('div', null, children) }));
vi.mock('./Page', () => ({
  Backdrop: () => null,
  PageState: () => null,
  QueryPageState: () => null,
}));
vi.mock('./Focusable', () => ({
  Focusable: ({ children, onFocusChange, accessibilityState, accessibilityLabel, onPress }: {
    children: (state: { focused: boolean; pressed: boolean }) => ReactNode;
    onFocusChange: (focused: boolean) => void;
    accessibilityState: { selected?: boolean; disabled?: boolean };
    accessibilityLabel: string;
    onPress?: () => void;
  }) => createElement('button', {
    'aria-label': accessibilityLabel,
    'aria-pressed': accessibilityState.selected,
    'aria-disabled': accessibilityState.disabled,
    onFocus: () => onFocusChange(true),
    onClick: onPress,
  }, children({ focused: false, pressed: false })),
}));
vi.mock('./Menu', () => ({
  Menu: ({ title, actions, onAction, children }: { title?: string; actions: MenuAction[]; onAction: (id: string) => void; children?: ReactNode }) => {
    if (title) mocks.menus.set(title, { actions, onAction });
    return createElement('div', null, children);
  },
}));
vi.mock('../account/AccountProvider', () => ({
  unsavedSignIn: '',
  useAccount: () => ({
    state: {
      status: 'signedIn',
      server: {
        name: 'Home', url: 'https://music.example', version: 'dev+ad5cf83af',
        external: mocks.kind ? { kind: mocks.kind, libraryId: '2', libraries: [{ id: '2', name: 'Records' }] } : undefined,
      },
      user: { id: 'u1', username: 'alex', displayName: 'Alex', role: 'admin' },
    },
    unsaved: false,
    signOut: vi.fn(),
    addAccount: vi.fn(),
    switchTo: vi.fn(),
  }),
}));
vi.mock('./Auth', () => ({ switchProfile: mocks.switchProfile }));
vi.mock('../account/storageUsage', () => ({ useAccountStorage: mocks.profiles }));
vi.mock('../streamingCache/settings', () => ({
  cacheNote: '',
  limitOptions: [{ value: 1024, label: '1 GB' }],
  useStorageSection: () => ({ limitBytes: 1024, used: '0 B', empty: true, clear: vi.fn(), setLimit: vi.fn() }),
}));
vi.mock('../data/queries', () => ({
  useUserSettings: () => ({ data: undefined }),
  useUpdateSettings: () => ({ isPending: false, mutate: vi.fn() }),
}));
vi.mock('../playback', () => ({
  useNormalizationBoosts: () => true,
  useEqualizerAvailable: () => false,
  useCrossfadeAvailable: () => false,
}));
vi.mock('../player/engine/output', () => ({
  useEqualizerSetting: () => [{ preset: 'off', profileId: 'deleted' }, vi.fn()] as const,
  useCrossfadeSetting: () => [0, vi.fn()] as const,
  useSmartTransitionsSetting: () => [false, vi.fn()] as const,
}));
vi.mock('../../modules/audio-engine', () => ({ nativeVisualizer: () => true }));
vi.mock('../player/visualizerSettings', () => ({ setVisualizerSettings: vi.fn(), useVisualizerSettings: () => ({ backdrop: false }) }));
vi.mock('./idleReturn', () => ({
  idleReturnLabel: 'Return to Now Playing',
  idleReturnNote: '',
  idleReturnOptions: [{ value: 0, label: 'Off' }],
  useIdleReturnSetting: () => [0, vi.fn()] as const,
}));
vi.mock('../account/settings', async () => {
  const actual = await vi.importActual<typeof import('../account/settings')>('../account/settings');
  return {
    ...actual,
    useSettingsScreen: () => ({
      isAdmin: true,
      settings: { normalization: 'off' },
      explicitRestricted: true,
      settingsFailure: null,
      scrobblingLoaded: true,
      scrobblingFailure: null,
      errors: {},
      listenBrainz: {
        target: 'listenbrainz',
        available: true,
        connected: true,
        enabled: true,
        needsAttention: true,
        username: 'alex',
        pendingCount: 0,
      },
      lastFm: undefined,
      scrobbleEnabled: () => true,
      setScrobbling: vi.fn(),
      disconnect: mocks.disconnect,
    }),
  };
});

import { TvSettingsChoiceScreen, TvSettingsScreen } from './Settings';

describe('TV Settings', () => {
  afterEach(() => {
    cleanup();
    mocks.kind = undefined;
    mocks.menus.clear();
    mocks.disconnect.mockClear();
    mocks.switchProfile.mockClear();
    mocks.profiles.mockReset();
  });

  it.each([
    ['subsonic', 'OpenSubsonic', true], ['jellyfin', 'Jellyfin', false],
    ['plex', 'Plex', true], ['emby', 'Emby', false],
  ] as const)('shows the selected %s library and only supported settings', (kind, name, ratings) => {
    mocks.kind = kind;
    const view = render(createElement(TvSettingsScreen));
    expect(view.getByText(`Home · ${name} · Records`)).toBeDefined();
    expect(Boolean(view.queryByText('Show Star Ratings'))).toBe(ratings);
    for (const label of ['Include Server Music', 'Allow Explicit Content', 'Privacy', 'Scrobbling', 'Dolby Atmos']) {
      expect(view.queryByText(label)).toBeNull();
    }
    fireEvent.focus(view.getByRole('button', { name: /Streaming Quality/ }));
    expect(view.getByText(/this profile on Apple TV/)).toBeDefined();
    expect(view.getByText('Add Profile')).toBeDefined();
  });

  it('only mentions other profiles on Sign Out when there are any', () => {
    const view = render(createElement(TvSettingsScreen));
    fireEvent.focus(view.getByRole('button', { name: 'Sign Out' }));
    expect(view.getByText('Sign out of Home on this Apple TV.')).toBeDefined();
    const account = { key: 'b', signedIn: false, server: { name: 'Home', url: 'https://music.example' }, user: { username: 'sam' } };
    mocks.profiles.mockReturnValue([{ account, title: 'Sam', cacheLine: 'None' }]);
    view.rerender(createElement(TvSettingsScreen));
    fireEvent.focus(view.getByRole('button', { name: 'Sign Out' }));
    expect(view.getByText('Sign out of Home on this Apple TV. The other profiles stay.')).toBeDefined();
    fireEvent.click(view.getByRole('button', { name: 'Sam, Signed Out' }));
    expect(mocks.switchProfile).toHaveBeenCalledWith(account, expect.any(Function));
  });

  it('offers Disconnect in the context menu even when a connected service needs attention', () => {
    const view = render(createElement(TvSettingsScreen));
    fireEvent.focus(view.getByRole('button', { name: 'ListenBrainz, Connect Again' }));
    expect(view.getAllByText(/Connect ListenBrainz or Last.fm/)).toHaveLength(1);
    const menu = mocks.menus.get('ListenBrainz');
    expect(menu).toBeDefined();
    expect(menu?.actions.map(action => action.id)).toEqual(['disconnect']);

    menu?.onAction('disconnect');
    expect(mocks.disconnect).toHaveBeenCalledWith('listenbrainz');
  });

  it('shows a development build and keeps unavailable settings reachable for their notes', () => {
    const view = render(createElement(TvSettingsScreen));
    expect(view.getByText('Development build')).toBeDefined();
    const cache = view.getByRole('button', { name: 'Clear Streaming Cache' });
    expect(cache.getAttribute('aria-disabled')).toBe('true');
    fireEvent.focus(cache);
    expect(view.getByText('This profile has no cached songs.')).toBeDefined();
    const explicit = view.getByRole('button', { name: 'Allow Explicit Content, Off' });
    expect(explicit.getAttribute('aria-disabled')).toBe('true');
    fireEvent.focus(explicit);
    expect(view.getByText(/An admin turned explicit content off/)).toBeDefined();
  });

  it('checks the fallback preset after the selected equalizer profile is deleted', () => {
    const view = render(createElement(TvSettingsChoiceScreen));
    expect(view.getByRole('button', { name: 'Off' }).getAttribute('aria-pressed')).toBe('true');
  });
});
