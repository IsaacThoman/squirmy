import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, opendir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip, createGzip } from 'node:zlib'
import * as tar from 'tar-stream'
import { z } from 'zod'

/**
 * The archive the desktop server app writes too (apps/tray/internal/backup), so either can
 * restore the other's: `metadata.json`, `db.dump`, `secret.key` and `assets/`, in any order.
 */
export const FORMAT_VERSION = 1

export const BackupMetadata = z.object({
  formatVersion: z.literal(FORMAT_VERSION, 'This backup has a format this version of Squirmy does not know. Update Squirmy first.'),
  appVersion: z.string().optional(),
  createdAt: z.string().optional(),
  includesDb: z.boolean().optional(),
  includesSecret: z.boolean().optional(),
  assetCount: z.number().optional(),
})
export type BackupMetadata = z.infer<typeof BackupMetadata>

/** Every regular file below a folder. Links are left out: nothing in the data folder needs one. */
export async function* filesBelow(directory: string): AsyncGenerator<string> {
  let entries
  try {
    entries = await opendir(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  for await (const entry of entries) {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) yield* filesBelow(file)
    else if (entry.isFile()) yield file
  }
}

/** Streams an archive to `target`. Artwork removed while it is written is left out. */
export async function writeArchive(target: string, options: {
  dump: string
  secret: string | null
  dataDir: string
  appVersion: string
  signal: AbortSignal
}): Promise<void> {
  const pack = tar.pack()
  const mode = 0o600

  async function addFile(file: string, name: string, optional = false) {
    const info = await stat(file).catch((error: NodeJS.ErrnoException) => {
      if (optional && error.code === 'ENOENT') return null
      throw error
    })
    if (!info) return false
    const entry = pack.entry({ name, size: info.size, mtime: info.mtime, mode })
    // Exactly the size in the header, even if the file grew since.
    if (info.size > 0) await pipeline(createReadStream(file, { end: info.size - 1 }), entry, { signal: options.signal })
    else entry.end(Buffer.alloc(0))
    return true
  }

  async function fill() {
    await addFile(options.dump, 'db.dump')
    if (options.secret !== null) pack.entry({ name: 'secret.key', mode }, options.secret)
    let assetCount = 0
    for await (const file of filesBelow(path.join(options.dataDir, 'assets'))) {
      const name = path.relative(options.dataDir, file).split(path.sep).join('/')
      if (await addFile(file, name, true)) assetCount++
    }
    // Last, as only now is it known how many files went in.
    pack.entry({ name: 'metadata.json', mode }, JSON.stringify({
      formatVersion: FORMAT_VERSION,
      appVersion: options.appVersion,
      createdAt: new Date().toISOString(),
      includesDb: true,
      includesSecret: options.secret !== null,
      includesAdapters: false,
      assetCount,
    }, null, 2))
    pack.finalize()
  }

  // Level 1: the dump and the images are compressed already.
  const written = pipeline(pack, createGzip({ level: 1 }), createWriteStream(target, { mode, flags: 'wx' }), { signal: options.signal })
  await Promise.all([
    written,
    fill().catch((error: Error) => {
      pack.destroy(error)
      throw error
    }),
  ])
}

const singleFiles = new Set(['metadata.json', 'db.dump', 'secret.key'])

/**
 * Unpacks an archive into an empty folder and checks it: the checksum gzip carries, that every
 * entry is a plain file with a known name, and that the contents are what the metadata says.
 */
export async function readArchive(source: NodeJS.ReadableStream, target: string): Promise<BackupMetadata & { hasSecret: boolean; assetCount: number }> {
  const extract = tar.extract()
  let assetCount = 0
  const seen = new Set<string>()

  async function unpack() {
    for await (const entry of extract) {
      const { type } = entry.header
      const name = path.posix.normalize(entry.header.name)
      if (type === 'directory') {
        entry.resume()
        continue
      }
      if (type !== 'file' && type !== 'contiguous-file') throw new Error(`The archive holds something other than plain files: ${name}`)
      if (name.startsWith('/') || name.startsWith('../') || name.includes('\\') || name.includes('\0')) throw new Error(`The archive holds an unsafe path: ${name}`)
      // Such as the desktop app's adapters.json, which only means something to that app.
      if (!singleFiles.has(name) && !name.startsWith('assets/')) {
        entry.resume()
        continue
      }
      const file = path.join(target, name)
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
      await pipeline(entry, createWriteStream(file, { mode: 0o600, flags: 'wx' }))
      if (name.startsWith('assets/')) assetCount++
      else seen.add(name)
    }
  }

  await Promise.all([
    pipeline(source, createGunzip(), extract),
    unpack().catch((error: Error) => {
      extract.destroy(error)
      throw error
    }),
  ])

  if (!seen.has('metadata.json')) throw new Error('This is not a Squirmy backup: it has no metadata.json.')
  const metadata = BackupMetadata.parse(JSON.parse(await readFile(path.join(target, 'metadata.json'), 'utf8')))
  if (!seen.has('db.dump') || metadata.includesDb === false) throw new Error('The backup has no database in it.')
  const hasSecret = seen.has('secret.key')
  if ((metadata.includesSecret ?? hasSecret) !== hasSecret || (metadata.assetCount ?? assetCount) !== assetCount) {
    throw new Error('The backup is incomplete: its files are not the ones its metadata.json lists.')
  }
  return { ...metadata, hasSecret, assetCount }
}
