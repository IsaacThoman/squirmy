import { isDesktopRuntime, openExternalUrl } from '@/lib/desktop'
import { ApiError } from '@squirmy/client-core/api-unvalidated'
import type { ExternalAuth, PlexServerChoice, startPlexLink } from '@squirmy/client-core/external'
import { ArrowLeft, ExternalLink, Server } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { errorMessage } from '@/api/errors'
import { createExternalFetch, normalizeExternalUrl } from '@/auth/external-url'
import { Button } from '@/components/ui/button'
import { CopyField } from '@/components/ui/copy-field'
import { Spinner } from '@/components/ui/feedback'
import { FormError } from '@/components/ui/input'
import { AuthFrame } from './AuthShell'

type PlexLinkProps = {
  version?: string
  link: Awaited<ReturnType<typeof startPlexLink>>
  onConnected: (url: string, auth: ExternalAuth) => void
  onBack: () => void
}

/** Cloud sign-in and discovery go to plex.tv. Each server receives its own
 * token only after the listener picks its exact address. */
export function PlexLinkView({ version, link, onConnected, onBack }: PlexLinkProps) {
  const [choices, setChoices] = useState<PlexServerChoice[] | null>(null)
  const [selected, setSelected] = useState<PlexServerChoice | null>(null)
  const connection = useRef<AbortController | null>(null)
  const [error, setError] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const servers = await link.poll(signal)
        if (signal.aborted) return
        if (!servers) {
          timer = setTimeout(poll, 3000)
          return
        }
        const allowed = servers.filter(server => normalizeExternalUrl(server.url, 'plex').ok)
        setChoices(allowed)
        if (!allowed.length) setError(servers.length
          ? 'No compatible server addresses. A secure web app needs a secure Plex server address.'
          : 'This Plex account has no available media servers.')
      } catch (cause) {
        if (!signal.aborted) setError(cause instanceof ApiError && cause.status
          ? errorMessage(cause)
          : 'Couldn’t check the link code. Go back and link again.')
      }
    }
    timer = setTimeout(poll, 3000)
    return () => {
      controller.abort()
      connection.current?.abort()
      clearTimeout(timer)
    }
  }, [link])

  // A server can advertise a LAN address the browser can't reach. Keep the
  // alternatives available without requiring another round of Plex approval.
  const cancelConnection = () => {
    connection.current?.abort()
    connection.current = null
    setSelected(null)
  }

  const choose = async (server: PlexServerChoice) => {
    const address = normalizeExternalUrl(server.url, 'plex')
    if (!address.ok || connection.current) return
    const controller = new AbortController()
    connection.current = controller
    const { signal } = controller
    setSelected(server)
    setError(undefined)
    try {
      const request = createExternalFetch(address.url)
      const auth = await server.login((url, init) => request(url, { ...init, signal }))
      if (!signal.aborted) onConnected(address.url, auth)
    } catch (cause) {
      if (signal.aborted) return
      connection.current = null
      setError(cause instanceof ApiError && cause.status
        ? errorMessage(cause)
        : 'Couldn’t reach this address. Try another connection or check the allowed music origins and CORS settings.')
      setSelected(null)
    }
  }

  return (
    <AuthFrame
      title={choices ? 'Choose a Plex server' : 'Link with Plex'}
      description={isDesktopRuntime() ? (choices ? 'Choose the address to use.' : 'Enter this code at plex.tv/link, then return to Squirmy.') : choices ? 'Choose the address this browser should use.' : 'Enter this code at plex.tv/link, then return to this tab.'}
      version={version}
      footer={<Button variant="link" onClick={selected ? cancelConnection : onBack}><ArrowLeft />{selected ? 'Cancel connection' : 'Back'}</Button>}
    >
      <div className="flex flex-col gap-4">
        {choices ? (
          <ul aria-label="Plex servers" className="flex flex-col gap-2">
            {choices.map(server => (
              <li key={server.url}>
                <button
                  type="button"
                  onClick={() => void choose(server)}
                  disabled={!!selected}
                  className="flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {selected === server ? <Spinner label="Connecting" /> : <Server aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate font-medium">{server.name}</span>
                    <span className="text-xs break-all text-muted-foreground">{server.url}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : !error && (
          <>
            <CopyField label="Plex link code" value={link.code} />
            <Button asChild variant="primary"><a onClick={event => { if (isDesktopRuntime()) { event.preventDefault(); void openExternalUrl(event.currentTarget.href) } }} href="https://plex.tv/link" target="_blank" rel="noopener noreferrer">Open plex.tv/link <ExternalLink /></a></Button>
            <span className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Spinner className="size-4" label={null} />Waiting for approval
            </span>
          </>
        )}
        <FormError message={error} />
      </div>
    </AuthFrame>
  )
}
