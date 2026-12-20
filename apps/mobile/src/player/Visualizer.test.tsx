// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { act, render } from '../../test/render';
import type { VisualizerProps } from '../../modules/audio-engine';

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
vi.mock('../data/realtime', () => {
  const socket = {};
  return { useRealtime: () => ({ socket }) };
});
vi.mock('../data/artworkPreview', () => ({ useArtworkPreview: (art: unknown) => art }));
vi.mock('../data/queries', () => ({ useTrackSonic: () => ({ data: { bpm: 150, camelot: '8A', files: [{ bpm: 110, beatOffsetMs: 400 }] } }) }));
vi.mock('../library/capabilities', () => ({ useCapabilities: () => ({ sonicAnalysis: true }) }));
vi.mock('../playback', () => ({
  useAppActive: () => state.active,
  useCurrentDurationMs: () => 180000,
  useCurrentTrack: () => ({ id: '1', album: { artwork: { color: '#225588' } } }),
  usePlaybackOutput: () => ({ remote: state.remote }),
  usePlaybackSignal: () => ({
    timing: { bpm: 120, beatOffsetMs: 20, introEndMs: 810, outroStartMs: 122000 },
    delivery: { codec: 'flac', lossless: true, sampleRate: 44100, bitDepth: 16 },
  }),
  usePositionClock: () => state.position,
}));
vi.mock('../ui', () => ({ Cover: () => <span>Album cover</span> }));
vi.mock('./engine/equalizer', () => ({ equalizerLabel: () => 'Jazz' }));
vi.mock('./engine/equalizerStore', () => ({ useEqualizerSetting: () => [{}], useEqualizerState: () => ({ profiles: [] }) }));
vi.mock('./visualizerTelemetry', () => ({ receiveVisualizer: receive }));
vi.mock('react-native-reanimated', () => ({ useReducedMotion: () => false }));

it('anchors to the delivered file, hands off to the remote and releases telemetry under Reduce Motion and in the background', async () => {
  const { AccessibilityInfo } = await import('react-native');
  Object.assign(AccessibilityInfo, {
    isReduceMotionEnabled: async () => false,
    addEventListener: (_event: string, listener: (value: boolean) => void) => { state.motion = listener; return { remove: vi.fn() }; },
  });
  const { Visualizer, ScopeLegend } = await import('./Visualizer');
  const show = (dim: number) => <><Visualizer mode={5} dim={dim} /><ScopeLegend /></>;
  const view = render(show(0));
  expect(view.getByText('Album cover')).toBeTruthy();
  expect(view.getByText(/EQ Jazz/)).toBeTruthy();
  expect(state.scene.mock.lastCall![0]).toMatchObject({
    playing: true, remote: false, keepAwake: true, positionMs: 7000, anchorMs: 1000, rate: 1.5,
    bpm: 120, beatOffsetMs: 20, keyIndex: 8, introEndMs: 810, outroStartMs: 122000,
  });
  expect(receive).not.toHaveBeenCalled();
  state.remote = true;
  view.rerender(show(0.2));
  expect(view.queryByText(/EQ Jazz/)).toBeNull();
  expect(view.getByText(/L RMS/)).toBeTruthy();
  expect(receive).toHaveBeenCalledOnce();
  act(() => state.motion(true));
  expect(state.stop).toHaveBeenCalledOnce();
  expect(state.scene.mock.lastCall![0].playing).toBe(false);
  act(() => state.motion(false));
  expect(receive).toHaveBeenCalledTimes(2);
  state.active = false;
  view.rerender(show(0.6));
  expect(view.queryByText('Album cover')).toBeNull();
  expect(state.stop).toHaveBeenCalledTimes(2);
});
