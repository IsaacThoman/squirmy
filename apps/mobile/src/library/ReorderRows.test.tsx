// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { track } from '../library-store/testRows';
import { ReorderRows } from './ReorderRows';
import type { SongListProps } from './SongList';

type FlatListCapture = {
  data: unknown[];
  initialNumToRender?: number;
  renderItem: (info: { item: unknown; index: number }) => ReactNode;
  keyExtractor: (item: unknown, index: number) => string;
  getItemLayout?: (data: ArrayLike<unknown> | null | undefined, index: number) => { length: number; offset: number; index: number };
  ListHeaderComponent?: ReactNode;
  ListFooterComponent?: ReactNode;
};

const mocks = vi.hoisted(() => ({
  flatListProps: null as FlatListCapture | null,
  renderedCount: 0,
  panGestureCalls: 0,
  onMove: vi.fn(),
  onRemove: vi.fn(),
}));

vi.mock('react-native', () => ({
  Pressable: ({ children, onPress, accessibilityLabel }: { children?: ReactNode; onPress?: () => void; accessibilityLabel?: string }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>{children}</button>
  ),
  StyleSheet: { create: (styles: unknown) => styles },
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children, accessibilityLabel, onAccessibilityAction }: {
    children?: ReactNode; accessibilityLabel?: string;
    onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
  }) => (
    <div
      data-a11y={accessibilityLabel}
      onClick={() => onAccessibilityAction?.({ nativeEvent: { actionName: 'increment' } })}
    >
      {children}
    </div>
  ),
}));

vi.mock('react-native-gesture-handler', () => ({
  GestureDetector: ({ children }: { children?: ReactNode }) => <>{children}</>,
  useNativeGesture: () => ({}),
  usePanGesture: () => {
    mocks.panGestureCalls += 1;
    return {};
  },
}));

vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 0, left: 0, right: 0 }),
}));

vi.mock('react-native-reanimated', () => ({
  default: {
    FlatList: (props: FlatListCapture) => {
      mocks.flatListProps = props;
      // Virtualize to `initialNumToRender` just like FlatList's first window on mount.
      const limit = props.initialNumToRender ?? props.data.length;
      const slice = props.data.slice(0, limit);
      mocks.renderedCount = slice.length;
      return (
        <div data-testid="reorder-flatlist">
          {props.ListHeaderComponent}
          {slice.map((item, index) => (
            <div key={props.keyExtractor(item, index)}>{props.renderItem({ item, index })}</div>
          ))}
          {props.ListFooterComponent}
        </div>
      );
    },
    View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  },
  measure: () => null,
  scrollTo: vi.fn(),
  useAnimatedRef: () => ({ current: null }),
  useAnimatedScrollHandler: () => vi.fn(),
  useAnimatedStyle: () => ({}),
  useFrameCallback: () => ({ setActive: vi.fn(), isActive: false }),
  useSharedValue: <T,>(value: T) => ({ value }),
  withSpring: <T,>(value: T) => value,
}));

vi.mock('react-native-worklets', () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));

vi.mock('../material', () => ({
  appBar: { small: 64 },
  elevation: { level3: 6 },
  haptics: { dragStart: vi.fn(), gestureEnd: vi.fn(), segmentTick: vi.fn(), confirm: vi.fn() },
  motion: { spatial: { default: {}, fast: {} } },
  shape: { small: 8, medium: 12 },
  type: { bodyLargeEmphasized: {}, bodyMedium: {} },
  useM3Colors: () => ({
    onSurface: '#111', onSurfaceVariant: '#555', surfaceContainerHigh: '#eee', surfaceContainerHighest: '#ddd',
  }),
  withAlpha: (c: string) => c,
}));

vi.mock('../ui', () => ({
  Cover: () => null,
  Icon: () => null,
}));

afterEach(() => {
  cleanup();
  mocks.flatListProps = null;
  mocks.renderedCount = 0;
  mocks.panGestureCalls = 0;
  mocks.onMove.mockClear();
  mocks.onRemove.mockClear();
});

describe('ReorderRows', () => {
  it('virtualizes a 5,000-song playlist in Animated.FlatList instead of mounting all rows and gestures', () => {
    const tracks = Array.from({ length: 5000 }, (_, i) => track(`t-${i}`, null, { title: `Song ${i}` }));
    const itemIds = tracks.map((_, i) => `item-${i}`);
    const songs: SongListProps = {
      tracks,
      onPlay: vi.fn(),
      onTrackMenu: vi.fn(),
      playlist: { id: 'pl-1', itemIds, editing: true, onMove: mocks.onMove, onRemove: mocks.onRemove },
    };

    render(<ReorderRows songs={songs} scrollOffset={{ value: 0 } as never} bottomInset={80} />);

    expect(mocks.flatListProps).not.toBeNull();
    expect(mocks.flatListProps!.data).toHaveLength(5000);
    expect(mocks.renderedCount).toBe(14);
    expect(mocks.panGestureCalls).toBe(14);
    expect(mocks.flatListProps!.getItemLayout!(null, 100)).toEqual({ length: 64, offset: 6400, index: 100 });
  });

  it('supports removing items and moving items via TalkBack accessibility actions', () => {
    const tracks = [track('t-0', null, { title: 'First' }), track('t-1', null, { title: 'Second' })];
    const itemIds = ['item-0', 'item-1'];
    const songs: SongListProps = {
      tracks,
      onPlay: vi.fn(),
      onTrackMenu: vi.fn(),
      playlist: { id: 'pl-1', itemIds, editing: true, onMove: mocks.onMove, onRemove: mocks.onRemove },
    };

    const { getByLabelText, container } = render(
      <ReorderRows songs={songs} scrollOffset={{ value: 0 } as never} bottomInset={0} />,
    );

    fireEvent.click(getByLabelText('Remove First from the playlist'));
    expect(mocks.onRemove).toHaveBeenCalledWith('item-0');

    const handle = container.querySelector('[data-a11y="Move First"]')!;
    fireEvent.click(handle);
    expect(mocks.onMove).toHaveBeenCalledWith('item-0', 1);
  });
});
