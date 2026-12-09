import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, unknown>();
const accounts: string[] = [];
vi.mock('./data/accountStorage', () => ({
  accountItem: (name: string, account: string) => {
    accounts.push(account);
    return { read: () => stored.get(name) ?? null, write: (value: unknown) => stored.set(name, value) };
  },
}));
const platform = { OS: 'ios', isPad: false };
vi.mock('react-native', () => ({ Platform: platform }));
let nativeTabs = true;
vi.mock('./tabChrome', () => ({ usesNativeTabs: () => nativeTabs }));
vi.mock('react', () => ({ useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get() }));

describe('the tab bar minimizing', () => {
  beforeEach(() => {
    stored.clear();
    accounts.length = 0;
    platform.isPad = false;
    nativeTabs = true;
    vi.resetModules();
  });

  it('is on until it is changed, and kept for this device', async () => {
    const { useTabBarMinimizes, minimizeBehavior } = await import('./tabBarMinimize');
    expect(useTabBarMinimizes()).toBe(true);
    expect(minimizeBehavior(true)).toBe('onScrollDown');
    expect(accounts).toEqual(['device']);
  });

  it('saves a change and keeps a tab bar that does not move', async () => {
    const { setTabBarMinimizes, useTabBarMinimizes, minimizeBehavior } = await import('./tabBarMinimize');
    setTabBarMinimizes(false);
    expect(useTabBarMinimizes()).toBe(false);
    expect(stored.get('tabBarMinimizes')).toBe(false);
    expect(minimizeBehavior(false)).toBe('never');
  });

  it('reads what was stored', async () => {
    stored.set('tabBarMinimizes', false);
    const { useTabBarMinimizes } = await import('./tabBarMinimize');
    expect(useTabBarMinimizes()).toBe(false);
  });

  it('is a setting only on the iPhone’s floating tab bar', async () => {
    const { tabBarMinimizeAvailable } = await import('./tabBarMinimize');
    expect(tabBarMinimizeAvailable()).toBe(true);
    platform.isPad = true;
    expect(tabBarMinimizeAvailable()).toBe(false);
    platform.isPad = false;
    nativeTabs = false;
    expect(tabBarMinimizeAvailable()).toBe(false);
  });
});
