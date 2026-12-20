// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MenuAction } from './Menu';

const mocks = vi.hoisted(() => ({
  disconnect: vi.fn(),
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
vi.mock('expo-linking', () => ({ createURL: () => 'squirmy://settings' }));
vi.mock('../dialog', () => ({ showAlert: vi.fn() }));
vi.mock('../inlineFeedback', () => ({ announce: vi.fn() }));
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '1.0.0' }, platform: { ios: { buildNumber: '1' } } } }));
vi.mock('expo-router', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({}),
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
  Focusable: ({ children }: { children?: ReactNode | ((state: { focused: boolean; pressed: boolean }) => ReactNode) }) =>
    createElement('div', null, typeof children === 'function' ? children({ focused: false, pressed: false }) : children),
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
      server: { name: 'Home', url: 'https://music.example', version: '1.0.0' },
      user: { id: 'u1', username: 'alex', displayName: 'Alex', role: 'admin' },
    },
    unsaved: false,
    signOut: vi.fn(),
    addAccount: vi.fn(),
    switchTo: vi.fn(),
  }),
}));
vi.mock('../account/storageUsage', () => ({ useAccountStorage: () => [] }));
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
  useEqualizerSetting: () => [{ preset: 'off' }, vi.fn()] as const,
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
      settings: undefined,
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

import { TvSettingsScreen } from './Settings';

describe('TV Settings scrobbling', () => {
  afterEach(() => {
    cleanup();
    mocks.menus.clear();
    mocks.disconnect.mockClear();
  });

  it('offers Disconnect in the context menu even when a connected service needs attention', () => {
    render(createElement(TvSettingsScreen));
    const menu = mocks.menus.get('ListenBrainz');
    expect(menu).toBeDefined();
    expect(menu?.actions.map(action => action.id)).toEqual(['disconnect']);

    menu?.onAction('disconnect');
    expect(mocks.disconnect).toHaveBeenCalledWith('listenbrainz');
  });
});
