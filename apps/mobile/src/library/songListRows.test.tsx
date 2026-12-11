// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { track } from '../library-store/testRows';
import { SongRow } from './songListRows';

type Pan = {
  onBegin: () => void;
  onUpdate: (event: { translationX: number }) => void;
  onDeactivate: (event: { canceled: boolean }) => void;
};
const mocks = vi.hoisted(() => ({
  pan: vi.fn((gesture: Pan) => gesture),
  spring: vi.fn((to: number, _config: unknown, _finished?: (done: boolean) => void) => to),
  jobs: [] as (() => void)[],
  view: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('react-native', () => ({
  Dimensions: { get: () => ({ width: 400 }) },
  Pressable: mocks.view, View: mocks.view, Text: mocks.view,
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
}));
vi.mock('react-native-gesture-handler', () => ({ GestureDetector: mocks.view, usePanGesture: mocks.pan }));
vi.mock('react-native-reanimated', () => ({
  default: { View: mocks.view },
  useSharedValue: (value: number) => ({ value, set(next: number) { this.value = next; } }),
  useAnimatedStyle: (style: () => unknown) => style,
  withSpring: mocks.spring,
}));
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (job: () => void) => { mocks.jobs.push(job); } }));
vi.mock('../data/library', () => ({ useLiked: () => false, useLikeFailure: () => undefined }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: false }) }));
vi.mock('../downloads/DownloadsProvider', () => ({ useCanPlay: () => true, useTrackDownload: () => undefined, useViewer: () => null }));
vi.mock('../downloads/DownloadMarkIcon', () => ({}));
vi.mock('../material', () => ({
  haptics: { segmentTick: () => undefined, confirm: () => undefined },
  motion: { spatial: { default: {} } },
  shape: {}, type: {}, useM3Colors: () => ({}), withAlpha: () => undefined, listPressDelay: 0,
}));
vi.mock('../native/PlayingBars', () => ({}));
vi.mock('../playback', () => ({ useCurrentElsewhere: () => false, useCurrentTrackState: () => null, useTrackLoading: () => 'none' }));
vi.mock('../theme', () => ({ useColors: () => ({}), unavailableOpacity: 0.5 }));
vi.mock('../ui', () => ({ Cover: () => null, Icon: () => null }));
vi.mock('./trackActions', async () => ({ continueAction: (await import('./trackActionList')).continueAction }));

it('mounts swipe feedback before the first gesture and keeps it mounted when a spring finishes during the next touch', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const song = track('1', null);
  const handlers = { play: vi.fn(), unavailable: vi.fn(), menu: vi.fn(), remove: vi.fn(), continueFrom: vi.fn() };
  const run = vi.fn();
  try {
    await act(async () => root.render(<SongRow item={{ key: song.id, track: song, index: 0, showArtist: true }} handlers={handlers} run={run} />));
    const pan = mocks.pan.mock.lastCall![0];

    expect(container.textContent).toContain('Add to queue');
    pan.onBegin();
    pan.onUpdate({ translationX: 130 });
    expect(container.textContent).toContain('Add to queue');
    pan.onDeactivate({ canceled: false });
    const finishFirstSpring = mocks.spring.mock.lastCall?.[2];

    pan.onBegin();
    finishFirstSpring?.(true);
    act(() => { for (const job of mocks.jobs.splice(0)) job(); });
    pan.onUpdate({ translationX: -130 });
    expect(container.textContent).toContain('Play next');
    pan.onDeactivate({ canceled: false });
    act(() => { for (const job of mocks.jobs.splice(0)) job(); });
    expect(run.mock.calls.map(([, action]) => action.id)).toEqual(['last', 'next']);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
