// @vitest-environment jsdom
import { milkdropPreset } from '@squirmy/client-core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { readView, useNowPlayingView } from './viewSetting';

const storage = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn(), writeAsync: vi.fn() }));
const settings = vi.hoisted(() => ({
  setVisualizerSettings: vi.fn(),
  useVisualizerSettings: vi.fn(() => ({
    backdrop: false, mode: 'liquid', presetId: '', autoCycle: true, cycleSeconds: 30, cycleSource: 'all', randomize: false,
  })),
}));
const userQueries = vi.hoisted(() => ({
  likedMilkdropPresets: [] as string[],
  mutate: vi.fn(),
}));
vi.mock('../../data/accountStorage', () => ({ accountItem: () => storage }));
vi.mock('../../player/visualizerSettings', () => settings);
vi.mock('../../data/queries', () => ({
  useUserSettings: () => ({ data: { likedMilkdropPresets: userQueries.likedMilkdropPresets } }),
  useUpdateSettings: () => ({ mutate: userQueries.mutate }),
}));

afterEach(() => {
  userQueries.likedMilkdropPresets = [];
  cleanup();
  vi.clearAllMocks();
});

it('recovers the panel from old Apple TV settings', () => {
  expect(readView('visualizerLyrics').panel).toBe('lyrics');
  expect(readView('visualizer').panel).toBe('none');
  expect(readView('queue').panel).toBe('queue');
  expect(readView('lyrics').panel).toBe('lyrics');
  expect(readView(null).panel).toBe('none');
});

it('checks stored artwork and pane choices independently', () => {
  expect(readView({ panel: 'both', artwork: 'compact' })).toEqual({ panel: 'lyrics', artwork: 'compact' });
  expect(readView({ panel: 'grid', artwork: 'hidden' })).toEqual({ panel: 'none', artwork: 'hidden' });
  expect(readView({ panel: 'queue', artwork: 3 })).toEqual({ panel: 'queue', artwork: undefined });
  expect(readView({ panel: 'none', code: true }).code).toBe(true);
  expect(readView({ panel: 'none', code: 'yes' }).code).toBeUndefined();
});

it('migrates an old Liquid view only once, so turning it off survives the next visit', () => {
  storage.read.mockReturnValueOnce('visualizerLyrics');
  const first = renderHook(useNowPlayingView);
  expect(first.result.current.view).toEqual({ panel: 'lyrics' });
  expect(settings.setVisualizerSettings).toHaveBeenCalledWith({ backdrop: true });
  expect(storage.write).toHaveBeenCalledWith({ panel: 'lyrics' });
  first.unmount();
  storage.read.mockReturnValueOnce(storage.write.mock.calls[0]![0]);
  renderHook(useNowPlayingView);
  expect(settings.setVisualizerSettings).toHaveBeenCalledTimes(1);
});

it('saves artwork and panels without changing the Liquid setting', () => {
  const { result } = renderHook(useNowPlayingView);
  const choice = { panel: 'queue', artwork: 'compact' } as const;
  act(() => result.current.setView(choice));
  expect(storage.write).toHaveBeenCalledWith(choice);
  expect(settings.setVisualizerSettings).not.toHaveBeenCalled();
  act(() => result.current.toggleLiquid());
  expect(settings.setVisualizerSettings).toHaveBeenCalledWith({ backdrop: true });
  expect(result.current.view).toEqual(choice);
});

it('switches the mode, wraps the catalog, syncs liked presets and cycles sequentially or randomized', () => {
  const presetId = milkdropPreset(0).id;
  const likedA = milkdropPreset(5);
  const likedB = milkdropPreset(12);
  userQueries.likedMilkdropPresets = [likedB.id, likedA.id];
  settings.useVisualizerSettings.mockReturnValue({
    backdrop: true, mode: 'milkdrop', presetId, autoCycle: true, cycleSeconds: 30, cycleSource: 'all', randomize: false,
  });
  const { result, rerender } = renderHook(useNowPlayingView);
  result.current.setMode('milkdrop');
  expect(settings.setVisualizerSettings).toHaveBeenLastCalledWith({ mode: 'milkdrop', backdrop: true });
  result.current.prevPreset();
  expect(settings.setVisualizerSettings).toHaveBeenLastCalledWith({ presetId: milkdropPreset(99).id });
  result.current.nextPreset();
  expect(settings.setVisualizerSettings).toHaveBeenLastCalledWith({ presetId: milkdropPreset(1).id });
  result.current.cycleNextPreset();
  expect(settings.setVisualizerSettings).toHaveBeenLastCalledWith({ presetId: milkdropPreset(1).id });
  result.current.randomPreset();
  expect(settings.setVisualizerSettings.mock.lastCall?.[0].presetId).not.toBe(presetId);
  result.current.toggleAutoCycle();
  expect(settings.setVisualizerSettings).toHaveBeenLastCalledWith({ autoCycle: false });
  result.current.toggleRandomize();
  expect(settings.setVisualizerSettings).toHaveBeenLastCalledWith({ randomize: true });

  // Switching to liked jumps immediately to the first liked preset when current is not liked.
  result.current.setCycleSource('liked');
  expect(settings.setVisualizerSettings).toHaveBeenLastCalledWith({ cycleSource: 'liked', presetId: likedA.id });

  // Toggling liked writes back through synced UserSettings.
  result.current.toggleLiked(presetId);
  expect(userQueries.mutate).toHaveBeenLastCalledWith({ likedMilkdropPresets: [likedB.id, likedA.id, presetId] });

  // Cycling in liked mode stays inside liked presets.
  settings.useVisualizerSettings.mockReturnValue({
    backdrop: true, mode: 'milkdrop', presetId: likedA.id, autoCycle: true, cycleSeconds: 30, cycleSource: 'liked', randomize: false,
  });
  rerender();
  result.current.cycleNextPreset();
  expect(settings.setVisualizerSettings).toHaveBeenLastCalledWith({ presetId: likedB.id });
  expect(storage.write).not.toHaveBeenCalled();
});

it('sanitizes older device settings and saves non-default MilkDrop choices with the existing sync offset', async () => {
  storage.read.mockReturnValueOnce({
    mode: 'retired', presetId: 'unknown', autoCycle: null, cycleSeconds: -3, cycleSource: 'featured', randomize: 'yes', syncOffsetMs: -25,
  });
  const real = await vi.importActual<typeof import('../../player/visualizerSettings')>('../../player/visualizerSettings');
  const { result } = renderHook(real.useVisualizerSettings);
  expect(result.current).toMatchObject({
    mode: 'liquid', presetId: milkdropPreset(0).id, autoCycle: true, cycleSeconds: 30, cycleSource: 'all', randomize: false,
  });
  const choices = {
    mode: 'milkdrop', presetId: milkdropPreset(3).id, autoCycle: false, cycleSeconds: 60, cycleSource: 'liked', randomize: true,
  } as const;
  act(() => real.setVisualizerSettings(choices));
  expect(storage.writeAsync).toHaveBeenCalledWith({ ...choices, backdrop: false, landscape: false, syncOffsetMs: -25 });
  expect(result.current).toMatchObject(choices);
});
