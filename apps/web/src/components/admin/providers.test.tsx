import type { AcquisitionCatalogItem, AcquisitionJob, AcquisitionPolicy, AcquisitionProvider, LibraryRoot, ProviderPeerKey, ProviderServerSettings, ProviderSettingField, ServerSettings } from '@squirmy/contracts'
import { ApiError } from '@squirmy/client-core'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { serverSettings } from '@/fixtures/server'
import { root } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import { ProvidersAdmin } from './ProvidersAdmin'
import { ServerSettingsAdmin } from './ServerSettingsAdmin'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const provider: AcquisitionProvider = {
  id: id(1), name: 'Shelf', baseUrl: 'http://shelf.lan:4801', enabled: true, coverage: 'assume_available', priority: 0,
  capabilities: { protocol: 1, name: 'Shelf service', coverage: 'assume_available', kinds: ['recording', 'album'], formats: ['flac'], maxConcurrent: 2 },
  lastOkAt: '2026-11-20T10:00:00.000Z', lastError: null, failingSince: null, unavailableTracks: 0, managed: null, settings: null,
  collection: { supported: false, enabled: false, state: 'off', items: 0, lastSyncedAt: null, error: null },
}
const policy: AcquisitionPolicy = { subsonicOnDemand: false, subsonicStreamWaitSeconds: 30, preferLossless: true, fetchDolbyAtmos: false, maxFileBytes: 500 * 1024 ** 2, storageQuotaBytes: 0, keepSavedMusic: true, cachePinsEnabled: false, timeoutSeconds: 900, targetRootId: null, deliveryBaseUrl: null }
const job: AcquisitionJob = {
  id: id(2), providerId: id(1), providerName: 'Shelf', requestedBy: 'alex', trackId: id(3), albumId: null, title: 'Low Tide — Lune Park',
  status: 'failed', error: 'The provider failed: gone', importId: null, origin: 'library', createdAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:01:00.000Z', completedAt: '2026-11-20T10:01:00.000Z',
}
const managed: LibraryRoot = { ...root, id: id(9), name: 'Managed', mode: 'managed' }

const emptyUsage = {
  cachedFiles: 0, cachedBytes: 0, pinnedFiles: 0, pinnedBytes: 0,
  lossyFiles: 0, lossyBytes: 0, lossyPinnedFiles: 0, lossyPinnedBytes: 0, limitBytes: 0,
}

const defaultServerSettings: ProviderServerSettings = {
  enabled: false,
  includeCachedFiles: true,
  passthroughEnabled: false,
  passthroughTimeoutSeconds: 60,
  passthroughMaxHops: 1,
  maxConcurrent: 4,
  allowPrivateDelivery: false,
  providerUrl: 'https://squirmy.deathgrips.org/api/v1/acquisition/provider',
}

const samplePeerKey: ProviderPeerKey = {
  id: id(11),
  name: 'Preview deployments',
  createdAt: '2026-11-20T10:00:00.000Z',
  lastUsedAt: null,
}

function renderProviders(overrides: Partial<Parameters<typeof ProvidersAdmin>[0]> = {}) {
  const props = {
    providers: [provider], policy, usage: emptyUsage, managedRoots: [managed], jobs: [job], jobStatus: null, onJobStatusChange: vi.fn(),
    onCreate: vi.fn(async () => provider), onUpdate: vi.fn(async () => provider), onDelete: vi.fn(async () => ({ ok: true })),
    onTest: vi.fn(async () => provider), onSyncHoldings: vi.fn(async () => provider), onClearMisses: vi.fn(async () => ({ cleared: 0, provider })),
    onClearCache: vi.fn(async () => ({ deletedFiles: 0, deletedBytes: 0, usage: emptyUsage })),
    onSavePolicy: vi.fn(async () => policy),
    serverSettings: defaultServerSettings,
    peerKeys: [] as ProviderPeerKey[],
    onSaveServerSettings: vi.fn(async () => defaultServerSettings),
    onCreatePeerKey: vi.fn(async ({ name }: { name: string }) => ({ ...samplePeerKey, name, secret: 'sqp_created-secret' })),
    onDeletePeerKey: vi.fn(async () => ({ ok: true })),
    ...overrides,
  }
  renderWithApp(<ProvidersAdmin {...props} />)
  return props
}

describe('providers admin', () => {
  it('enables Subsonic discovery and validates the client wait independently of the provider timeout', async () => {
    const props = renderProviders({ policy: { ...policy, subsonicOnDemand: true } })
    const wait = screen.getByLabelText('Subsonic playback wait')
    await userEvent.clear(wait)
    await userEvent.type(wait, '121{Enter}')
    expect(wait).toHaveAttribute('aria-invalid', 'true')
    expect(props.onSavePolicy).not.toHaveBeenCalled()
    await userEvent.clear(wait)
    await userEvent.type(wait, '10{Enter}')
    expect(props.onSavePolicy).toHaveBeenCalledWith({ subsonicStreamWaitSeconds: 10 })
    await userEvent.click(screen.getByRole('switch', { name: 'On-demand music in Subsonic clients' }))
    expect(props.onSavePolicy).toHaveBeenCalledWith({ subsonicOnDemand: false })
  })

  it('shows what the cache holds against its limit, and describes the limit as eviction', () => {
    const GB = 1024 ** 3
    renderProviders({
      usage: {
        cachedFiles: 110, cachedBytes: 6 * GB, pinnedFiles: 40, pinnedBytes: 2 * GB,
        lossyFiles: 0, lossyBytes: 0, lossyPinnedFiles: 0, lossyPinnedBytes: 0, limitBytes: 5 * GB,
      },
    })
    const cache = screen.getByRole('heading', { name: 'Cache' }).closest('section')!
    expect(within(cache).getByText('110 files')).toBeInTheDocument()
    expect(within(cache).getByText('6.0 GB')).toBeInTheDocument()
    expect(within(cache).getByText('2.0 GB')).toBeInTheDocument()
    expect(within(cache).getByText('4.0 GB')).toBeInTheDocument()
    expect(within(cache).getByText('120% used')).toBeInTheDocument()
    expect(within(cache).getByText(/Songs nobody holds on to are deleted within the hour/)).toBeInTheDocument()
    expect(screen.getByText(/Playing is never refused/)).toBeInTheDocument()
    expect(screen.queryByText(/filed into the library|Fetching stops/)).not.toBeInTheDocument()
  })

  it('toggles saved-music retention and cache pinning, and updates the kept description', async () => {
    const GB = 1024 ** 3
    const props = renderProviders({
      policy: { ...policy, keepSavedMusic: false, cachePinsEnabled: true },
      usage: { ...emptyUsage, cachedFiles: 10, cachedBytes: 2 * GB, pinnedFiles: 5, pinnedBytes: GB, limitBytes: 5 * GB },
    })
    const cache = screen.getByRole('heading', { name: 'Cache' }).closest('section')!
    expect(within(cache).getByText('Pinned in cache, in a queue, or played in the last day')).toBeInTheDocument()

    const keepSaved = screen.getByRole('switch', { name: 'Keep saved music in cache' })
    const allowPins = screen.getByRole('switch', { name: 'Allow pinning music in cache' })
    expect(keepSaved).not.toBeChecked()
    expect(allowPins).toBeChecked()

    await userEvent.click(keepSaved)
    expect(props.onSavePolicy).toHaveBeenCalledWith({ keepSavedMusic: true })
    await userEvent.click(allowPins)
    expect(props.onSavePolicy).toHaveBeenCalledWith({ cachePinsEnabled: false })
  })

  it('says when nothing is cached and there is no limit', () => {
    renderProviders()
    expect(screen.getByText('Nothing cached yet')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear cache…' })).not.toBeInTheDocument()
  })

  it('configures sharing this server as a provider, validates passthrough timeout, and manages peer keys', async () => {
    const props = renderProviders({
      serverSettings: { ...defaultServerSettings, enabled: true, passthroughEnabled: true },
      peerKeys: [samplePeerKey],
    })
    expect(screen.getByLabelText('Provider address')).toHaveValue('https://squirmy.deathgrips.org/api/v1/acquisition/provider')

    const timeout = screen.getByLabelText('Passthrough time limit')
    await userEvent.clear(timeout)
    await userEvent.type(timeout, '5{Enter}')
    expect(timeout).toHaveAttribute('aria-invalid', 'true')
    expect(props.onSaveServerSettings).not.toHaveBeenCalled()

    await userEvent.clear(timeout)
    await userEvent.type(timeout, '90{Enter}')
    expect(props.onSaveServerSettings).toHaveBeenCalledWith({ passthroughTimeoutSeconds: 90 })

    await userEvent.click(screen.getByRole('button', { name: 'Add peer key' }))
    await userEvent.type(screen.getByLabelText('Name'), 'Staging')
    await userEvent.click(screen.getByRole('button', { name: 'Create key' }))
    expect(props.onCreatePeerKey).toHaveBeenCalledWith({ name: 'Staging' })
    expect(await screen.findByLabelText('Peer secret')).toHaveValue('sqp_created-secret')
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))

    const peerList = screen.getByRole('list', { name: 'Peer keys' })
    await userEvent.click(within(peerList).getByRole('button', { name: 'Revoke' }))
    const dialog = screen.getByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    expect(props.onDeletePeerKey).toHaveBeenCalledWith(samplePeerKey.id)
  })

  it('shows peer attribution on passthrough requests in the Requests list', () => {
    renderProviders({
      jobs: [{ ...job, requestedBy: null, requestedByPeer: 'Preview deployments' }],
    })
    expect(screen.getByText(/Peer: Preview deployments/)).toBeInTheDocument()
  })

  it('clears cached files with lossy vs everything and saved/pinned options', async () => {
    const MB = 1024 ** 2
    const usage = {
      cachedFiles: 100, cachedBytes: 2000 * MB, pinnedFiles: 30, pinnedBytes: 600 * MB,
      lossyFiles: 25, lossyBytes: 200 * MB, lossyPinnedFiles: 10, lossyPinnedBytes: 80 * MB, limitBytes: 0,
    }
    const onClearCache = vi.fn(async () => ({ deletedFiles: 25, deletedBytes: 200 * MB, usage: emptyUsage }))
    renderProviders({ usage, onClearCache })

    const cache = screen.getByRole('heading', { name: 'Cache' }).closest('section')!
    expect(within(cache).getByText('100 files · 25 lossy')).toBeInTheDocument()
    await userEvent.click(within(cache).getByRole('button', { name: 'Clear cache…' }))

    const dialog = await screen.findByRole('dialog')
    // Defaults to lossy only (unpinned) when lossy files exist.
    expect(within(dialog).getByRole('radio', { name: /Lossy files only/ })).toBeChecked()
    expect(within(dialog).getByRole('switch', { name: 'Include saved and pinned files' })).not.toBeChecked()
    expect(within(dialog).getByText(/Clears 15 files \(120 MB\)\./)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Clear 15 files' })).toBeEnabled()

    // Turning on saved and pinned updates the counts and summary.
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Include saved and pinned files' }))
    expect(within(dialog).getByText(/Clears 25 files \(200 MB\)\. Saved albums stay in libraries/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Clear 25 files' })).toBeEnabled()

    // Switching to everything reflects the full cache.
    await userEvent.click(within(dialog).getByRole('radio', { name: /Everything in the cache/ }))
    expect(within(dialog).getByText(/Clears 100 files \(2\.0 GB\)\./)).toBeInTheDocument()

    // Switch back to lossy + pinned and confirm.
    await userEvent.click(within(dialog).getByRole('radio', { name: /Lossy files only/ }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Clear 25 files' }))

    expect(onClearCache).toHaveBeenCalledWith({ scope: 'lossy', includePinned: true })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(await within(cache).findByText('Cleared 25 files (200 MB). They fetch again the next time they are played.')).toBeInTheDocument()
  })

  it('disables clearing when all matching files are saved or pinned until the switch is turned on, and reports errors in the dialog', async () => {
    const MB = 1024 ** 2
    const usage = {
      cachedFiles: 12, cachedBytes: 120 * MB, pinnedFiles: 12, pinnedBytes: 120 * MB,
      lossyFiles: 12, lossyBytes: 120 * MB, lossyPinnedFiles: 12, lossyPinnedBytes: 120 * MB, limitBytes: 0,
    }
    const onClearCache = vi.fn(async () => { throw new ApiError(500, 'internal_error', 'Disk busy') })
    renderProviders({ usage, onClearCache })

    await userEvent.click(screen.getByRole('button', { name: 'Clear cache…' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/All 12 matching files are saved or pinned/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Clear cache' })).toBeDisabled()

    await userEvent.click(within(dialog).getByRole('switch', { name: 'Include saved and pinned files' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Clear 12 files' }))
    expect(await within(dialog).findByText('Disk busy')).toBeInTheDocument()
  })

  it('adjusts cache kept and clear descriptions when saved-music retention is off', async () => {
    const MB = 1024 ** 2
    const usage = {
      cachedFiles: 10, cachedBytes: 100 * MB, pinnedFiles: 4, pinnedBytes: 40 * MB,
      lossyFiles: 4, lossyBytes: 40 * MB, lossyPinnedFiles: 4, lossyPinnedBytes: 40 * MB, limitBytes: 0,
    }
    const props = renderProviders({ policy: { ...policy, keepSavedMusic: false }, usage })
    const toggle = screen.getByRole('switch', { name: 'Keep saved music in cache' })
    expect(toggle).not.toBeChecked()
    await userEvent.click(toggle)
    expect(props.onSavePolicy).toHaveBeenCalledWith({ keepSavedMusic: true })

    const cache = screen.getByRole('heading', { name: 'Cache' }).closest('section')!
    expect(within(cache).getByText('In a queue, or played in the last day')).toBeInTheDocument()

    await userEvent.click(within(cache).getByRole('button', { name: 'Clear cache…' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('switch', { name: 'Include pinned files' })).not.toBeChecked()
    expect(within(dialog).getByText(/All 4 matching files are pinned\. Turn on “Include pinned files”/)).toBeInTheDocument()
  })

  it('adds a provider, checking the secret first', async () => {
    const props = renderProviders({ providers: [] })
    expect(screen.getByText(/On-demand fetching is off/)).toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', { name: 'Add provider' })[0]!)
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Shelf')
    await userEvent.type(within(dialog).getByLabelText('Address'), 'http://shelf.lan:4801')
    await userEvent.type(within(dialog).getByLabelText('Shared secret'), 'short')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }))
    expect(within(dialog).getByText('At least 8 characters')).toBeInTheDocument()
    expect(props.onCreate).not.toHaveBeenCalled()
    await userEvent.type(within(dialog).getByLabelText('Shared secret'), ' and longer')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }))
    expect(props.onCreate).toHaveBeenCalledWith({ name: 'Shelf', baseUrl: 'http://shelf.lan:4801', secret: 'short and longer', priority: 0, enabled: true })
    expect(await screen.findByText('Added Shelf. Missing music can now play on demand.')).toBeInTheDocument()
  })

  it('says a provider added did not answer yet, with why', async () => {
    renderProviders({ providers: [], onCreate: vi.fn(async () => ({ ...provider, lastError: 'connect ECONNREFUSED' })) })
    await userEvent.click(screen.getAllByRole('button', { name: 'Add provider' })[0]!)
    const dialog = await screen.findByRole('dialog')
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Shelf')
    await userEvent.type(within(dialog).getByLabelText('Address'), 'http://shelf.lan:4801')
    await userEvent.type(within(dialog).getByLabelText('Shared secret'), 'long enough secret')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }))
    expect(await screen.findByText('Added Shelf. It did not answer yet: connect ECONNREFUSED')).toBeInTheDocument()
  })

  it('says on the provider\'s row why it could not be turned off', async () => {
    renderProviders({ onUpdate: vi.fn(async () => { throw new ApiError(409, 'conflict', 'The provider is busy') }) })
    const card = screen.getByRole('listitem', { name: 'Shelf' })
    await userEvent.click(within(card).getByRole('switch', { name: 'Enable Shelf' }))
    expect(await within(card).findByText('The provider is busy')).toBeInTheDocument()
  })

  it('edits without touching the secret unless a new one is typed', async () => {
    const props = renderProviders()
    await userEvent.click(screen.getByRole('button', { name: 'More options for Shelf' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit…' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('Shared secret')).toHaveValue('')
    await userEvent.clear(within(dialog).getByLabelText('Name'))
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Attic')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(props.onUpdate).toHaveBeenCalledWith(provider.id, { name: 'Attic', baseUrl: provider.baseUrl, priority: 0 })
  })

  it('tests the connection and shows what the provider reports, or why it failed', async () => {
    const onTest = vi.fn(async () => provider)
    renderProviders({ onTest })
    const card = screen.getByRole('listitem', { name: 'Shelf' })
    expect(within(card).getByText('Shelf service')).toBeInTheDocument()
    expect(within(card).getByText('single songs, whole albums')).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Test connection' }))
    expect(await within(card).findByText('Connected. It calls itself “Shelf service”.')).toBeInTheDocument()
    onTest.mockResolvedValueOnce({ ...provider, lastError: 'connect ECONNREFUSED' })
    await userEvent.click(within(card).getByRole('button', { name: 'Test connection' }))
    expect(await within(card).findByText('Could not connect: connect ECONNREFUSED')).toBeInTheDocument()
    onTest.mockRejectedValueOnce(new ApiError(0, 'network', 'offline'))
    await userEvent.click(within(card).getByRole('button', { name: 'Test connection' }))
    expect(await within(card).findByText('Could not connect: Can’t reach the server. Check your connection and try again.')).toBeInTheDocument()
  })

  it('offers to retry the tracks a provider could not supply, with how many', async () => {
    const props = renderProviders({ providers: [{ ...provider, unavailableTracks: 146, capabilities: { ...provider.capabilities!, version: '2.4.1' } }] })
    const card = screen.getByRole('listitem', { name: 'Shelf' })
    expect(within(card).getByText(/146 tracks are unavailable because it could not supply them/)).toBeInTheDocument()
    expect(within(card).getByText('Shelf service 2.4.1')).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Retry unavailable tracks (146)' }))
    expect(props.onClearMisses).toHaveBeenCalledWith(provider.id)
    expect(await within(card).findByText(/Retrying 0 tracks\. They play on demand again, and Shelf is asked for them/)).toBeInTheDocument()
  })

  it('shows no retry while nothing is unavailable', () => {
    renderProviders()
    expect(screen.queryByRole('button', { name: /Retry unavailable tracks/ })).not.toBeInTheDocument()
  })

  it('says when a provider is failing, since when and why', () => {
    const since = new Date()
    since.setHours(12, 40, 0, 0)
    const error = 'The provider failed: sign-in was refused. Check the credentials and try again.'
    renderProviders({ providers: [{ ...provider, lastError: error, failingSince: since.toISOString() }] })
    const card = screen.getByRole('listitem', { name: 'Shelf' })
    expect(within(card).getByText('Failing')).toBeInTheDocument()
    const alert = within(card).getByRole('alert')
    expect(alert).toHaveTextContent('Fetches have failed since 12:40 PM')
    expect(alert).toHaveTextContent(`Last error: ${error}`)
  })

  it('says priced offers are ignored, and lists failed requests with their error', () => {
    renderProviders()
    expect(screen.getByText(/Offers that come with a price are ignored in this version/)).toBeInTheDocument()
    const requests = screen.getByRole('list', { name: 'Requests' })
    expect(within(requests).getByText('The provider failed: gone')).toBeInTheDocument()
    expect(within(requests).getByText('Failed')).toBeInTheDocument()
  })

  it('saves the Dolby Atmos policy', async () => {
    const props = renderProviders()
    const toggle = screen.getByRole('switch', { name: 'Also fetch Dolby Atmos' })
    expect(toggle).not.toBeChecked()
    await userEvent.click(toggle)
    expect(props.onSavePolicy).toHaveBeenCalledWith({ fetchDolbyAtmos: true })
  })

  it('labels requests by tier and supports older job records', () => {
    renderProviders({ jobs: [
      job,
      { ...job, id: id(4), tier: 'dolby_atmos' },
      { ...job, id: id(5), tier: 'lossless' },
      { ...job, id: id(6), tier: 'lossy' },
      { ...job, id: id(7), tier: 'hi_res_lossless' },
      { ...job, id: id(8), tier: null, spatial: 'dolby_atmos' },
    ] })
    const requests = screen.getByRole('list', { name: 'Requests' })
    const rows = within(requests).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Song · Shelf')
    for (const [index, label] of ['Dolby Atmos', 'Lossless', 'Lossy', 'Hi-Res Lossless', 'Dolby Atmos'].entries()) {
      expect(rows[index + 1]).toHaveTextContent(`Song · ${label} · Shelf`)
    }
  })

  it('saves the delivery address, and empties it back to automatic', async () => {
    const props = renderProviders()
    const field = screen.getByLabelText('Delivery address')
    await userEvent.type(field, 'nonsense{Enter}')
    expect(screen.getByText('Invalid URL')).toBeInTheDocument()
    await userEvent.clear(field)
    await userEvent.type(field, 'http://squirmy:4747{Enter}')
    expect(props.onSavePolicy).toHaveBeenCalledWith({ deliveryBaseUrl: 'http://squirmy:4747' })
  })
})

const folderAdapter: AcquisitionCatalogItem = {
  id: 'cold-storage', name: 'Music folder', summary: 'Plays music from a folder outside the library.',
  settings: [
    { key: 'folder', label: 'Folder', type: 'folder', required: true, help: 'The folder with the music files. It is only read.' },
    { key: 'rescanMinutes', label: 'Look for new files every', type: 'number', required: false, default: 60, min: 0, max: 10080, unit: 'minutes' },
  ],
}
const everyField: ProviderSettingField[] = [
  { key: 'account', label: 'Account', type: 'text', required: true, placeholder: 'you@example.com' },
  { key: 'token', label: 'Access token', type: 'secret', required: true, help: 'From the account page.' },
  { key: 'folder', label: 'Folder', type: 'folder', required: true },
  { key: 'limit', label: 'At most', type: 'number', required: false, default: 4, min: 1, max: 8, unit: 'at once' },
  { key: 'lossless', label: 'Lossless only', type: 'boolean', required: false, default: true, help: 'Skips lossy files.' },
  { key: 'region', label: 'Region', type: 'select', required: false, options: [{ value: 'eu', label: 'Europe' }, { value: 'us', label: 'United States' }] },
]
const everyFieldAdapter: AcquisitionCatalogItem = { id: 'everything', name: 'Everything', summary: 'One field of each type.', settings: everyField }
const managedProvider: AcquisitionProvider = {
  ...provider, id: id(20), name: 'Music folder', baseUrl: 'http://127.0.0.1:51734',
  managed: { adapterId: 'cold-storage', state: 'running', error: null },
  settings: { fields: folderAdapter.settings, values: { folder: '/srv/archive', rescanMinutes: 60 }, configured: true },
}
const refused = (fields: Record<string, string>, message = 'The settings were refused') => new ApiError(422, 'provider_settings_rejected', message, { fields })

const openAdd = async () => {
  await userEvent.click(screen.getAllByRole('button', { name: 'Add provider' })[0]!)
  return screen.findByRole('dialog')
}
const openEdit = async (name: string) => {
  await userEvent.click(screen.getByRole('button', { name: `More options for ${name}` }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit…' }))
  return screen.findByRole('dialog')
}

describe('adding a provider with adapters to choose from', () => {
  it('opens on the custom provider form when the server offers no adapters', async () => {
    renderProviders({ providers: [], catalog: [] })
    expect(screen.getByText('On-demand fetching is off. Add a provider by its address and the shared secret you gave it.')).toBeInTheDocument()
    expect(screen.getByText(/^A provider is a separate service you run/)).toBeInTheDocument()
    const dialog = await openAdd()
    expect(within(dialog).getByRole('heading', { name: 'Add a provider' })).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Address')).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /Custom provider/ })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Back' })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  })

  it('lists the adapters and the custom provider, and goes back from either form', async () => {
    renderProviders({ providers: [], catalog: [folderAdapter, everyFieldAdapter] })
    let dialog = await openAdd()
    expect(within(dialog).getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Music folderPlays music from a folder outside the library.',
      'EverythingOne field of each type.',
      'Custom providerA service you run, added by its address and shared secret.',
    ])
    await userEvent.click(within(dialog).getByRole('button', { name: /Custom provider/ }))
    dialog = await screen.findByRole('dialog', { name: 'Add a custom provider' })
    expect(within(dialog).getByLabelText('Shared secret')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Back' }))
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Music folder/ }))
    dialog = await screen.findByRole('dialog', { name: 'Add Music folder' })
    expect(within(dialog).getByText('Plays music from a folder outside the library.')).toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Address')).not.toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Shared secret')).not.toBeInTheDocument()
  })

  it('adds a custom provider through the choice as before', async () => {
    const props = renderProviders({ providers: [], catalog: [folderAdapter] })
    const dialog = await openAdd()
    await userEvent.click(within(dialog).getByRole('button', { name: /Custom provider/ }))
    await userEvent.type(screen.getByLabelText('Name'), 'Shelf')
    await userEvent.type(screen.getByLabelText('Address'), 'http://shelf.lan:4801')
    await userEvent.type(screen.getByLabelText('Shared secret'), 'long enough secret')
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add provider' }))
    expect(props.onCreate).toHaveBeenCalledWith({ name: 'Shelf', baseUrl: 'http://shelf.lan:4801', secret: 'long enough secret', priority: 0, enabled: true })
  })

  it('adds an adapter with the folder on screen and its defaults', async () => {
    const props = renderProviders({ providers: [], catalog: [folderAdapter], onCreate: vi.fn(async () => managedProvider) })
    await userEvent.click(within(await openAdd()).getByRole('button', { name: /Music folder/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Add Music folder' })
    expect(within(dialog).getByText('The folder with the music files. It is only read.')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Look for new files every')).toHaveValue(60)
    expect(within(dialog).getByText('minutes')).toBeInTheDocument()
    // The server's home folder is listed first; opening a folder makes it the one saved.
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Music' }))
    await waitFor(() => expect(within(dialog).getByLabelText('Folder path')).toHaveValue('/home/alex/Music'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }))
    expect(props.onCreate).toHaveBeenCalledWith({ adapterId: 'cold-storage', settings: { folder: '/home/alex/Music', rescanMinutes: 60 } })
    expect(await screen.findByText('Added Music folder. Missing music can now play on demand.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('draws a control for each field type and sends what they hold', async () => {
    const props = renderProviders({ providers: [], catalog: [everyFieldAdapter], onCreate: vi.fn(async () => managedProvider) })
    await userEvent.click(within(await openAdd()).getByRole('button', { name: /Everything/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Add Everything' })
    await waitFor(() => expect(within(dialog).getByLabelText('Folder path')).toHaveValue('/home/alex'))

    // Required fields are checked before anything is asked of the server.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }))
    expect(within(dialog).getAllByText('Required')).toHaveLength(2)
    expect(props.onCreate).not.toHaveBeenCalled()

    expect(within(dialog).getByLabelText('Account')).toHaveAttribute('placeholder', 'you@example.com')
    await userEvent.type(within(dialog).getByLabelText('Account'), ' alex ')
    expect(within(dialog).getByLabelText('Access token')).toHaveAttribute('type', 'password')
    expect(within(dialog).getByText('From the account page.')).toBeInTheDocument()
    await userEvent.type(within(dialog).getByLabelText('Access token'), 'hunter2')

    const limit = within(dialog).getByLabelText('At most')
    expect(limit).toHaveValue(4)
    await userEvent.clear(limit)
    await userEvent.type(limit, '9')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }))
    expect(within(dialog).getByText('At most 8')).toBeInTheDocument()
    await userEvent.clear(limit)
    await userEvent.type(limit, '2')

    const lossless = within(dialog).getByRole('switch', { name: 'Lossless only' })
    expect(lossless).toBeChecked()
    expect(within(dialog).getByText('Skips lossy files.')).toBeInTheDocument()
    await userEvent.click(lossless)

    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Region' }))
    await userEvent.click(await screen.findByRole('option', { name: 'United States' }))

    await userEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }))
    expect(props.onCreate).toHaveBeenCalledWith({
      adapterId: 'everything',
      settings: { account: 'alex', token: 'hunter2', folder: '/home/alex', limit: 2, lossless: false, region: 'us' },
    })
  })

  it('leaves out what was left unset', async () => {
    const props = renderProviders({ providers: [], catalog: [everyFieldAdapter], onCreate: vi.fn(async () => managedProvider) })
    await userEvent.click(within(await openAdd()).getByRole('button', { name: /Everything/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Add Everything' })
    await waitFor(() => expect(within(dialog).getByLabelText('Folder path')).toHaveValue('/home/alex'))
    await userEvent.type(within(dialog).getByLabelText('Account'), 'alex')
    await userEvent.type(within(dialog).getByLabelText('Access token'), 'hunter2')
    await userEvent.clear(within(dialog).getByLabelText('At most'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }))
    expect(props.onCreate).toHaveBeenCalledWith({ adapterId: 'everything', settings: { account: 'alex', token: 'hunter2', folder: '/home/alex', lossless: true } })
  })

  it('shows what the adapter refused under its field and keeps the dialog', async () => {
    const onCreate = vi.fn(async () => { throw refused({ folder: 'This folder does not exist' }, 'The folder does not exist') })
    renderProviders({ providers: [], catalog: [folderAdapter], onCreate })
    await userEvent.click(within(await openAdd()).getByRole('button', { name: /Music folder/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Add Music folder' })
    const path = within(dialog).getByLabelText('Folder path')
    await waitFor(() => expect(path).toHaveValue('/home/alex'))
    await userEvent.clear(path)
    await userEvent.type(path, '/srv/nowhere{Enter}')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }))
    expect(onCreate).toHaveBeenCalledWith({ adapterId: 'cold-storage', settings: { folder: '/srv/nowhere', rescanMinutes: 60 } })
    expect(await within(dialog).findByText('This folder does not exist')).toBeInTheDocument()
    // The field says it; the summary is not repeated above the buttons.
    expect(within(dialog).queryByText('The folder does not exist')).not.toBeInTheDocument()
    expect(screen.queryByText(/^Added/)).not.toBeInTheDocument()
    // Choosing another folder clears it.
    await userEvent.clear(path)
    await userEvent.type(path, '/srv/music{Enter}')
    await waitFor(() => expect(within(dialog).queryByText('This folder does not exist')).not.toBeInTheDocument())
  })

  it('says a refusal that names no field, and any other failure, above the buttons', async () => {
    const onCreate = vi.fn(async () => { throw refused({}, 'The disk is not mounted') })
    renderProviders({ providers: [], catalog: [folderAdapter], onCreate })
    await userEvent.click(within(await openAdd()).getByRole('button', { name: /Music folder/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Add Music folder' })
    await waitFor(() => expect(within(dialog).getByLabelText('Folder path')).toHaveValue('/home/alex'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The disk is not mounted')
    onCreate.mockRejectedValueOnce(new ApiError(502, 'adapter_start_failed', 'The adapter did not start: it exited'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The adapter did not start: it exited')
  })

  it('cannot be left while the adapter starts', async () => {
    let finish!: (provider: AcquisitionProvider) => void
    const onCreate = vi.fn(() => new Promise<AcquisitionProvider>(resolve => { finish = resolve }))
    renderProviders({ providers: [], catalog: [folderAdapter], onCreate })
    await userEvent.click(within(await openAdd()).getByRole('button', { name: /Music folder/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Add Music folder' })
    await waitFor(() => expect(within(dialog).getByLabelText('Folder path')).toHaveValue('/home/alex'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add provider' }))
    expect(await within(dialog).findByText('Starting Music folder. This can take a few seconds.')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Add provider' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Back' })).toBeDisabled()
    expect(within(dialog).getByLabelText('Look for new files every')).toBeDisabled()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.getByRole('dialog', { name: 'Add Music folder' })).toBeInTheDocument()
    finish(managedProvider)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})

describe('editing a provider with settings', () => {
  const custom: AcquisitionProvider = {
    ...provider,
    settings: { fields: everyField, values: { account: 'alex', token: true, folder: '/srv/music', limit: 2, lossless: false, region: 'eu' }, configured: true },
  }

  it('offers no address or secret for a provider the desktop app runs, and leaves untouched settings alone', async () => {
    const props = renderProviders({ providers: [managedProvider] })
    const dialog = await openEdit('Music folder')
    expect(within(dialog).queryByLabelText('Address')).not.toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Shared secret')).not.toBeInTheDocument()
    await waitFor(() => expect(within(dialog).getByLabelText('Folder path')).toHaveValue('/srv/archive'))
    await userEvent.clear(within(dialog).getByLabelText('Name'))
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Archive')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(props.onUpdate).toHaveBeenCalledWith(managedProvider.id, { name: 'Archive', priority: 0 })
  })

  it('saves a changed folder with every other value', async () => {
    const props = renderProviders({ providers: [managedProvider] })
    const dialog = await openEdit('Music folder')
    const path = within(dialog).getByLabelText('Folder path')
    await userEvent.clear(path)
    await userEvent.type(path, '/srv/other{Enter}')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(props.onUpdate).toHaveBeenCalledWith(managedProvider.id, { name: 'Music folder', priority: 0, settings: { folder: '/srv/other', rescanMinutes: 60 } })
  })

  it('gives a custom provider the same form, and keeps a stored secret that was not typed over', async () => {
    const props = renderProviders({ providers: [custom] })
    const dialog = await openEdit('Shelf')
    expect(within(dialog).getByLabelText('Address')).toHaveValue(custom.baseUrl)
    const token = within(dialog).getByLabelText('Access token')
    expect(token).toHaveValue('')
    expect(token).toHaveAttribute('placeholder', '••••••••')
    expect(within(dialog).getAllByText('Saved and never shown. Type a new one to replace it.')).toHaveLength(2)
    expect(within(dialog).getByLabelText('Account')).toHaveValue('alex')
    expect(within(dialog).getByLabelText('At most')).toHaveValue(2)
    expect(within(dialog).getByRole('switch', { name: 'Lossless only' })).not.toBeChecked()
    expect(within(dialog).getByRole('combobox', { name: 'Region' })).toHaveTextContent('Europe')

    await userEvent.click(within(dialog).getByRole('switch', { name: 'Lossless only' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(props.onUpdate).toHaveBeenCalledWith(custom.id, {
      name: 'Shelf', baseUrl: custom.baseUrl, priority: 0,
      settings: { account: 'alex', folder: '/srv/music', limit: 2, lossless: true, region: 'eu' },
    })
  })

  it('sends a secret that was typed, and unsets a choice set back to none', async () => {
    const props = renderProviders({ providers: [custom] })
    const dialog = await openEdit('Shelf')
    await userEvent.type(within(dialog).getByLabelText('Access token'), 'a new token')
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Region' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Not set' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(props.onUpdate).toHaveBeenCalledWith(custom.id, {
      name: 'Shelf', baseUrl: custom.baseUrl, priority: 0,
      settings: { account: 'alex', token: 'a new token', folder: '/srv/music', limit: 2, lossless: false },
    })
  })

  it('shows a refused save under its fields and keeps the dialog', async () => {
    const onUpdate = vi.fn(async () => { throw refused({ account: 'No such account', token: 'The token was not accepted' }) })
    renderProviders({ providers: [custom], onUpdate })
    const dialog = await openEdit('Shelf')
    await userEvent.type(within(dialog).getByLabelText('Access token'), 'a wrong token')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByText('No such account')).toBeInTheDocument()
    expect(within(dialog).getByText('The token was not accepted')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Account')).toHaveAttribute('aria-invalid', 'true')
    expect(within(dialog).queryByText('The settings were refused')).not.toBeInTheDocument()
  })

  it('says a provider waits for its settings, leads to the form, and saves them as they stand', async () => {
    const waiting: AcquisitionProvider = { ...managedProvider, settings: { ...managedProvider.settings!, configured: false } }
    const props = renderProviders({ providers: [waiting] })
    const card = screen.getByRole('listitem', { name: 'Music folder' })
    expect(within(card).getByText('Waiting for its settings. It supplies nothing until they are saved.')).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Edit…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit Music folder' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(props.onUpdate).toHaveBeenCalledWith(waiting.id, { name: 'Music folder', priority: 0, settings: { folder: '/srv/archive', rescanMinutes: 60 } })
  })
})

describe('a provider the desktop app runs', () => {
  const inState = (state: 'starting' | 'running' | 'stopped' | 'error', error: string | null = null): AcquisitionProvider => ({ ...managedProvider, managed: { adapterId: 'cold-storage', state, error } })

  it('shows no address, and nothing about its state while it runs', () => {
    renderProviders({ providers: [managedProvider, provider], onRestart: vi.fn(async () => managedProvider) })
    const card = screen.getByRole('listitem', { name: 'Music folder' })
    expect(within(card).queryByText(managedProvider.baseUrl)).not.toBeInTheDocument()
    expect(within(card).queryByText(/Starting|Stopped|Not running|Waiting for its settings/)).not.toBeInTheDocument()
    expect(within(card).getByText(/^Answered/)).toBeInTheDocument()
    expect(within(card).getByRole('switch', { name: 'Enable Music folder' })).toBeChecked()
    expect(within(card).getByText('Shelf service')).toBeInTheDocument()
    // A custom provider keeps its address and has nothing to restart.
    const other = screen.getByRole('listitem', { name: 'Shelf' })
    expect(within(other).getByText(provider.baseUrl)).toBeInTheDocument()
  })

  it('offers restart in its menu only', async () => {
    const onRestart = vi.fn(async () => managedProvider)
    renderProviders({ providers: [managedProvider, provider], onRestart })
    await userEvent.click(screen.getByRole('button', { name: 'More options for Shelf' }))
    expect(await screen.findByRole('menuitem', { name: 'Edit…' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Restart' })).not.toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: 'More options for Music folder' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Restart' }))
    expect(onRestart).toHaveBeenCalledWith(managedProvider.id)
    expect(await within(screen.getByRole('listitem', { name: 'Music folder' })).findByText('Restarted Music folder.')).toBeInTheDocument()
  })

  it('says it is starting', () => {
    renderProviders({ providers: [inState('starting')] })
    const card = screen.getByRole('listitem', { name: 'Music folder' })
    expect(within(card).getByText('Starting…')).toBeInTheDocument()
    expect(within(card).queryByText(/^Answered/)).not.toBeInTheDocument()
  })

  it('says it is stopped and restarts it from there', async () => {
    const onRestart = vi.fn(async () => managedProvider)
    renderProviders({ providers: [inState('stopped')], onRestart })
    const card = screen.getByRole('listitem', { name: 'Music folder' })
    expect(within(card).getByText('Stopped. It supplies nothing until it is started again.')).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Restart' }))
    expect(onRestart).toHaveBeenCalledWith(managedProvider.id)
  })

  it('says why it is not running, and why a restart failed', async () => {
    const onRestart = vi.fn(async () => { throw new ApiError(502, 'adapter_start_failed', 'The adapter did not start: exit status 1') })
    renderProviders({ providers: [inState('error', 'It exited five times in a row: exit status 1')], onRestart })
    const card = screen.getByRole('listitem', { name: 'Music folder' })
    const alert = within(card).getByRole('alert')
    expect(alert).toHaveTextContent('Not running')
    expect(alert).toHaveTextContent('It exited five times in a row: exit status 1')
    await userEvent.click(within(alert).getByRole('button', { name: 'Restart' }))
    expect(await within(card).findByText('The adapter did not start: exit status 1')).toBeInTheDocument()
  })

  it('shows it restarting until the desktop app answers', async () => {
    let finish!: (provider: AcquisitionProvider) => void
    renderProviders({ providers: [inState('stopped')], onRestart: vi.fn(() => new Promise<AcquisitionProvider>(resolve => { finish = resolve })) })
    const card = screen.getByRole('listitem', { name: 'Music folder' })
    await userEvent.click(within(card).getByRole('button', { name: 'Restart' }))
    expect(await within(card).findByText('Restarting…')).toBeInTheDocument()
    expect(within(card).queryByText(/^Stopped/)).not.toBeInTheDocument()
    finish(managedProvider)
    await waitFor(() => expect(within(card).queryByText('Restarting…')).not.toBeInTheDocument())
  })

  it('deletes with the same confirmation', async () => {
    const props = renderProviders({ providers: [managedProvider] })
    await userEvent.click(screen.getByRole('button', { name: 'More options for Music folder' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete provider…' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete Music folder?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete provider' }))
    expect(props.onDelete).toHaveBeenCalledWith(managedProvider.id)
  })
})

describe('a provider whose music is part of the collection', () => {
  const holds = { ...provider.capabilities!, holdings: { revision: 'r1' } }
  const off: AcquisitionProvider = { ...provider, capabilities: holds, collection: { ...provider.collection, supported: true } }
  const collecting = (collection: Partial<AcquisitionProvider['collection']>, rest: Partial<AcquisitionProvider> = {}): AcquisitionProvider =>
    ({ ...off, ...rest, collection: { ...off.collection, enabled: true, state: 'synced', items: 1204, lastSyncedAt: new Date(Date.now() - 5 * 60_000).toISOString(), ...collection } })
  const option = () => within(screen.getByRole('listitem', { name: 'Shelf' })).getByRole('switch', { name: 'Include in collection' })

  it('offers nothing new for a provider that cannot list what it holds', () => {
    renderProviders()
    expect(screen.queryByText('Include in collection')).not.toBeInTheDocument()
  })

  it('says what including does, and turns it on at once', async () => {
    const props = renderProviders({ providers: [off] })
    const card = screen.getByRole('listitem', { name: 'Shelf' })
    expect(within(card).getByText('Everything it holds appears in the collection and is fetched when played.')).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Sync now' })).not.toBeInTheDocument()
    await userEvent.click(option())
    expect(props.onUpdate).toHaveBeenCalledWith(provider.id, { includeInCollection: true })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('says under the option why it could not be turned on', async () => {
    renderProviders({ providers: [off], onUpdate: vi.fn(async () => { throw new ApiError(409, 'provider_has_no_holdings', 'This provider cannot list what it holds, so it cannot be part of the collection') }) })
    await userEvent.click(option())
    expect(await within(screen.getByRole('listitem', { name: 'Shelf' })).findByText(/cannot list what it holds/)).toBeInTheDocument()
  })

  it('shows how many tracks are in, when it last synced, and syncs again', async () => {
    const props = renderProviders({ providers: [collecting({})] })
    const card = screen.getByRole('listitem', { name: 'Shelf' })
    expect(option()).toBeChecked()
    expect(within(card).getByText('1,204 tracks · synced 5 minutes ago')).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Sync now' }))
    expect(props.onSyncHoldings).toHaveBeenCalledWith(provider.id)
  })

  it('shows a sync running with its count so far, and no second sync', () => {
    renderProviders({ providers: [collecting({ state: 'syncing', items: 240, lastSyncedAt: null })] })
    const card = screen.getByRole('listitem', { name: 'Shelf' })
    expect(within(card).getByText('Syncing… 240 tracks so far')).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Sync now' })).not.toBeInTheDocument()
  })

  it('says why the last sync failed, keeps what it had, and can sync again', async () => {
    const props = renderProviders({ providers: [collecting({ state: 'error', error: 'connect ECONNREFUSED' })] })
    const card = screen.getByRole('listitem', { name: 'Shelf' })
    expect(within(card).getByText('1,204 tracks · synced 5 minutes ago')).toBeInTheDocument()
    expect(within(card).getByText('Sync failed: connect ECONNREFUSED')).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: 'Sync now' }))
    expect(props.onSyncHoldings).toHaveBeenCalled()
  })

  it('says a provider turned off keeps its music listed but does not play it', () => {
    renderProviders({ providers: [collecting({}, { enabled: false })] })
    const card = screen.getByRole('listitem', { name: 'Shelf' })
    expect(within(card).getByText('1,204 tracks. They do not play while it is turned off.')).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Sync now' })).not.toBeInTheDocument()
  })

  it('asks before turning it off, in plain words, and turns it off only when confirmed', async () => {
    const props = renderProviders({ providers: [collecting({})] })
    await userEvent.click(option())
    let dialog = await screen.findByRole('dialog', { name: 'Remove Shelf from the collection?' })
    expect(dialog).toHaveTextContent('Its music leaves the collection. Songs already fetched stay in the cache until it makes room for newer songs.')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(props.onUpdate).not.toHaveBeenCalled()
    await userEvent.click(option())
    dialog = await screen.findByRole('dialog', { name: 'Remove Shelf from the collection?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove from collection' }))
    expect(props.onUpdate).toHaveBeenCalledWith(provider.id, { includeInCollection: false })
  })

  it('shows its music being taken out after it was turned off', () => {
    renderProviders({ providers: [collecting({ enabled: false, state: 'removing', lastSyncedAt: null })] })
    expect(option()).not.toBeChecked()
    expect(within(screen.getByRole('listitem', { name: 'Shelf' })).getByText('Removing 1,204 tracks from the collection…')).toBeInTheDocument()
  })

  it('still offers to turn it off for a provider that stopped listing what it holds', () => {
    renderProviders({ providers: [collecting({ supported: false, state: 'error', error: 'The provider no longer lists what it holds' }, { capabilities: provider.capabilities })] })
    expect(option()).toBeChecked()
    expect(screen.getByText('Sync failed: The provider no longer lists what it holds')).toBeInTheDocument()
  })

  it('says deleting a provider in the collection takes its music out', async () => {
    renderProviders({ providers: [collecting({})] })
    await userEvent.click(screen.getByRole('button', { name: 'More options for Shelf' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete provider…' }))
    expect(await screen.findByRole('dialog', { name: 'Delete Shelf?' })).toHaveTextContent('The server stops asking it for music, and its music leaves the collection.')
  })
})

describe('wantlist setting', () => {
  it('turns the wantlist on from General', async () => {
    const onSave = vi.fn(async () => {})
    renderWithApp(<ServerSettingsAdmin settings={serverSettings as ServerSettings} managedRoots={[managed]} onSave={onSave} status="idle" onTestSso={vi.fn()} />)
    const toggle = screen.getByRole('switch', { name: 'Wantlist' })
    expect(toggle).not.toBeChecked()
    await userEvent.click(toggle)
    expect(onSave).toHaveBeenCalledWith({ wantlistEnabled: true })
  })

  it('says under the setting why the server refused a switch', async () => {
    const onSave = vi.fn(async () => { throw new ApiError(500, 'internal_error', 'The settings could not be saved') })
    renderWithApp(<ServerSettingsAdmin settings={serverSettings as ServerSettings} managedRoots={[managed]} onSave={onSave} status="idle" onTestSso={vi.fn()} />)
    await userEvent.click(screen.getByRole('switch', { name: 'Wantlist' }))
    expect(await screen.findByText('The settings could not be saved')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Wantlist' })).not.toBeChecked()
  })

  it('changes the 3-way file downloads setting from General', async () => {
    const onSave = vi.fn(async () => {})
    renderWithApp(<ServerSettingsAdmin settings={serverSettings as ServerSettings} managedRoots={[managed]} onSave={onSave} status="idle" onTestSso={vi.fn()} />)
    await userEvent.click(screen.getByRole('combobox', { name: 'File downloads' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Admins only' }))
    expect(onSave).toHaveBeenCalledWith({ fileDownloads: 'admins' })
  })
})

describe('single sign-on settings', () => {
  it('shows the callback address, saves the issuer, tests the provider and refuses passwords off before it works', async () => {
    const onSave = vi.fn(async (patch: object) => {
      if ('passwordLoginDisabled' in patch) throw new ApiError(409, 'sso_required', 'Turn password sign-in off once single sign-on is set up and you have signed in with it.')
    })
    const onTestSso = vi.fn(async () => ({ ok: false, issuer: null, message: 'Couldn’t load the provider’s configuration: 404' }))
    renderWithApp(<ServerSettingsAdmin settings={serverSettings as ServerSettings} managedRoots={[managed]} onSave={onSave} status="idle" onTestSso={onTestSso} />)
    expect(screen.getByLabelText('Callback address')).toHaveValue('https://music.example.com/api/v1/auth/sso/callback')
    await userEvent.type(screen.getByLabelText('Issuer URL'), 'https://auth.example.com{Enter}')
    expect(onSave).toHaveBeenCalledWith({ ssoIssuerUrl: 'https://auth.example.com' })
    await userEvent.click(screen.getByRole('button', { name: 'Test' }))
    expect(await screen.findByText('Couldn’t load the provider’s configuration: 404')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('switch', { name: 'Turn off password sign-in' }))
    expect(await screen.findByText(/once single sign-on is set up/)).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Turn off password sign-in' })).not.toBeChecked()
  })
})

describe('import settings', () => {
  it('shows why the server refused an inbox folder under the field', async () => {
    const onSave = vi.fn(async () => { throw new ApiError(400, 'inbox_not_found', 'The inbox folder does not exist') })
    renderWithApp(<ServerSettingsAdmin settings={serverSettings as ServerSettings} managedRoots={[managed]} onSave={onSave} status="idle" onTestSso={vi.fn()} />)
    await userEvent.type(screen.getByLabelText('Inbox folder'), '/srv/nowhere{Enter}')
    expect(onSave).toHaveBeenCalledWith({ inboxPath: '/srv/nowhere' })
    expect(await screen.findByText('The inbox folder does not exist')).toBeInTheDocument()
    expect(screen.getByLabelText('Inbox folder')).toHaveValue('/srv/nowhere')
  })
})
