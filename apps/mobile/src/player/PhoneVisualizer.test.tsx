// @vitest-environment jsdom
import { VISUALIZER_SCENES } from '@squirmy/client-core';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '../../test/render';
import { setVisualizerSettings } from './visualizerSettings';

const state = vi.hoisted(() => ({
  settled: false,
  active: true,
  segment: '(tabs)',
  started: 1,
  previous: vi.fn(),
  next: vi.fn(),
  playPause: vi.fn(),
  writeAsync: vi.fn(),
  announce: vi.fn(),
  onShow: () => {},
}));
vi.mock('../data/accountStorage', () => ({ accountItem: () => ({ read: () => ({ scene: 'retired', mode: 5, landscape: 'wrong' }), writeAsync: state.writeAsync }) }));
vi.mock('../playback', () => ({
  useAppActive: () => state.active,
  useCurrentEntryId: () => 'song',
  useIsPlaying: () => true,
  useCurrentTrack: () => ({ id: '1', title: 'Track name', artistCredit: 'Artist' }),
  usePlaybackActions: () => state,
  useActiveLyricLine: () => 0,
  useWordsStarted: () => state.started,
}));
vi.mock('react-native-reanimated', () => ({
  useReducedMotion: () => false, SensorType: { GRAVITY: 3 },
  useAnimatedSensor: () => ({ sensor: { value: { x: 0, y: -9.8 } } }), useAnimatedReaction: vi.fn(),
}));
vi.mock('react-native-worklets', () => ({}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 30, bottom: 28, left: 0, right: 0 }) }));
vi.doMock('react-native', () => {
  const Box = ({ children }: { children: ReactNode }) => <div>{children}</div>;
  return {
    View: Box, Text: Box, Platform: { OS: 'ios' }, StatusBar: () => <span>Bar hidden</span>,
    Modal: ({ children, onShow }: { children: ReactNode; onShow: () => void }) => {
      state.onShow = onShow;
      return <Box>{children}</Box>;
    },
    StyleSheet: { create: (v: unknown) => v },
    Animated: { View: Box, Value: class {}, timing: () => ({ start: vi.fn() }) },
    useWindowDimensions: () => ({ width: 390, height: 800 }),
    AccessibilityInfo: { isScreenReaderEnabled: () => Promise.resolve(false), addEventListener: () => ({ remove: vi.fn() }) },
    Pressable: ({ children, onPress, accessibilityLabel }: { children: ReactNode; onPress: () => void; accessibilityLabel?: string }) =>
      <button aria-label={accessibilityLabel} onClick={onPress}>{children}</button>,
  };
});
vi.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
vi.mock('expo-haptics', () => ({ selectionAsync: async () => {} }));
vi.mock('../inlineFeedback', () => ({ announce: state.announce }));
vi.mock('expo-router', () => ({ useSegments: () => [state.segment] }));
vi.mock('../../modules/audio-engine', () => ({ nativeVisualizer: () => true }));
vi.mock('./visibility', () => ({ usePlayerSettled: () => state.settled }));
vi.mock('../ui', () => ({ Icon: () => null }));
vi.mock('./Visualizer', () => ({
  Visualizer: ({ backdrop }: { backdrop: boolean }) => <span>{backdrop ? 'backdrop' : 'full screen'}</span>,
}));
vi.mock('./useTrackLyrics', () => ({ useTrackLyrics: () => ({
  data: { lines: [{ text: 'Come along', startMs: 0, words: [{ text: 'Come ' }, { text: 'along' }] }] },
}) }));

const { PhoneVisualizer } = await import('./PhoneVisualizer');

it('mounts only when open and uncovered, ignores old modes and layers timed words over it', async () => {
  const close = vi.fn();
  const closed = () => <PhoneVisualizer open={false} close={close} />;
  const view = render(closed());
  expect(view.container.textContent).toBe('');
  act(() => setVisualizerSettings({ backdrop: true }));
  expect(view.container.textContent).toBe('');
  state.settled = true;
  view.rerender(<PhoneVisualizer open={false} close={close} light />);
  expect(view.getByText('backdrop')).toBeTruthy();
  view.rerender(<PhoneVisualizer open={false} close={close} covered />);
  expect(view.container.textContent).toBe('');
  await act(async () => view.rerender(<PhoneVisualizer open close={close} />));
  expect(view.queryByText('Bar hidden')).toBeNull();
  act(state.onShow);
  expect(view.getByText('Bar hidden')).toBeTruthy();
  expect(view.queryByText('backdrop')).toBeNull();
  expect(view.getByText('full screen')).toBeTruthy();
  expect(view.getByText('Liquid')).toBeTruthy();
  expect(state.writeAsync).toHaveBeenLastCalledWith({ scene: 'liquid', backdrop: true, landscape: false });
  fireEvent.click(view.getByLabelText('Previous visualizer'));
  const last = VISUALIZER_SCENES.at(-1)!;
  expect(view.getByText(last.name)).toBeTruthy();
  expect(state.announce).toHaveBeenCalledWith(last.name);
  expect(state.writeAsync).toHaveBeenLastCalledWith({ scene: last.id, backdrop: true, landscape: false });
  fireEvent.click(view.getByLabelText('Show lyrics'));
  for (const scene of VISUALIZER_SCENES) {
    fireEvent.click(view.getByLabelText('Next visualizer'));
    expect(view.getByText(scene.name)).toBeTruthy();
    expect(state.writeAsync).toHaveBeenLastCalledWith({ scene: scene.id, backdrop: true, landscape: false });
  }
  expect(state.next).not.toHaveBeenCalled();
  expect(state.previous).not.toHaveBeenCalled();
  expect(view.getByText('along')).toBeTruthy();
  fireEvent.click(view.getByLabelText('Pause'));
  expect(state.playPause).toHaveBeenCalledOnce();
  fireEvent.click(view.getByLabelText('Close visualizer'));
  expect(close).toHaveBeenCalledOnce();
  state.segment = 'settings';
  view.rerender(closed());
  expect(view.queryByText('Bar hidden')).toBeNull();
  expect(view.container.textContent).toBe('');
});
