import { link, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { moveFile, realFileOps, renameWithRetry } from './files.js'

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

describe('moveFile', () => {
  it.each([
    ['a parent directory alias', './song.flac', 'song.flac'],
    ['Unicode normalization', 'Cafe\u0301.flac', 'Café.flac'],
    ['case alone', 'Song.flac', 'song.flac'],
  ])('keeps the only entry across %s, including a retry', async (_, source, target) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'squirmy-move-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const from = dir + path.sep + source
    const to = path.join(dir, target)
    const options = { temp: path.join(dir, 'temp'), ops: realFileOps, ensureDirectory: async () => {}, isMovedFile: async () => true }
    await writeFile(from, 'music')
    await moveFile(from, to, options)
    await moveFile(from, to, options)
    expect(await readFile(to, 'utf8')).toBe('music')
    expect((await readdir(dir)).map((name) => name.normalize('NFC'))).toEqual([target])
  })

  it.each(['other.flac', 'album/song.flac'])('finishes an interrupted hard link to %s', async (target) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'squirmy-link-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    await mkdir(path.join(dir, 'album'))
    const from = path.join(dir, 'song.flac')
    const to = path.join(dir, target)
    await writeFile(from, 'music')
    await link(from, to)
    await moveFile(from, to, { temp: path.join(dir, 'temp'), ops: realFileOps, ensureDirectory: async () => {}, isMovedFile: async () => false })
    await expect(readFile(from)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(to, 'utf8')).toBe('music')
  })
})
