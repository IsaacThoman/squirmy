// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type HostProps = { style?: { width?: number }; ignoreSafeArea?: string; children?: ReactNode };
type Modifier = { $type: string; params?: unknown };
type RecordedButton = { symbol: string; label: string; width?: number; color?: string; selected?: boolean; onPress?: () => void };

const recordedHosts: HostProps[] = [];
const recordedHStacks: { modifiers: Modifier[] }[] = [];
const recordedButtons: RecordedButton[] = [];
const mocks = vi.hoisted(() => ({
  scheme: 'dark' as 'dark' | 'light',
  heart: { icon: 'heart.fill' as const, label: 'Remove Trying on Shoes from library', selected: true, failed: false },
  hostControls: false,
  loading: 'none',
  status: null as { message: string; detail?: string } | null,
  playPause: vi.fn(),
  report: vi.fn(),
}));

vi.mock('@expo/ui/swift-ui', () => ({
  Host: (props: HostProps) => {
    recordedHosts.push(props);
    return <div data-testid="button-host">{props.children}</div>;
  },
  HStack: ({ children, modifiers = [] }: { children?: ReactNode; modifiers?: Modifier[] }) => {
    recordedHStacks.push({ modifiers });
    return <div>{children}</div>;
  },
}));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  frame: (params?: unknown) => ({ $type: 'frame', params }),
}));
vi.mock('expo-symbols', () => ({ SymbolView: () => null }));
vi.mock('react-native', () => ({
  AccessibilityInfo: {
    isDarkerSystemColorsEnabled: () => Promise.resolve(false),
    isReduceTransparencyEnabled: () => Promise.resolve(false),
    addEventListener: () => ({ remove: () => undefined }),
  },
  Platform: { OS: 'ios', isTV: false },
  Pressable: ({ children, accessibilityLabel }: { children?: ReactNode; accessibilityLabel?: string }) => <button aria-label={accessibilityLabel}>{children}</button>,
  StyleSheet: { create: <T,>(styles: T) => styles },
  useColorScheme: () => mocks.scheme,
  useWindowDimensions: () => ({ width: 1180, height: 820, scale: 2, fontScale: 1 }),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock('react-native-reanimated', () => ({
  default: { View: ({ children }: { children?: ReactNode }) => <div>{children}</div> },
  useAnimatedStyle: () => ({}),
}));
vi.mock('../../modules/now-playing', () => ({ default: {} }));
vi.mock('../native/Controls', () => ({
  IconButton: (props: RecordedButton) => {
    recordedButtons.push({ symbol: props.symbol, label: props.label, width: props.width, color: props.color, selected: props.selected, onPress: props.onPress });
    return null;
  },
}));
vi.mock('../playback', () => ({
  useHostControls: () => mocks.hostControls,
  useLoading: () => mocks.loading,
  useCurrentEntryId: () => 'entry-1',
  useCurrentTrack: () => ({
    id: 'track-1',
    title: 'Trying on Shoes',
    artistCredit: 'Tate McRae',
    album: { artwork: null },
  }),
  useIsPlaying: () => true,
  usePlaybackActions: () => ({ playPause: mocks.playPause }),
  usePlaybackOutput: () => ({ kind: 'local' }),
}));
vi.mock('./design', () => ({ holdFeedback: vi.fn(), selectionFeedback: vi.fn() }));
vi.mock('./destination', () => ({
  playbackDestination: () => ({ icon: 'airplayaudio', label: 'Playing on This iPad', away: false }),
  playbackDestinationAccessibility: () => ({}),
  playbackRoutePicker: () => null,
  showRoutePickerFrom: vi.fn(),
}));
vi.mock('./useAudioRoute', () => ({ useAudioRoute: () => null }));
vi.mock('./useCurrentTrackHeart', () => ({ useCurrentTrackHeart: () => ({ heart: mocks.heart, toggle: vi.fn() }) }));
vi.mock('./loading', () => ({ playPauseLabel: () => 'Pause', STILL_LOADING_LABEL: 'Still loading…' }));
vi.mock('../ui', () => ({ Cover: () => null }));
vi.mock('./transition', () => ({
  miniCoverSize: () => 40,
  usePlayerTransition: () => ({ motion: { active: { value: false }, bubble: { value: null } } }),
}));
vi.mock('./usePlaybackStatus', () => ({
  playbackStatus: { report: mocks.report },
  useStatusLines: () => ({ line: mocks.status }),
}));
vi.mock('./MarqueeTitle.ios', () => ({ miniTitleInset: 7, MarqueeTitle: ({ title }: { title: string }) => <span>{title}</span> }));
vi.mock('./SwipeTitles', () => ({
  skipActions: () => ({}),
  SwipeTitles: ({ currentTitle }: { currentTitle: ReactNode }) => currentTitle,
  useSkipNeighbours: () => ({ previous: null, next: null }),
}));

const { palettesFor } = await import('../theme');
const { MiniPlayerContent } = await import('./MiniPlayerContent.ios');

describe('MiniPlayerContent (iOS)', () => {
  afterEach(cleanup);

  beforeEach(() => {
    recordedHosts.length = 0;
    recordedHStacks.length = 0;
    recordedButtons.length = 0;
    mocks.scheme = 'dark';
    mocks.heart = { icon: 'heart.fill', label: 'Remove Trying on Shoes from library', selected: true, failed: false };
    mocks.hostControls = false;
    mocks.loading = 'none';
    mocks.status = null;
    mocks.playPause.mockReset();
    mocks.report.mockReset();
  });

  it('ignores both container and keyboard safe areas so the software keyboard does not shift content inside the tab accessory', () => {
    render(<MiniPlayerContent native />);
    expect(recordedHosts).toHaveLength(1);
    expect(recordedHosts[0]?.ignoreSafeArea).toBe('all');
    expect(recordedHStacks[0]?.modifiers).toContainEqual({ $type: 'frame', params: { maxHeight: Infinity } });
  });

  it('ignores all safe areas in compact inline mode as well', () => {
    render(<MiniPlayerContent native compact />);
    expect(recordedHosts).toHaveLength(1);
    expect(recordedHosts[0]?.ignoreSafeArea).toBe('all');
  });

  it('keeps the heart and play controls 44 points wide, including compact playback', () => {
    const player = render(<MiniPlayerContent native />);
    expect(recordedButtons.find(button => button.symbol === 'heart.fill')?.width).toBe(44);
    expect(recordedButtons.find(button => button.symbol === 'pause.fill')?.width).toBe(44);
    recordedButtons.length = 0;
    player.rerender(<MiniPlayerContent native compact />);
    expect(recordedButtons.find(button => button.symbol === 'pause.fill')?.width).toBe(44);
  });

  it('keeps the artist in the spoken label in compact mode, with slow loading or the full playback notice', () => {
    const view = render(<MiniPlayerContent native compact />);
    const label = 'Open Now Playing, Trying on Shoes, Tate McRae';
    expect(view.getByRole('button', { name: label })).toBeTruthy();
    mocks.loading = 'slow';
    view.rerender(<MiniPlayerContent native compact />);
    expect(view.getByRole('button', { name: `${label}, Still loading…` })).toBeTruthy();
    mocks.status = { message: 'Added to queue', detail: 'Blue Hour' };
    view.rerender(<MiniPlayerContent native compact />);
    expect(view.getByRole('button', { name: `${label}, Added to queue. Blue Hour` })).toBeTruthy();
  });

  it('keeps the title outside the fixed button frame as the tab bar minimizes', () => {
    const { getByText, rerender } = render(<MiniPlayerContent native />);
    expect(getByText('Trying on Shoes').closest('[data-testid="button-host"]')).toBeNull();
    expect(recordedHosts[0]?.style?.width).toBe(88);
    rerender(<MiniPlayerContent native compact />);
    expect(getByText('Trying on Shoes').closest('[data-testid="button-host"]')).toBeNull();
    expect(recordedHosts.at(-1)?.style?.width).toBe(44);
  });

  it('uses the cover/glass liked token in dark mode to match Now Playing, the queue and collection pages', () => {
    render(<MiniPlayerContent native />);
    const heart = recordedButtons.find(button => button.symbol === 'heart.fill');
    expect(heart?.color).toBe(palettesFor(false, false).darkArtwork.liked);
    expect(heart?.color).toBe('#CBC1FF');
  });

  it('uses the cover/glass liked token in light mode to match collection pages and NavGroup', () => {
    mocks.scheme = 'light';
    render(<MiniPlayerContent native />);
    const heart = recordedButtons.find(button => button.symbol === 'heart.fill');
    expect(heart?.color).toBe(palettesFor(false, false).lightArtwork.liked);
    expect(heart?.color).toBe('#523C94');
  });

  it('uses the plain text color when unliked and danger color on failure', () => {
    mocks.heart = { icon: 'heart' as never, label: 'Save Trying on Shoes to library', selected: false, failed: false };
    render(<MiniPlayerContent native />);
    expect(recordedButtons.find(button => button.symbol === 'heart')?.color).toBe(palettesFor(false, false).dark.text);

    recordedButtons.length = 0;
    mocks.heart = { icon: 'exclamationmark.circle' as never, label: 'Failed', selected: false, failed: true };
    render(<MiniPlayerContent native />);
    expect(recordedButtons.find(button => button.symbol === 'exclamationmark.circle')?.color).toBe(palettesFor(false, false).dark.danger);
  });

  it('reports host-only notice instead of toggling play/pause while following a Listen Together session', () => {
    mocks.hostControls = true;
    render(<MiniPlayerContent native />);
    const playButton = recordedButtons.find(button => button.symbol === 'pause.fill');
    playButton?.onPress?.();
    expect(mocks.playPause).not.toHaveBeenCalled();
    expect(mocks.report).toHaveBeenCalledWith({ message: 'Only the host controls playback.' });
  });
});
