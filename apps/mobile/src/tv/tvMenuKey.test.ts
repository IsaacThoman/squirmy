import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  enableTVMenuKey: vi.fn(),
  disableTVMenuKey: vi.fn(),
}));

vi.mock('react-native', () => ({
  TVEventControl: {
    enableTVMenuKey: mocks.enableTVMenuKey,
    disableTVMenuKey: mocks.disableTVMenuKey,
  },
}));

import { acquireTVMenuKey, refreshTVMenuKey, resetTVMenuKeyForTest } from './tvMenuKey';

describe('tvMenuKey', () => {
  beforeEach(() => {
    resetTVMenuKeyForTest();
    mocks.enableTVMenuKey.mockClear();
    mocks.disableTVMenuKey.mockClear();
  });

  it('keeps the Menu key enabled across overlapping owners until the last releases', () => {
    const releaseSidebar = acquireTVMenuKey();
    expect(mocks.enableTVMenuKey).toHaveBeenCalledTimes(1);
    expect(mocks.disableTVMenuKey).not.toHaveBeenCalled();

    const releaseModal = acquireTVMenuKey();
    expect(mocks.enableTVMenuKey).toHaveBeenCalledTimes(2);

    // Outgoing owner cleans up after incoming owner already acquired.
    releaseSidebar();
    expect(mocks.disableTVMenuKey).not.toHaveBeenCalled();

    // Releasing again is a no-op and does not drop the remaining owner's hold.
    releaseSidebar();
    expect(mocks.disableTVMenuKey).not.toHaveBeenCalled();

    releaseModal();
    expect(mocks.disableTVMenuKey).toHaveBeenCalledTimes(1);
  });

  it('re-asserts Menu key capture only while held', () => {
    refreshTVMenuKey();
    expect(mocks.enableTVMenuKey).not.toHaveBeenCalled();

    const release = acquireTVMenuKey();
    mocks.enableTVMenuKey.mockClear();
    refreshTVMenuKey();
    expect(mocks.enableTVMenuKey).toHaveBeenCalledTimes(1);

    release();
    mocks.enableTVMenuKey.mockClear();
    refreshTVMenuKey();
    expect(mocks.enableTVMenuKey).not.toHaveBeenCalled();
  });
});
