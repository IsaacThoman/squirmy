import { ApiError, loginExternal, type ExternalAuth, type ExternalKind } from '@squirmy/client-core'
import { ArrowLeft, Folder, KeyRound, Library, Server } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { errorMessage, type FormErrors } from '@/api/errors'
import { createExternalFetch, externalServerLabel, normalizeExternalUrl } from '@/auth/external-url'
import { Button } from '@/components/ui/button'
import { Field, FormError, Input } from '@/components/ui/input'
import { claimTabDevice, randomDeviceId } from '@/lib/device'
import { cn } from '@/lib/utils'
import { AuthFrame } from './AuthShell'

const quietLinkClass = 'rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'

type ExternalLoginViewProps = {
  version?: string
  onConnected: (baseUrl: string, auth: ExternalAuth) => void
  onBack: () => void
  backLabel?: string
}

type PendingLibrary = { baseUrl: string; auth: ExternalAuth }

/**
 * Direct browser sign-in to an OpenSubsonic/Subsonic or Jellyfin server.
 * Tokens live in memory only, requests go directly to the user's server over CORS,
 * and servers with multiple music libraries prompt the listener to pick one.
 */
export function ExternalLoginView({ version, onConnected, onBack, backLabel = 'Back to Squirmy sign in' }: ExternalLoginViewProps) {
  const [kind, setKind] = useState<ExternalKind>('subsonic')
  const [url, setUrl] = useState('')
  const [authMode, setAuthMode] = useState<'password' | 'apiKey'>('password')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [pending, setPending] = useState(false)
  const [errors, setErrors] = useState<FormErrors>({})
  const [libraryStep, setLibraryStep] = useState<PendingLibrary | null>(null)

  const selectKind = (next: ExternalKind) => {
    setKind(next)
    if (next !== 'subsonic') setAuthMode('password')
    setErrors({})
  }

  const cancelLibraryStep = () => {
    const current = libraryStep
    setLibraryStep(null)
    if (current && current.auth.account.kind === 'jellyfin') {
      const doFetch = createExternalFetch(current.baseUrl)
      const authorization = `MediaBrowser Client="Squirmy", Device="Squirmy", DeviceId="${encodeURIComponent(current.auth.account.deviceId)}", Version="1.0", Token="${encodeURIComponent(current.auth.token)}"`
      void doFetch(`${current.baseUrl}/Sessions/Logout`, {
        method: 'POST',
        headers: { Accept: 'application/json', Authorization: authorization },
        credentials: 'omit',
      }).catch(() => {})
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const nextErrors: FormErrors = {}
    const normalized = normalizeExternalUrl(url, kind)
    if (!normalized.ok) nextErrors.url = normalized.error
    const usingApiKey = kind === 'subsonic' && authMode === 'apiKey'
    if (!usingApiKey && !username.trim()) nextErrors.username = 'Required'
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
      const auth = await loginExternal(kind, {
        baseUrl: normalized.url,
        username: usingApiKey ? '' : username.trim(),
        password: usingApiKey ? password.trim() : password,
        apiKey: usingApiKey ? true : undefined,
        deviceId: (await claimTabDevice()).device.id,
        fetch: createExternalFetch(normalized.url),
        randomUUID: randomDeviceId,
      })
      const libraries = auth.account.libraries ?? []
      if (libraries.length > 1 && !auth.account.libraryId) {
        setLibraryStep({ baseUrl: normalized.url, auth })
      } else {
        onConnected(normalized.url, auth)
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        setErrors({
          form: 'Couldn’t reach this server. Check the address, HTTPS certificate, allowed music origins and CORS settings.',
        })
      } else {
        setErrors({ form: errorMessage(error) })
      }
    } finally {
      setPending(false)
    }
  }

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

  const usingApiKey = kind === 'subsonic' && authMode === 'apiKey'
  return (
    <AuthFrame
      title="Other music servers"
      description="Connect directly from your browser to an OpenSubsonic or Jellyfin server."
      version={version}
      footer={(
        <button type="button" onClick={onBack} className={cn(quietLinkClass, 'inline-flex items-center gap-1')}>
          <ArrowLeft aria-hidden className="size-3.5" />{backLabel}
        </button>
      )}
    >
      <form onSubmit={event => void submit(event)} className="flex flex-col gap-4" noValidate>
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium leading-none">Server type</span>
          <div role="radiogroup" aria-label="Server type" className="grid grid-cols-2 gap-2">
            {(['subsonic', 'jellyfin'] as const).map(option => {
              const selected = kind === option
              return (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={selected}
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

        <Field
          label="Server address"
          htmlFor="external-url"
          error={errors.url}
          hint="The web app must allow this origin, and the music server must allow CORS from this site."
        >
          <Input
            id="external-url"
            type="url"
            inputMode="url"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={kind === 'subsonic' ? 'https://navidrome.example.com' : 'https://jellyfin.example.com'}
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
                onClick={() => { setAuthMode('password'); setErrors({}) }}
                className={cn('rounded px-2 py-1 font-medium transition-colors', authMode === 'password' ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}
              >
                Password
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={authMode === 'apiKey'}
                onClick={() => { setAuthMode('apiKey'); setErrors({}) }}
                className={cn('inline-flex items-center gap-1 rounded px-2 py-1 font-medium transition-colors', authMode === 'apiKey' ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}
              >
                <KeyRound aria-hidden className="size-3" />API key
              </button>
            </div>
          </div>
        )}

        {usingApiKey ? (
          <Field label="API key" htmlFor="external-password" error={errors.password} hint="OpenSubsonic API key. Kept in memory for this tab only.">
            <Input
              id="external-password"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={password}
              onChange={event => setPassword(event.target.value)}
              aria-invalid={!!errors.password}
              aria-describedby="external-password-message"
              required
            />
          </Field>
        ) : (
          <>
            <Field label="Username" htmlFor="external-username" error={errors.username}>
              <Input
                id="external-username"
                autoComplete="username"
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
              hint="Your session stays in memory in this tab and is cleared on reload."
            >
              <Input
                id="external-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={event => setPassword(event.target.value)}
                aria-invalid={!!errors.password}
                aria-describedby="external-password-message"
                required={kind === 'subsonic'}
              />
            </Field>
          </>
        )}

        <FormError message={errors.form} />
        <Button type="submit" variant="primary" className="mt-2 w-full" pending={pending}>Connect</Button>
      </form>
    </AuthFrame>
  )
}
