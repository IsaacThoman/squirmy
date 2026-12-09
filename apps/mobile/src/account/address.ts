/** The server roots to try for what the person typed, in order, or why it is not an address. */
export type ParsedAddress = { ok: true; candidates: string[] } | { ok: false; message: string };

const schemePattern = /^([a-z][a-z0-9+.-]*):\/\//i;
const hostPattern = /^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*)(:(\d{1,5}))?$/i;

/**
 * Turns `music.example.com`, `http://192.168.1.20:4747/` or a pasted web app link into
 * server roots without a trailing slash. Without a scheme, https is tried before http.
 * A path is kept for servers behind a reverse proxy, minus a trailing `/api/v1`.
 */
export function parseServerAddress(input: string): ParsedAddress {
  let rest = input.trim().replace(/[?#].*$/, '');
  if (!rest) return { ok: false, message: 'Enter the address of your server.' };

  let schemes = ['https', 'http'];
  const scheme = schemePattern.exec(rest);
  if (scheme) {
    const name = scheme[1].toLowerCase();
    if (name !== 'http' && name !== 'https') return { ok: false, message: 'Use an http or https address.' };
    schemes = [name];
    rest = rest.slice(scheme[0].length);
  }

  const slash = rest.indexOf('/');
  const authority = slash < 0 ? rest : rest.slice(0, slash);
  const host = hostPattern.exec(authority);
  const port = host?.[6] ? Number(host[6]) : undefined;
  if (!host || (port !== undefined && (port < 1 || port > 65535))) {
    return { ok: false, message: 'That doesn’t look like a server address. Try something like music.example.com.' };
  }
  const path = slash < 0 ? '' : rest.slice(slash).replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
  const root = `${host[1].toLowerCase()}${port === undefined ? '' : `:${port}`}${path}`;
  return { ok: true, candidates: schemes.map(name => `${name}://${root}`) };
}

/** `https://music.example.com` → `music.example.com`, for display. */
export function displayAddress(url: string): string {
  return url.replace(/^https:\/\//, '');
}

/**
 * iPhone and iPad: the server's host alone, for the account card (`localhost`,
 * `music.example.com`): no scheme or port, which are for typing an address, not recognising it.
 * A path a reverse proxy adds stays, as it tells two servers on one host apart.
 */
export function serverHost(url: string): string {
  const match = /^[a-z][a-z0-9+.-]*:\/\/(\[[^\]]+\]|[^/:]+)(:\d+)?(\/.*)?$/i.exec(url);
  if (!match) return url;
  return `${match[1]}${(match[3] ?? '').replace(/\/+$/, '')}`;
}

/** The server's version as the iPhone and iPad show it: a build from source (`dev+1a2b3c4`) is a development build, its commit left out. */
export function shownServerVersion(version: string): string {
  return serverVersion(version.replace(/\+.*$/, ''));
}

/**
 * The server's version for display, on the phone's sign-in and account sheet and in the TV's
 * Settings: `Version 1.4.0`, or `Development build` for a server built from source, which
 * reports `dev`.
 */
export function serverVersion(version: string): string {
  return version === 'dev' ? 'Development build' : `Version ${version}`;
}

/** This app's version and build: `1.0.0 (12)`. */
export function appVersion(version: string | undefined, build: string | null | undefined): string {
  return `${version ?? ''}${build ? ` (${build})` : ''}`.trim();
}

/**
 * The server is reached over plain HTTP on something other than this device or a private
 * network, so passwords and tokens cross the internet unencrypted.
 */
export function isExposedHttp(url: string): boolean {
  const match = /^http:\/\/(\[[^\]]+\]|[^/:]+)/i.exec(url);
  if (!match) return false;
  const host = match[1].toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.lan') || host.endsWith('.home.arpa') || !host.includes('.') && !host.includes(':')) return false;
  if (host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || host.startsWith('fe80:')) return false;
  const octets = host.split('.').map(Number);
  if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet))) return true;
  const [a, b] = octets;
  return !(a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
    || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127));
}

/**
 * Where socket.io lives for a server root: its origin, and `/socket.io` under any path
 * prefix a reverse proxy adds (`https://home.example.com/squirmy` → `/squirmy/socket.io`).
 */
export function socketAddress(serverUrl: string): { origin: string; path: string } {
  const match = /^([a-z][a-z0-9+.-]*:\/\/[^/]+)(\/.*)?$/i.exec(serverUrl);
  const prefix = (match?.[2] ?? '').replace(/\/+$/, '');
  return { origin: match?.[1] ?? serverUrl, path: `${prefix}/socket.io` };
}
