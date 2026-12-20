import { formatBytes } from '@squirmy/client-core'
import { queryKeys } from '@squirmy/contracts/runtime'
import type { HostConfig, HostStatus, HostUpdateCheckResult, UpdateHostConfigRequest } from '@squirmy/contracts'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Download, FolderOpen, RefreshCw, RotateCw, Server, ShieldCheck } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { errorMessage } from '@/api/errors'
import { useApi } from '@/api/services'
import { useSetupStatus } from '@/auth/session'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { Badge, EmptyState, Skeleton } from '@/components/ui/feedback'
import { FormError, Input } from '@/components/ui/input'
import { loadFailure } from '@/components/ui/load-failure'
import { Row, Section } from '@/components/ui/section'
import { Select, type SelectOption } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { formatDate } from '@/lib/format'
import { AdminHeader, Stat } from './AdminLayout'
import { useNote } from './note'
import { cardClass, InlineNote, Panel } from './Panel'

const hostStatusKey = [...queryKeys.admin(), 'host', 'status'] as const
const hostConfigKey = [...queryKeys.admin(), 'host', 'config'] as const

type LogLevel = 'info' | 'debug' | 'warn' | 'error'

const logLevelOptions: SelectOption<LogLevel>[] = [
  { value: 'info', label: 'Info' },
  { value: 'debug', label: 'Debug' },
  { value: 'warn', label: 'Warn' },
  { value: 'error', label: 'Error' },
]

function normalizeLogLevel(value: string | undefined): LogLevel {
  if (value === 'debug' || value === 'warn' || value === 'error') return value
  return 'info'
}

function formatState(state: string): string {
  if (!state) return 'Unknown'
  return state.charAt(0).toUpperCase() + state.slice(1)
}

function formatUpdateError(failure: unknown): string {
  const message = errorMessage(failure).trim()
  if (/no update signing key/i.test(message)) {
    return 'Automatic updates are unavailable in this development build. Install an official signed release build to check for updates.'
  }
  return message ? message.charAt(0).toUpperCase() + message.slice(1) : 'Could not check for updates.'
}

function remoteAccessLabel(status: HostStatus): string {
  if (!status.relayEnabled) return 'Off'
  switch (status.relayStatus.state) {
    case 'connected':
      return 'Connected'
    case 'connecting':
      return 'Connecting'
    case 'error':
      return 'Error'
    default:
      return 'Disconnected'
  }
}

export function HostAdmin() {
  const api = useApi()
  const queryClient = useQueryClient()
  const setup = useSetupStatus()
  const supervised = setup.data?.supervised

  const [confirmRestart, setConfirmRestart] = useState(false)
  const headerNote = useNote()

  const statusQuery = useQuery({
    queryKey: hostStatusKey,
    queryFn: () => api.admin.hostStatus(),
    enabled: supervised === true,
  })
  const configQuery = useQuery({
    queryKey: hostConfigKey,
    queryFn: () => api.admin.hostConfig(),
    enabled: supervised === true,
  })

  const restartMutation = useMutation({
    mutationFn: () => api.admin.restartHost(),
    onSuccess: () => {
      headerNote.setNote({ tone: 'info', text: 'Restart requested. Squirmy will reconnect shortly.' })
    },
  })
  const openFolderMutation = useMutation({
    mutationFn: (kind: 'data' | 'logs') => api.admin.hostOpenFolder({ kind }),
  })

  if (setup.data && !supervised) {
    return (
      <div>
        <AdminHeader title="Host & runtime" description="Manage the desktop tray supervisor, embedded database, and updates." />
        <EmptyState
          className={cardClass}
          icon={<Server />}
          title="Desktop tray app only"
          description="Host and runtime controls are only available when Squirmy is managed by the desktop tray app."
        />
      </div>
    )
  }

  const status = statusQuery.data
  const config = configQuery.data
  const statusFailure = loadFailure(statusQuery, 'Host status did not load')
  const configFailure = loadFailure(configQuery, 'Host preferences did not load')

  return (
    <div>
      <AdminHeader
        title="Host & runtime"
        description="Manage the desktop server process, embedded Postgres database, preferences, and updates."
      >
        {status?.isLocalClient && (
          <>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void headerNote.run(() => openFolderMutation.mutateAsync('data'))}
            >
              <FolderOpen />
              Open data folder
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void headerNote.run(() => openFolderMutation.mutateAsync('logs'))}
            >
              <FolderOpen />
              Open logs folder
            </Button>
          </>
        )}
        {status && (
          <Button size="sm" variant="outline" onClick={() => setConfirmRestart(true)}>
            <RotateCw />
            Restart server
          </Button>
        )}
      </AdminHeader>

      {headerNote.note && <InlineNote note={headerNote.note} className="mb-4" />}

      <div className="flex flex-col gap-7">
        {!status && (statusFailure ?? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {[0, 1, 2].map(index => <Skeleton key={index} className="h-24 rounded-xl" />)}
          </div>
        ))}

        {status && (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Stat
                label="Squirmy server"
                value={formatState(status.state)}
                detail={(
                  <>
                    <span className="font-mono">{status.localUrl || `http://localhost:${status.serverPort}`}</span>
                    {status.lastError && <span className="mt-1 block text-destructive">{status.lastError}</span>}
                  </>
                )}
              />
              <Stat
                label="Database"
                value={status.usingExternalDb ? 'External Postgres' : 'Embedded PG17'}
                detail={status.usingExternalDb ? 'Configured via DATABASE_URL' : `127.0.0.1:${status.pgPort}`}
              />
              <Stat
                label="Remote access"
                value={remoteAccessLabel(status)}
                detail={status.relayStatus.publicUrl ?? status.publicUrl ?? 'Local network only'}
              />
            </div>

            <Panel
              title="Storage usage"
              description={`Total desktop data footprint: ${formatBytes(status.diskUsage.totalBytes)}.`}
            >
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <StoragePill label="Database" bytes={status.diskUsage.databaseBytes} />
                <StoragePill label="Artwork & assets" bytes={status.diskUsage.assetsBytes} />
                <StoragePill label="Transcode cache" bytes={status.diskUsage.transcodesBytes} />
                <StoragePill label="Local backups" bytes={status.diskUsage.backupsBytes} />
              </div>
            </Panel>
          </>
        )}

        {!config && (configFailure ?? <Skeleton className="h-64 rounded-xl" />)}
        {config && (
          <HostPreferencesForm
            key={JSON.stringify(config)}
            config={config}
            onSaved={updated => {
              queryClient.setQueryData(hostConfigKey, updated)
              void queryClient.invalidateQueries({ queryKey: hostStatusKey })
            }}
          />
        )}

        {status && <UpdatesSection currentVersion={status.activeVersion ?? status.appVersion} />}
      </div>

      <ConfirmDialog
        open={confirmRestart}
        onOpenChange={setConfirmRestart}
        title="Restart Squirmy server?"
        description={status && !status.isLocalClient
          ? 'You are connected remotely — restarting will briefly disconnect your session. Active streams will pause until the server comes back online.'
          : 'Active streams and background scans will briefly pause while Squirmy restarts.'}
        confirmLabel="Restart server"
        onConfirm={() => restartMutation.mutateAsync()}
      />
    </div>
  )
}

function StoragePill({ label, bytes }: { label: string; bytes: number }) {
  return (
    <div className="rounded-xl border bg-card px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-base font-semibold tabular">{formatBytes(bytes)}</p>
    </div>
  )
}

function HostPreferencesForm({ config, onSaved }: { config: HostConfig; onSaved: (updated: HostConfig) => void }) {
  const api = useApi()
  const [startAtLogin, setStartAtLogin] = useState(config.startAtLogin)
  const [preventSleep, setPreventSleep] = useState(config.preventSleep)
  const [bindLan, setBindLan] = useState(config.bindLan)
  const [lanDiscovery, setLanDiscovery] = useState(config.lanDiscovery)
  const [serverPort, setServerPort] = useState(String(config.serverPort))
  const [publicUrl, setPublicUrl] = useState(config.publicUrl ?? '')
  const [databaseUrl, setDatabaseUrl] = useState(config.databaseUrl ?? '')
  const [logLevel, setLogLevel] = useState<LogLevel>(normalizeLogLevel(config.logLevel))
  const [error, setError] = useState<string>()
  const [savedMessage, setSavedMessage] = useState<string>()

  const parsedPort = Number(serverPort)
  const portValid = Number.isInteger(parsedPort) && parsedPort >= 1 && parsedPort <= 65535

  const willRestart = (portValid && parsedPort !== config.serverPort)
    || bindLan !== config.bindLan
    || publicUrl.trim() !== (config.publicUrl ?? '')
    || databaseUrl.trim() !== (config.databaseUrl ?? '')

  const dirty = startAtLogin !== config.startAtLogin
    || preventSleep !== config.preventSleep
    || bindLan !== config.bindLan
    || lanDiscovery !== config.lanDiscovery
    || serverPort !== String(config.serverPort)
    || publicUrl.trim() !== (config.publicUrl ?? '')
    || databaseUrl.trim() !== (config.databaseUrl ?? '')
    || logLevel !== normalizeLogLevel(config.logLevel)

  const save = useMutation({
    mutationFn: (patch: UpdateHostConfigRequest) => api.admin.updateHostConfig(patch),
    onSuccess: updated => {
      setSavedMessage(willRestart ? 'Preferences saved. Squirmy is restarting to apply network or database changes.' : 'Preferences saved.')
      onSaved(updated)
    },
    onError: failure => {
      setError(errorMessage(failure))
    },
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setError(undefined)
    setSavedMessage(undefined)
    if (!portValid) {
      setError('Server port must be a whole number between 1 and 65535.')
      return
    }
    const patch: UpdateHostConfigRequest = {}
    if (startAtLogin !== config.startAtLogin) patch.startAtLogin = startAtLogin
    if (preventSleep !== config.preventSleep) patch.preventSleep = preventSleep
    if (bindLan !== config.bindLan) patch.bindLan = bindLan
    if (lanDiscovery !== config.lanDiscovery) patch.lanDiscovery = lanDiscovery
    if (parsedPort !== config.serverPort) patch.serverPort = parsedPort
    if (publicUrl.trim() !== (config.publicUrl ?? '')) patch.publicUrl = publicUrl.trim()
    if (databaseUrl.trim() !== (config.databaseUrl ?? '')) patch.databaseUrl = databaseUrl.trim()
    if (logLevel !== normalizeLogLevel(config.logLevel)) patch.logLevel = logLevel
    save.mutate(patch)
  }

  return (
    <form onSubmit={submit} noValidate>
      <Section
        title="Desktop preferences"
        description="System startup, networking, and runtime overrides for the desktop tray app."
      >
        <Row label="Start Squirmy at login" description="Launch the tray app automatically when you sign in to your computer.">
          <Switch aria-label="Start Squirmy at login" checked={startAtLogin} onCheckedChange={setStartAtLogin} />
        </Row>
        <Row label="Prevent computer sleep while running" description="Keep your machine awake so mobile devices and speakers can stream uninterrupted.">
          <Switch aria-label="Prevent computer sleep while running" checked={preventSleep} onCheckedChange={setPreventSleep} />
        </Row>
        <Row label="Allow devices on your local network" description="Listen on all network interfaces so phones and speakers on your Wi-Fi can connect.">
          <Switch aria-label="Allow devices on your local network" checked={bindLan} onCheckedChange={setBindLan} />
        </Row>
        <Row label="Advertise on LAN via Bonjour" description="Broadcast this server on the local network for automatic app discovery.">
          <Switch aria-label="Advertise on LAN via Bonjour" checked={lanDiscovery} onCheckedChange={setLanDiscovery} />
        </Row>
        <Row htmlFor="host-server-port" label="Server port" description="Local HTTP port for the Squirmy server (default 4747).">
          <Input
            id="host-server-port"
            type="number"
            inputMode="numeric"
            min={1}
            max={65535}
            value={serverPort}
            onChange={event => setServerPort(event.target.value)}
            className="w-28 text-right font-mono"
          />
        </Row>
        <Row htmlFor="host-public-url" label="Custom PUBLIC_URL" description="Optional external HTTPS origin when running behind your own reverse proxy.">
          <Input
            id="host-public-url"
            type="url"
            value={publicUrl}
            onChange={event => setPublicUrl(event.target.value)}
            placeholder="https://music.example.com"
            className="w-96 max-w-full font-mono md:text-xs"
          />
        </Row>
        <Row htmlFor="host-database-url" label="External DATABASE_URL override" description="Optional Postgres connection string. Leave blank to use the embedded PG17 database.">
          <Input
            id="host-database-url"
            type="password"
            autoComplete="off"
            value={databaseUrl}
            onChange={event => setDatabaseUrl(event.target.value)}
            placeholder="postgres://user:pass@host:5432/squirmy"
            className="w-96 max-w-full font-mono md:text-xs"
          />
        </Row>
        <Row htmlFor="host-log-level" label="Log level" description="Verbosity of server logs captured in Logs & diagnostics.">
          <Select
            id="host-log-level"
            label="Log level"
            className="w-36"
            value={logLevel}
            options={logLevelOptions}
            onValueChange={setLogLevel}
          />
        </Row>
        <div className="flex flex-col gap-3">
          {willRestart && (
            <InlineNote
              note={{
                tone: 'info',
                text: 'Changing network, port, or database settings will briefly restart the server when saved.',
              }}
            />
          )}
          <FormError message={error} />
          {savedMessage && <InlineNote note={{ tone: 'info', text: savedMessage }} />}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" size="sm" disabled={!dirty} pending={save.isPending}>
              Save changes
            </Button>
          </div>
        </div>
      </Section>
    </form>
  )
}

function UpdatesSection({ currentVersion }: { currentVersion: string }) {
  const api = useApi()
  const [result, setResult] = useState<HostUpdateCheckResult | null>(null)
  const [installNote, setInstallNote] = useState<string | null>(null)
  const [error, setError] = useState<string>()

  const check = useMutation({
    mutationFn: () => api.admin.hostCheckUpdates(),
    onSuccess: data => {
      setError(undefined)
      setInstallNote(null)
      setResult(data)
    },
    onError: failure => {
      setError(formatUpdateError(failure))
    },
  })

  const install = useMutation({
    mutationFn: (version: string) => api.admin.hostInstallUpdate({ version }),
    onSuccess: () => {
      setError(undefined)
      setInstallNote('Update download started. Squirmy will install and restart automatically.')
    },
    onError: failure => {
      setError(formatUpdateError(failure))
    },
  })

  return (
    <Section
      title="Updates"
      description="Check for signed Squirmy desktop releases."
    >
      <Row
        label={`Current version: ${/^\d/.test(currentVersion) ? `v${currentVersion}` : currentVersion}`}
        description={result && !result.updateAvailable ? 'You are running the latest release.' : 'Releases are verified with an Ed25519 signature before installing.'}
      >
        <div className="flex items-center gap-2">
          {result && !result.updateAvailable && (
            <Badge tone="accent">
              <CheckCircle2 />
              Up to date
            </Badge>
          )}
          <Button size="sm" variant="outline" pending={check.isPending} onClick={() => check.mutate()}>
            <RefreshCw />
            Check for updates
          </Button>
        </div>
      </Row>

      {error && (
        <div>
          <FormError message={error} />
        </div>
      )}

      {result && result.updateAvailable && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold">Squirmy v{result.latestVersion}</span>
              {result.releasedAt && (
                <span className="text-xs text-muted-foreground">Released {formatDate(result.releasedAt)}</span>
              )}
              <Badge tone={result.signatureValid ? 'accent' : 'danger'}>
                <ShieldCheck />
                {result.signatureValid ? 'Ed25519 signature verified' : 'Signature unverified'}
              </Badge>
            </div>
            <Button
              size="sm"
              variant="primary"
              disabled={!result.assetAvailable || !result.signatureValid}
              pending={install.isPending}
              onClick={() => install.mutate(result.latestVersion)}
            >
              <Download />
              Install &amp; restart
            </Button>
          </div>
          {result.changelog && (
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/40 p-3 font-sans text-xs leading-relaxed text-foreground">
              {result.changelog}
            </pre>
          )}
          {!result.assetAvailable && (
            <InlineNote note={{ tone: 'error', text: `No release package is available yet for platform ${result.platform}.` }} />
          )}
          {installNote && <InlineNote note={{ tone: 'info', text: installNote }} />}
        </div>
      )}
    </Section>
  )
}
