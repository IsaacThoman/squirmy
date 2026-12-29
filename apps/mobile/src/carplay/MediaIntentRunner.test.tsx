// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '../../test/render';
import { track } from '../library-store/testRows';
import type { MediaIntent } from './bridge';
import { CarPlayController } from './CarPlayController';

const fake = vi.hoisted(() => ({
  account: 'one' as string | null, offline: false, connection: 'online', runtime: true, cached: false,
  receive: undefined as ((intent: MediaIntent) => void) | undefined,
  complete: vi.fn(async () => undefined), play: vi.fn(() => true), enqueue: vi.fn(() => 'command'),
  settled: vi.fn(async () => true), find: vi.fn(), release: vi.fn(), hold: vi.fn(() => fake.release),
}));

vi.mock('./bridge', () => ({
  useCarPlayState: () => ({ connected: false, active: false }),
  CarPlay: {
    takeMediaIntents: async () => [],
    addListener: (_: string, receive: typeof fake.receive) => {
      fake.receive = receive;
      return { remove: () => { fake.receive = undefined; } };
    },
    completeMediaIntent: fake.complete,
  },
}));
vi.mock('./browse', () => ({}));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ getQueryData: () => undefined }) }));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => ({ state: { status: fake.account ? 'signedIn' : 'restoring' } }),
  useAccountKey: () => fake.account,
  // A refreshed client for the same account must not cancel an ongoing request.
  useSignedInApi: () => fake.account ? { search: { find: fake.find } } : null,
}));
vi.mock('../data/library', () => ({ useTrackStore: () => ({ prime: vi.fn() }) }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: fake.offline, holdOpen: fake.hold }) }));
vi.mock('../downloads/DownloadsProvider', () => ({
  useViewer: () => null,
  useAvailabilityNow: () => ({ canPlay: () => true }),
  useDownloadManager: () => null,
}));
vi.mock('../library-store/hooks', () => ({ useLibraryStore: () => null }));
vi.mock('../streamingCache/context', () => ({
  useStreamingCache: () => ({
    has: () => fake.cached, ready: Promise.resolve(), savedTrack: () => fake.cached ? song : undefined,
    tracks: () => fake.cached ? [song] : [],
  }),
}));
vi.mock('../playback', () => ({
  usePlaybackActions: () => ({ playHere: fake.play, resumeHere: fake.play, enqueue: fake.enqueue }),
  useSessionRuntime: () => fake.runtime ? {
    thisDeviceId: 'phone', settled: fake.settled,
    snapshot: () => ({ session: { playing: true, current: { trackId: song.id } }, isActiveDevice: true }),
  } : null,
  useSessionSelection: (select: (snapshot: { connection: string }) => unknown) => select({ connection: fake.connection }),
}));

const song = track('one', null);
const answer = {
  library: { artists: [], albums: [], tracks: [song], provider: null, top: { type: 'track', id: song.id, score: 3 } },
  catalog: null, catalogStatus: 'ready',
};

async function start(overrides: Partial<MediaIntent> = {}) {
  const view = render(<CarPlayController />);
  await act(async () => {
    fake.receive?.({ id: 'siri', expiresAt: Date.now() + 8000, resolve: false, mediaType: 'track', query: song.title, ...overrides });
  });
  return () => act(async () => view.rerender(<CarPlayController />));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  Object.assign(fake, { account: 'one', connection: 'online', runtime: true, cached: false, offline: false });
  fake.find.mockResolvedValue(answer);
});
afterEach(() => { vi.useRealTimers(); });

describe('Siri media runner', () => {
  it('resolves once through account restore, runtime creation and API refresh', async () => {
    fake.runtime = false;
    fake.account = null;
    fake.connection = 'connecting';
    const result = Promise.withResolvers<typeof answer>();
    fake.find.mockReturnValueOnce(result.promise);
    const refresh = await start({ resolve: true });
    expect(fake.find).not.toHaveBeenCalled();
    fake.account = 'one';
    await refresh();
    expect(fake.find).toHaveBeenCalledOnce();
    const signal = fake.find.mock.calls[0]![1].signal;
    fake.runtime = true;
    fake.connection = 'online';
    await refresh();
    expect(signal.aborted).toBe(false);
    await act(async () => { result.resolve(answer); });
    expect(fake.find).toHaveBeenCalledOnce();
    expect(fake.complete).toHaveBeenCalledExactlyOnceWith('siri', true, { id: song.id, type: 'track', title: song.title });
    expect(fake.play).not.toHaveBeenCalled();
    expect(fake.release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fake.release).toHaveBeenCalledOnce();
  });

  it('keeps one handle alive across a socket reconnect while waiting for audio', async () => {
    const playback = Promise.withResolvers<boolean>();
    fake.settled.mockReturnValueOnce(playback.promise);
    const refresh = await start();
    expect(fake.play).toHaveBeenCalledOnce();
    fake.connection = 'connecting';
    await refresh();
    fake.connection = 'online';
    await refresh();
    expect(fake.complete).not.toHaveBeenCalled();
    await act(async () => { playback.resolve(true); });
    expect(fake.play).toHaveBeenCalledOnce();
    expect(fake.find).toHaveBeenCalledOnce();
    expect(fake.complete).toHaveBeenCalledExactlyOnceWith('siri', true, undefined);
  });

  it('waits for reconnect before dispatching a remote-only result without searching again', async () => {
    const result = Promise.withResolvers<typeof answer>();
    fake.find.mockReturnValueOnce(result.promise);
    const refresh = await start();
    fake.connection = 'connecting';
    await refresh();
    await act(async () => { result.resolve(answer); });
    expect(fake.play).not.toHaveBeenCalled();
    fake.connection = 'online';
    await refresh();
    expect(fake.find).toHaveBeenCalledOnce();
    expect(fake.play).toHaveBeenCalledOnce();
    expect(fake.complete).toHaveBeenCalledExactlyOnceWith('siri', true, undefined);
  });

  it.each([true, false])('starts a cached song as soon as the runtime exists and holds through engine failure (offline=%s)', async offline => {
    fake.runtime = false;
    fake.connection = 'connecting';
    fake.offline = offline;
    fake.cached = true;
    const playback = Promise.withResolvers<boolean>();
    fake.settled.mockReturnValueOnce(playback.promise);
    const refresh = await start({ mediaId: song.id });
    expect(fake.play).not.toHaveBeenCalled();
    fake.runtime = true;
    await refresh();
    expect(fake.find).not.toHaveBeenCalled();
    expect(fake.play).toHaveBeenCalledOnce();
    expect(fake.settled).toHaveBeenCalledWith('playback', 7750, expect.objectContaining({ requireLocal: true }));
    expect(fake.release).not.toHaveBeenCalled();
    expect(fake.complete).not.toHaveBeenCalled();
    await act(async () => { playback.resolve(false); });
    expect(fake.complete).toHaveBeenCalledExactlyOnceWith('siri', false, undefined);
    expect(fake.release).toHaveBeenCalledOnce();
  });

  it('waits for the command only when Siri asks to queue a track', async () => {
    await start({ placement: 'next' });
    expect(fake.enqueue).toHaveBeenCalledExactlyOnceWith([song], 'next');
    expect(fake.play).not.toHaveBeenCalled();
    expect(fake.settled).toHaveBeenCalledWith('command', 7750, expect.objectContaining({ requireLocal: false }));
    expect(fake.complete).toHaveBeenCalledExactlyOnceWith('siri', true, undefined);
  });

  it.each(['account change', 'timeout'])('aborts the lookup and ignores late results after %s', async reason => {
    const result = Promise.withResolvers<typeof answer>();
    fake.find.mockReturnValueOnce(result.promise);
    const refresh = await start();
    const signal = fake.find.mock.calls[0]![1].signal;
    if (reason === 'account change') {
      fake.account = 'two';
      await refresh();
    } else {
      await act(async () => { await vi.advanceTimersByTimeAsync(7750); });
    }
    expect(signal.aborted).toBe(true);
    await act(async () => { result.resolve(answer); });
    expect(fake.complete).toHaveBeenCalledOnce();
    expect(fake.complete.mock.calls[0]).toEqual(['siri', false, undefined]);
    expect(fake.play).not.toHaveBeenCalled();
  });
});
