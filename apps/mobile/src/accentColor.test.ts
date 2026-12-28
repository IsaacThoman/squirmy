import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, unknown>();
const accounts: string[] = [];
vi.mock('./data/accountStorage', () => ({
  accountItem: (name: string, account: string) => {
    accounts.push(account);
    return { read: () => stored.get(name) ?? null, write: (value: unknown) => stored.set(name, value) };
  },
}));
const platform = { OS: 'ios', isTV: false };
vi.mock('react-native', () => ({ Platform: platform }));
vi.mock('react', () => ({ useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get() }));

describe('the accent colour', () => {
  beforeEach(() => {
    stored.clear();
    accounts.length = 0;
    platform.OS = 'ios';
    platform.isTV = false;
    vi.resetModules();
  });

  it('is purple until it is changed, and is kept for this device', async () => {
    const { setAccentColor, useAccentColor } = await import('./accentColor');
    expect(useAccentColor()).toBe('purple');
    setAccentColor('green');
    expect(useAccentColor()).toBe('green');
    expect(stored.get('accentColor')).toBe('green');
    expect(accounts).toEqual(['device']);
  });

  it('reads what was stored, and falls back to purple for a colour it does not have', async () => {
    stored.set('accentColor', 'rose');
    expect((await import('./accentColor')).useAccentColor()).toBe('rose');
    vi.resetModules();
    stored.set('accentColor', 'beige');
    expect((await import('./accentColor')).useAccentColor()).toBe('purple');
  });

  it('is a setting on iPhone and iPad only', async () => {
    stored.set('accentColor', 'rose');
    expect((await import('./accentColor')).accentColorAvailable()).toBe(true);
    for (const other of [{ OS: 'ios', isTV: true }, { OS: 'android', isTV: false }]) {
      vi.resetModules();
      Object.assign(platform, other);
      const { accentColorAvailable, useAccentColor } = await import('./accentColor');
      expect(accentColorAvailable()).toBe(false);
      expect(useAccentColor()).toBe('purple');
    }
  });
});
