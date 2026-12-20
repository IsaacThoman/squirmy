// @vitest-environment jsdom
import type { VisualizerModeId } from '@squirmy/visualizers';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MenuAction } from '../Menu';

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  buttons: new Map<string, {
    label?: string;
    icon?: string;
    selected?: boolean;
    onPress?: () => void;
    menu?: { actions: MenuAction[]; onAction: (id: string) => void };
  }>(),
}));

vi.mock('react-native', () => {
  const host = (tag: string) => ({ children }: { children?: ReactNode }) => createElement(tag, null, children);
  return {
    StyleSheet: { create: <T,>(styles: T) => styles },
    Text: host('span'),
    View: host('div'),
  };
});

vi.mock('expo-router', () => ({
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock('../../playback', () => ({
  usePlaybackSpeed: () => ({ available: false, rate: 1, setRate: vi.fn() }),
  useSleepTimer: () => ({ label: null, spoken: null, canSet: false, choices: [], timer: undefined }),
}));

vi.mock('../../ui', () => ({ Icon: () => null }));
vi.mock('../menus', () => ({ useTrackMenu: () => ({ actions: [], onAction: vi.fn() }) }));
vi.mock('../Button', () => ({
  SystemButton: ({
    label,
    icon,
    accessibilityLabel,
    selected,
    onPress,
    menu,
  }: {
    label?: string;
    icon?: string;
    accessibilityLabel?: string;
    selected?: boolean;
    onPress?: () => void;
    menu?: { actions: MenuAction[]; onAction: (id: string) => void };
  }) => {
    const key = accessibilityLabel ?? label ?? icon ?? 'button';
    mocks.buttons.set(key, { label, icon, selected, onPress, menu });
    return createElement('button', { 'aria-label': key, 'aria-pressed': selected, onClick: onPress }, label ?? key);
  },
}));

import { Panels } from './Controls';

describe('TV Now Playing Panels', () => {
  afterEach(() => {
    cleanup();
    mocks.buttons.clear();
    mocks.push.mockClear();
  });

  const renderPanels = (overrides: Partial<Parameters<typeof Panels>[0]> = {}) => {
    const onPanel = vi.fn();
    const onSelectVisualizerMode = vi.fn();
    const onCycleVisualizerMode = vi.fn();
    const onToggleVisualizerLyrics = vi.fn();
    const screen = render(createElement(Panels, {
      panel: 'queue',
      onPanel,
      visualizerMode: 'feedback-warp' as VisualizerModeId,
      visualizerShowLyrics: true,
      onSelectVisualizerMode,
      onCycleVisualizerMode,
      onToggleVisualizerLyrics,
      outputIcon: 'appletv.fill',
      elsewhere: false,
      awake: () => true,
      ...overrides,
    }));
    return { screen, onPanel, onSelectVisualizerMode, onCycleVisualizerMode, onToggleVisualizerLyrics };
  };

  it('shows the Visualizer toggle beside Lyrics and Queue without visualizer-only controls in Queue view', () => {
    const { screen, onPanel } = renderPanels({ panel: 'queue' });
    const vizButton = screen.getByRole('button', { name: 'Show visualizer' });
    expect(mocks.buttons.get('Show visualizer')?.icon).toBe('waveform');
    expect(mocks.buttons.get('Show visualizer')?.selected).toBe(false);
    expect(mocks.buttons.get('Visualizer mode, Feedback Warp')).toBeUndefined();
    expect(mocks.buttons.get('Hide lyrics overlay')).toBeUndefined();

    fireEvent.click(vizButton);
    expect(onPanel).toHaveBeenCalledWith('visualizer');
  });

  it('shows the native Mode menu with all six modes and Lyrics overlay toggle in Visualizer view', () => {
    const { screen, onSelectVisualizerMode, onToggleVisualizerLyrics } = renderPanels({
      panel: 'visualizer',
      visualizerMode: 'feedback-warp',
      visualizerShowLyrics: true,
    });

    expect(mocks.buttons.get('Hide visualizer')?.selected).toBe(true);

    const modeButton = mocks.buttons.get('Visualizer mode, Feedback Warp');
    expect(modeButton?.label).toBe('Feedback Warp');
    expect(modeButton?.menu?.actions).toHaveLength(6);
    expect(modeButton?.menu?.actions.find(a => a.id === 'feedback-warp')?.checked).toBe(true);
    expect(modeButton?.menu?.actions.filter(a => a.checked)).toHaveLength(1);

    modeButton?.menu?.onAction('harmonic-cymatics');
    expect(onSelectVisualizerMode).toHaveBeenCalledWith('harmonic-cymatics');

    const lyricsOverlay = screen.getByRole('button', { name: 'Hide lyrics overlay' });
    expect(mocks.buttons.get('Hide lyrics overlay')?.icon).toBe('captions.bubble');
    expect(mocks.buttons.get('Hide lyrics overlay')?.selected).toBe(true);
    fireEvent.click(lyricsOverlay);
    expect(onToggleVisualizerLyrics).toHaveBeenCalledTimes(1);
  });
});
