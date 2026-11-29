import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, unknown>();
const accounts: string[] = [];
vi.mock('../../data/accountStorage', () => ({
  accountItem: (name: string, account: string) => {
    accounts.push(account);
    return {
      read: () => stored.get(name) ?? null,
      write: (value: unknown) => stored.set(name, value),
      writeAsync: (value: unknown) => stored.set(name, value),
    };
  },
}));

describe('Now Playing’s layout', () => {
  beforeEach(() => {
    stored.clear();
    accounts.length = 0;
    vi.resetModules();
  });

  it('is Focused until it is changed, and is kept for the device', async () => {
    const { storedLayout } = await import('./layoutSetting');
    expect(storedLayout()).toBe('single');
    expect(accounts).toEqual(['device']);
  });

  it('reads what was stored, and Focused for anything it does not know', async () => {
    stored.set('tvNowPlayingLayout', 'carousel');
    const { storedLayout, readLayout } = await import('./layoutSetting');
    expect(storedLayout()).toBe('carousel');
    expect(readLayout('grid')).toBe('single');
    expect(readLayout(null)).toBe('single');
  });

  it('saves a change and tells whoever shows it', async () => {
    const { setStoredLayout, storedLayout, otherLayout } = await import('./layoutSetting');
    setStoredLayout(otherLayout(storedLayout()));
    expect(storedLayout()).toBe('carousel');
    expect(stored.get('tvNowPlayingLayout')).toBe('carousel');
    expect(otherLayout('carousel')).toBe('single');
  });
});
