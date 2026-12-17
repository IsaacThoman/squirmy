// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '../../test/render';

const read = vi.fn<() => unknown>(() => null);
const write = vi.fn();
const events = new Map<string, (value: boolean) => void>();
const playPause = vi.fn();
let current: string | null = null;
let remote: (event: { eventType: string }) => void;

vi.doMock('../data/accountStorage', () => ({ accountItem: () => ({ read, write }) }));
vi.doMock('../playback', () => ({ useCurrentTrackId: () => current, usePlaybackActions: () => ({ playPause }) }));
vi.doMock('react-native', () => ({
  useTVEventHandler: (handler: typeof remote) => { remote = handler; },
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => true,
    isDarkerSystemColorsEnabled: async () => true,
    isHighTextContrastEnabled: async () => { throw new Error('Unavailable on tvOS'); },
    addEventListener: (event: string, handler: (value: boolean) => void) => {
      events.set(event, handler);
      return { remove: () => events.delete(event) };
    },
  },
}));

const {
  clearFocusPlayTarget, setFocusPlayTarget, triggerFocusPlay,
  useBackgroundBlurSetting, useVibrantBackdropSetting, useIdleStageSetting, useLightsOut, useTvAccessibility,
} = await import('./appearance');
const { RemoteTransport } = await import('./player/RemoteTransport');

describe('TV appearance', () => {
  it('shares device settings between screens and keeps Lights Out in memory', () => {
    expect(read).not.toHaveBeenCalled();
    const settings = renderHook(() => ({
      blur: useBackgroundBlurSetting(), vibrant: useVibrantBackdropSetting(), idle: useIdleStageSetting(), dark: useLightsOut(),
    })).result;
    const player = renderHook(() => useBackgroundBlurSetting()).result;
    expect(settings.current.blur[0]).toBe(true);
    expect(settings.current.vibrant[0]).toBe(true);
    expect(settings.current.idle[0]).toBe('gallery');
    expect(settings.current.dark[0]).toBe(false);
    act(() => settings.current.dark[1](true));
    expect(settings.current.dark[0]).toBe(true);
    expect(write).not.toHaveBeenCalled();
    act(() => {
      settings.current.blur[1](false);
      settings.current.vibrant[1](false);
      settings.current.idle[1]('artist');
    });
    expect(player.current[0]).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenLastCalledWith({ blur: false, vibrant: false, idleStage: 'artist' });
  });

  it('restores appearance across launches and resets Lights Out', async () => {
    vi.resetModules();
    read.mockReturnValueOnce({ blur: false, vibrant: false, idleStage: 'artist' });
    const restored = await import('./appearance');
    const { result } = renderHook(() => [
      restored.useBackgroundBlurSetting()[0], restored.useVibrantBackdropSetting()[0],
      restored.useIdleStageSetting()[0], restored.useLightsOut()[0],
    ]);
    expect(result.current).toEqual([false, false, 'artist', false]);
  });

  it('shares native accessibility updates, including when a query is missing or rejects', async () => {
    const first = renderHook(useTvAccessibility);
    const second = renderHook(useTvAccessibility);
    await act(async () => {});
    expect(first.result.current).toEqual({ reduceMotion: true, increaseContrast: true, reduceTransparency: false });
    first.unmount();
    act(() => {
      events.get('reduceMotionChanged')!(false);
      events.get('reduceTransparencyChanged')!(true);
      events.get('invertColorsChanged')!(true);
      events.get('darkerSystemColorsChanged')!(false);
    });
    expect(second.result.current).toEqual({ reduceMotion: false, increaseContrast: true, reduceTransparency: true });
    act(() => events.get('invertColorsChanged')!(false));
    expect(second.result.current.increaseContrast).toBe(false);
    second.unmount();
    expect(events.size).toBe(0);
  });
});

describe('Play/Pause on a focused collection', () => {
  afterEach(() => {
    playPause.mockClear();
    clearFocusPlayTarget('first');
    clearFocusPlayTarget('second');
    current = null;
    vi.useRealTimers();
  });

  it('ignores a late blur from a previous tile and clears the target on blur', () => {
    const first = vi.fn();
    const second = vi.fn();
    setFocusPlayTarget('first', first);
    setFocusPlayTarget('second', second);
    clearFocusPlayTarget('first');
    expect(triggerFocusPlay()).toBe(true);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    clearFocusPlayTarget('second');
    expect(triggerFocusPlay()).toBe(false);
  });

  it('starts the focused collection once, then protects a loaded entry even without metadata', () => {
    vi.useFakeTimers();
    const play = vi.fn();
    setFocusPlayTarget('first', play);
    const { rerender } = renderHook(RemoteTransport);
    remote({ eventType: 'select' });
    expect(play).not.toHaveBeenCalled();
    remote({ eventType: 'playPause' });
    remote({ eventType: 'playPause' });
    expect(play).toHaveBeenCalledOnce();
    expect(playPause).not.toHaveBeenCalled();
    current = 'track';
    rerender();
    vi.advanceTimersByTime(400);
    remote({ eventType: 'playPause' });
    expect(playPause).toHaveBeenCalledOnce();
    expect(play).toHaveBeenCalledOnce();
  });

  it('leaves the remote action in charge when nothing has focus', () => {
    renderHook(RemoteTransport);
    remote({ eventType: 'playPause' });
    expect(playPause).toHaveBeenCalledOnce();
  });
});
