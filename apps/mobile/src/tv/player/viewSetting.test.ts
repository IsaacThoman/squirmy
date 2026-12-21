// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { readView, useNowPlayingView } from './viewSetting';

const storage = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
const settings = vi.hoisted(() => ({ setVisualizerSettings: vi.fn(), useVisualizerSettings: () => ({ backdrop: false }) }));
vi.mock('../../data/accountStorage', () => ({ accountItem: () => storage }));
vi.mock('../../player/visualizerSettings', () => settings);

afterEach(() => { cleanup(); vi.clearAllMocks(); });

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
