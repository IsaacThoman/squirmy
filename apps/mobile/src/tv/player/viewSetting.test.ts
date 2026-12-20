import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, unknown>();
const accounts: string[] = [];
vi.mock('../../data/accountStorage', () => ({
  accountItem: (name: string, account: string) => {
    accounts.push(account);
    return {
      read: () => stored.get(name) ?? null,
      write: (value: unknown) => stored.set(name, value),
    };
  },
}));

describe('Now Playing’s view', () => {
  beforeEach(() => {
    stored.clear();
    accounts.length = 0;
    vi.resetModules();
  });

  it('is the queue until it is changed, and is kept for the device', async () => {
    const { storedView } = await import('./viewSetting');
    expect(storedView()).toBe('queue');
    expect(accounts).toEqual(['device']);
  });

  it('reads what was stored, and the queue for anything it does not know', async () => {
    stored.set('tvNowPlayingView', 'none');
    const { storedView, readView } = await import('./viewSetting');
    expect(storedView()).toBe('none');
    expect(readView('lyrics')).toBe('lyrics');
    expect(readView('visualizer')).toBe('visualizer');
    expect(readView('grid')).toBe('queue');
    expect(readView(null)).toBe('queue');
  });

  it('saves a change and tells whoever shows it', async () => {
    const { setStoredView, storedView } = await import('./viewSetting');
    setStoredView('lyrics');
    expect(storedView()).toBe('lyrics');
    expect(stored.get('tvNowPlayingView')).toBe('lyrics');
    setStoredView('visualizer');
    expect(storedView()).toBe('visualizer');
    expect(stored.get('tvNowPlayingView')).toBe('visualizer');
  });
});
