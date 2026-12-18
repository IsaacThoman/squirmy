import { ApiError } from '@squirmy/client-core';
import type { User } from '@squirmy/contracts';
import type { Server } from './server';

/**
 * Where the app is in getting to the library: checking what it stored, choosing a
 * server, signing in to it, signed in but waiting for an admin to approve the account
 * (`pending`), or signed in. `notice` explains why sign-in is showing again.
 */
export type AuthState =
  | { status: 'restoring' }
  | { status: 'connect'; previous: Server | null }
  | { status: 'signIn'; server: Server; notice: string | null }
  | { status: 'pending'; server: Server; token: string; user: User }
  | { status: 'signedIn'; server: Server; token: string; user: User };

/** Signed in, waiting or not: the states with a session. */
export type SessionState = Extract<AuthState, { token: string }>;

export function hasSession(state: AuthState): state is SessionState {
  return state.status === 'signedIn' || state.status === 'pending';
}

/** A session opens the app, or the waiting screen while an admin has not approved the account. */
function session(server: Server, token: string, user: User): SessionState {
  return { status: user.role === 'pending' ? 'pending' : 'signedIn', server, token, user };
}

export type AuthEvent =
  /** The stored session was checked. `expired` when the server no longer accepts its token. */
  | { type: 'restored'; server: Server | null; token: string | null; user: User | null; expired?: boolean }
  | { type: 'connected'; server: Server }
  | { type: 'signedIn'; token: string; user: User; server?: Server }
  | { type: 'userLoaded'; user: User }
  /** The server answered `GET /setup/status` again: its name, version, sign-up rule or wantlist switch may have changed. */
  | { type: 'serverLoaded'; server: Server }
  /** A request made with `token` came back 401. */
  | { type: 'unauthorized'; token: string }
  | { type: 'signedOut' }
  /** The account in use was deleted, by its owner. */
  | { type: 'deleted' }
  | { type: 'switchServer' }
  /**
   * Another saved account is being opened. Nothing is signed in until its saved library is
   * read back, so no screen asks a server meanwhile; `restored` then opens it.
   */
  | { type: 'switching' };

export const expiredNotice = 'Your session ended. Sign in again to keep listening.';
export const deletedNotice = 'Your account is deleted.';

export function reduceAuth(state: AuthState, event: AuthEvent): AuthState {
  switch (event.type) {
    case 'restored':
      if (state.status !== 'restoring') return state;
      if (!event.server) return { status: 'connect', previous: null };
      if (!event.token || !event.user) {
        return { status: 'signIn', server: event.server, notice: event.expired ? expiredNotice : null };
      }
      return session(event.server, event.token, event.user);
    case 'connected':
      return state.status === 'connect' || state.status === 'signIn'
        ? { status: 'signIn', server: event.server, notice: null }
        : state;
    case 'signedIn':
      return state.status === 'signIn' ? session(event.server ?? state.server, event.token, event.user) : state;
    case 'userLoaded':
      // An approval moves the waiting screen into the app; skip replacing state when nothing changed.
      return hasSession(state) && !sameUser(state.user, event.user)
        ? session(state.server, state.token, event.user)
        : state;
    case 'serverLoaded':
      return (state.status === 'signIn' || hasSession(state)) && state.server.url === event.server.url
        && !sameServer(state.server, event.server)
        ? { ...state, server: event.server }
        : state;
    case 'unauthorized':
      // A late 401 for a token that was already replaced says nothing about this one.
      return hasSession(state) && state.token === event.token
        ? { status: 'signIn', server: state.server, notice: expiredNotice }
        : state;
    case 'signedOut':
      return hasSession(state) ? { status: 'signIn', server: state.server, notice: null } : state;
    case 'deleted':
      return hasSession(state) ? { status: 'signIn', server: state.server, notice: deletedNotice } : state;
    case 'switchServer':
      return state.status === 'signIn' || hasSession(state)
        ? { status: 'connect', previous: state.server }
        : state;
    case 'switching':
      return { status: 'restoring' };
  }
}

function sameUser(a: User, b: User): boolean {
  return a.id === b.id && a.username === b.username && a.displayName === b.displayName
    && a.role === b.role && a.canUpload === b.canUpload && a.canAcquire === b.canAcquire
    && a.createdAt === b.createdAt && a.disabled === b.disabled && a.email === b.email
    && a.explicitRestricted === b.explicitRestricted && a.allowsExplicit === b.allowsExplicit
    && a.blockedArtistIds.length === b.blockedArtistIds.length
    && a.blockedArtistIds.every((id, index) => id === b.blockedArtistIds[index]);
}

function sameServer(a: Server, b: Server): boolean {
  return a.name === b.name && a.version === b.version && a.newAccounts === b.newAccounts && a.pendingMessage === b.pendingMessage
    && a.wantlistEnabled === b.wantlistEnabled
    && a.passkeysAvailable === b.passkeysAvailable
    && a.ssoName === b.ssoName && a.passwordLogin === b.passwordLogin
    && a.sharingEnabled === b.sharingEnabled;
}

/** What to tell the person when signing in or signing up fails. */
export function signInErrorMessage(error: unknown, serverName: string): string {
  if (!(error instanceof ApiError)) return 'Something went wrong. Try again.';
  switch (error.code) {
    case 'network_error': return `Couldn’t reach ${serverName}. Check your connection and try again.`;
    case 'invalid_credentials': return 'That username and password don’t match.';
    case 'account_disabled': return 'This account is disabled. Ask the server’s admin to turn it back on.';
    case 'rate_limited': return error.message;
    case 'signup_disabled': return `${serverName} isn’t taking new accounts. Ask its admin to add you.`;
    case 'username_taken': return 'That username is taken. Try another one.';
    case 'invalid_code': return 'That code isn’t right. Enter the newest code from your authenticator app, or a recovery code.';
    case 'invalid_challenge': return 'That sign-in took too long. Enter your password again.';
    case 'password_login_disabled': return `${serverName} doesn’t take passwords. Sign in with single sign-on.`;
    case 'invalid_request': return invalidFieldMessage(error.details);
  }
  return error.status >= 500 ? `${serverName} ran into a problem. Try again in a moment.` : error.message;
}

function invalidFieldMessage(details: unknown): string {
  const issue = Array.isArray(details) ? details[0] as { path?: unknown[]; code?: string } | undefined : undefined;
  const field = issue?.path?.[0];
  if (field === 'password' && issue?.code === 'too_small') return 'Use a password with at least 8 characters.';
  if (field === 'password') return 'That password is too long.';
  if (field === 'username') return 'Usernames are 2 to 40 letters, numbers, dots, dashes or underscores.';
  return 'Check what you entered and try again.';
}

/** What single sign-on's redirect back to the app means, by its `error` code. */
export function ssoErrorMessage(code: string, providerName: string): string {
  switch (code) {
    case 'sso_unavailable': return 'Single sign-on isn’t set up on this server any more.';
    case 'sso_expired': return 'That sign-in took too long. Try again.';
    case 'sso_denied': return 'The sign-in was cancelled.';
    case 'sso_not_allowed': return `Your ${providerName} account isn’t in a group that may use this server.`;
    case 'sso_no_account': return 'There’s no account here for you, and this server isn’t taking new ones. Ask the server’s admin to add you.';
    case 'sso_username_taken': return 'An account here already has your username. Ask the server’s admin to add your email address to it.';
    case 'sso_username_invalid': return `${providerName} gave no username this server can use. Ask the server’s admin.`;
    case 'sso_linked_elsewhere': return `That ${providerName} account is connected to another account here.`;
    case 'account_disabled': return 'This account is disabled. Ask the server’s admin to turn it back on.';
  }
  return `${providerName} didn’t sign you in. Try again.`;
}

/** The `code` or `error` of the app's redirect back from single sign-on. */
export function ssoRedirectResult(url: string): { code: string } | { error: string } | null {
  const query = url.split('?')[1]?.split('#')[0] ?? '';
  const params = new Map(query.split('&').filter(Boolean).map(pair => {
    const [key, value = ''] = pair.split('=');
    return [decodeURIComponent(key!), decodeURIComponent(value.replace(/\+/g, ' '))] as const;
  }));
  const code = params.get('code');
  if (code) return { code };
  const error = params.get('error');
  return error ? { error } : null;
}
