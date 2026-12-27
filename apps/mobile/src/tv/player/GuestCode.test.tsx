// @vitest-environment jsdom
import { guestCodeColors, guestCodeShape } from '@squirmy/client-core/guest-code';
import type { JamInfo, JamLink } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GuestCode } from './GuestCode';
import type { PlayerView } from './model';
import { useGuestCode } from './useGuestCode';

const url = 'https://music.example/jam/token';
const id = '01900000-0000-7000-8000-0000000000a3';
const mocks = vi.hoisted(() => ({
  playback: { jam: undefined as JamInfo | undefined, canJam: true, detached: false, actions: { jam: vi.fn() } },
  jamLink: vi.fn<() => Promise<Pick<JamLink, 'url'>>>(),
  alert: vi.fn<(title: string, message: string, buttons: { text: string; onPress?: () => void }[]) => void>(),
  report: vi.fn(),
}));
vi.mock('react-native', () => {
  const Plain = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  class Value { constructor(public value: number) {} }
  return {
    Alert: { alert: mocks.alert }, View: Plain, Text: Plain,
    Animated: { View: Plain, Value, timing: () => ({ start: () => {} }) },
    StyleSheet: { create: (styles: unknown) => styles },
  };
});
vi.mock('expo-image', () => ({
  Image: ({ source, accessibilityLabel }: { source: { uri: string }; accessibilityLabel: string }) => <img src={source.uri} alt={accessibilityLabel} />,
}));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn() }));
vi.mock('../../inlineFeedback', () => ({ announce: vi.fn() }));
vi.mock('../../account/AccountProvider', () => ({ useSignedInApi: () => ({ sessions: { jamLink: mocks.jamLink } }) }));
vi.mock('../../playback', () => ({ usePlaybackState: () => mocks.playback, usePlaybackActions: () => mocks.playback.actions }));
vi.mock('../../player/usePlaybackStatus', () => ({ playbackStatus: { report: mocks.report } }));
vi.mock('../theme', () => ({ tv: { gutter: 80, radius: 12 }, type: {} }));

const session = { id, hostUserId: 'host', startedAt: 1, members: [], allowLibraryEdits: true } as JamInfo;
beforeEach(() => {
  Object.assign(mocks.playback, { jam: undefined, canJam: true, detached: false });
  mocks.playback.actions.jam.mockResolvedValue({ ok: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

function mount() {
  render(<QueryClientProvider client={new QueryClient()}><GuestCode id={id} artwork={{ id: 'cover', color: '#cc3344', version: 1 } as never} /></QueryClientProvider>);
}

it('draws the link in the playing cover’s colour, with its words underneath', async () => {
  mocks.jamLink.mockResolvedValue({ url });
  mount();
  const picture = await screen.findByAltText('QR code to join as a guest');
  const svg = atob(picture.getAttribute('src')!.split('base64,')[1]!);
  expect(svg).toContain(guestCodeShape(url).path);
  expect(svg).toContain(guestCodeColors('#cc3344').ink);
  expect(screen.getByText('Add a song')).toBeTruthy();
  expect(screen.getByText('Scan with your camera')).toBeTruthy();
});

it('says so when the link doesn’t load, and asks again by itself', async () => {
  vi.useFakeTimers();
  mocks.jamLink.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ url });
  mount();
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(screen.getByText('Couldn’t load the QR code.')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(10_100));
  expect(screen.getByAltText('QR code to join as a guest')).toBeTruthy();
  expect(screen.queryByText('Couldn’t load the QR code.')).toBeNull();
});

it('shows the code once a session starts, and keeps the rest of the view', async () => {
  const setView = vi.fn();
  const view: PlayerView = { panel: 'queue', artwork: 'compact' };
  const { result, rerender } = renderHook(props => useGuestCode(props, setView), { initialProps: view });
  expect(result.current).toMatchObject({ hosting: false, code: undefined });
  await act(async () => result.current!.start());
  expect(mocks.playback.actions.jam).toHaveBeenCalledWith({ action: 'start' });
  expect(setView).toHaveBeenCalledWith({ ...view, code: true });

  mocks.playback.jam = session;
  rerender({ ...view, code: true });
  expect(result.current).toMatchObject({ hosting: true, code: id });
  result.current!.toggleCode();
  expect(setView).toHaveBeenLastCalledWith({ ...view, code: false });
});

it('explains a refused start and asks before ending', async () => {
  const setView = vi.fn();
  mocks.playback.actions.jam.mockResolvedValue({ ok: false, error: 'offline' });
  const { result, rerender } = renderHook(() => useGuestCode({ panel: 'none' }, setView));
  await act(async () => result.current!.start());
  expect(mocks.report).toHaveBeenCalledWith({ message: 'Can’t do that while offline.' });
  expect(setView).not.toHaveBeenCalled();

  mocks.playback.jam = session;
  mocks.playback.actions.jam.mockClear();
  rerender();
  result.current!.end();
  expect(mocks.playback.actions.jam).not.toHaveBeenCalled();
  await act(async () => mocks.alert.mock.calls[0]![2].find(button => button.text === 'End session')!.onPress!());
  expect(mocks.playback.actions.jam).toHaveBeenCalledWith({ action: 'end' });
});

it('is not offered where a session can’t run', () => {
  mocks.playback.canJam = false;
  expect(renderHook(() => useGuestCode({ panel: 'none' }, vi.fn())).result.current).toBeNull();
  Object.assign(mocks.playback, { canJam: true, detached: true, jam: session });
  expect(renderHook(() => useGuestCode({ panel: 'none', code: true }, vi.fn())).result.current).toBeNull();
});
