import { describe, expect, it } from 'vitest'
import { desktopUpdatesSupported } from './update-support'

describe('desktopUpdatesSupported', () => {
  it('supports packaged macOS arm64/x64 and Windows x64 builds', () => {
    expect(desktopUpdatesSupported(true, 'darwin', 'arm64')).toBe(true)
    expect(desktopUpdatesSupported(true, 'darwin', 'x64')).toBe(true)
    expect(desktopUpdatesSupported(true, 'win32', 'x64')).toBe(true)
  })

  it('disables updates for unpackaged, Windows arm64, and Linux builds', () => {
    expect(desktopUpdatesSupported(false, 'darwin', 'arm64')).toBe(false)
    expect(desktopUpdatesSupported(false, 'win32', 'x64')).toBe(false)
    expect(desktopUpdatesSupported(true, 'win32', 'arm64')).toBe(false)
    expect(desktopUpdatesSupported(true, 'linux', 'x64')).toBe(false)
  })
})
