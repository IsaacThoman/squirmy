import { isDesktopRuntime, runtimeServerUrl } from '@/lib/desktop'
import { audioTierLabel, providerSettingErrors } from '@squirmy/client-core'
import {
  AcquisitionJobStatus, CreateAcquisitionProviderRequest, CreateCustomProviderRequest, CreateManagedProviderRequest, CreateProviderPeerKeyRequest, UpdateAcquisitionPolicy, UpdateAcquisitionProviderRequest, UpdateProviderServerSettings,
  type AcquisitionCatalogItem, type AcquisitionJob, type AcquisitionPolicy, type AcquisitionProvider, type AcquisitionUsage,
  type ClearAcquisitionCacheRequest, type ClearAcquisitionCacheResponse, type ClearAcquisitionCacheScope, type LibraryRoot,
  type ProviderPeerKey, type ProviderServerSettings,
} from '@squirmy/contracts'
import { ChevronRight, CircleAlert, CircleCheck, CircleSlash, CircleStop, HardDrive, History, KeyRound, Library, MoreHorizontal, Pencil, PlugZap, Plus, Power, RefreshCcw, RefreshCw, RotateCcw, SlidersHorizontal, Trash2 } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { z } from 'zod'
import { errorMessage, errorsFromApi, errorsFromIssues, useFormSubmit, type FormErrors } from '@/api/errors'
import { Button } from '@/components/ui/button'
import { CopyField } from '@/components/ui/copy-field'
import { ConfirmDialog, Dialog, DialogClose, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Badge, EmptyState, ProgressBar, Skeleton, Spinner } from '@/components/ui/feedback'
import { IconButton } from '@/components/ui/icon-button'
import { Field, FormError, Input } from '@/components/ui/input'
import { DropdownMenu } from '@/components/ui/menu'
import { Row, Section } from '@/components/ui/section'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { formatBytes, formatClock, formatRelative, inGigabytes, inMegabytes, plural } from '@/lib/format'
import { cn } from '@/lib/utils'
import { AdminHeader, DialogForm, Stat } from './AdminLayout'
import { DraftField, type SavePatch } from './DraftField'
import { useNote } from './note'
import { cardClass, InlineNote, OptionGroup, Panel, SettingRow } from './Panel'
import { settingsDraft, settingsValues } from './provider-settings'
import { ProviderSettingsFields } from './ProviderSettingsForm'

type ProvidersAdminProps = {
  /** Undefined while loading. */
  providers: AcquisitionProvider[] | undefined
  policy: AcquisitionPolicy | undefined
  /** What fetched music takes on disk, against the cache limit. Undefined while loading. */
  usage: AcquisitionUsage | undefined
  /** Managed library folders fetched music is kept in (under `_Fetched/`). */
  managedRoots: LibraryRoot[] | undefined
  jobs: AcquisitionJob[] | undefined
  /** There are older requests than those listed: `load` asks for the next page. */
  moreJobs?: MoreJobs
  jobStatus: AcquisitionJobStatus | null
  onJobStatusChange: (status: AcquisitionJobStatus | null) => void
  /** Resolves to the provider added, as it first answered. */
  onCreate: (request: z.input<typeof CreateAcquisitionProviderRequest>) => Promise<AcquisitionProvider>
  onUpdate: (providerId: string, patch: UpdateAcquisitionProviderRequest) => Promise<unknown>
  onDelete: (providerId: string) => Promise<unknown>
  /** Asks the provider for its capabilities; resolves to the provider as it answered. */
  onTest: (providerId: string) => Promise<AcquisitionProvider>
  /** The adapters Squirmy Server can run. Empty or undefined everywhere else, where only custom providers are added. */
  catalog?: AcquisitionCatalogItem[]
  /** Restarts the process of a provider Squirmy Server runs; resolves to the provider afterwards. */
  onRestart?: (providerId: string) => Promise<AcquisitionProvider>
  /** Reads everything a provider in the collection holds again ("Sync now"); resolves to the provider afterwards. */
  onSyncHoldings: (providerId: string) => Promise<AcquisitionProvider>
  /** Asks the provider again for every track it could not supply ("Retry unavailable tracks"). */
  onClearMisses: (providerId: string) => Promise<{ cleared: number; provider: AcquisitionProvider }>
  /** Deletes cached provider deliveries matching the chosen scope. */
  onClearCache: (request: ClearAcquisitionCacheRequest) => Promise<ClearAcquisitionCacheResponse>
  onSavePolicy: SavePatch<UpdateAcquisitionPolicy>
  /** Settings for sharing this server as an acquisition provider to peer Squirmy instances. */
  serverSettings?: ProviderServerSettings
  peerKeys?: ProviderPeerKey[]
  onSaveServerSettings?: SavePatch<UpdateProviderServerSettings>
  onCreatePeerKey?: (request: CreateProviderPeerKeyRequest) => Promise<ProviderPeerKey>
  onDeletePeerKey?: (keyId: string) => Promise<unknown>
  /** Said in place of each part whose first read failed; the parts that loaded stay usable. */
  failures?: Partial<Record<'providers' | 'policy' | 'usage' | 'jobs' | 'server' | 'peerKeys', ReactNode>>
}

type MoreJobs = { load: () => void; loading: boolean; failed: boolean }

const NO_CATALOG: AcquisitionCatalogItem[] = []

type ProviderDialog = { kind: 'add' } | { kind: 'edit' | 'delete' | 'leave-collection'; provider: AcquisitionProvider }

const coverageLabels = { assume_available: 'Offers everything', must_resolve: 'Checks each track' } as const

/** Acquisition providers: the services that can supply missing music, how they are used, and what they were asked for. */
export function ProvidersAdmin({ providers, policy, usage, managedRoots, jobs, moreJobs, jobStatus, onJobStatusChange, onCreate, onUpdate, onDelete, onTest, catalog = NO_CATALOG, onRestart, onSyncHoldings, onClearMisses, onClearCache, onSavePolicy, serverSettings, peerKeys, onSaveServerSettings, onCreatePeerKey, onDeletePeerKey, failures }: ProvidersAdminProps) {
  const [dialog, setDialog] = useState<ProviderDialog | null>(null)
  const close = (open: boolean) => { if (!open) setDialog(null) }
  // A provider added shows in the list; the note says whether it answered.
  const { note, setNote } = useNote()
  const add = async (request: z.input<typeof CreateAcquisitionProviderRequest>) => {
    const provider = await onCreate(request)
    setNote({ tone: 'info', text: provider.lastError ? `Added ${provider.name}. It did not answer yet: ${provider.lastError}` : `Added ${provider.name}. Missing music can now play on demand.` })
  }
  const builtIn = catalog.length > 0
  return (
    <div>
      <AdminHeader
        title="Providers"
        description={`${builtIn ? 'A provider can supply music this server does not have: one built in, which Squirmy Server runs, or a separate service you run.' : 'A provider is a separate service you run that can supply music this server does not have.'} With one connected, missing songs play on demand. What it delivers is kept as a cache, apart from your own music: it is not added to anyone’s library, and the least recently played files make room once the cache reaches its limit. Until you add one, nothing is ever fetched.`}
      >
        <Button size="sm" variant="primary" onClick={() => setDialog({ kind: 'add' })}><Plus />Add provider</Button>
      </AdminHeader>

      <div className="flex flex-col gap-7">
        <section aria-label="Providers" className="flex flex-col gap-3">
          <InlineNote note={note} />
          {!providers && (failures?.providers ?? <Skeleton className="h-24 rounded-xl" />)}
          {providers?.length === 0 && (
            <EmptyState
              className={cn(cardClass, 'py-10')}
              icon={<PlugZap />}
              title="No providers"
              description={builtIn ? 'On-demand fetching is off. Add a built-in provider, or one you run by its address and shared secret.' : 'On-demand fetching is off. Add a provider by its address and the shared secret you gave it.'}
              action={<Button variant="outline" onClick={() => setDialog({ kind: 'add' })}><Plus />Add provider</Button>}
            />
          )}
          {providers && providers.length > 0 && (
            <ul className={cn(cardClass, 'divide-y')}>
              {providers.map(provider => (
                <ProviderRow
                  key={provider.id}
                  provider={provider}
                  onToggle={enabled => onUpdate(provider.id, { enabled })}
                  onTest={() => onTest(provider.id)}
                  onRestart={onRestart && (() => onRestart(provider.id))}
                  onIncludeInCollection={() => onUpdate(provider.id, { includeInCollection: true })}
                  onLeaveCollection={() => setDialog({ kind: 'leave-collection', provider })}
                  onSyncHoldings={() => onSyncHoldings(provider.id)}
                  onClearMisses={() => onClearMisses(provider.id)}
                  onEdit={() => setDialog({ kind: 'edit', provider })}
                  onDelete={() => setDialog({ kind: 'delete', provider })}
                />
              ))}
            </ul>
          )}
        </section>

        <CacheUsage usage={usage} policy={policy} onClear={onClearCache} failure={failures?.usage} />
        <PolicySettings policy={policy} managedRoots={managedRoots} onSave={onSavePolicy} failure={failures?.policy} />
        {onSaveServerSettings && onCreatePeerKey && onDeletePeerKey && (
          <ProviderServerSection
            settings={serverSettings}
            peerKeys={peerKeys}
            hasUpstreamProviders={Boolean(providers?.some(provider => provider.enabled))}
            hasManagedRoot={Boolean(managedRoots && managedRoots.length > 0)}
            onSave={onSaveServerSettings}
            onCreateKey={onCreatePeerKey}
            onDeleteKey={onDeletePeerKey}
            failure={failures?.server}
            keysFailure={failures?.peerKeys}
          />
        )}
        <JobsList jobs={jobs} more={moreJobs} status={jobStatus} onStatusChange={onJobStatusChange} failure={failures?.jobs} />
      </div>

      {dialog?.kind === 'add' && <AddProviderDialog catalog={catalog} onOpenChange={close} onAdd={add} />}
      {dialog?.kind === 'edit' && <EditProviderDialog provider={dialog.provider} onOpenChange={close} onSave={patch => onUpdate(dialog.provider.id, patch)} />}
      <ConfirmDialog
        open={dialog?.kind === 'delete'}
        onOpenChange={close}
        title={dialog?.kind === 'delete' ? `Delete ${dialog.provider.name}?` : ''}
        description={`The server stops asking it for music${dialog?.kind === 'delete' && dialog.provider.collection.enabled ? ', and its music leaves the collection' : ''}. Music it already supplied stays in the cache until it makes room for newer songs.`}
        confirmLabel="Delete provider"
        onConfirm={() => dialog?.kind === 'delete' ? onDelete(dialog.provider.id) : Promise.resolve()}
      />
      <ConfirmDialog
        open={dialog?.kind === 'leave-collection'}
        onOpenChange={close}
        title={dialog?.kind === 'leave-collection' ? `Remove ${dialog.provider.name} from the collection?` : ''}
        description="Its music leaves the collection. Songs already fetched stay in the cache until it makes room for newer songs."
        confirmLabel="Remove from collection"
        onConfirm={() => dialog?.kind === 'leave-collection' ? onUpdate(dialog.provider.id, { includeInCollection: false }) : Promise.resolve()}
      />
    </div>
  )
}

type TestResult = { ok: true; provider: AcquisitionProvider } | { ok: false; message: string }

type ProviderRowProps = {
  provider: AcquisitionProvider
  onToggle: (enabled: boolean) => Promise<unknown>
  onTest: () => Promise<AcquisitionProvider>
  onRestart?: () => Promise<AcquisitionProvider>
  onIncludeInCollection: () => Promise<unknown>
  /** Asks first: turning the option off takes the provider's music out of the collection. */
  onLeaveCollection: () => void
  onSyncHoldings: () => Promise<AcquisitionProvider>
  onClearMisses: () => Promise<{ cleared: number; provider: AcquisitionProvider }>
  onEdit: () => void
  onDelete: () => void
}

function ProviderRow({ provider, onToggle, onTest, onRestart, onIncludeInCollection, onLeaveCollection, onSyncHoldings, onClearMisses, onEdit, onDelete }: ProviderRowProps) {
  const [testing, setTesting] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [retrying, setRetrying] = useState(false)
  // The switch and its badge show a provider turned on or off; the note says why one was refused,
  // and how many tracks a retry made playable again (they leave the count below).
  const { note, run } = useNote()
  const retry = async () => {
    setRetrying(true)
    await run(onClearMisses, ({ cleared, provider }) => `Retrying ${cleared === 1 ? '1 track' : `${cleared} tracks`}. They play on demand again, and ${provider.name} is asked for them the next time they are played.`)
    setRetrying(false)
  }
  const toggle = (enabled: boolean) => void run(() => onToggle(enabled))
  const unavailable = provider.unavailableTracks
  const [result, setResult] = useState<TestResult | null>(null)
  const test = async () => {
    setTesting(true)
    try {
      const tested = await onTest()
      setResult(tested.lastError ? { ok: false, message: tested.lastError } : { ok: true, provider: tested })
    } catch (error) {
      setResult({ ok: false, message: errorMessage(error) })
    } finally {
      setTesting(false)
    }
  }
  // Squirmy Server runs a managed provider: its address and secret are not the admin's, and
  // its process has a state of its own, said only when it is not simply running.
  const managed = provider.managed
  const restart = async () => {
    if (!onRestart) return
    setRestarting(true)
    await run(onRestart, restarted => (restarted.managed?.state === 'running' ? `Restarted ${restarted.name}.` : null))
    setRestarting(false)
  }
  const down = !restarting && (managed?.state === 'stopped' || managed?.state === 'error')
  const starting = restarting || managed?.state === 'starting'
  const capabilities = provider.capabilities
  return (
    <li aria-label={provider.name} className="flex flex-col gap-3 px-4 py-3">
      <div className="flex items-start gap-3">
        <div className={cn('flex size-5 shrink-0 items-center justify-center text-muted-foreground', !provider.enabled && 'opacity-50')}><PlugZap aria-hidden className="size-5" /></div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 className="text-sm font-medium">{provider.name}</h3>
            {provider.enabled ? <Badge tone="accent">Enabled</Badge> : <Badge>Disabled</Badge>}
            <Badge tone="outline">{coverageLabels[provider.coverage]}</Badge>
            {provider.priority !== 0 && <Badge tone="outline" className="tabular">Priority {provider.priority}</Badge>}
            {provider.failingSince && <Badge tone="danger"><CircleAlert aria-hidden />Failing</Badge>}
          </div>
          {!managed && <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground" title={provider.baseUrl}>{provider.baseUrl}</p>}
          {starting && <p role="status" className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground"><Spinner label={null} className="size-3 text-current" />{restarting ? 'Restarting…' : 'Starting…'}</p>}
          {!provider.failingSince && !starting && !down && <p className={cn('mt-1 text-xs', provider.lastError ? 'text-destructive' : 'text-muted-foreground')}>
            {provider.lastError
              ? `Last error: ${provider.lastError}`
              : provider.lastOkAt ? `Answered ${formatRelative(provider.lastOkAt)}` : 'Has not answered yet'}
            {provider.lastError && provider.lastOkAt && <span className="text-muted-foreground"> · last answered {formatRelative(provider.lastOkAt)}</span>}
          </p>}
          <InlineNote note={note} className="mt-1" />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Switch aria-label={`Enable ${provider.name}`} checked={provider.enabled} onCheckedChange={toggle} className="mr-2" />
          <Button size="sm" variant="outline" className="max-sm:hidden" pending={testing} onClick={() => void test()}>{!testing && <RefreshCw />}Test connection</Button>
          <DropdownMenu
            entries={[
              { label: 'Test connection', icon: <RefreshCw />, onSelect: () => void test() },
              ...(managed && onRestart ? [{ label: 'Restart', icon: <Power />, onSelect: () => void restart() }] : []),
              { label: 'Edit…', icon: <Pencil />, onSelect: onEdit },
              { kind: 'separator' as const },
              { label: 'Delete provider…', icon: <Trash2 />, danger: true, onSelect: onDelete },
            ]}
            trigger={<IconButton label={`More options for ${provider.name}`} size="sm"><MoreHorizontal /></IconButton>}
          />
        </div>
      </div>
      {down && managed.state === 'error' && (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive sm:ml-12">
          <CircleAlert aria-hidden className="size-4 shrink-0 self-start mt-0.5" />
          <div className="min-w-0 flex-[1_1_14rem]">
            <p className="font-medium">Not running</p>
            {managed.error && <p className="mt-0.5 break-words">{managed.error}</p>}
          </div>
          {onRestart && <Button size="sm" variant="outline" className="text-foreground" onClick={() => void restart()}><Power />Restart</Button>}
        </div>
      )}
      {down && managed.state === 'stopped' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-sm sm:ml-12">
          <CircleStop aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <p className="min-w-0 flex-[1_1_14rem] text-muted-foreground">Stopped. It supplies nothing until it is started again.</p>
          {onRestart && <Button size="sm" variant="outline" onClick={() => void restart()}><Power />Restart</Button>}
        </div>
      )}
      {!down && !starting && provider.settings?.configured === false && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-sm sm:ml-12">
          <SlidersHorizontal aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <p className="min-w-0 flex-[1_1_14rem] text-muted-foreground">Waiting for its settings. It supplies nothing until they are saved.</p>
          <Button size="sm" variant="outline" onClick={onEdit}><Pencil />Edit…</Button>
        </div>
      )}
      {provider.failingSince && (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive sm:ml-12">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <div className="min-w-0">
            <p className="font-medium">Fetches have failed since {formatClock(provider.failingSince)}</p>
            {provider.lastError && <p className="mt-0.5 break-words">Last error: {provider.lastError}</p>}
            <p className="mt-0.5 text-xs text-muted-foreground">Tracks it fails on stay playable. The first track it delivers clears this.</p>
          </div>
        </div>
      )}
      {unavailable > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-sm sm:ml-12">
          <CircleSlash aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <p className="min-w-0 flex-[1_1_14rem] text-muted-foreground">
            {unavailable === 1 ? '1 track is' : `${unavailable} tracks are`} unavailable because it could not supply {unavailable === 1 ? 'it' : 'them'}. It is asked again within a day, or as soon as it reports a new version.
          </p>
          <Button size="sm" variant="outline" pending={retrying} onClick={() => void retry()}>{!retrying && <RotateCcw />}Retry unavailable tracks ({unavailable})</Button>
        </div>
      )}
      {result && (
        <div role="status" className={cn('flex items-start gap-2 rounded-lg border px-3 py-2 text-sm sm:ml-12', result.ok ? 'bg-muted/40' : 'border-destructive/30 bg-destructive/10 text-destructive')}>
          {result.ok ? <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-primary" /> : <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />}
          <span>{result.ok ? `Connected. It calls itself “${result.provider.capabilities?.name}”.` : `Could not connect: ${result.message}`}</span>
        </div>
      )}
      {(provider.collection.supported || provider.collection.enabled) && (
        <CollectionOption provider={provider} onInclude={onIncludeInCollection} onLeave={onLeaveCollection} onSync={onSyncHoldings} />
      )}
      {capabilities && (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-lg bg-muted/50 px-3 py-2.5 sm:ml-12 sm:grid-cols-4">
          <Capability label="Reports itself as" value={capabilities.version ? `${capabilities.name} ${capabilities.version}` : capabilities.name} />
          <Capability label="Supplies" value={capabilities.kinds.map(kind => (kind === 'album' ? 'whole albums' : 'single songs')).join(', ')} />
          <Capability label="Formats" value={capabilities.formats.length ? capabilities.formats.join(', ') : 'Not said'} />
          <Capability label="At once" value={`${capabilities.maxConcurrent} ${capabilities.maxConcurrent === 1 ? 'request' : 'requests'}`} />
        </dl>
      )}
    </li>
  )
}

/**
 * "Include in collection" for a provider that can list what it holds, and while it is on, how
 * far its music is in. Turning it on saves at once; turning it off asks first (`onLeave`).
 */
function CollectionOption({ provider, onInclude, onLeave, onSync }: { provider: AcquisitionProvider; onInclude: () => Promise<unknown>; onLeave: () => void; onSync: () => Promise<unknown> }) {
  const labelId = useId()
  const [syncing, setSyncing] = useState(false)
  const { note, run } = useNote()
  const { enabled, state, items, lastSyncedAt, error } = provider.collection
  const sync = async () => {
    setSyncing(true)
    await run(onSync)
    setSyncing(false)
  }
  // A provider turned off neither syncs nor plays: what it holds stays listed until it is back.
  const paused = enabled && !provider.enabled && state !== 'removing'
  const busy = !paused && (state === 'syncing' || state === 'removing')
  const tracks = plural(items, 'track')
  let status: ReactNode = 'Everything it holds appears in the collection and is fetched when played.'
  if (state === 'removing') status = `Removing ${tracks} from the collection…`
  else if (paused) status = items > 0 ? `${tracks}. They do not play while it is turned off.` : 'Syncs once it is turned on.'
  // The first sync counts up; a later one starts from what the last one found.
  else if (state === 'syncing') status = items === 0 ? 'Syncing…' : lastSyncedAt ? `${tracks} · syncing…` : `Syncing… ${tracks} so far`
  else if (enabled) status = [tracks, lastSyncedAt && `synced ${formatRelative(lastSyncedAt)}`].filter(Boolean).join(' · ')
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2 text-sm sm:ml-12">
      <Library aria-hidden className="size-4 shrink-0 self-start mt-0.5 text-muted-foreground" />
      <div className="min-w-0 flex-[1_1_14rem]">
        <p id={labelId} className="font-medium">Include in collection</p>
        <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground tabular">
          {busy && <Spinner label={null} className="size-3 text-current" />}
          <span role={busy ? 'status' : undefined}>{status}</span>
        </p>
        {enabled && state === 'error' && error && <p className="mt-0.5 break-words text-xs text-destructive">Sync failed: {error}</p>}
        <InlineNote note={note} className="mt-1" />
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-3">
        {enabled && provider.enabled && (state === 'synced' || state === 'error') && (
          <Button size="sm" variant="outline" pending={syncing} onClick={() => void sync()}>{!syncing && <RefreshCcw />}Sync now</Button>
        )}
        <Switch
          aria-labelledby={labelId}
          checked={enabled}
          onCheckedChange={next => (next ? void run(onInclude) : onLeave())}
        />
      </div>
    </div>
  )
}

function Capability({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm tabular">{value}</dd>
    </div>
  )
}

const newProvider = { name: '', baseUrl: '', secret: '', priority: '0' }

/** A dialog with a folder browser in it is as wide as the one that adds a library folder. */
const widthFor = (fields: readonly { type: string }[] | undefined) => (fields?.some(field => field.type === 'folder') ? 'sm:max-w-lg' : undefined)

/**
 * A form with a provider's settings in it. Like `useFormSubmit`, and what the provider refuses
 * lands in `settingErrors` by field key; a refusal that names no field of the form, as any
 * other failure, is `errors.form`. `check` sets what the form found wrong itself.
 */
function useSettingsSubmit<S extends z.ZodType>(schema: S, action: (data: z.output<S>) => Promise<unknown>, fields: readonly { key: string }[]) {
  const [errors, setErrors] = useState<FormErrors>({})
  const [settingErrors, setSettingErrors] = useState<Record<string, string>>({})
  const [pending, setPending] = useState(false)
  const submit = async (value: unknown): Promise<boolean> => {
    setSettingErrors({})
    const parsed = schema.safeParse(value)
    if (!parsed.success) {
      setErrors(errorsFromIssues(parsed.error.issues))
      return false
    }
    setErrors({})
    setPending(true)
    try {
      await action(parsed.data)
      return true
    } catch (error) {
      const refused = providerSettingErrors(error)
      const known = Object.fromEntries(Object.entries(refused ?? {}).filter(([key]) => fields.some(field => field.key === key)))
      const named = Object.keys(known).length
      setSettingErrors(known)
      // The fields say it when they can; the provider's summary is not repeated above the buttons.
      setErrors(!refused ? errorsFromApi(error) : named > 0 && named === Object.keys(refused).length ? {} : { form: errorMessage(error) })
      return false
    } finally {
      setPending(false)
    }
  }
  const reset = () => { setErrors({}); setSettingErrors({}) }
  return { errors, settingErrors, pending, submit, check: (found: Record<string, string>) => { setErrors({}); setSettingErrors(found) }, clearSettings: () => setSettingErrors({}), reset }
}

const NO_FIELDS: readonly { key: string }[] = []

type AddChoice = { kind: 'custom' } | { kind: 'adapter'; adapter: AcquisitionCatalogItem }

type AddProviderProps = {
  /** The adapters Squirmy Server can run. With none there is nothing to choose: the dialog is the custom provider's form. */
  catalog: AcquisitionCatalogItem[]
  onOpenChange: (open: boolean) => void
  onAdd: (request: z.input<typeof CreateAcquisitionProviderRequest>) => Promise<unknown>
}

/** Adds a provider: a built-in one by its settings, or a custom one by its address and secret. */
function AddProviderDialog({ catalog, onOpenChange, onAdd }: AddProviderProps) {
  const choosing = catalog.length > 0
  const [choice, setChoice] = useState<AddChoice | null>(choosing ? null : { kind: 'custom' })
  const [value, setValue] = useState(newProvider)
  const [draft, setDraft] = useState({})
  // This form adds a custom provider; the union's errors would not name the field at fault.
  const custom = useFormSubmit(CreateCustomProviderRequest, request => onAdd(request))
  const adapter = choice?.kind === 'adapter' ? choice.adapter : null
  const builtIn = useSettingsSubmit(CreateManagedProviderRequest, request => onAdd(request), adapter?.settings ?? NO_FIELDS)
  const pending = custom.pending || builtIn.pending
  // Adding a built-in provider starts its process, which takes seconds: the dialog stays until that has an answer.
  const close = (next: boolean) => { if (!pending) onOpenChange(next) }
  const choose = (next: AddChoice | null) => {
    setChoice(next)
    setDraft(next?.kind === 'adapter' ? settingsDraft(next.adapter.settings) : {})
    custom.reset()
    builtIn.reset()
  }
  const submitCustom = async () => {
    const request = { name: value.name, baseUrl: value.baseUrl.trim(), priority: value.priority.trim() ? Number(value.priority) : 0, secret: value.secret }
    if (await custom.submit(request)) onOpenChange(false)
  }
  const submitBuiltIn = async () => {
    if (!adapter) return
    const checked = settingsValues(adapter.settings, draft)
    if (Object.keys(checked.errors).length > 0) return builtIn.check(checked.errors)
    if (await builtIn.submit({ adapterId: adapter.id, settings: checked.values })) onOpenChange(false)
  }
  const back = choosing ? <Button variant="outline" disabled={pending} onClick={() => choose(null)}>Back</Button> : undefined
  const field = (key: keyof typeof newProvider) => ({
    id: `provider-${key}`,
    value: value[key],
    onChange: (event: { target: { value: string } }) => setValue({ ...value, [key]: event.target.value }),
    'aria-invalid': !!custom.errors[key],
  })
  return (
    <Dialog open onOpenChange={close}>
      {!choice && (
        <DialogContent title="Add a provider">
          <ul className="divide-y overflow-hidden rounded-lg border">
            {catalog.map(item => <AddChoiceRow key={item.id} name={item.name} summary={item.summary} onSelect={() => choose({ kind: 'adapter', adapter: item })} />)}
            <AddChoiceRow name="Custom provider" summary="A service you run, added by its address and shared secret." onSelect={() => choose({ kind: 'custom' })} />
          </ul>
          <DialogFooter><DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose></DialogFooter>
        </DialogContent>
      )}
      {choice?.kind === 'custom' && (
        <DialogContent title={choosing ? 'Add a custom provider' : 'Add a provider'} description="The server asks it what it can do as soon as it is added.">
          <DialogForm onSubmit={() => void submitCustom()} errors={custom.errors} pending={custom.pending} submitLabel="Add provider" cancel={back}>
            <Field label="Name" htmlFor="provider-name" error={custom.errors.name}>
              <Input {...field('name')} placeholder="Shelf" autoFocus />
            </Field>
            <Field label="Address" htmlFor="provider-baseUrl" error={custom.errors.baseUrl} hint="The provider’s base URL, as this server reaches it.">
              <Input {...field('baseUrl')} inputMode="url" spellCheck={false} className="font-mono md:text-xs" placeholder="http://provider.lan:4801" />
            </Field>
            <Field label="Shared secret" htmlFor="provider-secret" error={custom.errors.secret} hint="At least 8 characters. Sent with every request; never shown again.">
              <Input {...field('secret')} type="password" autoComplete="off" spellCheck={false} className="font-mono" />
            </Field>
            <Field label="Priority" htmlFor="provider-priority" error={custom.errors.priority} hint="With several providers, higher ones are asked first.">
              <Input {...field('priority')} type="number" inputMode="numeric" className="w-28 tabular" />
            </Field>
          </DialogForm>
        </DialogContent>
      )}
      {adapter && (
        <DialogContent title={`Add ${adapter.name}`} description={adapter.summary || undefined} className={widthFor(adapter.settings)}>
          <DialogForm onSubmit={() => void submitBuiltIn()} errors={builtIn.errors} pending={builtIn.pending} submitLabel="Add provider" cancel={back}>
            <fieldset disabled={builtIn.pending} className="flex min-w-0 flex-col gap-4">
              <ProviderSettingsFields
                fields={adapter.settings} draft={draft} errors={builtIn.settingErrors} idPrefix="provider-setting"
                onChange={next => { setDraft(next); builtIn.clearSettings() }}
              />
            </fieldset>
            {builtIn.pending && <p role="status" className="text-sm text-muted-foreground">Starting {adapter.name}. This can take a few seconds.</p>}
          </DialogForm>
        </DialogContent>
      )}
    </Dialog>
  )
}

/** One thing that can be added, in the list the add dialog opens on. */
function AddChoiceRow({ name, summary, onSelect }: { name: string; summary: string; onSelect: () => void }) {
  return (
    <li>
      <button type="button" onClick={onSelect} className="flex w-full items-center gap-3 px-3 py-2.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:min-h-11">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">{name}</span>
          {summary && <span className="mt-0.5 block text-xs text-muted-foreground">{summary}</span>}
        </span>
        <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground/60" />
      </button>
    </li>
  )
}

type EditProviderProps = {
  provider: AcquisitionProvider
  onOpenChange: (open: boolean) => void
  onSave: (patch: UpdateAcquisitionProviderRequest) => Promise<unknown>
}

/**
 * Edits a provider. A custom one has its address and secret (write-only: left alone unless a
 * new one is typed); one Squirmy Server runs has neither. Either has the settings it declares.
 */
function EditProviderDialog({ provider, onOpenChange, onSave }: EditProviderProps) {
  const settings = provider.settings
  const [value, setValue] = useState({ name: provider.name, baseUrl: provider.baseUrl, secret: '', priority: String(provider.priority) })
  const [draft, setDraft] = useState(() => (settings ? settingsDraft(settings.fields, settings.values) : {}))
  const [settingsChanged, setSettingsChanged] = useState(false)
  const form = useSettingsSubmit(UpdateAcquisitionProviderRequest, onSave, settings?.fields ?? NO_FIELDS)
  // Saving settings hands them to the provider, which may read a whole folder before it answers.
  const close = (next: boolean) => { if (!form.pending) onOpenChange(next) }
  const submit = async () => {
    // Settings are sent when they changed, or when the provider still waits for them: saving them makes it read them again.
    const checked = settings && (settingsChanged || !settings.configured) ? settingsValues(settings.fields, draft, settings.values) : null
    if (checked && Object.keys(checked.errors).length > 0) return form.check(checked.errors)
    const request = {
      name: value.name, priority: value.priority.trim() ? Number(value.priority) : 0,
      ...(provider.managed ? {} : { baseUrl: value.baseUrl.trim(), ...(value.secret ? { secret: value.secret } : {}) }),
      ...(checked ? { settings: checked.values } : {}),
    }
    if (await form.submit(request)) onOpenChange(false)
  }
  const field = (key: keyof typeof newProvider) => ({
    id: `provider-${key}`,
    value: value[key],
    onChange: (event: { target: { value: string } }) => setValue({ ...value, [key]: event.target.value }),
    'aria-invalid': !!form.errors[key],
  })
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent title={`Edit ${provider.name}`} className={widthFor(settings?.fields)}>
        <DialogForm
          onSubmit={() => void submit()} errors={form.errors} pending={form.pending} submitLabel="Save"
          cancel={<DialogClose asChild><Button variant="outline" disabled={form.pending}>Cancel</Button></DialogClose>}
        >
          <fieldset disabled={form.pending} className="flex min-w-0 flex-col gap-4">
            <Field label="Name" htmlFor="provider-name" error={form.errors.name}>
              <Input {...field('name')} placeholder="Shelf" autoFocus />
            </Field>
            {!provider.managed && (
              <>
                <Field label="Address" htmlFor="provider-baseUrl" error={form.errors.baseUrl} hint="The provider’s base URL, as this server reaches it.">
                  <Input {...field('baseUrl')} inputMode="url" spellCheck={false} className="font-mono md:text-xs" placeholder="http://provider.lan:4801" />
                </Field>
                <Field label="Shared secret" htmlFor="provider-secret" error={form.errors.secret} hint="Saved and never shown. Type a new one to replace it.">
                  <Input {...field('secret')} type="password" autoComplete="off" spellCheck={false} className="font-mono" placeholder="••••••••" />
                </Field>
              </>
            )}
            {settings && (
              <ProviderSettingsFields
                fields={settings.fields} stored={settings.values} draft={draft} errors={form.settingErrors} idPrefix="provider-setting"
                onChange={next => { setDraft(next); setSettingsChanged(true); form.clearSettings() }}
              />
            )}
            <Field label="Priority" htmlFor="provider-priority" error={form.errors.priority} hint="With several providers, higher ones are asked first.">
              <Input {...field('priority')} type="number" inputMode="numeric" className="w-28 tabular" />
            </Field>
          </fieldset>
        </DialogForm>
      </DialogContent>
    </Dialog>
  )
}

function keptDetail(policy: AcquisitionPolicy | undefined): string {
  const keepSaved = policy?.keepSavedMusic ?? true
  const cachePins = policy?.cachePinsEnabled ?? false
  if (keepSaved && cachePins) return 'Saved, liked, in a playlist, pinned in cache, queued, or played in the last day'
  if (keepSaved) return 'Saved, liked, in a playlist or queue, or played in the last day'
  if (cachePins) return 'Pinned in cache, in a queue, or played in the last day'
  return 'In a queue, or played in the last day'
}

/**
 * The cache (product decisions 16 to 20): every file a provider delivered, what of it is
 * pinned and so never evicted, and the limit eviction works to.
 */
function CacheUsage({ usage, policy, onClear, failure }: { usage: AcquisitionUsage | undefined; policy: AcquisitionPolicy | undefined; onClear: ProvidersAdminProps['onClearCache']; failure?: ReactNode }) {
  const [clearing, setClearing] = useState(false)
  const { note, setNote } = useNote()
  if (!usage) return failure ? <Panel title="Cache">{failure}</Panel> : <Skeleton className="h-32 rounded-xl" />
  const { cachedFiles, cachedBytes, pinnedBytes, lossyFiles, limitBytes } = usage
  const evictable = Math.max(cachedBytes - pinnedBytes, 0)
  const clear = async (request: ClearAcquisitionCacheRequest) => {
    const result = await onClear(request)
    setNote({
      tone: 'info',
      text: result.deletedFiles === 0
        ? 'Nothing matched to clear.'
        : `Cleared ${plural(result.deletedFiles, 'file')} (${formatBytes(result.deletedBytes)}). ${result.deletedFiles === 1 ? 'It fetches' : 'They fetch'} again the next time ${result.deletedFiles === 1 ? 'it is' : 'they are'} played.`,
    })
  }
  return (
    <Panel
      title="Cache"
      description="Songs fetched for playing are kept so they start at once next time. They are not part of anyone’s library and are not counted under Library."
      action={cachedFiles > 0 && <Button size="sm" variant="outline" onClick={() => setClearing(true)}><Trash2 />Clear cache…</Button>}
    >
      <InlineNote note={note} />
      {cachedFiles === 0 ? (
        <EmptyState icon={<HardDrive />} title="Nothing cached yet" description="Songs a provider delivers are counted here." className={cn(cardClass, 'py-8')} />
      ) : (
        <div className="@container flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3 @2xl:grid-cols-4">
            <Stat label="Cached" value={formatBytes(cachedBytes)} detail={lossyFiles > 0 ? `${plural(cachedFiles, 'file')} · ${lossyFiles} lossy` : plural(cachedFiles, 'file')} />
            <Stat label="Kept" value={formatBytes(pinnedBytes)} detail={keptDetail(policy)} />
            <Stat label="Can make room" value={formatBytes(evictable)} detail="Least recently played go first" />
            <Stat label="Limit" value={limitBytes ? formatBytes(limitBytes) : 'None'} detail={limitBytes ? `${Math.round((cachedBytes / limitBytes) * 100)}% used` : 'Nothing is ever deleted'} />
          </div>
          {limitBytes > 0 && (
            <div className={cn(cardClass, 'flex flex-col gap-2 p-4')}>
              <ProgressBar value={Math.min(cachedBytes / limitBytes, 1)} label="Cache used" />
              <p className="text-xs text-muted-foreground">
                {cachedBytes > limitBytes
                  ? pinnedBytes > limitBytes * 0.9
                    ? 'Over the limit with songs people hold on to. Raise the limit to keep room for new ones.'
                    : 'Over the limit. Songs nobody holds on to are deleted within the hour.'
                  : `${formatBytes(limitBytes - cachedBytes)} free`}
              </p>
            </div>
          )}
        </div>
      )}
      {clearing && <ClearCacheDialog usage={usage} policy={policy} onOpenChange={setClearing} onClear={clear} />}
    </Panel>
  )
}

function CacheScopeChoice({
  checked, onChange, label, description, files, bytes,
}: { checked: boolean; onChange: () => void; label: string; description: string; files: number; bytes: number }) {
  return (
    <div className={cn('rounded-lg border transition-colors', checked ? 'bg-accent/50' : 'hover:bg-accent/30')}>
      <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5">
        <input type="radio" name="clear-cache-scope" checked={checked} onChange={onChange} className="mt-0.5 size-4 shrink-0 accent-primary" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span className="text-sm font-medium">{label}</span>
            <span className="text-xs tabular text-muted-foreground">{files > 0 ? `${plural(files, 'file')} · ${formatBytes(bytes)}` : 'None'}</span>
          </span>
          <span className="text-xs text-muted-foreground">{description}</span>
        </span>
      </label>
    </div>
  )
}

function ClearCacheDialog({
  usage, policy, onOpenChange, onClear,
}: { usage: AcquisitionUsage; policy: AcquisitionPolicy | undefined; onOpenChange: (open: boolean) => void; onClear: (request: ClearAcquisitionCacheRequest) => Promise<void> }) {
  const keepSaved = policy?.keepSavedMusic ?? true
  const [scope, setScope] = useState<ClearAcquisitionCacheScope>(() => (usage.lossyFiles > 0 ? 'lossy' : 'all'))
  const [includePinned, setIncludePinned] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()

  const lossyFiles = includePinned ? usage.lossyFiles : Math.max(usage.lossyFiles - usage.lossyPinnedFiles, 0)
  const lossyBytes = includePinned ? usage.lossyBytes : Math.max(usage.lossyBytes - usage.lossyPinnedBytes, 0)
  const allFiles = includePinned ? usage.cachedFiles : Math.max(usage.cachedFiles - usage.pinnedFiles, 0)
  const allBytes = includePinned ? usage.cachedBytes : Math.max(usage.cachedBytes - usage.pinnedBytes, 0)
  const targetFiles = scope === 'lossy' ? lossyFiles : allFiles
  const targetBytes = scope === 'lossy' ? lossyBytes : allBytes
  const scopePinnedFiles = scope === 'lossy' ? usage.lossyPinnedFiles : usage.pinnedFiles
  const scopePinnedBytes = scope === 'lossy' ? usage.lossyPinnedBytes : usage.pinnedBytes
  const pinnedLabel = keepSaved ? 'Include saved and pinned files' : 'Include pinned files'
  const detail = keptDetail(policy)
  const pinnedReasons = detail.charAt(0).toLowerCase() + detail.slice(1)

  const submit = async () => {
    setPending(true)
    setError(undefined)
    try {
      await onClear({ scope, includePinned })
      onOpenChange(false)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        title="Clear provider cache"
        description="Deleted songs stay in libraries and playlists, and fetch again the next time they are played under your current policy and providers. Songs playing right now are kept."
      >
        <div className="flex flex-col gap-4">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">What to clear</legend>
            <CacheScopeChoice
              checked={scope === 'lossy'}
              onChange={() => setScope('lossy')}
              label="Lossy files only"
              description="Non-lossless files such as MP3, AAC and Opus, so they can re-fetch as lossless."
              files={lossyFiles}
              bytes={lossyBytes}
            />
            <CacheScopeChoice
              checked={scope === 'all'}
              onChange={() => setScope('all')}
              label="Everything in the cache"
              description="All cached files, including lossless."
              files={allFiles}
              bytes={allBytes}
            />
          </fieldset>

          <OptionGroup>
            <label className="flex cursor-pointer items-center justify-between gap-4 px-3 py-2.5">
              <span className="min-w-0">
                <span className="block text-sm font-medium">{pinnedLabel}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {scopePinnedFiles > 0
                    ? `Also clear ${plural(scopePinnedFiles, 'kept file')} (${formatBytes(scopePinnedBytes)}) — ${pinnedReasons}.`
                    : `Also clear songs that are ${pinnedReasons}.`}
                </span>
              </span>
              <Switch aria-label={pinnedLabel} checked={includePinned} onCheckedChange={setIncludePinned} />
            </label>
          </OptionGroup>

          <p className="rounded-lg border bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground">
            {targetFiles > 0 ? (
              <>
                Clears {plural(targetFiles, 'file')} ({formatBytes(targetBytes)}).
                {includePinned && scopePinnedFiles > 0 && ' Saved albums stay in libraries and fetch again when played.'}
              </>
            ) : !includePinned && scopePinnedFiles > 0 ? (
              <>
                All {plural(scopePinnedFiles, 'matching file')} {scopePinnedFiles === 1 ? 'is' : 'are'} {keepSaved ? 'saved or pinned' : 'pinned'}. Turn on “{pinnedLabel}” to clear {scopePinnedFiles === 1 ? 'it' : 'them'}.
              </>
            ) : scope === 'lossy' ? (
              'There are no lossy files in the cache.'
            ) : (
              'There are no cached files to clear.'
            )}
          </p>

          <FormError message={error} />
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
            <Button variant="danger" pending={pending} disabled={targetFiles === 0} onClick={() => void submit()}>
              {targetFiles > 0 ? `Clear ${plural(targetFiles, 'file')}` : 'Clear cache'}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** The target folder's "same as imports" choice; a select cannot hold null. */
const SAME_AS_IMPORTS = 'imports'
const MINUTE = 60

function PolicySettings({ policy, managedRoots, onSave, failure }: { policy: AcquisitionPolicy | undefined; managedRoots: LibraryRoot[] | undefined; onSave: SavePatch<UpdateAcquisitionPolicy>; failure?: ReactNode }) {
  if (!policy) return failure ? <Section title="Policy">{failure}</Section> : <Skeleton className="h-80 rounded-xl" />
  const roots = managedRoots ?? []
  const draft = { schema: UpdateAcquisitionPolicy, onSave }
  return (
    <Section
      title="Policy"
      description={<span className="block max-w-2xl">Admins, and members allowed to fetch missing music in Users, may start a fetch. Offers that come with a price are ignored in this version: a song only a priced offer could supply stays unavailable.</span>}
    >
      <SettingRow label="Prefer lossless" description="When a provider offers several versions. Off picks the smaller lossy files.">
        {save => <Switch aria-label="Prefer lossless" checked={policy.preferLossless} onCheckedChange={preferLossless => void save(() => onSave({ preferLossless }))} />}
      </SettingRow>
      <SettingRow label="Also fetch Dolby Atmos" description="When a provider offers Dolby Atmos alongside stereo, fetch it as an additional version.">
        {save => <Switch aria-label="Also fetch Dolby Atmos" checked={policy.fetchDolbyAtmos ?? false} onCheckedChange={fetchDolbyAtmos => void save(() => onSave({ fetchDolbyAtmos }))} />}
      </SettingRow>
      <SettingRow label="On-demand music in Subsonic clients" description="Include provider music in searches and fetch songs when played. Library sync stays local.">
        {save => <Switch aria-label="On-demand music in Subsonic clients" checked={policy.subsonicOnDemand} onCheckedChange={subsonicOnDemand => void save(() => onSave({ subsonicOnDemand }))} />}
      </SettingRow>
      {policy.subsonicOnDemand && (
        <Row htmlFor="policy-subsonic-wait" label="Subsonic playback wait" description="How long the client request can wait for delivery. Fast providers work best.">
          <DraftField id="policy-subsonic-wait" field="subsonicStreamWaitSeconds" value={policy.subsonicStreamWaitSeconds} {...draft} type="number" className="w-24 text-right" unit="sec" inputMode="numeric" />
        </Row>
      )}
      <Row htmlFor="policy-file" label="Largest file" description="A delivery with a bigger file fails.">
        <DraftField id="policy-file" field="maxFileBytes" value={policy.maxFileBytes} {...draft} type="number" inputMode="decimal" step="any" className="w-24 text-right" unit="MB" {...inMegabytes} />
      </Row>
      <Row htmlFor="policy-quota" label="Cache limit" description="Once fetched music takes more, the least recently played songs nobody holds on to are deleted until it is under 90% of this. Playing is never refused. 0 means no limit.">
        <DraftField id="policy-quota" field="storageQuotaBytes" value={policy.storageQuotaBytes} {...draft} type="number" inputMode="decimal" step="any" className="w-24 text-right" unit="GB" {...inGigabytes} />
      </Row>
      <SettingRow
        label="Keep saved music in cache"
        description="Fetch missing songs when saved to a library and protect saved music and playlists from eviction. Off lets unused library songs be cleared and fetched again when played."
      >
        {save => <Switch aria-label="Keep saved music in cache" checked={policy.keepSavedMusic} onCheckedChange={keepSavedMusic => void save(() => onSave({ keepSavedMusic }))} />}
      </SettingRow>
      <SettingRow
        label="Allow pinning music in cache"
        description="Lets people pin specific albums, songs or playlists so the server keeps their files and never clears them from the cache."
      >
        {save => <Switch aria-label="Allow pinning music in cache" checked={policy.cachePinsEnabled} onCheckedChange={cachePinsEnabled => void save(() => onSave({ cachePinsEnabled }))} />}
      </SettingRow>
      <Row htmlFor="policy-timeout" label="Give up after" description="A provider that has not delivered by then fails the request.">
        <DraftField
          id="policy-timeout" field="timeoutSeconds" value={policy.timeoutSeconds} {...draft} type="number" inputMode="decimal" step="any" className="w-24 text-right" unit="min"
          format={seconds => String(Math.round((Number(seconds) / MINUTE) * 10) / 10)} parse={text => (text.trim() ? Math.round(Number(text) * MINUTE) : Number.NaN)}
        />
      </Row>
      <SettingRow label="Keep in" description={<>The managed folder whose <span className="font-mono">_Fetched</span> folder holds the cache. Imports use the one in <Link to="/admin/settings" className="text-primary underline-offset-4 hover:underline">Server settings</Link>.</>}>
        {save => (
          <Select
            label="Keep in"
            className="w-64 max-w-full"
            value={policy.targetRootId ?? SAME_AS_IMPORTS}
            options={[
              { value: SAME_AS_IMPORTS, label: 'Same as imports' },
              ...roots.map(root => ({ value: root.id, label: root.name })),
              ...(policy.targetRootId && managedRoots && !roots.some(root => root.id === policy.targetRootId) ? [{ value: policy.targetRootId, label: 'A folder that is no longer managed' }] : []),
            ]}
            onValueChange={value => void save(() => onSave({ targetRootId: value === SAME_AS_IMPORTS ? null : value }))}
          />
        )}
      </SettingRow>
      <Row
        htmlFor="policy-delivery"
        label="Delivery address"
        description="Providers send files back to this server here. Leave it empty to use PUBLIC_URL, or this server’s local address; set it when a provider reaches the server another way, such as from another container (http://squirmy:4747)."
      >
        <DraftField id="policy-delivery" field="deliveryBaseUrl" value={policy.deliveryBaseUrl} {...draft} inputMode="url" placeholder="Automatic" className="w-64 font-mono md:text-xs" parse={text => text.trim() || null} />
      </Row>
    </Section>
  )
}

const jobStatusLabels: Record<AcquisitionJobStatus, string> = {
  resolving: 'Finding it', queued: 'Queued', downloading: 'Arriving', importing: 'Importing', completed: 'Done', failed: 'Failed', rejected: 'Refused',
}
const runningStatuses = new Set<AcquisitionJobStatus>(['resolving', 'queued', 'downloading', 'importing'])
const ALL = 'all'

function JobsList({ jobs, more, status, onStatusChange, failure }: { jobs: AcquisitionJob[] | undefined; more?: MoreJobs; status: AcquisitionJobStatus | null; onStatusChange: (status: AcquisitionJobStatus | null) => void; failure?: ReactNode }) {
  return (
    <Panel
      title="Requests"
      description="Every fetch: who asked, what for, which provider, and how it ended."
      action={(
        <Select
          label="Show requests"
          prefix="Show"
          size="sm"
          value={status ?? ALL}
          options={[{ value: ALL, label: 'All' }, ...AcquisitionJobStatus.options.map(value => ({ value, label: jobStatusLabels[value] }))]}
          onValueChange={value => onStatusChange(value === ALL ? null : value as AcquisitionJobStatus)}
        />
      )}
    >
      {!jobs && (failure ?? <Skeleton className="h-24 rounded-xl" />)}
      {jobs?.length === 0 && <EmptyState icon={<History />} title={status ? `Nothing ${jobStatusLabels[status].toLowerCase()}` : 'No requests yet'} description="Requests appear here as soon as someone plays or asks for music the server does not have." className={cn(cardClass, 'py-10')} />}
      {jobs && jobs.length > 0 && (
        <ul aria-label="Requests" className={cn(cardClass, 'divide-y')}>
          {jobs.map(job => (
            <li key={job.id} className="flex items-start gap-4 px-4 py-2.5 transition-colors hover:bg-muted/30">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {job.albumId && !job.trackId ? <Link to={`/album/${job.albumId}`} className="underline-offset-4 hover:underline">{job.title}</Link> : job.title}
                </p>
                <p className="text-xs text-muted-foreground sm:truncate">
                  {[job.trackId ? 'Song' : 'Album', job.tier ? audioTierLabel(job.tier) : job.spatial === 'dolby_atmos' && 'Dolby Atmos', job.providerName, job.requestedBy ? `@${job.requestedBy}` : job.requestedByPeer ? `Peer: ${job.requestedByPeer}` : 'a deleted user', `asked ${formatRelative(job.createdAt)}`, job.completedAt ? `ended ${formatRelative(job.completedAt)}` : `updated ${formatRelative(job.updatedAt)}`].filter(Boolean).join(' · ')}
                </p>
                {job.error && <p className="mt-0.5 text-xs text-destructive">{job.error}</p>}
              </div>
              <Badge tone={job.status === 'failed' || job.status === 'rejected' ? 'danger' : job.status === 'completed' ? 'accent' : 'neutral'} className="mt-0.5">
                {runningStatuses.has(job.status) && <Spinner label="" className="size-3 text-current" />}
                {jobStatusLabels[job.status]}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      {jobs && jobs.length > 0 && more && (
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
          {more.failed && !more.loading && <p role="alert" className="text-sm text-destructive">The older requests did not load.</p>}
          <Button variant="outline" size="sm" onClick={more.load} pending={more.loading}>{more.failed && !more.loading ? 'Try again' : 'Show older requests'}</Button>
        </div>
      )}
    </Panel>
  )
}

function ProviderServerSection({ settings, peerKeys, hasUpstreamProviders, hasManagedRoot, onSave, onCreateKey, onDeleteKey, failure, keysFailure }: {
  settings: ProviderServerSettings | undefined
  peerKeys: ProviderPeerKey[] | undefined
  hasUpstreamProviders: boolean
  hasManagedRoot: boolean
  onSave: SavePatch<UpdateProviderServerSettings>
  onCreateKey: (request: CreateProviderPeerKeyRequest) => Promise<ProviderPeerKey>
  onDeleteKey: (keyId: string) => Promise<unknown>
  failure?: ReactNode
  keysFailure?: ReactNode
}) {
  const [creatingKey, setCreatingKey] = useState(false)
  const [revokingKey, setRevokingKey] = useState<ProviderPeerKey | null>(null)
  if (!settings) return failure ? <Section title="Share this server as a provider">{failure}</Section> : <Skeleton className="h-44 rounded-xl" />
  const draft = { schema: UpdateProviderServerSettings, onSave }
  const address = settings.providerUrl ?? (typeof window === 'undefined' ? '/api/v1/acquisition/provider' : `${runtimeServerUrl() || window.location.origin}/api/v1/acquisition/provider`)
  return (
    <Section
      title="Share this server as a provider"
      description={<span className="block max-w-2xl">Let another Squirmy server fetch music from this library on demand. Add the address below and a peer key under Admin → Providers on the other server.</span>}
    >
      <SettingRow
        label="Serve as an acquisition provider"
        description="Expose the protocol v1 provider endpoints for authorized peer Squirmy servers. Off by default."
      >
        {save => <Switch aria-label="Serve as an acquisition provider" checked={settings.enabled} onCheckedChange={enabled => void save(() => onSave({ enabled }))} />}
      </SettingRow>
      {settings.enabled && (
        <>
          <Row
            label="Provider address"
            description={settings.providerUrl ? 'Enter this base URL when adding this server on another Squirmy instance.'
              : isDesktopRuntime() ? 'PUBLIC_URL is not set. Using the connected server’s address.' : 'PUBLIC_URL is not set; using this browser’s address.'}
          >
            <div className="w-80 max-w-full">
              <CopyField label="Provider address" value={address} />
            </div>
          </Row>
          <SettingRow
            label="Include cached files"
            description="Also serve files previously fetched from this server’s own acquisition providers."
          >
            {save => <Switch aria-label="Include cached files" checked={settings.includeCachedFiles} onCheckedChange={includeCachedFiles => void save(() => onSave({ includeCachedFiles }))} />}
          </SettingRow>
          <SettingRow
            label="Forward missing songs (passthrough)"
            description="When a peer asks for a song this server does not have, fetch it from this server’s own providers, cache it here, and deliver it."
          >
            {save => <Switch aria-label="Forward missing songs (passthrough)" checked={settings.passthroughEnabled} onCheckedChange={passthroughEnabled => void save(() => onSave({ passthroughEnabled }))} />}
          </SettingRow>
          {settings.passthroughEnabled && (!hasUpstreamProviders || !hasManagedRoot) && (
            <div className="px-4 py-2.5 text-xs text-amber-600 dark:text-amber-400">
              {!hasUpstreamProviders && !hasManagedRoot
                ? 'Passthrough needs at least one enabled provider above and a managed library folder.'
                : !hasUpstreamProviders
                  ? 'Passthrough is on, but this server has no enabled providers configured above.'
                  : 'Passthrough needs a managed library folder to cache fetched songs before delivering them.'}
            </div>
          )}
          {settings.passthroughEnabled && (
            <>
              <Row
                htmlFor="provider-server-passthrough-timeout"
                label="Passthrough time limit"
                description="How long to wait for an upstream provider to deliver before failing the peer’s request (10 to 600 seconds)."
              >
                <DraftField id="provider-server-passthrough-timeout" field="passthroughTimeoutSeconds" value={settings.passthroughTimeoutSeconds} {...draft} type="number" className="w-24 text-right" unit="sec" inputMode="numeric" />
              </Row>
              <Row
                htmlFor="provider-server-max-hops"
                label="Maximum passthrough hops"
                description="How many chained Squirmy servers a passthrough request may cross (1 to 3). Cycles are always refused."
              >
                <DraftField id="provider-server-max-hops" field="passthroughMaxHops" value={settings.passthroughMaxHops} {...draft} type="number" className="w-24 text-right" inputMode="numeric" />
              </Row>
            </>
          )}
          <Row
            htmlFor="provider-server-concurrency"
            label="Concurrent peer fetches"
            description="How many peer deliveries to run at once (1 to 32). Extra requests wait and retry."
          >
            <DraftField id="provider-server-concurrency" field="maxConcurrent" value={settings.maxConcurrent} {...draft} type="number" className="w-24 text-right" inputMode="numeric" />
          </Row>
          <SettingRow
            label="Allow private delivery addresses"
            description="Allow uploading files to RFC1918 LAN and Docker addresses instead of public addresses only."
          >
            {save => <Switch aria-label="Allow private delivery addresses" checked={settings.allowPrivateDelivery} onCheckedChange={allowPrivateDelivery => void save(() => onSave({ allowPrivateDelivery }))} />}
          </SettingRow>
          <div className="flex flex-col gap-3 px-4 py-3.5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium">Peer keys</p>
                <p className="text-xs text-muted-foreground">Each peer Squirmy instance uses a key as its shared secret. Revoking one disconnects only that peer.</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => setCreatingKey(true)}><Plus />Add peer key</Button>
            </div>
            {!peerKeys && (keysFailure ?? <Skeleton className="h-14 rounded-lg" />)}
            {peerKeys?.length === 0 && (
              <div className="flex items-center gap-2 rounded-lg border border-dashed px-3 py-3 text-xs text-muted-foreground">
                <KeyRound className="size-4 shrink-0" />
                No peer keys yet. Create one to authorize another Squirmy instance.
              </div>
            )}
            {peerKeys && peerKeys.length > 0 && (
              <ul aria-label="Peer keys" className="divide-y rounded-lg border">
                {peerKeys.map(key => (
                  <li key={key.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{key.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {[`created ${formatRelative(key.createdAt)}`, key.lastUsedAt ? `last used ${formatRelative(key.lastUsedAt)}` : 'never used'].join(' · ')}
                      </p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => setRevokingKey(key)}>Revoke</Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
      {creatingKey && <PeerKeyDialog onClose={() => setCreatingKey(false)} onCreate={onCreateKey} />}
      <ConfirmDialog
        open={!!revokingKey}
        onOpenChange={open => { if (!open) setRevokingKey(null) }}
        title={revokingKey ? `Revoke “${revokingKey.name}”?` : ''}
        description="Any Squirmy server using this key will immediately stop being able to resolve or fetch music from this server."
        confirmLabel="Revoke"
        onConfirm={() => onDeleteKey(revokingKey!.id)}
      />
    </Section>
  )
}

function PeerKeyDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (request: CreateProviderPeerKeyRequest) => Promise<ProviderPeerKey> }) {
  const [name, setName] = useState('')
  const [created, setCreated] = useState<ProviderPeerKey | null>(null)
  const form = useFormSubmit(CreateProviderPeerKeyRequest, async body => setCreated(await onCreate(body)))
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent
        title={created ? 'Copy peer secret' : 'Add peer key'}
        description={created ? 'This secret is shown once. Paste it as the shared secret on the other Squirmy server.' : 'Give this key a name so you remember which Squirmy instance uses it.'}
      >
        {created ? (
          <div className="flex flex-col gap-4">
            <CopyField label="Peer secret" value={created.secret ?? ''} />
            <DialogFooter><DialogClose asChild><Button variant="primary">Done</Button></DialogClose></DialogFooter>
          </div>
        ) : (
          <form className="flex flex-col gap-4" onSubmit={event => { event.preventDefault(); void form.submit({ name }) }}>
            <Field label="Name" htmlFor="peer-key-name" error={form.errors.name}>
              <Input id="peer-key-name" value={name} onChange={event => setName(event.target.value)} placeholder="Preview deployments" autoFocus />
            </Field>
            <FormError message={form.errors.form} />
            <DialogFooter>
              <DialogClose asChild><Button variant="outline">Cancel</Button></DialogClose>
              <Button type="submit" variant="primary" pending={form.pending} disabled={!name.trim()}>Create key</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
