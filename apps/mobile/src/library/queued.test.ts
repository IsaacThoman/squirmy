import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isTV: false,
  notificationAsync: vi.fn(),
  report: vi.fn(),
}));

vi.mock('react-native', () => ({
  Platform: {
    get isTV() { return mocks.isTV; },
  },
}));

vi.mock('expo-haptics', () => ({
  notificationAsync: mocks.notificationAsync,
  NotificationFeedbackType: { Success: 'success' },
}));

vi.mock('../player/usePlaybackStatus', () => ({
  playbackStatus: { report: mocks.report },
}));

import { reportQueued } from './queued';

describe('reportQueued', () => {
  beforeEach(() => {
    mocks.isTV = false;
    mocks.notificationAsync.mockReset();
    mocks.report.mockReset();
  });

  it('skips expo-haptics on tvOS', () => {
    mocks.isTV = true;
    reportQueued('Album', 'next');
    expect(mocks.report).toHaveBeenCalledTimes(1);
    expect(mocks.notificationAsync).not.toHaveBeenCalled();
  });

  it('triggers haptics on phones and swallows unavailability rejections', async () => {
    mocks.notificationAsync.mockRejectedValueOnce(new Error('UnavailabilityError'));
    reportQueued('Album', 'last');
    expect(mocks.notificationAsync).toHaveBeenCalledWith('success');
    await Promise.resolve();
  });
});
