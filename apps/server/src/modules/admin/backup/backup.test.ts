import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGzip, gunzipSync, gzipSync } from 'node:zlib'
import { API_PREFIX } from '@squirmy/contracts'
import postgres from 'postgres'
import * as tar from 'tar-stream'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../../../app.js'
import { getConfig, resetConfig } from '../../../config.js'
import { closeDb, getSql } from '../../../database/client.js'
import { runMigrations } from '../../../database/migrate.js'
import { useTestDatabase } from '../../../test/database.js'
import { adminUrl, databaseUrl } from '../../../test/global-setup.js'
import { readArchive } from './archive.js'
import { backupDone, downloadToken, isDownloadToken, listBackups, startBackup, stopBackup } from './create.js'
import { toolConnection } from './postgres.js'
import { restoreBackup, withoutTransactionTimeout } from './restore.js'

type Entry = { name: string; body?: string | Buffer; type?: 'file' | 'symlink' | 'directory'; linkname?: string }

async function archiveOf(entries: Entry[]): Promise<Buffer> {
  const pack = tar.pack()
  for (const { name, body = '', type = 'file', linkname } of entries) pack.entry({ name, type, linkname }, body)
  pack.finalize()
  const chunks: Buffer[] = []
  await pipeline(pack, createGzip(), async (source) => { for await (const chunk of source) chunks.push(chunk as Buffer) })
  return Buffer.concat(chunks)
}

let scratch = ''
beforeEach(async () => { scratch = await mkdtemp(path.join(tmpdir(), 'squirmy-backup-test-')) })
afterEach(async () => { await rm(scratch, { recursive: true, force: true }) })

describe('backup archives', () => {
  const meta = (extra: object = {}) => ({ name: 'metadata.json', body: JSON.stringify({ formatVersion: 1, ...extra }) })
  const read = async (archive: Buffer) => readArchive(Readable.from([archive]), scratch)

  it('reads one packed by hand with only a format version, and skips what it does not know', async () => {
    const backup = await read(await archiveOf([
      { name: './assets/', type: 'directory' }, { name: './db.dump', body: 'dump' }, { name: './secret.key', body: 'key' },
      { name: './assets/ab/cover.jpg', body: 'image' }, { name: 'adapters.json', body: '[]' }, meta(),
    ]))
    expect(backup).toMatchObject({ hasSecret: true, assetCount: 1 })
    expect(await readFile(path.join(scratch, 'assets/ab/cover.jpg'), 'utf8')).toBe('image')
    expect(existsSync(path.join(scratch, 'adapters.json'))).toBe(false)
  })

  it('refuses damaged, incomplete, unsafe and unknown archives', async () => {
    const dump = { name: 'db.dump', body: 'dump' }
    const good = await archiveOf([meta(), { name: 'db.dump', body: randomBytes(200_000) }])
    const flipped = Buffer.from(gzipSync(gunzipSync(good)))
    flipped[flipped.length - 6]! ^= 0xff
    const cases: [string, Buffer, RegExp][] = [
      ['cut short', good.subarray(0, good.length - 20_000), /unexpected end/],
      ['checksum', flipped, /incorrect data check|incorrect length/],
      ['not gzip', Buffer.from('hello'), /incorrect header/],
      ['no metadata', await archiveOf([dump]), /no metadata\.json/],
      ['no database', await archiveOf([meta()]), /no database/],
      ['newer format', await archiveOf([{ name: 'metadata.json', body: '{"formatVersion":2}' }, dump]), /Update Squirmy/],
      ['missing key', await archiveOf([meta({ includesSecret: true }), dump]), /incomplete/],
      ['missing artwork', await archiveOf([meta({ assetCount: 2 }), dump, { name: 'assets/a', body: 'a' }]), /incomplete/],
      ['outside', await archiveOf([meta(), dump, { name: '../evil', body: 'x' }]), /unsafe path/],
      ['outside from assets', await archiveOf([meta(), dump, { name: 'assets/../../evil', body: 'x' }]), /unsafe path/],
      ['absolute', await archiveOf([meta(), dump, { name: '/etc/evil', body: 'x' }]), /unsafe path/],
      ['link', await archiveOf([meta(), dump, { name: 'assets/link', type: 'symlink', linkname: '/etc' }]), /plain files/],
    ]
    for (const [name, archive, reason] of cases) {
      await rm(scratch, { recursive: true, force: true })
      await mkdir(scratch)
      await expect(read(archive), name).rejects.toThrow(reason)
    }
  })
})

describe('the tools', () => {
  it('keep the password out of their arguments', () => {
    const { target, env } = toolConnection('postgres://squirmy:p%40ss@db:5432/squirmy?sslmode=require')
    expect(target).toBe('--dbname=postgres://squirmy@db:5432/squirmy?sslmode=require')
    expect(env.PGPASSWORD).toBe('p@ss')
  })

  it('leave out the one setting servers before 17 refuse', async () => {
    const run = async (chunks: string[]) => {
      let text = ''
      await pipeline(Readable.from(chunks.map(chunk => Buffer.from(chunk))), withoutTransactionTimeout(), async (source) => { for await (const chunk of source) text += String(chunk) })
      return text
    }
    expect(await run(['SET lock_timeout = 0;\nSET transac', 'tion_timeout = 0;\nSELECT 1;\n'])).toBe('SET lock_timeout = 0;\nSELECT 1;\n')
    const data = 'x'.repeat(9000)
    expect(await run([data, '\nSET transaction_timeout = 0;'])).toBe(`${data}\nSET transaction_timeout = 0;`)
  })
})

// CI's runner has older tools than its database; the Docker image job runs the same round trip there
// (.github/scripts/backup-round-trip.sh).
const toolVersion = Number(/(\d+)/.exec(spawnSync('pg_dump', ['--version']).stdout?.toString() ?? '')?.[1] ?? 0)

describe.skipIf(toolVersion < 17)('backup and restore', () => {
  useTestDatabase()
  const spare = `squirmy_restore_${randomBytes(6).toString('hex')}`
  const password = 'correct horse 1'

  async function admin(statement: string) {
    const sql = postgres(adminUrl(), { max: 1, onnotice: () => {} })
    await sql.unsafe(statement)
    await sql.end()
  }
  async function inSpare<T>(work: (sql: postgres.Sql) => Promise<T>): Promise<T> {
    const sql = postgres(databaseUrl(spare), { max: 1, onnotice: () => {} })
    try { return await work(sql) } finally { await sql.end() }
  }
  async function newBackup(): Promise<string> {
    startBackup()
    expect((await listBackups()).creating).toBe(true)
    expect(() => startBackup()).toThrow(/already being made/)
    await backupDone()
    const { items, error } = await listBackups()
    expect(error).toBeNull()
    return path.join(getConfig().SQUIRMY_DATA_DIR, 'backups', items[0]!.name)
  }
  const target = () => ({ DATABASE_URL: databaseUrl(spare), SQUIRMY_DATA_DIR: path.join(scratch, 'data'), SQUIRMY_SECRET: undefined })
  const restore = async (file: string, options: Partial<Parameters<typeof restoreBackup>[1]> = {}) =>
    restoreBackup(Readable.from([await readFile(file)]), { config: target(), replace: false, log: () => {}, ...options })

  beforeEach(async () => {
    await admin(`drop database if exists "${spare}" with (force)`)
    await admin(`create database "${spare}"`)
    const { SQUIRMY_DATA_DIR } = getConfig()
    delete process.env.SQUIRMY_SECRET
    resetConfig()
    await writeFile(path.join(SQUIRMY_DATA_DIR, 'secret.key'), 'the-original-key-the-original-key')
    await mkdir(path.join(SQUIRMY_DATA_DIR, 'assets/ab'), { recursive: true })
    await writeFile(path.join(SQUIRMY_DATA_DIR, 'assets/ab/cover.jpg'), 'cover')
    await writeFile(path.join(SQUIRMY_DATA_DIR, 'assets/ab/empty'), '')
  })
  afterEach(() => {
    process.env.SQUIRMY_SECRET = 'test-secret-test-secret-test-secret'
    resetConfig()
  })
  afterAll(async () => { await admin(`drop database if exists "${spare}" with (force)`) })

  it('downloads after the password only, and restores into an empty server', async () => {
    const app = await buildApp()
    try {
      const setup = await app.inject({ method: 'POST', url: `${API_PREFIX}/setup`, payload: { username: 'alex', password }, headers: { 'x-squirmy-client': 'web' } })
      expect(setup.statusCode, setup.body).toBeLessThan(300)
      const cookie = setup.cookies.map(({ name, value }) => `${name}=${value}`).join('; ')
      const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
        app.inject({ method, url: `${API_PREFIX}${url}`, headers: { cookie, 'x-squirmy-request': '1' }, ...(payload ? { payload } : {}) })

      expect((await call('POST', '/admin/host/backups')).json()).toMatchObject({ creating: true, error: null })
      await backupDone()
      const { items: [entry] } = (await call('GET', '/admin/host/backups')).json()
      const at = `/admin/host/backups/${entry.name}`
      expect((await call('GET', at)).statusCode).toBe(403)
      expect((await call('POST', `${at}/download`, {})).json().error.code).toBe('current_password_required')
      expect((await call('POST', `${at}/download`, { currentPassword: 'wrong' })).json().error.code).toBe('invalid_credentials')
      const { url } = (await call('POST', `${at}/download`, { currentPassword: password })).json()
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401)
      const file = await app.inject({ method: 'GET', url, headers: { cookie } })
      expect(file.headers).toMatchObject({ 'content-length': String(entry.size), 'cache-control': 'no-store', 'content-type': 'application/gzip' })
      expect(file.rawPayload.length).toBe(entry.size)

      // The original can be gone by now.
      expect((await call('DELETE', at)).statusCode).toBe(200)
      expect((await call('GET', url.slice(API_PREFIX.length))).statusCode).toBe(404)

      await restoreBackup(Readable.from([file.rawPayload]), { config: target(), replace: false, log: () => {} })
    } finally {
      await app.close()
    }
    const data = target().SQUIRMY_DATA_DIR
    expect(await inSpare(sql => sql`select username from users`)).toEqual([{ username: 'alex' }])
    expect(await readFile(path.join(data, 'secret.key'), 'utf8')).toBe('the-original-key-the-original-key')
    expect(await readFile(path.join(data, 'assets/ab/cover.jpg'), 'utf8')).toBe('cover')
    expect((await readdir(data)).sort()).toEqual(['assets', 'secret.key'])
    // The server starts on it: every migration is already there.
    await runMigrations(databaseUrl(spare))
  })

  it('replaces a used server only when told to, and nothing at all when it fails', async () => {
    const file = await newBackup()
    const data = target().SQUIRMY_DATA_DIR
    await runMigrations(databaseUrl(spare))
    await inSpare(sql => sql`insert into users (id, username, username_key, role) values (gen_random_uuid(), 'kept', 'kept', 'admin')`)
    await inSpare(sql => sql`create table newer_than_the_backup (id int)`)
    await mkdir(path.join(data, 'assets'), { recursive: true })
    await writeFile(path.join(data, 'secret.key'), 'current')
    await writeFile(path.join(data, 'assets/current'), 'current')
    const untouched = async () => {
      expect(await inSpare(sql => sql`select username from users`)).toEqual([{ username: 'kept' }])
      expect(await readFile(path.join(data, 'secret.key'), 'utf8')).toBe('current')
      expect((await readdir(data)).sort()).toEqual(['assets', 'secret.key'])
      expect(await readdir(path.join(data, 'assets'))).toEqual(['current'])
    }

    await expect(restore(file)).rejects.toThrow(/--replace/)
    await untouched()

    // Someone still connected, such as the running server.
    const busy = postgres(databaseUrl(spare), { max: 1, connection: { application_name: 'the server' } })
    await busy`select 1`
    await expect(restore(file, { replace: true })).rejects.toThrow(/1 other connection \(the server\)/)
    await busy.end()
    await untouched()

    await expect(restore(file, { replace: true, config: { ...target(), SQUIRMY_SECRET: 'another-key-another-key' } })).rejects.toThrow(/SQUIRMY_SECRET is set here/)

    // A dump whose data stops part way, after the old schemas were dropped in the transaction.
    const parts = path.join(scratch, 'parts')
    await mkdir(parts)
    execFileSync('tar', ['-xzf', file, '-C', parts])
    const dump = await readFile(path.join(parts, 'db.dump'))
    const broken = path.join(scratch, 'broken.tar.gz')
    await writeFile(broken, await archiveOf([
      { name: 'metadata.json', body: '{"formatVersion":1}' }, { name: 'secret.key', body: 'x' }, { name: 'db.dump', body: dump.subarray(0, dump.length - 2000) },
    ]))
    await expect(restore(broken, { replace: true })).rejects.toThrow()
    await untouched()

    await restore(file, { replace: true })
    expect(await inSpare(sql => sql`select to_regclass('newer_than_the_backup') as found`)).toEqual([{ found: null }])
    expect(await readFile(path.join(data, 'secret.key'), 'utf8')).toBe('the-original-key-the-original-key')
    expect(await readdir(path.join(data, 'assets'))).toEqual(['ab'])
  })

  it('refuses a newer Squirmy’s backup and one without its key', async () => {
    const [row] = await getSql()`insert into drizzle.__drizzle_migrations (hash, created_at) values ('future', 9999999999999) returning id`
    try {
      await expect(restore(await newBackup())).rejects.toThrow(/newer Squirmy/)
    } finally {
      await getSql()`delete from drizzle.__drizzle_migrations where id = ${row!.id}`
    }
    process.env.SQUIRMY_SECRET = 'set-by-hand-set-by-hand'
    resetConfig()
    expect((await listBackups()).includesSecret).toBe(false)
    const file = await newBackup()
    await expect(restore(file)).rejects.toThrow(/no secret\.key/)
    await restore(file, { config: { ...target(), SQUIRMY_SECRET: 'set-by-hand-set-by-hand' } })
  })

  it('leaves nothing behind when it fails or is stopped', async () => {
    const directory = path.join(getConfig().SQUIRMY_DATA_DIR, 'backups')
    await rm(directory, { recursive: true, force: true })
    startBackup()
    await stopBackup()
    expect((await listBackups()).error).toBeTruthy()
    expect(await readdir(directory)).toEqual([])

    const url = process.env.DATABASE_URL
    process.env.DATABASE_URL = databaseUrl('no_such_database')
    resetConfig()
    startBackup()
    await backupDone()
    expect((await listBackups()).error).toMatch(/pg_dump failed/)
    expect(await readdir(directory)).toEqual([])
    process.env.DATABASE_URL = url
    resetConfig()
    await closeDb()
  })

  it('never follows a link out of the folder', async () => {
    const { SQUIRMY_DATA_DIR } = getConfig()
    await mkdir(path.join(SQUIRMY_DATA_DIR, 'backups'), { recursive: true })
    await symlink(path.join(SQUIRMY_DATA_DIR, 'secret.key'), path.join(SQUIRMY_DATA_DIR, 'backups/link.tar.gz'))
    const { openBackup } = await import('./create.js')
    await expect(openBackup('link.tar.gz')).rejects.toThrow('No such backup')
  })
})

describe('download tokens', () => {
  it('are for one admin, one archive and five minutes', () => {
    process.env.DATABASE_URL ??= 'postgres://localhost/none'
    const token = downloadToken('a', 'x.tar.gz', 0)
    expect(isDownloadToken(token, 'a', 'x.tar.gz', 299_000)).toBe(true)
    expect(isDownloadToken(token, 'a', 'x.tar.gz', 300_000)).toBe(false)
    expect(isDownloadToken(token, 'b', 'x.tar.gz', 0)).toBe(false)
    expect(isDownloadToken(token, 'a', 'y.tar.gz', 0)).toBe(false)
    expect(isDownloadToken('', 'a', 'x.tar.gz', 0)).toBe(false)
  })
})
