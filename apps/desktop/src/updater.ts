import type { DesktopUpdateState } from './globals'

export type ManualUpdateCheckResult = 'up-to-date' | 'error'
export type UpdateCheckSource = 'menu' | 'renderer'

type UpdaterEvent =
  | 'checking-for-update'
  | 'update-available'
  | 'update-not-available'
  | 'update-downloaded'
  | 'error'

export interface AutoUpdaterLike {
  on(event: UpdaterEvent, listener: (...args: unknown[]) => void): unknown
  checkForUpdates(): unknown
  quitAndInstall(): void
}

export interface DesktopUpdaterOptions {
  enabled: boolean
  autoUpdater: AutoUpdaterLike
  startUpdates: () => unknown
  onStateChanged: (state: DesktopUpdateState) => void
  onManualCheckResult: (result: ManualUpdateCheckResult, source: UpdateCheckSource) => void
  onError: (error: unknown) => void
  now?: () => string
}

function normalizedVersion(value: unknown): string {
  if (typeof value !== 'string') return 'new version'
  return value.trim().replace(/^v/i, '') || 'new version'
}

function errorMessage(error: unknown): string | undefined {
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  if (typeof error === 'string' && error.trim()) return error.trim()
  return undefined
}

export class DesktopUpdater {
  private readonly options: DesktopUpdaterOptions
  private state: DesktopUpdateState
  private started = false
  private manualSource: UpdateCheckSource | null = null
  private lastCheckedAt: string | undefined

  constructor(options: DesktopUpdaterOptions) {
    this.options = options
    this.state = options.enabled ? { status: 'idle' } : { status: 'unsupported' }
  }

  getState(): DesktopUpdateState {
    return this.state
  }

  start(): void {
    if (!this.options.enabled || this.started) return
    this.started = true
    const { autoUpdater } = this.options
    autoUpdater.on('checking-for-update', () => this.setState({ status: 'checking' }))
    autoUpdater.on('update-available', () => this.setState({ status: 'downloading', percent: null }))
    autoUpdater.on('update-not-available', () => {
      const lastCheckedAt = (this.options.now ?? (() => new Date().toISOString()))()
      this.lastCheckedAt = lastCheckedAt
      this.setState({ status: 'idle', lastCheckedAt, upToDate: true })
      this.finishManualCheck('up-to-date')
    })
    autoUpdater.on('update-downloaded', (_event, _notes, releaseName) => {
      this.setState({ status: 'ready', version: normalizedVersion(releaseName) })
      this.manualSource = null
    })
    autoUpdater.on('error', (error) => this.handleError(error))
    try {
      this.observeFailure(this.options.startUpdates())
    } catch (error) {
      this.handleError(error)
    }
  }

  checkForUpdates(source: UpdateCheckSource = 'renderer'): void {
    if (!this.options.enabled) return
    if (this.state.status === 'checking' || this.state.status === 'downloading' || this.state.status === 'ready') {
      return
    }
    this.manualSource = source
    this.setState({ status: 'checking' })
    if (!this.started) {
      // startUpdates() (update-electron-app) runs an initial update check immediately.
      this.start()
      return
    }
    try {
      this.observeFailure(this.options.autoUpdater.checkForUpdates())
    } catch (error) {
      this.handleError(error)
    }
  }

  restartAndInstall(): void {
    if (this.state.status !== 'ready') throw new Error('No downloaded update is ready to install.')
    this.options.autoUpdater.quitAndInstall()
  }

  private setState(state: DesktopUpdateState): void {
    // Once an update is downloaded and ready, keep the ready state until restart.
    if (this.state.status === 'ready' && state.status !== 'ready') return
    this.state = state
    this.options.onStateChanged(state)
  }

  private observeFailure(result: unknown): void {
    if (!result || typeof (result as PromiseLike<unknown>).then !== 'function') return
    void Promise.resolve(result).catch((error) => this.handleError(error))
  }

  private handleError(error: unknown): void {
    this.options.onError(error)
    const kind = this.state.status === 'downloading' ? 'download' : 'check'
    // Keep passive background check errors quiet (e.g. offline launch or unsigned local builds)
    // so Settings doesn't show an unprompted error before the user checks or a download fails.
    if (kind === 'check' && !this.manualSource) {
      this.setState(this.lastCheckedAt ? { status: 'idle', lastCheckedAt: this.lastCheckedAt } : { status: 'idle' })
      return
    }
    const message = errorMessage(error)
    this.setState({ status: 'error', kind, ...(message ? { message } : {}) })
    this.finishManualCheck('error')
  }

  private finishManualCheck(result: ManualUpdateCheckResult): void {
    if (!this.manualSource) return
    const source = this.manualSource
    this.manualSource = null
    this.options.onManualCheckResult(result, source)
  }
}
