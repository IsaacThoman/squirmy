// @vitest-environment jsdom
import { encodeEnvelopeHeader } from '@squirmy/client-core';
import { VISUALIZER_ENVELOPE_STRIDE } from '@squirmy/contracts/runtime';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, render } from '../../test/render';
import type { VisualizerProps } from '../../modules/audio-engine';

const state = vi.hoisted(() => ({
  active: true,
  remote: false,
  stop: vi.fn(),
  envelope: vi.fn(),
  track: '1',
  server: '',
  position: { positionMs: 7000, at: 1000, rate: 1.5 },
  scene: vi.fn<(props: VisualizerProps) => null>(() => null),
  motion: (_value: boolean) => {},
}));
const receive = vi.hoisted(() => vi.fn(() => state.stop));

const receiveSync = vi.hoisted(() => vi.fn(() => vi.fn()));

vi.mock('../../modules/audio-engine', () => ({
  default: { setRemoteEnvelope: state.envelope, setRemoteSync: vi.fn() }, nativeVisualizer: () => state.scene,
}));
vi.mock('../account/AccountProvider', () => ({ useAccount: () => ({
  state: state.server ? { status: 'signedIn', server: { url: state.server }, token: 'test' } : { status: 'signedOut' },
}) }));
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
  useCurrentTrack: () => ({ id: state.track, album: { artwork: { color: '#225588' } } }),
  usePlaybackOutput: () => ({ remote: state.remote }),
  usePlaybackSignal: () => ({
    timing: { introEndMs: 810, outroStartMs: 122000 },
  }),
  usePositionClock: () => state.position,
  useSessionRuntime: () => null,
}));
vi.mock('./visualizerSettings', () => ({ useVisualizerSettings: () => ({ backdrop: false, landscape: false, syncOffsetMs: 0 }) }));
vi.mock('./visualizerTelemetry', () => ({ receiveVisualizer: receive, receiveVisualizerSync: receiveSync }));
vi.mock('react-native-reanimated', () => ({ useReducedMotion: () => false }));

beforeEach(async () => {
  vi.clearAllMocks();
  state.active = true;
  state.remote = false;
  state.server = '';
  state.track = '1';
  const { AccessibilityInfo } = await import('react-native');
  Object.assign(AccessibilityInfo, {
    isReduceMotionEnabled: async () => false,
    addEventListener: (_event: string, listener: (value: boolean) => void) => { state.motion = listener; return { remove: vi.fn() }; },
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

it('anchors to the delivered file, hands off to the remote and releases telemetry under Reduce Motion and in the background', async () => {
  const { Visualizer } = await import('./Visualizer');
  const show = (dim: number) => <Visualizer dim={dim} />;
  const view = render(show(0));
  expect(state.scene.mock.lastCall![0].palette).toHaveLength(12);
  expect(state.scene.mock.lastCall![0]).toMatchObject({
    mode: 'liquid',
    playing: true, remote: false, keepAwake: true, positionMs: 7000, anchorMs: 1000, rate: 1.5,
    energy: 0.6, introEndMs: 810, outroStartMs: 122000,
  });
  view.rerender(<Visualizer dim={0.1} mode="milkdrop" presetId="martin - glass corridor" blendSeconds={1.5} />);
  expect(state.scene.mock.lastCall![0]).toMatchObject({
    mode: 'milkdrop', presetId: 'martin - glass corridor', blendSeconds: 1.5,
  });
  view.rerender(show(0));
  expect(receive).not.toHaveBeenCalled();
  state.remote = true;
  view.rerender(show(0.2));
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

function timeline() {
  const header = encodeEnvelopeHeader(20, 1);
  const bytes = new Uint8Array(header.length + VISUALIZER_ENVELOPE_STRIDE);
  bytes.set(header);
  return bytes;
}

it.each(['204', 'offline'])('clears the old timeline before live frames take over (%s)', async failure => {
  const { Visualizer } = await import('./Visualizer');
  state.remote = true;
  state.server = 'https://example.test';
  state.track = 'first-' + failure;
  const bytes = timeline();
  const request = vi.fn().mockResolvedValueOnce(new Response(bytes));
  if (failure === '204') request.mockResolvedValueOnce(new Response(null, { status: 204 }));
  else request.mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', request);

  const view = render(<Visualizer dim={0} />);
  await act(async () => {});
  expect(state.envelope).toHaveBeenLastCalledWith(bytes);
  state.track = 'next';
  view.rerender(<Visualizer dim={0.1} />);
  expect(state.envelope).toHaveBeenLastCalledWith(null);
  await act(async () => {});
  expect(receive).toHaveBeenCalledOnce();
  expect(state.envelope).toHaveBeenLastCalledWith(null);

  state.track = 'first-' + failure;
  view.rerender(<Visualizer dim={0.2} />);
  expect(request).toHaveBeenCalledTimes(2);
  expect(state.envelope).toHaveBeenLastCalledWith(bytes);
  view.unmount();
  expect(state.envelope).toHaveBeenLastCalledWith(null);
});

it('stops live frames and resumes sync after a successful retry of the same track', async () => {
  const { Visualizer } = await import('./Visualizer');
  state.remote = true;
  state.server = 'https://example.test';
  state.track = 'retry';
  const bytes = timeline();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(new Response(bytes)));
  const view = render(<Visualizer dim={0} />);
  await act(async () => {});
  expect(receive).toHaveBeenCalledOnce();
  state.active = false;
  view.rerender(<Visualizer dim={0.1} />);
  expect(state.stop).toHaveBeenCalledOnce();
  state.active = true;
  view.rerender(<Visualizer dim={0.2} />);
  await act(async () => {});
  expect(state.envelope).toHaveBeenLastCalledWith(bytes);
  expect(state.stop).toHaveBeenCalledTimes(receive.mock.calls.length);
  expect(receiveSync).toHaveBeenCalledTimes(2);
});

it('fetches a fresh timeline when two servers use the same track ID', async () => {
  const { Visualizer } = await import('./Visualizer');
  state.remote = true;
  state.server = 'https://one.test';
  state.track = 'same';
  const request = vi.fn().mockResolvedValueOnce(new Response(timeline())).mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', request);
  const view = render(<Visualizer dim={0} />);
  await act(async () => {});
  state.server = 'https://two.test';
  view.rerender(<Visualizer dim={0.1} />);
  await act(async () => {});
  expect(request).toHaveBeenCalledTimes(2);
  expect(state.envelope).toHaveBeenLastCalledWith(null);
  expect(receive).toHaveBeenCalledOnce();
});
