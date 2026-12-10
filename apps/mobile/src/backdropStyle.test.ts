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

describe('the backdrop style', () => {
  beforeEach(() => {
    stored.clear();
    accounts.length = 0;
    platform.OS = 'ios';
    platform.isTV = false;
    vi.resetModules();
  });

  it('blurs and is not vibrant until it is changed, and is kept for this device', async () => {
    const { useBackdropStyle } = await import('./backdropStyle');
    expect(useBackdropStyle()).toEqual({ blur: true, vibrant: false });
    expect(accounts).toEqual(['device']);
  });

  it('saves each change and tells its listeners', async () => {
    const { setBackdropStyle, useBackdropStyle } = await import('./backdropStyle');
    setBackdropStyle({ vibrant: true });
    expect(useBackdropStyle()).toEqual({ blur: true, vibrant: true });
    setBackdropStyle({ blur: false });
    expect(useBackdropStyle()).toEqual({ blur: false, vibrant: true });
    expect(stored.get('backdropStyle')).toEqual({ blur: false, vibrant: true });
  });

  it('reads what was stored, filling in what was not', async () => {
    stored.set('backdropStyle', { blur: false });
    const { useBackdropStyle } = await import('./backdropStyle');
    expect(useBackdropStyle()).toEqual({ blur: false, vibrant: false });
  });

  it('is a setting on iPhone and iPad only', async () => {
    const { backdropStyleAvailable } = await import('./backdropStyle');
    expect(backdropStyleAvailable()).toBe(true);
    platform.isTV = true;
    expect(backdropStyleAvailable()).toBe(false);
    platform.isTV = false;
    platform.OS = 'android';
    expect(backdropStyleAvailable()).toBe(false);
  });

  it('says in its footer what blurring does, and which pages it colours', async () => {
    const { backdropStyleNote } = await import('./backdropStyle');
    expect(backdropStyleNote(true)).toContain('blurred');
    expect(backdropStyleNote(false)).toContain('one colour');
    for (const blur of [true, false]) {
      expect(backdropStyleNote(blur)).toMatch(/^Now Playing and album, artist, playlist and mix pages /);
    }
  });
});
