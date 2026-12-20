// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VisualizerModeId } from '@squirmy/visualizers';
import type { MenuAction } from './Menu';

const mocks = vi.hoisted(() => ({
  disconnect: vi.fn(),
  push: vi.fn(),
  back: vi.fn(),
  choiceParam: undefined as string | undefined,
  menus: new Map<string, { actions: MenuAction[]; onAction: (id: string) => void }>(),
  visualizer: {
    mode: 'liquid-aura' as VisualizerModeId,
    ambientBackdrop: false,
    landscapeVisualizer: true,
    showLyrics: true,
  },
  setVisualizerMode: vi.fn(),
  setAmbientBackdrop: vi.fn(),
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
  useRouter: () => ({ push: mocks.push, back: mocks.back, canGoBack: () => true }),
  useLocalSearchParams: () => ({ choice: mocks.choiceParam }),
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
  Focusable: ({
    accessibilityLabel,
    onPress,
    onFocusChange,
    children,
  }: {
    accessibilityLabel?: string;
    onPress?: () => void;
    onFocusChange?: (focused: boolean) => void;
    children?: ReactNode | ((state: { focused: boolean; pressed: boolean }) => ReactNode);
  }) =>
    createElement(
      'button',
      {
        'aria-label': accessibilityLabel,
        onClick: onPress,
        onFocus: () => onFocusChange?.(true),
        onBlur: () => onFocusChange?.(false),
      },
      typeof children === 'function' ? children({ focused: false, pressed: false }) : children,
    ),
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
vi.mock('../player/visualizerSettings', () => ({
  useVisualizerSettings: () => mocks.visualizer,
  setVisualizerMode: (mode: VisualizerModeId) => mocks.setVisualizerMode(mode),
  setAmbientBackdrop: (enabled: boolean) => mocks.setAmbientBackdrop(enabled),
}));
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

import { TvSettingsChoiceScreen, TvSettingsScreen } from './Settings';

describe('TV Settings', () => {
  afterEach(() => {
    cleanup();
    mocks.menus.clear();
    mocks.disconnect.mockClear();
    mocks.push.mockClear();
    mocks.back.mockClear();
    mocks.setVisualizerMode.mockClear();
    mocks.setAmbientBackdrop.mockClear();
    mocks.choiceParam = undefined;
    mocks.visualizer.mode = 'liquid-aura';
    mocks.visualizer.ambientBackdrop = false;
  });

  it('offers Disconnect in the context menu even when a connected service needs attention', () => {
    render(createElement(TvSettingsScreen));
    const menu = mocks.menus.get('ListenBrainz');
    expect(menu).toBeDefined();
    expect(menu?.actions.map(action => action.id)).toEqual(['disconnect']);

    menu?.onAction('disconnect');
    expect(mocks.disconnect).toHaveBeenCalledWith('listenbrainz');
  });

  it('exposes Visualizer Mode and Liquid Aura Backdrop under Now Playing', () => {
    const screen = render(createElement(TvSettingsScreen));

    const modeRow = screen.getByRole('button', { name: 'Visualizer Mode, Liquid Aura' });
    fireEvent.focus(modeRow);
    expect(screen.container.textContent).toContain('Domain-warped fluid silk');
    fireEvent.click(modeRow);
    expect(mocks.push).toHaveBeenCalledWith('/settings/visualizer');

    const backdropRow = screen.getByRole('button', { name: 'Liquid Aura Backdrop, Off' });
    fireEvent.focus(backdropRow);
    expect(screen.container.textContent).toContain('Replace the turning cover colors behind Now Playing with live GPU fluid silk.');
    fireEvent.click(backdropRow);
    expect(mocks.setAmbientBackdrop).toHaveBeenCalledWith(true);
  });

  it('lists all six visualizer modes with live descriptions on the choice screen', () => {
    mocks.choiceParam = 'visualizer';
    const screen = render(createElement(TvSettingsChoiceScreen));

    const warpRow = screen.getByRole('button', { name: 'Feedback Warp' });
    fireEvent.focus(warpRow);
    expect(screen.container.textContent).toContain('Ping-pong advection trails');

    const scopeRow = screen.getByRole('button', { name: 'Studio Scope' });
    fireEvent.focus(scopeRow);
    expect(screen.container.textContent).toContain('Phosphor CRT stereo vectorscope');

    expect(screen.getByRole('button', { name: 'Liquid Aura' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Sonic Ridge' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Harmonic Cymatics' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Cover Stage' })).toBeDefined();

    fireEvent.click(scopeRow);
    expect(mocks.setVisualizerMode).toHaveBeenCalledWith('studio-scope');
    expect(mocks.back).toHaveBeenCalledTimes(1);
  });
});
