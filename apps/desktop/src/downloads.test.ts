import { describe, expect, it, vi } from 'vitest'
import { prepareDesktopDownload } from './downloads'

describe('prepareDesktopDownload', () => {
  it('prompts with the suggested filename for trusted renderer downloads', () => {
    const item = {
      cancel: vi.fn(),
      getFilename: vi.fn(() => 'track.flac'),
      setSaveDialogOptions: vi.fn(),
    }
    prepareDesktopDownload(item, true)
    expect(item.cancel).not.toHaveBeenCalled()
    expect(item.setSaveDialogOptions).toHaveBeenCalledWith({ defaultPath: 'track.flac' })
  })

  it('cancels untrusted downloads', () => {
    const item = {
      cancel: vi.fn(),
      getFilename: vi.fn(() => 'malware.exe'),
      setSaveDialogOptions: vi.fn(),
    }
    prepareDesktopDownload(item, false)
    expect(item.cancel).toHaveBeenCalledOnce()
    expect(item.setSaveDialogOptions).not.toHaveBeenCalled()
  })
})
