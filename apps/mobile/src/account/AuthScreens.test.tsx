// @vitest-environment jsdom
import { ApiError } from '@squirmy/client-core';
import { DEFAULT_PENDING_MESSAGE } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { Children, isValidElement, useEffect, useState, type ReactNode, type Ref } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Linking } from 'react-native';
import { PasskeyError } from '../../modules/passkeys';
import { showAlert } from '../dialog';
import { SsoError } from './AccountProvider';
import { accountKey, parseAccounts, sessionOf } from './accounts';
import { expiredNotice, reduceAuth } from './auth';
import { AuthField, AuthSubmit } from './AuthForm.ios';
import { ConnectError } from './server';
import { rememberUsername } from './storage';
import { ConnectScreen, PendingScreen, SignInScreen } from './AuthScreens';

const harness = vi.hoisted(() => ({
  startLink: vi.fn(),
  findServer: vi.fn(),
  remembered: 'alice',
  passkeys: true,
  glass: true,
  fontScale: 1,
  keyboard: new EventTarget(),
  dismiss: vi.fn(),
  platform: 'ios',
  account: {
    accounts: [] as { server: { name: string }; key: string }[],
    api: { auth: { deletion: vi.fn() } },
    linkPlex: vi.fn(),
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
    loginSignal: new AbortController().signal,
    cancelLogin: vi.fn(),
    cancelAdd: null as (() => void) | null,
  },
  backHandlers: [] as (() => void)[],
}));

vi.mock('@squirmy/client-core', async original => ({
  ...await original<typeof import('@squirmy/client-core')>(),
  startPlexLink: harness.startLink,
}));
vi.mock('react-native', () => ({
  Linking: { openURL: vi.fn() },
  Platform: { get OS() { return harness.platform; }, isTV: false },
  Keyboard: {
    isVisible: () => false,
    dismiss: harness.dismiss,
    addListener: (name: string, listener: () => void) => {
      harness.keyboard.addEventListener(name, listener);
      return { remove: () => harness.keyboard.removeEventListener(name, listener) };
    },
  },
  TextInput: { State: { currentlyFocusedInput: () => null } },
  PlatformColor: (name: string) => name,
  View: ({ children }: Props) => <div>{children}</div>,
  ScrollView: ({ children }: Props) => <div>{children}</div>,
  ActivityIndicator: ({ importantForAccessibility }: { importantForAccessibility: string }) =>
    <span role="progressbar" aria-hidden={importantForAccessibility === 'no'} />,
  StyleSheet: { create: (styles: unknown) => styles },
  useWindowDimensions: () => ({ fontScale: harness.fontScale }),
}));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('../thisDevice', () => ({ deviceNoun: () => 'iPhone' }));
vi.mock('expo-haptics', () => ({
  notificationAsync: vi.fn(),
  selectionAsync: vi.fn(),
  NotificationFeedbackType: { Success: 'success', Error: 'error' },
}));
vi.mock('../../modules/passkeys', () => ({ PasskeyError: class extends Error {}, supportsPasskeys: () => harness.passkeys }));
vi.mock('../../modules/lists/auth', () => ({
  AuthFormView: ({ title, message, hasBar, children }: Props & { title: string; message: string; hasBar: boolean }) => {
    const [mark, ...sections] = Children.toArray(children);
    return <div data-bar={hasBar}><header>{mark}<h1>{title}</h1>{message}</header>{sections}</div>;
  },
}));
vi.mock('./AccountProvider', () => ({
  SsoError: class extends Error { constructor(readonly code: string) { super(code); } },
  unsavedSignIn: 'Unsaved',
  useAccount: () => harness.account,
}));
vi.mock('./approval', () => ({ useApprovalSocket: () => undefined }));
vi.mock('./accountSheetModel', () => ({ signOutText: () => ['Sign Out', ''] }));
vi.mock('./storage', () => ({ clientDevice: async () => ({ id: 'phone' }), lastUsername: () => harness.remembered, rememberUsername: vi.fn() }));
vi.mock('./storageUsage', () => ({ accountTitle: () => 'Alice' }));
vi.mock('expo-router', () => ({ useRouter: vi.fn() }));
vi.mock('../closeSheet', () => ({ closeSheet: vi.fn() }));
vi.mock('./AccountPages', () => ({ AccountPagesSheet: vi.fn() }));
vi.mock('../downloads/DownloadsProvider', () => ({ useDownloadManager: () => null }));
vi.mock('../streamingCache/context', () => ({ useStreamingCache: () => null }));
vi.mock('../../modules/now-playing', () => ({
  PredictiveBack: ({ enabled, onBackInvoke: onBack }: { enabled: boolean; onBackInvoke: () => void }) => {
    useEffect(() => {
      if (!enabled) return;
      harness.backHandlers.push(onBack);
      return () => { harness.backHandlers = harness.backHandlers.filter(h => h !== onBack); };
    }, [enabled, onBack]);
    return null;
  },
}));
vi.mock('../dialog', () => ({ showAlert: vi.fn() }));
vi.mock('./server', async original => ({ ...await original<typeof import('./server')>(), findServer: harness.findServer }));
vi.mock('./AuthForm', () => import('./AuthForm.ios'));
vi.mock('../BrandMark', () => ({ BrandMark: () => <i data-testid="mark" /> }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('../ui', () => ({ Icon: () => null }));
vi.mock('../material', () => ({
  useM3Colors: () => ({ primary: 'purple' }),
  useKeyboardInset: () => 0,
  MaterialShape: () => null,
  DropdownMenu: () => null,
  Text: ({ children, variant, color }: Props & { variant: string; color?: string }) =>
    <span data-variant={variant} data-color={color}>{children}</span>,
  Button: ({ label, onPress, style }: Props & { onPress: () => void; style?: { marginTop?: number } }) =>
    <button type="button" onClick={onPress} style={style}>{label}</button>,
  TextField: ({ label, value, onChangeText, secureTextEntry, returnKeyType, submitBehavior, trailing }: Props & {
    value: string; onChangeText: (value: string) => void;
    secureTextEntry: boolean; returnKeyType: string; submitBehavior: string; trailing?: { accessibilityLabel: string; onPress: () => void };
  }) => <>
    <input aria-label={label} value={value} onChange={event => onChangeText(event.target.value)}
      type={secureTextEntry ? 'password' : 'text'} data-key={returnKeyType} data-submit={submitBehavior} />
    {trailing && <button type="button" onClick={trailing.onPress}>{trailing.accessibilityLabel}</button>}
  </>,
}));
vi.mock('../SheetStack', () => ({ useProminentTint: () => 'purple' }));
vi.mock('../SheetUI', () => ({
  SheetPickerRow: ({ label, value, options, onChange }: {
    label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void;
  }) => <select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
    {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select>,
}));
vi.mock('../theme', () => ({
  useColors: () => ({ muted: 'gray', accent: 'purple', text: 'primary', danger: '#FF8F87' }),
  palettesFor: () => ({ light: { danger: '#C42B2B' } }),
}));
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => harness.glass }));
vi.mock('../native/Controls', () => ({
  Symbol: ({ name }: { name: string }) => <i data-symbol={name} />,
  IconButton: ({ label, onPress }: { label: string; onPress: () => void }) => <button type="button" onClick={onPress}>{label}</button>,
}));

type Props = { children?: ReactNode; label?: string; modifiers?: Record<string, unknown>[] };
type Buffer = { value: string; set: (next: string) => void };
type FieldProps = Props & {
  text: Buffer; placeholder: string; autoFocus?: boolean; ref?: Ref<HTMLInputElement>;
  onTextChange: (value: string) => void; onFocusChange: (focused: boolean) => void;
};

vi.mock('@expo/ui/swift-ui', () => {
  // A native push leaves earlier forms mounted but outside the accessible page.
  function Page({ children, visible }: Props & { visible: boolean }) {
    useEffect(() => {
      if (!visible && isValidElement<{ didLeave?: () => void }>(children)) children.props.didLeave?.();
    }, [visible]);
    const [container] = useState(() => document.createElement('div'));
    return <><div ref={node => { if (node && visible) node.append(container); else container.remove(); }} />{createPortal(children, container)}</>;
  }
  const pass = ({ children }: Props) => <div>{children}</div>;
  const attributes = (props: Props) => Object.assign({}, ...(props.modifiers ?? []));
  // Like Expo, initialize the native buffer once and let both native field types edit it
  // before notifying JS. A controlled input bound to the React value would hide key reuse.
  const input = (type: string) => function Field(props: FieldProps) {
    // The outgoing field can blur after the replacement's autofocus has fired.
    useEffect(() => () => props.onFocusChange(false), []);
    return <input ref={props.ref} type={type} aria-label={props.placeholder} value={props.text.value}
      autoFocus={props.autoFocus} data-submit={attributes(props).submitLabel}
      onFocus={() => props.onFocusChange(true)} onBlur={() => props.onFocusChange(false)}
      onChange={event => { props.text.set(event.target.value); props.onTextChange(event.target.value); }} />;
  };
  return {
    useNativeState: (value: string) => useState<Buffer>(() => ({ value, set(next) { this.value = next; } }))[0],
    SecureField: input('password'), TextField: input('text'),
    Host: pass, HStack: pass, NavigationDestination: pass,
    NavigationStack: ({ path, onPathChange, children }: Props & { path: string[]; onPathChange: (path: string[]) => void }) =>
      <div data-testid="stack" data-path={path.join('/')}>
        {path.length > 0 && <button onClick={() => onPathChange(path.slice(0, -1))}>Back</button>}
        {Children.toArray(children).map((child, index) => <Page key={index} visible={index === path.length}>{child}</Page>)}
      </div>, RNHostView: pass, Toolbar: Object.assign(pass, { Content: pass }),
    ToolbarItem: pass,
    VStack: pass, Spacer: () => null,
    ProgressView: (props: Props) => <span role="progressbar" data-tint={attributes(props).tint} />,
    Picker: (props: Props & { selection: string; onSelectionChange: (kind: string) => void }) =>
      <select aria-label={props.label} value={props.selection} onChange={event => props.onSelectionChange(event.target.value)}>
        <option value="squirmy">Squirmy</option><option value="plex">Plex</option>
      </select>,
    Section: (props: Props & { title?: string; footer?: ReactNode }) =>
      <section aria-label={props.title} data-margin={attributes(props).listSectionMargins?.length} data-footer={Boolean(props.footer)}>
        <div key={String(Boolean(props.footer))}>{props.children}</div>{props.footer}
      </section>,
    Text: (props: Props) => {
      const attrs = attributes(props);
      return <span data-color={attrs.foregroundStyle} data-lines={attrs.lineLimit} data-wrap={attrs.fixedSize?.vertical}>{props.children}</span>;
    },
    Button: (props: Props & { role?: string; onPress?: () => void }) => {
      const attrs = attributes(props);
      return <button type="button" data-style={attrs.buttonStyle} data-role={props.role} data-tint={attrs.tint}
        role={attrs.accessibilityRemoveTraits?.includes('isButton') ? 'status' : undefined}
        disabled={attrs.disabled} onClick={props.onPress}>{props.label ?? props.children}</button>;
    },
  };
});
vi.mock('@expo/ui/swift-ui/modifiers', () => {
  const mod = () => ({});
  return {
    accessibilityRemoveTraits: (accessibilityRemoveTraits: string[]) => ({ accessibilityRemoveTraits }),
    buttonStyle: (buttonStyle: string) => ({ buttonStyle }), disabled: (disabled: boolean) => ({ disabled }),
    foregroundStyle: (foregroundStyle: string) => ({ foregroundStyle }), lineLimit: (lineLimit: number) => ({ lineLimit }),
    submitLabel: (submitLabel: string) => ({ submitLabel }),
    accessibilityHidden: mod, accessibilityLabel: mod, autocorrectionDisabled: mod,
    fixedSize: (fixedSize: unknown) => ({ fixedSize }), tint: (tint: string) => ({ tint }),
    controlSize: mod, font: mod, frame: mod, kerning: mod, keyboardType: mod, listRowBackground: mod,
    listRowInsets: mod, listSectionMargins: (listSectionMargins: unknown) => ({ listSectionMargins }), minimumScaleFactor: mod, multilineTextAlignment: mod,
    onDisappear: mod, onSubmit: mod, padding: mod, pickerStyle: mod, tag: mod, textContentType: mod,
    textInputAutocapitalization: mod, textSelection: mod, truncationMode: mod,
  };
});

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
  harness.account.accounts = [];
  harness.account.cancelAdd = null;
  const login = new AbortController();
  harness.account.loginSignal = login.signal;
  harness.account.cancelLogin.mockImplementation(() => login.abort());
  harness.account.addAccount.mockImplementation(() => login.abort());
  harness.account.unsaved = false;
  harness.remembered = 'alice';
  harness.glass = true;
  harness.passkeys = true;
  harness.fontScale = 1;
  vi.clearAllMocks();
  harness.backHandlers = [];
  harness.account.signIn.mockReset();
  harness.startLink.mockReset();
  harness.account.signInWithCode.mockReset();
  harness.account.api.auth.deletion.mockResolvedValue({ confirm: 'password', twoFactor: true });
});

afterEach(cleanup);

function primaryAction(name: string) {
  const prominent = screen.getAllByRole('button').filter(button => button.dataset.style?.endsWith('Prominent'));
  expect(prominent).toEqual([screen.getByRole('button', { name })]);
  return prominent[0]!;
}

function field(label: string) {
  return screen.getByLabelText(label) as HTMLInputElement;
}

describe('Sign-in actions', () => {
  it('remembers the username when a successful iOS account switch closes the sheet before its library loads', async () => {
    const sheet = new AbortController();
    const opening = Promise.withResolvers<void>();
    harness.account.state = { status: 'signIn', server };
    harness.account.loginSignal = sheet.signal;
    harness.account.signIn.mockReturnValueOnce(opening.promise);
    const view = wrap(<ConnectScreen />);
    fireEvent.change(field('Password'), { target: { value: 'secret' } });
    fireEvent.click(primaryAction('Sign In'));
    await waitFor(() => expect(harness.account.signIn).toHaveBeenCalled());
    view.unmount();
    sheet.abort();
    await act(async () => { opening.resolve(); });
    expect(rememberUsername).toHaveBeenCalledWith(server.url, 'alice');
  });

  it('keeps Connect beneath Sign In and changes server from a nested registration', () => {
    harness.account.state = { status: 'signIn', server: { ...server, newAccounts: 'approval' } };
    wrap(<ConnectScreen />);
    expect(screen.getByTestId('stack').dataset.path).toBe('signIn');
    fireEvent.click(screen.getByText('Create an Account'));
    expect(screen.getByTestId('stack').dataset.path).toBe('signIn/register');
    fireEvent.click(screen.getByText('Change'));
    expect(harness.account.addAccount).toHaveBeenCalledTimes(1);
  });

  it.each([
    { status: 'connect', cancel: false, bar: false, title: 'Connect to Server', input: 'Server address', action: 'Continue' },
    { status: 'connect', cancel: true, bar: true, title: 'Connect to Server', input: 'Server address', action: 'Continue' },
    { status: 'signIn', cancel: false, bar: true, title: 'Sign In', input: 'Password', action: 'Sign In' },
  ])('keeps the native $title header, field and action in place while typing (cancel $cancel)', ({ status, cancel, bar, title, input, action }) => {
    harness.account.state = { status, server, previous: null };
    harness.account.cancelAdd = cancel ? vi.fn() : null;
    wrap(<ConnectScreen />);
    const heading = screen.getByRole('heading', { name: title });
    expect(heading.closest('[data-bar]')?.getAttribute('data-bar')).toBe(String(bar));
    const mark = screen.getByTestId('mark');
    expect(mark.closest('header')).toBe(heading.parentElement);
    const actions = primaryAction(action).closest('section');
    expect(actions?.dataset.margin).toBe('4');
    const editor = field(input);
    act(() => editor.focus());
    for (const event of ['keyboardWillShow', 'keyboardWillHide']) {
      act(() => { harness.keyboard.dispatchEvent(new Event(event)); });
      if (event === 'keyboardWillShow') fireEvent.change(editor, { target: { value: 'example' } });
      expect(screen.getByTestId('mark')).toBe(mark);
      expect(primaryAction(action).closest('section')).toBe(actions);
      expect(actions?.dataset.margin).toBe('4');
      expect(document.activeElement).toBe(editor);
      expect(editor.value).toBe('example');
    }
  });

  it('pops a library choice and cancels its unused session', async () => {
    const cancel = vi.fn();
    harness.account.state = { status: 'signIn', server: { ...server, protocol: 'jellyfin' } };
    harness.account.signIn.mockResolvedValueOnce({ choose: { libraries: [{ id: '1', name: 'Records' }], cancel } });
    wrap(<ConnectScreen />);
    fireEvent.click(primaryAction('Sign In'));
    await screen.findByText('Records');
    expect(screen.getByTestId('stack').dataset.path).toBe('signIn/library');
    fireEvent.click(screen.getByText('Back'));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(field('Password').value).toBe('');
  });

  it('pops an expired challenge with an explanation on the password page', async () => {
    harness.account.state = { status: 'signIn', server };
    harness.account.signIn.mockResolvedValueOnce({ twoFactor: 'private challenge' });
    harness.account.signInWithCode.mockRejectedValueOnce(new ApiError(401, 'invalid_challenge', 'Expired'));
    wrap(<ConnectScreen />);
    fireEvent.change(field('Password'), { target: { value: 'secret' } });
    fireEvent.click(primaryAction('Sign In'));
    fireEvent.change(await screen.findByLabelText('Authentication code'), { target: { value: '123456' } });
    expect(screen.getByTestId('stack').dataset.path).toBe('signIn/code');
    fireEvent.click(primaryAction('Verify'));
    await screen.findByText(/took too long/);
    expect(field('Password').value).toBe('');
  });

  it.each([true, false])('groups secondary sign-in methods below the only prominent button (glass %s)', glass => {
    harness.glass = glass;
    harness.account.state = { status: 'signIn', server: { ...server, ssoName: 'Example', passkeysAvailable: true } };
    wrap(<SignInScreen />);
    const primary = primaryAction('Sign In');
    expect(primary.dataset.style).toBe(glass ? 'glassProminent' : 'borderedProminent');
    expect((primary as HTMLButtonElement).disabled).toBe(true);
    expect(within(primary).getByText('Sign In').dataset.color).toBeUndefined();
    for (const [name, icon] of [['Sign In with Passkey', 'person.badge.key'], ['Sign In with Example', 'globe']]) {
      const button = screen.getByRole('button', { name });
      expect(button.dataset.style).toBe(glass ? 'glass' : 'bordered');
      expect(button.closest('section')).toBe(primary.closest('section'));
      expect(button.querySelector('i')?.dataset.symbol).toBe(icon);
    }
    fireEvent.change(field('Password'), { target: { value: 'password' } });
    expect(within(primary).getByText('Sign In').dataset.color).toBe('white');
  });

  it.each([true, false])('promotes the first supported method without passwords (device passkeys %s)', supported => {
    harness.passkeys = supported;
    harness.account.state = { status: 'signIn', server: { ...server, passwordLogin: false, passkeysAvailable: true, ssoName: 'Example' } };
    wrap(<SignInScreen />);
    expect(screen.queryByLabelText('Password')).toBeNull();
    primaryAction(supported ? 'Sign In with Passkey' : 'Sign In with Example');
    expect(screen.getByRole('button', { name: 'Sign In with Example' }).dataset.style).toBe(supported ? 'glass' : 'glassProminent');
  });

  it.each([1, 1.353, 2])('lets a long provider name wrap at font scale %s', scale => {
    harness.fontScale = scale;
    const ssoName = 'University of Music and Performing Arts';
    harness.account.state = { status: 'signIn', server: { ...server, ssoName } };
    wrap(<SignInScreen />);
    const label = screen.getByText(`Sign In with ${ssoName}`);
    expect(label.dataset.lines).toBeUndefined();
    expect(label.dataset.wrap).toBe('true');
  });

  it('keeps a busy action visible without accepting presses or advertising a button', () => {
    const onPress = vi.fn();
    render(<AuthSubmit title="Sign In" busyTitle="Signing In…" busy disabled onPress={onPress} />);
    const status = screen.getByRole('status');
    expect(status.dataset.style).toBe('glassProminent');
    expect((status as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('Signing In…').dataset.color).toBe('white');
    expect(screen.getByRole('progressbar').dataset.tint).toBe('white');
    fireEvent.click(status);
    expect(onPress).not.toHaveBeenCalled();
  });

  it.each([{ passkeysAvailable: true }, { ssoName: 'Example' }, { newAccounts: 'approval' }, { protocol: 'jellyfin' }, { protocol: 'subsonic' }])(
    'keeps the keyboard down when another path is available with %o', options => {
      harness.account.state = { status: 'signIn', server: { ...server, ...options } };
      wrap(<SignInScreen />);
      expect(document.activeElement).not.toBe(field('Username'));
      expect(document.activeElement).not.toBe(field('Password'));
    });

  it.each(['', 'alice'])('focuses the first missing credential when the remembered username is %j', username => {
    harness.remembered = username;
    harness.account.state = { status: 'signIn', server };
    wrap(<SignInScreen />);
    expect(document.activeElement).toBe(field(username ? 'Password' : 'Username'));
  });

  it('keeps Plex token instructions alongside session and storage notices', () => {
    harness.account.unsaved = true;
    harness.account.state = { status: 'signIn', server: { ...server, protocol: 'plex' }, notice: expiredNotice };
    wrap(<SignInScreen />);
    expect(document.activeElement).toBe(field('Plex token'));
    expect(screen.getByText(/Enter a Plex server token/)).toBeTruthy();
    expect(screen.getByText(expiredNotice)).toBeTruthy();
    fireEvent.click(screen.getByText('Show Plex token'));
    expect(screen.getByText('Hide Plex token')).toBeTruthy();
    expect(screen.getByText('Unsaved')).toBeTruthy();
  });

  it('keeps the native password even when the parent has not rendered the latest keystroke', () => {
    const onChange = vi.fn();
    render(<AuthField kind="password" placeholder="Password" value="old" onChange={onChange} />);
    fireEvent.change(field('Password'), { target: { value: 'old!' } });
    fireEvent.click(screen.getByText('Show password'));
    expect(field('Password').value).toBe('old!');
    fireEvent.change(field('Password'), { target: { value: 'old!2' } });
    fireEvent.click(screen.getByText('Hide password'));
    expect(field('Password').value).toBe('old!2');
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('retains focus through Show and Hide despite a late blur, but respects an intentional blur', () => {
    render(<AuthField kind="password" placeholder="Password" value="secret" onChange={vi.fn()} />);
    act(() => field('Password').focus());
    for (const label of ['Show password', 'Hide password']) {
      const previous = field('Password');
      fireEvent.click(screen.getByText(label));
      expect(field('Password')).not.toBe(previous);
      expect(document.activeElement).toBe(field('Password'));
    }
    act(() => field('Password').blur());
    fireEvent.click(screen.getByText('Show password'));
    expect(document.activeElement).not.toBe(field('Password'));
  });

  it('conceals the next password after invalid credentials clear a revealed password', async () => {
    harness.account.state = { status: 'signIn', server };
    harness.account.signIn.mockRejectedValueOnce(new ApiError(401, 'invalid_credentials', 'Wrong password'));
    wrap(<SignInScreen />);
    fireEvent.change(field('Password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByText('Show password'));
    expect(field('Password').type).toBe('text');
    fireEvent.click(primaryAction('Sign In'));
    await screen.findByText(/don’t match/);
    expect(field('Password').value).toBe('');
    fireEvent.change(field('Password'), { target: { value: 'replacement' } });
    expect(field('Password').type).toBe('password');
  });

  it.each([
    { method: 'Example', fieldName: 'Username', error: 'The sign-in was cancelled.' },
    { method: 'Passkey', fieldName: 'Password', error: 'No passkey found.' },
  ])('restores the HTTP warning after editing $fieldName following a $method error', async ({ method, fieldName, error }) => {
    harness.account.state = { status: 'signIn', server: { ...server, url: 'http://music.example.com', ssoName: 'Example', passkeysAvailable: true } };
    if (method === 'Example') harness.account.signInWithSso.mockRejectedValueOnce(new SsoError('sso_denied'));
    else harness.account.signInWithPasskey.mockRejectedValueOnce(new PasskeyError(error));
    wrap(<SignInScreen />);
    fireEvent.click(screen.getByText(`Sign In with ${method}`));
    await screen.findByText(error);
    expect(screen.queryByText(/sent unencrypted/)).toBeNull();
    fireEvent.change(field(fieldName), { target: { value: 'changed' } });
    expect(screen.queryByText(error)).toBeNull();
    expect(screen.getByText(/sent unencrypted/)).toBeTruthy();
  });

  it('preserves typed text across visibility changes and resets the password and visibility on registration', async () => {
    harness.account.unsaved = true;
    harness.account.state = { status: 'signIn', server: { ...server, newAccounts: 'approval' } };
    wrap(<SignInScreen />);
    fireEvent.change(field('Password'), { target: { value: 'old password' } });
    fireEvent.click(screen.getByText('Show password'));
    expect(field('Password').type).toBe('text');
    expect(field('Password').value).toBe('old password');
    fireEvent.click(screen.getByText('Create an Account'));
    expect(screen.getByText(/An admin approves new accounts/)).toBeTruthy();
    expect(screen.getByText('Unsaved')).toBeTruthy();
    expect(field('Password').type).toBe('password');
    expect(field('Password').value).toBe('');
    fireEvent.change(field('Password'), { target: { value: 'new password' } });
    fireEvent.click(screen.getByText('Show password'));
    expect(field('Password').value).toBe('new password');
    fireEvent.change(field('Password'), { target: { value: 'new password!' } });
    fireEvent.click(screen.getByText('Hide password'));
    expect(field('Password').type).toBe('password');
    expect(field('Password').value).toBe('new password!');
    fireEvent.click(primaryAction('Create Account'));
    await waitFor(() => expect(harness.account.signUp).toHaveBeenCalledWith('alice', 'new password!'));
  });

  it.each(['Username', 'Password'])('clears a stale error without remounting the %s field', async label => {
    harness.account.state = { status: 'signIn', server };
    harness.account.signIn.mockRejectedValueOnce(new ApiError(401, 'invalid_credentials', 'Wrong password'));
    wrap(<SignInScreen />);
    const input = field(label);
    expect(input.closest('section')?.dataset.footer).toBe('false');
    fireEvent.change(field('Password'), { target: { value: 'wrong' } });
    fireEvent.click(primaryAction('Sign In'));
    await screen.findByText(/don’t match/);
    expect(field(label)).toBe(input);
    expect(field('Password').value).toBe('');
    act(() => input.focus());
    fireEvent.change(input, { target: { value: 'changed' } });
    expect(screen.queryByText(/don’t match/)).toBeNull();
    expect(field(label)).toBe(input);
    expect(document.activeElement).toBe(input);
    fireEvent.click(screen.getByText('Clear Username'));
    expect(field('Username').value).toBe('');
    expect(screen.queryByText('Clear Username')).toBeNull();
  });
});

describe('Connect to Server', () => {
  it('groups the picker and focused address, then prioritizes setup until the address changes', async () => {
    harness.account.state = { status: 'connect', previous: null };
    harness.findServer.mockRejectedValueOnce(new ConnectError('needsSetup', 'Setup', server.url, 'dev'));
    wrap(<ConnectScreen />);
    const address = field('Server address');
    expect(document.activeElement).toBe(address);
    expect(address.closest('section')).toBe(screen.getByLabelText('Server Type').closest('section'));
    fireEvent.change(address, { target: { value: 'music.example.com' } });
    fireEvent.click(primaryAction('Continue'));
    await screen.findByText('Open in Browser');
    fireEvent.click(primaryAction('Open in Browser'));
    expect(Linking.openURL).toHaveBeenCalledWith(server.url);
    expect(screen.getByRole('button', { name: 'Continue' }).dataset.style).toBe('glass');
    fireEvent.click(screen.getByText('Clear Server address'));
    expect(address.value).toBe('');
    expect((primaryAction('Continue') as HTMLButtonElement).disabled).toBe(true);
  });

  it('leaves saved accounts in view on arrival', () => {
    harness.account.accounts = [{ key: '1', server }];
    harness.account.state = { status: 'connect', previous: null };
    wrap(<ConnectScreen />);
    expect(document.activeElement).not.toBe(field('Server address'));
    expect(screen.getByRole('region', { name: 'Saved Accounts' }).textContent).toContain('Alice');
  });

  it('keeps manual entry secondary to Plex linking and opens the pairing code', async () => {
    harness.account.state = { status: 'connect', previous: null };
    harness.startLink.mockResolvedValueOnce({ code: 'ABCD', poll: vi.fn() });
    wrap(<ConnectScreen />);
    const picker = screen.getByLabelText('Server Type');
    act(() => picker.focus());
    fireEvent.change(picker, { target: { value: 'plex' } });
    expect(document.activeElement).not.toBe(field('Server address'));
    expect(field('Server address').closest('section')).toBe(screen.getByRole('region', { name: 'Manual Connection' }));
    expect(screen.getByRole('button', { name: 'Continue' }).dataset.style).toBe('glass');
    fireEvent.click(primaryAction('Link with Plex'));
    await screen.findByText('ABCD');
    expect(screen.getByText('Waiting for approval…')).toBeTruthy();
    expect(screen.getByTestId('stack').dataset.path).toBe('plex');
    fireEvent.click(primaryAction('Open Plex'));
    expect(Linking.openURL).toHaveBeenCalledWith('https://plex.tv/link/?pin=ABCD');
    fireEvent.click(screen.getByText('Back'));
    expect(primaryAction('Link with Plex')).toBeTruthy();
  });
});

describe('SignInScreen 2FA invalid code clearing', () => {
  it('clears the native 2FA code field via its FieldHandle ref on invalid_code', async () => {
    harness.account.state = { status: 'signIn', server, notice: null };
    harness.account.signIn.mockResolvedValueOnce({ twoFactor: 'challenge-1' });
    harness.account.signInWithCode.mockRejectedValueOnce(new ApiError(401, 'invalid_code', 'Wrong code'));

    wrap(<SignInScreen />);
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));

    const codeInput = await screen.findByLabelText('Authentication code');
    expect(screen.getByText('You can also enter a recovery code.')).toBeTruthy();
    expect((codeInput as HTMLInputElement).value).toBe('');
    expect(document.activeElement).toBe(codeInput);
    expect(codeInput.dataset.submit).toBe('go');
    fireEvent.change(codeInput, { target: { value: '123456' } });
    const verify = screen.getByRole('button', { name: 'Verify' }) as HTMLButtonElement;
    expect(verify.disabled).toBe(false);

    fireEvent.click(verify);
    await screen.findByText(/That code isn’t right/);
    expect(harness.account.signInWithCode).toHaveBeenCalledWith('challenge-1', '123456');
    expect((codeInput as HTMLInputElement).value).toBe('');
    expect((screen.getByRole('button', { name: 'Verify' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(codeInput, { target: { value: '654321' } });
    fireEvent.click(screen.getByText('Back'));
    expect((screen.getByLabelText('Username') as HTMLInputElement).value).toBe('alice');
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
  });
});

describe('PendingScreen', () => {
  it('removes the whole stack on approval during deletion without presenting a sheet', async () => {
    harness.account.state = { status: 'pending', server, user: { id: 'u1', username: 'alice', role: 'pending' }, token: 't1' };
    const client = new QueryClient();
    const view = () => <QueryClientProvider client={client}><PendingScreen /></QueryClientProvider>;
    const { rerender } = render(view());
    fireEvent.click(screen.getByText('Delete Account'));
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'secret' } });
    harness.account.state = { ...harness.account.state, status: 'signedIn' };
    rerender(view());
    expect(screen.queryByTestId('stack')).toBeNull();
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('restores a legacy pending account without a pendingMessage', () => {
    const user = { id: 'u1', username: 'alice', role: 'pending' };
    const saved = parseAccounts(JSON.stringify({
      accounts: [{ id: 'first', server: { url: server.url, name: server.name }, user }],
      current: accountKey(server.url, user.id),
    }))!;
    harness.account.state = reduceAuth({ status: 'restoring' }, { type: 'restored', ...sessionOf(saved, () => 'token') });
    wrap(<PendingScreen />);
    expect(screen.getByText('Signed in as alice.')).toBeTruthy();
    expect(screen.getByText('Waiting for approval…')).toBeTruthy();
  });

  it.each(['  ', `  ${DEFAULT_PENDING_MESSAGE}  `, 'Check your email.'])('displays only custom approval notes for %j', pendingMessage => {
    harness.account.state = { status: 'pending', server: { ...server, pendingMessage }, user: { username: 'alice' } };
    wrap(<PendingScreen />);
    expect(screen.queryByText(DEFAULT_PENDING_MESSAGE)).toBeNull();
    expect(Boolean(screen.queryByText('Check your email.'))).toBe(pendingMessage === 'Check your email.');
    expect(screen.getByText('Waiting for approval…')).toBeTruthy();
    expect(screen.getByRole('progressbar')).toBeTruthy();
    expect(screen.getByText('Sign Out').closest('section')).not.toBe(screen.getByText('Delete Account').closest('section'));
  });

  it('requires both confirmation fields before asking to delete and returns to PendingScreen on Back', async () => {
    harness.account.state = { status: 'pending', server, user: { id: 'u1', username: 'alice', role: 'pending' }, token: 't1' };
    wrap(<PendingScreen />);

    expect(harness.backHandlers).toHaveLength(0);
    const link = screen.getByRole('button', { name: 'Delete Account' });
    expect(link.dataset.role).toBe('destructive');
    fireEvent.click(link);
    expect(screen.getByRole('heading', { name: 'Delete Account' })).toBeTruthy();
    expect(screen.getByTestId('stack').dataset.path).toBe('delete');
    await screen.findByText('Enter your password to confirm.');
    const submit = primaryAction('Delete Account') as HTMLButtonElement;
    expect(submit.dataset.tint).toBe('#C42B2B');
    expect(submit.disabled).toBe(true);
    fireEvent.change(field('Password'), { target: { value: 'password' } });
    expect(submit.disabled).toBe(true);
    fireEvent.change(field('Authentication code'), { target: { value: '123456' } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    expect(showAlert).toHaveBeenCalledWith('Delete your account on Home Server?', 'This can’t be undone.', expect.any(Array));

    fireEvent.click(screen.getByText('Back'));
    expect(screen.getByRole('heading', { name: 'Waiting for Approval' })).toBeTruthy();
    expect(harness.backHandlers).toHaveLength(0);
  });
});

describe('external account sign-in', () => {
  it('can cancel a stalled Plex connection and pick another address without linking again', async () => {
    vi.useFakeTimers();
    try {
      harness.account.state = { status: 'connect', previous: { ...server, protocol: 'plex' } };
      const local = { name: 'Records', url: 'https://local.test' };
      const remote = { name: 'Records', url: 'https://remote.test' };
      const poll = vi.fn().mockResolvedValue([local, remote]);
      harness.startLink.mockResolvedValue({ code: 'ABCD', poll });
      const stalled = Promise.withResolvers<void>();
      const select = vi.fn();
      harness.account.linkPlex.mockReturnValueOnce(stalled.promise).mockResolvedValueOnce({
        choose: { libraries: [{ id: '2', name: 'Concerts' }], select },
      });
      wrap(<ConnectScreen />);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Link with Plex' })); });
      expect(screen.getByText('ABCD')).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      expect(screen.getByTestId('stack').dataset.path).toBe('plex/servers');
      fireEvent.click(screen.getByText(/local.test/));
      const signal = harness.account.linkPlex.mock.calls[0]![1] as AbortSignal;
      fireEvent.click(screen.getByText('Cancel Connection'));
      expect(signal.aborted).toBe(true);
      await act(async () => { fireEvent.click(screen.getByText(/remote.test/)); });
      await act(async () => { stalled.reject(new Error('cancelled')); });
      expect(screen.getByRole('button', { name: 'Change Server' })).toBeTruthy();
      expect(screen.getByTestId('stack').dataset.path).toBe('plex/servers/library');
      fireEvent.click(screen.getByText('Concerts'));
      expect(select).toHaveBeenCalledWith('2');
      expect(poll).toHaveBeenCalledTimes(1);
      expect(harness.startLink).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['', ' server-token '])('signs in to Plex without a username using token %j', async token => {
    harness.account.state = { status: 'signIn', server: { ...server, protocol: 'plex' } };
    wrap(<SignInScreen />);
    expect(screen.queryByLabelText('Username')).toBeNull();
    fireEvent.change(screen.getByLabelText('Plex token'), { target: { value: token } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    await waitFor(() => expect(harness.account.signIn).toHaveBeenCalledWith('', token.trim()));
  });

  it.each(['jellyfin', 'emby'])('allows a %s user with no password to sign in', async protocol => {
    harness.account.state = { status: 'signIn', server: { ...server, protocol } };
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
    fireEvent.change(field('Password'), { target: { value: 'old secret' } });
    fireEvent.click(screen.getByText('Show password'));
    fireEvent.click(screen.getByText('Use an API Key'));
    expect(screen.queryByLabelText('Username')).toBeNull();
    expect(field('API key').value).toBe('');
    expect(field('API key').type).toBe('password');
    expect(screen.getByText('Show API key')).toBeTruthy();
    expect(document.activeElement).not.toBe(field('API key'));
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
    expect(screen.getByTestId('stack').dataset.path).toBe('signIn/quick');
    expect(screen.getByText('Waiting for approval…')).toBeTruthy();
    expect(screen.queryByText('Back to Sign In')).toBeNull();
    fireEvent.click(screen.getByText('Back'));
    expect(screen.getByLabelText('Password')).toBeDefined();
    expect(harness.account.signIn).not.toHaveBeenCalled();
    expect(poll).not.toHaveBeenCalled();
  });
});

describe('Android account forms', () => {
  let forms: typeof import('./AuthForm');
  let screens: typeof import('./AuthScreens');

  beforeAll(async () => {
    // AuthScreens picks its titles and navigation at module load, and Android uses the Material form.
    harness.platform = 'android';
    vi.resetModules();
    vi.doUnmock('./AuthForm');
    forms = await import('./AuthForm');
    screens = await import('./AuthScreens');
  });

  afterAll(() => {
    harness.platform = 'ios';
    vi.doMock('./AuthForm', () => import('./AuthForm.ios'));
    vi.resetModules();
  });

  function pressBack() {
    expect(harness.backHandlers).toHaveLength(1);
    act(() => harness.backHandlers[0]!());
  }

  it('returns to the current account when Back cancels adding another one', () => {
    harness.account.state = { status: 'connect', previous: server };
    harness.account.cancelAdd = vi.fn();
    wrap(<screens.ConnectScreen />);
    pressBack();
    expect(harness.account.cancelAdd).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending server search and leaves Back to Android at the root', async () => {
    harness.account.state = { status: 'connect', previous: null };
    const lookup = Promise.withResolvers<void>();
    harness.findServer.mockReturnValueOnce(lookup.promise);
    wrap(<screens.ConnectScreen />);
    expect(harness.backHandlers).toHaveLength(0);
    fireEvent.change(field('Server address'), { target: { value: 'music.example.com' } });
    fireEvent.click(screen.getByText('Continue'));
    await screen.findByText('Connecting…');
    const signal = harness.findServer.mock.calls[0]![2] as AbortSignal;
    pressBack();
    expect(signal.aborted).toBe(true);
    await act(async () => { lookup.reject(new ConnectError('cancelled', 'Cancelled.')); });
    expect(field('Server address').value).toBe('music.example.com');
    await waitFor(() => expect(harness.backHandlers).toHaveLength(0));
  });

  it.each(['Change', 'Back'])('leaves a pending login with %s and ignores a late two-factor challenge', async action => {
    harness.account.state = { status: 'signIn', server };
    const login = Promise.withResolvers<{ twoFactor: string }>();
    harness.account.signIn.mockReturnValueOnce(login.promise);
    wrap(<screens.SignInScreen />);
    fireEvent.change(field('Password'), { target: { value: 'original' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(harness.account.signIn).toHaveBeenCalledWith('alice', 'original'));
    if (action === 'Back') pressBack();
    else fireEvent.click(screen.getByText('Change'));
    expect(harness.account.addAccount).toHaveBeenCalledTimes(1);
    await act(async () => { login.resolve({ twoFactor: 'obsolete' }); });
    expect(screen.queryByLabelText('Authentication code')).toBeNull();
  });

  it.each(['row', 'system'])('cancels pending verification on %s Back and ignores its late error', async action => {
    harness.account.state = { status: 'signIn', server };
    const verify = Promise.withResolvers<void>();
    harness.account.signIn.mockResolvedValueOnce({ twoFactor: 'challenge' });
    harness.account.signInWithCode.mockReturnValueOnce(verify.promise);
    wrap(<screens.SignInScreen />);
    fireEvent.change(field('Password'), { target: { value: 'original' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    fireEvent.change(await screen.findByLabelText('Authentication code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByText('Verify'));
    await waitFor(() => expect(harness.account.signInWithCode).toHaveBeenCalledWith('challenge', '123456'));
    if (action === 'system') pressBack();
    else fireEvent.click(screen.getByText('Back to sign in'));
    expect(harness.account.cancelLogin).toHaveBeenCalledTimes(1);
    expect(harness.account.addAccount).not.toHaveBeenCalled();
    expect(field('Password').value).toBe('');
    fireEvent.change(field('Password'), { target: { value: 'new password' } });
    await act(async () => { verify.reject(new ApiError(401, 'invalid_challenge', 'Expired')); });
    expect(field('Password').value).toBe('new password');
  });

  it('hides the keyboard before leaving registration and keeps only the username', async () => {
    const { KeyboardBack } = await import('../systemBack');
    harness.account.state = { status: 'signIn', server: { ...server, newAccounts: 'approval' } };
    wrap(<><screens.SignInScreen /><KeyboardBack /></>);
    fireEvent.click(screen.getByText('Create an account'));
    fireEvent.change(field('Username'), { target: { value: 'bob' } });
    fireEvent.change(field('Password'), { target: { value: 'new password' } });
    act(() => { harness.keyboard.dispatchEvent(new Event('keyboardDidShow')); });
    pressBack();
    expect(harness.dismiss).toHaveBeenCalledOnce();
    expect(field('Password').value).toBe('new password');
    act(() => { harness.keyboard.dispatchEvent(new Event('keyboardDidHide')); });
    pressBack();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    expect(field('Username').value).toBe('bob');
    expect(field('Password').value).toBe('');
    expect(harness.account.addAccount).not.toHaveBeenCalled();
  });

  it('discards library choices that arrive after Back leaves API key sign-in', async () => {
    harness.account.state = { status: 'signIn', server: { ...server, protocol: 'subsonic' } };
    const cancel = vi.fn();
    const choice = { libraries: [{ id: '1', name: 'Records' }], cancel };
    const login = Promise.withResolvers<{ choose: typeof choice }>();
    harness.account.signIn.mockReturnValueOnce(login.promise);
    wrap(<screens.SignInScreen />);
    fireEvent.click(screen.getByText('Use an API Key'));
    fireEvent.change(field('API key'), { target: { value: 'opaque' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(harness.account.signIn).toHaveBeenCalledWith('', 'opaque', true));
    pressBack();
    await act(async () => { login.resolve({ choose: choice }); });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(field('Password').value).toBe('');
    expect(harness.account.addAccount).not.toHaveBeenCalled();
  });

  it('discards the unused session when Back leaves a library choice', async () => {
    harness.account.state = { status: 'signIn', server: { ...server, protocol: 'jellyfin' } };
    const cancel = vi.fn();
    harness.account.signIn.mockResolvedValueOnce({ choose: { libraries: [{ id: '1', name: 'Records' }], cancel } });
    wrap(<screens.SignInScreen />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText('Records');
    pressBack();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(field('Password').value).toBe('');
    expect(harness.account.addAccount).not.toHaveBeenCalled();
  });

  it('submits codes with Go, advances from usernames, and labels the secret visibility control', () => {
    render(<forms.AuthSection title="Credentials">
      <forms.AuthField kind="username" placeholder="Username" value="" onChange={vi.fn()} />
      <forms.AuthField kind="password" placeholder="API key" value="" onChange={vi.fn()} />
      <forms.AuthField kind="code" placeholder="Authentication code" value="" onChange={vi.fn()} />
    </forms.AuthSection>);
    expect(screen.getByText('Credentials').dataset).toMatchObject({ variant: 'titleSmall', color: 'purple' });
    expect(field('Username').dataset).toMatchObject({ key: 'next', submit: 'submit' });
    expect(field('Authentication code').dataset).toMatchObject({ key: 'go', submit: 'blurAndSubmit' });
    expect(field('API key').type).toBe('password');
    fireEvent.click(screen.getByText('Show API key'));
    expect(field('API key').type).toBe('text');
    expect(screen.getByText('Hide API key')).toBeTruthy();
  });

  it.each(['row', 'system'])('leaves Plex linking with %s Back and hides the redundant waiting spinner from TalkBack', async action => {
    harness.account.state = { status: 'connect', previous: { ...server, protocol: 'plex' } };
    harness.startLink.mockResolvedValueOnce({ code: 'ABCD', poll: vi.fn() });
    wrap(<screens.ConnectScreen />);
    expect(screen.getByText('Continue').style.marginTop).toBe('');
    const link = screen.getByText('Link with Plex');
    expect(link.style.marginTop).toBe('4px');
    fireEvent.click(link);
    await screen.findByText('ABCD');
    expect(screen.getByText('Waiting for approval…')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    if (action === 'system') pressBack();
    else fireEvent.click(screen.getByText('Back'));
    expect(field('Server address')).toBeTruthy();
  });

  it.each(['row', 'system'])('returns to the password form from Quick Connect with %s Back', async action => {
    harness.account.state = { status: 'signIn', server: { ...server, protocol: 'jellyfin' } };
    harness.account.quickConnect.mockResolvedValueOnce({ code: '123456', poll: vi.fn() });
    wrap(<screens.SignInScreen />);
    fireEvent.click(screen.getByText('Use Quick Connect'));
    await screen.findByText('123456');
    if (action === 'system') pressBack();
    else fireEvent.click(screen.getByText('Back to sign in'));
    expect(harness.account.addAccount).not.toHaveBeenCalled();
    expect(field('Password').type).toBe('password');
    expect(screen.getByText('Show password')).toBeTruthy();
  });
});
