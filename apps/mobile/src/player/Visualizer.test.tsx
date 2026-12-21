// @vitest-environment jsdom
import { VISUALIZER_SCENES } from '@squirmy/client-core';
import { expect, it, vi } from 'vitest';
import { act, render } from '../../test/render';
import type { VisualizerProps } from '../../modules/audio-engine';
import { setVisualizerSettings } from './visualizerSettings';

const state = vi.hoisted(() => ({
  active: true,
  remote: false,
  stop: vi.fn(),
  position: { positionMs: 7000, at: 1000, rate: 1.5 },
  scene: vi.fn<(props: VisualizerProps) => null>(() => null),
  motion: (_value: boolean) => {},
}));
const receive = vi.hoisted(() => vi.fn(() => state.stop));

vi.mock('../../modules/audio-engine', () => ({ default: {}, nativeVisualizer: () => state.scene }));
vi.mock('../data/accountStorage', () => ({ accountItem: () => ({ read: () => ({ scene: 'ferrofluid', syncOffsetMs: 85 }), writeAsync: vi.fn() }) }));
vi.mock('../account/AccountProvider', () => ({ useAccount: () => ({ state: { status: 'signedOut' } }) }));
vi.mock('../data/realtime', () => {
  const socket = {};
  return { useRealtime: () => ({ socket }) };
});
vi.mock('../data/artworkPreview', () => ({ useArtworkPreview: (art: unknown) => art }));
vi.mock('../data/queries', () => ({ useTrackSonic: () => ({ data: { energy: 0.6, files: [{ introEndMs: 400 }] } }) }));
vi.mock('../library/capabilities', () => ({ useCapabilities: () => ({ sonicAnalysis: true }) }));
vi.mock('../playback', () => ({
  useAppActive: () => state.active,
  useCurrentDurationMs: () => 180000,
  useCurrentTrack: () => ({ id: '1', album: { artwork: { color: '#225588' } } }),
  usePlaybackOutput: () => ({ remote: state.remote }),
  usePlaybackSignal: () => ({
    timing: { introEndMs: 810, outroStartMs: 122000 },
  }),
  usePositionClock: () => state.position,
  useSessionRuntime: () => null,
}));
vi.mock('./visualizerTelemetry', () => ({ receiveVisualizer: receive, receiveVisualizerSync: vi.fn(() => state.stop) }));
vi.mock('react-native-reanimated', () => ({ useReducedMotion: () => false }));

it('anchors to the delivered file, hands off to the remote and releases telemetry under Reduce Motion and in the background', async () => {
  const { AccessibilityInfo } = await import('react-native');
  Object.assign(AccessibilityInfo, {
    isReduceMotionEnabled: async () => false,
    addEventListener: (_event: string, listener: (value: boolean) => void) => { state.motion = listener; return { remove: vi.fn() }; },
  });
  const { Visualizer } = await import('./Visualizer');
  const show = (dim: number) => <Visualizer dim={dim} />;
  const view = render(show(0));
  expect(state.scene.mock.lastCall![0].palette).toHaveLength(12);
  expect(state.scene.mock.lastCall![0]).not.toHaveProperty('mode');
  expect(state.scene.mock.lastCall![0]).toMatchObject({
    sceneIndex: 1, playing: true, remote: false, keepAwake: true, positionMs: 7000, anchorMs: 1000, rate: 1.5,
    energy: 0.6, introEndMs: 810, outroStartMs: 122000, syncOffsetMs: 85,
  });
  expect(receive).not.toHaveBeenCalled();
  state.remote = true;
  view.rerender(show(0.2));
  const selected = VISUALIZER_SCENES.at(-1)!;
  act(() => setVisualizerSettings({ scene: selected.id }));
  expect(state.scene.mock.lastCall![0].sceneIndex).toBe(selected.index);
  view.rerender(<Visualizer dim={1} backdrop />);
  expect(state.scene.mock.lastCall![0]).toMatchObject({ sceneIndex: selected.index, keepAwake: false, syncOffsetMs: 85 });
  expect(receive).toHaveBeenCalledOnce();
  act(() => state.motion(true));
  expect(state.stop).toHaveBeenCalledOnce();
  expect(state.scene.mock.lastCall![0].playing).toBe(false);
  act(() => state.motion(false));
  expect(receive).toHaveBeenCalledTimes(2);
  state.scene.mockClear();
  state.active = false;
  view.rerender(show(0.6));
  expect(state.scene).not.toHaveBeenCalled();
  expect(state.stop).toHaveBeenCalledTimes(2);
});
