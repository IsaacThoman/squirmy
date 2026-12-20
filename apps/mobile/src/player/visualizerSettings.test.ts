import { DEFAULT_VISUALIZER_MODE, VISUALIZER_MODES } from '@squirmy/visualizers';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, unknown>();
const writeSpy = vi.fn((name: string, value: unknown) => {
  stored.set(name, value);
});
const accounts: string[] = [];
const subscribedListeners: (() => void)[] = [];

vi.mock('../data/accountStorage', () => ({
  accountItem: (name: string, account: string) => {
    accounts.push(account);
    return {
      read: () => stored.get(name) ?? null,
      write: (value: unknown) => writeSpy(name, value),
    };
  },
}));

vi.mock('react', () => ({
  useSyncExternalStore: (subscribe: (listener: () => void) => () => void, get: () => unknown) => {
    const unsubscribe = subscribe(() => undefined);
    subscribedListeners.push(unsubscribe);
    return get();
  },
}));

describe('visualizer settings', () => {
  beforeEach(() => {
    stored.clear();
    accounts.length = 0;
    writeSpy.mockClear();
    while (subscribedListeners.length) subscribedListeners.pop()?.();
    vi.resetModules();
  });

  it('uses safe defaults and stores preferences on this device', async () => {
    const { useVisualizerSettings } = await import('./visualizerSettings');
    expect(useVisualizerSettings()).toEqual({
      mode: DEFAULT_VISUALIZER_MODE,
      ambientBackdrop: false,
      landscapeVisualizer: true,
      showLyrics: true,
    });
    expect(accounts).toEqual(['device']);
  });

  it('persists mode, ambient backdrop, landscape visualizer, and lyrics updates', async () => {
    const {
      getVisualizerSettings,
      setAmbientBackdrop,
      setLandscapeVisualizer,
      setVisualizerMode,
      setVisualizerShowLyrics,
      useVisualizerSettings,
    } = await import('./visualizerSettings');

    setVisualizerMode('studio-scope');
    setAmbientBackdrop(true);
    setLandscapeVisualizer(false);
    setVisualizerShowLyrics(false);

    const expected = {
      mode: 'studio-scope',
      ambientBackdrop: true,
      landscapeVisualizer: false,
      showLyrics: false,
    };
    expect(getVisualizerSettings()).toEqual(expected);
    expect(useVisualizerSettings()).toEqual(expected);
    expect(stored.get('visualizerSettings')).toEqual(expected);

    // Repeating an identical value does not trigger redundant storage writes.
    const writesBefore = writeSpy.mock.calls.length;
    setVisualizerMode('studio-scope');
    setAmbientBackdrop(true);
    expect(writeSpy).toHaveBeenCalledTimes(writesBefore);
  });

  it('cycles forward and backward through all 6 visualizer modes with wraparound', async () => {
    const { cycleVisualizerMode, getVisualizerSettings } = await import('./visualizerSettings');

    const forward: string[] = [];
    for (let i = 0; i < VISUALIZER_MODES.length; i++) {
      forward.push(cycleVisualizerMode(1));
    }
    expect(forward).toEqual([
      'feedback-warp',
      'studio-scope',
      'sonic-ridge',
      'harmonic-cymatics',
      'cover-stage',
      'liquid-aura',
    ]);
    expect(getVisualizerSettings().mode).toBe('liquid-aura');

    // Backward from the first mode wraps to the last mode.
    expect(cycleVisualizerMode(-1)).toBe('cover-stage');
    expect(cycleVisualizerMode(-1)).toBe('harmonic-cymatics');
    expect(getVisualizerSettings().mode).toBe('harmonic-cymatics');
  });

  it('reads previously saved settings after cache reset', async () => {
    stored.set('visualizerSettings', {
      mode: 'sonic-ridge',
      ambientBackdrop: true,
      landscapeVisualizer: false,
      showLyrics: false,
    });
    const { getVisualizerSettings, resetVisualizerSettingsCache } = await import('./visualizerSettings');
    expect(getVisualizerSettings()).toEqual({
      mode: 'sonic-ridge',
      ambientBackdrop: true,
      landscapeVisualizer: false,
      showLyrics: false,
    });

    stored.set('visualizerSettings', {
      mode: 'cover-stage',
      ambientBackdrop: false,
      landscapeVisualizer: true,
      showLyrics: true,
    });
    resetVisualizerSettingsCache();
    expect(getVisualizerSettings()).toEqual({
      mode: 'cover-stage',
      ambientBackdrop: false,
      landscapeVisualizer: true,
      showLyrics: true,
    });
  });

  it('falls back to defaults for invalid or partial stored values', async () => {
    const { parseVisualizerSettings } = await import('./visualizerSettings');

    expect(parseVisualizerSettings(null)).toEqual({
      mode: DEFAULT_VISUALIZER_MODE,
      ambientBackdrop: false,
      landscapeVisualizer: true,
      showLyrics: true,
    });
    expect(parseVisualizerSettings('bad')).toEqual({
      mode: DEFAULT_VISUALIZER_MODE,
      ambientBackdrop: false,
      landscapeVisualizer: true,
      showLyrics: true,
    });
    expect(parseVisualizerSettings({
      mode: 'nonexistent-mode',
      ambientBackdrop: 'yes',
      landscapeVisualizer: 0,
      showLyrics: null,
    })).toEqual({
      mode: DEFAULT_VISUALIZER_MODE,
      ambientBackdrop: false,
      landscapeVisualizer: true,
      showLyrics: true,
    });
    expect(parseVisualizerSettings({
      mode: 'harmonic-cymatics',
      ambientBackdrop: true,
      landscapeVisualizer: 'invalid',
    })).toEqual({
      mode: 'harmonic-cymatics',
      ambientBackdrop: true,
      landscapeVisualizer: true,
      showLyrics: true,
    });
  });
});
