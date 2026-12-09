// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '../../test/render';
import { changeSession, downloaded, entry, Playback, setOffline, song, unavailable } from '../../test/playback';
import { eventShownMs } from './playbackStatus';
import { StreamFormat } from './StreamFormat.ios';

vi.mock('expo-router', () => ({ useRouter: () => ({}) }));
vi.mock('../theme', () => ({ createThemedStyles: (create: (colors: { text: string }) => object) => () => create({ text: '#fff' }) }));
vi.mock('../ui', () => ({ Icon: () => null }));
vi.mock('./design', () => ({ selectionFeedback: vi.fn() }));

const pill = () => screen.queryByText('Not Available Offline');
afterEach(() => vi.useRealTimers());

async function openPlayer(track = song) {
  vi.useFakeTimers();
  changeSession({ playing: true, current: entry(track, 'preparing') });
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

  it.each([song, unavailable])('clears on reconnect even if the server availability is $availability', async track => {
    await openPlayer(track);
    act(() => setOffline(true));
    expect(pill()).toBeTruthy();
    act(() => setOffline(false));
    expect(pill()).toBeNull();
  });
});
