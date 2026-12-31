import { Image } from 'expo-image';
import { tvDiscovery, type DiscoveredServer } from '../../modules/tv-discovery';
import { ApiError } from '@squirmy/client-core';
import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ComponentRef, type Ref } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, View, type Pressable, type TextInputProps } from 'react-native';
import { displayAddress, isExposedHttp } from '../account/address';
import { unsavedSignIn, useAccount, type LibraryChoice } from '../account/AccountProvider';
import type { AccountChoice } from '../account/accounts';
import { signInErrorMessage } from '../account/auth';
import { ConnectError, externalServer, findServer, profileServerSummary, protocolNames, type Server } from '../account/server';
import { useApprovalSocket } from '../account/approval';
import { lastUsername, rememberUsername } from '../account/storage';
import { Button, SystemButton } from './Button';
import { Focusable } from './Focusable';
import { AuthCard, Note } from './AuthCard';
import { LibraryPicker, PlexLink, QuickConnect } from './ExternalAuth';
import { useMenuKey } from './player/useMenuKey';
import { colors, type } from './theme';
import { usePairing } from './usePairing';

const serverTypes = { squirmy: 'Squirmy', ...protocolNames };
type ServerType = keyof typeof serverTypes;
const serverHints: Record<ServerType, string> = {
  squirmy: 'Choose a nearby Squirmy server or enter its address.',
  subsonic: 'Enter the address of your OpenSubsonic or Subsonic server, including Navidrome.',
  jellyfin: 'Enter your Jellyfin server address to use Quick Connect or sign in with a password.',
  plex: 'Link your Plex account or enter a Plex Media Server address to connect directly.',
  emby: 'Enter the address of your Emby Server to sign in with a local account.',
};

type FieldTarget = ComponentRef<typeof Pressable> & { requestTVFocus?: () => void };

type FieldProps = {
  ref?: Ref<FieldTarget>;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  onFocus?: () => void;
  secure?: boolean;
  disabled?: boolean;
  kind?: TextInputProps['textContentType'];
  keyboard?: TextInputProps['keyboardType'];
  hasTVPreferredFocus?: boolean;
};

/**
 * A text field as a focusable row. Selecting it opens the system keyboard, where the phone's
 * keyboard can type too; the row shows what was typed.
 */
function Field({ ref, label, value, onChange, onSubmit, onFocus, secure, disabled, kind, keyboard, hasTVPreferredFocus }: FieldProps) {
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const shown = secure ? '•'.repeat(value.length) : value;
  return <Focusable
    ref={ref}
    accessibilityLabel={label}
    accessibilityValue={{ text: secure ? undefined : value }}
    disabled={disabled}
    hasTVPreferredFocus={hasTVPreferredFocus}
    onFocus={onFocus}
    onPress={() => input.current?.focus()}
    scale={1.04}
    liftStyle={({ focused }) => [styles.field, focused && styles.fieldFocused]}
  >
    {({ focused }) => <>
      <Text style={[styles.fieldLabel, focused && styles.inkFocused]}>{label}</Text>
      <Text numberOfLines={1} style={[styles.fieldValue, focused && styles.inkFocused, !value && (focused ? styles.placeholderFocused : styles.placeholder)]}>{shown || 'Not entered'}</Text>
      {/* The system keyboard edits this; it is not drawn. */}
      <TextInput ref={input} value={value} editable={!disabled} onChangeText={disabled ? undefined : onChange}
        onSubmitEditing={onSubmit} secureTextEntry={secure}
        textContentType={kind} keyboardType={keyboard} autoCapitalize="none" autoCorrect={false} placeholder={label}
        style={styles.hiddenInput} accessible={false} focusable={false} />
    </>}
  </Focusable>;
}

function profileName({ user }: AccountChoice) {
  return user.displayName ?? user.username;
}

function profileLabel(account: AccountChoice, profiles: AccountChoice[]) {
  const { server, user } = account;
  const name = profileName(account);
  const matches = profiles.filter(other => other.key !== account.key && profileName(other) === name);
  const showUser = user.username !== name && matches.some(other => other.server.url === server.url && other.user.username !== user.username);
  const origin = server.external || matches.some(other => other.server.external)
    ? profileServerSummary(server, matches.map(other => other.server))
    : matches.some(other => other.server.url !== server.url) && displayAddress(server.url);
  return [name, showUser && user.username, origin, !account.signedIn && 'Signed Out'].filter(Boolean).join(' · ');
}

// Switching tears down the current screen. Carry only an explicit choice to the next sign-in,
// since the remembered username is also present after Sign Out and on a fresh connection.
let selectedProfile: { url: string; username: string } | undefined;

export function switchProfile(account: AccountChoice, switchTo: (key: string) => Promise<void>) {
  selectedProfile = account.signedIn ? undefined : { url: account.server.url, username: account.user.username };
  void switchTo(account.key);
}

function SavedProfiles({ title = 'Switch profile', onFocus, onSelectUsername }: {
  title?: string; onFocus?: () => void; onSelectUsername?: (username: string) => void;
}) {
  const { accounts, state, switchTo } = useAccount();
  const signingInHere = ({ signedIn, server }: AccountChoice) => {
    if (signedIn || state.status !== 'signIn' || server.url !== state.server.url || server.protocol !== state.server.protocol) return false;
    // Another library on this server needs its own sign-in, even for the same username.
    return !server.external || (server.external.userId === state.server.external?.userId && server.external.libraryId === state.server.external.libraryId);
  };
  const profiles = accounts.filter(account => !account.current && (onSelectUsername || !signingInHere(account)));
  if (!profiles.length) return null;
  return <View style={styles.profiles}>
    <Text accessibilityRole="header" style={styles.profileTitle}>{title}</Text>
    <View style={styles.secondary}>
      {profiles.map(account => <Button key={account.key} label={profileLabel(account, profiles)}
        style={styles.profile} onFocus={onFocus} onPress={() => {
          if (onSelectUsername && signingInHere(account)) onSelectUsername(account.user.username);
          else switchProfile(account, switchTo);
        }} />)}
    </View>
  </View>;
}

function useLocalServers(enabled: boolean) {
  const [servers, setServers] = useState<DiscoveredServer[]>([]);
  useEffect(() => {
    if (!enabled) return;
    const discovery = tvDiscovery();
    if (!discovery) return;
    const subscription = discovery.addListener('serversChanged', event => setServers(event.servers));
    void discovery.start().catch(() => undefined);
    return () => {
      subscription.remove();
      void discovery.stop().catch(() => undefined);
    };
  }, [enabled]);
  return enabled ? servers : [];
}

export function TvConnectScreen() {
  const { state, cancelAdd, connect } = useAccount();
  const previous = state.status === 'connect' ? state.previous : null;
  const [kind, setKind] = useState<ServerType>(previous?.protocol ?? 'squirmy');
  const [link, setLink] = useState(false);
  const servers = useLocalServers(kind === 'squirmy');
  const [address, setAddress] = useState(previous ? displayAddress(previous.url) : '');
  const search = useRef<AbortController | null>(null);
  const addressField = useRef<FieldTarget>(null);
  // Bonjour keeps reordering its results after the remote has settled on a control.
  const initialFocusPlaced = useRef(false);
  const markFocused = () => { initialFocusPlaced.current = true; };
  useEffect(() => () => { search.current?.abort(); }, []);
  const lookup = useMutation({
    mutationFn: async (input: string) => {
      if (kind !== 'squirmy') return externalServer(input, kind);
      search.current = new AbortController();
      return findServer(input, undefined, search.current.signal);
    },
  });
  const problem = lookup.error instanceof ConnectError && lookup.error.problem !== 'cancelled' ? lookup.error : null;
  useEffect(() => {
    if (lookup.error) addressField.current?.requestTVFocus?.();
  }, [lookup.error]);
  const cancelLookup = () => {
    search.current?.abort();
    lookup.reset();
  };
  useMenuKey(!link && (lookup.isPending || Boolean(cancelAdd)), () => {
    if (lookup.isPending) cancelLookup();
    else cancelAdd?.();
  });
  const submit = (value = address) => {
    if (value.trim() && !lookup.isPending) lookup.mutate(value, { onSuccess: connect });
  };
  if (link) return <PlexLink onBack={() => setLink(false)} />;
  const addressHint = kind === 'squirmy' ? 'For example music.example.com or http://192.168.1.20:4747.'
    : 'Use https:// or include http:// for a local server without HTTPS.';
  return <AuthCard title="Connect to your server" message={serverHints[kind]} compact={Boolean(previous || cancelAdd)}>
    <View style={styles.secondary}>
      <SystemButton label={`Server Type · ${serverTypes[kind]}`} icon="chevron.up.chevron.down" disabled={lookup.isPending} menu={{
        actions: Object.entries(serverTypes).map(([id, title]) => ({ id, title, checked: id === kind })),
        onAction: id => {
          if (id === kind || !Object.hasOwn(serverTypes, id)) return;
          cancelLookup();
          setKind(id as ServerType);
          setAddress('');
        },
      }} />
      {kind === 'plex' && <Button label="Link with Plex" prominent onPress={() => setLink(true)} />}
    </View>
    {servers.length > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.serverStrip} contentContainerStyle={styles.localServers}>
      {servers.map((server, index) => <Button key={server.name} label={server.name} disabled={lookup.isPending}
        onFocus={markFocused} hasTVPreferredFocus={index === 0 && !initialFocusPlaced.current && !lookup.isPending && !lookup.error}
        onPress={() => { setAddress(server.url); submit(server.url); }} />)}
    </ScrollView>}
    <Field ref={addressField} label="Server address" value={address} keyboard="url" kind="URL" onFocus={markFocused}
      hasTVPreferredFocus={kind === 'squirmy' && !initialFocusPlaced.current && !servers.length && !lookup.isPending}
      onChange={value => {
        markFocused();
        setAddress(value);
        cancelLookup();
      }}
      onSubmit={() => submit()} />
    <Note text={problem ? problem.url ? `${problem.message} Setup runs in the web app at ${problem.url}.` : problem.message : addressHint} error={Boolean(problem)} />
    <View style={styles.actions}>
      {lookup.isPending
        ? <><ActivityIndicator color={colors.secondary} /><Button key="lookup" label="Cancel" hasTVPreferredFocus onPress={cancelLookup} /></>
        : <>
          <Button label="Continue" onFocus={markFocused} prominent disabled={!address.trim()} onPress={() => submit()} />
          {cancelAdd && <Button label="Cancel" onFocus={markFocused} onPress={cancelAdd} />}
        </>}
    </View>
    {!lookup.isPending && <SavedProfiles title="Saved profiles" onFocus={markFocused} />}
  </AuthCard>;
}

function pairingHost(verificationUrl: string, fallbackUrl: string): string {
  try {
    return `${displayAddress(new URL(verificationUrl).origin)}/pair`;
  } catch {
    return `${displayAddress(fallbackUrl)}/pair`;
  }
}

function TvPairingScreen({ onPassword, username }: { onPassword?: () => void; username?: string }) {
  const { state, addAccount, accounts, unsaved } = useAccount();
  const [attempt, setAttempt] = useState(0);
  const { code, error, finishing } = usePairing(attempt);
  useMenuKey(state.status === 'signIn', addAccount);
  if (state.status !== 'signIn') return null;
  const message = finishing ? 'Opening your account…'
    : 'Scan with your phone’s camera, or enter this code under Account → Sign in a Device in Squirmy for iOS.';
  return <AuthCard title={`Sign in to ${state.server.name}`} compact={accounts.length > 0 || Boolean(state.notice) || unsaved}
    message={username && !finishing ? `On your phone, sign in as ${username}. ${message}` : message}>
    <Note text={state.notice} error />
    {unsaved && <Note text={unsavedSignIn} error />}
    {code ? <View style={styles.pairCode}>
      <Image source={{ uri: code.qrCode }} style={styles.qr} accessibilityLabel="TV sign-in QR code" accessible cachePolicy="none" />
      <Text style={styles.code}>{code.userCode}</Text>
      <Note text={pairingHost(code.verificationUrl, state.server.url)} />
    </View> : error ? <Note text={error} error /> : <ActivityIndicator color={colors.secondary} />}
    {!finishing && <View style={styles.actions}>
      {error && <Button label="Get a New Code" prominent hasTVPreferredFocus onPress={() => setAttempt(value => value + 1)} />}
      {onPassword && <Button label="Use Password" onPress={onPassword} />}
      <Button label="Change Server" onPress={addAccount} />
    </View>}
    {!finishing && <SavedProfiles />}
  </AuthCard>;
}

export function TvSignInScreen() {
  const { state } = useAccount();
  if (state.status !== 'signIn') return null;
  const { server } = state;
  const key = [server.protocol, server.url, server.external?.userId, server.external?.libraryId].join('|');
  return <ServerSignIn key={key} server={server} />;
}

function ServerSignIn({ server }: { server: Server }) {
  const [username, setUsername] = useState(() => selectedProfile?.url === server.url ? selectedProfile.username : undefined);
  const [usePassword, setUsePassword] = useState(Boolean(username));
  useEffect(() => { selectedProfile = undefined; }, []);
  if (!server.protocol && (!usePassword || server.passwordLogin === false)) {
    return <TvPairingScreen username={username} onPassword={server.passwordLogin === false ? undefined : () => setUsePassword(true)} />;
  }
  return <TvPasswordSignIn initialUsername={username} onPair={name => { setUsername(name); setUsePassword(false); }} />;
}

function TvPasswordSignIn({ onPair, initialUsername }: { onPair: (username: string) => void; initialUsername?: string }) {
  const { state, unsaved, signIn, signInWithCode, addAccount, loginSignal, cancelLogin } = useAccount();
  const [choice, setChoice] = useState<LibraryChoice | null>(null);
  const [apiKey, setApiKey] = useState(false);
  const [quick, setQuick] = useState(0);
  const [link, setLink] = useState(false);
  const protocol = state.status === 'signIn' ? state.server.protocol : undefined;
  const plex = protocol === 'plex';
  // Set once the password was right and the account wants a code from an authenticator app too.
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const serverUrl = state.status === 'signIn' ? state.server.url : '';
  const [remembered] = useState(() => initialUsername ?? lastUsername(serverUrl));
  const [username, setUsername] = useState(remembered);
  const [password, setPassword] = useState('');
  const passwordField = useRef<FieldTarget>(null);
  const codeField = useRef<FieldTarget>(null);
  // The remote keyboard can send a final edit before React disables the field.
  const submitted = useRef<AbortSignal | null>(null);
  const attempt = useMutation({
    mutationFn: async (signal: AbortSignal) => {
      if (signal.aborted) return;
      if (challenge) return signInWithCode(challenge, code);
      if (plex) return signIn('', password.trim());
      if (apiKey) return signIn('', password.trim(), true);
      return signIn(username, password);
    },
    onSuccess: (result, signal) => {
      if (signal.aborted) return result?.choose?.cancel();
      if (result?.choose) {
        setPassword('');
        setChoice(result.choose);
      } else if (result?.twoFactor) setChallenge(result.twoFactor);
      else if (!protocol) rememberUsername(serverUrl, username.trim());
    },
    onError: (error, signal) => {
      if (signal.aborted) return;
      if (error instanceof ApiError && (error.code === 'invalid_credentials' || error.code === 'invalid_challenge')) setPassword('');
      if (error instanceof ApiError && error.code === 'invalid_code') setCode('');
      if (error instanceof ApiError && error.code === 'invalid_challenge') {
        setChallenge(null);
        setCode('');
      }
    },
    onSettled: (_, __, signal) => {
      if (submitted.current === signal) submitted.current = null;
    },
  });
  useEffect(() => {
    if (!(attempt.error instanceof ApiError)) return;
    if (attempt.error.code === 'invalid_code') codeField.current?.requestTVFocus?.();
    if (attempt.error.code === 'invalid_credentials' || attempt.error.code === 'invalid_challenge') passwordField.current?.requestTVFocus?.();
  }, [attempt.error]);
  const back = () => {
    if (protocol && !apiKey) return addAccount();
    cancelLogin();
    submitted.current = null;
    attempt.reset();
    if (challenge) {
      setChallenge(null);
      setCode('');
      setPassword('');
    } else if (apiKey) {
      setPassword('');
      setApiKey(false);
    } else onPair(username.trim());
  };
  useMenuKey(state.status === 'signIn' && !choice && !quick && !link, back);
  if (state.status !== 'signIn') return null;
  const { server, notice } = state;
  if (choice) return <LibraryPicker choice={choice} folders={protocol === 'subsonic'} onBack={() => {
    cancelLogin();
    setChoice(null);
    setQuick(0);
  }} />;
  if (quick) return <QuickConnect key={quick} onBack={() => { cancelLogin(); setQuick(0); }}
    onRetry={() => setQuick(n => n + 1)} onChoice={setChoice} />;
  if (link) return <PlexLink onBack={() => setLink(false)} />;
  const ready = plex || (apiKey ? Boolean(password.trim()) : Boolean(username.trim() && (password || protocol === 'jellyfin' || protocol === 'emby')));
  const error = protocol && attempt.error instanceof ApiError ? attempt.error.message
    : attempt.error ? signInErrorMessage(attempt.error, server.name) : null;
  const warning = isExposedHttp(server.url) ? 'This server doesn’t use HTTPS, so your sign-in details are sent unencrypted.' : null;
  const submit = () => {
    if (submitted.current || attempt.isPending || !(challenge ? code.trim() : ready)) return;
    submitted.current = loginSignal;
    attempt.mutate(loginSignal);
  };
  const edit = (update: (value: string) => void) => (value: string) => {
    if (submitted.current) return;
    if (attempt.error) attempt.reset();
    update(value);
  };
  if (challenge) {
    return <AuthCard title="Enter your code" message={`Open your authenticator app and enter the code it shows for ${server.name}. Lost your phone? Enter a recovery code.`}>
      <Field key="code" ref={codeField} label="Code" value={code} disabled={attempt.isPending}
        onChange={edit(setCode)} kind="oneTimeCode" hasTVPreferredFocus onSubmit={submit} />
      <Note text={error} error />
      <View style={styles.actions}>
        {attempt.isPending
          ? <ActivityIndicator color={colors.secondary} />
          : <Button label="Verify" prominent disabled={!code.trim()} onPress={submit} style={styles.primary} />}
      </View>
      <View style={styles.secondary}>
        <Button label="Back" onPress={back} />
      </View>
      {!attempt.isPending && <SavedProfiles />}
    </AuthCard>;
  }
  // New accounts are made on a phone or in a browser; the TV only signs in.
  const secret = plex ? 'Plex token' : apiKey ? 'API key' : 'Password';
  const hint = plex ? 'Enter a server token, never your Plex password. Leave blank only if this server allows local access without a token.'
    : apiKey ? 'Enter the API key issued by your server.'
    : protocol === 'emby' ? 'Use your local Emby username and password.' : null;
  return <AuthCard title={protocol ? `Sign in to ${protocolNames[protocol]}` : 'Sign in'} compact={Boolean(protocol)}
    message={protocol ? displayAddress(server.url) : notice ?? (unsaved ? unsavedSignIn : `Sign in to listen to ${server.name} at ${displayAddress(server.url)}.`)}>
    {protocol && <Note text={notice ?? (unsaved ? unsavedSignIn : null)} />}
    <Note text={hint} />
    {!plex && !apiKey && <Field label="Username" value={username} disabled={attempt.isPending}
      onChange={edit(setUsername)} kind="username" hasTVPreferredFocus={!remembered} />}
    <Field key={secret} ref={passwordField} label={secret} value={password} disabled={attempt.isPending}
      onChange={edit(setPassword)} secure kind="password"
      hasTVPreferredFocus={plex || apiKey || Boolean(remembered)} onSubmit={submit} />
    <Note text={error ?? warning} error={Boolean(error)} />
    {/* The main action straight under the fields, so moving down from the password reaches it. */}
    <View style={styles.actions}>
      {attempt.isPending
        ? <ActivityIndicator color={colors.secondary} />
        : <Button label="Sign In" prominent disabled={!ready} onPress={submit} style={styles.primary} />}
    </View>
    <View style={styles.secondary}>
      {!protocol && <Button label="Use Phone" onPress={back} />}
      {protocol === 'jellyfin' && <Button label="Use Quick Connect" disabled={attempt.isPending}
        onPress={() => { setPassword(''); attempt.reset(); setQuick(1); }} />}
      {protocol === 'subsonic' && <Button label={apiKey ? 'Use Password' : 'Use an API Key'} disabled={attempt.isPending}
        onPress={() => { setPassword(''); attempt.reset(); setApiKey(!apiKey); }} />}
      {plex && <Button label="Link with Plex" disabled={attempt.isPending}
        onPress={() => { setPassword(''); attempt.reset(); setLink(true); }} />}
      <Button label="Change Server" onPress={addAccount} />
    </View>
    {!attempt.isPending && <SavedProfiles onSelectUsername={protocol ? undefined : name => {
      if (submitted.current) return;
      attempt.reset();
      setUsername(name);
      setPassword('');
      passwordField.current?.requestTVFocus?.();
    }} />}
  </AuthCard>;
}

/**
 * An account an admin has not approved yet, signed in with its password on the TV. The
 * approval opens the app here as on the phone.
 */
export function TvPendingScreen() {
  const { state, signOut } = useAccount();
  useApprovalSocket();
  if (state.status !== 'pending') return null;
  const { server, user } = state;
  return <AuthCard title="Waiting for approval" message={`An admin of ${server.name} needs to approve ${user.username} before you can listen.`}>
    {server.pendingMessage ? <Text style={styles.pendingMessage}>{server.pendingMessage}</Text> : null}
    <View style={styles.secondary}>
      <Button label="Sign Out" hasTVPreferredFocus onPress={signOut} />
    </View>
    <SavedProfiles />
  </AuthCard>;
}

const styles = StyleSheet.create({
  field: { flexDirection: 'row', alignItems: 'center', height: 96, paddingHorizontal: 40, borderRadius: 20, backgroundColor: colors.platter, gap: 24 },
  fieldFocused: { backgroundColor: colors.focused },
  fieldLabel: { ...type.body, fontWeight: '600', width: 260 },
  fieldValue: { ...type.body, flex: 1, textAlign: 'right', color: colors.secondary },
  placeholder: { color: colors.tertiary },
  inkFocused: { color: colors.onFocused },
  hiddenInput: { position: 'absolute', width: 1, height: 1, opacity: 0 },
  actions: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 28, marginTop: 30 },
  primary: { minWidth: 420 },
  serverStrip: { overflow: 'visible', marginHorizontal: -32 },
  localServers: { flexGrow: 1, justifyContent: 'center', gap: 44, paddingVertical: 20, paddingHorizontal: 32 },
  pairCode: { alignItems: 'center', gap: 12 },
  qr: { width: 252, height: 252, backgroundColor: '#fff', borderRadius: 12 },
  code: { ...type.title2, fontVariant: ['tabular-nums'], letterSpacing: 5 },
  secondary: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 28 },
  profileTitle: { ...type.caption, color: colors.secondary, textAlign: 'center' },
  profiles: { gap: 16, marginTop: 12 },
  profile: { maxWidth: '100%' },
  placeholderFocused: { color: colors.onFocusedTertiary },
  pendingMessage: { ...type.body, textAlign: 'center' },
});
