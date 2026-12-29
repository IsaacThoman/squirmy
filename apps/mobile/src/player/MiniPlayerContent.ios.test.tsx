// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type HostProps = { style?: { width?: number; height?: number }; ignoreSafeArea?: string; children?: ReactNode };
type Modifier = { $type: string; params?: unknown };
type RecordedButton = { symbol: string; label: string; size?: number; width?: number; color?: string; selected?: boolean; onPress?: () => void };
type RecordedSymbol = { name: string; size?: number; color?: string };
type RecordedPressable = Record<string, unknown>;
type RecordedView = Record<string, unknown>;

const recordedHosts: HostProps[] = [];
const recordedHStacks: { modifiers: Modifier[] }[] = [];
const recordedButtons: RecordedButton[] = [];
const recordedSymbols: RecordedSymbol[] = [];
const recordedPressables: RecordedPressable[] = [];
const recordedViews: RecordedView[] = [];
const recordedSubtitleStyles: { color?: string }[] = [];
const mocks = vi.hoisted(() => ({
  scheme: 'dark' as 'dark' | 'light',
  heart: { icon: 'heart.fill' as const, label: 'Remove Trying on Shoes from library', selected: true, failed: false },
  loading: 'none',
  status: null as { message: string; detail?: string } | null,
  playPause: vi.fn(),
  showRoutePicker: vi.fn(async () => {}),
  playbackOutput: {
    output: { id: 'this-iphone', name: 'This iPhone', icon: 'iphone', active: true, canPlay: true, isThisDevice: true, reconnecting: null, subtitle: 'Playing' },
    volume: 1,
    remote: false,
    detached: false,
  },
  route: null as { icon: string; name: string } | null,
  outputButtonActions: { tap: 'devices' as 'devices' | 'airplay' | 'none', longPress: 'airplay' as 'devices' | 'airplay' | 'none' },
}));

vi.mock('../accentColor', () => ({ useAccentColor: () => 'purple' }));
vi.mock('../backgroundColor', () => ({ useBackgroundColor: () => ({ color: 'default', overrideBackdrop: false }), useOverridesBackdrop: () => false }));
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
vi.mock('react-native', () => ({
  AccessibilityInfo: {
    isDarkerSystemColorsEnabled: () => Promise.resolve(false),
    isReduceTransparencyEnabled: () => Promise.resolve(false),
    addEventListener: () => ({ remove: () => undefined }),
  },
  Platform: { OS: 'ios', isTV: false },
  Pressable: ({ children, ...rest }: { children?: ReactNode; [key: string]: unknown }) => {
    recordedPressables.push(rest);
    return <button aria-label={rest.accessibilityLabel as string | undefined}>{children}</button>;
  },
  StyleSheet: { create: <T,>(styles: T) => styles },
  useColorScheme: () => mocks.scheme,
  useWindowDimensions: () => ({ width: 1180, height: 820, scale: 2, fontScale: 1 }),
  View: ({ children, ...rest }: { children?: ReactNode; [key: string]: unknown }) => {
    recordedViews.push(rest);
    return <div>{children}</div>;
  },
}));
vi.mock('react-native-reanimated', () => ({
  default: { View: ({ children }: { children?: ReactNode }) => <div>{children}</div> },
  useAnimatedStyle: () => ({}),
}));
vi.mock('../../modules/now-playing', () => ({ default: { showRoutePicker: mocks.showRoutePicker } }));
vi.mock('../native/Controls', () => ({
  IconButton: (props: RecordedButton) => {
    recordedButtons.push({ symbol: props.symbol, label: props.label, size: props.size, width: props.width, color: props.color, selected: props.selected, onPress: props.onPress });
    return null;
  },
  Symbol: (props: RecordedSymbol) => {
    recordedSymbols.push({ name: props.name, size: props.size, color: props.color });
    return null;
  },
}));
vi.mock('../playback', () => ({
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
  usePlaybackOutput: () => mocks.playbackOutput,
}));
vi.mock('./design', () => ({ holdFeedback: vi.fn(), selectionFeedback: vi.fn() }));
vi.mock('./outputButtonActions', () => ({
  useOutputButtonActions: () => mocks.outputButtonActions,
}));
vi.mock('./useAudioRoute', () => ({ useAudioRoute: () => mocks.route }));
vi.mock('./useCurrentTrackHeart', () => ({ useCurrentTrackHeart: () => ({ heart: mocks.heart, toggle: vi.fn() }) }));
vi.mock('./loading', () => ({ playPauseLabel: () => 'Pause', STILL_LOADING_LABEL: 'Still loading…' }));
vi.mock('../ui', () => ({ Cover: () => null }));
vi.mock('./transition', () => ({
  miniCoverSize: () => 40,
  usePlayerTransition: () => ({ motion: { active: { value: false }, bubble: { value: null } } }),
}));
vi.mock('./usePlaybackStatus', () => ({
  useStatusLines: () => ({ line: mocks.status }),
}));
vi.mock('./MarqueeTitle.ios', () => ({ miniTitleInset: 7, MarqueeTitle: ({ title }: { title: string }) => <span>{title}</span> }));
vi.mock('./SwipeTitles', () => ({
  skipActions: () => ({}),
  SwipeTitles: ({ currentTitle, subtitleStyle }: { currentTitle: ReactNode; subtitleStyle: object[] }) => {
    recordedSubtitleStyles.push(Object.assign({}, ...subtitleStyle) as { color?: string });
    return currentTitle;
  },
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
    recordedSymbols.length = 0;
    recordedPressables.length = 0;
    recordedViews.length = 0;
    recordedSubtitleStyles.length = 0;
    mocks.scheme = 'dark';
    mocks.heart = { icon: 'heart.fill', label: 'Remove Trying on Shoes from library', selected: true, failed: false };
    mocks.loading = 'none';
    mocks.status = null;
    mocks.playPause.mockReset();
    mocks.showRoutePicker.mockReset();
    mocks.playbackOutput = {
      output: { id: 'this-iphone', name: 'This iPhone', icon: 'iphone', active: true, canPlay: true, isThisDevice: true, reconnecting: null, subtitle: 'Playing' },
      volume: 1,
      remote: false,
      detached: false,
    };
    mocks.route = null;
    mocks.outputButtonActions = { tap: 'devices', longPress: 'airplay' };
  });

  it('ignores both container and keyboard safe areas so the software keyboard does not shift content inside the tab accessory', () => {
    render(<MiniPlayerContent native />);
    expect(recordedHosts).toHaveLength(2);
    expect(recordedHosts.every(host => host.ignoreSafeArea === 'all')).toBe(true);
    expect(recordedHStacks).toContainEqual({ modifiers: [{ $type: 'frame', params: { width: 44, height: 44 } }] });
    expect(recordedHStacks).toContainEqual({ modifiers: [{ $type: 'frame', params: { maxHeight: Infinity } }] });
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
    expect(recordedHosts.map(host => host.style?.width)).toEqual([44, 88]);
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

  it.each(['dark', 'light'] as const)('draws the artist in the primary text color in %s mode, readable on the glass over any cover', (scheme) => {
    mocks.scheme = scheme;
    render(<MiniPlayerContent native />);
    expect(recordedSubtitleStyles.at(-1)?.color).toBe(palettesFor(false, false)[scheme].text);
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

  it('toggles playback directly from the mini player', () => {
    render(<MiniPlayerContent native />);
    const playButton = recordedButtons.find(button => button.symbol === 'pause.fill');
    playButton?.onPress?.();
    expect(mocks.playPause).toHaveBeenCalledOnce();
  });

  it('draws the active playback device icon with SwiftUI Symbol at the same size as the heart beside it', () => {
    render(<MiniPlayerContent native />);
    const heart = recordedButtons.find(button => button.symbol === 'heart.fill');
    expect(recordedSymbols).toEqual([{ name: 'iphone', size: heart?.size, color: palettesFor(false, false).dark.text }]);

    recordedSymbols.length = 0;
    mocks.route = { icon: 'airplay.audio', name: 'Kitchen' };
    render(<MiniPlayerContent native />);
    expect(recordedSymbols).toEqual([{ name: 'airplay.audio', size: 19, color: palettesFor(false, false).dark.text }]);

    recordedSymbols.length = 0;
    mocks.route = { icon: 'airpods.pro', name: 'Isa’s AirPods Pro' };
    render(<MiniPlayerContent native />);
    expect(recordedSymbols).toEqual([{ name: 'airpods.pro', size: 19, color: palettesFor(false, false).dark.text }]);

    recordedSymbols.length = 0;
    mocks.playbackOutput = {
      output: { id: 'mac', name: 'MacBook Air', icon: 'laptopcomputer', active: true, canPlay: true, isThisDevice: false, reconnecting: null, subtitle: 'Playing' },
      volume: 1,
      remote: true,
      detached: false,
    };
    render(<MiniPlayerContent native />);
    expect(recordedSymbols).toEqual([{ name: 'laptopcomputer', size: 19, color: palettesFor(false, false).dark.accent }]);
  });

  it('applies configured tap and long-press output button actions to the pill destination button', () => {
    const onDevices = vi.fn();
    render(<MiniPlayerContent native onDevices={onDevices} />);

    const destination = recordedPressables.find(p => p.accessibilityLabel === 'Playing on This iPhone');
    expect(destination).toMatchObject({
      accessibilityRole: 'button',
      accessibilityHint: 'Opens Playback Device',
      accessibilityActions: [{ name: 'airplay', label: 'AirPlay and Bluetooth' }],
      delayLongPress: 400,
    });
    (destination?.onPress as (() => void) | undefined)?.();
    expect(onDevices).toHaveBeenCalledOnce();
    expect(mocks.showRoutePicker).not.toHaveBeenCalled();

    (destination?.onLongPress as (() => void) | undefined)?.();
    expect(mocks.showRoutePicker).toHaveBeenCalledOnce();

    // Swapped: tap opens AirPlay, long press opens Squirmy Playback Menu.
    recordedPressables.length = 0;
    onDevices.mockReset();
    mocks.showRoutePicker.mockReset();
    mocks.outputButtonActions = { tap: 'airplay', longPress: 'devices' };
    render(<MiniPlayerContent native onDevices={onDevices} />);
    const swapped = recordedPressables.find(p => p.accessibilityLabel === 'Playing on This iPhone');
    expect(swapped).toMatchObject({
      accessibilityRole: 'button',
      accessibilityHint: 'Chooses AirPlay or Bluetooth',
      accessibilityActions: [{ name: 'devices', label: 'Playback Devices' }],
    });
    (swapped?.onPress as (() => void) | undefined)?.();
    expect(mocks.showRoutePicker).toHaveBeenCalledOnce();
    expect(onDevices).not.toHaveBeenCalled();
    (swapped?.onLongPress as (() => void) | undefined)?.();
    expect(onDevices).toHaveBeenCalledOnce();
  });

  it('handles single-gesture, disabled, and remote fallback states on the pill destination button', () => {
    const onDevices = vi.fn();

    // Tap only: claims holds as a no-op so releasing never fires tap.
    mocks.outputButtonActions = { tap: 'devices', longPress: 'none' };
    render(<MiniPlayerContent native onDevices={onDevices} />);
    const tapOnly = recordedPressables.find(p => p.accessibilityLabel === 'Playing on This iPhone');
    expect(tapOnly?.onPress).toBeTypeOf('function');
    expect(tapOnly?.onLongPress).toBeTypeOf('function');
    expect(tapOnly?.accessibilityActions).toBeUndefined();
    (tapOnly?.onLongPress as (() => void) | undefined)?.();
    expect(onDevices).not.toHaveBeenCalled();
    (tapOnly?.onPress as (() => void) | undefined)?.();
    expect(onDevices).toHaveBeenCalledOnce();

    // Long press only: tap is unset and VoiceOver describes touch-and-hold.
    recordedPressables.length = 0;
    mocks.showRoutePicker.mockReset();
    mocks.outputButtonActions = { tap: 'none', longPress: 'airplay' };
    render(<MiniPlayerContent native onDevices={onDevices} />);
    const holdOnly = recordedPressables.find(p => p.accessibilityLabel === 'Playing on This iPhone');
    expect(holdOnly?.onPress).toBeUndefined();
    expect(holdOnly?.onLongPress).toBeTypeOf('function');
    expect(holdOnly).toMatchObject({
      accessibilityRole: 'button',
      accessibilityHint: 'Touch and hold to choose AirPlay or Bluetooth',
      accessibilityActions: [{ name: 'airplay', label: 'AirPlay and Bluetooth' }],
    });
    (holdOnly?.onLongPress as (() => void) | undefined)?.();
    expect(mocks.showRoutePicker).toHaveBeenCalledOnce();

    // Both disabled: renders plain text view with no pressable handlers.
    recordedPressables.length = 0;
    recordedViews.length = 0;
    mocks.outputButtonActions = { tap: 'none', longPress: 'none' };
    render(<MiniPlayerContent native onDevices={onDevices} />);
    expect(recordedPressables.find(p => p.accessibilityLabel === 'Playing on This iPhone')).toBeUndefined();
    expect(recordedViews.find(v => v.accessibilityLabel === 'Playing on This iPhone')).toMatchObject({
      accessible: true,
      accessibilityRole: 'text',
      accessibilityHint: undefined,
      accessibilityActions: undefined,
    });

    // Remote playback falls back from airplay to devices.
    recordedPressables.length = 0;
    onDevices.mockReset();
    mocks.showRoutePicker.mockReset();
    mocks.outputButtonActions = { tap: 'airplay', longPress: 'airplay' };
    mocks.playbackOutput = {
      output: { id: 'mac', name: 'MacBook Air', icon: 'laptopcomputer', active: true, canPlay: true, isThisDevice: false, reconnecting: null, subtitle: 'Playing' },
      volume: 1,
      remote: true,
      detached: false,
    };
    render(<MiniPlayerContent native onDevices={onDevices} />);
    const remoteButton = recordedPressables.find(p => p.accessibilityLabel === 'Playing on MacBook Air');
    expect(remoteButton).toMatchObject({
      accessibilityRole: 'button',
      accessibilityHint: 'Opens Playback Device',
      accessibilityActions: undefined,
    });
    (remoteButton?.onPress as (() => void) | undefined)?.();
    expect(onDevices).toHaveBeenCalledOnce();
    expect(mocks.showRoutePicker).not.toHaveBeenCalled();
  });
});
