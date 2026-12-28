import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isPlaybackReady, PLAYBACK_READY_WAIT_MS, ReadinessGate } from './readiness';

describe('isPlaybackReady', () => {
  it('requires thisDeviceId and either an online session or offline mode', () => {
    expect(isPlaybackReady({ thisDeviceId: '', connection: 'online', offline: false })).toBe(false);
    expect(isPlaybackReady({ thisDeviceId: '', connection: 'offline', offline: true })).toBe(false);
    expect(isPlaybackReady({ thisDeviceId: 'dev-1', connection: 'offline', offline: false })).toBe(false);
    expect(isPlaybackReady({ thisDeviceId: 'dev-1', connection: 'connecting', offline: false })).toBe(false);
    expect(isPlaybackReady({ thisDeviceId: 'dev-1', connection: 'online', offline: false })).toBe(true);
    expect(isPlaybackReady({ thisDeviceId: 'dev-1', connection: 'offline', offline: true })).toBe(true);
    expect(isPlaybackReady({ thisDeviceId: 'dev-1', connection: 'connecting', offline: true })).toBe(true);
    expect(isPlaybackReady({ thisDeviceId: 'dev-1', connection: 'connecting', offline: false, localReady: true })).toBe(true);
    expect(isPlaybackReady({ thisDeviceId: '', connection: 'connecting', offline: false, localReady: true })).toBe(false);
  });
});

describe('ReadinessGate', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resolves immediately when already ready or already invalid', async () => {
    const gate = new ReadinessGate();
    await expect(gate.wait(() => true, () => true, PLAYBACK_READY_WAIT_MS)).resolves.toBe(true);
    await expect(gate.wait(() => true, () => false, PLAYBACK_READY_WAIT_MS)).resolves.toBe(false);
    await expect(gate.wait(() => false, () => true, 0)).resolves.toBe(false);
  });

  it('resolves true as soon as readiness flips during a transient reconnect', async () => {
    const gate = new ReadinessGate();
    let ready = false;
    const waiting = gate.wait(() => ready, () => true, PLAYBACK_READY_WAIT_MS);

    vi.advanceTimersByTime(400);
    ready = true;
    gate.notify();

    await expect(waiting).resolves.toBe(true);
  });

  it('cancels early with false when the screen is no longer valid', async () => {
    const gate = new ReadinessGate();
    let valid = true;
    const waiting = gate.wait(() => false, () => valid, PLAYBACK_READY_WAIT_MS);

    vi.advanceTimersByTime(200);
    valid = false;
    gate.notify();

    await expect(waiting).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resolves false after the timeout if playback never becomes ready', async () => {
    const gate = new ReadinessGate();
    const waiting = gate.wait(() => false, () => true, PLAYBACK_READY_WAIT_MS);

    vi.advanceTimersByTime(PLAYBACK_READY_WAIT_MS);

    await expect(waiting).resolves.toBe(false);
  });
});
