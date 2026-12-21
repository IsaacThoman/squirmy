import { ArrowUpRight, Server } from 'lucide-react'
import { useState } from 'react'
import { externalServerLabel } from '@/auth/external-url'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { FormError } from '@/components/ui/input'
import { Kbd, ProgressBar, Separator } from '@/components/ui/feedback'
import { Row } from '@/components/ui/section'
import { Switch } from '@/components/ui/switch'
import { useDesktop } from '@/desktop/context'
import { desktopBridge, desktopOs, openExternalUrl, type DesktopUpdateState } from '@/lib/desktop'
import { formatRelative } from '@/lib/format'

function updateMessage(update: DesktopUpdateState) {
  switch (update.status) {
    case 'idle': return update.upToDate ? 'You’re up to date.' : update.lastCheckedAt ? `Last checked ${formatRelative(update.lastCheckedAt)}` : undefined
    case 'checking': return 'Checking for updates…'
    case 'downloading': return 'Downloading' + (update.version ? ' ' + update.version : '') + (update.percent == null ? '…' : ` · ${Math.round(update.percent)}%`)
    case 'ready': return `${update.version} is ready to install.`
    case 'error': return update.kind === 'download' ? 'Download interrupted.' : 'Couldn’t check for updates.'
    case 'unsupported': return 'Updates are managed outside Squirmy.'
  }
}

const rowClass = '@min-[360px]:flex-row @min-[360px]:items-center @min-[360px]:justify-between @min-[360px]:[&>div]:self-auto'

function Updates() {
  const { clientVersion, updateState, setUpdateState } = useDesktop()!
  const [confirm, setConfirm] = useState(false)
  const bridge = desktopBridge()!
  const { status } = updateState
  const manualDownload = status === 'unsupported' && desktopOs() === 'win32'
  const install = () => bridge.updater.restartAndInstall()
  const run = async () => {
    if (status === 'ready') {
      const snapshot = await bridge.playback.getSnapshot()
      if (snapshot?.playing && snapshot.playingLocally) setConfirm(true)
      else await install()
    } else {
      setUpdateState({ status: 'checking' })
      try { await bridge.updater.check() }
      catch { setUpdateState({ status: 'error', kind: 'check' }) }
    }
  }
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">App updates</h3>
      <Row className={rowClass} label={`Squirmy Desktop Client ${clientVersion}`} description={manualDownload ? 'Download new versions manually.' : updateMessage(updateState)}>
        {manualDownload && <Button variant="outline" size="sm" onClick={() => void openExternalUrl('https://github.com/IsaacThoman/squirmy/releases')}>
          View releases <ArrowUpRight aria-hidden />
        </Button>}
        {status !== 'unsupported' && <Button variant={status === 'ready' ? 'primary' : 'outline'} size="sm" onClick={() => void run()} pending={status === 'checking'} disabled={status === 'downloading'}>
          {status === 'ready' ? 'Restart to update' : status === 'error' ? 'Try again' : 'Check for updates'}
        </Button>}
      </Row>
      {updateState.status === 'downloading' && <ProgressBar className="h-1" label="Downloading update" value={updateState.percent == null ? null : updateState.percent / 100} />}
      <ConfirmDialog open={confirm} onOpenChange={setConfirm} title="Restart Squirmy and interrupt playback?"
        description="Music playing on this computer will stop while Squirmy updates." confirmLabel="Restart to update" onConfirm={install} />
    </section>
  )
}

function WindowSettings() {
  const { preferences, setPreferences } = useDesktop()!
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const windows = desktopOs() === 'win32'
  if (!preferences) return null
  const change = async (key: 'keepPlayingOnClose' | 'startAtLogin', value: boolean) => {
    const patch = { [key]: value }
    setError(undefined)
    setBusy(true)
    setPreferences({ ...preferences, ...patch })
    try {
      const saved = await desktopBridge()!.preferences.update(patch)
      if (saved[key] !== value) throw new Error()
      setPreferences(saved)
    } catch {
      setPreferences(preferences)
      setError(key === 'startAtLogin' ? 'Couldn’t change Start at login. Check your system settings and try again.' : 'Couldn’t change what happens when the window closes. Try again.')
    } finally { setBusy(false) }
  }
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">Window</h3>
      <Row className={rowClass} htmlFor="keep-playing" label={windows ? 'Keep playing in system tray when closed' : 'Keep playing when window is closed'}
        description={windows ? 'Reopen Squirmy from the system tray. Choose Quit to stop playback and exit. When off, closing the window quits Squirmy.' : 'Reopen Squirmy from the Dock. Choose Quit to exit. When off, closing the window stops local playback and closes Mini Player.'}>
        <Switch id="keep-playing" disabled={busy} checked={preferences.keepPlayingOnClose} onCheckedChange={value => void change('keepPlayingOnClose', value)} />
      </Row>
      <Row className={rowClass} htmlFor="start-login" label="Start at login" description="Open Squirmy when you sign in to this computer. Music won’t start automatically.">
        <Switch id="start-login" checked={preferences.startAtLogin} disabled={busy || !preferences.startAtLoginSupported} onCheckedChange={value => void change('startAtLogin', value)} />
      </Row>
      <FormError message={error} />
    </section>
  )
}

export function DesktopSettingsPanel({ username, onClose }: { username?: string; onClose?: () => void }) {
  const desktop = useDesktop()
  if (!desktop) return null
  const { serverName, serverUrl, active } = desktop
  const account = active?.external?.account
  const library = account?.libraries?.find(row => row.id === account.libraryId)?.name
  const os = desktopOs()
  const mod = os === 'darwin' ? '⌘' : 'Ctrl+'
  const shift = os === 'win32' ? 'Shift+' : '⇧'
  return (
    <>
      <section className="@container space-y-2 rounded-lg border px-4 py-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold"><Server className="size-4" />Connected server</h3>
        <Row className={rowClass} label={serverName} description={<>
          {account ? externalServerLabel(account.kind) : 'Squirmy Server'}
          <span className="block select-text wrap-anywhere" dir="ltr">{serverUrl}</span>
          {[username ?? account?.username, library].filter(Boolean).join(' · ')}
        </>}>
          <Button variant="outline" size="sm" onClick={() => { onClose?.(); desktop.openServerSwitcher() }}>Switch server…</Button>
        </Row>
      </section>
      <Updates />
      {desktop.preferences && <Separator />}
      <WindowSettings />
      <Separator />
      <section className="space-y-2">
        <div>
          <h3 className="text-sm font-semibold">Keyboard and media keys</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">Media keys control playback while Squirmy is in the background.</p>
        </div>
        <dl className="space-y-2 text-sm">
          {[
            ['Play or pause', 'Space'], ['Previous or next song', shift + '←', shift + '→'], ['Search and commands', mod + 'K'], ['Mini Player', mod + shift + 'M'],
          ].map(([label, ...keys]) => <div key={label} className="flex items-center justify-between gap-2"><dt>{label}</dt><dd className="flex shrink-0 gap-1">{keys.map(key => <Kbd key={key}>{key}</Kbd>)}</dd></div>)}
        </dl>
        <Button variant="outline" size="sm" onClick={() => { onClose?.(); desktop.setReturnToDesktop(true) }}>All keyboard shortcuts</Button>
      </section>
    </>
  )
}
