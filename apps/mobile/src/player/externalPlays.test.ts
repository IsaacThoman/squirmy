import { ApiError, type ExternalPlay } from '@squirmy/client-core';
import { describe, expect, it, vi } from 'vitest';
import { ExternalPlays } from './externalPlays';

const event = (id: number, state: ExternalPlay['state']): ExternalPlay => ({
  state, entryId: 'entry' + id, trackId: 'track' + id, startedAt: 12_000,
  positionMs: 12_000, durationMs: 60_000, listenedMs: 12_000,
});
function storage() {
  let saved: ExternalPlay[] | null = null;
  return { read: () => saved, write: (items: ExternalPlay[]) => { saved = items.slice(); } };
}

describe('external play reporting', () => {
  it('delivers only completed offline reports after a relaunch, in order', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const kept = storage();
    const first = ExternalPlays.forAccount('one', kept, send);
    first.setOffline(true);
    first.report(event(1, 'playing'));
    first.report(event(1, 'paused'));
    first.report(event(1, 'stopped'));
    first.report(event(2, 'stopped'));
    expect(send).not.toHaveBeenCalled();
    expect(kept.read()).toEqual([event(1, 'stopped'), event(2, 'stopped')]);
    const second = ExternalPlays.forAccount('one', kept, send);
    second.setOffline(false);
    await vi.waitFor(() => expect(kept.read()).toEqual([]));
    expect(send.mock.calls).toEqual([[event(1, 'stopped')], [event(2, 'stopped')]]);
  });

  it('waits for the preceding stop without letting missed requests block later plays', async () => {
    const send = vi.fn().mockRejectedValueOnce(new ApiError(0, 'network_error', 'unreachable'))
      .mockRejectedValueOnce(new ApiError(404, 'not_found', 'Track is gone')).mockResolvedValue(undefined);
    const kept = storage();
    const queue = ExternalPlays.forAccount('one', kept, send);
    queue.report(event(1, 'stopped'));
    await Promise.resolve();
    expect(kept.read()).toEqual([event(1, 'stopped')]);
    queue.report(event(2, 'playing'));
    await vi.waitFor(() => expect(kept.read()).toEqual([event(2, 'stopped')]));
    expect(send.mock.calls).toEqual([[event(1, 'stopped')], [event(1, 'stopped')], [event(2, 'playing')]]);
  });

  it('recovers an unfinished listen as a single stop after a force quit', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const kept = storage();
    const first = ExternalPlays.forAccount('quit', kept, send);
    first.setOffline(true);
    first.report(event(1, 'playing'));
    first.report({ ...event(1, 'paused'), listenedMs: 32_000 });
    const second = ExternalPlays.forAccount('quit', kept, send);
    second.setOffline(false);
    await vi.waitFor(() => expect(kept.read()).toEqual([]));
    expect(send.mock.calls).toEqual([[{ ...event(1, 'stopped'), listenedMs: 32_000 }]]);
  });

  it('sends only the latest progress when an offline listen reconnects', async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const queue = ExternalPlays.forAccount('reconnect', storage(), send);
    queue.setOffline(true);
    queue.report(event(1, 'playing'));
    queue.report(event(1, 'paused'));
    const latest = { ...event(1, 'playing'), positionMs: 42_000, listenedMs: 30_000 };
    queue.report(latest);
    queue.setOffline(false);
    await Promise.resolve();
    expect(send.mock.calls).toEqual([[latest]]);
  });

  it('keeps a completed listen for reauthentication when a token has expired', async () => {
    const kept = storage();
    const expired = vi.fn().mockRejectedValue(new ApiError(401, 'unauthorized', 'Sign in'));
    ExternalPlays.forAccount('expired', kept, expired).report(event(1, 'stopped'));
    await Promise.resolve();
    expect(kept.read()).toEqual([event(1, 'stopped')]);
    const renewed = vi.fn().mockResolvedValue(undefined);
    ExternalPlays.forAccount('expired', kept, renewed).setOffline(false);
    await vi.waitFor(() => expect(kept.read()).toEqual([]));
    expect(renewed.mock.calls).toEqual([[event(1, 'stopped')]]);
  });

  it('does not send a stop twice on a quick account switch or block a different account', async () => {
    let finish!: () => void;
    const firstSender = vi.fn().mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const newSender = vi.fn().mockResolvedValue(undefined);
    const kept = storage();
    ExternalPlays.forAccount('slow', kept, firstSender).report(event(1, 'stopped'));
    ExternalPlays.forAccount('other', storage(), newSender).report(event(2, 'playing'));
    const resumed = ExternalPlays.forAccount('slow', kept, newSender);
    resumed.setOffline(false);
    resumed.report(event(3, 'playing'));
    expect(newSender.mock.calls).toEqual([[event(2, 'playing')]]);
    finish();
    await vi.waitFor(() => expect(newSender.mock.calls).toEqual([[event(2, 'playing')], [event(3, 'playing')]]));
    expect(firstSender).toHaveBeenCalledOnce();
    expect(kept.read()).toEqual([event(3, 'stopped')]);
  });
});
