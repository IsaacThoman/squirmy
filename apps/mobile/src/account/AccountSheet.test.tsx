// @vitest-environment jsdom
import type { ExternalAccount } from '@squirmy/client-core';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSheet as AndroidAccountSheet } from './AccountSheet.android';
import { AccountSheet as IosAccountSheet } from './AccountSheet';
import type { Server } from './server';

type Props = { children?: ReactNode; [key: string]: unknown };

const harness = vi.hoisted(() => ({
  server: {
    url: 'https://music.example.com',
    name: 'Home',
    version: '1.4.0',
    newAccounts: 'approval' as const,
    pendingMessage: '',
    wantlistEnabled: false,
    sharingEnabled: true,
    external: undefined as ExternalAccount | undefined,
  } as Server,
  user: { id: 'u1', username: 'alice', displayName: 'Alice', role: 'admin' as const, canUpload: true },
  others: [] as { key: string; id: string; server: Server; user: { id: string; username: string; displayName?: string | null }; usedAt: number; signedIn: boolean; current: boolean }[],
  kept: false,
  keptLine: '',
  keptSongs: undefined as string | undefined,
  showsUploadsCalls: [] as boolean[],
  listeningNowCalls: 0,
  listeningNowItems: [{ username: 'bob', displayName: 'Bob', track: { title: 'Song', artistCredit: 'Artist' }, albumTitle: 'Album' }],
  removeAccount: vi.fn(),
  longPressHaptic: vi.fn(),
  openMenu: vi.fn(),
}));

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', isTV: false },
  Pressable: ({ children, onPress, onLongPress }: Props) => (
    <button type="button" onClick={onPress as (() => void) | undefined}
      onContextMenu={onLongPress as (() => void) | undefined}>{children}</button>
  ),
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: ({ children, accessibilityLabel }: Props) => <div aria-label={accessibilityLabel as string | undefined}>{children}</div>,
}));
vi.mock('expo-haptics', () => ({ selectionAsync: vi.fn() }));
vi.mock('@expo/ui/swift-ui', () => {
  const Pass = ({ children }: Props) => <div>{children}</div>;
  const Dialog = Object.assign(({ children }: Props) => <div>{children}</div>, {
    Trigger: Pass,
    Actions: Pass,
    Message: Pass,
  });
  return {
    Button: ({ label, children, onPress }: Props) => <button type="button" onClick={onPress as (() => void) | undefined}>{label as string}{children}</button>,
    ConfirmationDialog: Dialog,
    HStack: Pass,
    Section: ({ title, children }: Props) => <section aria-label={title as string | undefined}>{children}</section>,
    Spacer: () => null,
    Text: ({ children }: Props) => <span>{children}</span>,
    VStack: Pass,
  };
});
vi.mock('@expo/ui/swift-ui/modifiers', () => {
  const mod = () => ({});
  return {
    accessibilityElement: mod, accessibilityLabel: mod, background: mod, clipShape: mod, font: mod, foregroundStyle: mod, frame: mod,
    lineLimit: mod, minimumScaleFactor: mod, truncationMode: mod,
  };
});
vi.mock('../native/ActionMenu', () => ({
  ActionMenu: ({ anchor, entries, onSelect, trigger }: {
    anchor: ReactNode;
    entries: readonly { id: string; title: string; icon?: string; destructive?: boolean }[];
    onSelect: (id: string) => void;
    trigger: string;
  }) => (
    <div data-trigger={trigger}>
      {anchor}
      {entries.map(entry => (
        <button key={entry.id} type="button" data-destructive={entry.destructive ? 'true' : undefined}
          onClick={() => onSelect(entry.id)}>{entry.title}</button>
      ))}
    </div>
  ),
}));
vi.mock('../native/Controls', () => ({ plainButton: {} }));
vi.mock('../MenuSheet', () => ({
  useMenuSheet: () => ({ open: harness.openMenu, sheet: null }),
}));
vi.mock('../dev/gallery', () => ({ materialGalleryEnabled: false }));
vi.mock('../theme', () => ({ useColors: () => ({ accent: '#8B74F2', muted: '#888', danger: '#f00', text: '#fff' }) }));
vi.mock('../ui', () => ({ Icon: () => null }));
vi.mock('../material', () => ({
  Text: ({ children }: Props) => <span>{children}</span>,
  gutter: 16,
  haptics: { longPress: () => harness.longPressHaptic() },
  list: { avatar: 40, height: { two: 64 } },
  shape: { medium: 12, extraLarge: 28 },
  state: { pressed: 0.12 },
  useM3Colors: () => ({
    surfaceContainerHigh: '#222', surfaceContainerHighest: '#333', onSurface: '#fff', onSurfaceVariant: '#aaa',
    primaryContainer: '#444', onPrimaryContainer: '#fff',
  }),
  withAlpha: (color: string) => color,
}));
vi.mock('../SheetUI', () => ({
  SheetFrame: ({ title, children }: { title: string; children?: ReactNode }) => <main aria-label={title}>{children}</main>,
  SheetInfo: ({ title, subtitle }: { title: string; subtitle?: string }) => <div><span>{title}</span>{subtitle && <span>{subtitle}</span>}</div>,
  SheetNote: ({ children }: { children: string }) => <p>{children}</p>,
  SheetRow: ({ title, subtitle, onPress }: { title: string; subtitle?: string; onPress?: () => void }) => (
    <button type="button" onClick={onPress}><span>{title}</span>{subtitle && <span>{subtitle}</span>}</button>
  ),
  SheetRows: ({ title, children }: { title?: string; children?: ReactNode }) => <section aria-label={title}>{children}</section>,
}));
vi.mock('../SheetStack', () => ({
  SheetLink: ({ title, value }: { title: string; value?: string }) => <button type="button"><span>{title}</span>{value && <span>{value}</span>}</button>,
  SheetPage: ({ title, children }: { title: string; children?: ReactNode }) => <main aria-label={title}>{children}</main>,
  SheetRowLabel: ({ title }: { title: string }) => <span>{title}</span>,
}));
vi.mock('./AccountPages', () => ({ AccountPagesSheet: ({ children }: { children?: ReactNode }) => <div>{children}</div> }));
vi.mock('./AccountProvider', () => ({ unsavedSignIn: 'Unsaved sign-in' }));
vi.mock('./storageUsage', () => ({ accountTitle: (account: { user: { displayName?: string | null; username: string } }) => account.user.displayName ?? account.user.username }));
vi.mock('./uploads', () => ({
  useShowsUploads: (enabled: boolean) => {
    harness.showsUploadsCalls.push(enabled);
    return enabled;
  },
}));
vi.mock('./accountSheetModel', () => ({
  appLine: () => 'Squirmy for Test 1.0.0',
  useAccountSheet: () => ({
    router: { push: vi.fn(), replace: vi.fn() },
    state: { status: 'signedIn', server: harness.server, user: harness.user, token: 'tok' },
    unsaved: false,
    others: harness.others,
    kept: harness.kept,
    keptLine: harness.keptLine,
    keptSongs: harness.keptSongs,
    close: vi.fn(),
    switchTo: () => vi.fn(),
    removeAccount: harness.removeAccount,
    addAccount: vi.fn(),
    confirmSignOut: vi.fn(),
    signOutPrompt: () => ({ title: 'Sign out?', message: 'Bye', signOut: vi.fn() }),
  }),
  useListeningNow: () => {
    harness.listeningNowCalls += 1;
    return harness.listeningNowItems;
  },
}));

const subsonicServer: Server = {
  url: 'https://navidrome.example.com',
  name: 'Navidrome',
  version: '1.16.1',
  newAccounts: 'off',
  pendingMessage: '',
  wantlistEnabled: false,
  sharingEnabled: false,
  protocol: 'subsonic',
  external: {
    kind: 'subsonic',
    username: 'alice',
    userId: 'u1',
    serverName: 'Navidrome',
    version: '1.16.1',
    deviceId: 'dev1',
    libraries: [{ id: '1', name: 'Lossless' }],
    libraryId: '1',
    canDownload: true,
  },
};

const jellyfinServer: Server = {
  url: 'https://jellyfin.example.com',
  name: 'Jellyfin',
  version: '',
  newAccounts: 'off',
  pendingMessage: '',
  wantlistEnabled: false,
  sharingEnabled: false,
  protocol: 'jellyfin',
  external: {
    kind: 'jellyfin',
    username: 'alice',
    userId: 'u1',
    serverName: 'Jellyfin',
    version: '',
    deviceId: 'dev1',
    libraries: [{ id: 'lib1', name: 'Music' }],
    libraryId: 'lib1',
    canDownload: false,
  },
};

beforeEach(() => {
  vi.stubGlobal('__DEV__', false);
  harness.server = {
    url: 'https://music.example.com',
    name: 'Home',
    version: '1.4.0',
    newAccounts: 'approval',
    pendingMessage: '',
    wantlistEnabled: false,
    sharingEnabled: true,
  };
  harness.others = [{
    key: 'other',
    id: 'other',
    server: jellyfinServer,
    user: { id: 'u2', username: 'carol', displayName: 'Carol' },
    usedAt: 1,
    signedIn: true,
    current: false,
  }];
  harness.kept = false;
  harness.keptLine = '';
  harness.keptSongs = undefined;
  harness.showsUploadsCalls = [];
  harness.listeningNowCalls = 0;
  harness.removeAccount.mockClear();
  harness.longPressHaptic.mockClear();
  harness.openMenu.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AccountSheet external account gating (iOS & Android)', () => {
  it('shows Uploads, Sign In a Device, Downloads, Listening Now and external switcher metadata on Squirmy', () => {
    const ios = render(<IosAccountSheet />);
    expect(harness.showsUploadsCalls).toEqual([true]);
    expect(harness.listeningNowCalls).toBe(1);
    expect(screen.getByText('Carol')).toBeTruthy();
    expect(screen.getByText('Jellyfin · Music')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add Account' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Downloads' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Your Uploads' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign In a Device' })).toBeTruthy();
    expect(screen.getByLabelText('Listening Now')).toBeTruthy();
    expect(screen.getByText(/Server version 1\.4\.0/)).toBeTruthy();
    ios.unmount();

    harness.showsUploadsCalls = [];
    harness.listeningNowCalls = 0;
    render(<AndroidAccountSheet />);
    expect(harness.showsUploadsCalls).toEqual([true]);
    expect(harness.listeningNowCalls).toBe(1);
    expect(screen.getByText('alice · Admin')).toBeTruthy();
    expect(screen.getByText('Playback, library, account')).toBeTruthy();
    expect(screen.getByText('Downloads')).toBeTruthy();
    expect(screen.getByText('Your uploads')).toBeTruthy();
    expect(screen.getByText('Sign in a device…')).toBeTruthy();
    expect(screen.getByLabelText('Listening now')).toBeTruthy();
  });

  it('hides Uploads, Pairing and Listening Now on Subsonic while keeping Switcher, Settings, Downloads (canDownload=true) and Sign Out', () => {
    harness.server = subsonicServer;

    const ios = render(<IosAccountSheet />);
    expect(harness.showsUploadsCalls).toEqual([false]);
    expect(harness.listeningNowCalls).toBe(0);
    expect(screen.getByText('Navidrome · OpenSubsonic · Lossless')).toBeTruthy();
    expect(screen.getByText('Carol')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add Account' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Downloads' })).toBeTruthy();
    expect(screen.getAllByText('Sign Out').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Your Uploads' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign In a Device' })).toBeNull();
    expect(screen.queryByLabelText('Listening Now')).toBeNull();
    expect(screen.getByText(/OpenSubsonic version 1\.16\.1/)).toBeTruthy();
    ios.unmount();

    harness.showsUploadsCalls = [];
    harness.listeningNowCalls = 0;
    render(<AndroidAccountSheet />);
    expect(harness.showsUploadsCalls).toEqual([false]);
    expect(harness.listeningNowCalls).toBe(0);
    expect(screen.getByText('alice · OpenSubsonic')).toBeTruthy();
    expect(screen.getByText('Navidrome · Lossless')).toBeTruthy();
    expect(screen.queryByText(/Admin|Member/)).toBeNull();
    expect(screen.getByText('Playback, library, storage')).toBeTruthy();
    expect(screen.queryByText(/scrobbling/i)).toBeNull();
    expect(screen.getByText('Downloads')).toBeTruthy();
    expect(screen.getByText('Sign out')).toBeTruthy();
    expect(screen.queryByText('Your uploads')).toBeNull();
    expect(screen.queryByText('Sign in a device…')).toBeNull();
    expect(screen.queryByLabelText('Listening now')).toBeNull();
  });

  it('keeps saved downloads reachable on both platforms after permission is revoked', () => {
    harness.server = jellyfinServer;
    harness.kept = true;
    const ios = render(<IosAccountSheet />);
    expect(screen.getByRole('button', { name: 'Downloads' })).toBeTruthy();
    ios.unmount();
    render(<AndroidAccountSheet />);
    expect(screen.getByText('Downloads')).toBeTruthy();
  });

  it('hides Downloads when canDownload is false on Jellyfin and omits empty version text', () => {
    harness.server = jellyfinServer;

    const ios = render(<IosAccountSheet />);
    expect(screen.queryByRole('button', { name: 'Downloads' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Your Uploads' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign In a Device' })).toBeNull();
    expect(screen.getAllByText('Jellyfin · Music').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Jellyfin · Jellyfin/)).toBeNull();
    expect(screen.getByText((_, node) => node?.tagName === 'P' && node.textContent === 'Squirmy for Test 1.0.0\nJellyfin')).toBeTruthy();
    ios.unmount();

    render(<AndroidAccountSheet />);
    expect(screen.getByText('Playback, storage')).toBeTruthy();
    expect(screen.queryByText('Downloads')).toBeNull();
    expect(screen.queryByText('Your uploads')).toBeNull();
    expect(screen.queryByText('Sign in a device…')).toBeNull();
    expect(screen.getByText('alice · Jellyfin')).toBeTruthy();
    expect(screen.getByText((_, node) => node?.tagName === 'P' && node.textContent === 'Squirmy for Test 1.0.0\nJellyfin')).toBeTruthy();
  });

  it('offers Remove Account on long press for other accounts on iOS and Android', () => {
    const signedOutAccount = {
      key: 'signed-out',
      id: 'signed-out',
      server: harness.server,
      user: { id: 'u3', username: 'apple-demo', displayName: null },
      usedAt: 0,
      signedIn: false,
      current: false,
    };
    harness.others = [...harness.others, signedOutAccount];

    const ios = render(<IosAccountSheet />);
    const removeButtons = screen.getAllByRole('button', { name: 'Remove Account' });
    expect(removeButtons).toHaveLength(2);
    expect(removeButtons[0]?.getAttribute('data-destructive')).toBe('true');
    fireEvent.click(removeButtons[1]!);
    expect(harness.removeAccount).toHaveBeenCalledWith(signedOutAccount);
    ios.unmount();

    harness.removeAccount.mockClear();
    render(<AndroidAccountSheet />);
    const row = screen.getByText('apple-demo').closest('button')!;
    fireEvent.contextMenu(row);
    expect(harness.longPressHaptic).toHaveBeenCalledTimes(1);
    expect(harness.openMenu).toHaveBeenCalledWith(
      'apple-demo',
      [expect.objectContaining({
        title: 'Remove account',
        icon: 'person.crop.circle.badge.minus',
        destructive: true,
      })],
      'Home · Signed out',
    );
    const choices = harness.openMenu.mock.calls[0]![1] as { onPress: () => void }[];
    choices[0]!.onPress();
    expect(harness.removeAccount).toHaveBeenCalledWith(signedOutAccount);

    // Add account row has no long-press menu.
    harness.openMenu.mockClear();
    fireEvent.contextMenu(screen.getByText('Add account').closest('button')!);
    expect(harness.openMenu).not.toHaveBeenCalled();
  });
});
