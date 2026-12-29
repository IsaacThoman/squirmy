// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { renderHook } from '../../test/render';
import { getCarPlayState, publishCarPlayState } from '../carplay/state';
import { useStreamingCache } from './context';
import { StreamingCacheProvider } from './StreamingCacheProvider';

const put = vi.hoisted(() => vi.fn());
vi.mock('../account/AccountProvider', () => ({
  useSignedInApi: () => null, useAccountKey: () => 'a', useServerUrl: () => 'https://example.test',
}));
vi.mock('../data/accountStorage', () => ({ accountItem: () => ({ read: () => null }) }));
vi.mock('../data/library', () => ({ useTrackStore: () => ({ onBlock: () => vi.fn(), prime: vi.fn() }) }));
vi.mock('../data/queries', () => ({ useUserSettings: () => ({}) }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: true, socket: null }) }));
vi.mock('../downloads/DownloadsProvider', () => ({ useDownloadManager: () => null }));
vi.mock('../downloads/files', () => ({ downloadNetwork: () => ({ kind: () => 'none', subscribe: () => vi.fn(), dispose: vi.fn() }) }));
vi.mock('../library-store/hooks', () => ({ useLibraryStore: () => null }));
vi.mock('../player/engine', () => ({ supportedCodecs: () => new Set() }));
vi.mock('./streams', () => ({ engineStreams: () => null }));
vi.mock('./database', () => ({ cacheIndex: () => ({
  load: async () => [{ trackId: 't', quality: 'original', file: 't.flac', bytes: 100, art: null, playedAt: null }],
  referencedFiles: async () => new Set(['t.flac']), others: async () => [], put,
}) }));
vi.mock('./files', () => ({ cacheFiles: () => ({ list: async () => new Map([['t.flac', 100]]), freeBytes: () => 1e9 }) }));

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
