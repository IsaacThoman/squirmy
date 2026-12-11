import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, unknown>();
const accounts: string[] = [];
vi.mock('../data/accountStorage', () => ({
  accountItem: (name: string, account: string) => {
    accounts.push(account);
    return { read: () => stored.get(name) ?? null, write: (value: unknown) => stored.set(name, value) };
  },
}));
const platform = { OS: 'ios', isTV: false };
vi.mock('react-native', () => ({ Platform: platform }));
const native = { hasMediaSuggestions: true };
vi.mock('../../modules/app-intents', () => ({ default: native }));
vi.mock('react', () => ({ useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get() }));

describe('Lock Screen media suggestions setting', () => {
  beforeEach(() => {
    stored.clear();
    accounts.length = 0;
    platform.OS = 'ios';
    platform.isTV = false;
    native.hasMediaSuggestions = true;
    vi.resetModules();
  });

  it('is off by default and kept on this device', async () => {
    const { useMediaSuggestions } = await import('./mediaSuggestions');
    expect(useMediaSuggestions()).toBe(false);
    expect(accounts).toEqual(['device']);
  });

  it('saves a change and restores what was stored', async () => {
    const { setMediaSuggestions, useMediaSuggestions } = await import('./mediaSuggestions');
    setMediaSuggestions(true);
    expect(useMediaSuggestions()).toBe(true);
    expect(stored.get('mediaSuggestions')).toBe(true);

    vi.resetModules();
    const fresh = await import('./mediaSuggestions');
    expect(fresh.useMediaSuggestions()).toBe(true);
  });

  it('is only offered on iOS builds compiled with SiriKit media intents', async () => {
    const { mediaSuggestionsAvailable } = await import('./mediaSuggestions');
    expect(mediaSuggestionsAvailable()).toBe(true);
    native.hasMediaSuggestions = false;
    expect(mediaSuggestionsAvailable()).toBe(false);
    native.hasMediaSuggestions = true;
    platform.isTV = true;
    expect(mediaSuggestionsAvailable()).toBe(false);
    platform.isTV = false;
    platform.OS = 'android';
    expect(mediaSuggestionsAvailable()).toBe(false);
  });
});
