const LOCAL_HOST_SUFFIXES = new Set([
  'local', 'localhost', 'localdomain', 'internal', 'lan',
  'arpa', 'intranet', 'corp', 'home', 'invalid',
]);

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32}$/;
const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_PATTERN = /^(?:[a-z]{2,63}|xn--[a-z0-9]{1,59})$/;

export function isPublicHostname(raw) {
  if (typeof raw !== 'string') return false;
  const host = raw.toLowerCase();
  if (!host || host.length > 253) return false;
  const labels = host.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!LABEL_PATTERN.test(label)) return false;
  }
  const tld = labels.at(-1);
  return TLD_PATTERN.test(tld) && !LOCAL_HOST_SUFFIXES.has(tld);
}

function parseAuthority(raw) {
  const normalized = raw.replace(/%3a/gi, ':');
  if (!normalized || !/^[A-Za-z0-9.:-]+$/.test(normalized)) return null;
  const pieces = normalized.split(':');
  if (pieces.length !== 1 && pieces.length !== 2) return null;
  const host = pieces[0].toLowerCase();
  if (!isPublicHostname(host)) return null;
  let port = null;
  if (pieces.length === 2) {
    const portText = pieces[1];
    if (!/^[1-9][0-9]{0,4}$/.test(portText)) return null;
    const value = Number(portText);
    if (value < 1 || value > 65535) return null;
    port = value === 443 ? null : value;
  }
  const authority = port === null ? host : `${host}:${port}`;
  const origin = `https://${authority}`;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== host || url.port !== (port === null ? '' : String(port))) {
    return null;
  }
  return { host, port, authority, origin: url.origin };
}

export function parseBridgePath(pathname) {
  if (typeof pathname !== 'string' || pathname === '' || pathname === '/') {
    return { kind: 'home' };
  }
  if (!pathname.startsWith('/s/')) return { kind: 'invalid' };
  const rest = pathname.slice(3);
  const trimmed = rest.endsWith('/') ? rest.slice(0, -1) : rest;
  const segments = trimmed.split('/');
  if (segments.length !== 2) return { kind: 'invalid' };
  const [rawAuthority, token] = segments;
  if (!TOKEN_PATTERN.test(token)) return { kind: 'invalid' };
  const target = parseAuthority(rawAuthority);
  if (!target) return { kind: 'invalid' };
  return {
    kind: 'invite',
    authority: target.authority,
    origin: target.origin,
    token,
    url: `${target.origin}/jam/${token}`,
  };
}

function render() {
  const title = document.getElementById('title');
  const message = document.getElementById('message');
  const host = document.getElementById('host');
  const open = document.getElementById('open');
  const note = document.getElementById('note');
  if (!title || !message || !host || !open || !note) return;

  const parsed = parseBridgePath(window.location.pathname);
  if (parsed.kind === 'home') return;

  if (parsed.kind === 'invalid') {
    title.textContent = 'Link Unavailable';
    message.textContent = 'Ask the host for a new Listen Together link or scan the current code.';
    return;
  }

  title.textContent = 'Join Listen Together';
  message.textContent = 'Open the guest remote in your browser for this server:';
  host.textContent = parsed.authority;
  host.hidden = false;
  open.setAttribute('href', parsed.url);
  open.hidden = false;
  note.hidden = false;
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render, { once: true });
  else render();
}
