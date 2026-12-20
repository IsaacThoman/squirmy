// @vitest-environment jsdom
import type { SignalPath, TrackSummary } from '@squirmy/contracts';
import type { VisualizerModeId } from '@squirmy/visualizers';
import { act, cleanup, render } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  focused: true,
  playing: true,
  reduceMotion: false,
  ambientBackdrop: false,
  surfaceProps: [] as Record<string, unknown>[],
  lyricsData: null as { lines?: { startMs: number; text: string }[]; instrumental?: boolean } | null,
  sonicData: { bpm: 128, camelot: '9A', key: 'E minor' } as { bpm?: number; camelot?: string; key?: string } | undefined,
  tvHandler: null as ((event: { eventType: string }) => void) | null,
}));

vi.mock('react-native', () => {
  const host = (tag: string) => ({ children, ...rest }: { children?: ReactNode; [k: string]: unknown }) =>
    createElement(tag, { 'data-label': rest.accessibilityLabel as string | undefined }, children);
  class AnimatedValue {
    constructor(public value: number) {}
    setValue(next: number) { this.value = next; }
    stopAnimation(cb?: (value: number) => void) { cb?.(this.value); }
    interpolate() { return 0; }
  }
  const anim = (finishSync: boolean) => ({
    start: (cb?: (result: { finished: boolean }) => void) => {
      if (finishSync) cb?.({ finished: true });
    },
  });
  return {
    Animated: {
      Value: AnimatedValue,
      View: host('div'),
      Text: host('span'),
      timing: (_value: unknown, config?: { duration?: number }) => anim((config?.duration ?? 0) < 10_000),
      spring: () => anim(true),
      parallel: () => anim(true),
    },
    Easing: { linear: (v: number) => v },
    Platform: {
      OS: 'ios',
      isTV: true,
      select: <T,>(spec: { ios?: T; default?: T }) => spec.ios ?? spec.default,
    },
    StyleSheet: {
      absoluteFill: {},
      create: <T,>(styles: T) => styles,
    },
    Text: host('span'),
    View: host('div'),
    useTVEventHandler: (handler: (event: { eventType: string }) => void) => {
      mocks.tvHandler = handler;
    },
  };
});

vi.mock('react-native-reanimated', () => ({
  useReducedMotion: () => mocks.reduceMotion,
}));

vi.mock('expo-router', () => ({
  useIsFocused: () => mocks.focused,
}));

vi.mock('expo-image', () => ({
  Image: () => createElement('img', { 'data-testid': 'thumbhash-layer' }),
}));

vi.mock('../../backdrop', () => ({
  backdropImage: () => ({ uri: 'data:image/png;base64,thumb' }),
}));

vi.mock('../../data/color', () => ({ fallbackTint: '#111111' }));

vi.mock('../../native/VisualizerSurface', () => ({
  VisualizerSurface: (props: Record<string, unknown>) => {
    mocks.surfaceProps.push(props);
    return createElement('div', {
      'data-testid': 'visualizer-surface',
      'data-mode': String(props.mode),
      'data-ambient': String(Boolean(props.ambient)),
      'data-dim': String(props.overlayDim ?? 0),
    });
  },
}));

vi.mock('../../player/visualizerSettings', () => ({
  useVisualizerSettings: () => ({
    mode: 'liquid-aura' as VisualizerModeId,
    ambientBackdrop: mocks.ambientBackdrop,
    landscapeVisualizer: true,
    showLyrics: true,
  }),
}));

vi.mock('../../data/queries', () => ({
  useLyrics: () => ({ data: mocks.lyricsData }),
  useTrackSonic: () => ({ data: mocks.sonicData }),
}));

vi.mock('../../playback', () => ({
  useIsPlaying: () => mocks.playing,
  useLoading: () => 'none',
}));

vi.mock('../../ui', () => ({ Icon: () => null }));
vi.mock('../Artwork', () => ({
  Artwork: () => createElement('div', { 'data-testid': 'cover-stage-artwork' }),
}));
vi.mock('../ExplicitMark', () => ({ ExplicitMark: () => null }));
vi.mock('../NowIndicator', () => ({ NowIndicator: () => null }));
vi.mock('./Carousel', () => ({ coverMiddle: 432, coverSize: 524, sideLeft: 148 }));
vi.mock('./Lyrics', () => ({
  Lyrics: ({ track }: { track?: TrackSummary }) =>
    createElement('div', { 'data-testid': 'visualizer-lyrics' }, track?.title ?? ''),
}));

import { Animated } from 'react-native';
import { Ambience } from './Ambience';
import { useChrome } from './useChrome';
import { VisualizerStage } from './VisualizerStage';

const sampleTrack = {
  id: 'track-1',
  title: 'Midnight Signal',
  artistCredit: 'Signal Corps',
  durationMs: 210_000,
  hasLyrics: true,
  album: {
    id: 'album-1',
    title: 'Night Tape',
    artwork: { id: 'art-1', color: '#224466', thumbhash: 'abc' },
  },
} as unknown as TrackSummary;

const flacSignal = {
  trackId: 'track-1',
  source: { codec: 'flac', container: 'flac', bitrate: 1_411_000, sampleRate: 96_000, bitDepth: 24, channels: 2, lossless: true },
  delivery: { profile: 'original', transcoded: false, codec: 'flac', lossless: true, bitrate: 1_411_000, sampleRate: 96_000, bitDepth: 24 },
  normalization: { mode: 'off', applied: null, gainDb: null, targetLufs: -18 },
} as unknown as SignalPath;

describe('TV Ambience with Liquid Aura Backdrop', () => {
  afterEach(() => {
    cleanup();
    mocks.ambientBackdrop = false;
    mocks.reduceMotion = false;
    mocks.focused = true;
    mocks.surfaceProps = [];
  });

  it('keeps static rotating ThumbHash layers by default', () => {
    const screen = render(createElement(Ambience, { artwork: sampleTrack.album?.artwork, track: sampleTrack }));
    expect(screen.queryByTestId('visualizer-surface')).toBeNull();
    expect(screen.getAllByTestId('thumbhash-layer')).toHaveLength(2);
  });

  it('switches to ambient Liquid Aura VisualizerSurface when enabled and Reduce Motion is off', () => {
    mocks.ambientBackdrop = true;
    const screen = render(createElement(Ambience, { artwork: sampleTrack.album?.artwork, track: sampleTrack }));
    const surface = screen.getByTestId('visualizer-surface');
    expect(surface.getAttribute('data-mode')).toBe('liquid-aura');
    expect(surface.getAttribute('data-ambient')).toBe('true');
    expect(screen.queryAllByTestId('thumbhash-layer')).toHaveLength(0);
  });

  it('falls back to ThumbHash under Reduce Motion or when inactive behind full-screen visualizer', () => {
    mocks.ambientBackdrop = true;
    mocks.reduceMotion = true;
    const reduced = render(createElement(Ambience, { artwork: sampleTrack.album?.artwork, track: sampleTrack }));
    expect(reduced.queryByTestId('visualizer-surface')).toBeNull();
    cleanup();

    mocks.reduceMotion = false;
    const covered = render(createElement(Ambience, { artwork: sampleTrack.album?.artwork, track: sampleTrack, active: false }));
    expect(covered.queryByTestId('visualizer-surface')).toBeNull();
  });
});

describe('TV VisualizerStage', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.lyricsData = null;
    mocks.surfaceProps = [];
    mocks.reduceMotion = false;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const baseProps = () => ({
    mode: 'feedback-warp' as VisualizerModeId,
    track: sampleTrack,
    signal: flacSignal,
    deviceName: 'Living Room Pi',
    remote: true,
    focused: true,
    chrome: 'idle' as const,
    settled: new Animated.Value(0),
    shift: { x: new Animated.Value(0), y: new Animated.Value(0) },
    showLyrics: true,
    liveTelemetry: true,
    onLiveTelemetryChange: vi.fn(),
    lyricsHeight: 1040,
    bannerNonce: 1,
    status: null,
  });

  it('shows the translucent mode banner with Live sync and fades it out after 2.4 seconds', () => {
    const screen = render(createElement(VisualizerStage, baseProps()));
    expect(screen.container.textContent).toContain('Feedback Warp · 2/6');
    expect(screen.container.textContent).toContain('Live sync');

    act(() => { vi.advanceTimersByTime(2500); });
    expect(screen.container.textContent).not.toContain('Feedback Warp · 2/6');
  });

  it('renders Studio Scope monospace signal-path telemetry HUD', () => {
    const screen = render(createElement(VisualizerStage, {
      ...baseProps(),
      mode: 'studio-scope',
      bannerNonce: 0,
    }));
    expect(screen.container.textContent).toContain('FLAC · 96 kHz · 24-bit');
    expect(screen.container.textContent).toContain('128 BPM · 9A · E minor');
    expect(screen.container.textContent).toContain('Living Room Pi · LIVE SYNC');
  });

  it('frames cover artwork and title in Cover Stage and dims for lyrics only when lyrics exist', () => {
    const noLyrics = render(createElement(VisualizerStage, {
      ...baseProps(),
      mode: 'cover-stage',
      bannerNonce: 0,
    }));
    expect(noLyrics.getByTestId('cover-stage-artwork')).toBeDefined();
    expect(noLyrics.container.textContent).toContain('Midnight Signal');
    expect(noLyrics.queryByTestId('visualizer-lyrics')).toBeNull();
    expect(noLyrics.getByTestId('visualizer-surface').getAttribute('data-dim')).toBe('0');
    cleanup();

    mocks.lyricsData = { lines: [{ startMs: 1000, text: 'Hello' }] };
    const withLyrics = render(createElement(VisualizerStage, {
      ...baseProps(),
      mode: 'cover-stage',
      bannerNonce: 0,
    }));
    expect(withLyrics.getByTestId('visualizer-lyrics')).toBeDefined();
    expect(withLyrics.getByTestId('visualizer-surface').getAttribute('data-dim')).toBe('0.34');
  });
});

describe('TV useChrome ignoreWake', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.tvHandler = null;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('keeps controls idle when ignoreWake claims left/right events in visualizer mode, but wakes on up/select', () => {
    function Harness() {
      const { chrome } = useChrome(true, true, eventType => eventType === 'right' || eventType === 'swipeLeft');
      return createElement('div', { 'data-testid': 'chrome' }, chrome);
    }

    const screen = render(createElement(Harness));
    expect(screen.getByTestId('chrome').textContent).toBe('shown');

    act(() => { vi.advanceTimersByTime(6500); });
    expect(screen.getByTestId('chrome').textContent).toBe('idle');

    // Claimed left/right events stay idle without waking full chrome.
    act(() => { mocks.tvHandler?.({ eventType: 'right' }); });
    expect(screen.getByTestId('chrome').textContent).toBe('idle');
    act(() => { mocks.tvHandler?.({ eventType: 'swipeLeft' }); });
    expect(screen.getByTestId('chrome').textContent).toBe('idle');

    // Non-claimed events wake controls cleanly.
    act(() => { mocks.tvHandler?.({ eventType: 'up' }); });
    expect(screen.getByTestId('chrome').textContent).toBe('shown');
  });
});
