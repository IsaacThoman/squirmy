import { beforeEach, describe, expect, it, vi } from 'vitest';

const stored = new Map<string, unknown>();
const accounts: string[] = [];
vi.mock('../data/accountStorage', () => ({
  accountItem: (name: string, account: string) => {
    accounts.push(account);
    return { read: () => stored.get(name) ?? null, write: (value: unknown) => stored.set(name, value) };
  },
}));
vi.mock('react', () => ({ useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get() }));

describe('the transport modes setting', () => {
  beforeEach(() => {
    stored.clear();
    accounts.length = 0;
    vi.resetModules();
  });

  it('is off by default and kept on this device', async () => {
    const { useShowTransportModes } = await import('./transportModes');
    expect(useShowTransportModes()).toBe(false);
    expect(accounts).toEqual(['device']);
  });

  it('saves changes and updates readers', async () => {
    const { setShowTransportModes, useShowTransportModes } = await import('./transportModes');
    setShowTransportModes(true);
    expect(useShowTransportModes()).toBe(true);
    expect(stored.get('transportModes')).toBe(true);
    setShowTransportModes(false);
    expect(useShowTransportModes()).toBe(false);
    expect(stored.get('transportModes')).toBe(false);
  });

  it('reads a previously saved value', async () => {
    stored.set('transportModes', true);
    const { useShowTransportModes } = await import('./transportModes');
    expect(useShowTransportModes()).toBe(true);
  });

  it('treats unexpected stored values as off', async () => {
    stored.set('transportModes', 'yes');
    const { useShowTransportModes } = await import('./transportModes');
    expect(useShowTransportModes()).toBe(false);
  });
});
