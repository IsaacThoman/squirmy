import { isDesktopRuntime, openExternalUrl, runtimeServerUrl } from '@/lib/desktop'
/** What the server's single sign-on redirects mean, by the code it puts in `sso_error`. */
const ssoMessages: Record<string, string> = {
  sso_unavailable: 'Single sign-on isn’t set up on this server.',
  sso_expired: 'That sign-in took too long, or was started in another browser. Try again.',
  sso_denied: 'The sign-in was cancelled.',
  sso_failed: 'The sign-in provider’s answer couldn’t be checked. Try again, or ask an admin to test the setup.',
  sso_not_allowed: 'Your account at the provider isn’t in a group that may use this server.',
  sso_no_account: 'There’s no account here for you yet. Ask an admin to add one with your email address.',
  sso_username_taken: 'An account here already has your username. Ask an admin to add your email address to it.',
  sso_username_invalid: 'The provider gave no username this server can use. Ask an admin.',
  sso_linked_elsewhere: 'That provider account is already connected to another account here.',
  account_disabled: 'This account is disabled. Ask an admin to turn it back on.',
}

export function ssoMessage(code: string): string {
  return ssoMessages[code] ?? 'Single sign-on didn’t work. Try again.'
}

/** Sends the browser to the provider, to come back signed in at `next`. */
export function startSso(next: string, server = runtimeServerUrl()) {
  if (isDesktopRuntime()) return startDesktopSso(server, next)
  window.location.assign(`/api/v1/auth/sso/start?next=${encodeURIComponent(next)}`)
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')

async function startDesktopSso(server: string, next: string) {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  sessionStorage.setItem('squirmy.desktop.sso', JSON.stringify({ server, verifier, next }))
  const params = new URLSearchParams({ client: 'native', redirect: 'squirmy://auth/sso', challenge })
  await openExternalUrl(`${server}/api/v1/auth/sso/start?${params}`)
}

export function takeDesktopSso(server: string) {
  const key = 'squirmy.desktop.sso'
  const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null') as { server: string; verifier: string; next: string } | null
  if (saved?.server !== server) return null
  sessionStorage.removeItem(key)
  return saved
}
