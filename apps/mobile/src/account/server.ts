import { ApiError, createUnvalidatedApiClient, type ExternalAccount, type ExternalKind, type FetchLike } from '@squirmy/client-core';
import type { NewAccounts, SetupStatus } from '@squirmy/contracts';
import { displayAddress, parseServerAddress } from './address';

/**
 * `newAccounts` says whether sign-in offers sign-up, and whether an admin approves new accounts
 * first; `pendingMessage` is what a waiting account is told. `wantlistEnabled` is whether the
 * server's admin turned the wantlist on; while it is off the app never shows it.
 */
export type Server = {
  /** Chosen at Connect. Only a successful sign-in fills in the remote account. */
  protocol?: ExternalKind;
  external?: ExternalAccount;
  url: string; name: string; version: string; newAccounts: NewAccounts; pendingMessage: string; wantlistEnabled: boolean;
  /** The server's single sign-on provider, for "Sign in with …". */
  ssoName?: string;
  passkeysAvailable?: boolean;
  /** Present when the server turned password sign-in off. */
  passwordLogin?: false;
  /** Whether members can make public share links. */
  sharingEnabled: boolean;
};

export type ConnectProblem = 'invalid' | 'unreachable' | 'notSquirmy' | 'serverError' | 'needsSetup' | 'cancelled';

export class ConnectError extends Error {
  override readonly name = 'ConnectError';
  /** `url` and `version` are the server that needs setup, for `needsSetup`. */
  constructor(readonly problem: ConnectProblem, message: string, readonly url?: string, readonly version?: string) {
    super(message);
  }
}

/** The server at `url` as its setup status describes it. */
export function serverFrom(url: string, status: SetupStatus): Server {
  return {
    url, name: status.serverName, version: status.version, newAccounts: status.newAccounts, pendingMessage: status.pendingMessage,
    wantlistEnabled: status.wantlistEnabled,
    sharingEnabled: status.sharingEnabled,
    ...(status.passkeysAvailable === true && { passkeysAvailable: true }),
    ...(typeof status.ssoName === 'string' && { ssoName: status.ssoName }),
    ...(status.passwordLoginEnabled === false && { passwordLogin: false as const }),
  };
}

/** Sent as `X-Squirmy-Client` by every request from the app. */
export const clientName = 'squirmy-mobile';

/** Waits this long for a server to answer. Every address is tried at once, so this is the whole wait. */
const connectTimeoutMs = 5000;
/** Once a less preferred address (http) answers, how much longer a preferred one (https) gets. */
const preferredGraceMs = 1500;

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new Error('Aborted');
}

/** Rejects with `signal`'s abort error if `signal` aborts before `promise` settles. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => undefined);
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/** `fetch` that gives up after `timeoutMs` or when the caller's signal aborts, including while reading the response body. */
export function fetchWithTimeout(timeoutMs: number, base: typeof fetch = fetch): FetchLike {
  return async (url, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const outer = init.signal as AbortSignal | undefined;
    const abort = () => controller.abort();
    if (outer?.aborted) controller.abort();
    else outer?.addEventListener?.('abort', abort);
    try {
      if (controller.signal.aborted) throw abortError(controller.signal);
      const response = await raceAbort(base(url, { ...init, signal: controller.signal }), controller.signal);
      if (controller.signal.aborted) throw abortError(controller.signal);
      const body = await raceAbort(response.text(), controller.signal);
      const { ok, status, statusText, url: responseUrl } = response;
      return { ok, status, statusText, url: responseUrl, text: () => Promise.resolve(body) };
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener?.('abort', abort);
    }
  };
}

/**
 * Runs every attempt at once and settles on the most preferred decisive result (earliest
 * index). The first attempt wins as soon as it is decisive; a later one wins when every
 * attempt before it has failed, or `graceMs` after it arrived while they still run.
 * Resolves to undefined when nothing was decisive, once everything has finished.
 */
export function preferredResult<T>(attempts: readonly Promise<T>[], decisive: (result: T) => boolean, graceMs: number): Promise<T | undefined> {
  return new Promise(resolve => {
    const results: { value: T }[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const finish = (value: T | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const settle = (graceOver: boolean) => {
      for (let index = 0; index < attempts.length; index++) {
        const result = results[index];
        if (!result) {
          if (graceOver) continue;
          if (results.some((later, at) => at > index && later && decisive(later.value))) timer ??= setTimeout(() => settle(true), graceMs);
          return;
        }
        if (decisive(result.value)) return finish(result.value);
      }
      if (attempts.every((_, index) => results[index])) finish(undefined);
    };
    attempts.forEach((attempt, index) => void attempt.then(value => {
      results[index] = { value };
      settle(false);
    }));
    if (!attempts.length) finish(undefined);
  });
}

const statusPath = /\/api\/v1\/setup\/status$/;

/**
 * The server root a probe really reached. A server that redirects (http to https, or to
 * another host) is kept at the address it redirected to, so the password is never sent to
 * the first one and every later request skips the hop.
 */
export function reachedRoot(requested: string, responseUrl: string | undefined): string {
  if (!responseUrl || !/^https?:\/\//i.test(responseUrl)) return requested;
  const path = responseUrl.replace(/[?#].*$/, '');
  return statusPath.test(path) ? path.replace(statusPath, '') : requested;
}

type Probe = { server: Server } | { error: ConnectError };

function isSetupStatus(value: unknown): value is SetupStatus {
  if (!value || typeof value !== 'object') return false;
  const status = value as Record<string, unknown>;
  return typeof status.needsSetup === 'boolean'
    && typeof status.version === 'string'
    && typeof status.serverName === 'string'
    && (status.newAccounts === 'approval' || status.newAccounts === 'open' || status.newAccounts === 'off')
    && typeof status.pendingMessage === 'string'
    && typeof status.wantlistEnabled === 'boolean'
    && typeof status.sharingEnabled === 'boolean'
    && typeof status.passkeysAvailable === 'boolean'
    && (status.ssoName === null || typeof status.ssoName === 'string')
    && typeof status.passwordLoginEnabled === 'boolean';
}

async function probe(url: string, fetchImpl: FetchLike, signal: AbortSignal): Promise<Probe> {
  let responseUrl: string | undefined;
  // The platform's response carries the address it finally came from; the client does not pass it on.
  const tracked: FetchLike = async (requestUrl, init) => {
    const response = await fetchImpl(requestUrl, { ...init, signal });
    responseUrl = (response as { url?: string }).url;
    return response;
  };
  try {
    // The probe uses the response shape to decide whether this address runs Squirmy.
    const status = await createUnvalidatedApiClient({ baseUrl: url, fetch: tracked, client: clientName }).auth.setupStatus();
    if (!isSetupStatus(status)) throw new Error('Invalid setup status');
    const root = reachedRoot(url, responseUrl);
    if (status.needsSetup) {
      return { error: new ConnectError('needsSetup', `${status.serverName} isn’t set up yet. Create the first account in a browser, then come back.`, root, status.version) };
    }
    return { server: serverFrom(root, status) };
  } catch (error) {
    return { error: describe(error, url) };
  }
}

/**
 * Finds the Squirmy server behind what the person typed by asking every candidate root
 * for `GET /setup/status` at once; https wins when both answer. Throws `ConnectError`
 * (`cancelled` once `signal` aborts); when every candidate fails, the most telling
 * failure wins (a server that answered beats one that did not).
 */
export async function findServer(input: string, fetchImpl: FetchLike = fetchWithTimeout(connectTimeoutMs), signal?: AbortSignal): Promise<Server> {
  const parsed = parseServerAddress(input);
  if (!parsed.ok) throw new ConnectError('invalid', parsed.message);

  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort);
  try {
    const attempts = parsed.candidates.map(url => probe(url, fetchImpl, controller.signal));
    // A server that answered as Squirmy, even one that needs setup, ends the search.
    const answered = (result: Probe) => 'server' in result || result.error.problem === 'needsSetup';
    const chosen = await preferredResult(attempts, answered, preferredGraceMs);
    if (signal?.aborted) throw new ConnectError('cancelled', 'Cancelled.');
    if (chosen && 'server' in chosen) return chosen.server;
    if (chosen && 'error' in chosen) throw chosen.error;
    const failures = (await Promise.all(attempts)).flatMap(result => 'error' in result ? [result.error] : []);
    throw failures.find(failure => failure.problem !== 'unreachable') ?? failures[0]!;
  } finally {
    controller.abort();
    signal?.removeEventListener('abort', abort);
  }
}

function describe(error: unknown, url: string): ConnectError {
  const address = displayAddress(url);
  if (error instanceof ApiError && error.status === 0) {
    return new ConnectError('unreachable', `Couldn’t reach ${address}. Check the address and that the server is running.`);
  }
  if (error instanceof ApiError && error.status >= 500) {
    return new ConnectError('serverError', `${address} answered with an error (${error.status}). Check that Squirmy is running.`);
  }
  // Any other answer, including one that is not the setup status, is a different server.
  return new ConnectError('notSquirmy', `${address} doesn’t look like a Squirmy server.`);
}

export const protocolNames = { subsonic: 'OpenSubsonic', jellyfin: 'Jellyfin', plex: 'Plex', emby: 'Emby' } as const;

/** Keep reverse proxy prefixes, use HTTPS unless explicitly told otherwise, and never probe a different protocol with credentials. */
export function externalServer(address: string, protocol: ExternalKind): Server {
  const input = parseServerAddress(address);
  if (!input.ok) throw new ConnectError('invalid', input.message);
  const root = input.candidates[0]!;
  const url = protocol === 'subsonic' ? root.replace(/\/rest(?:\.view)?$/i, '')
    : root.replace(/\/web(?:\/index\.html)?$/i, '');
  return {
    url, protocol, name: protocolNames[protocol], version: '', newAccounts: 'off',
    pendingMessage: '', wantlistEnabled: false, sharingEnabled: false,
  };
}

export function selectedLibraryName(external?: ExternalAccount): string | undefined {
  if (!external) return undefined;
  if (external.libraryId) return external.libraries?.find(item => item.id === external.libraryId)?.name;
  return external.kind === 'subsonic' && (external.libraries?.length ?? 0) > 1 ? 'All Music Folders' : undefined;
}

/** Server name with protocol and selected library for external servers, for the card and switcher. */
export function serverSummary(server: Server): string {
  const external = server.external;
  if (!external) return server.name;
  const protocol = protocolNames[external.kind];
  return [
    server.name,
    server.name.toLowerCase().includes(protocol.toLowerCase()) ? null : protocol,
    selectedLibraryName(external),
  ].filter(Boolean).join(' · ');
}

/** Two profiles can have the same server name and library at different addresses. */
export function profileServerSummary(server: Server, others: readonly Server[]): string {
  const summary = serverSummary(server);
  return others.some(other => other.url !== server.url && serverSummary(other) === summary)
    ? `${summary} · ${displayAddress(server.url)}` : summary;
}
