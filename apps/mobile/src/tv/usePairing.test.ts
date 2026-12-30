// @vitest-environment jsdom
import { ApiError } from '@squirmy/client-core';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const startTvPairing = vi.fn();
  const pollTvPairing = vi.fn();
  return {
    startTvPairing,
    pollTvPairing,
    api: { auth: { startTvPairing, pollTvPairing } },
    acceptTvSession: vi.fn(),
    clientDevice: vi.fn(),
  };
});

vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({
    api: mocks.api,
    acceptTvSession: mocks.acceptTvSession,
  }),
}));

vi.mock('../account/storage', () => ({
  clientDevice: mocks.clientDevice,
}));

import { usePairing } from './usePairing';

const sampleCode = {
  deviceCode: 'dev-1',
  userCode: 'ABCD-1234',
  verificationUrl: 'https://music.example/pair',
  qrCode: 'data:image/png;base64,AAAA',
  intervalSeconds: 5,
  expiresInSeconds: 60,
};

describe('usePairing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.clientDevice.mockResolvedValue({ id: 'tv-1', name: 'Apple TV' });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it('reports failure and does not repoll if accepting an approved session fails', async () => {
    mocks.startTvPairing.mockResolvedValue(sampleCode);
    mocks.pollTvPairing.mockResolvedValue({ status: 'approved', session: { token: 'tok' } });
    mocks.acceptTvSession.mockRejectedValue(new ApiError(0, 'offline', 'Network lost'));

    const { result } = renderHook(() => usePairing(0));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.code).toEqual(sampleCode);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(mocks.pollTvPairing).toHaveBeenCalledTimes(1);
    expect(mocks.acceptTvSession).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe('Couldn’t reach the server. Try again.');
    expect(result.current.finishing).toBeUndefined();

    // Advancing well past the retry backoff must not poll the already-consumed code again.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mocks.pollTvPairing).toHaveBeenCalledTimes(1);
  });

  it('cancels opening the approved account when the pairing screen closes', async () => {
    const opening = Promise.withResolvers<void>();
    mocks.startTvPairing.mockResolvedValue(sampleCode);
    mocks.pollTvPairing.mockResolvedValue({ status: 'approved', session: { token: 'tok' } });
    mocks.acceptTvSession.mockReturnValue(opening.promise);
    const view = renderHook(() => usePairing(0));
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(view.result.current.finishing).toBe(true);
    const signal = mocks.acceptTvSession.mock.calls[0]?.[1];
    view.unmount();
    opening.resolve();
    expect(signal?.aborted).toBe(true);
  });

  it('clamps non-positive polling intervals instead of tight-looping', async () => {
    mocks.startTvPairing.mockResolvedValue({ ...sampleCode, intervalSeconds: 0, expiresInSeconds: 20 });
    mocks.pollTvPairing.mockResolvedValue({ status: 'pending', intervalSeconds: -2 });

    renderHook(() => usePairing(0));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    // `0` falls back to 5s rather than tight-looping at 0ms.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_900);
    });
    expect(mocks.pollTvPairing).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(mocks.pollTvPairing).toHaveBeenCalledTimes(1);

    // Negative server interval clamps to 1s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(mocks.pollTvPairing).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(mocks.pollTvPairing).toHaveBeenCalledTimes(2);
  });

  it('expires cleanly without scheduling a negative timeout when deadline has passed', async () => {
    mocks.startTvPairing.mockResolvedValue({ ...sampleCode, intervalSeconds: 5, expiresInSeconds: 0 });

    const { result } = renderHook(() => usePairing(0));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(result.current.error).toBe('This code has expired. Request a new one to try again.');
    expect(mocks.pollTvPairing).not.toHaveBeenCalled();
  });
});
