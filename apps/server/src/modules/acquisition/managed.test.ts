import { randomBytes } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createColdStorage, readManifest, type ColdStorageProvider } from '@squirmy/adapter-cold-storage'
import { AcquireResponse, AcquisitionCatalog, AcquisitionProvider, AcquisitionProviderList, Ok } from '@squirmy/contracts'
import { createProviderServer, ProviderSettingsError, type ProviderServer, type SettingValues } from '@squirmy/provider-kit'
import { eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { resetConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { acquisitionJobs, acquisitionMisses, acquisitionProviders, mediaFiles } from '../../database/schema.js'
import { drainJobs, jobs, startJobs, stopJobs } from '../../jobs/index.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { body, errorCode, signIn } from '../../test/api.js'
import { makeTone } from '../../test/audio.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { importsModule } from '../imports/index.js'
import { libraryModule } from '../library/index.js'
import { insertRoot } from '../library/roots.js'
import { matchingModule } from '../matching/index.js'
import { acquisitionModule } from './index.js'
import { configureAcquisition } from './jobs.js'
import { reconcileManaged } from './managed.js'
import { updateAcquisitionPolicy } from './policy.js'
import { checkProviders, invalidateProviders } from './providers.js'
import { openSecret, sealSecret } from './settings.js'

const trayToken = 'managed-test-tray-token'

type Instance = { instanceId: string; adapterId: string; provider: ColdStorageProvider; baseUrl: string; secret: string }

/**
 * Stands in for the desktop app's control API (the adapter part of it): keeps instances by
 * id and runs the real cold-storage adapter for each, in this process, the way the desktop
 * app runs it: no folder, a secret of its own choosing, a loopback port.
 */
async function fakeSupervisor() {
  const instances = new Map<string, Instance>()
  const state = {
    catalog: [readManifest()] as unknown[], calls: [] as string[], failStart: false,
    /** Runs before an instance is started, as if something else happened meanwhile. */
    beforeStart: null as ((instanceId: string) => Promise<void>) | null,
  }

  async function start(instanceId: string, adapterId: string, port = 0, secret = randomBytes(32).toString('hex')): Promise<Instance> {
    const provider = createColdStorage({ secret, log: () => {} })
    const instance = { instanceId, adapterId, provider, baseUrl: await provider.listen(port), secret }
    instances.set(instanceId, instance)
    return instance
  }
  const shown = ({ instanceId, adapterId, baseUrl, secret }: Instance) => ({ instanceId, adapterId, state: 'running', baseUrl, secret, error: '' })
  const readBody = async (request: IncomingMessage) => {
    let text = ''
    for await (const chunk of request) text += chunk
    return text ? JSON.parse(text) as { adapterId?: string } : {}
  }

  const server: Server = createServer((request, response) => {
    const send = (status: number, payload: unknown) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload))
    const fail = (status: number, code: string, message: string) => send(status, { error: { code, message } })
    void (async () => {
      if (request.headers['x-tray-token'] !== trayToken) return fail(401, 'unauthorized', 'Bad token')
      state.calls.push(`${request.method} ${request.url}`)
      const match = /^\/api\/adapters\/instances\/([A-Za-z0-9-]{1,64})(\/restart)?$/.exec(request.url ?? '')
      if (request.method === 'GET' && request.url === '/api/adapters') return send(200, { catalog: state.catalog, instances: [...instances.values()].map(shown) })
      if (!match) return fail(404, 'not_found', 'Not found')
      const [, id = '', restart] = match
      const known = instances.get(id)
      if (request.method === 'PUT' && !restart) {
        const { adapterId } = await readBody(request)
        if (adapterId !== 'cold-storage') return fail(404, 'adapter_not_found', 'No such adapter')
        if (!known) await state.beforeStart?.(id)
        // Like the desktop app, which saves the instance first and keeps retrying it until deleted.
        const instance = known ?? await start(id, adapterId)
        if (state.failStart) return fail(502, 'adapter_start_failed', 'The adapter exited at once')
        return send(200, shown(instance))
      }
      if (request.method === 'POST' && restart) {
        if (!known) return fail(404, 'instance_not_found', 'No such instance')
        return send(200, shown(await replace(id)))
      }
      if (request.method === 'DELETE' && !restart) {
        await known?.provider.close()
        instances.delete(id)
        return send(200, { ok: true })
      }
      return fail(404, 'not_found', 'Not found')
    })()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  /** A new process for the instance, which knows no settings: on the same port and secret, or on new ones. */
  async function replace(instanceId: string, { moved = false } = {}): Promise<Instance> {
    const old = instances.get(instanceId)!
    await old.provider.close()
    return moved ? start(instanceId, old.adapterId) : start(instanceId, old.adapterId, Number(new URL(old.baseUrl).port), old.secret)
  }

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    instances,
    state,
    replace,
    close: async () => {
      for (const instance of instances.values()) await instance.provider.close()
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

async function eventually(check: () => void | Promise<void>, timeoutMs = 60_000): Promise<void> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    try {
      await check()
      return
    } catch (error) {
      if (performance.now() > deadline) throw error
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

describe('managed providers and provider settings', () => {
  useTestDatabase()
  let app: FastifyInstance
  let admin: Awaited<ReturnType<typeof signIn>>
  let fan: Awaited<ReturnType<typeof signIn>>
  let supervisor: Awaited<ReturnType<typeof fakeSupervisor>>
  let archive = ''
  let libraryDir = ''
  let artist: Awaited<ReturnType<typeof createArtist>>
  const savedEnv = { ...process.env }

  /** Runs the rest of the file as a server the desktop app started, or one it did not. */
  const supervised = (on: boolean) => {
    process.env.SQUIRMY_SUPERVISOR_URL = on ? supervisor.url : ''
    process.env.SQUIRMY_SUPERVISOR_TOKEN = on ? trayToken : ''
    resetConfig()
  }

  beforeAll(async () => {
    await updateServerSettings({ musicBrainzEnabled: false, deezerEnabled: false, coverArtArchiveEnabled: false, wikidataEnabled: false, lrclibEnabled: false })
    app = await buildApp()
    await app.listen({ host: '127.0.0.1', port: 0 })
    // Managed providers deliver to this server on loopback at its configured port.
    process.env.PORT = String((app.server.address() as AddressInfo).port)
    resetConfig()
    for (const module of [libraryModule, matchingModule, importsModule, acquisitionModule]) await module.jobs!(jobs)
    await startJobs({ work: true })
    await acquisitionModule.start!({ role: 'api' })
    configureAcquisition({ pollMs: 100 })

    libraryDir = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-managed-library-')))
    archive = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-managed-archive-')))
    const root = await insertRoot({ name: 'Library', path: libraryDir, mode: 'managed', watch: false })
    await updateServerSettings({ importRootId: root.id })
    // Nothing listens here: a delivery that used it, or PUBLIC_URL, would never arrive.
    await updateAcquisitionPolicy({ deliveryBaseUrl: 'http://127.0.0.1:9' })

    artist = await createArtist({ name: 'Archive Band' })
    for (const [index, title] of ['First Light', 'Second Wind', 'Third Rail'].entries()) {
      await makeTone(archive, { path: `Archive Band/Shelved/0${index + 1} ${title}.flac`, durationSec: 3 + index, frequency: 300 + index * 40, tags: { title, artist: artist.name, album: 'Shelved', track: index + 1 } })
    }
    supervisor = await fakeSupervisor()
    admin = await signIn({ role: 'admin' })
    fan = await signIn({ canAcquire: true })
  }, 60_000)

  afterAll(async () => {
    await acquisitionModule.stop!()
    await stopJobs()
    await libraryModule.stop!()
    await supervisor.close()
    await app.close()
    await rm(libraryDir, { recursive: true, force: true })
    await rm(archive, { recursive: true, force: true })
    process.env = savedEnv
    resetConfig()
  })

  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', route: string, payload?: Record<string, unknown>) =>
    app.inject({ method, url: `/api/v1/admin/acquisition${route}`, headers: admin.headers, payload })
  const listed = async () => body(await call('GET', '/providers'), AcquisitionProviderList).items
  const rowOf = async (id: string) => (await db.select().from(acquisitionProviders).where(eq(acquisitionProviders.id, id)))[0]!

  /** An album whose tracks the archive holds, and a fetch of one of them through to the library. */
  const shelved = () => createAlbum({ title: 'Shelved', artist, tracks: [{ title: 'First Light', durationMs: 3000 }, { title: 'Second Wind', durationMs: 4000 }, { title: 'Third Rail', durationMs: 5000 }] })
  async function fetched(recordingId: string) {
    body(await app.inject({ method: 'POST', url: `/api/v1/tracks/${recordingId}/acquire`, headers: fan.headers }), AcquireResponse, 202)
    await eventually(async () => {
      const [job] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.recordingId, recordingId))
      expect(job?.completedAt ?? null).not.toBeNull()
    })
    await drainJobs()
    const [job] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.recordingId, recordingId))
    return job!
  }

  let managedId = ''

  it('offers no catalog and refuses a managed provider when the desktop app does not run the server', async () => {
    supervised(false)
    expect(body(await call('GET', '/catalog'), AcquisitionCatalog)).toEqual({ items: [] })
    expect(errorCode(await call('POST', '/providers', { adapterId: 'cold-storage', settings: { folder: archive } }), 409)).toBe('host_not_supervised')
    expect(errorCode(await app.inject({ url: '/api/v1/admin/acquisition/catalog', headers: fan.headers }), 403)).toBe('forbidden')
    expect(supervisor.state.calls).toEqual([])
  })

  it('lists the adapters the desktop app ships, without their entry points', async () => {
    supervised(true)
    const { items } = body(await call('GET', '/catalog'), AcquisitionCatalog)
    const manifest = readManifest()
    expect(items).toEqual([{ id: 'cold-storage', name: manifest.name, summary: manifest.summary, settings: manifest.settings }])
    expect(items[0]!.settings.map((field) => field.key)).toEqual(['folder', 'rescanMinutes'])
  })

  it('leaves no row and no process behind when the adapter rejects the settings or does not start', async () => {
    const missing = path.join(archive, 'not-here')
    const rejected = await call('POST', '/providers', { adapterId: 'cold-storage', settings: { folder: missing } })
    expect(errorCode(rejected, 422)).toBe('provider_settings_rejected')
    expect(rejected.json().error).toMatchObject({ message: 'The folder does not exist', details: { fields: { folder: 'This folder does not exist' } } })
    expect(errorCode(await call('POST', '/providers', { adapterId: 'cold-storage', settings: {} }), 422)).toBe('provider_settings_rejected')
    expect(errorCode(await call('POST', '/providers', { adapterId: 'cold-storage', settings: { folder: archive, shelf: 'B' } }), 422)).toBe('provider_settings_rejected')
    expect(errorCode(await call('POST', '/providers', { adapterId: 'nothing-like-it', settings: {} }), 404)).toBe('adapter_not_found')
    supervisor.state.failStart = true
    expect(errorCode(await call('POST', '/providers', { adapterId: 'cold-storage', settings: { folder: archive } }), 502)).toBe('adapter_start_failed')
    supervisor.state.failStart = false
    expect(await listed()).toEqual([])
    expect(supervisor.instances.size).toBe(0)
  })

  it('creates a managed provider, which fetches a file and delivers it over loopback', async () => {
    const created = body(await call('POST', '/providers', { adapterId: 'cold-storage', settings: { folder: archive, rescanMinutes: 0 } }), AcquisitionProvider, 201)
    managedId = created.id
    const instance = supervisor.instances.get(managedId)!
    expect(created).toMatchObject({
      name: readManifest().name, baseUrl: instance.baseUrl, enabled: true, coverage: 'must_resolve', lastError: null,
      managed: { adapterId: 'cold-storage', state: 'running', error: null },
      settings: { configured: true, values: { folder: archive, rescanMinutes: 0 } },
    })
    expect(created.settings!.fields).toEqual(readManifest().settings)
    expect(created.capabilities).toMatchObject({ formats: ['flac'], settings: { configured: true } })
    const row = await rowOf(managedId)
    expect(row).toMatchObject({ adapterId: 'cold-storage', settings: { folder: archive, rescanMinutes: 0 }, settingsSecretEncrypted: null })
    expect(openSecret(row.secretEncrypted)).toBe(instance.secret)
    expect(JSON.stringify(created)).not.toContain(instance.secret)

    // The desktop app owns the address and the secret.
    expect(errorCode(await call('PATCH', `/providers/${managedId}`, { baseUrl: 'http://127.0.0.1:1' }), 409)).toBe('provider_managed')
    expect(errorCode(await call('PATCH', `/providers/${managedId}`, { secret: 'another-secret' }), 409)).toBe('provider_managed')
    expect(body(await call('PATCH', `/providers/${managedId}`, { name: 'Archive disk', priority: 3 }), AcquisitionProvider)).toMatchObject({ name: 'Archive disk', priority: 3, managed: { state: 'running' } })

    const album = await shelved()
    const job = await fetched(album.tracks[0]!.recordingId)
    expect(job).toMatchObject({ status: 'completed', error: null, providerId: managedId })
    const files = await db.select().from(mediaFiles).where(eq(mediaFiles.importId, job.importId!))
    expect(files).toHaveLength(1)
    expect(files[0]).toMatchObject({ source: `provider:${managedId}`, recordingId: album.tracks[0]!.recordingId })
  })

  it('gives a restarted adapter its settings on the next use, without counting a miss', async () => {
    const album = await shelved()
    await supervisor.replace(managedId)
    expect(supervisor.instances.get(managedId)!.provider.configured).toBe(false)

    const job = await fetched(album.tracks[1]!.recordingId)
    expect(job).toMatchObject({ status: 'completed', error: null })
    expect(supervisor.instances.get(managedId)!.provider.configured).toBe(true)
    expect(await db.select().from(acquisitionMisses).where(eq(acquisitionMisses.providerId, managedId))).toEqual([])
    expect(await rowOf(managedId)).toMatchObject({ failingSince: null, failingRecordings: [], lastError: null })

    // The five-minute check does the same for a provider nobody is using.
    const before = (await rowOf(managedId)).missEpoch
    await supervisor.replace(managedId)
    await checkProviders()
    expect(supervisor.instances.get(managedId)!.provider.configured).toBe(true)
    // Losing and regaining its settings is not a new version of the provider.
    expect((await rowOf(managedId)).missEpoch).toBe(before)
  })

  it('does not count tracks as missing while the stored settings are no longer accepted', async () => {
    const album = await shelved()
    const gone = await realpath(await mkdtemp(path.join(tmpdir(), 'squirmy-managed-gone-')))
    expect(body(await call('PATCH', `/providers/${managedId}`, { settings: { folder: gone } }), AcquisitionProvider).settings).toMatchObject({ configured: true, values: { folder: gone } })
    await rm(gone, { recursive: true })
    await supervisor.replace(managedId)

    const recordingId = album.tracks[2]!.recordingId
    body(await app.inject({ method: 'POST', url: `/api/v1/tracks/${recordingId}/acquire`, headers: fan.headers }), AcquireResponse, 202)
    await eventually(async () => expect((await rowOf(managedId)).lastError).toBe('The provider did not accept its settings: The folder does not exist'))
    expect(await db.select().from(acquisitionMisses).where(eq(acquisitionMisses.providerId, managedId))).toEqual([])
    expect(await rowOf(managedId)).toMatchObject({ failingSince: null, failingRecordings: [] })
    const [waiting] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.recordingId, recordingId))
    expect(waiting).toMatchObject({ status: 'resolving', completedAt: null })

    // Saving a folder that exists configures it again, and the waiting fetch goes through.
    const saved = body(await call('PATCH', `/providers/${managedId}`, { settings: { folder: archive } }), AcquisitionProvider)
    expect(saved).toMatchObject({ lastError: null, settings: { configured: true, values: { folder: archive } } })
    // The interval was left out of that save, so it is unset and the adapter uses its default.
    expect(saved.settings!.values).not.toHaveProperty('rescanMinutes')
    await eventually(async () => {
      const [job] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.recordingId, recordingId))
      expect(job).toMatchObject({ status: 'completed' })
    })
    await drainJobs()
  })

  it('finds a managed provider again when the desktop app gave it another port and secret', async () => {
    const moved = await supervisor.replace(managedId, { moved: true })
    expect((await rowOf(managedId)).baseUrl).not.toBe(moved.baseUrl)
    // At startup.
    expect(await reconcileManaged()).toEqual([managedId])
    let row = await rowOf(managedId)
    expect(row.baseUrl).toBe(moved.baseUrl)
    expect(openSecret(row.secretEncrypted)).toBe(moved.secret)
    expect(await reconcileManaged()).toEqual([])

    // And when a call cannot reach it: the test finds it, and gives it its settings again.
    const again = await supervisor.replace(managedId, { moved: true })
    invalidateProviders()
    const tested = body(await call('POST', `/providers/${managedId}/test`), AcquisitionProvider)
    expect(tested).toMatchObject({ baseUrl: again.baseUrl, lastError: null, settings: { configured: true }, managed: { state: 'running' } })
    row = await rowOf(managedId)
    expect(openSecret(row.secretEncrypted)).toBe(again.secret)

    // An instance the desktop app lost is asked for again at startup.
    await supervisor.instances.get(managedId)!.provider.close()
    supervisor.instances.delete(managedId)
    expect((await listed())[0]!.managed).toEqual({ adapterId: 'cold-storage', state: 'stopped', error: null })
    expect(await reconcileManaged()).toEqual([managedId])
    expect(supervisor.instances.has(managedId)).toBe(true)
  })

  it('restarts a managed provider and configures the new process', async () => {
    const before = supervisor.instances.get(managedId)!.provider
    const restarted = body(await call('POST', `/providers/${managedId}/restart`), AcquisitionProvider)
    const now = supervisor.instances.get(managedId)!.provider
    expect(now).not.toBe(before)
    expect(now.configured).toBe(true)
    expect(restarted).toMatchObject({ lastError: null, settings: { configured: true }, managed: { state: 'running' } })
  })

  it('keeps a managed provider whose adapter the desktop app no longer ships, and says so', async () => {
    const catalog = supervisor.state.catalog
    supervisor.state.catalog = []
    expect(await reconcileManaged()).toEqual([])
    expect((await listed())[0]).toMatchObject({ id: managedId, managed: { adapterId: 'cold-storage', state: 'error', error: 'The desktop app no longer includes this adapter.' } })
    supervisor.state.catalog = catalog

    supervised(false)
    expect((await listed())[0]!.managed).toMatchObject({ state: 'error', error: expect.stringContaining('no longer run by the desktop app') })
    supervised(true)
  })

  it('does not start the adapter of a provider deleted while another adapter was starting', async () => {
    const ids = [newId(), newId()]
    for (const id of ids) {
      await db.insert(acquisitionProviders).values({ id, name: 'Later', baseUrl: 'http://127.0.0.1:9', secretEncrypted: sealSecret('unused'), adapterId: 'cold-storage' })
    }
    const deleted: string[] = []
    supervisor.state.beforeStart = async (instanceId) => {
      if (deleted.length > 0) return
      // The admin deletes the other one while this one starts.
      const other = ids.find((id) => id !== instanceId)!
      deleted.push(other)
      body(await call('DELETE', `/providers/${other}`), Ok)
    }
    try {
      await reconcileManaged()
    } finally {
      supervisor.state.beforeStart = null
    }
    const kept = ids.find((id) => id !== deleted[0])!
    expect(supervisor.instances.has(kept)).toBe(true)
    expect(supervisor.instances.has(deleted[0]!)).toBe(false)
    body(await call('DELETE', `/providers/${kept}`), Ok)
    expect(supervisor.instances.has(kept)).toBe(false)
  })

  it('configures a custom provider that declares settings, and never returns its secret fields', async () => {
    const received: SettingValues[] = []
    const custom: ProviderServer = createProviderServer({
      secret: 'custom-settings-secret',
      capabilities: { name: 'Custom', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 1 },
      settings: {
        fields: [
          { key: 'token', label: 'Access token', type: 'secret', required: true },
          { key: 'region', label: 'Region', type: 'select', options: [{ value: 'eu', label: 'Europe' }, { value: 'us', label: 'United States' }], default: 'eu' },
        ],
        apply(values) {
          if (values.token === 'expired-token') throw new ProviderSettingsError('The token was refused', { token: 'This token has expired' })
          received.push(values)
        },
      },
      resolve: () => [],
      fetch: async () => ({ files: [] }),
      onError: () => {},
    })
    const baseUrl = await custom.listen()
    try {
      const created = body(await call('POST', '/providers', { name: 'Custom', baseUrl, secret: 'custom-settings-secret' }), AcquisitionProvider, 201)
      expect(created).toMatchObject({ managed: null, lastError: null, settings: { configured: false, values: {} } })
      expect(created.settings!.fields.map((field) => field.key)).toEqual(['token', 'region'])
      const patch = (settings: Record<string, unknown>) => call('PATCH', `/providers/${created.id}`, { settings })

      const refused = await patch({ token: 'expired-token' })
      expect(errorCode(refused, 422)).toBe('provider_settings_rejected')
      expect(refused.json().error).toMatchObject({ message: 'The token was refused', details: { fields: { token: 'This token has expired' } } })
      expect(errorCode(await patch({ region: 'us' }), 422)).toBe('provider_settings_rejected')
      expect(await rowOf(created.id)).toMatchObject({ settings: null, settingsSecretEncrypted: null })

      const saved = await patch({ token: 'first-token-value', region: 'us' })
      expect(body(saved, AcquisitionProvider).settings).toMatchObject({ configured: true, values: { token: true, region: 'us' } })
      expect(saved.body).not.toContain('first-token-value')
      expect(received.at(-1)).toEqual({ token: 'first-token-value', region: 'us' })
      const row = await rowOf(created.id)
      expect(row.settings).toEqual({ region: 'us' })
      expect(row.settingsSecretEncrypted).not.toContain('first-token-value')
      expect(JSON.stringify(await listed())).not.toContain('first-token-value')

      // Left out, the secret is kept; the other values are replaced, not merged.
      expect(body(await patch({}), AcquisitionProvider).settings!.values).toEqual({ token: true })
      expect(received.at(-1)).toEqual({ token: 'first-token-value', region: 'eu' })
      expect(body(await patch({ token: 'second-token-value', region: 'us' }), AcquisitionProvider).settings!.values).toEqual({ token: true, region: 'us' })
      expect(received.at(-1)).toEqual({ token: 'second-token-value', region: 'us' })
      // Null removes it, which this provider does not accept, so nothing changes.
      expect(errorCode(await patch({ token: null, region: 'us' }), 422)).toBe('provider_settings_rejected')
      expect((await listed()).find((provider) => provider.id === created.id)!.settings!.values).toEqual({ token: true, region: 'us' })

      expect(errorCode(await call('POST', `/providers/${created.id}/restart`), 409)).toBe('provider_not_managed')
      body(await call('DELETE', `/providers/${created.id}`), Ok)
    } finally {
      await custom.close()
    }
  })

  it('stops the adapter when a managed provider is deleted', async () => {
    expect(supervisor.instances.has(managedId)).toBe(true)
    body(await call('DELETE', `/providers/${managedId}`), Ok)
    expect(supervisor.instances.has(managedId)).toBe(false)
    expect(await listed()).toEqual([])
  })
})
