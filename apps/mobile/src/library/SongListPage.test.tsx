// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TrackSummary } from '@squirmy/contracts';
import { track } from '../library-store/testRows';
import { SongListPage, type SongPageSection } from './SongListPage';
import { rowHeight, songRowHeight } from './songListRows';

type FlatListPropsCapture = {
  data: unknown[];
  renderItem: (info: { item: unknown; index: number }) => ReactNode;
  keyExtractor: (item: unknown, index: number) => string;
  getItemLayout?: (data: ArrayLike<unknown> | null | undefined, index: number) => { length: number; offset: number; index: number };
  ListHeaderComponent?: ReactNode;
  ListFooterComponent?: ReactNode;
};

const mocks = vi.hoisted(() => ({
  fontScale: 1,
  offline: false,
  flatListProps: null as FlatListPropsCapture | null,
  flatListMounts: 0,
  scrollViewMounts: 0,
  loadedUris: [] as string[],
  inFlight: 0,
  maxInFlight: 0,
  pendingResolvers: [] as Array<() => void>,
  rafCallbacks: [] as FrameRequestCallback[],
  songRowClicks: [] as Array<{ title: string; play: () => void }>,
}));

vi.mock('react-native', () => ({
  PixelRatio: { get: () => 2 },
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
  useWindowDimensions: () => ({ width: 400, height: 800, fontScale: mocks.fontScale }),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock('react-native-gesture-handler', () => ({ GestureDetector: ({ children }: { children?: ReactNode }) => children, usePanGesture: () => ({}) }));

vi.mock('expo-image', () => ({
  Image: {
    loadAsync: vi.fn((source: { uri: string }) => {
      mocks.loadedUris.push(source.uri);
      mocks.inFlight += 1;
      mocks.maxInFlight = Math.max(mocks.maxInFlight, mocks.inFlight);
      return new Promise<{ release: () => void }>(resolve => {
        mocks.pendingResolvers.push(() => {
          mocks.inFlight -= 1;
          resolve({ release: vi.fn() });
        });
      });
    }),
  },
}));

vi.mock('react-native-reanimated', () => ({
  default: {
    FlatList: (props: FlatListPropsCapture) => {
      mocks.flatListMounts += 1;
      mocks.flatListProps = props;
      return (
        <div data-testid="flatlist">
          {props.ListHeaderComponent}
          {props.data.map((item, index) => (
            <div key={props.keyExtractor(item, index)}>{props.renderItem({ item, index })}</div>
          ))}
          {props.ListFooterComponent}
        </div>
      );
    },
    ScrollView: ({ children }: { children?: ReactNode }) => {
      mocks.scrollViewMounts += 1;
      return <div data-testid="scrollview">{children}</div>;
    },
  },
  useAnimatedRef: () => ({ current: null }),
  useAnimatedScrollHandler: () => vi.fn(),
  useSharedValue: (value: number) => ({ value }),
}));

vi.mock('react-native-worklets', () => ({ scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args) }));
vi.mock('../data/artwork', () => ({
  useArtworkSources: () => (artwork: { id: string }) => ({ uri: `https://art/${artwork.id}`, key: artwork.id }),
}));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: mocks.offline }) }));
vi.mock('../playback', () => ({
  usePlaybackActions: () => ({ restartIfCurrent: () => false, continueFrom: vi.fn() }),
}));
vi.mock('../material', () => ({ gutter: 16, SectionHeader: ({ title }: { title: string }) => <div>{title}</div> }));
vi.mock('./shared', () => ({ CollectionRail: () => null }));
vi.mock('./ReorderRows', () => ({
  ReorderRows: () => null,
  useListContentHeight: () => ({ content: { value: 0 }, onContentSizeChange: vi.fn() }),
}));
vi.mock('./trackActions', () => ({ useTrackActionRunner: () => ({ run: vi.fn() }) }));
vi.mock('./songListRows', () => ({
  rowCoverSize: 48,
  rowHeight: 64,
  songRowHeight: (fontScale: number, singleLine = false) => {
    const line = (height: number) => Math.ceil(height * fontScale);
    return singleLine ? Math.max(56, line(24) + 16) : Math.max(64, line(24) + line(20) + 16);
  },
  SongRow: ({ item, handlers }: { item: { key: string; track: TrackSummary; index: number }; handlers: { play: (i: number) => void } }) => {
    mocks.songRowClicks.push({ title: item.track.title, play: () => handlers.play(item.index) });
    return <span>{item.track.title}</span>;
  },
}));

function makeTrack(id: string, options: Partial<TrackSummary> = {}): TrackSummary {
  const base = track(id, null, { title: `Track ${id}`, ...options });
  return {
    ...base,
    album: {
      id: `alb-${id}`,
      title: `Album ${id}`,
      artwork: { id: `art-${id}`, color: '#112233', thumbhash: null },
    },
  };
}

function flushRaf() {
  const pending = mocks.rafCallbacks.splice(0);
  for (const cb of pending) cb(16);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mocks.fontScale = 1;
  mocks.offline = false;
  mocks.flatListProps = null;
  mocks.flatListMounts = 0;
  mocks.scrollViewMounts = 0;
  mocks.loadedUris.length = 0;
  mocks.inFlight = 0;
  mocks.maxInFlight = 0;
  mocks.pendingResolvers.length = 0;
  mocks.rafCallbacks.length = 0;
  mocks.songRowClicks.length = 0;
});

describe('SongListPage', () => {
  it('provides pixel-accurate getItemLayout for standard font scales and omits it at accessibility sizes', () => {
    const tracks = [makeTrack('1'), makeTrack('2'), makeTrack('3')];
    const sections: SongPageSection[] = [{ id: 'all', songs: { tracks, onPlay: vi.fn(), onTrackMenu: vi.fn() } }];
    const scrollOffset = { value: 0 } as never;

    const { rerender } = render(
      <SongListPage sections={sections} header={<div>Header</div>} bottomInset={0} inset={0} scrollOffset={scrollOffset} />,
    );
    expect(mocks.flatListProps?.getItemLayout).toBeDefined();
    expect(mocks.flatListProps!.getItemLayout!(null, 0)).toEqual({ length: rowHeight, offset: 0, index: 0 });
    expect(mocks.flatListProps!.getItemLayout!(null, 2)).toEqual({ length: rowHeight, offset: rowHeight * 2, index: 2 });

    // Numbered single-disc album mixes 1-line (56) and 2-line (64, featured artist) rows accurately.
    const albumTracks = [
      makeTrack('a1', { artistCredit: 'Band', position: 1 }),
      makeTrack('a2', { artistCredit: 'Band feat. Guest', position: 2 }),
      makeTrack('a3', { artistCredit: 'Band', position: 3 }),
    ];
    const albumSections: SongPageSection[] = [{
      id: '1',
      songs: { tracks: albumTracks, numbered: true, album: { id: 'alb', artistCredit: 'Band' }, onPlay: vi.fn(), onTrackMenu: vi.fn() },
    }];
    rerender(<SongListPage sections={albumSections} header={<div>Header</div>} bottomInset={0} inset={0} scrollOffset={scrollOffset} />);
    const singleH = songRowHeight(1, true);
    const doubleH = songRowHeight(1, false);
    expect(mocks.flatListProps!.getItemLayout!(null, 0)).toEqual({ length: singleH, offset: 0, index: 0 });
    expect(mocks.flatListProps!.getItemLayout!(null, 1)).toEqual({ length: doubleH, offset: singleH, index: 1 });
    expect(mocks.flatListProps!.getItemLayout!(null, 2)).toEqual({ length: singleH, offset: singleH + doubleH, index: 2 });

    // Accessibility font scale disables fixed getItemLayout.
    mocks.fontScale = 1.8;
    rerender(<SongListPage sections={sections} header={<div>Header</div>} bottomInset={0} inset={0} scrollOffset={scrollOffset} />);
    expect(mocks.flatListProps?.getItemLayout).toBeUndefined();
  });

  it('flattens multi-disc albums into FlatList with disc headings and preserves per-disc play offsets', () => {
    const onPlay = vi.fn();
    const disc1 = [makeTrack('1', { position: 1 }), makeTrack('2', { position: 2 })];
    const disc2 = [makeTrack('3', { position: 1 }), makeTrack('4', { position: 2 })];
    const sections: SongPageSection[] = [
      { id: '1', heading: <div>Disc 1</div>, songs: { tracks: disc1, numbered: true, onPlay: i => onPlay(i), onTrackMenu: vi.fn() } },
      { id: '2', heading: <div>Disc 2</div>, songs: { tracks: disc2, numbered: true, onPlay: i => onPlay(2 + i), onTrackMenu: vi.fn() } },
    ];

    const { container } = render(
      <SongListPage sections={sections} header={<div>Album</div>} bottomInset={0} inset={0} scrollOffset={{ value: 0 } as never} />,
    );

    expect(mocks.scrollViewMounts).toBe(0);
    expect(mocks.flatListMounts).toBe(1);
    expect(mocks.flatListProps?.data).toHaveLength(6);
    expect(container.textContent).toContain('Disc 1');
    expect(container.textContent).toContain('Disc 2');
    expect(container.textContent).toContain('Track 1');
    expect(container.textContent).toContain('Track 4');

    // Clicking Track 4 (index 1 of disc 2) invokes disc 2's handler with offset 2 + 1 = 3.
    const row4 = mocks.songRowClicks.find(entry => entry.title === 'Track 4');
    expect(row4).toBeDefined();
    row4!.play();
    expect(onPlay).toHaveBeenCalledWith(3);
  });

  it('defers cover prefetch past the initial batch, caps concurrency at 4, and stops on unmount', async () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      mocks.rafCallbacks.push(cb);
      return mocks.rafCallbacks.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const tracks = Array.from({ length: 30 }, (_, index) => makeTrack(String(index)));
    const sections: SongPageSection[] = [{ id: 'all', songs: { tracks, onPlay: vi.fn(), onTrackMenu: vi.fn() } }];

    const { unmount } = render(
      <SongListPage sections={sections} header={<div>Playlist</div>} bottomInset={0} inset={0} scrollOffset={{ value: 0 } as never} />,
    );

    // Nothing prefetched synchronously during initial render.
    expect(mocks.loadedUris).toEqual([]);

    // After the initial animation frame, starts at index 14 (skipping 0..13) with concurrency capped at 4.
    act(() => flushRaf());
    expect(mocks.loadedUris).toEqual([
      'https://art/art-14',
      'https://art/art-15',
      'https://art/art-16',
      'https://art/art-17',
    ]);
    expect(mocks.maxInFlight).toBe(4);

    // Completing one job starts exactly one more.
    await act(async () => {
      mocks.pendingResolvers.shift()!();
      await Promise.resolve();
    });
    expect(mocks.loadedUris).toHaveLength(5);
    expect(mocks.loadedUris[4]).toBe('https://art/art-18');
    expect(mocks.maxInFlight).toBe(4);

    // Unmounting stops draining the rest of the queue even as in-flight promises settle.
    unmount();
    await act(async () => {
      for (const resolve of mocks.pendingResolvers.splice(0)) resolve();
      await Promise.resolve();
    });
    expect(mocks.loadedUris).toHaveLength(5);
  });
});
