// @vitest-environment jsdom
import { ApiError } from '@squirmy/client-core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect, useImperativeHandle, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthFieldProps, AuthLinkProps, AuthPageProps, AuthSectionProps, AuthSubmitProps } from './AuthForm';
import { PendingScreen, SignInScreen } from './AuthScreens';

const harness = vi.hoisted(() => ({
  account: {
    state: {} as Record<string, unknown>,
    unsaved: false,
    signIn: vi.fn(),
    quickConnect: vi.fn(),
    signInWithCode: vi.fn(),
    signInWithSso: vi.fn(),
    signInWithPasskey: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
    addAccount: vi.fn(),
    cancelAdd: null as (() => void) | null,
  },
  fieldClears: new Map<string, ReturnType<typeof vi.fn<() => void>>>(),
  backHandlers: [] as (() => void)[],
}));

vi.mock('react-native', () => ({
  Linking: { openURL: vi.fn() },
  Platform: { OS: 'ios' },
}));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('../thisDevice', () => ({ deviceNoun: () => 'iPhone' }));
vi.mock('expo-haptics', () => ({
  notificationAsync: vi.fn(),
  selectionAsync: vi.fn(),
  NotificationFeedbackType: { Success: 'success', Error: 'error' },
}));
vi.mock('../../modules/passkeys', () => ({ PasskeyError: class extends Error {}, supportsPasskeys: () => false }));
vi.mock('./AccountProvider', () => ({
  SsoError: class extends Error { constructor(readonly code: string) { super(code); } },
  unsavedSignIn: 'Unsaved',
  useAccount: () => harness.account,
}));
vi.mock('./approval', () => ({ useApprovalSocket: () => undefined }));
vi.mock('./accountSheetModel', () => ({ signOutText: () => ['Sign Out', ''] }));
vi.mock('./storage', () => ({ lastUsername: () => 'alice', rememberUsername: vi.fn() }));
vi.mock('./storageUsage', () => ({ accountTitle: () => 'Alice' }));
vi.mock('./DeleteAccountScreen', () => ({
  DeleteAccountScreen: ({ onClose }: { onClose: () => void }) => (
    <div>
      <h1>Delete Account</h1>
      <button type="button" onClick={onClose}>Close Delete</button>
    </div>
  ),
}));
vi.mock('../systemBack', () => ({
  SystemBack: ({ enabled, onBack }: { enabled: boolean; onBack: () => void }) => {
    useEffect(() => {
      if (!enabled) return;
      harness.backHandlers.push(onBack);
      return () => { harness.backHandlers = harness.backHandlers.filter(h => h !== onBack); };
    }, [enabled, onBack]);
    return null;
  },
}));
vi.mock('../dialog', () => ({ showAlert: vi.fn() }));
vi.mock('./AuthForm', () => ({
  AuthPage: ({ title, children }: AuthPageProps) => <div><h1>{title}</h1>{children}</div>,
  AuthSection: ({ footer, children }: AuthSectionProps) => <section>{children}{footer ? <p>{footer}</p> : null}</section>,
  AuthServer: () => <div />,
  AuthNote: ({ text }: { text: string }) => <p>{text}</p>,
  AuthLink: ({ title, onPress }: AuthLinkProps) => <button type="button" onClick={onPress}>{title}</button>,
  AuthSubmit: ({ title, disabled, onPress }: AuthSubmitProps) => (
    <button type="button" disabled={disabled} onClick={onPress}>{title}</button>
  ),
  AuthField: ({ kind, placeholder, value, onChange, ref }: AuthFieldProps) => {
    let clear = harness.fieldClears.get(kind);
    if (!clear) {
      clear = vi.fn<() => void>();
      harness.fieldClears.set(kind, clear);
    }
    useImperativeHandle(ref, () => ({ focus: () => undefined, clear }), [clear]);
    return <input aria-label={placeholder} value={value} onChange={e => onChange(e.target.value)} />;
  },
}));

const server = {
  url: 'https://music.example.com', name: 'Home Server', version: '1.0.0', newAccounts: 'off',
  pendingMessage: 'Waiting for approval', wantlistEnabled: false, sharingEnabled: false,
  passkeysAvailable: false, passwordLogin: true, ssoName: null,
};

function wrap(node: ReactNode) {
  const client = new QueryClient();
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  harness.fieldClears.clear();
  harness.backHandlers = [];
  harness.account.signIn.mockReset();
  harness.account.signInWithCode.mockReset();
});

afterEach(cleanup);

describe('SignInScreen 2FA invalid code clearing', () => {
  it('clears the native 2FA code field via its FieldHandle ref on invalid_code', async () => {
    harness.account.state = { status: 'signIn', server, notice: null };
    harness.account.signIn.mockResolvedValueOnce({ twoFactor: 'challenge-1' });
    harness.account.signInWithCode.mockRejectedValueOnce(new ApiError(401, 'invalid_code', 'Wrong code'));

    wrap(<SignInScreen />);
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    const codeInput = await screen.findByLabelText('Authentication code');
    fireEvent.change(codeInput, { target: { value: '123456' } });
    const verify = screen.getByRole('button', { name: 'Verify' }) as HTMLButtonElement;
    expect(verify.disabled).toBe(false);

    fireEvent.click(verify);
    await waitFor(() => expect(harness.fieldClears.get('code')).toHaveBeenCalledTimes(1));
    expect((screen.getByRole('button', { name: 'Verify' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('PendingScreen Android system Back', () => {
  it('registers SystemBack while DeleteAccountScreen is open and returns to PendingScreen on Back', () => {
    harness.account.state = { status: 'pending', server, user: { id: 'u1', username: 'alice', role: 'member' }, token: 't1' };
    wrap(<PendingScreen />);

    expect(harness.backHandlers).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Account' }));
    expect(screen.getByRole('heading', { name: 'Delete Account' })).toBeTruthy();
    expect(harness.backHandlers).toHaveLength(1);

    act(() => { harness.backHandlers[0]!(); });
    expect(screen.getByRole('heading', { name: 'Waiting for Approval' })).toBeTruthy();
    expect(harness.backHandlers).toHaveLength(0);
  });
});

describe('external account sign-in', () => {
  it('allows a Jellyfin user with no password to sign in', async () => {
    harness.account.state = { status: 'signIn', server: { ...server, protocol: 'jellyfin' } };
    wrap(<SignInScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    await waitFor(() => expect(harness.account.signIn).toHaveBeenCalledWith('alice', ''));
  });

  it('allows an unfiltered Subsonic library when the server exposes multiple folders', async () => {
    harness.account.state = { status: 'signIn', server: { ...server, protocol: 'subsonic' } };
    const select = vi.fn();
    harness.account.signIn.mockResolvedValueOnce({ choose: { libraries: [{ id: '1', name: 'Records' }, { id: '2', name: 'Concerts' }], select } });
    wrap(<SignInScreen />);
    expect((screen.getByRole('button', { name: 'Sign In' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    fireEvent.click(await screen.findByText('All Music Folders'));
    expect(select).toHaveBeenCalledWith();
  });

  it('keeps a Subsonic API key out of username login and offers the available libraries', async () => {
    harness.account.state = { status: 'signIn', server: { ...server, protocol: 'subsonic' } };
    const select = vi.fn();
    harness.account.signIn.mockResolvedValueOnce({ choose: { libraries: [{ id: '1', name: 'Records' }, { id: '2', name: 'Concerts' }], select } });
    wrap(<SignInScreen />);
    fireEvent.click(screen.getByText('Use an API Key'));
    expect(screen.queryByLabelText('Username')).toBeNull();
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'opaque' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    fireEvent.click(await screen.findByText('Concerts'));
    expect(harness.account.signIn).toHaveBeenCalledWith('', 'opaque', true);
    expect(select).toHaveBeenCalledWith('2');
  });

  it('can leave Jellyfin Quick Connect without sending a password or continuing to poll', async () => {
    harness.account.state = { status: 'signIn', server: { ...server, protocol: 'jellyfin' } };
    const poll = vi.fn();
    harness.account.quickConnect.mockResolvedValueOnce({ code: '123456', poll });
    wrap(<SignInScreen />);
    fireEvent.click(screen.getByText('Use Quick Connect'));
    await screen.findByText('123456');
    fireEvent.click(screen.getByText('Back to Sign In'));
    expect(screen.getByLabelText('Password')).toBeDefined();
    expect(harness.account.signIn).not.toHaveBeenCalled();
    expect(poll).not.toHaveBeenCalled();
  });
});
