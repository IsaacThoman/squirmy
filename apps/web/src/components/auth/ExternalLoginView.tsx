import { isDesktopRuntime, type DesktopSavedServer } from '@/lib/desktop'
import { ApiError } from '@squirmy/client-core/api-unvalidated'
import type { ExternalAuth, ExternalKind, startPlexLink } from '@squirmy/client-core/external'
import { ArrowLeft, Folder, KeyRound, Library, Link2, Server } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { errorMessage, type FormErrors } from '@/api/errors'
import { createExternalFetch, externalServerLabel, normalizeExternalUrl } from '@/auth/external-url'
import { Button } from '@/components/ui/button'
import { Field, FormError, Input } from '@/components/ui/input'
import { claimTabDevice, randomDeviceId } from '@/lib/device'
import { cn } from '@/lib/utils'
import { AuthFrame } from './AuthShell'
import { PlexLinkView } from './PlexLinkView'

type ExternalModule = typeof import('@squirmy/client-core/external')
let cachedExternal: ExternalModule | null = null
let pendingExternal: Promise<ExternalModule> | null = null

function loadExternal(): Promise<ExternalModule> {
  if (cachedExternal) return Promise.resolve(cachedExternal)
  pendingExternal ??= (async () => {
    await import('@/zod-config')
    const mod = await import('@squirmy/client-core/external')
    cachedExternal = mod
    return mod
  })().catch(error => {
    pendingExternal = null
    throw error
  })
  return pendingExternal
}

const quietLinkClass = 'rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'

type ExternalLoginViewProps = {
  connectionError?: string
  saved?: DesktopSavedServer
  version?: string
  onConnected: (baseUrl: string, auth: ExternalAuth) => void
  onBack: () => void
  backLabel?: string
}

type PendingLibrary = { baseUrl: string; auth: ExternalAuth }

/**
 * Direct browser sign-in to an external music server.
 * Tokens live in memory only, requests go directly to the user's server over CORS,
 * and servers with multiple music libraries prompt the listener to pick one.
 */
export function ExternalLoginView({ connectionError, saved, version, onConnected, onBack, backLabel = 'Back to Squirmy sign in' }: ExternalLoginViewProps) {
  const [kind, setKind] = useState<ExternalKind>(saved && saved.kind !== 'squirmy' ? saved.kind : 'subsonic')
  const [url, setUrl] = useState(saved?.baseUrl ?? '')
  const [authMode, setAuthMode] = useState<'password' | 'apiKey'>('password')
  const [username, setUsername] = useState(saved?.username ?? '')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [errors, setErrors] = useState<FormErrors>({})
  const [libraryStep, setLibraryStep] = useState<PendingLibrary | null>(null)
  const [link, setLink] = useState<Awaited<ReturnType<typeof startPlexLink>> | null>(null)
  const [linking, setLinking] = useState(false)
  useEffect(() => {
    // Warm the external adapter chunk while the user fills in their server details.
    void loadExternal().catch(() => {})
  }, [])
  const busy = pending || linking
  const usingApiKey = kind === 'subsonic' && authMode === 'apiKey'
  const usingToken = usingApiKey || kind === 'plex'

  const selectKind = (next: ExternalKind) => {
    if (next === kind) return
    setPassword('')
    setKind(next)
    if (next !== 'subsonic') setAuthMode('password')
    setErrors({})
  }

  const selectMethod = (next: typeof authMode) => {
    if (next === authMode) return
    setPassword('')
    setAuthMode(next)
    setErrors({})
  }

  const startLink = async () => {
    if (busy) return
    setPassword('')
    setErrors({})
    setLinking(true)
    try {
      const { startPlexLink } = await loadExternal()
      setLink(await startPlexLink({ deviceId: (await claimTabDevice()).device.id, fetch: createExternalFetch('https://plex.tv') }))
    } catch (error) {
      setErrors({ form: error instanceof ApiError && error.status
        ? errorMessage(error)
        : isDesktopRuntime() ? 'Couldn’t reach Plex. Try again or enter a server address and token.' : 'Couldn’t reach Plex. Allow https://plex.tv in the web app’s music origins or enter a server address and token.' })
    } finally {
      setLinking(false)
    }
  }

  const signedIn = (baseUrl: string, auth: ExternalAuth) => {
    setLink(null)
    const libraries = auth.account.libraries ?? []
    if (libraries.length > 1 && !auth.account.libraryId) setLibraryStep({ baseUrl, auth })
    else onConnected(baseUrl, auth)
  }

  const cancelLibraryStep = () => {
    const current = libraryStep
    setLibraryStep(null)
    if (current && (current.auth.account.kind === 'jellyfin' || current.auth.account.kind === 'emby')) {
      // Revoke the temporary session using the server's own authentication headers.
      const revoke = (external: ExternalModule) => {
        const api = external.createExternalClient({
          ...current.auth, baseUrl: current.baseUrl, fetch: createExternalFetch(current.baseUrl),
          randomUUID: randomDeviceId, storage: { get: () => null, set: () => {} },
        })
        void api.auth.logout().catch(() => {})
      }
      if (cachedExternal) revoke(cachedExternal)
      else void loadExternal().then(revoke, () => {})
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const nextErrors: FormErrors = {}
    const normalized = normalizeExternalUrl(url, kind)
    if (!normalized.ok) nextErrors.url = normalized.error
    if (!usingToken && !username.trim()) nextErrors.username = 'Required'
    if (usingApiKey) {
      if (!password.trim()) nextErrors.password = 'Required'
    } else if (kind === 'subsonic' && !password) {
      nextErrors.password = 'Required'
    }
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors)
      return
    }
    if (!normalized.ok) return

    setErrors({})
    setPending(true)
    try {
      const { loginExternal } = await loadExternal()
      const auth = await loginExternal(kind, {
        baseUrl: normalized.url,
        username: usingToken ? '' : username.trim(),
        password: usingToken ? password.trim() : password,
        apiKey: usingApiKey ? true : undefined,
        deviceId: (await claimTabDevice()).device.id,
        fetch: createExternalFetch(normalized.url),
        randomUUID: randomDeviceId,
      })
      signedIn(normalized.url, auth)
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        setErrors({
          form: isDesktopRuntime() ? 'Couldn’t reach this server. Check the address and certificate.' : 'Couldn’t reach this server. Check the address, HTTPS certificate, allowed music origins and CORS settings.',
        })
      } else {
        setErrors({ form: errorMessage(error) })
      }
    } finally {
      setPending(false)
    }
  }

  if (link) return <PlexLinkView link={link} version={version} onConnected={signedIn} onBack={() => setLink(null)} />

  if (libraryStep) {
    const { baseUrl, auth } = libraryStep
    const libraries = auth.account.libraries ?? []
    const choose = (libraryId?: string) => onConnected(baseUrl, { ...auth, account: { ...auth.account, libraryId } })
    return (
      <AuthFrame
        title="Choose a music library"
        description={`Signed in to ${auth.account.serverName} as ${auth.account.username}.`}
        version={version}
        footer={(
          <button type="button" onClick={cancelLibraryStep} className={cn(quietLinkClass, 'inline-flex items-center gap-1')}>
            <ArrowLeft aria-hidden className="size-3.5" />Back
          </button>
        )}
      >
        {connectionError && <FormError message={connectionError} />}
        <ul className="flex flex-col gap-2" aria-label="Music libraries">
          {auth.account.kind === 'subsonic' && (
            <li>
              <button
                type="button"
                onClick={() => choose(undefined)}
                className="flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Library aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-medium">All music folders</span>
              </button>
            </li>
          )}
          {libraries.map(library => (
            <li key={library.id}>
              <button
                type="button"
                onClick={() => choose(library.id)}
                className="flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Folder aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate font-medium">{library.name}</span>
              </button>
            </li>
          ))}
        </ul>
      </AuthFrame>
    )
  }

  return (
    <AuthFrame
      title="Other music servers"
      description={isDesktopRuntime() ? 'Connect directly from Squirmy Desktop Client.' : 'Connect to your music server directly from this browser.'}
      version={version}
      footer={(
        <button type="button" disabled={busy} onClick={onBack} className={cn(quietLinkClass, 'inline-flex items-center gap-1')}>
          <ArrowLeft aria-hidden className="size-3.5" />{backLabel}
        </button>
      )}
    >
      <form onSubmit={event => void submit(event)} className="flex flex-col gap-4" noValidate>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium leading-none">Server type</span>
          <div role="radiogroup" aria-label="Server type" className="grid grid-cols-2 gap-2">
            {(['subsonic', 'jellyfin', 'plex', 'emby'] as const).map(option => {
              const selected = kind === option
              return (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={busy}
                  onClick={() => selectKind(option)}
                  className={cn(
                    'flex h-10 items-center justify-center gap-1.5 rounded-lg border px-3 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                    selected ? 'border-primary bg-primary/10 text-primary' : 'border-input bg-background text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                >
                  <Server aria-hidden className="size-3.5 shrink-0" />
                  {externalServerLabel(option)}
                </button>
              )
            })}
          </div>
        </div>

        {kind === 'plex' && (
          <div className="flex flex-col gap-3">
            <Button onClick={() => void startLink()} pending={linking} disabled={pending} variant="primary"><Link2 />Link with Plex</Button>
            <span className="text-center text-xs text-muted-foreground">Or connect directly to a Plex Media Server</span>
          </div>
        )}
        <Field
          label="Server address"
          htmlFor="external-url"
          error={errors.url}
          hint={isDesktopRuntime() ? 'Your session stays in memory until you change servers or quit Squirmy.' : 'The web app must allow this origin, and the music server must allow CORS from this site.'}
        >
          <Input
            id="external-url"
            type="url"
            inputMode="url"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={`https://${kind === 'subsonic' ? 'navidrome' : kind}.example.com`}
            disabled={busy}
            value={url}
            onChange={event => setUrl(event.target.value)}
            aria-invalid={!!errors.url}
            aria-describedby="external-url-message"
            required
            autoFocus
          />
        </Field>

        {kind === 'subsonic' && (
          <div className="flex items-center justify-between text-xs">
            <span className="text-muted-foreground">Sign in with</span>
            <div role="radiogroup" aria-label="Subsonic sign-in method" className="inline-flex rounded-md border p-0.5">
              <button
                type="button"
                role="radio"
                aria-checked={authMode === 'password'}
                disabled={busy}
                onClick={() => selectMethod('password')}
                className={cn('rounded px-2 py-1 font-medium transition-colors', authMode === 'password' ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}
              >
                Password
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={authMode === 'apiKey'}
                disabled={busy}
                onClick={() => selectMethod('apiKey')}
                className={cn('inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors', authMode === 'apiKey' ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}
              >
                <KeyRound aria-hidden className="size-3" />API key
              </button>
            </div>
          </div>
        )}

        {usingToken ? (
          <Field
            label={usingApiKey ? 'API key' : 'Plex token'}
            htmlFor="external-password"
            error={errors.password}
            hint={usingApiKey && isDesktopRuntime() ? 'Kept in memory for this session only.' : usingApiKey ? 'OpenSubsonic API key. Kept in memory for this tab only.' : 'Use this server’s X-Plex-Token. Leave blank for a server that allows access without a token.'}
          >
            <Input
              id="external-password"
              type="password"
              autoComplete="off"
              disabled={busy}
              spellCheck={false}
              value={password}
              onChange={event => setPassword(event.target.value)}
              aria-invalid={!!errors.password}
              aria-describedby="external-password-message"
              required={usingApiKey}
            />
          </Field>
        ) : (
          <>
            <Field label="Username" htmlFor="external-username" error={errors.username}>
              <Input
                id="external-username"
                autoComplete="username"
                disabled={busy}
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                onChange={event => setUsername(event.target.value)}
                aria-invalid={!!errors.username}
                aria-describedby="external-username-message"
                required
              />
            </Field>
            <Field
              label="Password"
              htmlFor="external-password"
              error={errors.password}
              hint={isDesktopRuntime() ? 'Credentials stay in memory for this session only.' : 'Your session stays in memory in this tab and is cleared on reload.'}
            >
              <Input
                id="external-password"
                type="password"
                autoComplete="current-password"
                disabled={busy}
                value={password}
                onChange={event => setPassword(event.target.value)}
                aria-invalid={!!errors.password}
                aria-describedby="external-password-message"
                required={kind === 'subsonic'}
              />
            </Field>
          </>
        )}

        <FormError message={errors.form ?? connectionError} />
        <Button type="submit" variant={kind === 'plex' ? 'outline' : 'primary'} className="mt-2 w-full" disabled={linking} pending={pending}>Connect</Button>
      </form>
    </AuthFrame>
  )
}
