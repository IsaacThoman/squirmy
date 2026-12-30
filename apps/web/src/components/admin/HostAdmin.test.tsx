import { ApiError } from '@squirmy/client-core'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { SetupLibraryView } from '@/components/auth/AuthViews'
import { FolderPicker } from '@/components/auth/FolderPicker'
import { fakeServices } from '@/test/fake-services'
import { renderWithApp } from '@/test/render'
import { BackupsAdmin } from './BackupsAdmin'
import { ConnectAdmin } from './ConnectAdmin'
import { HostAdmin } from './HostAdmin'
import { LogsAdmin } from './LogsAdmin'

describe('ConnectAdmin', () => {
  it('renders connection cards, Bonjour badge, and Docker remote access guidance when unsupervised', async () => {
    const { services } = fakeServices({ status: { supervised: false } })
    renderWithApp(<ConnectAdmin />, '/admin/connect', services)

    expect(await screen.findByText('Bonjour: advertising on LAN')).toBeInTheDocument()
    expect(screen.getByText('This computer')).toBeInTheDocument()
    expect(screen.getByText('Local network')).toBeInTheDocument()
    expect(screen.queryByAltText('QR code for This computer')).toBeNull()
    expect(screen.getByAltText('QR code for Local network')).toHaveAttribute('src', 'data:image/svg+xml;base64,PHN2Zy8+')
    expect(screen.getByText('http://localhost:4000')).toBeInTheDocument()
    expect(screen.getByText(/squirmy-relay connect/)).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Enable remote access' })).toBeNull()
  })

  it('shows Off badge on Remote access (Relay) when relay is disabled', async () => {
    const { services } = fakeServices({ status: { supervised: true } })
    renderWithApp(<ConnectAdmin />, '/admin/connect', services)

    expect(await screen.findByText('Off')).toBeInTheDocument()
    expect(screen.queryByText('Disconnected')).toBeNull()
  })

  it('renders supervised relay controls, traffic stats, claim form, and key rotation confirmation', async () => {
    const { services, api } = fakeServices({ status: { supervised: true } })
    api.admin.connect.mockResolvedValue({
      endpoints: [
        { kind: 'local', label: 'This computer', description: 'Local loopback', url: 'http://localhost:4000', qrSvg: 'data:image/svg+xml;base64,PHN2Zy8+' },
        { kind: 'public', label: 'Remote access', description: 'Reachable anywhere', url: 'https://studio.relay.example.com', qrSvg: 'data:image/svg+xml;base64,PHN2Zy8+' },
      ],
      bonjourEnabled: false,
      supervised: true,
      relayEnabled: true,
      relayUrl: 'https://relay.example.com',
      relaySlug: 'studio',
      relayPublicUrl: 'https://studio.relay.example.com',
      relayFingerprint: 'SHA256:abc123fingerprint',
      relayStatus: {
        state: 'connected',
        slug: 'studio',
        publicUrl: 'https://studio.relay.example.com',
        relayUrl: 'https://relay.example.com',
        activeConns: 2,
        bytesIn: 2048,
        bytesOut: 4096,
      },
    })

    renderWithApp(<ConnectAdmin />, '/admin/connect', services)

    expect(await screen.findByText('Bonjour off')).toBeInTheDocument()
    expect(screen.getByText('Connected')).toBeInTheDocument()
    expect(screen.getByDisplayValue('https://studio.relay.example.com')).toBeInTheDocument()
    expect(screen.getByText('SHA256:abc123fingerprint')).toBeInTheDocument()
    expect(screen.getByText(/can read everything that passes through it/i)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Reconnect now' }))
    expect(api.admin.hostRelayReconnect).toHaveBeenCalledTimes(1)

    await userEvent.click(screen.getByRole('switch', { name: 'Enable remote access' }))
    expect(api.admin.hostRelayToggle).toHaveBeenCalledWith({ enabled: false })

    // There is no default relay: an empty address is refused before anything is sent.
    const urlInput = screen.getByLabelText('Relay Server URL')
    await userEvent.clear(urlInput)
    await userEvent.click(screen.getByRole('button', { name: 'Claim & connect' }))
    expect(await screen.findByText(/relay server you run or trust/)).toBeInTheDocument()
    expect(api.admin.hostRelayRegister).not.toHaveBeenCalled()
    await userEvent.type(urlInput, 'https://relay.example.com')

    const slugInput = screen.getByLabelText('Address Slug')
    await userEvent.clear(slugInput)
    await userEvent.type(slugInput, 'my-library')
    await userEvent.click(screen.getByRole('button', { name: 'Claim & connect' }))
    expect(api.admin.hostRelayRegister).toHaveBeenCalledWith({
      relayUrl: 'https://relay.example.com',
      slug: 'my-library',
      token: undefined,
    })

    await userEvent.click(screen.getByRole('button', { name: 'Rotate key' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rotate key' }))
    expect(api.admin.hostRelayRotateKey).toHaveBeenCalledTimes(1)
  })
})

describe('HostAdmin', () => {
  it('shows a desktop-only empty state when unsupervised', async () => {
    const { services, api } = fakeServices({ status: { supervised: false } })
    renderWithApp(<HostAdmin />, '/admin/host', services)

    expect(await screen.findByText('Desktop tray app only')).toBeInTheDocument()
    expect(api.admin.hostStatus).not.toHaveBeenCalled()
  })

  it('shows local folder actions, saves preferences, and handles update checks', async () => {
    const { services, api } = fakeServices({ status: { supervised: true } })
    api.admin.hostCheckUpdates.mockResolvedValue({
      currentVersion: '0.9.0',
      latestVersion: '0.10.0',
      updateAvailable: true,
      changelog: 'Faster library scans and desktop backup support.',
      releasedAt: '2026-12-01T00:00:00.000Z',
      platform: 'darwin-arm64',
      assetAvailable: true,
      signatureValid: true,
    })

    renderWithApp(<HostAdmin />, '/admin/host', services)

    expect(await screen.findByText('Embedded PG17')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open data folder' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open logs folder' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Open data folder' }))
    expect(api.admin.hostOpenFolder).toHaveBeenCalledWith({ kind: 'data' })

    const portInput = screen.getByLabelText('Server port')
    await userEvent.clear(portInput)
    await userEvent.type(portInput, '4100')
    expect(screen.getByText(/briefly restart the server/i)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(api.admin.updateHostConfig).toHaveBeenCalledWith({ serverPort: 4100 })

    await userEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText('Squirmy v0.10.0')).toBeInTheDocument()
    expect(screen.getByText('Ed25519 signature verified')).toBeInTheDocument()
    expect(screen.getByText('Faster library scans and desktop backup support.')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Install & restart' }))
    expect(api.admin.hostInstallUpdate).toHaveBeenCalledWith({ version: '0.10.0' })
  })

  it('warns remote clients before restarting and hides local folder buttons', async () => {
    const { services, api } = fakeServices({ status: { supervised: true } })
    api.admin.hostStatus.mockResolvedValue({
      state: 'running',
      appVersion: '0.9.0',
      activeVersion: '0.9.0',
      serverPort: 4000,
      pgPort: 54329,
      usingExternalDb: false,
      bindLan: true,
      lanDiscovery: true,
      localUrl: 'http://localhost:4000',
      lanUrls: ['http://192.168.1.42:4000'],
      relayEnabled: true,
      relayStatus: { state: 'connected', publicUrl: 'https://studio.relay.example.com', activeConns: 1, bytesIn: 100, bytesOut: 200 },
      startAtLogin: true,
      preventSleep: true,
      diskUsage: { databaseBytes: 1024, assetsBytes: 2048, transcodesBytes: 4096, backupsBytes: 8192, totalBytes: 15360 },
      isLocalClient: false,
    })

    renderWithApp(<HostAdmin />, '/admin/host', services)

    expect(await screen.findByText('Embedded PG17')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open data folder' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open logs folder' })).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Restart server' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('You are connected remotely — restarting will briefly disconnect your session')

    await userEvent.click(within(dialog).getByRole('button', { name: 'Restart server' }))
    expect(api.admin.restartHost).toHaveBeenCalledTimes(1)
  })

  it('presents a clear message when checking for updates on an unsigned development build', async () => {
    const { services, api } = fakeServices({ status: { supervised: true } })
    api.admin.hostCheckUpdates.mockRejectedValue(
      new ApiError(502, 'update_check_failed', 'this build has no update signing key; install updates from a release build'),
    )
    renderWithApp(<HostAdmin />, '/admin/host', services)

    await userEvent.click(await screen.findByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText(/Automatic updates are unavailable in this development build/i)).toBeInTheDocument()
  })
})

describe('BackupsAdmin', () => {
  it('lists local backups with download and delete controls and creates a new backup', async () => {
    const { services, api } = fakeServices({ status: { supervised: true } })
    renderWithApp(<BackupsAdmin />, '/admin/backups', services)

    expect(await screen.findByText('squirmy-backup-2026-11-20.tar.gz')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Create backup' }))
    expect(api.admin.hostCreateBackup).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(/^Created backup squirmy-backup-2026-12-08/)).toBeInTheDocument()

    await userEvent.click(screen.getAllByRole('button', { name: 'Delete' })[1]!)
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('squirmy-backup-2026-11-20.tar.gz')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete backup' }))
    expect(api.admin.hostDeleteBackup).toHaveBeenCalledWith('squirmy-backup-2026-11-20.tar.gz')
  })

  it('requires confirmation before restoring an uploaded backup archive', async () => {
    const { services, api } = fakeServices({ status: { supervised: true } })
    renderWithApp(<BackupsAdmin />, '/admin/backups', services)

    expect(await screen.findByText('squirmy-backup-2026-11-20.tar.gz')).toBeInTheDocument()
    const fileInput = screen.getByLabelText('Backup archive (.tar.gz)')
    const archive = new File(['archive-bytes'], 'restore.tar.gz', { type: 'application/gzip' })
    await userEvent.upload(fileInput, archive)

    await userEvent.click(screen.getByRole('button', { name: 'Restore backup' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Restoring temporarily stops Squirmy')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Restore backup' }))
    expect(api.admin.hostRestoreBackup).toHaveBeenCalledWith(archive)
  })
})

describe('BackupsAdmin in Docker', () => {
  const unsupervised = { status: { supervised: false } }

  it('downloads only after the password, and says how to restore', async () => {
    const { services, api } = fakeServices(unsupervised)
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { hrefs.push(this.getAttribute('href')!) })
    const hrefs: string[] = []
    api.admin.hostBackupDownload.mockRejectedValueOnce(new ApiError(403, 'invalid_credentials', 'The current password is wrong'))
    renderWithApp(<BackupsAdmin />, '/admin/backups', services)

    await userEvent.click(await screen.findByRole('button', { name: 'Download' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('button', { name: 'Download' })).toBeDisabled()
    await userEvent.type(within(dialog).getByLabelText('Your password'), 'hunter2 hunter2{Enter}')
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
    expect(hrefs).toEqual([])

    await userEvent.click(within(dialog).getByRole('button', { name: 'Download' }))
    await waitFor(() => expect(hrefs).toEqual(['/api/v1/admin/host/backups/squirmy-backup-2026-11-20.tar.gz?token=1.test']))
    expect(api.admin.hostBackupDownload).toHaveBeenLastCalledWith('squirmy-backup-2026-11-20.tar.gz', { currentPassword: 'hunter2 hunter2' })
    clicked.mockRestore()

    expect(screen.getByText(/restore\.js --replace < squirmy-backup-2026-11-20\.tar\.gz/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore backup' })).toBeNull()
    expect(api.admin.hostStatus).not.toHaveBeenCalled()
  })

  it('shows a failed backup and that a key set by hand is left out', async () => {
    const { services, api } = fakeServices(unsupervised)
    api.admin.hostBackups.mockResolvedValue({ items: [], creating: false, error: 'pg_dump failed: no space left', includesSecret: false })
    renderWithApp(<BackupsAdmin />, '/admin/backups', services)
    expect(await screen.findByText(/The last backup failed. pg_dump failed: no space left/)).toBeInTheDocument()
    expect(screen.getByText(/SQUIRMY_SECRET is set on this server and is not in the archive/)).toBeInTheDocument()
  })

  it('keeps Create backup busy while the server makes one', async () => {
    const { services, api } = fakeServices(unsupervised)
    api.admin.hostBackups.mockResolvedValue({ items: [], creating: true, error: null, includesSecret: true })
    renderWithApp(<BackupsAdmin />, '/admin/backups', services)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create backup' })).toBeDisabled())
  })
})

describe('BackupsAdmin remote', () => {
  it('offers restore only on the computer running Squirmy', async () => {
    const { services, api } = fakeServices({ status: { supervised: true } })
    const local = await api.admin.hostStatus()
    api.admin.hostStatus.mockResolvedValue({ ...local, isLocalClient: false })
    renderWithApp(<BackupsAdmin />, '/admin/backups', services)

    expect(await screen.findByText(/Restoring is only available on the computer running Squirmy/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Backup archive (.tar.gz)')).toBeNull()
    expect(screen.getByRole('button', { name: 'Create backup' })).toBeEnabled()
  })
})

describe('LogsAdmin', () => {
  it('renders host logs, filters by source, and links to diagnostics bundle', async () => {
    const { services, api } = fakeServices({ status: { supervised: true } })
    renderWithApp(<LogsAdmin />, '/admin/logs', services)

    expect(await screen.findByText('Supervisor started')).toBeInTheDocument()
    expect(screen.getByText('[tray]')).toBeInTheDocument()
    expect(screen.getByText('[server]')).toBeInTheDocument()
    expect(screen.getByText('[postgres]')).toBeInTheDocument()
    expect(screen.getByText('[relay]')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Download diagnostics' })).toHaveAttribute('href', '/api/v1/admin/host/diagnostics')

    await userEvent.click(screen.getByRole('button', { name: 'Relay' }))
    expect(api.admin.hostLogs).toHaveBeenLastCalledWith({ source: 'relay', limit: 500 })
  })

  it('shows only the server’s own lines without the desktop app', async () => {
    const { services, api } = fakeServices({ status: { supervised: false } })
    api.admin.hostLogs.mockResolvedValue({ items: [{ timestamp: '2026-12-01T10:00:00Z', source: 'server', line: '[squirmy] running as all' }] })
    renderWithApp(<LogsAdmin />, '/admin/logs', services)
    expect(await screen.findByText('[squirmy] running as all')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Log source' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Download diagnostics' })).toBeNull()
  })

  it('offers filter chips for managed provider adapter:* log sources with a distinct color', async () => {
    const { services, api } = fakeServices({ status: { supervised: true } })
    api.admin.hostLogs.mockResolvedValue({
      items: [
        { timestamp: '2026-12-01T10:00:00Z', source: 'tray', line: 'Supervisor started' },
        { timestamp: '2026-12-01T10:00:02Z', source: 'adapter:cold-storage', line: 'Indexed 12 albums' },
      ],
    })
    renderWithApp(<LogsAdmin />, '/admin/logs', services)

    const adapterTag = await screen.findByText('[adapter:cold-storage]')
    expect(adapterTag).toHaveClass('text-fuchsia-600')

    const adapterChip = await screen.findByRole('button', { name: 'adapter:cold-storage' })
    await userEvent.click(adapterChip)
    expect(screen.getByText('Indexed 12 albums')).toBeInTheDocument()
    expect(screen.queryByText('Supervisor started')).toBeNull()
  })
})

describe('FolderPicker native picker', () => {
  const listing = { path: '/Users/alex', parent: '/Users', directories: [{ name: 'Music', path: '/Users/alex/Music' }] }

  it('hides the Choose folder button when onPickNative is omitted', () => {
    renderWithApp(<FolderPicker path="/Users/alex" listing={listing} onBrowse={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Choose folder…' })).toBeNull()
  })

  it('renders the Choose folder button when onPickNative is provided and calls it on click', async () => {
    const onPickNative = vi.fn()
    renderWithApp(<FolderPicker path="/Users/alex" listing={listing} onBrowse={vi.fn()} onPickNative={onPickNative} />)
    await userEvent.click(screen.getByRole('button', { name: 'Choose folder…' }))
    expect(onPickNative).toHaveBeenCalledTimes(1)
  })

  it('submits the typed path on the very first click of Add and scan without blur swallowing the click', async () => {
    const onAddFolder = vi.fn(async () => ({}))
    function Harness() {
      const [path, setPath] = useState<string>('/Users/alex')
      const [currentListing, setCurrentListing] = useState<typeof listing | undefined>(listing)
      return (
        <SetupLibraryView
          roots={[]}
          alreadyAdded={null}
          path={path}
          listing={currentListing}
          listingError={undefined}
          onBrowse={next => {
            setPath(next)
            // Simulate an in-flight folder query clearing listing on browse.
            setCurrentListing(undefined)
          }}
          onAddFolder={onAddFolder}
          onMakeManaged={vi.fn(async () => ({}))}
          onContinue={vi.fn()}
        />
      )
    }

    renderWithApp(<Harness />, '/setup/library')
    const input = screen.getByLabelText('Folder path')
    await userEvent.clear(input)
    await userEvent.type(input, '/Users/alex/test-music')
    await userEvent.click(screen.getByRole('button', { name: 'Add and scan' }))

    expect(onAddFolder).toHaveBeenCalledTimes(1)
    expect(onAddFolder).toHaveBeenCalledWith({
      name: 'Music',
      path: '/Users/alex/test-music',
      mode: 'read_only',
      watch: true,
    })
  })

  it('clears a stale typed draft when Choose folder picks a new path after a failed submit', async () => {
    const onAddFolder = vi.fn()
      .mockRejectedValueOnce(new Error('No such directory'))
      .mockResolvedValueOnce({})
    function Harness() {
      const [path, setPath] = useState<string>('/Users/alex')
      return (
        <SetupLibraryView
          roots={[]}
          alreadyAdded={null}
          path={path}
          listing={listing}
          listingError={undefined}
          onBrowse={setPath}
          onPickNative={() => setPath('/Users/alex/Music')}
          onAddFolder={onAddFolder}
          onMakeManaged={vi.fn(async () => ({}))}
          onContinue={vi.fn()}
        />
      )
    }

    renderWithApp(<Harness />, '/setup/library')
    const input = screen.getByLabelText('Folder path')
    await userEvent.clear(input)
    await userEvent.type(input, '/Users/alex/musci')
    await userEvent.click(screen.getByRole('button', { name: 'Add and scan' }))
    expect(onAddFolder).toHaveBeenNthCalledWith(1, {
      name: 'Music',
      path: '/Users/alex/musci',
      mode: 'read_only',
      watch: true,
    })

    await userEvent.click(screen.getByRole('button', { name: 'Choose folder…' }))
    await userEvent.click(screen.getByRole('button', { name: 'Add and scan' }))
    expect(onAddFolder).toHaveBeenNthCalledWith(2, {
      name: 'Music',
      path: '/Users/alex/Music',
      mode: 'read_only',
      watch: true,
    })
  })
})
