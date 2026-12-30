// @vitest-environment jsdom
import { ApiError } from '@squirmy/client-core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement, useImperativeHandle, type ReactNode, type Ref } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectError } from '../account/server';
import { TvConnectScreen, TvPendingScreen, TvSignInScreen } from './Auth';

const mocks = vi.hoisted(() => ({
  back: new Set<() => boolean>(),
  focus: vi.fn(),
  lastUsername: vi.fn(() => ''),
  rememberUsername: vi.fn(),
  discovery: vi.fn(),
  findServer: vi.fn(),
  signIn: vi.fn(),
  signInWithCode: vi.fn(),
  cancelLogin: vi.fn(),
  addAccount: vi.fn(),
  switchTo: vi.fn(),
  cancelAdd: vi.fn(),
  disableTVMenuKey: vi.fn(),
}));

vi.mock('react-native', () => {
  const host = (tag: string) => ({ children }: { children?: ReactNode }) => createElement(tag, null, children);
  return {
    ActivityIndicator: host('div'), ScrollView: host('div'), View: host('div'), Text: host('span'),
    StyleSheet: { create: <T,>(styles: T) => styles },
    BackHandler: {
      addEventListener: (_event: string, listener: () => boolean) => {
        mocks.back.add(listener);
        return { remove: () => mocks.back.delete(listener) };
      },
    },
    TVEventControl: { enableTVMenuKey: vi.fn(), disableTVMenuKey: mocks.disableTVMenuKey },
    TextInput: ({ placeholder, value, editable, onChangeText, onSubmitEditing }: {
      placeholder: string; value: string; editable?: boolean; onChangeText?: (value: string) => void;
      onSubmitEditing?: () => void;
    }) => createElement('input', {
      placeholder, value, disabled: editable === false, onChange: event => onChangeText?.(event.currentTarget.value),
      onKeyDown: event => {
        if (event.key !== 'Enter') return;
        onSubmitEditing?.();
        // A final native text update can arrive before React disables the keyboard.
        onChangeText?.('late edit');
      },
    }),
  };
});
vi.mock('./Focusable', () => ({
  Focusable: ({ ref, accessibilityLabel, children, onFocus, hasTVPreferredFocus }: {
    onFocus?: () => void; hasTVPreferredFocus?: boolean;
    ref: Ref<{ requestTVFocus: () => void }>;
    accessibilityLabel: string;
    children: (state: { focused: boolean }) => ReactNode;
  }) => {
    useImperativeHandle(ref, () => ({ requestTVFocus: () => mocks.focus(accessibilityLabel) }));
    return createElement('div', { onFocus, 'data-preferred': hasTVPreferredFocus }, children({ focused: false }));
  },
}));
vi.mock('./Button', () => ({
  Button: ({ label, onPress, disabled, hasTVPreferredFocus, onFocus }: {
    onFocus?: () => void;
    label: string; onPress: () => void; disabled?: boolean; hasTVPreferredFocus?: boolean;
  }) => createElement('button', { onClick: onPress, disabled, onFocus, 'data-preferred': hasTVPreferredFocus }, label),
}));
vi.mock('./Sidebar', () => ({ useSidebarActions: () => null, useSidebarChrome: () => null }));
vi.mock('./Page', () => ({ Backdrop: () => null }));
vi.mock('../BrandMark', () => ({ BrandMark: () => null }));
vi.mock('expo-image', () => ({ Image: () => null }));
vi.mock('../../modules/tv-discovery', () => ({ tvDiscovery: mocks.discovery }));
vi.mock('./usePairing', () => ({ usePairing: () => ({}) }));
vi.mock('../account/approval', () => ({ useApprovalSocket: vi.fn() }));
vi.mock('../account/storage', () => ({ lastUsername: mocks.lastUsername, rememberUsername: mocks.rememberUsername }));
vi.mock('../account/server', async importOriginal => ({
  ...await importOriginal<typeof import('../account/server')>(), findServer: mocks.findServer,
}));
vi.mock('../account/AccountProvider', () => ({
  useAccount: () => account, unsavedSignIn: 'Could not save sign-in.',
}));

const server = { name: 'Home', url: 'https://music.example', passwordLogin: true };
let login = new AbortController();
const account = {
  state: { status: 'signIn', server, notice: 'Your session ended.', user: { username: 'sam' } },
  unsaved: true,
  accounts: [
    { key: 'a', server, user: { username: 'alex', displayName: 'Alex' }, signedIn: true },
    { key: 'b', server, user: { username: 'al', displayName: 'Alex' }, signedIn: false },
  ],
  cancelAdd: null as (() => void) | null,
  addAccount: mocks.addAccount,
  switchTo: mocks.switchTo,
  signIn: mocks.signIn,
  signInWithCode: mocks.signInWithCode,
  get loginSignal() { return login.signal; },
  cancelLogin: () => {
    mocks.cancelLogin();
    login.abort();
    login = new AbortController();
  },
};

function show(Screen: typeof TvSignInScreen, status = 'signIn') {
  account.state.status = status;
  return render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Screen)));
}

function menu() {
  expect(mocks.back.size).toBe(1);
  act(() => { expect([...mocks.back][0]()).toBe(true); });
}

function enter(field: string, value: string) {
  fireEvent.change(screen.getByPlaceholderText(field), { target: { value } });
}

function submitPassword() {
  fireEvent.click(screen.getByText('Use Password'));
  enter('Username', 'alex');
  enter('Password', 'test');
  fireEvent.click(screen.getByText('Sign In'));
}

describe('TV authentication', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    account.cancelAdd = null;
    server.passwordLogin = true;
    expect(mocks.back.size).toBe(0);
  });

  it('backs out of a challenge, password and pairing in order', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    mocks.signIn.mockResolvedValueOnce({ twoFactor: 'challenge' });
    mocks.signInWithCode.mockRejectedValueOnce(new ApiError(401, 'invalid_code', ''));
    show(TvSignInScreen);
    submitPassword();
    await screen.findByText('Enter your code');
    enter('Code', '123456');
    fireEvent.click(screen.getByText('Verify'));
    await screen.findByText(/That code isn’t right/);
    expect(screen.getByPlaceholderText('Code').getAttribute('value')).toBe('');
    await waitFor(() => expect(mocks.focus).toHaveBeenCalledWith('Code'));
    enter('Code', '2');
    expect(screen.queryByText(/That code isn’t right/)).toBeNull();
    menu();
    expect(screen.getByPlaceholderText('Password').getAttribute('value')).toBe('');
    now.mockReturnValue(Date.now() + 500);
    menu();
    expect(screen.getByText('Use Password')).toBeDefined();
    expect(mocks.addAccount).not.toHaveBeenCalled();
    menu();
    expect(mocks.addAccount).toHaveBeenCalledOnce();
  });

  it('shows both pairing warnings and lets the household switch from each auth step', () => {
    const view = show(TvSignInScreen);
    expect(screen.getByText('Your session ended.')).toBeDefined();
    expect(screen.getByText('Could not save sign-in.')).toBeDefined();
    expect(screen.queryByText(/Signed Out/)).toBeNull();
    fireEvent.click(screen.getByText('Alex'));
    const switchProfile = () => fireEvent.click(screen.getByText('Alex · alex'));
    fireEvent.click(screen.getByText('Use Password'));
    switchProfile();
    view.unmount();
    show(TvPendingScreen, 'pending');
    switchProfile();
    expect(mocks.switchTo.mock.calls).toEqual([['a'], ['a'], ['a']]);
  });

  it('opens an explicitly selected profile at Password only once, even with a remembered name', () => {
    const connect = show(TvConnectScreen, 'connect');
    fireEvent.click(screen.getByText('Alex · al · Signed Out'));
    expect(mocks.switchTo).toHaveBeenCalledWith('b');
    connect.unmount();
    const signIn = show(TvSignInScreen);
    expect(screen.getByPlaceholderText('Username').getAttribute('value')).toBe('al');
    expect(screen.getByPlaceholderText('Password').closest('[data-preferred]')?.getAttribute('data-preferred')).toBe('true');
    signIn.unmount();
    mocks.lastUsername.mockReturnValueOnce('al');
    show(TvSignInScreen);
    fireEvent.click(screen.getByText('Use Password'));
    expect(screen.getByPlaceholderText('Username').getAttribute('value')).toBe('al');
  });

  it('keeps the chosen name in the pairing instructions when passwords are disabled', () => {
    server.passwordLogin = false;
    const connect = show(TvConnectScreen, 'connect');
    fireEvent.click(screen.getByText('Alex · al · Signed Out'));
    connect.unmount();
    show(TvSignInScreen);
    expect(screen.getByText(/On your phone, sign in as al/)).toBeDefined();
    expect(screen.queryByText('Use Password')).toBeNull();
    expect(screen.queryByText(/Signed Out/)).toBeNull();
  });

  it('changes a signed-out profile on the password form in place and clears the old password', () => {
    show(TvSignInScreen);
    fireEvent.click(screen.getByText('Use Password'));
    enter('Username', 'other');
    enter('Password', 'old');
    fireEvent.click(screen.getByText('Alex · al · Signed Out'));
    expect(screen.getByPlaceholderText('Username').getAttribute('value')).toBe('al');
    expect(screen.getByPlaceholderText('Password').getAttribute('value')).toBe('');
    expect(mocks.focus).toHaveBeenCalledWith('Password');
    expect(mocks.switchTo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Use Phone'));
    expect(screen.getByText(/On your phone, sign in as al/)).toBeDefined();
  });

  it('returns focus to the cleared password and drops the error on edit', async () => {
    mocks.signIn.mockRejectedValueOnce(new ApiError(401, 'invalid_credentials', ''));
    show(TvSignInScreen);
    submitPassword();
    await screen.findByText(/don’t match/);
    expect(mocks.focus).toHaveBeenCalledWith('Password');
    expect(screen.getByPlaceholderText('Password').getAttribute('value')).toBe('');
    enter('Username', 'al');
    expect(screen.queryByText(/don’t match/)).toBeNull();
  });

  it.each(['Username', 'Password', 'Code'])('keeps a pending sign-in cancellable after a late %s edit', async field => {
    const request = Promise.withResolvers<void>();
    if (field === 'Code') {
      mocks.signIn.mockResolvedValueOnce({ twoFactor: 'challenge' });
      mocks.signInWithCode.mockReturnValueOnce(request.promise);
    } else mocks.signIn.mockReturnValueOnce(request.promise);
    show(TvSignInScreen);
    submitPassword();
    if (field === 'Code') {
      await screen.findByText('Enter your code');
      enter('Code', '123456');
      fireEvent.click(screen.getByText('Verify'));
    }
    const submit = field === 'Code' ? 'Verify' : 'Sign In';
    await waitFor(() => expect(screen.queryByText(submit)).toBeNull());
    const input = screen.getByPlaceholderText<HTMLInputElement>(field);
    const submitted = input.value;
    enter(field, 'late input');
    expect(input.value).toBe(submitted);
    expect(input.disabled).toBe(true);
    menu();
    expect(mocks.cancelLogin).toHaveBeenCalledOnce();
    await act(async () => { request.resolve(); });
    expect(screen.getByText(field === 'Code' ? 'Sign In' : 'Use Password')).toBeDefined();
  });

  it('keeps the submitted value and cancellation when the keyboard sends a final edit with Submit', async () => {
    const request = Promise.withResolvers<void>();
    mocks.signIn.mockReturnValueOnce(request.promise);
    show(TvSignInScreen);
    fireEvent.click(screen.getByText('Use Password'));
    enter('Username', 'alex');
    enter('Password', 'submitted');
    const field = screen.getByPlaceholderText<HTMLInputElement>('Password');
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(mocks.signIn).toHaveBeenCalledExactlyOnceWith('alex', 'submitted'));
    expect(field.value).toBe('submitted');
    expect(field.disabled).toBe(true);
    menu();
    expect(mocks.cancelLogin).toHaveBeenCalledOnce();
    await act(async () => request.resolve());
    expect(mocks.rememberUsername).not.toHaveBeenCalled();
  });

  it.each(['success', 'invalid_challenge'])('ignores a late %s after backing out of code verification', async outcome => {
    const request = Promise.withResolvers<void>();
    mocks.signIn.mockResolvedValueOnce({ twoFactor: 'challenge' });
    mocks.signInWithCode.mockReturnValueOnce(request.promise);
    show(TvSignInScreen);
    submitPassword();
    await screen.findByText('Enter your code');
    enter('Code', '123456');
    fireEvent.click(screen.getByText('Verify'));
    await waitFor(() => expect(mocks.signInWithCode).toHaveBeenCalledOnce());
    menu();
    enter('Password', 'new password');
    await act(async () => {
      if (outcome === 'success') request.resolve();
      else request.reject(new ApiError(401, 'invalid_challenge', ''));
    });
    expect(screen.getByPlaceholderText<HTMLInputElement>('Password').value).toBe('new password');
    expect(mocks.rememberUsername).not.toHaveBeenCalled();
  });

  it.each(['address', 'server'])('keeps focus on the %s as earlier Bonjour results arrive', target => {
    type Results = { servers: (typeof server)[] };
    let publish: (event: Results) => void;
    mocks.discovery.mockReturnValueOnce({
      addListener: (_: string, listener: typeof publish) => { publish = listener; return { remove: vi.fn() }; },
      start: async () => {}, stop: async () => {},
    });
    show(TvConnectScreen, 'connect');
    if (target === 'address') fireEvent.focus(screen.getByPlaceholderText('Server address'));
    act(() => publish({ servers: [server] }));
    const home = screen.getByText('Home');
    expect(home.getAttribute('data-preferred')).toBe(String(target === 'server'));
    if (target === 'server') fireEvent.focus(home);
    act(() => publish({ servers: [{ ...server, name: 'Earlier', url: 'https://early.example' }, server] }));
    expect(screen.getByText('Earlier').getAttribute('data-preferred')).toBe('false');
  });

  it('captures Menu only during lookup at root and focuses Cancel, then the address on failure', async () => {
    mocks.findServer.mockImplementationOnce(() => new Promise(() => {}))
      .mockRejectedValueOnce(new ConnectError('unreachable', 'Unreachable'));
    show(TvConnectScreen, 'connect');
    expect(mocks.back.size).toBe(0);
    expect(screen.getByText('Saved profiles')).toBeDefined();
    enter('Server address', 'music.example');
    fireEvent.click(screen.getByText('Continue'));
    expect((await screen.findByText('Cancel')).getAttribute('data-preferred')).toBe('true');
    menu();
    expect(mocks.findServer.mock.calls[0][2].aborted).toBe(true);
    await waitFor(() => expect(mocks.disableTVMenuKey).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByText('Continue'));
    await screen.findByText('Unreachable');
    await waitFor(() => expect(mocks.focus).toHaveBeenCalledWith('Server address'));
    expect(mocks.back.size).toBe(0);
  });

  it('returns to the active profile on Menu or Cancel when adding another profile', () => {
    account.cancelAdd = mocks.cancelAdd;
    show(TvConnectScreen, 'connect');
    menu();
    fireEvent.click(screen.getByText('Cancel'));
    expect(mocks.cancelAdd).toHaveBeenCalledTimes(2);
  });
});
