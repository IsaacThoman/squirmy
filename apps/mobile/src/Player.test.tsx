// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const reactions: Array<{ prepare: () => unknown; react: (cur: unknown, prev: unknown) => void; prev: unknown }> = [];
  const active = { value: false, get: () => active.value };
  const expanding = { value: false, get: () => expanding.value };
  const dragging = { value: false, get: () => dragging.value };
  const lead = { value: 0, get: () => lead.value };
  const follow = { value: 0, get: () => follow.value };
  const bubble = { value: null, get: () => bubble.value };
  return {
    passthrough: ({ children }: { children?: ReactNode }) => children ?? null,
    reactions,
    motion: { active, expanding, dragging, lead, follow, bubble },
    coverBackdrop: vi.fn(() => ({ colors: ['#111', '#222', '#333', '#444'], locations: [0, 0.38, 0.72, 1], glow: null })),
    useArtworkScheme: vi.fn(() => null),
    useTrackLyrics: vi.fn(),
    sliderMounts: 0,
    scrubberMounts: 0,
    triggerReactions() {
      for (const reaction of [...reactions]) {
        const next = reaction.prepare();
        reaction.react(next, reaction.prev);
        reaction.prev = next;
      }
    },
  };
});

vi.mock('expo-image', () => ({ Image: () => null }));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
vi.mock('expo-router', () => ({ usePathname: () => '/', useRouter: () => ({ push: vi.fn() }) }));
vi.mock('react-native', () => ({
  BackHandler: { addEventListener: () => ({ remove: vi.fn() }) },
  PixelRatio: { get: () => 1 },
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
  useWindowDimensions: () => ({ width: 400, height: 800, fontScale: 1 }),
  View: mocks.passthrough,
}));
vi.mock('react-native-gesture-handler', () => ({
  GestureDetector: mocks.passthrough,
  useCompetingGestures: () => ({}),
  usePanGesture: () => ({}),
}));
vi.mock('react-native-reanimated', () => ({
  default: { View: mocks.passthrough, Text: mocks.passthrough },
  Easing: { bezier: () => (t: number) => t },
  Extrapolation: { CLAMP: 'clamp' },
  FadeIn: { duration: () => ({ delay: () => ({ easing: () => ({}) }) }) },
  FadeOut: { duration: () => ({}) },
  LayoutAnimationConfig: mocks.passthrough,
  interpolate: (v: number) => v,
  interpolateColor: () => '#000',
  useAnimatedReaction: (prepare: () => unknown, react: (cur: unknown, prev: unknown) => void) => {
    const entry = { prepare, react, prev: null as unknown };
    mocks.reactions.push(entry);
  },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value, set(next: unknown) { this.value = next; }, get() { return this.value; } }),
  withDelay: (_d: number, v: unknown) => v,
  withSequence: (...v: unknown[]) => v[0],
  withTiming: (v: unknown) => v,
}));
vi.mock('react-native-safe-area-context', () => ({
  initialWindowMetrics: { insets: { top: 0, bottom: 0, left: 0, right: 0 } },
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock('react-native-worklets', () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => fn(...args),
}));
vi.mock('./data/artworkPreview', () => ({ useArtworkPreview: (a: unknown) => a }));
vi.mock('./backgroundColor', () => ({ useOverridesBackdrop: () => false }));
vi.mock('./library/heart', () => ({ heartColor: () => '#fff' }));
vi.mock('./material/layerAccess', () => ({ layerAccess: () => ({}) }));
vi.mock('./library/MaterialTab', () => ({ OfflineMark: () => null }));
vi.mock('./library/trackActionList', () => ({ trackLinks: () => [] }));
vi.mock('./library/trackActions', () => ({ useRunTrackAction: () => vi.fn() }));
vi.mock('./MiniPlayer', () => ({ MiniPlayerContent: () => null }));
vi.mock('./player/transition', () => ({
  grab: vi.fn(), progress: () => ({ lead: 0, follow: 0 }), settle: vi.fn(),
  sideInsets: () => ({ left: 0, right: 0 }), travel: () => 500,
  useBubbleVariants: () => [],
  usePlayerTransition: () => ({ motion: mocks.motion, close: vi.fn() }),
}));
vi.mock('./playback', () => ({
  useCurrentDurationMs: () => 180_000,
  useCurrentEntryId: () => 'entry-1',
  useCurrentFromAutoplay: () => false,
  useCurrentFromManual: () => false,
  useCurrentTrack: () => ({ id: 't1', title: 'Song', artistCredit: 'Artist', album: { id: 'a1', artwork: null } }),
  useIsPlaying: () => false,
  useLoading: () => 'none',
  usePlaybackActions: () => ({ playPause: vi.fn(), next: vi.fn(), previous: vi.fn(), seek: vi.fn(), setVolume: vi.fn(), toggleShuffle: vi.fn(), cycleRepeat: vi.fn() }),
  usePlaybackModes: () => ({ context: null, shuffle: false, repeat: 'off' }),
  usePlaybackOutput: () => ({ output: { id: 'o1', name: 'Phone', icon: 'speaker', reconnecting: false }, volume: 0.5, remote: false, detached: false }),
  usePlaybackSignal: () => null,
  usePlaybackSpeed: () => ({ available: false, rate: 1 }),
  usePositionClock: () => ({ at: 0, position: 0, rate: 0, duration: 180_000 }),
  usePositionEvery: () => 0,
  useSleepTimer: () => ({ canSet: false, label: null, spoken: null }),
  useSlowLoading: () => false,
}));
vi.mock('./player/SwipeArtwork', () => ({ PrefetchAhead: () => null, SwipeArtwork: () => null }));
vi.mock('./player/usePlaybackStatus', () => ({ usePlaybackStatus: () => null }));
vi.mock('./player/visibility', () => ({
  usePlayerSettled: () => false,
  usePlayerShown: () => mocks.motion.active.value,
}));
vi.mock('./player/transportModes', () => ({ useShowTransportModes: () => false }));
vi.mock('./player/volume', () => ({ useVolumeSlider: (v: number) => [v, vi.fn()] }));
vi.mock('./FormatPill', () => ({ FormatPill: () => null }));
vi.mock('../modules/audio-engine', () => ({ nativeVisualizer: () => null }));
vi.mock('./player/PhoneVisualizer', () => ({ PhoneVisualizer: () => null }));
vi.mock('../modules/now-playing', () => ({ PredictiveBack: null }));
vi.mock('./player/LyricsPage', () => ({ default: () => null }));
vi.mock('./player/useTrackLyrics', () => ({ useTrackLyrics: mocks.useTrackLyrics }));
vi.mock('./player/QueuePage', () => ({ default: () => null }));
vi.mock('./player/PlayPauseButton', () => ({ PlayPauseButton: () => null }));
vi.mock('./player/WavyScrubber', () => ({
  WavyScrubber: () => {
    mocks.scrubberMounts += 1;
    return null;
  },
}));
vi.mock('./player/PlaybackSheets', () => ({ PlaybackSpeedSheet: () => null, SleepTimerSheet: () => null, speedLabel: () => '1×' }));
vi.mock('./player/useCurrentTrackHeart', () => ({ useCurrentTrackHeart: () => ({ heart: { icon: 'heart', selected: false, label: 'Like', failed: false }, toggle: vi.fn() }) }));
vi.mock('./player/SwipeStrip', () => ({ useSkipSwipe: () => ({ gesture: {} }) }));
vi.mock('./material', () => {
  const colors = {
    surfaceContainer: '#111111', surfaceContainerHigh: '#222222', surfaceContainerHighest: '#333333',
    onSurface: '#FFFFFF', onSurfaceVariant: '#CCCCCC', primary: '#D0BCFF',
    secondaryContainer: '#332255', onSecondaryContainer: '#FFFFFF',
  };
  return {
    Button: () => null,
    ContentScheme: mocks.passthrough,
    DropdownMenu: () => null,
    haptics: { gestureEnd: vi.fn(), segmentTick: vi.fn(), toggleOn: vi.fn(), toggleOff: vi.fn() },
    IconButton: () => null,
    iconButtonSizes: { s: { height: 40, pressed: 8, widths: { wide: 52 } }, m: { height: 56, pressed: 12, widths: { narrow: 48, default: 56, wide: 72 } } },
    MenuAnchor: mocks.passthrough,
    Slider: () => {
      mocks.sliderMounts += 1;
      return null;
    },
    Text: mocks.passthrough,
    Touchable: mocks.passthrough,
    shape: { small: 8, medium: 12, extraLarge: 28, full: 999 },
    typeStyle: () => ({ fontSize: 16, lineHeight: 24 }),
    useArtworkScheme: mocks.useArtworkScheme,
    useChromeColors: () => colors,
    useM3Colors: () => colors,
    useM3Scheme: () => ({ colors, dark: true, source: 'wallpaper' }),
    useShowPlayerScheme: vi.fn(),
    useVolumeSliderColors: () => ({}),
    withAlpha: (c: string) => c,
  };
});
vi.mock('./player/backdrop', () => ({
  BackdropContext: ({ children }: { children?: ReactNode }) => children,
  backdropColorAt: () => '#111111',
  coverBackdrop: mocks.coverBackdrop,
  queueChroma: 0.68,
}));
vi.mock('./systemBack', () => ({ SystemBack: () => null }));
vi.mock('./ui', () => ({ Icon: () => null }));
vi.mock('./material/useTalkBackFocus', () => ({ useTalkBackFocus: () => ({ current: null }) }));
vi.mock('./theme', () => ({ useColors: () => ({}) }));

import Player from './Player';

afterEach(() => {
  cleanup();
  mocks.reactions.length = 0;
  mocks.motion.active.value = false;
  mocks.motion.expanding.value = false;
  mocks.coverBackdrop.mockClear();
  mocks.useArtworkScheme.mockClear();
  mocks.useTrackLyrics.mockClear();
  mocks.sliderMounts = 0;
  mocks.scrubberMounts = 0;
});

describe('Android Player lazy mount', () => {
  it('stays unmounted on cold launch until motion.active becomes true, and computes only the player backdrop on first open', () => {
    render(<Player />);
    expect(mocks.coverBackdrop).not.toHaveBeenCalled();
    expect(mocks.useArtworkScheme).not.toHaveBeenCalled();
    expect(mocks.useTrackLyrics).not.toHaveBeenCalled();
    expect(mocks.sliderMounts).toBe(0);
    expect(mocks.scrubberMounts).toBe(0);

    // Expanding the mini-player mounts NowPlaying and computes only the primary coverBackdrop.
    act(() => {
      mocks.motion.active.value = true;
      mocks.motion.expanding.value = true;
      mocks.triggerReactions();
    });
    expect(mocks.coverBackdrop).toHaveBeenCalledTimes(1);
    expect(mocks.useArtworkScheme).toHaveBeenCalled();
    expect(mocks.sliderMounts).toBe(1);
    expect(mocks.scrubberMounts).toBe(1);
    expect(mocks.useTrackLyrics).toHaveBeenCalledWith(expect.objectContaining({ id: 't1' }));
  });
});
