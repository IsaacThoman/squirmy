import { ArrowUpRight, Check, ChevronRight, Ellipsis, Monitor, RefreshCw, Server, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AuthFrame } from '@/components/auth/AuthShell'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Badge, Separator, Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { Field, Input } from '@/components/ui/input'
import { DropdownMenu } from '@/components/ui/menu'
import { useDesktop } from '@/desktop/context'
import { openExternalUrl, type DesktopDiscoveredServer, type DesktopProbeResult, type DesktopSavedServer } from '@/lib/desktop'
import { quietLink } from './DesktopServerIdentity'

type Failure = Extract<DesktopProbeResult, { ok: false }>
type Row = DesktopSavedServer | DesktopDiscoveredServer
const guide = 'https://github.com/IsaacThoman/squirmy/blob/main/docs/server/desktop.md'

function recovery(error: Failure) {
  switch (error.code) {
    case 'invalid_url': return 'Enter a server address such as music.example.com.'
    case 'public_http': return 'Use an HTTPS address for a server outside your network.'
    case 'certificate': return 'Couldn’t verify this server’s certificate. Check the address or contact its owner.'
    case 'unreachable': return error.host ? `Can’t reach ${error.host}. Check the address and make sure the server is running.` : error.message
    case 'not_squirmy': return 'This address didn’t return a Squirmy Server.'
    case 'service_unavailable': return 'The server isn’t ready. Try again in a moment.'
  }
}

export function DesktopConnectView() {
  const desktop = useDesktop()!
  const { savedServers, discovery, active, address, setAddress, redirect, cancelProbe } = desktop
  const [expanded, setExpanded] = useState({ saved: false, nearby: false })
  const [remove, setRemove] = useState<DesktopSavedServer>()
  const [pending, setPending] = useState('')
  const [error, setError] = useState<{ id: string; failure: Failure }>()
  const [refreshing, setRefreshing] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const confirmed = useRef<DesktopProbeResult | undefined>(undefined)
  const seq = useRef(0)
  useEffect(() => () => { seq.current++ }, [])
  const cancelPending = useCallback(() => {
    seq.current++
    cancelProbe()
    setPending('')
  }, [cancelProbe])
  useEffect(() => {
    if (!pending || remove || redirect) return
    // Radix listens on document during capture. Keep the picker open on this Escape.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      cancelPending()
      field.current?.focus()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [pending, remove, redirect, cancelPending])
  const switching = desktop.status === 'switching'
  const nearby = discovery.servers.filter(item => !savedServers.some(row => row.kind === 'squirmy' && row.baseUrl === item.baseUrl))
    .sort((a, b) => Number(b.local) - Number(a.local) || a.name.localeCompare(b.name))
  const connect = async (raw: string, id = 'address', another = false) => {
    const key = ++seq.current
    setError(undefined)
    setPending(id)
    try {
      const failure = await (another ? desktop.signInWithAnotherAccount() : desktop.connectToSquirmyServer(raw))
      if (key === seq.current && failure) setError({ id, failure })
    } catch {
      if (key === seq.current) setError({ id, failure: { ok: false, code: 'unreachable', message: 'Can’t reach this server. Check the address and try again.' } })
    } finally {
      if (key === seq.current) {
        setPending('')
        if (id === 'address') field.current?.focus()
      }
    }
  }
  const retry = (id: string, url: string) => {
    if (error?.id !== id) return null
    const code = error.failure.code
    if (code === 'not_squirmy') return <button className={quietLink} type="button" onClick={() => desktop.startExternal()}>Other music servers</button>
    if (code === 'unreachable' || code === 'service_unavailable') return <button className={quietLink} type="button" onClick={() => void connect(url, id)}>Try again</button>
  }
  const rows = (items: Row[], group: keyof typeof expanded) => (
    <>
      <ul className="divide-y overflow-hidden rounded-lg border">
        {items.slice(0, expanded[group] ? undefined : 3).map(row => {
          const saved = 'kind' in row ? row : undefined
          const found = saved ? discovery.servers.find(item => item.baseUrl === row.baseUrl && saved.kind === 'squirmy') : row as DesktopDiscoveredServer
          const current = switching && active?.serverUrl === row.baseUrl && (saved?.kind ?? 'squirmy') === (active.external?.account.kind ?? 'squirmy')
          const busy = pending === row.id
          const failed = error?.id === row.id
          const Device = found?.local || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/.test(row.baseUrl) ? Monitor : Server
          return (
            <li key={row.id}>
              <div className="flex items-center">
                <button type="button" disabled={busy} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  onClick={() => {
                    if (current) desktop.cancelServerSwitcher()
                    else if (saved && saved.kind !== 'squirmy') desktop.startExternal(saved)
                    else void connect(row.baseUrl, row.id)
                  }}>
                  <Device className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span dir="auto" title={row.name} className="block truncate font-medium">{row.name}{found?.local && <span className="text-xs text-muted-foreground"> · This computer</span>}</span>
                    <span dir="ltr" title={row.baseUrl} className="block truncate text-xs text-muted-foreground">{row.baseUrl}</span>
                  </span>
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    {busy ? <><Spinner className="size-3" label={null} />Connecting…</> : current ? <Badge tone="outline"><Check />Current</Badge>
                      : failed ? <><span className="size-1.5 rounded-full bg-muted-foreground" />Unavailable</>
                        : found ? <><span className="size-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400" />Online</> : null}
                    <ChevronRight className="size-4" />
                  </span>
                </button>
                {saved && <DropdownMenu trigger={<IconButton className="mr-1" label={`Options for ${row.name}`} tooltip={false}><Ellipsis /></IconButton>}
                  entries={[{ label: 'Remove from saved servers…', icon: <Trash2 />, disabled: current, onSelect: () => setRemove(saved), danger: true }]} />}
              </div>
              {current && <button type="button" className={quietLink + ' mb-2 ml-10 text-xs'} onClick={() => void connect(row.baseUrl, row.id, true)}>Sign in with another account…</button>}
              {failed && <div className="px-3 pb-2 text-xs text-destructive">{recovery(error.failure)} {retry(row.id, row.baseUrl)}</div>}
            </li>
          )
        })}
      </ul>
      {items.length > 3 && <button type="button" className={quietLink + ' text-xs'} onClick={() => setExpanded({ ...expanded, [group]: !expanded[group] })}>{expanded[group] ? 'Show fewer' : `Show all (${items.length})`}</button>}
    </>
  )
  const inputError = error?.id === 'address' ? recovery(error.failure) : undefined
  return (
    <AuthFrame wide
      eyebrow={<div className="flex flex-wrap items-center justify-between gap-2">
        <Badge tone="outline">Squirmy Desktop Client</Badge>
        {switching && <button type="button" className={quietLink + ' text-sm'} onClick={desktop.cancelServerSwitcher}>Cancel</button>}
      </div>}
      title="Connect to a Squirmy Server"
      description="Play music from this computer, your network, or the internet."
      footer={<>Need to set up a server? <button type="button" className={quietLink + ' inline-flex items-center gap-1'} onClick={() => void openExternalUrl(guide)}>Get Squirmy Server <ArrowUpRight aria-hidden className="size-3" /></button></>}>
      <div className="@container space-y-4">
        <form noValidate onSubmit={event => { event.preventDefault(); void connect(address) }}>
          <Field label="Server address" htmlFor="server-address" hint="Local example · http://192.168.1.10:4747" error={inputError}>
            <div className="flex flex-col gap-2 @min-[360px]:flex-row">
              <Input ref={field} id="server-address" inputMode="url" spellCheck={false} autoCapitalize="none" autoFocus placeholder="https://music.example.com" value={address}
                aria-invalid={!!inputError} aria-describedby="server-address-message" onChange={event => {
                  cancelPending()
                  setError(undefined)
                  setAddress(event.target.value)
                }} />
              <Button type="submit" variant="primary" pending={pending === 'address'}>{pending === 'address' ? 'Connecting…' : 'Connect'}</Button>
            </div>
          </Field>
          {retry('address', address)}
          <span role="status" className="sr-only">{error && recovery(error.failure)}</span>
        </form>
        {savedServers.length > 0 && <section className="space-y-2"><h2 className="text-sm font-medium">Saved servers</h2>{rows(savedServers, 'saved')}</section>}
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-medium">Discovered on this network</h2>
            <Button variant="ghost" size="sm" pending={refreshing} onClick={() => {
              setRefreshing(true)
              setRefreshFailed(false)
              void desktop.refreshDiscovery().catch(() => setRefreshFailed(true)).finally(() => setRefreshing(false))
            }}><RefreshCw />Refresh</Button>
          </div>
          {refreshFailed && <p role="alert" className="text-xs text-destructive">Couldn’t refresh servers. Try again.</p>}
          {nearby.length ? rows(nearby, 'nearby') : <p className="flex items-center gap-2 text-xs text-muted-foreground">
            {discovery.permissionDenied ? 'Local network access is off. Enter an address or allow access in system settings.'
              : discovery.searching ? <><Spinner className="size-3" label={null} />Looking for servers…</> : 'No servers found. Enter an address above or try again.'}
          </p>}
        </section>
        <div className="text-center">
          <Separator className="mb-4" />
          <Button variant="outline" className="w-full" onClick={() => desktop.startExternal()}><Server />Other music servers</Button>
          <p className="mt-2 text-xs text-muted-foreground">OpenSubsonic, Jellyfin, Plex and Emby</p>
        </div>
      </div>
      <ConfirmDialog open={!!remove} onOpenChange={open => { if (!open) setRemove(undefined) }}
        title={`Remove ${remove?.name} from saved servers?`} description="This removes the shortcut from this computer. Your music stays on the server."
        confirmLabel="Remove" onConfirm={() => desktop.removeServer(remove!.id)} />
      <ConfirmDialog open={!!redirect} onOpenChange={open => { if (!open && redirect && confirmed.current !== redirect) desktop.cancelProbe() }}
        title="Connect to a different host?" description={`${redirect?.originalHost} redirected to ${redirect?.baseUrl}. Only continue if you trust this address.`}
        confirmLabel="Connect" onConfirm={async () => {
          await desktop.confirmHost()
          // ConfirmDialog also closes after a successful choice. Only a dismissal
          // should cancel the staged login that now owns the connection.
          confirmed.current = redirect
        }} />
    </AuthFrame>
  )
}
