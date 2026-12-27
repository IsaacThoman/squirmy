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

  it('is off until it is changed, and kept for this device', async () => {
    const { useTabBarMinimizes, minimizeBehavior } = await import('./tabBarMinimize');
    expect(useTabBarMinimizes()).toBe(false);
    expect(minimizeBehavior(false)).toBe('never');
    expect(accounts).toEqual(['device']);
  });

  it('saves a change and shrinks the tab bar on scroll when enabled', async () => {
    const { setTabBarMinimizes, useTabBarMinimizes, minimizeBehavior } = await import('./tabBarMinimize');
    setTabBarMinimizes(true);
    expect(useTabBarMinimizes()).toBe(true);
    expect(stored.get('tabBarMinimizes')).toBe(true);
    expect(minimizeBehavior(true)).toBe('onScrollDown');
  });

  it('reads what was stored', async () => {
    stored.set('tabBarMinimizes', true);
    const { useTabBarMinimizes } = await import('./tabBarMinimize');
    expect(useTabBarMinimizes()).toBe(true);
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
