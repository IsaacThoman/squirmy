import { getPasskey } from '../../modules/passkeys';
import AppIntents from '../../modules/app-intents';
import NativeAudio from '../../modules/audio-engine';
import {
  ApiError, createExternalClient, createUnvalidatedApiClient, externalUser, loginExternal, registerExternalArtwork, startJellyfinConnect,
  type ApiClient, type ExternalAccount, type ExternalAuth, type ExternalBackend, type ExternalLibrary, type PlexServerChoice,
} from '@squirmy/client-core';
import type { DeleteAccountRequest, User } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { focusManager, QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type PropsWithChildren,
} from 'react';
import Constants from 'expo-constants';
import { AppState, Keyboard, Platform } from 'react-native';
import { removeAccountItems } from '../data/accountStorage';
import { getCarPlayState, subscribeCarPlay } from '../carplay/state';
import { clearHandoffs } from '../data/handoff';
import { clearPrefetchQueue } from '../data/prefetchQueue';
import { clearPendingPlays, installPlayedOrdering } from '../data/played';
import {
  cacheMaxAgeMs, detailMemoryMs, removeCache, restoreCache, restorePages, saveCache, stopRestoring, type CacheSaver,
} from '../data/cache';
import { HttpReach } from '../data/reachability';
import { removeAccountDownloads } from '../downloads/database';
import { downloadFiles } from '../downloads/files';
import { removeLibrary } from '../library-store/database';
import { removeStreamingCache } from '../streamingCache/database';
import { announce } from '../inlineFeedback';
import { accountKey, type AccountChoice, type AccountStore } from './accounts';
import { hasSession, reduceAuth, ssoRedirectResult, type AuthEvent, type AuthState } from './auth';
import { clientName, externalServer, fetchWithTimeout, serverFrom, type Server } from './server';
import { clientDevice, createAccountStore, externalStorage, forgetExternalStorage, keychain, randomUUID, rememberUsername } from './storage';
import { deviceNoun } from '../thisDevice';

export type Api = ApiClient & { external?: ExternalBackend };
export type LibraryChoice = { libraries: ExternalLibrary[]; select: (id?: string) => Promise<void>; cancel: () => void };

const requestTimeoutMs = 15_000;
/** Leave time for CarPlay to fall back to local audio before the selection expires. */
const carPlayReadTimeoutMs = 4000;
/** Said on the account sheet (and sign-in) while the keychain refuses to keep the session. */
export const unsavedSignIn = `This ${deviceNoun()} couldn’t save your sign-in. You’ll need to sign in again next time.`;

// Both the phone app and an active CarPlay scene count as focused so interval refetches keep running while driving.
focusManager.setEventListener(setFocused => {
  const sync = () => setFocused(AppState.currentState === 'active' || getCarPlayState().active);
  sync();
  const subscription = AppState.addEventListener('change', sync);
  const stopCarPlay = subscribeCarPlay(sync);
  return () => {
    subscription.remove();
    stopCarPlay();
  };
});

export function createQueryClient() {
  // No refetch on returning to the app: the realtime socket says what changed, and when it
  // was dropped meanwhile, its reconnect refreshes what is on screen.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: 1, staleTime: 30_000, gcTime: cacheMaxAgeMs, refetchOnWindowFocus: false } },
  });
  // Pages of one item pile up as the user browses; they are kept for a shorter time than the lists.
  for (const root of ['album', 'artist', 'track', 'playlists']) queryClient.setQueryDefaults([root], { gcTime: detailMemoryMs });
  queryClient.setQueryDefaults(['playlists', 'list'], { gcTime: cacheMaxAgeMs });
  queryClient.setQueryDefaults(['home', 'mix'], { gcTime: detailMemoryMs });
  queryClient.setQueryDefaults(['home', 'similar'], { gcTime: detailMemoryMs });
  installPlayedOrdering(queryClient);
  return queryClient;
}

/** Keep the ordinary deadline for edits and play reports, even on servers that use GET for them. */
function externalRead(kind: ExternalAccount['kind'], method: string, url: string): boolean {
  const path = url.split('?', 1)[0]!;
  // OpenSubsonic can send every call as a form POST, including ping and library pages.
  if (kind === 'subsonic') return /\/(?:get\w+|search\d*|ping|tokenInfo)\.view$/.test(path);
  if (kind === 'plex') return method === 'GET' && !/\/:\/(?:scrobble|timeline)$/.test(path);
  // Emby and Jellyfin post a device profile to negotiate playback.
  return method === 'GET' || path.endsWith('/PlaybackInfo');
}

function apiFor(serverUrl: string, token: string | null, timeoutMs: number, onUnauthorized?: () => void, reach?: HttpReach, external?: ExternalAccount): Api {
  const fetch = fetchWithTimeout(timeoutMs);
  if (external && token) {
    const key = accountKey(serverUrl, externalUser(serverUrl, external).id);
    // External accounts have no heartbeat. A stalled read can be the only sign of a
    // dead zone. Pick the deadline per request as the same client outlives the drive.
    const carFetch = fetchWithTimeout(Math.min(timeoutMs, carPlayReadTimeoutMs));
    return createExternalClient({
      baseUrl: serverUrl, account: external, token, randomUUID, storage: externalStorage(key), onUnauthorized,
      fetch: reach ? reach.watch((url, init) => {
        const request = getCarPlayState().connected && externalRead(external.kind, init.method, url) ? carFetch : fetch;
        return request(url, init);
      }) : fetch,
    });
  }
  const options = {
    baseUrl: serverUrl,
    getToken: () => token,
    client: clientName,
    fetch: reach ? reach.watch(fetch) : fetch,
    onUnauthorized,
  };
  if (__DEV__) {
    const { createApiClient } = require('@squirmy/client-core') as typeof import('@squirmy/client-core');
    return createApiClient({ ...options, validate: true });
  }
  return createUnvalidatedApiClient(options);
}

function twoFactorChallenge(details: unknown): string | undefined {
  if (!details || typeof details !== 'object') return undefined;
  const { challenge, expiresAt } = details as { challenge?: unknown; expiresAt?: unknown };
  if (typeof challenge !== 'string' || typeof expiresAt !== 'string' || Number.isNaN(Date.parse(expiresAt))) return undefined;
  return challenge;
}

// External profiles write their settings to local storage immediately. The last saved
// library can predate that write and still count as fresh on a quick relaunch.
function discardCachedExternalSettings(queryClient: QueryClient, server: Server) {
  if (server.external) queryClient.removeQueries({ queryKey: queryKeys.settings(), exact: true });
}

/**
 * Reads the stored session and the saved lists, so the first screen shows them at once.
 * The server is not asked here: the `me` query confirms the session in the background, and
 * a 401 from it sends the app to sign-in. An unreachable server leaves the app open
 * offline instead of holding the splash screen until a request times out.
 */
async function restore(queryClient: QueryClient, store: AccountStore): Promise<AuthEvent> {
  // Overlap Keychain token lookup with the async SQLite read of the persisted list cache.
  let cacheKey: string | null = null;
  let cachePromise: Promise<void> | null = null;
  const stored = await store.load({
    notify: false,
    onCurrent: key => {
      cacheKey = key;
      cachePromise = restoreCache(queryClient, key);
    },
  });
  const key = stored.token ? accountKey(stored.server.url, stored.user.id) : null;
  if (cachePromise) {
    // A missing token opens sign-in, where another saved profile can be chosen. Finish
    // the speculative read before clearing its lists so they cannot arrive after a switch.
    await cachePromise;
    if (cacheKey !== key) queryClient.clear();
  }
  if (key && key !== cacheKey) await restoreCache(queryClient, key);
  if (stored.token) discardCachedExternalSettings(queryClient, stored.server);
  return { type: 'restored', ...stored };
}

type AccountContextValue = {
  state: AuthState;
  /** Talks to the chosen server, with the session's token once signed in. */
  api: Api | null;
  /** What came of the requests `api` sent, so an answered request counts as the server being there. */
  reach: HttpReach;
  /** The keychain refused to keep the session: the next launch will need a sign-in. */
  unsaved: boolean;
  /** The accounts signed in to on this device, the one in use first. */
  accounts: AccountChoice[];
  connect: (server: Server) => void;
  /** Aborted as soon as this sign-in is abandoned, even if the next one uses the same server. */
  loginSignal: AbortSignal;
  cancelLogin: () => void;
  activate: (server: Server, token: string, user: User) => Promise<void>;
  /**
   * Resolves with `twoFactor` (the challenge) when the password was right but the account also
   * wants a code from an authenticator app: `signInWithCode` finishes then.
   */
  acceptTvSession: (response: import('@squirmy/contracts').AuthResponse, pairing?: AbortSignal) => Promise<void>;
  signIn: (username: string, password: string, apiKey?: boolean) => Promise<{ twoFactor?: string; choose?: LibraryChoice } | void>;
  linkPlex: (choice: PlexServerChoice, signal: AbortSignal) => Promise<{ choose: LibraryChoice } | void>;
  quickConnect: () => Promise<{ code: string; poll: (signal: AbortSignal) => Promise<{ choose?: LibraryChoice } | null> }>;
  signInWithCode: (challenge: string, code: string) => Promise<void>;
  /**
   * Signs in at the server's single sign-on provider in the system's sign-in sheet. Resolves
   * quietly when the person closes it; rejects with the provider's error code as `SsoError`.
   */
  signInWithSso: () => Promise<void>;
  signInWithPasskey: () => Promise<boolean>;
  /** A new account: signed in at once, waiting for an admin first when the server says so. */
  signUp: (username: string, password: string) => Promise<void>;
  /**
   * Signs out of the account in use: its token goes and the server is told. What it keeps on
   * the device (downloads, the streaming cache, the saved library) stays for its next sign-in.
   */
  signOut: () => void;
  /**
   * Deletes the account in use on the server, then forgets it here: its token, its saved
   * library and queued hearts. `stopTransfers` runs once the server has deleted it, before
   * its downloads and streaming cache are removed.
   */
  deleteAccount: (request: DeleteAccountRequest, stopTransfers?: () => void) => Promise<void>;
  /** Goes to Connect, to sign in to another server or as someone else. The account in use stays signed in. */
  addAccount: () => void;
  /** While adding an account, goes back to the one that was in use; null when there is none to go back to. */
  cancelAdd: (() => void) | null;
  /** Opens a saved account: at once while it is signed in, otherwise at its sign-in. */
  switchTo: (key: string) => Promise<void>;
  /**
   * Forgets a saved account other than the one in use: its token, its saved library and
   * queued hearts. `useAccountStorage().removeAccount` also removes its files.
   */
  forget: (key: string) => void;
};

const AccountContext = createContext<AccountContextValue | null>(null);

export function AccountProvider({ children }: PropsWithChildren) {
  const queryClient = useQueryClient();
  const [store] = useState(createAccountStore);
  const accounts = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [state, dispatch] = useReducer(reduceAuth, { status: 'restoring' });
  const server = state.status === 'signIn' || hasSession(state) ? state.server : null;
  const serverUrl = server?.url ?? null;
  const reach = useMemo(() => {
    void serverUrl;
    return new HttpReach();
  }, [serverUrl]);
  const token = hasSession(state) ? state.token : null;

  // Start reading Keychain + persisted lists immediately on first render rather than waiting for post-commit useEffect.
  const [restorePromise] = useState(() => restore(queryClient, store));
  useEffect(() => {
    let active = true;
    void restorePromise.then(event => { if (active) dispatch(event); });
    return () => { active = false; };
  }, [restorePromise]);

  // A keychain that refuses keeps the session for this launch only. The account sheet says so
  // (and sign-in, if it happens there); VoiceOver hears it once, when it happens.
  const [unsaved, setUnsaved] = useState(keychain.refused);
  const told = useRef(false);
  useEffect(() => keychain.onRefused(() => setUnsaved(true)), []);
  useEffect(() => {
    if (!unsaved || (!hasSession(state) && state.status !== 'signIn') || told.current) return;
    told.current = true;
    announce(unsavedSignIn);
  }, [state.status, unsaved]);

  // The account in use, waiting for approval or not; only an approved one keeps a library.
  const current = hasSession(state) ? accountKey(state.server.url, state.user.id) : null;
  const currentRef = useRef(current);
  currentRef.current = current;
  /** The account Add Account left, until another is open. */
  const [addingFrom, setAddingFrom] = useState<string | null>(null);
  useEffect(() => {
    if (current) setAddingFrom(null);
  }, [current]);
  const returnTo = addingFrom && !current && accounts.some(account => account.key === addingFrom) ? addingFrom : null;
  const buster = state.status === 'signedIn' ? current : null;
  // Switching and restoring can batch into one render with the same account key.
  const [cacheEpoch, setCacheEpoch] = useState(0);
  const saver = useRef<CacheSaver | null>(null);
  /** A switch under way: a second tap meanwhile would read two accounts' libraries into one cache. */
  const switching = useRef(false);
  useEffect(() => {
    if (!buster) return;
    const next = saveCache(queryClient, buster);
    saver.current = next;
    return () => {
      next.stop();
      if (saver.current === next) saver.current = null;
    };
  }, [buster, cacheEpoch, queryClient]);
  // The saved album, artist, playlist and track pages are read once the first screen is up,
  // so they never hold the splash screen. Once each time an account opens.
  const pagesRead = useRef<string | null>(null);
  useEffect(() => {
    if (!buster || pagesRead.current === buster) return;
    pagesRead.current = buster;
    void restorePages(queryClient, buster);
  }, [buster, cacheEpoch, queryClient]);

  useEffect(() => store.follow(state), [state, store]);

  // What is unsaved of the account's library is written under its key before the queries are
  // cleared, so they never mix with the next account's.
  const release = useCallback(() => {
    saver.current?.flush();
    saver.current?.stop();
    saver.current = null;
    stopRestoring();
    clearHandoffs();
    clearPrefetchQueue();
    clearPendingPlays(queryClient);
    queryClient.clear();
    pagesRead.current = null;
    setCacheEpoch(epoch => epoch + 1);
    void AppIntents?.clearMusicMemory?.().catch(() => undefined);
  }, [queryClient]);

  // Keyed on the URL, not the server object: a rename or update must not replace the client,
  // since playback and downloads are built on it.
  const external = server?.external;
  const waitingForExternal = Boolean(server?.protocol && !token);
  const api = useMemo(() => serverUrl === null || waitingForExternal ? null : apiFor(serverUrl, token, requestTimeoutMs, token ? () => {
    // The server no longer takes this token: it is dropped, and the account waits for its sign-in.
    const key = currentRef.current;
    // Two libraries can share a Subsonic password. A late response belongs to its original account.
    if (!key || key !== current || store.token(key) !== token) return;
    store.signOut(key);
    release();
    dispatch({ type: 'unauthorized', token });
  } : undefined, reach, external), [current, external, reach, release, serverUrl, store, token, waitingForExternal]);

  // Register external artwork synchronously before children render so cached pages resolve covers
  // immediately without unmounting the app tree (which would drop cold-start Siri/CarPlay intents).
  const externalArt = useRef<{ api: Api; serverUrl: string; release: () => void } | null>(null);
  const syncExternalArtwork = () => {
    if (api?.external && serverUrl) {
      if (externalArt.current?.api !== api || externalArt.current?.serverUrl !== serverUrl) {
        externalArt.current?.release();
        externalArt.current = { api, serverUrl, release: registerExternalArtwork(serverUrl, api.external) };
      }
    } else if (externalArt.current) {
      externalArt.current.release();
      externalArt.current = null;
    }
  };
  syncExternalArtwork();
  useEffect(() => {
    syncExternalArtwork();
    return () => {
      externalArt.current?.release();
      externalArt.current = null;
    };
  }, [api, serverUrl]);

  // Keeps the user fresh and notices a revoked session (a 401 signs out through `onUnauthorized`).
  const me = useQuery({
    queryKey: ['me', server?.url, external ? current : token],
    queryFn: () => api!.auth.me(),
    enabled: Boolean(token && api),
    refetchInterval: 5 * 60_000,
  });
  useEffect(() => {
    if (me.data) dispatch({ type: 'userLoaded', user: me.data });
  }, [me.data]);

  // The server may have been updated or renamed since it was saved; what it says now is shown.
  // Under the shared key, so the server can refresh it when an admin changes what it reports.
  const status = useQuery({
    queryKey: [...queryKeys.setupStatus(), server?.url],
    queryFn: () => api!.auth.setupStatus(),
    enabled: Boolean(api && !server?.protocol),
  });
  useEffect(() => {
    if (status.data && server && !server.protocol) dispatch({ type: 'serverLoaded', server: serverFrom(server.url, status.data) });
  }, [server, status.data]);

  const login = useLoginLifetime();
  const value = useMemo<AccountContextValue>(() => {
    // Whatever is cached may belong to whoever signed in before; the account's own saved library comes back.
    const open = async (user: { id: string }, url = server?.url, cancelled?: () => boolean) => {
      if (Platform.OS === 'android') Keyboard.dismiss();
      stopRestoring();
      clearHandoffs();
      clearPrefetchQueue();
      clearPendingPlays(queryClient);
      queryClient.clear();
      pagesRead.current = null;
      if (url) await restoreCache(queryClient, accountKey(url, user.id), cancelled);
    };
    const activate = async (target: Server, next: string | null, user: User) => {
      if (switching.current || current !== currentRef.current) return;
      login.cancel();
      switching.current = true;
      try {
        const targetKey = accountKey(target.url, user.id);
        if (current) {
          release();
          // A direct switch skips the signed-out screen that normally clears SiriKit donations.
          if (targetKey !== current) void AppIntents?.clearMediaSuggestions?.().catch(() => undefined);
        } else void AppIntents?.clearMusicMemory?.().catch(() => undefined);
        // Close the player and queries before reading a different library into this cache.
        dispatch({ type: 'switching' });
        if (next) {
          await restoreCache(queryClient, targetKey);
          discardCachedExternalSettings(queryClient, target);
        } else rememberUsername(target.url, user.username);
        dispatch({ type: 'restored', server: target, token: next, user: next ? user : null });
      } finally {
        switching.current = false;
      }
    };
    const switchTo = async (key: string) => {
      const account = store.account(key);
      if (account && key !== current) await activate(account.server, store.token(key), account.user);
    };
    return {
      state,
      api,
      reach,
      unsaved,
      accounts,
      connect: next => dispatch({ type: 'connected', server: next }),
      acceptTvSession: async (response, pairing) => {
        // Menu can change servers while the approved account's saved lists are loading.
        const abandoned = () => login.signal.aborted || Boolean(pairing?.aborted);
        if (!server || state.status !== 'signIn' || switching.current || abandoned()) return;
        await open(response.user, server.url, abandoned);
        if (abandoned()) return;
        rememberUsername(server.url, response.user.username);
        dispatch({ type: 'signedIn', token: response.token, user: response.user });
      },
      ...loginActions(server, api, login.signal, async (target, next, user, cancelled) => {
        const abandoned = () => login.signal.aborted || Boolean(cancelled?.());
        if (abandoned() || switching.current) return;
        await open(user, target.url, abandoned);
        if (abandoned()) return;
        discardCachedExternalSettings(queryClient, target);
        if (state.status === 'connect') dispatch({ type: 'connected', server: target });
        dispatch({ type: 'signedIn', token: next, user, server: target });
      }),
      activate,
      loginSignal: login.signal,
      cancelLogin: login.cancel,
      signOut: () => {
        // Best effort: the server may be unreachable, and the token is dropped here either way.
        if (token) void api?.auth.logout().catch(() => undefined);
        if (current) store.signOut(current);
        release();
        dispatch({ type: 'signedOut' });
      },
      deleteAccount: async (request, stopTransfers) => {
        if (!api || !current) return;
        await api.auth.deleteAccount(request);
        stopTransfers?.();
        // A pending account has no live cache, and signing out can beat the index read. Remove
        // by account after any final writes, preserving covers still used by other accounts.
        if (!Platform.isTV) void removeAccountDownloads(current, downloadFiles().remove);
        void removeStreamingCache(current);
        const active = current === currentRef.current;
        if (active) release();
        store.remove(current);
        removeCache(current);
        NativeAudio?.clearCache?.(`${current}:`);
        removeLibrary(current);
        removeAccountItems(current);
        if (active) dispatch({ type: 'deleted' });
      },
      addAccount: () => {
        login.cancel();
        if (current) {
          setAddingFrom(current);
          release();
        }
        dispatch({ type: 'switchServer' });
      },
      cancelAdd: returnTo ? () => void switchTo(returnTo) : null,
      switchTo,
      forget: key => {
        const account = store.account(key);
        if (!account || key === current) return;
        const saved = store.token(key);
        if (saved) void apiFor(account.server.url, saved, requestTimeoutMs, undefined, undefined, account.server.external).auth.logout().catch(() => undefined);
        if (account.server.external) forgetExternalStorage(key);
        store.remove(key);
        removeCache(key);
        NativeAudio?.clearCache?.(`${key}:`);
        removeLibrary(key);
        removeAccountItems(key);
        void AppIntents?.clearMusicMemory?.().catch(() => undefined);
      },
    };
  }, [accounts, api, current, login, queryClient, reach, release, returnTo, server, setAddingFrom, state, store, token, unsaved]);

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}

// Back or sheet dismissal can win a race with an in-flight login. Each request closes
// over its original lifetime, so another attempt cannot revive an abandoned one.
function useLoginLifetime() {
  const [request, setRequest] = useState(() => new AbortController());
  useLayoutEffect(() => () => request.abort(), [request]);
  return useMemo(() => ({
    signal: request.signal,
    cancel: () => {
      request.abort();
      setRequest(new AbortController());
    },
  }), [request]);
}

type Complete = (server: Server, token: string, user: User, cancelled?: () => boolean) => Promise<void>;

/** Sign-in can target a new server without replacing the account playing beneath the sheet. */
function loginActions(server: Server | null, api: Api | null, loginSignal: AbortSignal, complete: Complete): Pick<AccountContextValue,
  'linkPlex' | 'quickConnect' | 'signIn' | 'signInWithPasskey' | 'signInWithSso' | 'signInWithCode' | 'signUp'> {
  // A second Jellyfin or Emby login on the same DeviceId revokes the first library's token.
  const mediaDeviceId = () => server?.external?.deviceId ?? randomUUID();
  const finishExternal = async (auth: ExternalAuth, signal?: AbortSignal, target = server) => {
    if (!target?.protocol) return;
    let cancelled = false;
    let opening = false;
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      if (auth.account.kind === 'jellyfin' || auth.account.kind === 'emby') {
        void apiFor(target.url, auth.token, requestTimeoutMs, undefined, undefined, auth.account).auth.logout().catch(() => undefined);
      }
    };
    if (loginSignal.aborted || signal?.aborted) return cancel();
    const libraries = auth.account.libraries ?? [];
    const select = async (libraryId?: string, check?: AbortSignal) => {
      if (opening || cancelled) return;
      opening = true;
      const library = libraries.find(item => item.id === libraryId);
      const external = { ...auth.account, libraryId: library?.id };
      const user = externalUser(target.url, external);
      const name = external.serverName;
      rememberUsername(target.url, user.username);
      await complete({ ...target, name, version: external.version, external }, auth.token, user, () => cancelled || Boolean(check?.aborted));
      if (check?.aborted) cancel();
    };
    const saved = target.external?.userId === auth.account.userId ? target.external.libraryId : undefined;
    if (libraries.length > 1 && !libraries.some(item => item.id === saved)) return { choose: { libraries, select, cancel } };
    return select(libraries.find(item => item.id === saved)?.id ?? auth.account.libraryId ?? libraries[0]?.id, signal);
  };
  return {
    linkPlex: async (choice, signal) => {
      const target = externalServer(choice.url, 'plex');
      const request = fetchWithTimeout(requestTimeoutMs);
      const auth = await choice.login((url, init) => request(url, { ...init, signal }));
      return finishExternal(auth, signal, target);
    },
    quickConnect: async () => {
      if (server?.protocol !== 'jellyfin') throw new Error('Choose a Jellyfin server first.');
      const session = await startJellyfinConnect({
        baseUrl: server.url, deviceId: mediaDeviceId(),
        fetch: fetchWithTimeout(requestTimeoutMs), randomUUID,
      });
      return {
        code: session.code,
        poll: async signal => {
          const auth = await session.poll();
          if (!auth) return null;
          return (await finishExternal(auth, signal)) ?? {};
        },
      };
    },
    signIn: async (username, password, apiKey = false) => {
      if (server?.protocol) {
        const deviceId = server.protocol === 'jellyfin' || server.protocol === 'emby' ? mediaDeviceId() : (await clientDevice()).id;
        const auth = await loginExternal(server.protocol, {
          baseUrl: server.url, username: username.trim(), password, apiKey, deviceId,
          fetch: fetchWithTimeout(requestTimeoutMs), randomUUID,
        });
        return finishExternal(auth);
      }
      let response;
      try {
        response = await api!.auth.login({ username: username.trim(), password, device: await clientDevice() });
      } catch (error) {
        const challenge = error instanceof ApiError && error.code === 'two_factor_required' ? twoFactorChallenge(error.details) : undefined;
        if (challenge) return { twoFactor: challenge };
        throw error;
      }
      await complete(server!, response.token, response.user);
    },
    signInWithPasskey: async () => {
      if (!api || !server) return false;
      const { challenge, options } = await api.auth.passkeyLoginOptions();
      const credential = await getPasskey(server.url, options);
      if (!credential) return false;
      const response = await api.auth.loginWithPasskey({ challenge, response: credential, device: await clientDevice() });
      rememberUsername(server.url, response.user.username);
      await complete(server!, response.token, response.user);
      return true;
    },
    signInWithSso: async () => {
      const redirect = `${appScheme()}://auth/sso`;
      const start = `${server!.url}/api/v1/auth/sso/start?client=native&redirect=${encodeURIComponent(redirect)}`;
      const WebBrowser = await import('expo-web-browser');
      // ASWebAuthenticationSession: the redirect comes back to this call only, not to any app
      // that claims the scheme, and the one-time code works once, for two minutes.
      const result = await WebBrowser.openAuthSessionAsync(start, redirect);
      if (result.type !== 'success') return;
      const answer = ssoRedirectResult(result.url);
      if (!answer) return;
      if ('error' in answer) throw new SsoError(answer.error);
      const response = await api!.auth.ssoExchange({ code: answer.code, device: await clientDevice() });
      await complete(server!, response.token, response.user);
    },
    signInWithCode: async (challenge, code) => {
      const response = await api!.auth.loginTwoFactor({ challenge, code, device: await clientDevice() });
      await complete(server!, response.token, response.user);
    },
    signUp: async (username, password) => {
      const response = await api!.auth.signup({ username: username.trim(), password, device: await clientDevice() });
      await complete(server!, response.token, response.user);
    },
  };
}

/** A dismissible sign-in draft. Only a successful login switches the library and player. */
export function AddAccountProvider({ children, close }: PropsWithChildren<{ close: () => void }>) {
  const account = useAccount();
  const [state, dispatch] = useReducer(reduceAuth, { status: 'connect', previous: hasSession(account.state) ? account.state.server : null });
  const server = state.status === 'signIn' ? state.server : null;
  const login = useLoginLifetime();
  const draft = useMemo<AccountContextValue>(() => {
    const api = server && !server.protocol ? apiFor(server.url, null, requestTimeoutMs) : null;
    return {
      ...account, state, api, accounts: [],
      connect: target => dispatch({ type: 'connected', server: target }),
      addAccount: () => { login.cancel(); dispatch({ type: 'switchServer' }); },
      loginSignal: login.signal,
      cancelLogin: login.cancel,
      cancelAdd: () => { login.cancel(); close(); },
      ...loginActions(server, api, login.signal, async (target, token, user, cancelled) => {
        if (!login.signal.aborted && !cancelled?.()) await account.activate(target, token, user);
      }),
    };
  }, [account, close, login, server, state]);
  return <AccountContext.Provider value={draft}>{children}</AccountContext.Provider>;
}

/** The provider's error code from a single sign-on that came back without signing in. */
export class SsoError extends Error {
  override readonly name = 'SsoError';
  constructor(readonly code: string) {
    super(code);
  }
}

/** The URL scheme this build answers to: `squirmy`, or `squirmy-dev` for development builds. */
function appScheme(): string {
  const scheme = Constants.expoConfig?.scheme;
  return (Array.isArray(scheme) ? scheme[0] : scheme) ?? 'squirmy';
}

export function useAccount() {
  const account = useContext(AccountContext);
  if (!account) throw new Error('useAccount must be used inside AccountProvider');
  return account;
}

/** The API client while signed in, otherwise null (so queries stay disabled while signing out). */
export function useSignedInApi(): Api | null {
  const { state, api } = useAccount();
  return state.status === 'signedIn' ? api : null;
}

/** Whether the signed-in server has the wantlist on. While it is off nothing in the app mentions it. */
export function useWantlistEnabled(): boolean {
  const { state } = useAccount();
  return state.status === 'signedIn' && state.server.wantlistEnabled;
}

/** Whether the signed-in server lets members make public share links. Off, Share sends the name only. */
export function useSharingEnabled(): boolean {
  const { state } = useAccount();
  return state.status === 'signedIn' && state.server.sharingEnabled;
}

/** The server's root URL, or an empty string before one is chosen. */
export function useServerUrl(): string {
  const { state } = useAccount();
  return state.status === 'signIn' || hasSession(state) ? state.server.url : '';
}

/** The signed-in server and user as one key, for what the app keeps per account; null while signed out. */
export function useAccountKey(): string | null {
  const { state } = useAccount();
  return state.status === 'signedIn' ? accountKey(state.server.url, state.user.id) : null;
}
