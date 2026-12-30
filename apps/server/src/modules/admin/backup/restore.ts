import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import type { Config } from '../../../config.js'
import { readArchive } from './archive.js'
import { finished, output, toolConnection } from './postgres.js'

const journal = fileURLToPath(new URL('../../../../drizzle/meta/_journal.json', import.meta.url))

export type RestoreOptions = {
  config: Pick<Config, 'DATABASE_URL' | 'SQUIRMY_DATA_DIR' | 'SQUIRMY_SECRET'>
  /** Whether a database that already has accounts may be replaced. */
  replace: boolean
  log: (line: string) => void
}

/**
 * Replaces the database, secret.key and artwork with a backup's, with the server stopped.
 *
 * Everything that can be checked is checked before anything changes. The database is replaced in
 * one transaction, and the old files are only moved aside once it has committed, so a failure
 * or an interruption before then leaves the server as it was.
 */
export async function restoreBackup(source: NodeJS.ReadableStream, { config, replace, log }: RestoreOptions): Promise<void> {
  const dataDir = config.SQUIRMY_DATA_DIR
  await mkdir(dataDir, { recursive: true })
  // In the data folder, so putting the files in place is a rename.
  const work = await mkdtemp(path.join(dataDir, '.restore-'))
  let keepWork = false
  const sql = postgres(config.DATABASE_URL, { max: 1, onnotice: () => {} })
  try {
    const next = path.join(work, 'next')
    await mkdir(next, { mode: 0o700 })
    log('Checking the backup')
    const backup = await readArchive(source, next)
    const dump = path.join(next, 'db.dump')
    await requireKnownDatabase(dump, backup.appVersion)
    await requireUsableSecret(next, backup.hasSecret, config)
    log(`Backup${backup.appVersion ? ` of Squirmy ${backup.appVersion}` : ''}${backup.createdAt ? ` from ${backup.createdAt}` : ''}, with ${backup.assetCount} artwork files`)

    // The lock the server takes to migrate at start: one started meanwhile waits for this to end.
    const [lock] = await sql<{ held: boolean }[]>`select pg_try_advisory_lock(hashtext('squirmy:migrations')) as held`
    if (!lock!.held) throw new Error('Squirmy is starting, or another restore is running. Stop it first.')
    await requireStoppedServer(sql)
    if (!replace && await hasAccounts(sql)) {
      throw new Error('This database already has accounts. Restoring deletes everything in it: add --replace if that is what you want.')
    }

    log('Restoring the database')
    await restoreDatabase(sql, config.DATABASE_URL, dump)
    log('Putting secret.key and artwork in place')
    try {
      await switchFiles(dataDir, next, path.join(work, 'previous'))
    } catch (error) {
      keepWork = true
      throw new Error(`The database was restored, but secret.key and the artwork were not put in place (${(error as Error).message}). Do not start Squirmy yet: move them from ${next} into ${dataDir} first.`, { cause: error })
    }
  } finally {
    await sql.end({ timeout: 5 })
    if (!keepWork) await rm(work, { recursive: true, force: true })
  }
}

/** Refuses a dump whose migrations this version does not have: the server could not run on it. */
async function requireKnownDatabase(dump: string, appVersion: string | undefined): Promise<void> {
  const rows = await output('pg_restore', ['--data-only', '--schema=drizzle', '--table=__drizzle_migrations', '--file=-', dump])
  const table = /^COPY drizzle\.__drizzle_migrations \(([^)]*)\) FROM stdin;\n([\s\S]*?)^\\\.$/m.exec(rows)
  const column = table?.[1]!.split(', ').indexOf('created_at') ?? -1
  const newest = Math.max(...(table?.[2]!.trim().split('\n').map(line => Number(line.split('\t')[column])) ?? []))
  if (!Number.isFinite(newest)) throw new Error('The database in this backup is not a Squirmy database.')
  const { entries } = JSON.parse(await readFile(journal, 'utf8')) as { entries: { when: number }[] }
  if (newest > Math.max(...entries.map(entry => entry.when))) {
    throw new Error(`This backup is from a newer Squirmy${appVersion ? ` (${appVersion})` : ''}. Update Squirmy, then restore it.`)
  }
}

/** Refuses a restore after which the stored credentials could not be decrypted. */
async function requireUsableSecret(next: string, hasSecret: boolean, config: RestoreOptions['config']): Promise<void> {
  if (!hasSecret && !config.SQUIRMY_SECRET) {
    throw new Error('This backup has no secret.key, because SQUIRMY_SECRET was set where it was made. Set the same SQUIRMY_SECRET here first.')
  }
  if (hasSecret && config.SQUIRMY_SECRET && (await readFile(path.join(next, 'secret.key'), 'utf8')).trim() !== config.SQUIRMY_SECRET) {
    throw new Error('SQUIRMY_SECRET is set here and is not the key in this backup, so its saved credentials could not be read. Unset it first.')
  }
}

async function requireStoppedServer(sql: postgres.Sql): Promise<void> {
  const others = await sql<{ name: string }[]>`
    select coalesce(nullif(application_name, ''), 'unnamed') as name from pg_stat_activity
    where datname = current_database() and pid <> pg_backend_pid() and coalesce(backend_type, 'client backend') = 'client backend'`
  if (others.length) {
    throw new Error(`The database is in use by ${others.length} other connection${others.length === 1 ? '' : 's'} (${[...new Set(others.map(row => row.name))].join(', ')}). Stop Squirmy first.`)
  }
}

async function hasAccounts(sql: postgres.Sql): Promise<boolean> {
  const [table] = await sql<{ found: boolean }[]>`select to_regclass('public.users') is not null as found`
  if (!table!.found) return false
  const [users] = await sql<{ found: boolean }[]>`select exists(select 1 from public.users) as found`
  return users!.found
}

/**
 * Leaves out `SET transaction_timeout`, which the version 17 tools write and older servers
 * refuse. It is among the first lines, before any data.
 */
export function withoutTransactionTimeout(): Transform {
  let head: Buffer | null = Buffer.alloc(0)
  const strip = (buffer: Buffer) => {
    const line = Buffer.from('\nSET transaction_timeout = 0;')
    const at = buffer.indexOf(line)
    return at < 0 ? buffer : Buffer.concat([buffer.subarray(0, at), buffer.subarray(at + line.length)])
  }
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (!head) return done(null, chunk)
      head = Buffer.concat([head, chunk])
      if (head.length < 4096) return done()
      const ready = strip(head)
      head = null
      done(null, ready)
    },
    flush(done) {
      done(null, head ? strip(head) : null)
    },
  })
}

/**
 * Replays the dump through psql in one transaction, after dropping every schema: pg_restore's own
 * --clean trips over what a newer schema added. COMMIT is only sent once pg_restore has ended
 * well, so the database ends up either restored or untouched. The desktop app does the same.
 */
async function restoreDatabase(sql: postgres.Sql, databaseUrl: string, dump: string): Promise<void> {
  const schemas = await sql<{ name: string }[]>`
    select quote_ident(nspname) as name from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema'`
  const [server] = await sql<{ version: string }[]>`select current_setting('server_version_num') as version`
  const { target, env } = toolConnection(databaseUrl)

  const psql = spawn('psql', ['--no-psqlrc', '--quiet', '--no-password', '--set=ON_ERROR_STOP=1', target], { env, stdio: ['pipe', 'ignore', 'pipe'] })
  const reader = spawn('pg_restore', ['--no-owner', '--no-privileges', '--file=-', dump], { stdio: ['ignore', 'pipe', 'pipe'] })
  const applied = finished(psql, 'psql')
  const read = finished(reader, 'pg_restore')
  // Both are awaited below; until then a failure of one must not count as unhandled.
  applied.catch(() => {})
  read.catch(() => {})
  // A psql that stopped at an error closes its input; its own message is the one to report.
  psql.stdin.on('error', () => {})

  psql.stdin.write([
    'SET client_min_messages = warning;', 'BEGIN;',
    ...schemas.map(({ name }) => `DROP SCHEMA IF EXISTS ${name} CASCADE;`),
    // Every database has it, so a dump does not create it.
    'CREATE SCHEMA public;', '',
  ].join('\n'))
  try {
    const filters = Number(server!.version) < 170_000 ? [withoutTransactionTimeout()] : []
    await pipeline([reader.stdout, ...filters, psql.stdin], { end: false })
    await read
    psql.stdin.end('COMMIT;\n')
  } catch (error) {
    reader.kill()
    // Ending the input without a COMMIT rolls everything back.
    psql.stdin.end()
    const cause = await applied.then(() => error as Error, (failure: Error) => failure)
    throw new Error(`The database was left as it was. ${cause.message}`, { cause: error })
  }
  await applied.catch((failure: Error) => { throw new Error(`The database was left as it was. ${failure.message}`, { cause: failure }) })
}

/** Moves what the backup has into the data folder and what it replaces into `previous`, or changes nothing. */
async function switchFiles(dataDir: string, next: string, previous: string): Promise<void> {
  await mkdir(previous, { mode: 0o700 })
  const moved: { from: string; to: string }[] = []
  const move = async (from: string, to: string) => {
    await rename(from, to)
    moved.push({ from, to })
  }
  try {
    for (const name of ['secret.key', 'assets']) {
      if (!existsSync(path.join(next, name))) continue
      const live = path.join(dataDir, name)
      if (existsSync(live)) await move(live, path.join(previous, name))
      await move(path.join(next, name), live)
    }
  } catch (error) {
    for (const { from, to } of moved.reverse()) await rename(to, from).catch(() => {})
    throw error
  }
}
