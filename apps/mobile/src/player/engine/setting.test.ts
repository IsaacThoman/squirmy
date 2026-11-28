import { afterEach, describe, expect, it, vi } from 'vitest';
import { showsEngineSetting, storedEngine, type PlaybackEngineKind } from './setting';

const state = vi.hoisted(() => ({
  platform: { OS: 'ios', isTV: false },
  module: { isTestFlight: true } as { isTestFlight: boolean } | null,
  choice: undefined as PlaybackEngineKind | undefined,
}));

vi.mock('react-native', () => ({ Platform: state.platform }));
vi.mock('../../../modules/audio-engine', () => ({ get default() { return state.module; } }));
vi.mock('../../data/accountStorage', () => ({ accountItem: () => ({ read: () => state.choice }) }));

afterEach(() => {
  state.platform.OS = 'ios';
  state.platform.isTV = false;
  state.module = { isTestFlight: true };
  state.choice = undefined;
  vi.unstubAllGlobals();
});

describe('playback engine rollout', () => {
  it.each([false, true])('defaults to native on Apple TestFlight builds (TV: %s)', isTV => {
    state.platform.isTV = isTV;
    vi.stubGlobal('__DEV__', false);
    expect(storedEngine()).toBe('native');
    expect(showsEngineSetting()).toBe(true);
  });

  it('honors a stored Classic choice in a development build', () => {
    vi.stubGlobal('__DEV__', true);
    state.module = { isTestFlight: false };
    state.choice = 'classic';
    expect(storedEngine()).toBe('classic');
    expect(showsEngineSetting()).toBe(true);
    state.choice = 'native';
    expect(storedEngine()).toBe('native');
  });

  it('selects Classic if the Apple module is missing, even with a stored Native choice', () => {
    vi.stubGlobal('__DEV__', true);
    state.module = null;
    state.choice = 'native';
    expect(storedEngine()).toBe('classic');
    expect(showsEngineSetting()).toBe(false);
  });

  it('hides the toggle outside development and TestFlight and keeps Android on Media3', () => {
    vi.stubGlobal('__DEV__', false);
    state.module = { isTestFlight: false };
    expect(showsEngineSetting()).toBe(false);
    state.platform.OS = 'android';
    state.choice = 'classic';
    expect(storedEngine()).toBe('native');
    expect(showsEngineSetting()).toBe(false);
  });
});
