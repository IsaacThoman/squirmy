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
    expect(useBackdropStyle()).toEqual({ artwork: 'blurred', vibrant: false });
    expect(accounts).toEqual(['device']);
  });

  it('saves each change and tells its listeners', async () => {
    const { setBackdropStyle, useBackdropStyle } = await import('./backdropStyle');
    setBackdropStyle({ vibrant: true });
    expect(useBackdropStyle()).toEqual({ artwork: 'blurred', vibrant: true });
    setBackdropStyle({ artwork: 'solid' });
    expect(useBackdropStyle()).toEqual({ artwork: 'solid', vibrant: true });
    expect(stored.get('backdropStyle')).toEqual({ artwork: 'solid', vibrant: true });
  });

  it('migrates the old disabled blur switch to Solid', async () => {
    stored.set('backdropStyle', { blur: false });
    const { useBackdropStyle } = await import('./backdropStyle');
    expect(useBackdropStyle()).toEqual({ artwork: 'solid', vibrant: false });
  });

  it('restores Off and the two independent color picks, dropping invalid values', async () => {
    stored.set('backdropStyle', { artwork: 'off', vibrant: true, backgrounds: { light: 'unknown', dark: '#101B33' } });
    const { setBackdropStyle, useBackdropStyle } = await import('./backdropStyle');
    expect(useBackdropStyle()).toEqual({ artwork: 'off', vibrant: true, backgrounds: { dark: '#101b33' } });
    setBackdropStyle({ backgrounds: { ...useBackdropStyle().backgrounds, light: '#ffffff' } });
    vi.resetModules();
    const reloaded = await import('./backdropStyle');
    expect(reloaded.useBackdropStyle().backgrounds).toEqual({ dark: '#101b33', light: '#ffffff' });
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
    expect(backdropStyleNote('blurred')).toContain('blurred');
    expect(backdropStyleNote('solid')).toContain('one color');
    for (const mode of ['blurred', 'solid', 'off'] as const) {
      expect(backdropStyleNote(mode)).toMatch(/^Now Playing and album, artist, playlist and mix pages /);
    }
  });
});
