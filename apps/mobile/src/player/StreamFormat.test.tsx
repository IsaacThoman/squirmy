// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '../../test/render';
import { changeSession, downloaded, entry, Playback, setOffline, song } from '../../test/playback';
import { eventShownMs } from './playbackStatus';
import { StreamFormat } from './StreamFormat.ios';

vi.mock('expo-router', () => ({ useRouter: () => ({}) }));
vi.mock('../theme', () => ({ createThemedStyles: (create: (colors: { text: string }) => object) => () => create({ text: '#fff' }) }));
vi.mock('../ui', () => ({ Icon: () => null }));
vi.mock('./design', () => ({ selectionFeedback: vi.fn() }));

const pill = () => screen.queryByText('Not Available Offline');
afterEach(() => vi.useRealTimers());

async function openPlayer() {
  vi.useFakeTimers();
  changeSession({ playing: true, current: entry(song, 'preparing') });
  await act(async () => { render(<StreamFormat />, { wrapper: Playback }); });
}

describe('the Now Playing offline pill', () => {
  it('shows when playback has to pause offline and clears on skipping to a downloaded song', async () => {
    await openPlayer();
    expect(pill()).toBeNull();
    act(() => setOffline(true));
    expect(pill()).toBeTruthy();
    expect(screen.getByLabelText('Only downloaded or cached songs play offline.')).toBeTruthy();
    act(() => changeSession({ current: entry(downloaded) }));
    expect(pill()).toBeNull();
    act(() => { vi.advanceTimersByTime(eventShownMs); });
    expect(pill()).toBeNull();
  });

  it('clears when the server reconnects while the song is paused', async () => {
    await openPlayer();
    act(() => setOffline(true));
    expect(pill()).toBeTruthy();
    act(() => setOffline(false));
    expect(pill()).toBeNull();
  });
});
