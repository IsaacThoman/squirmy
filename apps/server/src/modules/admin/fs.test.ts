import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { listDirectories, type DirectoryFs } from './routes.js'

type FakeEntry = { name: string; kind: 'dir' | 'file' | 'symlink'; target?: string }

function enoent(target: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`ENOENT: ${target}`), { code: 'ENOENT' })
}

function eacces(target: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`EACCES: ${target}`), { code: 'EACCES' })
}

/** In-memory Windows filesystem tree for deterministic cross-platform tests. */
function makeWindowsFs(tree: Record<string, FakeEntry[]>, denied = new Set<string>()): DirectoryFs {
  const dirs = new Set(Object.keys(tree))
  const files = new Set<string>()
  const symlinks = new Map<string, string>()

  for (const [parent, entries] of Object.entries(tree)) {
    for (const entry of entries) {
      const full = path.win32.join(parent, entry.name)
      if (entry.kind === 'file') files.add(full)
      if (entry.kind === 'symlink' && entry.target) symlinks.set(full, entry.target)
    }
  }

  const resolve = (target: string) => symlinks.get(target) ?? target

  return {
    platform: 'win32',
    realpath: async (target) => {
      if (denied.has(target)) throw eacces(target)
      const resolved = resolve(target)
      if (dirs.has(resolved) || files.has(resolved)) return resolved
      throw enoent(target)
    },
    stat: async (target) => {
      if (denied.has(target)) throw eacces(target)
      const resolved = resolve(target)
      if (dirs.has(resolved)) return { isDirectory: () => true }
      if (files.has(resolved)) return { isDirectory: () => false }
      throw enoent(target)
    },
    readdir: async (target) => {
      if (denied.has(target)) throw eacces(target)
      const entries = tree[target]
      if (!entries) throw enoent(target)
      return entries.map((entry) => ({
        name: entry.name,
        isDirectory: () => entry.kind === 'dir',
        isSymbolicLink: () => entry.kind === 'symlink',
      }))
    },
  }
}

describe('admin fs: listDirectories', () => {
  it('lists POSIX directories, resolves symlinks, and stops at /', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'squirmy-fs-unit-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))

    await mkdir(path.join(root, 'Music', 'Albums'), { recursive: true })
    await mkdir(path.join(root, '.hidden'))
    await writeFile(path.join(root, 'notes.txt'), 'not a directory')
    await symlink(path.join(root, 'Music'), path.join(root, 'Linked'))
    await symlink(path.join(root, 'missing'), path.join(root, 'Broken'))

    const top = await listDirectories(root, { platform: 'linux' })
    expect(top.directories.map((entry) => entry.name)).toEqual(['Linked', 'Music'])
    expect(top.parent).toBe(path.posix.dirname(top.path))

    const linked = await listDirectories(path.join(root, 'Linked'), { platform: 'linux' })
    expect(linked.path.endsWith('/Music')).toBe(true)
    expect(linked.directories).toEqual([{ name: 'Albums', path: path.posix.join(linked.path, 'Albums') }])

    const fsRoot = await listDirectories('/', { platform: 'linux' })
    expect(fsRoot.path).toBe('/')
    expect(fsRoot.parent).toBeNull()
  })

  it('navigates up from C:\\Music to C:\\, lists available drives at /, and enters D:\\ on Windows', async () => {
    const winFs = makeWindowsFs({
      'C:\\': [
        { name: 'Users', kind: 'dir' },
        { name: 'Music', kind: 'dir' },
        { name: '.hidden', kind: 'dir' },
        { name: 'pagefile.sys', kind: 'file' },
      ],
      'C:\\Music': [
        { name: 'Jazz', kind: 'dir' },
        { name: 'Albums', kind: 'dir' },
        { name: 'Linked', kind: 'symlink', target: 'D:\\FLAC' },
        { name: 'Broken', kind: 'symlink', target: 'Z:\\Missing' },
      ],
      'D:\\': [
        { name: 'FLAC', kind: 'dir' },
      ],
      'D:\\FLAC': [
        { name: '2025', kind: 'dir' },
      ],
    }, new Set(['E:\\']))

    // 1. Inside C:\Music -> parent is C:\
    const music = await listDirectories('C:\\Music', winFs)
    expect(music).toEqual({
      path: 'C:\\Music',
      parent: 'C:\\',
      directories: [
        { name: 'Albums', path: 'C:\\Music\\Albums' },
        { name: 'Jazz', path: 'C:\\Music\\Jazz' },
        { name: 'Linked', path: 'C:\\Music\\Linked' },
      ],
    })

    // 2. Navigate up to C:\ -> parent is virtual '/' drive list
    const cRoot = await listDirectories(music.parent!, winFs)
    expect(cRoot).toEqual({
      path: 'C:\\',
      parent: '/',
      directories: [
        { name: 'Music', path: 'C:\\Music' },
        { name: 'Users', path: 'C:\\Users' },
      ],
    })

    // 3. Navigate up to / -> lists only accessible drive roots, parent is null
    const drives = await listDirectories(cRoot.parent!, winFs)
    expect(drives).toEqual({
      path: '/',
      parent: null,
      directories: [
        { name: 'C:\\', path: 'C:\\' },
        { name: 'D:\\', path: 'D:\\' },
      ],
    })

    // 4. Navigate into D:\ -> lists folders on D:\ and parent points back to '/'
    const dRoot = await listDirectories(drives.directories[1]!.path, winFs)
    expect(dRoot).toEqual({
      path: 'D:\\',
      parent: '/',
      directories: [
        { name: 'FLAC', path: 'D:\\FLAC' },
      ],
    })

    // 5. Navigate into D:\FLAC -> parent is D:\
    const dFlac = await listDirectories(dRoot.directories[0]!.path, winFs)
    expect(dFlac).toEqual({
      path: 'D:\\FLAC',
      parent: 'D:\\',
      directories: [
        { name: '2025', path: 'D:\\FLAC\\2025' },
      ],
    })
  })

  it('maps missing, file, and permission errors on Windows paths', async () => {
    const winFs = makeWindowsFs({
      'C:\\': [{ name: 'notes.txt', kind: 'file' }],
    }, new Set(['C:\\Secret']))

    await expect(listDirectories('C:\\Missing', winFs)).rejects.toMatchObject({ status: 404 })
    await expect(listDirectories('C:\\notes.txt', winFs)).rejects.toMatchObject({ status: 400, code: 'not_a_directory' })
    await expect(listDirectories('C:\\Secret', winFs)).rejects.toMatchObject({ status: 403, code: 'permission_denied' })
  })
})
