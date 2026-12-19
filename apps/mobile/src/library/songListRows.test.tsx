// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { track } from '../library-store/testRows';
import { SongRow } from './songListRows';

type Pan = {
  onBegin?: () => void;
  onActivate: () => void;
  onUpdate: (event: { translationX: number }) => void;
  onDeactivate: (event: { canceled: boolean }) => void;
};
const mocks = vi.hoisted(() => ({
  offline: false,
  playable: true,
  downloaded: false,
  liked: false,
  labels: [] as string[],
  presses: new Map<string, () => void>(),
  fontScale: 1,
  lines: new Map<string, number>(),
  pan: vi.fn((gesture: Pan) => gesture),
  spring: vi.fn((to: number, _config: unknown, _finished?: (done: boolean) => void) => to),
  confirm: vi.fn(),
  toggleOn: vi.fn(),
  toggleOff: vi.fn(),
  jobs: [] as (() => void)[],
  view: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('react-native', () => ({
  Dimensions: { get: () => ({ width: 400 }) },
  useWindowDimensions: () => ({ width: 400, fontScale: mocks.fontScale }),
  Pressable: ({ children, accessibilityLabel, onPress }: { children?: ReactNode; accessibilityLabel?: string; onPress?: () => void }) => {
    if (accessibilityLabel) {
      mocks.labels.push(accessibilityLabel);
      if (onPress) mocks.presses.set(accessibilityLabel, onPress);
    }
    return children;
  }, View: mocks.view, Text: ({ children, numberOfLines }: { children?: ReactNode; numberOfLines: number }) => {
    if (typeof children === 'string') mocks.lines.set(children, numberOfLines);
    return children;
  },
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
}));
vi.mock('react-native-gesture-handler', () => ({ GestureDetector: mocks.view, usePanGesture: mocks.pan }));
vi.mock('react-native-reanimated', () => ({
  default: { View: mocks.view },
  useSharedValue: (value: number) => ({ value, set(next: number) { this.value = next; } }),
  useAnimatedStyle: (style: () => unknown) => style,
  withSpring: mocks.spring,
}));
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (job: (...args: unknown[]) => void, ...args: unknown[]) => { mocks.jobs.push(() => job(...args)); } }));
vi.mock('../data/library', () => ({ useLiked: () => mocks.liked, useLikeFailure: () => undefined }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: mocks.offline }) }));
vi.mock('../downloads/DownloadsProvider', () => ({ useCanPlay: () => mocks.playable, useTrackDownload: () => mocks.downloaded ? { state: 'done' } : undefined, useViewer: () => null }));
vi.mock('../downloads/DownloadMarkIcon', () => ({ DownloadMarkIcon: () => null }));
vi.mock('../material', () => ({
  haptics: { segmentTick: () => undefined, confirm: mocks.confirm, toggleOn: mocks.toggleOn, toggleOff: mocks.toggleOff },
  motion: { spatial: { default: {} } },
  shape: {}, type: {}, useM3Colors: () => ({}), withAlpha: () => undefined, listPressDelay: 0,
}));
vi.mock('../native/PlayingBars', () => ({}));
vi.mock('../playback', () => ({ useCurrentElsewhere: () => false, useCurrentTrackState: () => null, useTrackLoading: () => 'none' }));
vi.mock('../theme', () => ({ useColors: () => ({}), unavailableOpacity: 0.5 }));
vi.mock('../ui', () => ({ Cover: () => null, Icon: () => null }));
vi.mock('./trackActions', async () => ({ continueAction: (await import('./trackActionList')).continueAction }));

it.each([
  { playable: true, downloaded: true, status: 'Downloaded' },
  { playable: true, downloaded: false, status: 'Cached' },
  { playable: false, downloaded: false, status: 'Not downloaded' },
])('shows and announces $status in offline song rows', async ({ playable, downloaded, status }) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const song = track('1', null, { title: 'Open Window', artistCredit: 'Lune Park', availability: 'server' });
  const handlers = { play: vi.fn(), unavailable: vi.fn(), menu: vi.fn(), remove: vi.fn(), continueFrom: vi.fn() };
  mocks.labels.length = 0;
  Object.assign(mocks, { offline: true, playable, downloaded, fontScale: 1.75 });
  try {
    await act(async () => root.render(<SongRow item={{ key: song.id, track: song, index: 0, showArtist: true, kind: 'Song' }} handlers={handlers} run={vi.fn()} noSwipes />));
    expect(container.textContent).toContain(`${status} · Lune Park`);
    expect(mocks.lines.get(song.title)).toBe(2);
    expect(mocks.lines.get(`${status} · Lune Park`)).toBe(2);
    expect(mocks.labels).toContainEqual(expect.stringContaining(`Open Window by Lune Park, ${status}`));
    mocks.fontScale = 3.2;
    mocks.labels.length = 0;
    const item = { key: song.id, track: song, index: 0, showArtist: true };
    await act(async () => root.render(<SongRow item={item} handlers={handlers} run={vi.fn()} noSwipes />));
    expect(mocks.lines.get(song.title)).toBe(3);
    expect(mocks.lines.get(`${status} · Lune Park`)).toBe(3);
    expect(mocks.labels.filter(label => label === 'More options for Open Window')).toHaveLength(1);
    await act(async () => root.render(<SongRow item={item} handlers={handlers} run={vi.fn()} trailing={<span>Reorder</span>} />));
    expect(mocks.lines.get(song.title)).toBe(1);
    expect(container.textContent).toContain('Reorder');
  } finally {
    act(() => root.unmount());
    Object.assign(mocks, { offline: false, playable: true, downloaded: false, fontScale: 1 });
    mocks.lines.clear();
    vi.unstubAllGlobals();
  }
});

it('lazily mounts swipe feedback on horizontal drag, keeps it mounted across overlapping swipes, and unmounts on settle', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const song = track('1', null);
  const handlers = { play: vi.fn(), unavailable: vi.fn(), menu: vi.fn(), remove: vi.fn(), continueFrom: vi.fn() };
  const run = vi.fn();
  mocks.jobs.length = 0;
  try {
    await act(async () => root.render(<SongRow item={{ key: song.id, track: song, index: 0, showArtist: true }} handlers={handlers} run={run} />));
    const pan = mocks.pan.mock.lastCall![0];

    // Idle rows keep swipe tracks unmounted and avoid any onBegin JS round-trip.
    expect(pan.onBegin).toBeUndefined();
    expect(container.textContent).not.toContain('Add to queue');
    expect(container.textContent).not.toContain('Play next');

    // First horizontal swipe mounts the tracks.
    pan.onActivate();
    act(() => { for (const job of mocks.jobs.splice(0)) job(); });
    expect(container.textContent).toContain('Add to queue');
    pan.onUpdate({ translationX: 130 });
    pan.onDeactivate({ canceled: false });
    const finishFirstSpring = mocks.spring.mock.lastCall?.[2];

    // Starting a second swipe before the first spring settles keeps the tracks mounted.
    pan.onActivate();
    finishFirstSpring?.(true);
    act(() => { for (const job of mocks.jobs.splice(0)) job(); });
    pan.onUpdate({ translationX: -130 });
    expect(container.textContent).toContain('Play next');
    pan.onDeactivate({ canceled: false });
    const finishSecondSpring = mocks.spring.mock.lastCall?.[2];
    act(() => { for (const job of mocks.jobs.splice(0)) job(); });

    // Once the latest spring finishes, swipe tracks unmount cleanly.
    finishSecondSpring?.(true);
    act(() => { for (const job of mocks.jobs.splice(0)) job(); });
    expect(container.textContent).not.toContain('Add to queue');
    expect(container.textContent).not.toContain('Play next');

    // Only the action runner knows whether the queue accepted a swipe.
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(run.mock.calls.map(([, action]) => action.id)).toEqual(['last', 'next']);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('plays toggle haptics when hearting and unhearting a song row', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const song = track('1', null, { title: 'Open Window' });
  const handlers = { play: vi.fn(), unavailable: vi.fn(), menu: vi.fn(), remove: vi.fn(), continueFrom: vi.fn() };
  const run = vi.fn();
  mocks.presses.clear();
  mocks.toggleOn.mockClear();
  mocks.toggleOff.mockClear();
  try {
    mocks.liked = false;
    await act(async () => root.render(<SongRow item={{ key: song.id, track: song, index: 0, showArtist: true }} handlers={handlers} run={run} noSwipes />));
    mocks.presses.get('Save Open Window to library')?.();
    expect(mocks.toggleOn).toHaveBeenCalledTimes(1);
    expect(mocks.toggleOff).not.toHaveBeenCalled();
    expect(run).toHaveBeenLastCalledWith(song, expect.objectContaining({ id: 'like' }));

    mocks.liked = true;
    const likedSong = { ...song, liked: true };
    await act(async () => root.render(<SongRow item={{ key: likedSong.id, track: likedSong, index: 0, showArtist: true }} handlers={handlers} run={run} noSwipes />));
    mocks.presses.get('Remove Open Window from library')?.();
    expect(mocks.toggleOn).toHaveBeenCalledTimes(1);
    expect(mocks.toggleOff).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenLastCalledWith(likedSong, expect.objectContaining({ id: 'unlike' }));
  } finally {
    mocks.liked = false;
    mocks.presses.clear();
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
