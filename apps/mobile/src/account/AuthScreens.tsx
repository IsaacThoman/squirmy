import { ApiError, startPlexLink, type PlexServerChoice } from '@squirmy/client-core';
import { DEFAULT_PENDING_MESSAGE } from '@squirmy/contracts/runtime';
import { useMutation } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { createContext, useContext, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform } from 'react-native';
import { PasskeyError, supportsPasskeys } from '../../modules/passkeys';
import { displayAddress, isExposedHttp } from './address';
import { SsoError, unsavedSignIn, useAccount, type LibraryChoice } from './AccountProvider';
import { signInErrorMessage, ssoErrorMessage } from './auth';
import {
  AuthActions, AuthCode, AuthDestination, AuthStack, AuthField, AuthLink, AuthNote, AuthPage, AuthSection, AuthServer, AuthSubmit, AuthWaiting, ServerPicker, type ServerChoice, type FieldHandle,
} from './AuthForm';
import { useApprovalSocket } from './approval';
import { signOutText } from './accountSheetModel';
import { DeleteAccountScreen } from './DeleteAccountScreen';
import { ConnectError, externalServer, fetchWithTimeout, findServer, protocolNames, type Server } from './server';
import { clientDevice, lastUsername, rememberUsername } from './storage';
import { accountTitle } from './storageUsage';
import { deviceNoun } from '../thisDevice';
import { showAlert } from '../dialog';
import { SystemBack } from '../systemBack';

const ios = Platform.OS === 'ios' && !Platform.isTV;
/** The pages' titles: Apple's title case on iOS, Material's sentence case on Android. */
const titles = Platform.OS === 'ios'
  ? {
    connect: 'Connect to Server', signIn: 'Sign In', register: 'Create Account', registerLink: 'Create an Account', haveAccount: 'I Already Have an Account',
    code: 'Enter Your Code', backToSignIn: 'Back to Sign In', waiting: 'Waiting for Approval',
  }
  : {
    connect: 'Connect to your server', signIn: 'Sign in', register: 'Create an account', registerLink: 'Create an account', haveAccount: 'I already have an account',
    code: 'Enter your code', backToSignIn: 'Back to sign in', waiting: 'Waiting for approval',
  };

const addressHint = 'For example, music.example.com.';
const savedNote = `Accounts still signed in on this ${deviceNoun()} open right away.`;

function librarySuffix(external?: import('@squirmy/client-core').ExternalAccount) {
  if (!external?.libraries || external.libraries.length < 2) return '';
  const library = external.libraries.find(item => item.id === external.libraryId);
  return library ? ' · ' + library.name : '';
}

/** Only page names cross the native bridge. Challenges and library credentials stay in React. */
type Step =
  | { name: 'plex' | 'quick' | 'delete' }
  | { name: 'servers'; servers: PlexServerChoice[] }
  | { name: 'library'; choice: LibraryChoice; plex: boolean }
  | { name: 'register' | 'apiKey'; username: string }
  | { name: 'code'; challenge: string; username: string; expired: (error: ApiError) => void };

type Navigation = { push: (step: Step) => void; pop: () => void; changeServer: () => void };
const AuthNavigation = createContext<Navigation | null>(null);

export function ConnectScreen() {
  const { state } = useAccount();
  if (state.status === 'restoring') return <ActivityIndicator style={{ flex: 1 }} accessibilityLabel="Opening Account" />;
  return ios ? <AuthFlow /> : <Connect />;
}

export function SignInScreen() {
  return ios ? <AuthFlow /> : <Credentials />;
}

export function PendingScreen() {
  const { state } = useAccount();
  useApprovalSocket();
  if (state.status !== 'pending') return null;
  return ios ? <AuthFlow pending /> : <Pending />;
}

function AuthFlow({ pending = false }: { pending?: boolean }) {
  const { state, addAccount, cancelLogin } = useAccount();
  const [steps, setSteps] = useState<Step[]>([]);
  const [pairing, setPairing] = useState(0);
  const signingIn = !pending && state.status === 'signIn';
  const path = [...(signingIn ? ['signIn'] : []), ...steps.map(step => step.name)];
  // SwiftUI reads the destination throughout the pop. Removing it along with the path
  // would slide an empty page away. Release the departing forms on native disappearance.
  const [popping, setPopping] = useState<number | null>(null);
  const leaving = useRef(false);
  const backTo = (length: number) => {
    if (leaving.current) return;
    leaving.current = true;
    cancelLogin();
    setPopping(length);
  };
  const didLeave = (name: string) => {
    if (popping === null || name !== path.at(-1)) return;
    const length = popping;
    leaving.current = false;
    setPopping(null);
    const depth = Math.max(0, length - Number(signingIn));
    // Pairing codes are single-use. Returning from a server or library needs a fresh code.
    const previous = steps[depth - 1]?.name;
    if (previous === 'quick' || previous === 'plex') setPairing(n => n + 1);
    setSteps(steps.slice(0, depth));
    if (signingIn && !length) addAccount();
  };
  const push = useCallback((step: Step) => {
    if (leaving.current) {
      if (step.name === 'library') step.choice.cancel();
      return;
    }
    setSteps(current => current.some(item => item.name === step.name) ? current : [...current, step]);
  }, []);
  const navigation = {
    push,
    pop: () => backTo(path.length - 1),
    changeServer: () => backTo(0),
  };
  return <AuthNavigation.Provider value={navigation}>
    <AuthStack path={popping === null ? path : path.slice(0, popping)} onBack={backTo}>
      {pending ? <Pending /> : <Connect />}
      {signingIn && <AuthDestination value="signIn" didLeave={() => didLeave('signIn')}><Credentials /></AuthDestination>}
      {steps.map(step => <AuthDestination key={step.name} value={step.name} didLeave={() => didLeave(step.name)}>
        <Destination key={pairing} step={step} />
      </AuthDestination>)}
    </AuthStack>
  </AuthNavigation.Provider>;
}

function Destination({ step }: { step: Step }) {
  const navigation = useContext(AuthNavigation)!;
  const { state, cancelAdd } = useAccount();
  const { push } = navigation;
  const choose = useCallback((choice: LibraryChoice) => push({ name: 'library', choice, plex: false }), [push]);
  switch (step.name) {
    case 'delete': return <DeleteAccountScreen onClose={navigation.pop} />;
    case 'plex': return <PlexLink onBack={navigation.pop} />;
    case 'servers': return <PlexLink onBack={navigation.pop} addresses={step.servers} />;
    case 'quick': return <QuickConnect onBack={navigation.pop} onChoice={choose} />;
    case 'library': return <LibraryPicker onCancel={cancelAdd ?? undefined} choice={step.choice} server={state.status === 'signIn' ? state.server : null}
      changeServer={step.plex ? navigation.pop : navigation.changeServer} />;
    default: return <Credentials step={step} />;
  }
}

function Connect() {
  const navigation = useContext(AuthNavigation);
  const { state, accounts, connect, switchTo, cancelAdd } = useAccount();
  const previous = state.status === 'connect' ? state.previous : state.status === 'signIn' ? state.server : null;
  const [address, setAddress] = useState(previous ? displayAddress(previous.url) : '');
  const [kind, setKind] = useState<ServerChoice>(previous?.protocol ?? 'squirmy');
  const [link, setLink] = useState(false);
  const search = useRef<AbortController | null>(null);
  const lookup = useMutation({
    mutationFn: async (input: string) => {
      if (kind !== 'squirmy') return externalServer(input, kind);
      search.current = new AbortController();
      return findServer(input, undefined, search.current.signal);
    },
    onSuccess: server => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      connect(server);
    },
    onError: error => {
      if (!(error instanceof ConnectError && error.problem === 'cancelled')) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    },
  });
  const problem = lookup.error instanceof ConnectError && lookup.error.problem !== 'cancelled' ? lookup.error : null;
  const submit = () => {
    if (address.trim() && !lookup.isPending) lookup.mutate(address);
  };
  const cancel = () => {
    search.current?.abort();
    lookup.reset();
  };

  if (link) return <PlexLink onBack={() => setLink(false)} />;
  const plex = kind === 'plex';
  const setupUrl = problem?.problem === 'needsSetup' ? problem.url : undefined;
  const picker = <ServerPicker value={kind} onChange={next => { cancel(); setKind(next); }} />;
  return <AuthPage title={titles.connect} onCancel={cancelAdd ?? undefined} onBack={lookup.isPending ? cancel : cancelAdd ?? undefined}
    message={kind === 'subsonic' ? 'Enter the address of your OpenSubsonic or Subsonic server, including Navidrome.'
      : kind === 'plex' ? 'Link your Plex account to find your servers, or enter your Plex Media Server address to use a token.'
      : kind !== 'squirmy' ? `Enter the address of the ${protocolNames[kind]} server that hosts your music.`
        : 'Squirmy plays the music on your own server. Enter its address to get started.'}>
    {plex && <>
      <AuthSection>{picker}</AuthSection>
      <AuthSubmit title="Link with Plex" icon="link" onPress={() => navigation ? navigation.push({ name: 'plex' }) : setLink(true)} />
    </>}
    <AuthSection title={plex ? (ios ? 'Manual Connection' : 'Manual connection') : undefined}
      footer={setupUrl ? 'Create the first account in your browser, then return here to continue.' : problem?.message ?? addressHint}
      tone={problem && !setupUrl ? 'error' : 'note'}>
      {!plex && picker}
      <AuthField key="url" kind="url" placeholder="Server address" value={address}
        autoFocus={!previous && accounts.length === 0 && !plex} onSubmit={submit}
        onChange={value => {
          setAddress(value);
          // Editing the address stops a search for the old one.
          if (lookup.isPending) cancel();
          else if (lookup.error) lookup.reset();
        }} />
    </AuthSection>
    <AuthActions>
      {setupUrl && <AuthSubmit title="Open in Browser" icon="safari" onPress={() => void Linking.openURL(setupUrl)} />}
      <AuthSubmit title="Continue" variant={plex || setupUrl ? 'secondary' : 'primary'} busyTitle="Connecting…"
        busy={lookup.isPending} disabled={!address.trim()} onPress={submit} />
    </AuthActions>
    {lookup.isPending && <AuthSection><AuthLink title="Cancel" onPress={cancel} /></AuthSection>}
    {/* Back to an account already on this phone, as it was: adding one can be called off here. */}
    {accounts.length > 0 && !lookup.isPending && <AuthSection title={ios ? 'Saved Accounts' : 'Saved accounts'} footer={savedNote}>
      {accounts.map(account => <AuthLink key={account.key} icon="person.crop.circle"
        title={`${accountTitle(account)} on ${account.server.name}${librarySuffix(account.server.external)}`} onPress={() => void switchTo(account.key)} />)}
    </AuthSection>}
  </AuthPage>;
}

/** Account authorization is completed at Plex. The browser never returns a token in a deep link. */
function PlexLink({ onBack, addresses }: { onBack: () => void; addresses?: PlexServerChoice[] }) {
  const navigation = useContext(AuthNavigation);
  const push = navigation?.push;
  const { linkPlex, cancelAdd } = useAccount();
  const [code, setCode] = useState('');
  const [servers, setServers] = useState<PlexServerChoice[]>(addresses ?? []);
  const [libraries, setLibraries] = useState<LibraryChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const connection = useRef<AbortController | null>(null);
  useEffect(() => {
    if (addresses) return () => connection.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const fail = (e: unknown) => { if (!signal.aborted) setError(e instanceof ApiError ? e.message : signInErrorMessage(e, 'Plex')); };
    void clientDevice().then(device => startPlexLink({ deviceId: device.id, fetch: fetchWithTimeout(15000) })).then(session => {
      if (signal.aborted) return;
      setCode(session.code);
      const poll = () => {
        void session.poll(signal).then(result => {
          if (signal.aborted) return;
          if (result && push) push({ name: 'servers', servers: result });
          else if (result) setServers(result);
          else timer = setTimeout(poll, 3000);
        }, fail);
      };
      timer = setTimeout(poll, 3000);
    }, fail);
    return () => { controller.abort(); connection.current?.abort(); clearTimeout(timer); };
  }, [addresses, push]);
  const choose = async (server: PlexServerChoice) => {
    if (connection.current) return;
    const controller = new AbortController();
    connection.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError('');
    try {
      const result = await linkPlex(server, signal);
      if (result?.choose && !signal.aborted) {
        if (navigation) navigation.push({ name: 'library', choice: result.choose, plex: true });
        else setLibraries(result.choose);
      }
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof ApiError ? cause.message : signInErrorMessage(cause, server.name));
    } finally {
      if (connection.current === controller) connection.current = null;
      if (!signal.aborted) setBusy(false);
    }
  };
  const back = () => {
    if (connection.current) {
      connection.current.abort();
      connection.current = null;
      setBusy(false);
    } else if (libraries) { libraries.cancel(); setLibraries(null); }
    else onBack();
  };
  const message = busy ? 'Connecting…' : libraries ? 'Choose a music library.'
    : servers.length ? 'Choose a server address. HTTPS keeps the connection private.'
    : code ? 'Enter this code at plex.tv/link to approve Squirmy, then return here.' : 'Requesting a code from Plex…';
  return <AuthPage onCancel={cancelAdd ?? undefined} onBack={back} title="Link with Plex" message={error || message}>
    {libraries ? <AuthSection>
      {libraries.libraries.map(lib => <AuthLink key={lib.id} title={lib.name} onPress={() => void libraries.select(lib.id)} />)}
    </AuthSection> : servers.length ? <AuthSection>
      {servers.map(server => <AuthLink key={server.url} title={server.name + ' · ' + server.url} onPress={() => void choose(server)} />)}
    </AuthSection> : code && !error ? <>
      <AuthSection><AuthCode code={code} /></AuthSection>
      <AuthSubmit title="Open Plex" icon="safari" onPress={() => void Linking.openURL('https://plex.tv/link/?pin=' + encodeURIComponent(code))} />
    </> : null}
    {(!ios || busy) && <AuthSection><AuthLink title={busy ? 'Cancel Connection' : libraries ? 'Change Server' : 'Back'} icon="chevron.backward" onPress={back} /></AuthSection>}
  </AuthPage>;
}

/** Keep the secret inside the request closure. Leaving the page cancels any pending sign-in. */
function QuickConnect({ onBack, onChoice }: { onBack: () => void; onChoice: (choice: LibraryChoice) => void }) {
  const account = useAccount();
  // Keep the same pairing session through account metadata changes and the pop animation.
  const [quickConnect] = useState(() => account.quickConnect);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    const fail = (reason: unknown) => {
      if (!signal.aborted) setError(signInErrorMessage(reason, 'Jellyfin'));
    };
    void quickConnect().then(session => {
      if (signal.aborted) return;
      setCode(session.code);
      const poll = () => {
        void session.poll(signal).then(result => {
          if (signal.aborted) return;
          if (!result) timer = setTimeout(poll, 5000);
          else if (result.choose) onChoice(result.choose);
        }, fail);
      };
      timer = setTimeout(poll, 5000);
    }, fail);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [quickConnect, onChoice]);
  return <AuthPage onCancel={account.cancelAdd ?? undefined} onBack={onBack} title="Quick Connect" message={error || (code
    ? 'Open Quick Connect in Jellyfin on a device where you’re signed in. Enter this code to approve sign-in.'
    : 'Requesting a code from Jellyfin…')}>
    {Boolean(code && !error) && <AuthSection><AuthCode code={code} /></AuthSection>}
    {!ios && <AuthSection><AuthLink title={titles.backToSignIn} icon="chevron.backward" onPress={onBack} /></AuthSection>}
  </AuthPage>;
}

function LibraryPicker({ choice, server, changeServer, onCancel, onBack }: {
  choice: LibraryChoice; server: Server | null; changeServer: () => void; onCancel?: () => void; onBack?: () => void;
}) {
  const selected = useRef(false);
  // A swipe can dismiss the entire Add Account sheet without a Back or Cancel press.
  useEffect(() => () => {
    if (ios && !selected.current) choice.cancel();
  }, [choice]);
  const select = (id?: string) => {
    selected.current = true;
    if (id === undefined) void choice.select();
    else void choice.select(id);
  };
  return <AuthPage title="Music Library" message={server ? `Choose the library to browse on ${server.name}.` : 'Choose a music library.'} onCancel={onCancel} onBack={onBack}>
    <AuthSection>
      {server?.protocol === 'subsonic' && <AuthLink title="All Music Folders" icon="music.note.list" onPress={() => select()} />}
      {choice.libraries.map(library => <AuthLink key={library.id} title={library.name} icon="music.note.list" onPress={() => select(library.id)} />)}
    </AuthSection>
    <AuthSection><AuthLink title="Change Server" icon="chevron.backward" onPress={changeServer} /></AuthSection>
  </AuthPage>;
}

type Mode = 'signIn' | 'signUp';

function Credentials({ step }: { step?: Extract<Step, { username: string }> }) {
  const navigation = useContext(AuthNavigation);
  const [expired, setExpired] = useState<ApiError | null>(null);
  const { state, unsaved, signIn, signInWithCode, signInWithSso, signInWithPasskey, signUp, addAccount, loginSignal, cancelLogin, cancelAdd } = useAccount();
  const onCancel = cancelAdd ?? undefined;
  const sso = useMutation({
    mutationFn: signInWithSso,
    onSuccess: () => void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success),
    onError: () => void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
  });
  const passkey = useMutation({
    mutationFn: signInWithPasskey,
    onSuccess: signedIn => { if (signedIn) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); },
    onError: () => void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error),
  });
  const [mode, setMode] = useState<Mode>(step?.name === 'register' ? 'signUp' : 'signIn');
  const [quick, setQuick] = useState(false);
  const [apiKey, setApiKey] = useState(step?.name === 'apiKey');
  const [choice, setChoice] = useState<LibraryChoice | null>(null);
  // Set once the password was right and the account wants a code from an authenticator app too.
  const [challenge, setChallenge] = useState<string | null>(step?.name === 'code' ? step.challenge : null);
  const [code, setCode] = useState('');
  const serverUrl = state.status === 'signIn' ? state.server.url : '';
  const [remembered] = useState(() => lastUsername(serverUrl));
  const [username, setUsername] = useState(step?.username ?? remembered);
  const [password, setPassword] = useState('');
  const [wrongPassword, setWrongPassword] = useState(0);
  const passwordField = useRef<FieldHandle>(null);
  const codeField = useRef<FieldHandle>(null);
  const clearPassword = () => {
    setPassword('');
    passwordField.current?.clear();
  };
  const clearCode = () => {
    setCode('');
    codeField.current?.clear();
  };
  // Return to the password after a failed submission dismissed the keyboard.
  useEffect(() => {
    if (!wrongPassword) return;
    const timer = setTimeout(() => passwordField.current?.focus(), 50);
    return () => clearTimeout(timer);
  }, [wrongPassword]);
  const attempt = useMutation({
    // Android reuses the form. Resetting the mutation doesn't stop its callbacks.
    // The iOS stack handles its own pops and unmounts even on a successful Add Account.
    onMutate: () => navigation ? undefined : loginSignal,
    mutationFn: async () => {
      if (challenge) return signInWithCode(challenge, code);
      if (state.status === 'signIn' && state.server.protocol === 'plex') return signIn('', password.trim());
      if (apiKey) return signIn('', password.trim(), true);
      return mode === 'signIn' ? signIn(username, password) : signUp(username, password);
    },
    onSuccess: (result, _, submitted) => {
      if (submitted?.aborted) {
        result?.choose?.cancel();
        return;
      }
      if (result?.choose) {
        clearPassword();
        if (navigation) navigation.push({ name: 'library', choice: result.choose, plex: false });
        else setChoice(result.choose);
        return;
      }
      if (result?.twoFactor) {
        if (navigation) {
          clearPassword();
          navigation.push({ name: 'code', challenge: result.twoFactor, username, expired: setExpired });
        } else setChallenge(result.twoFactor);
        return;
      }
      if (!apiKey && !(state.status === 'signIn' && state.server.protocol)) rememberUsername(serverUrl, username.trim());
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    },
    onError: (error, _, submitted) => {
      if (submitted?.aborted) return;
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      if (error instanceof ApiError && error.code === 'invalid_code') clearCode();
      // The step is gone (too slow, or too many wrong codes): back to the password.
      if (error instanceof ApiError && error.code === 'invalid_challenge') {
        if (step?.name === 'code') {
          step.expired(error);
          navigation?.pop();
          return;
        }
        setChallenge(null);
        clearCode();
        clearPassword();
      }
      // Like any iOS sign-in: the wrong password goes, and the keyboard stays up to retype it.
      if (error instanceof ApiError && error.code === 'invalid_credentials') {
        clearPassword();
        setWrongPassword(count => count + 1);
      }
    },
  });
  if (state.status !== 'signIn') return null;

  const { server, notice } = state;
  const changeServer = () => { if (!passkey.isPending) (navigation?.changeServer ?? addAccount)(); };
  // Sign-up makes a password account, which could not sign in while passwords are off.
  const canSignUp = server.newAccounts !== 'off' && server.passwordLogin !== false;
  const registering = mode === 'signUp' && canSignUp;
  const plex = server.protocol === 'plex';
  const ready = plex || (apiKey ? Boolean(password.trim()) : Boolean(username.trim() && (password || server.protocol === 'jellyfin' || server.protocol === 'emby')));
  const ssoName = server.ssoName ?? 'single sign-on';
  const error = sso.error
    ? sso.error instanceof SsoError ? ssoErrorMessage(sso.error.code, ssoName) : signInErrorMessage(sso.error, server.name)
    : passkey.error instanceof PasskeyError || (passkey.error instanceof ApiError && passkey.error.code === 'invalid_challenge')
      ? passkey.error.message
      : passkey.error ? signInErrorMessage(passkey.error, server.name)
        : plex && attempt.error instanceof ApiError && attempt.error.code === 'invalid_credentials' ? attempt.error.message
        : apiKey && attempt.error instanceof ApiError && attempt.error.code === 'invalid_credentials'
          ? 'That API key wasn’t accepted. Check the key and try again.'
          : attempt.error ? signInErrorMessage(attempt.error, server.name) : expired ? signInErrorMessage(expired, server.name) : null;
  const resetError = () => {
    setExpired(null);
    if (attempt.error) attempt.reset();
    if (sso.error && !sso.isPending) sso.reset();
    if (passkey.error && !passkey.isPending) passkey.reset();
  };
  const passwordsOff = server.passwordLogin === false && !registering;
  const warning = isExposedHttp(server.url) ? 'This server doesn’t use HTTPS, so your credentials are sent unencrypted.' : null;
  const submit = () => {
    if (ready && !attempt.isPending && !sso.isPending && !passkey.isPending) {
      sso.reset();
      passkey.reset();
      attempt.mutate();
    }
  };

  if (choice) return <LibraryPicker choice={choice} server={server} onCancel={onCancel}
    onBack={() => { cancelLogin(); choice.cancel(); setChoice(null); }} changeServer={() => { choice.cancel(); changeServer(); }} />;
  if (quick) return <QuickConnect onBack={() => { cancelLogin(); setQuick(false); }} onChoice={setChoice} />;
  const backToSignIn = () => {
    cancelLogin();
    attempt.reset();
    clearPassword();
    clearCode();
    setChallenge(null);
    setApiKey(false);
    setMode('signIn');
  };
  const back = passkey.isPending ? undefined : registering || apiKey ? backToSignIn : changeServer;
  if (challenge) {
    const submitCode = () => {
      if (code.trim() && !attempt.isPending) attempt.mutate();
    };
    return <AuthPage onCancel={onCancel} onBack={backToSignIn} title={titles.code} message={`Open your authenticator app and enter the code it shows for ${server.name}.`}>
      <AuthServer server={server} onChange={changeServer} />
      <AuthSection footer={error ?? 'You can also enter a recovery code.'} tone={error ? 'error' : 'note'}>
        <AuthField key="code" ref={codeField} kind="code" placeholder="Authentication code" value={code}
          onChange={value => { setCode(value); resetError(); }} onSubmit={submitCode} autoFocus />
      </AuthSection>
      <AuthSubmit title="Verify" busyTitle="Verifying…" busy={attempt.isPending} disabled={!code.trim()} onPress={submitCode} />
      {!ios && <AuthSection>
        <AuthLink title={titles.backToSignIn} icon="chevron.backward" onPress={backToSignIn} />
      </AuthSection>}
    </AuthPage>;
  }

  const passkeyButton = !registering && server.passkeysAvailable && supportsPasskeys()
    ? <AuthSubmit title="Sign In with Passkey" icon="person.badge.key" variant={passwordsOff ? 'primary' : 'secondary'}
      busyTitle="Signing In…" busy={passkey.isPending} disabled={attempt.isPending || sso.isPending}
      onPress={() => { attempt.reset(); sso.reset(); passkey.mutate(); }} />
    : null;
  const ssoButton = server.ssoName && !registering
    ? <AuthSubmit title={`Sign In with ${server.ssoName}`} icon="globe" variant={passwordsOff && !passkeyButton ? 'primary' : 'secondary'}
      busyTitle="Signing In…" busy={sso.isPending} disabled={attempt.isPending || passkey.isPending}
      onPress={() => { attempt.reset(); passkey.reset(); sso.mutate(); }} />
    : null;
  const unsavedNote = unsaved && <AuthSection><AuthNote text={unsavedSignIn} /></AuthSection>;

  if (passwordsOff) {
    return <AuthPage onCancel={onCancel} onBack={back} title={titles.signIn} message={error ?? notice ?? (ssoButton || passkeyButton ? `Sign in to listen to ${server.name}.` : `Sign in to ${server.name} in your browser.`)}>
      <AuthServer server={server} onChange={changeServer} />
      {unsavedNote}
      {(passkeyButton || ssoButton) && <AuthActions>{passkeyButton}{ssoButton}</AuthActions>}
    </AuthPage>;
  }

  // Leave alternatives visible above the keyboard until the person chooses to type.
  const autoFocus = ios && !passkeyButton && !ssoButton && !canSignUp && server.protocol !== 'jellyfin' && server.protocol !== 'subsonic';
  return <AuthPage onCancel={onCancel} onBack={back} title={registering ? titles.register : titles.signIn}
    message={registering
      ? server.newAccounts === 'approval'
        ? `Create an account on ${server.name}. An admin approves new accounts before they can listen.`
        : `Create an account on ${server.name}.`
      : plex ? 'Enter a Plex server token. Leave it blank only if this server allows local access without signing in.'
      : notice ?? `Sign in to listen to ${server.name}.`}>
    <AuthServer server={server} onChange={changeServer} />
    {plex && notice && <AuthSection><AuthNote text={notice} /></AuthSection>}
    {unsavedNote}
    <AuthSection footer={error ?? warning ?? (registering ? 'Usernames are letters, numbers, dots, dashes and underscores. Passwords are at least 8 characters.' : null)}
      tone={error ? 'error' : 'note'}>
      {!apiKey && !plex && <AuthField key="username" kind="username" placeholder="Username" value={username}
        onChange={value => { setUsername(value); resetError(); }} autoFocus={autoFocus && !remembered} onSubmit={() => passwordField.current?.focus()} />}
      <AuthField key={registering ? 'newPassword' : plex ? 'plexToken' : apiKey ? 'apiKey' : 'password'}
        ref={passwordField} kind={registering ? 'newPassword' : 'password'} placeholder={plex ? 'Plex token' : apiKey ? 'API key' : 'Password'}
        value={password} onChange={value => { setPassword(value); resetError(); }} onSubmit={submit}
        autoFocus={autoFocus && (plex || Boolean(remembered))} />
    </AuthSection>
    <AuthActions>
      <AuthSubmit title={registering ? 'Create Account' : 'Sign In'} busyTitle={registering ? 'Creating Account…' : 'Signing In…'}
        busy={attempt.isPending} disabled={!ready || sso.isPending || passkey.isPending} onPress={submit} />
      {passkeyButton}
      {ssoButton}
    </AuthActions>
    {server.protocol === 'jellyfin' && <AuthSection>
      <AuthLink title="Use Quick Connect" icon="key" onPress={() => {
        if (attempt.isPending) return;
        clearPassword();
        attempt.reset();
        if (navigation) navigation.push({ name: 'quick' });
        else setQuick(true);
      }} />
    </AuthSection>}
    {server.protocol === 'subsonic' && <AuthSection>
      <AuthLink title={apiKey ? 'Use Username and Password' : 'Use an API Key'} icon="key" onPress={() => {
        if (!navigation && apiKey) return backToSignIn();
        if (attempt.isPending) return;
        clearPassword();
        attempt.reset();
        if (!navigation) setApiKey(true);
        else if (apiKey) navigation.pop();
        else navigation.push({ name: 'apiKey', username });
      }} />
    </AuthSection>}
    {canSignUp && <AuthSection>
      <AuthLink title={registering ? titles.haveAccount : titles.registerLink}
        icon={registering ? 'person.crop.circle' : 'person.crop.circle.badge.plus'} onPress={() => {
          if (!navigation && registering) return backToSignIn();
          if (attempt.isPending || sso.isPending || passkey.isPending) return;
          attempt.reset();
          passkey.reset();
          sso.reset();
          // A password typed to sign in is not one chosen for a new account.
          clearPassword();
          if (!navigation) setMode('signUp');
          else if (registering) navigation.pop();
          else navigation.push({ name: 'register', username });
        }} />
    </AuthSection>}
  </AuthPage>;
}

/**
 * Signed in to an account an admin has not approved yet: what the admin wants waiting people to
 * know, and the two things a waiting account can do. A socket of its own hears the approval,
 * and the app opens.
 */
function Pending() {
  const navigation = useContext(AuthNavigation);
  const { state, signOut } = useAccount();
  const [deleting, setDeleting] = useState(false);
  if (state.status !== 'pending') return null;
  if (deleting) {
    const closeDelete = () => setDeleting(false);
    return <>
      <SystemBack enabled onBack={closeDelete} />
      <DeleteAccountScreen onClose={closeDelete} />
    </>;
  }
  const { server, user } = state;
  const message = typeof server.pendingMessage === 'string' ? server.pendingMessage.trim() : '';
  const confirmSignOut = () => {
    void Haptics.selectionAsync();
    showAlert(...signOutText(server.name, 'You can sign back in at any time to see whether you’re approved.'), [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign Out', style: 'destructive', onPress: signOut },
    ]);
  };
  return <AuthPage title={titles.waiting} message={`An admin of ${server.name} needs to approve your account. This screen opens the app as soon as they do.`}>
    <AuthSection footer={`Signed in as ${user.username}.`}>
      {message && message !== DEFAULT_PENDING_MESSAGE && <AuthNote text={message} />}
      <AuthWaiting />
    </AuthSection>
    <AuthSection>
      <AuthLink title="Sign Out" icon="rectangle.portrait.and.arrow.right" onPress={confirmSignOut} />
    </AuthSection>
    <AuthSection>
      <AuthLink title="Delete Account" icon="trash" destructive onPress={() => navigation ? navigation.push({ name: 'delete' }) : setDeleting(true)} />
    </AuthSection>
  </AuthPage>;
}
