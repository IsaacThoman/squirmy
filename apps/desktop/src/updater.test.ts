import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { DesktopUpdateState } from './globals'
import { DesktopUpdater, type ManualUpdateCheckResult, type UpdateCheckSource } from './updater'

class FakeAutoUpdater extends EventEmitter {
  checkForUpdates = vi.fn()
  quitAndInstall = vi.fn()
}

function setup(enabled = true) {
  const autoUpdater = new FakeAutoUpdater()
  const startUpdates = vi.fn()
  const states: DesktopUpdateState[] = []
  const manualResults: { result: ManualUpdateCheckResult; source: UpdateCheckSource }[] = []
  const errors: unknown[] = []
  const updater = new DesktopUpdater({
    enabled,
    autoUpdater,
    startUpdates,
    onStateChanged: (state) => states.push(state),
    onManualCheckResult: (result, source) => manualResults.push({ result, source }),
    onError: (error) => errors.push(error),
    now: () => '2026-01-01T12:00:00.000Z',
  })
  return { autoUpdater, startUpdates, states, manualResults, errors, updater }
}

describe('DesktopUpdater', () => {
  it('reports unsupported and ignores calls when disabled', () => {
    const { autoUpdater, startUpdates, updater } = setup(false)
    expect(updater.getState()).toEqual({ status: 'unsupported' })
    updater.start()
    updater.checkForUpdates('menu')
    expect(startUpdates).not.toHaveBeenCalled()
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(updater.getState()).toEqual({ status: 'unsupported' })
  })

  it('starts only once and transitions through checking, downloading, and ready', () => {
    const { autoUpdater, startUpdates, states, manualResults, updater } = setup()
    updater.start()
    updater.start()
    expect(startUpdates).toHaveBeenCalledTimes(1)

    autoUpdater.emit('checking-for-update')
    autoUpdater.emit('update-available')
    autoUpdater.emit('update-downloaded', undefined, undefined, 'v1.4.0')

    expect(states).toEqual([
      { status: 'checking' },
      { status: 'downloading', percent: null },
      { status: 'ready', version: '1.4.0' },
    ])
    expect(updater.getState()).toEqual({ status: 'ready', version: '1.4.0' })

    // Ready state sticks even if later events arrive.
    autoUpdater.emit('checking-for-update')
    autoUpdater.emit('error', new Error('offline'))
    expect(updater.getState()).toEqual({ status: 'ready', version: '1.4.0' })
    expect(manualResults).toEqual([])
  })

  it('records lastCheckedAt and upToDate on update-not-available and notifies manual source', () => {
    const { autoUpdater, manualResults, updater } = setup()
    updater.start()
    updater.checkForUpdates('menu')
    expect(updater.getState()).toEqual({ status: 'checking' })

    autoUpdater.emit('update-not-available')
    expect(updater.getState()).toEqual({
      status: 'idle',
      lastCheckedAt: '2026-01-01T12:00:00.000Z',
      upToDate: true,
    })
    expect(manualResults).toEqual([{ result: 'up-to-date', source: 'menu' }])
  })

  it('keeps passive background check errors quiet while reporting manual check and download errors', () => {
    const { autoUpdater, errors, manualResults, updater } = setup()
    updater.start()
    autoUpdater.emit('checking-for-update')
    autoUpdater.emit('error', new Error('offline on launch'))
    expect(errors).toHaveLength(1)
    expect(updater.getState()).toEqual({ status: 'idle' })
    expect(manualResults).toEqual([])

    updater.checkForUpdates('renderer')
    autoUpdater.emit('error', new Error('network down'))
    expect(updater.getState()).toEqual({ status: 'error', kind: 'check', message: 'network down' })
    expect(manualResults).toEqual([{ result: 'error', source: 'renderer' }])

    updater.checkForUpdates('renderer')
    autoUpdater.emit('update-available')
    autoUpdater.emit('error', new Error('truncated download'))
    expect(updater.getState()).toEqual({ status: 'error', kind: 'download', message: 'truncated download' })
  })

  it('handles synchronous and asynchronous manual check errors', async () => {
    const sync = setup()
    sync.updater.start()
    sync.autoUpdater.checkForUpdates.mockImplementation(() => { throw new Error('offline') })
    sync.updater.checkForUpdates('menu')
    expect(sync.updater.getState()).toEqual({ status: 'error', kind: 'check', message: 'offline' })
    expect(sync.manualResults).toEqual([{ result: 'error', source: 'menu' }])

    const asyncCase = setup()
    asyncCase.updater.start()
    asyncCase.autoUpdater.checkForUpdates.mockRejectedValue(new Error('timeout'))
    asyncCase.updater.checkForUpdates('renderer')
    await vi.waitFor(() => expect(asyncCase.updater.getState().status).toBe('error'))
    expect(asyncCase.manualResults).toEqual([{ result: 'error', source: 'renderer' }])
  })

  it('starts lazily without triggering duplicate checks if checkForUpdates runs before scheduled start', () => {
    const { autoUpdater, manualResults, startUpdates, updater } = setup()
    updater.checkForUpdates('menu')
    expect(startUpdates).toHaveBeenCalledTimes(1)
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(updater.getState()).toEqual({ status: 'checking' })

    autoUpdater.emit('update-not-available')
    expect(manualResults).toEqual([{ result: 'up-to-date', source: 'menu' }])

    // Startup error during pre-3s manual check surfaces as manual error rather than quiet background failure.
    const failing = setup()
    failing.startUpdates.mockImplementation(() => { throw new Error('feed unreachable') })
    failing.updater.checkForUpdates('menu')
    expect(failing.updater.getState()).toEqual({ status: 'error', kind: 'check', message: 'feed unreachable' })
    expect(failing.manualResults).toEqual([{ result: 'error', source: 'menu' }])
  })

  it('refuses restartAndInstall before ready and installs once ready', () => {
    const { autoUpdater, updater } = setup()
    updater.start()
    expect(() => updater.restartAndInstall()).toThrow('No downloaded update is ready')
    autoUpdater.emit('update-downloaded', undefined, undefined, '2.0.0')
    updater.restartAndInstall()
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1)
  })
})
