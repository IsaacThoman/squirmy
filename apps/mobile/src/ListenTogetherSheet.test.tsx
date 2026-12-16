// @vitest-environment jsdom
import { queryKeys, type JamInfo, type JamLink } from '@squirmy/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AlertButtonSpec } from './dialogButtons';
import type { SheetSwitchProps } from './SheetUI';

const host = { userId: '01900000-0000-7000-8000-0000000000a1', name: 'Alex', joinedAt: 1 };
const guest = { userId: '01900000-0000-7000-8000-0000000000a2', name: 'Robin', joinedAt: 2 };
const jam: JamInfo = { id: '01900000-0000-7000-8000-0000000000a3', hostUserId: host.userId, startedAt: 1, members: [host, guest], allowLibraryEdits: true };
const link = { url: 'https://music.example/jam/token', qrCodeDataUrl: 'data:image/svg+xml;base64,PHN2Zy8+' };
const mocks = vi.hoisted(() => ({
  os: 'ios' as 'ios' | 'android',
  playback: { jam: undefined as JamInfo | undefined, detached: false, canJam: true, connection: 'online' },
  jamLink: vi.fn<() => Promise<JamLink>>(),
  jam: vi.fn(),
  copy: vi.fn(),
  share: vi.fn(),
  close: vi.fn(),
  announce: vi.fn(),
  alert: vi.fn<(title: string, message: string, buttons: AlertButtonSpec[]) => void>(),
}));

vi.mock('react-native', () => ({
  Platform: { get OS() { return mocks.os; } }, Share: { share: mocks.share },
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn() }));
vi.mock('expo-clipboard', () => ({ setStringAsync: mocks.copy }));
vi.mock('expo-image', () => ({
  Image: ({ source, accessibilityLabel, cachePolicy, onError }: { source: { uri: string }; accessibilityLabel: string; cachePolicy: string; onError: () => void }) =>
    <img src={source.uri} alt={accessibilityLabel} data-cache={cachePolicy} onError={onError} />,
}));
vi.mock('expo-router', () => ({ useLocalSearchParams: () => ({}), useRouter: () => ({}) }));
vi.mock('./account/AccountProvider', () => ({ useSignedInApi: () => ({ sessions: { jamLink: mocks.jamLink } }) }));
vi.mock('./closeSheet', () => ({ closeSheet: mocks.close }));
vi.mock('./dialog', () => ({ showAlert: mocks.alert }));
vi.mock('./inlineFeedback', () => ({ announce: mocks.announce }));
vi.mock('./playback', () => ({
  useJam: () => mocks.playback.jam,
  usePlaybackState: () => mocks.playback,
  usePlaybackActions: () => ({ jam: mocks.jam }),
}));
vi.mock('./thisDevice', () => ({ deviceNoun: () => 'phone' }));
vi.mock('./SheetUI', () => {
  const button = ({ title, onPress }: { title: string; onPress: () => void }) => <button type="button" onClick={onPress}>{title}</button>;
  return {
    SheetFrame: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    SheetRows: ({ title, footer, children }: { title?: string; footer?: string; children: ReactNode }) => <div>{title}{children}{footer}</div>,
    SheetSwitch: ({ label, value, onChange, disabled }: SheetSwitchProps) =>
      <input type="checkbox" role="switch" aria-label={label} checked={value} disabled={disabled} onChange={event => onChange(event.target.checked)} />,
    SheetInfo: ({ title }: { title: string }) => <div>{title}</div>,
    SheetRow: button,
    SheetAction: button,
    SheetLoading: ({ label }: { label: string }) => <div>{label}</div>,
    SheetNote: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    SheetPicture: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  };
});

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.os = 'ios';
  mocks.playback.jam = jam;
  mocks.playback.detached = false;
  mocks.playback.canJam = true;
  mocks.playback.connection = 'online';
  mocks.jamLink.mockResolvedValue(link);
  mocks.jam.mockResolvedValue({ ok: true, jam });
  mocks.copy.mockResolvedValue(true);
  mocks.share.mockResolvedValue({});
});
afterEach(cleanup);

async function sheet() {
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { ListenTogetherSheet } = await import('./ListenTogetherSheet');
  const client = new QueryClient();
  const content = () => <QueryClientProvider client={client}><ListenTogetherSheet /></QueryClientProvider>;
  const view = render(content());
  return {
    client, unmount: view.unmount,
    update: (value: JamInfo | undefined) => {
      mocks.playback.jam = value;
      view.rerender(content());
    },
  };
}

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const confirm = () => act(() => mocks.alert.mock.lastCall![2].find(button => button.style !== 'cancel')!.onPress!());

describe('the Listen Together host sheet', () => {
  it.each(['ios', 'android'] as const)('shows the server QR code and copies and shares the same link on %s', async os => {
    mocks.os = os;
    const { client, unmount } = await sheet();
    const code = await screen.findByRole('img', { name: 'Scan to control playback' });
    expect(code.getAttribute('src')).toBe(link.qrCodeDataUrl);
    expect(code.getAttribute('data-cache')).toBe('none');
    expect(screen.getByText(/without signing in.*stay silent/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /invite|join|Alex/i })).toBeNull();
    press(/copy link/i);
    expect(await screen.findByText('Copied')).toBeTruthy();
    expect(mocks.copy).toHaveBeenCalledWith(link.url);
    expect(mocks.announce).toHaveBeenCalledWith('Link copied');
    press(/share link/i);
    expect(mocks.share).toHaveBeenCalledWith(os === 'ios' ? { url: link.url } : { message: link.url });
    unmount();
    await waitFor(() => expect(client.getQueryData(queryKeys.jamLink(jam.id))).toBeUndefined());
  });

  it.each(['ios', 'android'] as const)('changes library permissions on %s without interrupting the session or changing its code', async os => {
    mocks.os = os;
    mocks.playback.jam = { ...jam, members: [host] };
    const { update } = await sheet();
    await screen.findByRole('img');
    const toggle = screen.getByRole<HTMLInputElement>('switch', { name: 'Allow guests to edit library' });
    expect(toggle.checked).toBe(true);
    expect(screen.getByText(/including private playlists.*stay after the session ends/)).toBeTruthy();
    const pending = Promise.withResolvers<{ ok: true; jam: JamInfo }>();
    mocks.jam.mockReturnValueOnce(pending.promise);
    fireEvent.click(toggle);
    expect(mocks.jam).toHaveBeenCalledExactlyOnceWith({ action: 'setLibraryEdits', allowed: false });
    expect(toggle.disabled).toBe(true);
    const viewOnly = { ...jam, allowLibraryEdits: false };
    update(viewOnly);
    expect(toggle.checked).toBe(false);
    expect(screen.getByText(/still browse your library, including private playlists, edit the queue and control playback/)).toBeTruthy();
    await act(async () => pending.resolve({ ok: true, jam: viewOnly }));
    expect(toggle.disabled).toBe(false);

    await act(async () => { fireEvent.click(toggle); });
    expect(mocks.jam).toHaveBeenLastCalledWith({ action: 'setLibraryEdits', allowed: true });
    update(jam);
    expect(toggle.checked).toBe(true);
    expect(screen.getByText('Robin')).toBeTruthy();
    expect(mocks.jamLink).toHaveBeenCalledOnce();
  });

  it('retains the last confirmed permission on a refusal and omits the control on older servers', async () => {
    const { update } = await sheet();
    await screen.findByRole('img');
    mocks.jam.mockResolvedValueOnce({ ok: false, error: 'timeout' });
    const toggle = screen.getByRole<HTMLInputElement>('switch');
    fireEvent.click(toggle);
    expect(await screen.findByText(/The server didn’t answer/)).toBeTruthy();
    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(false);
    expect(mocks.announce).toHaveBeenCalledWith('The server didn’t answer. Try again.');
    update({ ...jam, allowLibraryEdits: false });
    expect(toggle.checked).toBe(false);
    expect(screen.queryByText(/The server didn’t answer/)).toBeNull();
    update({ ...jam, allowLibraryEdits: undefined });
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByRole('img')).toBeTruthy();
  });

  it('refreshes the QR code only when the link changes, including when removing a guest', async () => {
    const { update } = await sheet();
    await screen.findByRole('img');
    press('Copy Link');
    await screen.findByText('Copied');
    update({ ...jam, members: [host, { ...guest, name: 'River' }] });
    expect(mocks.jamLink).toHaveBeenCalledTimes(1);
    press('River');
    expect(mocks.alert.mock.lastCall![1]).toContain('link and QR code will change');
    expect(mocks.jam).not.toHaveBeenCalled();
    confirm();
    await waitFor(() => expect(mocks.jam).toHaveBeenCalledWith({ action: 'remove', userId: guest.userId }));

    const replacement = { url: link.url + '2', qrCodeDataUrl: link.qrCodeDataUrl + '2' };
    mocks.jamLink.mockResolvedValue(replacement);
    update({ ...jam, id: '01900000-0000-7000-8000-0000000000a4', members: [host] });
    expect(screen.queryByText('Copied')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    expect((await screen.findByRole('img')).getAttribute('src')).toBe(replacement.qrCodeDataUrl);
    expect(screen.getByText(/Waiting for guests/)).toBeTruthy();
    press('Share Link');
    expect(mocks.share).toHaveBeenCalledWith({ url: replacement.url });
    press('New Link');
    expect(mocks.alert.mock.lastCall![1]).toContain('Current guests stay connected');
    confirm();
    await waitFor(() => expect(mocks.jam).toHaveBeenCalledWith({ action: 'rotate' }));
  });

  it('confirms ending the session and closes even when the session clears before the reply', async () => {
    const { update } = await sheet();
    await screen.findByRole('img');
    const pending = Promise.withResolvers<{ ok: true; jam: null }>();
    mocks.jam.mockReturnValueOnce(pending.promise);
    press('End Session');
    expect(mocks.jam).not.toHaveBeenCalled();
    confirm();
    expect(mocks.jam).toHaveBeenCalledWith({ action: 'end' });
    update(undefined);
    expect(screen.queryByRole('img')).toBeNull();
    await act(async () => pending.resolve({ ok: true, jam: null }));
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  it('offers recovery when the query, clipboard or share sheet fails', async () => {
    mocks.jamLink.mockRejectedValueOnce(new Error('offline'));
    mocks.copy.mockResolvedValueOnce(false);
    mocks.share.mockRejectedValueOnce(new Error('unavailable'));
    await sheet();
    await screen.findByText('Couldn’t load the link.');
    press('Try Again');
    await screen.findByRole('img');
    press('Copy Link');
    expect(await screen.findByText(/Couldn’t copy/)).toBeTruthy();
    press('Share Link');
    expect(await screen.findByText(/Couldn’t share/)).toBeTruthy();
  });

  it('keeps the copy and share actions available if the device cannot draw the QR code', async () => {
    await sheet();
    fireEvent.error(await screen.findByRole('img'));
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByText(/Couldn’t display the QR code/)).toBeTruthy();
    press('Copy Link');
    await screen.findByText('Copied');
    press('Share Link');
    expect(mocks.copy).toHaveBeenCalledWith(link.url);
    expect(mocks.share).toHaveBeenCalledWith({ url: link.url });
  });

  it('hides the QR code and controls when this device is detached', async () => {
    mocks.playback.detached = true;
    mocks.playback.canJam = false;
    await sheet();
    expect(screen.getByText(/Rejoin your other devices/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(mocks.jamLink).not.toHaveBeenCalled();
  });

  it('waits for the shared playback session before requesting a link', async () => {
    mocks.playback.canJam = false;
    mocks.playback.connection = 'connecting';
    await sheet();
    expect(screen.getByText(/Connect to your server/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(mocks.jamLink).not.toHaveBeenCalled();
  });

  it('never starts or tries to share a legacy session from an older server', async () => {
    mocks.playback.canJam = false;
    const { update } = await sheet();
    expect(screen.getByText(/Update your Squirmy server/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    update(undefined);
    expect(screen.queryByRole('button')).toBeNull();
    expect(mocks.jamLink).not.toHaveBeenCalled();
    expect(mocks.jam).not.toHaveBeenCalled();
  });
});
