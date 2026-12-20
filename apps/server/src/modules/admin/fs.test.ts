import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { listDirectories, listWindowsHiddenDirectories, windowsPowerShellPath, type DirectoryFs, type ExecFileRunner } from './fs.js'

type FakeEntry = {
  name: string
  kind: 'dir' | 'file' | 'symlink'
  target?: string
  hidden?: boolean
  /** Simulates legacy NTFS compatibility junctions: stat succeeds, opendir throws EPERM. */
  unreadable?: boolean
}

function enoent(target: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`ENOENT: ${target}`), { code: 'ENOENT' })
}

function eacces(target: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`EACCES: ${target}`), { code: 'EACCES' })
}

function eperm(target: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`EPERM: ${target}`), { code: 'EPERM' })
}

/** In-memory Windows filesystem tree for deterministic cross-platform tests. */
function makeWindowsFs(
  tree: Record<string, FakeEntry[]>,
  denied = new Set<string>(),
  overrides: Partial<DirectoryFs> = {},
): DirectoryFs {
  const dirs = new Set(Object.keys(tree))
  const files = new Set<string>()
  const symlinks = new Map<string, string>()
  const unreadableLinks = new Set<string>()
  const hiddenByDir = new Map<string, Set<string>>()

  for (const [parent, entries] of Object.entries(tree)) {
    const hidden = new Set<string>()
    for (const entry of entries) {
      const full = path.win32.join(parent, entry.name)
      if (entry.kind === 'file') files.add(full)
      if (entry.kind === 'symlink' && entry.target) symlinks.set(full, entry.target)
      if (entry.unreadable) unreadableLinks.add(full)
      if (entry.hidden) hidden.add(entry.name)
    }
    if (hidden.size > 0) hiddenByDir.set(parent, hidden)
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
      if (unreadableLinks.has(target)) throw eperm(target)
      const entries = tree[target]
      if (!entries) throw enoent(target)
      return entries.map((entry) => ({
        name: entry.name,
        isDirectory: () => entry.kind === 'dir',
        isSymbolicLink: () => entry.kind === 'symlink',
      }))
    },
    opendir: async (target) => {
      if (denied.has(target)) throw eacces(target)
      if (unreadableLinks.has(target)) throw eperm(target)
      const resolved = resolve(target)
      if (denied.has(resolved)) throw eacces(resolved)
      if (!dirs.has(resolved)) throw enoent(target)
      return { close: async () => {} }
    },
    hiddenEntries: async (directory) => hiddenByDir.get(directory) ?? new Set<string>(),
    ...overrides,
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

  it('filters Windows hidden/system folders and legacy NTFS junctions in a user home folder', async () => {
    const hiddenCalls: string[] = []
    const tree: Record<string, FakeEntry[]> = {
      'C:\\Users\\Alice': [
        { name: '.ssh', kind: 'dir' },
        { name: '.vscode', kind: 'dir' },
        { name: 'AppData', kind: 'dir', hidden: true },
        { name: 'Application Data', kind: 'symlink', target: 'C:\\Users\\Alice\\AppData\\Roaming', hidden: true, unreadable: true },
        { name: 'Cookies', kind: 'symlink', target: 'C:\\Users\\Alice\\AppData\\Local\\Microsoft\\Windows\\INetCookies', hidden: true, unreadable: true },
        { name: 'Desktop', kind: 'dir' },
        { name: 'Documents', kind: 'dir' },
        { name: 'Downloads', kind: 'dir' },
        { name: 'Local Settings', kind: 'symlink', target: 'C:\\Users\\Alice\\AppData\\Local', hidden: true, unreadable: true },
        { name: 'Music', kind: 'dir' },
        { name: 'My Documents', kind: 'symlink', target: 'C:\\Users\\Alice\\Documents', hidden: true, unreadable: true },
        { name: 'NetHood', kind: 'symlink', target: 'C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Windows\\Network Shortcuts', hidden: true, unreadable: true },
        { name: 'OneDrive', kind: 'dir' },
        { name: 'Pictures', kind: 'dir' },
        { name: 'PrintHood', kind: 'symlink', target: 'C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Windows\\Printer Shortcuts', hidden: true, unreadable: true },
        { name: 'Recent', kind: 'symlink', target: 'C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Windows\\Recent', hidden: true, unreadable: true },
        { name: 'SendTo', kind: 'symlink', target: 'C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Windows\\SendTo', hidden: true, unreadable: true },
        { name: 'Start Menu', kind: 'symlink', target: 'C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu', hidden: true, unreadable: true },
        { name: 'Templates', kind: 'symlink', target: 'C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Windows\\Templates', hidden: true, unreadable: true },
        { name: 'Videos', kind: 'dir' },
        { name: 'NTUSER.DAT', kind: 'file' },
      ],
      'C:\\Users\\Alice\\AppData': [],
      'C:\\Users\\Alice\\AppData\\Roaming': [],
      'C:\\Users\\Alice\\AppData\\Local': [],
      'C:\\Users\\Alice\\Documents': [],
    }
    const baseFs = makeWindowsFs(tree)
    const winFs: DirectoryFs = {
      ...baseFs,
      hiddenEntries: async (directory) => {
        hiddenCalls.push(directory)
        return baseFs.hiddenEntries!(directory)
      },
    }

    const listing = await listDirectories('C:\\Users\\Alice', winFs)
    expect(listing.path).toBe('C:\\Users\\Alice')
    expect(listing.parent).toBe('C:\\Users')
    expect(listing.directories).toEqual([
      { name: 'Desktop', path: 'C:\\Users\\Alice\\Desktop' },
      { name: 'Documents', path: 'C:\\Users\\Alice\\Documents' },
      { name: 'Downloads', path: 'C:\\Users\\Alice\\Downloads' },
      { name: 'Music', path: 'C:\\Users\\Alice\\Music' },
      { name: 'OneDrive', path: 'C:\\Users\\Alice\\OneDrive' },
      { name: 'Pictures', path: 'C:\\Users\\Alice\\Pictures' },
      { name: 'Videos', path: 'C:\\Users\\Alice\\Videos' },
    ])
    expect(hiddenCalls).toEqual(['C:\\Users\\Alice'])
  })

  it('filters hidden/system entries at Windows drive roots and avoids parent loops on UNC roots', async () => {
    const winFs = makeWindowsFs({
      'C:\\': [
        { name: '$Recycle.Bin', kind: 'dir', hidden: true },
        { name: 'Documents and Settings', kind: 'symlink', target: 'C:\\Users', hidden: true, unreadable: true },
        { name: 'Program Files', kind: 'dir' },
        { name: 'ProgramData', kind: 'dir', hidden: true },
        { name: 'Recovery', kind: 'dir', hidden: true },
        { name: 'System Volume Information', kind: 'dir', hidden: true },
        { name: 'Users', kind: 'dir' },
        { name: 'Windows', kind: 'dir' },
      ],
      'C:\\Users': [],
      '\\\\nas\\music': [
        { name: 'Lossless', kind: 'dir' },
        { name: 'System Volume Information', kind: 'dir', hidden: true },
      ],
    })

    const cRoot = await listDirectories('C:\\', winFs)
    expect(cRoot.parent).toBe('/')
    expect(cRoot.parent).not.toBe(cRoot.path)
    expect(cRoot.directories.map((entry) => entry.name)).toEqual(['Program Files', 'Users', 'Windows'])

    const uncRoot = await listDirectories('\\\\nas\\music', winFs)
    expect(uncRoot.path).toBe('\\\\nas\\music')
    expect(uncRoot.parent).toBeNull()
    expect(uncRoot.directories).toEqual([{ name: 'Lossless', path: '\\\\nas\\music\\Lossless' }])
  })

  it('still skips unreadable Windows junctions when attribute lookup fails or falls back', async () => {
    const winFs = makeWindowsFs(
      {
        'C:\\Users\\Alice': [
          { name: 'Application Data', kind: 'symlink', target: 'C:\\Users\\Alice\\AppData\\Roaming', unreadable: true },
          { name: 'My Documents', kind: 'symlink', target: 'C:\\Users\\Alice\\Documents', unreadable: true },
          { name: 'Music', kind: 'dir' },
          { name: 'Linked', kind: 'symlink', target: 'D:\\FLAC' },
          { name: '.git', kind: 'dir' },
        ],
        'C:\\Users\\Alice\\AppData\\Roaming': [],
        'C:\\Users\\Alice\\Documents': [],
        'D:\\FLAC': [],
      },
      new Set(),
      {
        hiddenEntries: async () => {
          throw new Error('powershell timed out')
        },
      },
    )

    const listing = await listDirectories('C:\\Users\\Alice', winFs)
    expect(listing.directories).toEqual([
      { name: 'Linked', path: 'C:\\Users\\Alice\\Linked' },
      { name: 'Music', path: 'C:\\Users\\Alice\\Music' },
    ])
  })

  it('skips Windows attribute lookup when a folder has no candidate subdirectories', async () => {
    const hiddenEntries = vi.fn(async () => new Set<string>())
    const winFs = makeWindowsFs(
      {
        'C:\\Music\\Album': [
          { name: '01 Track.flac', kind: 'file' },
          { name: '.cover-cache', kind: 'dir' },
        ],
      },
      new Set(),
      { hiddenEntries },
    )

    const listing = await listDirectories('C:\\Music\\Album', winFs)
    expect(listing.directories).toEqual([])
    expect(hiddenEntries).not.toHaveBeenCalled()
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

describe('admin fs: Windows attribute helper', () => {
  it('resolves PowerShell from SystemRoot or WINDIR and falls back to PATH', () => {
    expect(windowsPowerShellPath({ SystemRoot: 'C:\\Windows' })).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(windowsPowerShellPath({ WINDIR: 'D:\\WINNT' })).toBe('D:\\WINNT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(windowsPowerShellPath({})).toBe('powershell.exe')
  })

  it('passes paths only via environment variable, hides the window, and parses UTF-8 names safely', async () => {
    const calls: Array<{ file: string; args: readonly string[]; env: NodeJS.ProcessEnv; windowsHide: boolean; timeout: number }> = []
    const exec: ExecFileRunner = async (file, args, options) => {
      calls.push({ file, args, env: options.env, windowsHide: options.windowsHide, timeout: options.timeout })
      return 'AppData\r\nApplication Data\n LeadingSpace\r\nMúsica\n\n日本語\r\n'
    }

    const trickyPath = "C:\\Users\\Alice\\Rock & Roll; $(calc); 'test' [2025]"
    const hidden = await listWindowsHiddenDirectories(trickyPath, {
      exec,
      env: { SystemRoot: 'C:\\Windows' },
    })

    expect(calls).toHaveLength(1)
    const call = calls[0]!
    expect(call.file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(call.windowsHide).toBe(true)
    expect(call.timeout).toBeGreaterThan(0)
    expect(call.env.SQUIRMY_FS_DIR).toBe(trickyPath)
    expect(call.args).toContain('-NoProfile')
    expect(call.args).toContain('-NonInteractive')
    expect(call.args).toContain('-NoLogo')
    expect(call.args).toContain('-InputFormat')
    expect(call.args).toContain('None')
    // Path must never be interpolated into the command arguments.
    expect(call.args.join(' ')).not.toContain('Rock & Roll')
    expect(call.args.join(' ')).not.toContain('calc')
    // Must filter Hidden only (not System-only folders with custom icons).
    const cmdArg = call.args[call.args.indexOf('-Command') + 1] ?? ''
    expect(cmdArg).toContain('[System.IO.FileAttributes]::Hidden')
    expect(cmdArg).not.toContain('[System.IO.FileAttributes]::System')

    expect([...hidden]).toEqual(['AppData', 'Application Data', ' LeadingSpace', 'Música', '日本語'])
  })

  it('matches Windows hidden folder names case-insensitively', async () => {
    const winFs = makeWindowsFs(
      {
        'C:\\Users\\Alice': [
          { name: 'AppData', kind: 'dir' },
          { name: 'Music', kind: 'dir' },
        ],
      },
      new Set(),
      {
        hiddenEntries: async () => new Set(['appdata']),
      },
    )

    const listing = await listDirectories('C:\\Users\\Alice', winFs)
    expect(listing.directories).toEqual([{ name: 'Music', path: 'C:\\Users\\Alice\\Music' }])
  })

  it('returns an empty set when PowerShell fails or times out', async () => {
    const exec: ExecFileRunner = async () => {
      throw Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT', killed: true })
    }
    const hidden = await listWindowsHiddenDirectories('C:\\Users\\Alice', { exec, env: {} })
    expect(hidden.size).toBe(0)
  })
})
