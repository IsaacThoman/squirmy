import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, unknown>();
const accounts: string[] = [];
const subscribedListeners = new Set<() => void>();

vi.mock('../data/accountStorage', () => ({
  accountItem: (name: string, account: string) => {
    accounts.push(account);
    return { read: () => stored.get(name) ?? null, write: (value: unknown) => stored.set(name, value) };
  },
}));
const platform = { OS: 'ios', isTV: false, isPad: false };
vi.mock('react-native', () => ({ Platform: platform }));
vi.mock('react', () => ({
  useSyncExternalStore: (subscribe: (listener: () => void) => () => void, get: () => unknown) => {
    const listener = () => {};
    const unsubscribe = subscribe(listener);
    subscribedListeners.add(listener);
    unsubscribe();
    return get();
  },
}));

describe('Now Playing output button actions', () => {
  beforeEach(() => {
    stored.clear();
    accounts.length = 0;
    subscribedListeners.clear();
    platform.OS = 'ios';
    platform.isTV = false;
    platform.isPad = false;
    vi.resetModules();
  });

  it('defaults to Squirmy Playback Menu on tap and AirPlay Menu on long press, stored for this device', async () => {
    const { defaultOutputButtonActions, useOutputButtonActions } = await import('./outputButtonActions');
    expect(defaultOutputButtonActions).toEqual({ tap: 'devices', longPress: 'airplay' });
    expect(useOutputButtonActions()).toEqual({ tap: 'devices', longPress: 'airplay' });
    expect(accounts).toEqual(['device']);
  });

  it('persists partial and full updates across all action values', async () => {
    const { setOutputButtonActions, useOutputButtonActions } = await import('./outputButtonActions');
    setOutputButtonActions({ tap: 'airplay' });
    expect(useOutputButtonActions()).toEqual({ tap: 'airplay', longPress: 'airplay' });
    expect(stored.get('outputButtonActions')).toEqual({ tap: 'airplay', longPress: 'airplay' });

    setOutputButtonActions({ longPress: 'devices' });
    expect(useOutputButtonActions()).toEqual({ tap: 'airplay', longPress: 'devices' });

    setOutputButtonActions({ tap: 'none', longPress: 'none' });
    expect(useOutputButtonActions()).toEqual({ tap: 'none', longPress: 'none' });
    expect(stored.get('outputButtonActions')).toEqual({ tap: 'none', longPress: 'none' });
  });

  it('reads persisted values and normalizes missing or invalid fields back to defaults', async () => {
    const { normalizeOutputButtonActions } = await import('./outputButtonActions');
    expect(normalizeOutputButtonActions(null)).toEqual({ tap: 'devices', longPress: 'airplay' });
    expect(normalizeOutputButtonActions(undefined)).toEqual({ tap: 'devices', longPress: 'airplay' });
    expect(normalizeOutputButtonActions('corrupt')).toEqual({ tap: 'devices', longPress: 'airplay' });
    expect(normalizeOutputButtonActions([])).toEqual({ tap: 'devices', longPress: 'airplay' });
    expect(normalizeOutputButtonActions({ tap: 'airplay' })).toEqual({ tap: 'airplay', longPress: 'airplay' });
    expect(normalizeOutputButtonActions({ longPress: 'none' })).toEqual({ tap: 'devices', longPress: 'none' });
    expect(normalizeOutputButtonActions({ tap: 'unknown', longPress: 42 })).toEqual({ tap: 'devices', longPress: 'airplay' });
    expect(normalizeOutputButtonActions({ tap: 'none', longPress: 'devices' })).toEqual({ tap: 'none', longPress: 'devices' });

    stored.set('outputButtonActions', { tap: 'invalid', longPress: 'none' });
    vi.resetModules();
    const fresh = await import('./outputButtonActions');
    expect(fresh.useOutputButtonActions()).toEqual({ tap: 'devices', longPress: 'none' });
  });

  it('is available on iPhone and iPad only', async () => {
    const { outputButtonActionsAvailable } = await import('./outputButtonActions');
    expect(outputButtonActionsAvailable()).toBe(true);
    platform.isPad = true;
    expect(outputButtonActionsAvailable()).toBe(true);
    platform.isPad = false;
    platform.isTV = true;
    expect(outputButtonActionsAvailable()).toBe(false);
    platform.isTV = false;
    platform.OS = 'android';
    expect(outputButtonActionsAvailable()).toBe(false);
  });

  it('provides clear option labels, section title, and a device-specific footer note', async () => {
    const { outputButtonActionOptions, outputButtonNote, outputButtonSectionTitle } = await import('./outputButtonActions');
    expect(outputButtonSectionTitle).toBe('Output Button');
    expect(outputButtonActionOptions).toEqual([
      { value: 'devices', label: 'Squirmy Playback Menu' },
      { value: 'airplay', label: 'AirPlay Menu' },
      { value: 'none', label: 'Do Nothing' },
    ]);
    expect(outputButtonNote('iPhone')).toContain('in the mini-player and on Now Playing');
    expect(outputButtonNote('iPhone')).toContain('while this iPhone plays');
    expect(outputButtonNote('iPad')).toContain('while this iPad plays');
  });
});
