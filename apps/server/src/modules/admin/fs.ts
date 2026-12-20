import { execFile } from 'node:child_process'
import { opendir, readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { DirectoryListing } from '@squirmy/contracts'
import { AppError, badRequest, forbidden, notFound } from '../../lib/errors.js'

const DRIVE_LETTERS = Array.from({ length: 26 }, (_, index) => `${String.fromCharCode(65 + index)}:\\`)
const WINDOWS_DRIVE_ROOT = /^[A-Za-z]:[\\/]$/
const WINDOWS_ATTR_TIMEOUT_MS = 3_000
const WINDOWS_ATTR_MAX_BUFFER = 4 * 1024 * 1024
const EMPTY_SET: ReadonlySet<string> = new Set()

// Queries Win32 Hidden attributes for direct child directories in one FindFirstFile pass.
// Filtering Hidden (rather than System-only) matches Explorer: both Hidden and Hidden+System
// entries (AppData, ProgramData, legacy NTFS junctions) are excluded while visible +S folders
// with desktop.ini custom icons stay shown. Reads the target path from SQUIRMY_FS_DIR (never
// interpolated) and writes raw UTF-8 directly to stdout to avoid console codepage mangling,
// 80-column wrapping, and SetConsoleOutputCP errors when running windowless under the tray.
const WINDOWS_HIDDEN_DIRS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$mask = [System.IO.FileAttributes]::Hidden',
  '$names = [System.Collections.Generic.List[string]]::new()',
  'foreach ($entry in [System.IO.DirectoryInfo]::new($env:SQUIRMY_FS_DIR).EnumerateDirectories()) { if (($entry.Attributes -band $mask) -ne 0) { $names.Add($entry.Name) } }',
  '$bytes = [System.Text.UTF8Encoding]::new($false).GetBytes(($names -join [char]10))',
  '$stdout = [Console]::OpenStandardOutput()',
  '$stdout.Write($bytes, 0, $bytes.Length)',
  '$stdout.Flush()',
].join('; ')

export type DirectoryEntry = {
  name: string
  isDirectory(): boolean
  isSymbolicLink(): boolean
}

export type ExecFileRunner = (
  file: string,
  args: readonly string[],
  options: {
    env: NodeJS.ProcessEnv
    timeout: number
    maxBuffer: number
    windowsHide: boolean
  },
) => Promise<string>

export type DirectoryFs = {
  platform?: NodeJS.Platform
  realpath?: (target: string) => Promise<string>
  stat?: (target: string) => Promise<{ isDirectory(): boolean }>
  readdir?: (target: string) => Promise<Array<DirectoryEntry>>
  opendir?: (target: string) => Promise<{ close(): Promise<void> }>
  hiddenEntries?: (directory: string) => Promise<ReadonlySet<string>>
}

export function windowsPowerShellPath(env: NodeJS.ProcessEnv = process.env): string {
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? env.WINDIR ?? env.windir
  if (!systemRoot) return 'powershell.exe'
  return path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

function defaultExecFile(
  file: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number; windowsHide: boolean },
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(file, [...args], { ...options, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
    // Close stdin immediately so Windows PowerShell 5.1 never waits for pipe EOF.
    child.stdin?.end()
  })
}

export async function listWindowsHiddenDirectories(
  directory: string,
  options: { exec?: ExecFileRunner; env?: NodeJS.ProcessEnv } = {},
): Promise<ReadonlySet<string>> {
  const exec = options.exec ?? defaultExecFile
  const env = options.env ?? process.env
  const executable = windowsPowerShellPath(env)
  try {
    const stdout = await exec(
      executable,
      ['-NoProfile', '-NonInteractive', '-NoLogo', '-InputFormat', 'None', '-Command', WINDOWS_HIDDEN_DIRS_SCRIPT],
      {
        env: { ...env, SQUIRMY_FS_DIR: directory },
        timeout: WINDOWS_ATTR_TIMEOUT_MS,
        maxBuffer: WINDOWS_ATTR_MAX_BUFFER,
        windowsHide: true,
      },
    )
    const hidden = new Set<string>()
    for (const line of stdout.split(/\r?\n/)) {
      if (line.length > 0) hidden.add(line)
    }
    return hidden
  } catch {
    return EMPTY_SET
  }
}

async function isAccessibleWindowsLink(
  full: string,
  resolvePath: (target: string) => Promise<string>,
  readDir: (target: string) => Promise<Array<DirectoryEntry>>,
  customOpendir: DirectoryFs['opendir'],
  usingCustomReadDir: boolean,
): Promise<boolean> {
  if (customOpendir) {
    try {
      const handle = await customOpendir(full)
      await handle.close()
      return true
    } catch {
      return false
    }
  }
  if (!usingCustomReadDir) {
    try {
      const handle = await opendir(full)
      await handle.close()
      return true
    } catch {
      return false
    }
  }
  // In-memory test doubles that supply readdir without opendir still reject denied links.
  try {
    await readDir(full)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM') return false
    try {
      await readDir(await resolvePath(full))
      return true
    } catch {
      return false
    }
  }
}

export async function listDirectories(requested: string, fs: DirectoryFs = {}): Promise<DirectoryListing> {
  const platform = fs.platform ?? process.platform
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const resolvePath = fs.realpath ?? realpath
  const statPath = fs.stat ?? stat
  const readDir = fs.readdir ?? ((target: string) => readdir(target, { withFileTypes: true }))

  if (platform === 'win32' && requested === '/') {
    const available = await Promise.all(
      DRIVE_LETTERS.map(async (drive) => {
        try {
          return (await statPath(drive)).isDirectory() ? drive : null
        } catch {
          return null
        }
      }),
    )
    const directories = available
      .filter((drive): drive is string => drive !== null)
      .map((drive) => ({ name: drive, path: drive }))
    return { path: '/', parent: null, directories }
  }

  let directory: string
  try {
    directory = await resolvePath(requested)
    if (!(await statPath(directory)).isDirectory()) throw badRequest('Not a directory', 'not_a_directory')
  } catch (error) {
    if (error instanceof AppError) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') throw notFound('No such directory')
    if (code === 'EACCES' || code === 'EPERM') throw forbidden('The server cannot read that directory', 'permission_denied')
    throw error
  }

  let entries: Array<DirectoryEntry>
  try {
    entries = await readDir(directory)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM') throw forbidden('The server cannot read that directory', 'permission_denied')
    throw error
  }

  const candidates = entries.filter((entry) => !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink()))
  let hidden: ReadonlySet<string> = EMPTY_SET
  if (platform === 'win32' && candidates.length > 0) {
    const getHidden = fs.hiddenEntries ?? (process.platform === 'win32' ? listWindowsHiddenDirectories : async () => EMPTY_SET)
    const rawHidden = await getHidden(directory).catch(() => EMPTY_SET)
    hidden = rawHidden.size > 0
      ? new Set(Array.from(rawHidden, (name) => name.toLowerCase()))
      : EMPTY_SET
  }

  const directories: DirectoryListing['directories'] = []
  for (const entry of candidates) {
    if (platform === 'win32' && hidden.has(entry.name.toLowerCase())) continue
    const full = pathApi.join(directory, entry.name)
    if (entry.isDirectory()) {
      directories.push({ name: entry.name, path: full })
      continue
    }
    // A symlink counts when it points at a directory; broken links and unreadable Windows
    // compatibility junctions are skipped.
    const pointsToDir = await statPath(full).then((info) => info.isDirectory(), () => false)
    if (!pointsToDir) continue
    if (platform === 'win32') {
      const accessible = await isAccessibleWindowsLink(full, resolvePath, readDir, fs.opendir, fs.readdir !== undefined)
      if (!accessible) continue
    }
    directories.push({ name: entry.name, path: full })
  }
  directories.sort((a, b) => a.name.localeCompare(b.name))

  const rawParent = pathApi.dirname(directory)
  // On Windows a drive root's dirname is itself, so point parent at the virtual '/' drive list.
  const parent = platform === 'win32' && WINDOWS_DRIVE_ROOT.test(directory)
    ? '/'
    : rawParent === directory ? null : rawParent
  return { path: directory, parent, directories }
}
