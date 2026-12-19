// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '../../test/render';
import { track } from '../library-store/testRows';
import type { SongListProps } from './SongList';
import { useNativeSongRows } from './nativeSongRows';

const mocks = vi.hoisted(() => ({
  run: vi.fn(),
  tapFeedback: vi.fn(),
  likes: new Map<string, boolean>(),
}));

vi.mock('../../modules/lists', () => ({ Lists: null }));
vi.mock('../account/AccountProvider', () => ({ useSharingEnabled: () => false, useWantlistEnabled: () => false }));
vi.mock('../data/artwork', () => ({ useArtworkSources: () => vi.fn() }));
vi.mock('../data/library', () => ({
  useLikeChanges: () => mocks.likes,
  useLikeFailures: () => new Map(),
  useLiked: () => false,
  useLikeFailure: () => undefined,
  useWanted: () => false,
  useWantFailure: () => undefined,
}));
vi.mock('../data/queries', () => ({ useRatingsEnabled: () => false }));
vi.mock('../data/realtime', () => ({ useRealtime: () => ({ offline: false }) }));
vi.mock('../downloads/DownloadsProvider', () => ({
  useAvailability: () => ({ canPlay: () => true, offline: false, viewer: null, downloaded: () => false }),
  useCanPlay: () => true,
  useDownloadManager: () => null,
  useTrackDownload: () => undefined,
  useViewer: () => null,
}));
vi.mock('../playback', () => ({
  useCurrentTrackState: () => null,
  usePlaybackActions: () => ({ playTracks: vi.fn(), continueFrom: vi.fn(), restartIfCurrent: vi.fn() }),
  useSessionSelection: () => ({ trackId: null, playing: false, context: null }),
  useTrackLoading: () => 'none',
}));
vi.mock('./shared', () => ({ tapFeedback: mocks.tapFeedback }));
vi.mock('./trackActions', () => ({
  trackActions: () => [],
  useDownloadedOnItsOwn: () => false,
  useTrackActionRunner: () => ({ run: mocks.run }),
}));

describe('useNativeSongRows', () => {
  beforeEach(() => {
    mocks.run.mockClear();
    mocks.tapFeedback.mockClear();
    mocks.likes.clear();
  });

  it('plays tap feedback when hearting and unhearting a song row', () => {
    const song = track('1', null, { title: 'Open Window', liked: false });
    const songs: SongListProps = { tracks: [song], onPlay: vi.fn(), onTrackMenu: vi.fn() };
    const { result } = renderHook(() => useNativeSongRows([{ id: 'album', songs }]));
    const item = result.current.ids.get('album')![0]!;

    expect(result.current.onAction({ type: 'heart', item })).toBe(true);
    expect(mocks.tapFeedback).toHaveBeenCalledTimes(1);
    expect(mocks.run).toHaveBeenLastCalledWith(song, expect.objectContaining({ id: 'like' }), expect.any(Object));

    mocks.likes.set(`track:${song.id}`, true);
    expect(result.current.onAction({ type: 'heart', item })).toBe(true);
    expect(mocks.tapFeedback).toHaveBeenCalledTimes(2);
    expect(mocks.run).toHaveBeenLastCalledWith(song, expect.objectContaining({ id: 'unlike' }), expect.any(Object));
  });
});
