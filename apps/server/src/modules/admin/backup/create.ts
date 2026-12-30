import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { mkdir, mkdtemp, open, readdir, readFile, rename, rm, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import type { HostBackupEntry, HostBackupList } from '@squirmy/contracts'
import { getConfig } from '../../../config.js'
import { getSql } from '../../../database/client.js'
import { sign, verify } from '../../../lib/crypto.js'
import { conflict, notFound } from '../../../lib/errors.js'
import { getVersion } from '../../../lib/version.js'
import { requireRoomFor } from '../../imports/space.js'
import { redact } from '../logs.js'
import { filesBelow, writeArchive } from './archive.js'
import { finished, output, toolConnection, ToolError } from './postgres.js'

const WORK_PREFIX = '.squirmy-backup-'
const PURPOSE = 'backup-download'

let current: { done: Promise<void>; abort: AbortController } | null = null
let lastError: string | null = null

const backupsDir = () => path.join(getConfig().SQUIRMY_DATA_DIR, 'backups')

export async function listBackups(): Promise<HostBackupList> {
  const directory = backupsDir()
  const names = await readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const items: HostBackupEntry[] = []
  for (const name of names) {
    if (name.startsWith('.') || !name.endsWith('.tar.gz')) continue
    const info = await stat(path.join(directory, name)).catch(() => null)
    if (info?.isFile()) items.push({ name, size: info.size, createdAt: info.mtime.toISOString() })
  }
  items.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  return { items, creating: current !== null, error: lastError, includesSecret: !getConfig().SQUIRMY_SECRET }
}

/**
 * Starts a backup and answers at once: a big database takes longer than a proxy waits for a
 * response. `listBackups` says when it is done and what went wrong.
 */
export function startBackup(): void {
  if (current) throw conflict('A backup is already being made', 'backup_in_progress')
  lastError = null
  const abort = new AbortController()
  const done = createBackup(abort.signal)
    .catch((error: Error) => {
      lastError = redact(error.message)
      console.error('[backup] failed:', lastError)
    })
    .finally(() => { current = null })
  current = { done, abort }
}

/** Waits for the running backup, if any. */
export async function backupDone(): Promise<void> {
  await current?.done
}

/** Gives up a running backup, for shutdown. */
export async function stopBackup(): Promise<void> {
  current?.abort.abort()
  await current?.done
}

/** Removes what a backup left behind when the process was killed. */
export async function clearUnfinishedBackups(): Promise<void> {
  const directory = backupsDir()
  const names = await readdir(directory).catch(() => [])
  for (const name of names) {
    if (name.startsWith(WORK_PREFIX)) await rm(path.join(directory, name), { recursive: true, force: true })
  }
}

async function createBackup(signal: AbortSignal): Promise<void> {
  const config = getConfig()
  const directory = backupsDir()
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await clearUnfinishedBackups()
  // The key is made at its first use, which on a new server may not have come yet.
  sign(PURPOSE, '')
  const secret = config.SQUIRMY_SECRET ? null : await readFile(path.join(config.SQUIRMY_DATA_DIR, 'secret.key'), 'utf8')

  await requireMatchingTools()
  // The dump and the archive exist together for a moment. Both are compressed, so the size of
  // the database (with its indexes, which a dump leaves out) is more than they need.
  const [row] = await getSql()<{ size: string }[]>`select pg_database_size(current_database()) as size`
  let bytes = Number(row!.size)
  for await (const file of filesBelow(path.join(config.SQUIRMY_DATA_DIR, 'assets'))) bytes += (await stat(file).catch(() => null))?.size ?? 0
  await requireRoomFor(directory, bytes)

  const work = await mkdtemp(path.join(directory, WORK_PREFIX))
  try {
    const dump = path.join(work, 'db.dump')
    const { target, env } = toolConnection(config.DATABASE_URL)
    await finished(spawn('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--no-password', `--file=${dump}`, target], {
      env, signal, stdio: ['ignore', 'ignore', 'pipe'],
    }), 'pg_dump')
    // The database first: artwork added since is only extra, never missing.
    const archive = path.join(work, 'backup.tar.gz')
    await writeArchive(archive, { dump, secret, dataDir: config.SQUIRMY_DATA_DIR, appVersion: getVersion(), signal })
    const name = `squirmy-backup-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}.tar.gz`
    await rename(archive, path.join(directory, name))
    console.info(`[backup] created ${name}`)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/** pg_dump refuses a server newer than itself; say so in words that help. */
async function requireMatchingTools(): Promise<void> {
  const tool = Number(/(\d+)/.exec(await output('pg_dump', ['--version']))?.[1])
  const [row] = await getSql()<{ version: string }[]>`select current_setting('server_version_num') as version`
  const server = Math.floor(Number(row!.version) / 10_000)
  if (server > tool) {
    throw new ToolError(`The database is PostgreSQL ${server}, and this server’s backup tools only go up to ${tool}. Use pg_dump ${server} instead.`)
  }
}

/** Opens a saved archive, never following a link out of the folder. */
export async function openBackup(name: string) {
  const file = await open(path.join(backupsDir(), name), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => { throw notFound('No such backup') })
  const info = await file.stat()
  if (!info.isFile()) {
    await file.close()
    throw notFound('No such backup')
  }
  return { size: info.size, stream: file.createReadStream() }
}

export async function deleteBackup(name: string): Promise<void> {
  await unlink(path.join(backupsDir(), name)).catch((error: NodeJS.ErrnoException) => {
    throw error.code === 'ENOENT' ? notFound('No such backup') : error
  })
}

const DOWNLOAD_MS = 5 * 60_000

/** Proof that this admin just confirmed who they are, for a download the browser makes by itself. */
export function downloadToken(userId: string, name: string, now = Date.now()): string {
  const expires = now + DOWNLOAD_MS
  return `${expires}.${sign(PURPOSE, `${userId}\n${name}\n${expires}`)}`
}

export function isDownloadToken(token: string, userId: string, name: string, now = Date.now()): boolean {
  const [expires = '', signature = ''] = token.split('.')
  return Number(expires) > now && verify(PURPOSE, `${userId}\n${name}\n${expires}`, signature)
}
