import { describe, expect, it, vi } from 'vitest'
import { renameWithRetry } from './files.js'

const errno = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code })

describe('renameWithRetry', () => {
  it('retries transient EBUSY, EPERM, and EACCES on Windows with exponential backoff', async () => {
    const errors = [errno('EBUSY'), errno('EPERM'), errno('EACCES')]
    const rename = vi.fn(async () => {
      const next = errors.shift()
      if (next) throw next
    })
    const delays: number[] = []
    const sleep = vi.fn(async (ms: number) => {
      delays.push(ms)
    })

    await renameWithRetry('C:\\a.tmp', 'C:\\a.flac', { platform: 'win32', rename, sleep })

    expect(rename).toHaveBeenCalledTimes(4)
    expect(rename).toHaveBeenLastCalledWith('C:\\a.tmp', 'C:\\a.flac')
    expect(delays).toEqual([20, 40, 80])
  })

  it('throws the last error after exhausting all attempts on Windows', async () => {
    const rename = vi.fn(async () => {
      throw errno('EBUSY')
    })
    const delays: number[] = []
    const sleep = vi.fn(async (ms: number) => {
      delays.push(ms)
    })

    await expect(renameWithRetry('C:\\a.tmp', 'C:\\a.flac', { platform: 'win32', rename, sleep }))
      .rejects.toMatchObject({ code: 'EBUSY' })

    expect(rename).toHaveBeenCalledTimes(5)
    expect(delays).toEqual([20, 40, 80, 160])
  })

  it('fails immediately on non-retryable errors like ENOENT on Windows', async () => {
    const rename = vi.fn(async () => {
      throw errno('ENOENT')
    })
    const sleep = vi.fn(async () => {})

    await expect(renameWithRetry('C:\\missing.tmp', 'C:\\a.flac', { platform: 'win32', rename, sleep }))
      .rejects.toMatchObject({ code: 'ENOENT' })

    expect(rename).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('does not retry EBUSY or EPERM on POSIX', async () => {
    const rename = vi.fn(async () => {
      throw errno('EBUSY')
    })
    const sleep = vi.fn(async () => {})

    await expect(renameWithRetry('/tmp/a.tmp', '/tmp/a.flac', { platform: 'linux', rename, sleep }))
      .rejects.toMatchObject({ code: 'EBUSY' })

    expect(rename).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })
})
