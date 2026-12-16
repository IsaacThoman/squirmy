// @vitest-environment jsdom
import type { TrackSummary } from '@squirmy/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '../../test/render';
import { changeSession, jamRequest, Playback, song } from '../../test/playback';
import { trackActions } from '../library/trackActionList';
import { useNowPlayingMenu } from './useNowPlayingMenu';

const push = vi.fn();
vi.mock('expo-router', () => ({ useRouter: () => ({ push }) }));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn() }));
let shown = true;
vi.mock('./visibility', () => ({ usePlayerShown: () => shown }));
vi.mock('../library/trackActions', () => ({
  useRunTrackAction: () => vi.fn(),
  useTrackActions: (track: TrackSummary) => trackActions(track, {
    liked: false, playable: !track.blocked, offline: false, current: 'paused', download: undefined, onItsOwn: false, wantlist: false, sharing: true,
    viewer: { role: 'member', canAcquire: true, blockedArtistIds: track.blocked ? ['artist'] : [] },
  }),
}));

afterEach(() => { shown = true; push.mockClear(); jamRequest.mockClear(); vi.useRealTimers(); });

describe('useNowPlayingMenu', () => {
  it('puts song actions in the top row, playback controls in the list, and Block or Unblock last', async () => {
    const { result, rerender } = await act(async () => renderHook(track => useNowPlayingMenu(track), { initialProps: song, wrapper: Playback }));
    const sections = () => result.current.entries.map(section => section.children!.map(item => item.title));
    expect(sections()).toEqual([
      ['Save to Library', 'Download', 'Add to Playlist', 'Share'],
      ['Go to Album', 'Go to Artist', 'Track Info', 'Similar Songs', 'Add to Queue', 'Listen Together', 'Playback Devices', 'Playback Speed', 'Sleep Timer'],
      ['Block'],
    ]);
    const last = () => result.current.entries.at(-1)!.children![0]!;
    expect(last().destructive).toBe(true);
    expect(last().children?.map(item => item.title)).toEqual(['Block Song', 'Block Artist']);

    rerender({ ...song, blocked: true });
    expect(sections().at(-1)).toEqual(['Unblock']);
    expect(last().destructive).toBeFalsy();
    expect(last().children?.map(item => item.title)).toEqual(['Unblock Song', 'Unblock Artist']);
  });

  it('opens a host link directly and shows the guest count when already hosting', async () => {
    const host = { userId: '01900000-0000-7000-8000-0000000000a1', name: 'Alex', joinedAt: 1 };
    const guest = { userId: '01900000-0000-7000-8000-0000000000a2', name: 'Robin', joinedAt: 2 };
    const jam = { id: '01900000-0000-7000-8000-0000000000a3', hostUserId: host.userId, startedAt: 1, members: [host, guest] };
    jamRequest.mockResolvedValueOnce({ ok: true, jam });
    const { result } = await act(async () => renderHook(() => useNowPlayingMenu(song), { wrapper: Playback }));
    await act(async () => result.current.select('jam'));
    expect(jamRequest).toHaveBeenCalledExactlyOnceWith({ action: 'start' });
    expect(push).toHaveBeenCalledWith('/listen-together');
    act(() => changeSession({ jam }));
    const item = result.current.entries.flatMap(section => section.children ?? []).find(item => item.id === 'jam');
    expect(item).toMatchObject({ title: 'Listening Together', subtitle: '1 Guest' });
    act(() => result.current.select('jam'));
    expect(push).toHaveBeenCalledTimes(2);
    expect(jamRequest).toHaveBeenCalledOnce();
  });

  it('opens Squirmy’s device picker without needing to hold the AirPlay button', async () => {
    const { result } = await act(async () => renderHook(() => useNowPlayingMenu(song), { wrapper: Playback }));
    const devices = result.current.entries.flatMap(section => section.children ?? []).find(item => item.title === 'Playback Devices');
    expect(devices).toBeDefined();
    result.current.select(devices!.id);
    expect(push).toHaveBeenCalledExactlyOnceWith('/devices');
  });

  it('stops counting down while collapsed and catches up when reopened', async () => {
    vi.useFakeTimers();
    changeSession({ sleepTimer: { kind: 'time', durationMs: 60000, endsAt: Date.now() + 60000 } });
    const { result, rerender } = await act(async () => renderHook(() => useNowPlayingMenu(song), { wrapper: Playback }));
    const countdown = () => result.current.entries.flatMap(section => section.children ?? []).find(item => item.title === 'Sleep Timer')?.subtitle;
    const advance = (seconds: number) => act(() => { vi.advanceTimersByTime(seconds * 1000); });
    expect(countdown()).toBe('1:00');
    advance(1);
    expect(countdown()).toBe('0:59');
    shown = false;
    rerender();
    advance(5);
    expect(countdown()).toBe('0:59');
    shown = true;
    rerender();
    expect(countdown()).toBe('0:54');
    advance(1);
    expect(countdown()).toBe('0:53');
  });
});
