/**
 * The cold-storage provider: serves audio files the operator already owns from a folder kept
 * outside the server's library (an archive disk, a slow NAS, a bucket mounted as a folder).
 * Coverage is `must_resolve`, since it knows exactly what it has. Files are delivered as
 * they are; nothing is converted or downloaded from anywhere.
 *
 * Given a folder it serves that folder and declares no settings. Without one (how the
 * desktop app runs it) it declares the settings in `adapter.json` and waits for the server
 * to send them.
 */
import { constants, readFileSync } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import path from 'node:path'
import { AdapterManifest, type ProviderOffer } from '@squirmy/contracts'
import { createProviderServer, ProviderBusyError, ProviderSettingsError, type DeliveryFile, type ProviderServer } from '@squirmy/provider-kit'
import { albumId, ColdIndex, type ColdFile } from './catalog.js'

export { ColdIndex, DURATION_TOLERANCE_MS, type ColdFile } from './catalog.js'

export type ColdStorageOptions = {
  /** The folder of audio files. Leave out to take it, and `rescanMinutes`, from `PUT /settings`. */
  folder?: string
  secret: string
  /** Shown in the server's admin page. */
  name?: string
  maxConcurrent?: number
  /** How often to look for new files, with a `folder`. 0, the default, never does. */
  rescanMinutes?: number
  /** Called with what a scan found and with scans that fail. Defaults to the console. */
  log?: (message: string, error?: unknown) => void
  /**
   * How long saving settings waits for the first scan of a folder before answering. A scan
   * still running then carries on, and `resolve` answers busy until it is done.
   */
  scanWaitMs?: number
}

export type ColdStorageProvider = ProviderServer & {
  /** The index of the folder in use. Throws before the provider has one. */
  readonly index: ColdIndex
}

/** `adapter.json`: what the desktop app shows and runs, and the settings this provider declares. */
export function readManifest(): AdapterManifest {
  return AdapterManifest.parse(JSON.parse(readFileSync(new URL('../adapter.json', import.meta.url), 'utf8')))
}

function offerFor(id: string, files: readonly ColdFile[]): ProviderOffer {
  const first = files[0]!
  const lossless = files.every((file) => file.lossless)
  return {
    offerId: id,
    format: first.format,
    lossless,
    bitrate: lossless ? null : first.bitrate,
    sampleRate: first.sampleRate,
    bitDepth: first.bitDepth,
    bytes: files.reduce((sum, file) => sum + file.size, 0),
    etaSeconds: Math.max(1, Math.ceil(files.length / 2)),
  }
}

/** The file's own name under its folder's name, so an album keeps its folder in the import. */
const deliveryName = (file: ColdFile) => {
  const parts = file.relPath.split('/')
  return parts.length > 1 ? parts.slice(-2).join('/') : parts[0]!
}

/** Rejects a folder that is not there or cannot be read, against the `folder` field. */
async function checkFolder(folder: string) {
  if (!path.isAbsolute(folder)) throw new ProviderSettingsError('The folder must be a full path', { folder: 'Enter the full path of the folder' })
  const info = await stat(folder).catch(() => null)
  if (!info) throw new ProviderSettingsError('The folder does not exist', { folder: 'This folder does not exist' })
  if (!info.isDirectory()) throw new ProviderSettingsError('That is not a folder', { folder: 'This is a file, not a folder' })
  await access(folder, constants.R_OK | constants.X_OK).catch(() => {
    throw new ProviderSettingsError('The folder cannot be read', { folder: 'Squirmy is not allowed to read this folder' })
  })
}

/**
 * Creates the provider. With a `folder`, call `index.scan()` before `listen()` so it knows
 * what it has. Without one it scans when the server sends its settings.
 */
export function createColdStorage(options: ColdStorageOptions): ColdStorageProvider {
  const log = options.log ?? ((message: string, error?: unknown) => (error === undefined ? console.log(message) : console.error(message, error)))
  const manifest = options.folder === undefined ? readManifest() : null
  let index: ColdIndex | null = null
  /** Set while a new folder's first scan is still running: until then the index says nothing about what is there. */
  let reading = false
  let timer: NodeJS.Timeout | null = null

  /** Starts serving a folder: a new index for a new folder, and the rescan timer. */
  function serve(folder: string, rescanMinutes: number): ColdIndex {
    const root = path.resolve(folder)
    const current = index?.root === root ? index : new ColdIndex(root)
    index = current
    if (timer) clearInterval(timer)
    timer = rescanMinutes > 0 ? setInterval(() => {
      current.scan()
        .then(({ files, read }) => read > 0 && log(`Rescanned: ${files} files, ${read} read`))
        .catch((error: unknown) => log('Rescan failed', error))
    }, rescanMinutes * 60_000) : null
    // The timer alone must not keep the process running once the server has closed.
    timer?.unref()
    return current
  }
  if (options.folder !== undefined) serve(options.folder, options.rescanMinutes ?? 0)

  const ready = () => {
    if (!index) throw new Error('Cold storage has no folder yet')
    if (reading) throw new ProviderBusyError('Still reading the folder', 5)
    return index
  }

  const server = createProviderServer({
    secret: options.secret,
    get capabilities() {
      const formats = [...new Set(index?.all().map((file) => file.format))].sort()
      return {
        name: options.name ?? manifest?.name ?? 'Cold storage', coverage: 'must_resolve' as const, kinds: ['recording' as const, 'album' as const],
        formats, maxConcurrent: options.maxConcurrent ?? 2,
      }
    },
    settings: manifest ? {
      fields: manifest.settings,
      async apply(values) {
        const folder = values.folder as string
        await checkFolder(folder)
        const started = Date.now()
        const current = serve(folder, values.rescanMinutes as number)
        reading = current.all().length === 0
        const scan = current.scan()
          .then(({ files }) => log(`Indexed ${files} files in ${current.root} in ${((Date.now() - started) / 1000).toFixed(1)} s`))
          .catch((error: unknown) => log('Scan failed', error))
          .finally(() => { if (index === current) reading = false })
        // A large archive takes minutes to read the first time; the save should not wait for it.
        await Promise.race([scan, new Promise((resolve) => setTimeout(resolve, options.scanWaitMs ?? 5000).unref())])
      },
    } : undefined,
    resolve(item) {
      const index = ready()
      if (item.kind === 'recording') {
        const file = index.matchRecording(item.recording)
        return file ? [offerFor(`file:${file.id}`, [file])] : []
      }
      const files = index.matchAlbum(item.album)
      const id = files[0] ? albumId(files[0]) : null
      return id ? [offerFor(`album:${id}`, index.albumFiles(id))] : []
    },
    async fetch(offerId) {
      const index = ready()
      const [kind, id = ''] = offerId.split(':')
      const files = kind === 'file' ? [index.byId(id)].filter((file) => file !== undefined) : kind === 'album' ? index.albumFiles(id) : []
      if (files.length === 0) throw new Error('That file is no longer in cold storage')
      return { files: files.map((file): DeliveryFile => ({ path: file.path, name: deliveryName(file) })) }
    },
  })
  const close = server.close
  return Object.defineProperties(server, {
    index: { get: () => {
      if (!index) throw new Error('Cold storage has no folder yet')
      return index
    } },
    close: { value: async () => {
      if (timer) clearInterval(timer)
      await close()
    } },
  }) as ColdStorageProvider
}
