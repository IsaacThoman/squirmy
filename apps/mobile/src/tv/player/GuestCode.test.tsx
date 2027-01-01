// @vitest-environment jsdom
import { guestCodeShape } from '@squirmy/client-core/guest-code';
import type { JamInfo, JamLink } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GuestCode } from './GuestCode';
import { ListenTogetherScreen } from './ListenTogether';
import { useGuestCode } from './useGuestCode';

const url = 'https://music.example/jam/q7Vf2KxW9bTnR4mZc8LpYd3HsJ6gAe1U';
const id = '01900000-0000-7000-8000-0000000000a3';
const mocks = vi.hoisted(() => ({
  playback: { jam: undefined as JamInfo | undefined, canJam: true, detached: false, connection: 'online', actions: { jam: vi.fn() } },
  jamLink: vi.fn<() => Promise<Pick<JamLink, 'url'>>>(),
  alert: vi.fn<(title: string, message: string, buttons: { text: string; onPress?: () => void }[]) => void>(),
  back: vi.fn(),
  saved: null as unknown,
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
vi.mock('../../BrandMark', () => ({ BrandMark: () => <span data-testid="squirmy" /> }));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn() }));
vi.mock('../../inlineFeedback', () => ({ announce: vi.fn() }));
vi.mock('../../account/AccountProvider', () => ({ useSignedInApi: () => ({ sessions: { jamLink: mocks.jamLink } }) }));
vi.mock('../../playback', () => ({ usePlaybackState: () => mocks.playback, usePlaybackActions: () => mocks.playback.actions }));
vi.mock('expo-router', () => ({ useRouter: () => ({ back: mocks.back, canGoBack: () => true }) }));
vi.mock('../../data/accountStorage', () => ({ accountItem: () => ({ read: () => mocks.saved, write: (value: unknown) => { mocks.saved = value; } }) }));
vi.mock('./SidePanel', () => ({
  panel: {},
  SidePanel: ({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) => <section aria-label={title}>{subtitle}{children}</section>,
  PanelRow: ({ title, value, disabled, onPress }: { title: string; value?: string; disabled?: boolean; onPress: () => void }) =>
    <button type="button" disabled={disabled} onClick={onPress}>{[title, value].filter(Boolean).join(', ')}</button>,
}));
vi.mock('../theme', () => ({ colors: {}, tv: { gutter: 80, radius: 12 }, type: {} }));

const session = { id, hostUserId: 'host', startedAt: 1, members: [], allowLibraryEdits: true } as JamInfo;
beforeEach(() => {
  Object.assign(mocks.playback, { jam: undefined, canJam: true, detached: false, connection: 'online' });
  mocks.playback.actions.jam.mockResolvedValue({ ok: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

function wrap(children: ReactNode) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}
function mount() {
  render(wrap(<GuestCode id={id} top={0} offset={0 as never} />));
}
function Corner() {
  return <output>{useGuestCode(mocks.playback.jam)[0] ? 'shown' : 'hidden'}</output>;
}
const corner = () => screen.getByRole('status').textContent;
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

it('draws a white corner code without a caption', async () => {
  mocks.jamLink.mockResolvedValue({ url });
  mount();
  const picture = await screen.findByAltText('Scan to add a song');
  const svg = atob(picture.getAttribute('src')!.split('base64,')[1]!);
  expect(svg).toContain(guestCodeShape(url, 'Q').path);
  expect(svg).toContain('fill="#fff"');
  expect(screen.getByTestId('squirmy')).toBeTruthy();
  expect(screen.queryByText('Add a song')).toBeNull();
  expect(screen.queryByText('Scan with your camera')).toBeNull();
});

it('says so when the link doesn’t load, and asks again by itself', async () => {
  vi.useFakeTimers();
  mocks.jamLink.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ url });
  mount();
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(screen.getByText('Couldn’t load the QR code.')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(10_100));
  expect(screen.getByAltText('Scan to add a song')).toBeTruthy();
  expect(screen.queryByText('Couldn’t load the QR code.')).toBeNull();
});

it('starts a session from its panel and leaves the code off Now Playing until asked', async () => {
  mocks.jamLink.mockResolvedValue({ url });
  const screens = () => wrap(<><ListenTogetherScreen /><Corner /></>);
  const { rerender } = render(screens());
  press('Start listening together');
  expect(mocks.playback.actions.jam).toHaveBeenCalledExactlyOnceWith({ action: 'start' });
  await act(async () => {});

  mocks.playback.jam = session;
  rerender(screens());
  const panelCode = await screen.findByAltText('QR code to join as a guest');
  expect(atob(panelCode.getAttribute('src')!.split('base64,')[1]!)).toContain(guestCodeShape(url).path);
  expect(screen.queryByTestId('squirmy')).toBeNull();
  expect(corner()).toBe('hidden');
  press('Show QR code on Now Playing, Off');
  expect(corner()).toBe('shown');

  // A new link keeps it up. Another session starts without it.
  mocks.playback.jam = { ...session, id: '01900000-0000-7000-8000-0000000000a4' };
  rerender(screens());
  expect(corner()).toBe('shown');
  mocks.playback.jam = { ...session, startedAt: 2 };
  rerender(screens());
  expect(corner()).toBe('hidden');
});

it('explains a refused start', async () => {
  mocks.playback.actions.jam.mockResolvedValue({ ok: false, error: 'timeout' });
  render(wrap(<ListenTogetherScreen />));
  press('Start listening together');
  expect(await screen.findByText('The server didn’t answer. Try again.')).toBeTruthy();
});

it('asks before ending, then closes', async () => {
  mocks.jamLink.mockResolvedValue({ url });
  mocks.playback.jam = session;
  render(wrap(<ListenTogetherScreen />));
  press('End session');
  expect(mocks.playback.actions.jam).not.toHaveBeenCalled();
  await act(async () => mocks.alert.mock.calls[0]![2].find(button => button.text === 'End session')!.onPress!());
  expect(mocks.playback.actions.jam).toHaveBeenCalledWith({ action: 'end' });
  expect(mocks.back).toHaveBeenCalledOnce();
});

it('can’t start while this Apple TV plays separately', () => {
  mocks.playback.detached = true;
  render(wrap(<ListenTogetherScreen />));
  expect(screen.getByRole('button', { name: 'Start listening together' })).toHaveProperty('disabled', true);
  expect(screen.getByText('This device plays separately. Rejoin your other devices first.')).toBeTruthy();
});
