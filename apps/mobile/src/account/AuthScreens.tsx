import { ApiError, startPlexLink, type PlexServerChoice } from '@squirmy/client-core';
import { DEFAULT_PENDING_MESSAGE } from '@squirmy/contracts';
import { useMutation } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { Linking, Platform } from 'react-native';
import { PasskeyError, supportsPasskeys } from '../../modules/passkeys';
import { displayAddress, isExposedHttp } from './address';
import { SsoError, unsavedSignIn, useAccount, type LibraryChoice } from './AccountProvider';
import { signInErrorMessage, ssoErrorMessage } from './auth';
import {
  AuthActions, AuthCode, AuthField, AuthLink, AuthNote, AuthPage, AuthSection, AuthServer, AuthSubmit, AuthWaiting, ServerPicker, type ServerChoice, type FieldHandle,
} from './AuthForm';
import { useApprovalSocket } from './approval';
import { signOutText } from './accountSheetModel';
import { DeleteAccountScreen } from './DeleteAccountScreen';
import { ConnectError, externalServer, fetchWithTimeout, findServer, protocolNames } from './server';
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

export function ConnectScreen() {
  const { state, accounts, connect, switchTo, cancelAdd } = useAccount();
  const previous = state.status === 'connect' ? state.previous : null;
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
  return <AuthPage title={titles.connect} onCancel={cancelAdd ?? undefined}
    message={kind === 'subsonic' ? 'Enter the address of your OpenSubsonic or Subsonic server, including Navidrome.'
      : kind === 'plex' ? 'Link your Plex account to find your servers, or enter your Plex Media Server address to use a token.'
      : kind !== 'squirmy' ? `Enter the address of the ${protocolNames[kind]} server that hosts your music.`
        : 'Squirmy plays the music on your own server. Enter its address to get started.'}>
    {plex && <>
      <AuthSection>{picker}</AuthSection>
      <AuthSubmit title="Link with Plex" icon="link" onPress={() => setLink(true)} />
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
function PlexLink({ onBack }: { onBack: () => void }) {
  const { linkPlex } = useAccount();
  const [code, setCode] = useState('');
  const [servers, setServers] = useState<PlexServerChoice[]>([]);
  const [libraries, setLibraries] = useState<LibraryChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const connection = useRef<AbortController | null>(null);
  useEffect(() => {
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
          if (result) setServers(result);
          else timer = setTimeout(poll, 3000);
        }, fail);
      };
      timer = setTimeout(poll, 3000);
    }, fail);
    return () => { controller.abort(); connection.current?.abort(); clearTimeout(timer); };
  }, []);
  const choose = async (server: PlexServerChoice) => {
    if (connection.current) return;
    const controller = new AbortController();
    connection.current = controller;
    const { signal } = controller;
    setBusy(true);
    setError('');
    try {
      const result = await linkPlex(server, signal);
      if (result?.choose && !signal.aborted) setLibraries(result.choose);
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
  return <AuthPage title="Link with Plex" message={error || message} onCancel={back}>
    <SystemBack enabled onBack={back} />
    {libraries ? <AuthSection>
      {libraries.libraries.map(lib => <AuthLink key={lib.id} title={lib.name} onPress={() => void libraries.select(lib.id)} />)}
    </AuthSection> : servers.length ? <AuthSection>
      {servers.map(server => <AuthLink key={server.url} title={server.name + ' · ' + server.url} onPress={() => void choose(server)} />)}
    </AuthSection> : code && !error ? <>
      <AuthSection><AuthCode code={code} /></AuthSection>
      <AuthSubmit title="Open Plex" icon="safari" onPress={() => void Linking.openURL('https://plex.tv/link/?pin=' + encodeURIComponent(code))} />
    </> : null}
    {(!ios || libraries) && <AuthSection><AuthLink title={busy ? 'Cancel Connection' : libraries ? 'Change Server' : 'Back'} icon="chevron.backward" onPress={back} /></AuthSection>}
  </AuthPage>;
}

/** Keep the secret inside the request closure. Leaving the page cancels any pending sign-in. */
function QuickConnect({ onBack, onChoice }: { onBack: () => void; onChoice: (choice: LibraryChoice) => void }) {
  const { quickConnect } = useAccount();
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
  return <AuthPage title="Quick Connect" message={error || (code
    ? 'Open Quick Connect in Jellyfin on a device where you’re signed in. Enter this code to approve sign-in.'
    : 'Requesting a code from Jellyfin…')} onCancel={onBack}>
    {Boolean(code && !error) && <AuthSection><AuthCode code={code} /></AuthSection>}
    {!ios && <AuthSection><AuthLink title={titles.backToSignIn} icon="chevron.backward" onPress={onBack} /></AuthSection>}
  </AuthPage>;
}

type Mode = 'signIn' | 'signUp';

export function SignInScreen() {
  const { state, unsaved, signIn, signInWithCode, signInWithSso, signInWithPasskey, signUp, addAccount, cancelAdd } = useAccount();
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
  const [mode, setMode] = useState<Mode>('signIn');
  const [quick, setQuick] = useState(false);
  const [apiKey, setApiKey] = useState(false);
  const [choice, setChoice] = useState<LibraryChoice | null>(null);
  // Set once the password was right and the account wants a code from an authenticator app too.
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const serverUrl = state.status === 'signIn' ? state.server.url : '';
  const [remembered] = useState(() => lastUsername(serverUrl));
  const [username, setUsername] = useState(remembered);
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
    mutationFn: async () => {
      if (challenge) return signInWithCode(challenge, code);
      if (state.status === 'signIn' && state.server.protocol === 'plex') return signIn('', password.trim());
      if (apiKey) return signIn('', password.trim(), true);
      return mode === 'signIn' ? signIn(username, password) : signUp(username, password);
    },
    onSuccess: result => {
      if (result?.choose) {
        clearPassword();
        setChoice(result.choose);
        return;
      }
      if (result?.twoFactor) {
        setChallenge(result.twoFactor);
        return;
      }
      if (!apiKey && !(state.status === 'signIn' && state.server.protocol)) rememberUsername(serverUrl, username.trim());
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    },
    onError: error => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      if (error instanceof ApiError && error.code === 'invalid_code') clearCode();
      // The step is gone (too slow, or too many wrong codes): back to the password.
      if (error instanceof ApiError && error.code === 'invalid_challenge') {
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
  const changeServer = () => { if (!passkey.isPending) addAccount(); };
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
          : attempt.error ? signInErrorMessage(attempt.error, server.name) : null;
  const resetError = () => {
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

  if (choice) return <AuthPage title="Music Library" message={`Choose the library to browse on ${server.name}.`} onCancel={onCancel && (() => { choice.cancel(); onCancel(); })}>
    <AuthSection>
      {server.protocol === 'subsonic' && <AuthLink title="All Music Folders" icon="music.note.list" onPress={() => void choice.select()} />}
      {choice.libraries.map(library => <AuthLink key={library.id} title={library.name} icon="music.note.list" onPress={() => void choice.select(library.id)} />)}
    </AuthSection>
    <AuthSection><AuthLink title="Change Server" icon="chevron.backward" onPress={() => { choice.cancel(); changeServer(); }} /></AuthSection>
  </AuthPage>;

  if (quick) return <QuickConnect onBack={() => setQuick(false)} onChoice={setChoice} />;
  if (challenge) {
    const submitCode = () => {
      if (code.trim() && !attempt.isPending) attempt.mutate();
    };
    return <AuthPage onCancel={onCancel} title={titles.code} message={`Open your authenticator app and enter the code it shows for ${server.name}.`}>
      <AuthServer server={server} onChange={changeServer} />
      <AuthSection footer={error ?? 'You can also enter a recovery code.'} tone={error ? 'error' : 'note'}>
        <AuthField key="code" ref={codeField} kind="code" placeholder="Authentication code" value={code}
          onChange={value => { setCode(value); resetError(); }} onSubmit={submitCode} autoFocus />
      </AuthSection>
      <AuthSubmit title="Verify" busyTitle="Verifying…" busy={attempt.isPending} disabled={!code.trim()} onPress={submitCode} />
      <AuthSection>
        <AuthLink title={titles.backToSignIn} icon="chevron.backward" onPress={() => {
          attempt.reset();
          setChallenge(null);
          clearCode();
          clearPassword();
        }} />
      </AuthSection>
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
    return <AuthPage onCancel={onCancel} title={titles.signIn} message={error ?? notice ?? (ssoButton || passkeyButton ? `Sign in to listen to ${server.name}.` : `Sign in to ${server.name} in your browser.`)}>
      <AuthServer server={server} onChange={changeServer} />
      {unsavedNote}
      {(passkeyButton || ssoButton) && <AuthActions>{passkeyButton}{ssoButton}</AuthActions>}
    </AuthPage>;
  }

  // Leave alternatives visible above the keyboard until the person chooses to type.
  const autoFocus = ios && !passkeyButton && !ssoButton && !canSignUp && server.protocol !== 'jellyfin' && server.protocol !== 'subsonic';
  return <AuthPage onCancel={onCancel} title={registering ? titles.register : titles.signIn}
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
        if (!attempt.isPending) { clearPassword(); attempt.reset(); setQuick(true); }
      }} />
    </AuthSection>}
    {server.protocol === 'subsonic' && <AuthSection>
      <AuthLink title={apiKey ? 'Use Username and Password' : 'Use an API Key'} icon="key" onPress={() => {
        if (attempt.isPending) return;
        clearPassword();
        attempt.reset();
        setApiKey(!apiKey);
      }} />
    </AuthSection>}
    {canSignUp && <AuthSection>
      <AuthLink title={registering ? titles.haveAccount : titles.registerLink}
        icon={registering ? 'person.crop.circle' : 'person.crop.circle.badge.plus'} onPress={() => {
          if (attempt.isPending || sso.isPending || passkey.isPending) return;
          attempt.reset();
          passkey.reset();
          sso.reset();
          // A password typed to sign in is not one chosen for a new account.
          clearPassword();
          setMode(registering ? 'signIn' : 'signUp');
        }} />
    </AuthSection>}
  </AuthPage>;
}

/**
 * Signed in to an account an admin has not approved yet: what the admin wants waiting people to
 * know, and the two things a waiting account can do. A socket of its own hears the approval,
 * and the app opens.
 */
export function PendingScreen() {
  const { state, signOut } = useAccount();
  const [deleting, setDeleting] = useState(false);
  useApprovalSocket();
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
      <AuthLink title="Delete Account" icon="trash" destructive onPress={() => setDeleting(true)} />
    </AuthSection>
  </AuthPage>;
}
