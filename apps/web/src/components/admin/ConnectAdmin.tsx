import { formatBytes } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { ConnectEndpoint, ConnectInfo, RelayState } from '@squirmy/contracts'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, Globe, KeyRound, Laptop, QrCode, RefreshCw, RotateCw, Wifi } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { errorMessage } from '@/api/errors'
import { useApi } from '@/api/services'
import { Button } from '@/components/ui/button'
import { CopyField } from '@/components/ui/copy-field'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Badge, EmptyState, Skeleton } from '@/components/ui/feedback'
import { Field, FormError, Input } from '@/components/ui/input'
import { loadFailure } from '@/components/ui/load-failure'
import { Row, Section } from '@/components/ui/section'
import { Switch } from '@/components/ui/switch'
import { AdminHeader } from './AdminLayout'
import { useNote } from './note'
import { cardClass, InlineNote, Panel, SettingRow } from './Panel'

const connectKey = [...queryKeys.admin(), 'connect'] as const
const hostStatusKey = [...queryKeys.admin(), 'host', 'status'] as const

const endpointIcons = {
  local: Laptop,
  lan: Wifi,
  public: Globe,
} as const

function relayBadge(enabled: boolean, state: RelayState | undefined): { label: string; tone: 'accent' | 'neutral' | 'danger' } {
  if (!enabled) return { label: 'Off', tone: 'neutral' }
  switch (state) {
    case 'connected':
      return { label: 'Connected', tone: 'accent' }
    case 'connecting':
      return { label: 'Connecting', tone: 'neutral' }
    case 'error':
      return { label: 'Error', tone: 'danger' }
    default:
      return { label: 'Disconnected', tone: 'neutral' }
  }
}

export function ConnectAdmin() {
  const api = useApi()
  const queryClient = useQueryClient()
  const [typedAddress, setTypedAddress] = useState<string>()
  const address = typedAddress ?? window.location.origin
  const connect = useQuery({
    queryKey: [...connectKey, address],
    queryFn: () => api.admin.connect({ address }),
    placeholderData: keepPreviousData,
    refetchInterval: query => (query.state.data?.supervised && query.state.data.relayStatus?.state === 'connecting' ? 3000 : false),
  })

  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: connectKey }),
    queryClient.invalidateQueries({ queryKey: hostStatusKey }),
  ])

  const data = connect.data
  const failure = loadFailure(connect, 'Connection details did not load')
  const qrEndpoints = data?.endpoints.filter(endpoint => endpoint.kind !== 'local') ?? []
  const localEndpoints = data?.endpoints.filter(endpoint => endpoint.kind === 'local') ?? []

  return (
    <div>
      <AdminHeader
        title="Connect & remote access"
        description="Scan a QR code or copy an address to sign in from your phone, tablet, or desktop."
      >
        {data && (
          <Badge tone={data.bonjourEnabled ? 'accent' : 'neutral'}>
            <Wifi />
            {data.bonjourEnabled ? 'Bonjour: advertising on LAN' : 'Bonjour off'}
          </Badge>
        )}
      </AdminHeader>

      {!data && failure}
      {!data && !failure && (
        <div className="flex flex-col gap-7">
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {[0, 1].map(index => <Skeleton key={index} className="h-72 rounded-xl" />)}
            </div>
            <Skeleton className="h-18 rounded-xl" />
          </div>
          <Skeleton className="h-44 rounded-xl" />
        </div>
      )}

      {data && (
        <div className="flex flex-col gap-7">
          <Panel title="Connect a device" description="Point your camera or Squirmy mobile app at a QR code, or copy the server URL.">
            {data.needsAddress && (
              <AddressForm
                refused={typedAddress !== undefined && !connect.isPlaceholderData}
                pending={connect.isPlaceholderData}
                onSubmit={setTypedAddress}
              />
            )}
            {data.needsAddress && localEndpoints.length === 0 ? null : data.endpoints.length === 0 ? (
              <EmptyState
                className={cardClass}
                icon={<QrCode />}
                title="No connection endpoints available"
                description="Configure a local port or PUBLIC_URL to display connection cards here."
              />
            ) : (
              <div className="flex flex-col gap-4">
                {qrEndpoints.length > 0 && (
                  <div className={
                    qrEndpoints.length === 1
                      ? 'grid grid-cols-1 gap-4'
                      : qrEndpoints.length === 2
                        ? 'grid grid-cols-1 gap-4 sm:grid-cols-2'
                        : 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3'
                  }
                  >
                    {qrEndpoints.map(endpoint => (
                      <EndpointCard
                        key={`${endpoint.kind}-${endpoint.url}`}
                        endpoint={endpoint}
                        horizontal={qrEndpoints.length === 1}
                      />
                    ))}
                  </div>
                )}
                {localEndpoints.map(endpoint => (
                  <LocalEndpointRow key={`${endpoint.kind}-${endpoint.url}`} endpoint={endpoint} />
                ))}
              </div>
            )}
          </Panel>

          {data.supervised ? (
            <RelayControls connect={data} onRefresh={refresh} />
          ) : (
            <Section
              title="Remote access"
              description="Reach your library securely from outside your home network."
            >
              <div className="text-sm text-muted-foreground">
                <p>
                  Standalone and Docker servers can be exposed over HTTPS behind your own reverse proxy by setting{' '}
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">PUBLIC_URL</code>, or
                  by running the optional{' '}
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">squirmy-relay connect</code>{' '}
                  sidecar container alongside the server.
                </p>
              </div>
            </Section>
          )}
        </div>
      )}
    </div>
  )
}

/** Asks for the server's address when nothing it knows would work on another device. */
function AddressForm({ refused, pending, onSubmit }: { refused: boolean; pending: boolean; onSubmit: (address: string) => void }) {
  const [address, setAddress] = useState('')

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (address.trim()) onSubmit(address.trim())
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-xl border bg-card p-5" noValidate>
      <p className="text-sm text-muted-foreground">
        Other devices can’t open localhost. Enter this server’s network address, or set{' '}
        <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">PUBLIC_URL</code> to keep one.
      </p>
      <Field
        label="Server address"
        htmlFor="connect-address"
        error={refused ? 'Other devices can’t open that address.' : undefined}
      >
        <div className="flex flex-wrap gap-2">
          <Input
            id="connect-address"
            type="url"
            value={address}
            onChange={event => setAddress(event.target.value)}
            placeholder="http://192.168.1.20:4747"
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={refused || undefined}
            aria-describedby={refused ? 'connect-address-message' : undefined}
            className="min-w-56 flex-1 font-mono md:text-xs"
          />
          <Button type="submit" variant="primary" disabled={!address.trim()} pending={pending}>
            <QrCode />
            Show QR code
          </Button>
        </div>
      </Field>
    </form>
  )
}

function useCopyUrl(url: string) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  const copyUrl = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      // Clipboard API unavailable outside secure contexts.
    }
  }

  return { copied, copyUrl }
}

function LocalEndpointRow({ endpoint }: { endpoint: ConnectEndpoint }) {
  const { copied, copyUrl } = useCopyUrl(endpoint.url)
  const Icon = endpointIcons[endpoint.kind]

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-card px-5 py-4">
      <div className="flex min-w-0 items-start gap-2.5">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Icon aria-hidden className="size-4" />
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold leading-snug">{endpoint.label}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{endpoint.description}</p>
        </div>
      </div>

      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
        <code
          title={endpoint.url}
          className="min-w-0 max-w-full truncate rounded-md border bg-muted/40 px-2.5 py-1.5 font-mono text-xs text-foreground"
        >
          {endpoint.url}
        </code>
        <Button size="sm" variant="outline" onClick={() => void copyUrl()}>
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy URL'}
        </Button>
      </div>
    </div>
  )
}

function EndpointCard({ endpoint, horizontal = false }: { endpoint: ConnectEndpoint; horizontal?: boolean }) {
  const { copied, copyUrl } = useCopyUrl(endpoint.url)
  const Icon = endpointIcons[endpoint.kind]

  if (horizontal) {
    return (
      <div className="flex flex-col gap-5 rounded-xl border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <div className="flex items-start gap-2.5">
            <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <Icon aria-hidden className="size-4" />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold leading-snug">{endpoint.label}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">{endpoint.description}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <code
              title={endpoint.url}
              className="min-w-0 max-w-full truncate rounded-md border bg-muted/40 px-2.5 py-1.5 font-mono text-xs text-foreground"
            >
              {endpoint.url}
            </code>
            <Button size="sm" variant="outline" onClick={() => void copyUrl()}>
              {copied ? <Check /> : <Copy />}
              {copied ? 'Copied' : 'Copy URL'}
            </Button>
          </div>
        </div>

        <div className="flex shrink-0 justify-center">
          <img
            src={endpoint.qrSvg}
            alt={`QR code for ${endpoint.label}`}
            className="size-36 rounded-lg bg-white p-2 shadow-xs"
          />
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4 rounded-xl border bg-card p-5">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Icon aria-hidden className="size-4" />
        </span>
        <div className="min-w-0">
          <h3 className="text-sm font-semibold leading-snug">{endpoint.label}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{endpoint.description}</p>
        </div>
      </div>

      <div className="flex justify-center py-1">
        <img
          src={endpoint.qrSvg}
          alt={`QR code for ${endpoint.label}`}
          className="size-40 rounded-lg bg-white p-2 shadow-xs"
        />
      </div>

      <div className="mt-auto flex flex-col gap-2">
        <code
          title={endpoint.url}
          className="block truncate rounded-md border bg-muted/40 px-2.5 py-1.5 font-mono text-xs text-foreground"
        >
          {endpoint.url}
        </code>
        <Button size="sm" variant="outline" className="w-full" onClick={() => void copyUrl()}>
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy URL'}
        </Button>
      </div>
    </div>
  )
}

function RelayControls({ connect, onRefresh }: { connect: ConnectInfo; onRefresh: () => Promise<unknown> }) {
  const api = useApi()
  const status = connect.relayStatus
  const badge = relayBadge(connect.relayEnabled, status?.state)
  const reconnectNote = useNote()
  const keyNote = useNote()
  const [confirmRotate, setConfirmRotate] = useState(false)

  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.admin.hostRelayToggle({ enabled }),
    onSuccess: onRefresh,
  })
  const reconnect = useMutation({
    mutationFn: () => api.admin.hostRelayReconnect(),
    onSuccess: onRefresh,
  })
  const rotateKey = useMutation({
    mutationFn: () => api.admin.hostRelayRotateKey(),
    onSuccess: onRefresh,
  })

  const publicUrl = status?.publicUrl ?? connect.relayPublicUrl

  return (
    <div className="flex flex-col gap-7">
      <Section
        title="Remote access (Relay)"
        description="Expose this desktop server over HTTPS without port forwarding or dynamic DNS."
        action={<Badge tone={badge.tone}>{badge.label}</Badge>}
      >
        <SettingRow
          label="Enable remote access"
          description={status?.lastError
            ? <span className="text-destructive">{status.lastError}</span>
            : 'Keeps an encrypted outbound tunnel connected to your chosen relay server.'}
        >
          {save => (
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={!connect.relayEnabled}
                pending={reconnect.isPending}
                onClick={() => void reconnectNote.run(() => reconnect.mutateAsync(), () => 'Reconnecting tunnel…')}
              >
                <RefreshCw />
                Reconnect now
              </Button>
              <Switch
                aria-label="Enable remote access"
                checked={connect.relayEnabled}
                onCheckedChange={enabled => void save(() => toggle.mutateAsync(enabled))}
              />
            </div>
          )}
        </SettingRow>

        {reconnectNote.note && (
          <div>
            <InlineNote note={reconnectNote.note} />
          </div>
        )}

        {status?.state === 'connected' && publicUrl && (
          <Row label="Public URL" description="Share this address with your mobile and web devices.">
            <div className="w-72 max-w-full">
              <CopyField value={publicUrl} label="Public relay URL" />
            </div>
          </Row>
        )}

        {status?.state === 'connected' && (
          <Row
            label="Tunnel activity"
            description="Live counters since the current relay session connected."
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular text-muted-foreground">
              <span>Active streams: <strong className="font-medium text-foreground">{status.activeConns}</strong></span>
              <span>Received: <strong className="font-medium text-foreground">{formatBytes(status.bytesIn)}</strong></span>
              <span>Sent: <strong className="font-medium text-foreground">{formatBytes(status.bytesOut)}</strong></span>
            </div>
          </Row>
        )}
      </Section>

      <ClaimRelayForm
        key={`${connect.relayUrl ?? ''}|${connect.relaySlug ?? ''}`}
        initialUrl={connect.relayUrl ?? ''}
        initialSlug={connect.relaySlug ?? ''}
        onSuccess={onRefresh}
      />

      <Section
        title="Server identity key"
        description="Your server authenticates to the relay with a unique Ed25519 key pair."
      >
        <Row
          label="Ed25519 fingerprint"
          description={connect.relayFingerprint
            ? <span className="font-mono text-xs text-foreground break-all">{connect.relayFingerprint}</span>
            : 'Generated automatically when remote access is registered.'}
        >
          <Button size="sm" variant="outline" onClick={() => setConfirmRotate(true)}>
            <RotateCw />
            Rotate key
          </Button>
        </Row>
        <div className="flex flex-col gap-2">
          <InlineNote note={keyNote.note} />
          <InlineNote
            note={{
              tone: 'info',
              text: 'The relay holds the HTTPS certificate for your public address, so it can read everything that passes through it, including sign-ins. Use a relay you run yourself or one whose operator you trust.',
            }}
          />
        </div>
      </Section>

      <ConfirmDialog
        open={confirmRotate}
        onOpenChange={setConfirmRotate}
        title="Rotate server identity key?"
        description="Rotating generates a new Ed25519 key pair for this server. If your current relay address is bound to the old key, you will need to claim a new address or re-register."
        confirmLabel="Rotate key"
        onConfirm={async () => {
          await rotateKey.mutateAsync()
          keyNote.setNote({ tone: 'info', text: 'Server identity key rotated.' })
        }}
      />
    </div>
  )
}

function ClaimRelayForm({ initialUrl, initialSlug, onSuccess }: { initialUrl: string; initialSlug: string; onSuccess: () => Promise<unknown> }) {
  const api = useApi()
  const [relayUrl, setRelayUrl] = useState(initialUrl)
  const [slug, setSlug] = useState(initialSlug)
  const [token, setToken] = useState('')
  const [error, setError] = useState<string>()
  const [claimed, setClaimed] = useState<string>()

  const register = useMutation({
    mutationFn: () => api.admin.hostRelayRegister({
      relayUrl: relayUrl.trim(),
      slug: slug.trim() || undefined,
      token: token.trim() || undefined,
    }),
    onSuccess: async result => {
      setToken('')
      setClaimed(`Claimed ${result.publicUrl}. Squirmy is restarting briefly to apply PUBLIC_URL.`)
      await onSuccess()
    },
    onError: failure => {
      setError(errorMessage(failure))
    },
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setError(undefined)
    setClaimed(undefined)
    if (!relayUrl.trim()) {
      setError('Enter the address of a relay server you run or trust.')
      return
    }
    register.mutate()
  }

  return (
    <Section
      title="Claim or change remote address"
      description="Changing your remote address briefly restarts Squirmy to update PUBLIC_URL."
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Relay Server URL" htmlFor="relay-server-url" hint="A relay you run, or one run by someone you trust: the relay can read the traffic it carries.">
            <Input
              id="relay-server-url"
              type="url"
              value={relayUrl}
              onChange={event => setRelayUrl(event.target.value)}
              placeholder="https://relay.example.com"
              className="font-mono md:text-xs"
            />
          </Field>
          <Field label="Address Slug" htmlFor="relay-slug" hint="Leave blank for a random address.">
            <Input
              id="relay-slug"
              value={slug}
              onChange={event => setSlug(event.target.value)}
              placeholder="Leave blank for a random address"
              autoCapitalize="none"
              spellCheck={false}
              className="font-mono md:text-xs"
            />
          </Field>
        </div>

        <Field label="Invite / Registration Token" htmlFor="relay-token" hint="Optional — only needed if your relay server requires an invite token.">
          <Input
            id="relay-token"
            type="password"
            value={token}
            onChange={event => setToken(event.target.value)}
            placeholder="Optional registration token"
            autoComplete="off"
          />
        </Field>

        <FormError message={error} />
        {claimed && <InlineNote note={{ tone: 'info', text: claimed }} />}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            Changing the relay address briefly restarts the server to update <code className="font-mono">PUBLIC_URL</code>.
          </p>
          <Button type="submit" variant="primary" size="sm" pending={register.isPending}>
            <KeyRound />
            Claim &amp; connect
          </Button>
        </div>
      </form>
    </Section>
  )
}
