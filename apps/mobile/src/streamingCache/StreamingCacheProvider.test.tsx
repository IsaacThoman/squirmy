// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { renderHook } from '../../test/render';
import { getCarPlayState, publishCarPlayState } from '../carplay/state';
import { id, track } from '../library-store/testRows';
import { useStreamingCache } from './context';
import type { StreamReport } from './manager';
import { StreamingCacheProvider } from './StreamingCacheProvider';

const { put, profile, summaries, subscribe, fetchSmall, remove } = vi.hoisted(() => ({
  put: vi.fn(),
  profile: { key: 'a', tracks: { onBlock: () => vi.fn(), peek: vi.fn(), prime: vi.fn() } },
  summaries: vi.fn(),
  subscribe: vi.fn((_listener: (report: StreamReport) => void) => vi.fn()),
  fetchSmall: vi.fn(async () => undefined),
  remove: vi.fn(),
}));
vi.mock('../account/AccountProvider', () => ({
  useSignedInApi: () => ({ catalog: { trackSummaries: summaries } }), useAccountKey: () => profile.key, useServerUrl: () => 'https://example.test',
}));
vi.mock('../data/accountStorage', () => ({ accountItem: () => ({ read: () => null }) }));
vi.mock('../data/library', () => ({ useTrackStore: () => profile.tracks }));
vi.mock('../data/queries', () => ({ useUserSettings: () => ({}) }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: true, socket: null }) }));
vi.mock('../downloads/DownloadsProvider', () => ({ useDownloadManager: () => null }));
vi.mock('../downloads/files', () => ({ downloadNetwork: () => ({ kind: () => 'none', subscribe: () => vi.fn(), dispose: vi.fn() }) }));
vi.mock('../library-store/hooks', () => ({ useLibraryStore: () => null }));
vi.mock('../player/engine', () => ({ supportedCodecs: () => new Set() }));
vi.mock('./streams', () => ({ engineStreams: () => ({ subscribe }) }));
vi.mock('./database', () => ({ cacheIndex: () => ({
  load: async () => [{ trackId: 't', quality: 'original', file: 't.flac', bytes: 100, art: null, playedAt: null }],
  referencedFiles: async () => new Set(['t.flac']), others: async () => [], put,
}) }));
vi.mock('./files', () => ({ cacheFiles: () => ({
  list: async () => new Map([['t.flac', 100]]), freeBytes: () => 1e9,
  newName: () => 'stream.flac', adopt: () => 100, remove, fetchSmall,
}) }));

it('discards a late stream summary and its cover when switching profiles', async () => {
  const original = { ...profile };
  const song = track('1', '2', {
    liked: true, blocked: true,
    album: { id: id('2'), title: 'Album', artwork: { id: id('3'), color: null, thumbhash: null } },
  });
  const response = Promise.withResolvers<{ tracks: typeof song[] }>();
  summaries.mockReturnValueOnce(response.promise);
  const view = renderHook(useStreamingCache, { wrapper: StreamingCacheProvider });
  try {
    const cache = view.result.current!;
    await cache.ready;
    const entry = { trackId: song.id, albumId: song.album!.id };
    const key = cache.streamKey(entry, 'original', {
      ...entry, fileId: id('4'), url: '/stream', expiresAt: '2030-01-01T00:00:00.000Z', profile: 'original',
      transcoded: false, mime: 'audio/flac', codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100,
      bitDepth: 16, durationMs: 1000, bytes: 100, normalization: null, transcodeReason: null, timing: null,
      source: { codec: 'flac', lossless: true, bitrate: null, sampleRate: 44100, bitDepth: 16, channels: 2, bytes: 100, versionId: null },
    });
    const report = subscribe.mock.calls.at(-1)![0];
    report({ key: key!, uri: 'file:///engine/stream', bytes: 100 });
    expect(summaries).toHaveBeenCalledOnce();

    profile.key = 'b';
    profile.tracks = { onBlock: () => vi.fn(), peek: vi.fn(), prime: vi.fn() };
    view.rerender();
    await view.result.current!.ready;
    response.resolve({ tracks: [song] });
    await vi.waitFor(() => expect(remove).toHaveBeenCalledWith('stream.flac'));
    expect(profile.tracks.prime).not.toHaveBeenCalledWith([song]);
    expect(fetchSmall).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    Object.assign(profile, original);
  }
});

it('persists pending played times immediately when CarPlay disconnects with the phone locked', async () => {
  const initial = getCarPlayState();
  publishCarPlayState({ ...initial, connected: true, active: true });
  const view = renderHook(useStreamingCache, { wrapper: StreamingCacheProvider });
  try {
    const cache = view.result.current!;
    await cache.ready;
    cache.setOutlook({ role: 'active', current: { trackId: 't', albumId: null, durationMs: 5000, state: 'ready' }, upcoming: [] });
    publishCarPlayState({ ...getCarPlayState(), maximumItems: 10 });
    expect(put).not.toHaveBeenCalled();
    publishCarPlayState(initial);
    expect(put).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ trackId: 't', playedAt: expect.any(Number) })]);
  } finally {
    view.unmount();
    publishCarPlayState(initial);
  }
});
