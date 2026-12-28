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

describe('the app background colour setting', () => {
  beforeEach(() => {
    stored.clear();
    accounts.length = 0;
    platform.OS = 'ios';
    platform.isTV = false;
    vi.resetModules();
  });

  it('defaults to the platform background with blur override off, kept on this device', async () => {
    const { useBackgroundColor, useOverridesBackdrop } = await import('./backgroundColor');
    expect(useBackgroundColor()).toEqual({ color: 'default', overrideBackdrop: false });
    expect(useOverridesBackdrop()).toBe(false);
    expect(accounts).toEqual(['device']);
  });

  it('persists preset choices, normalized hex colours and the blur override toggle', async () => {
    const { setBackgroundColor, useBackgroundColor, useOverridesBackdrop } = await import('./backgroundColor');
    setBackgroundColor({ color: 'midnight' });
    expect(useBackgroundColor()).toEqual({ color: 'midnight', overrideBackdrop: false });
    setBackgroundColor({ overrideBackdrop: true });
    expect(useOverridesBackdrop()).toBe(true);
    expect(stored.get('backgroundColor')).toEqual({ color: 'midnight', overrideBackdrop: true });

    setBackgroundColor({ color: '#1a2b3c' as `#${string}` });
    expect(useBackgroundColor()).toEqual({ color: '#1A2B3C', overrideBackdrop: true });
    expect(stored.get('backgroundColor')).toEqual({ color: '#1A2B3C', overrideBackdrop: true });
  });

  it('falls back to default for invalid stored values', async () => {
    stored.set('backgroundColor', { color: 'not-a-color', overrideBackdrop: 'yes' });
    const { useBackgroundColor } = await import('./backgroundColor');
    expect(useBackgroundColor()).toEqual({ color: 'default', overrideBackdrop: false });
  });

  it('is available on iPhone, iPad and Android, and unavailable on Apple TV', async () => {
    expect((await import('./backgroundColor')).backgroundColorAvailable()).toBe(true);
    expect((await import('./backgroundColor')).backgroundPresetsForPlatform()).toEqual([
      'default', 'slate', 'midnight', 'plum', 'forest', 'warm',
    ]);

    vi.resetModules();
    platform.OS = 'android';
    platform.isTV = false;
    const android = await import('./backgroundColor');
    expect(android.backgroundColorAvailable()).toBe(true);
    expect(android.backgroundPresetsForPlatform()).toContain('black');

    vi.resetModules();
    platform.OS = 'ios';
    platform.isTV = true;
    stored.set('backgroundColor', { color: 'midnight', overrideBackdrop: true });
    const tv = await import('./backgroundColor');
    expect(tv.backgroundColorAvailable()).toBe(false);
    expect(tv.useBackgroundColor()).toEqual({ color: 'default', overrideBackdrop: false });
  });

  it('formats a concise summary and explanatory note', async () => {
    const { backgroundColorNote, backgroundColorSummary } = await import('./backgroundColor');
    expect(backgroundColorSummary({ color: 'default', overrideBackdrop: false })).toBe('Default');
    expect(backgroundColorSummary({ color: 'midnight', overrideBackdrop: true })).toBe('Midnight · Solid pages');
    expect(backgroundColorSummary({ color: '#1A2B3C', overrideBackdrop: false })).toBe('#1A2B3C');
    expect(backgroundColorNote(false)).toContain('Override Background Blurs');
    expect(backgroundColorNote(true)).toContain('replaces artwork backdrops');
  });
});
