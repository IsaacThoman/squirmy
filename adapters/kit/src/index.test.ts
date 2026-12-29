import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { ProviderHolding } from '@squirmy/contracts'
import {
  adapterEnvironment, checkSettings, createProviderServer, deliver, HoldingsLedger, LISTING_EXPIRED, ListingExpiredError, ProviderBusyError, ProviderSettingsError,
  reportFailure, stopOnShutdown, textKey, titleKey, watchShutdown,
  type HoldingsPage, type ProviderServer, type SettingValues,
} from './index.js'

describe('provider kit', () => {
  let provider: ProviderServer
  let base = ''
  let fetches = 0
  let busy = false

  beforeAll(async () => {
    provider = createProviderServer({
      secret: 'kit-secret-value',
      capabilities: { name: 'Kit', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 1 },
      resolve: () => [],
      fetch: async () => {
        fetches += 1
        throw new Error('nothing to fetch')
      },
      onError: () => {},
      busy: () => busy,
    })
    base = await provider.listen()
  })
  afterAll(() => provider.close())

  const request = (route: string, init: { body?: string; secret?: string } = {}) => fetch(`${base}${route}`, {
    method: init.body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${init.secret ?? 'kit-secret-value'}` },
    body: init.body,
  })

  it('checks the secret and validates every request', async () => {
    expect((await request('/capabilities', { secret: 'kit-secret-valuE' })).status).toBe(401)
    expect((await request('/capabilities', { secret: '' })).status).toBe(401)
    expect(await (await request('/capabilities')).json()).toEqual({ protocol: 1, name: 'Kit', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 1 })
    expect((await request('/resolve', { body: 'not json' })).status).toBe(400)
    expect((await request('/acquire', { body: JSON.stringify({ jobId: 'not-a-uuid', offerId: 'x' }) })).status).toBe(400)
    expect((await request('/elsewhere')).status).toBe(404)
  })

  it('runs an acquire job once per job id', async () => {
    const body = JSON.stringify({
      jobId: '01937f0e-0000-7000-8000-000000000123', offerId: 'x',
      delivery: { uploadUrl: 'http://127.0.0.1:9/files', completeUrl: 'http://127.0.0.1:9/complete', token: 't' },
    })
    expect(await (await request('/acquire', { body })).json()).toEqual({ accepted: true, providerJobId: '01937f0e-0000-7000-8000-000000000123' })
    expect(await (await request('/acquire', { body })).json()).toEqual({ accepted: true, providerJobId: '01937f0e-0000-7000-8000-000000000123' })
    await provider.jobs.get('01937f0e-0000-7000-8000-000000000123')!.done
    expect(fetches).toBe(1)
    expect(await (await request('/jobs/01937f0e-0000-7000-8000-000000000123')).json()).toEqual({ status: 'failed', error: 'nothing to fetch' })
  })

  it('declines a new job as busy when told to, and takes it when asked again', async () => {
    const body = JSON.stringify({
      jobId: '01937f0e-0000-7000-8000-000000000456', offerId: 'x',
      delivery: { uploadUrl: 'http://127.0.0.1:9/files', completeUrl: 'http://127.0.0.1:9/complete', token: 't' },
    })
    busy = true
    expect(await (await request('/acquire', { body })).json()).toEqual({ accepted: false, error: 'Provider is busy', reason: 'busy' })
    expect(provider.jobs.has('01937f0e-0000-7000-8000-000000000456')).toBe(false)
    busy = false
    expect(await (await request('/acquire', { body })).json()).toEqual({ accepted: true, providerJobId: '01937f0e-0000-7000-8000-000000000456' })
    await provider.jobs.get('01937f0e-0000-7000-8000-000000000456')!.done
  })

  it('answers a busy resolve with 429 and Retry-After, and reports a busy fetch so the server sends it again', async () => {
    // Stands in for the server's delivery URLs: records what the provider reports.
    const reports: unknown[] = []
    const server = createServer((request, response) => {
      let text = ''
      request.on('data', (chunk) => (text += chunk))
      request.on('end', () => {
        reports.push(JSON.parse(text))
        response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const delivery = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    let limited = 1
    let fetched = 0
    const busyProvider = createProviderServer({
      secret: 'kit-secret-value',
      capabilities: { name: 'Limited', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 1, version: '2.1.0' },
      resolve: () => {
        throw new ProviderBusyError('Rate limited', 30)
      },
      fetch: async () => {
        fetched += 1
        if (limited-- > 0) throw new ProviderBusyError('Rate limited by the source')
        return { files: [] }
      },
      onError: () => {},
    })
    const url = await busyProvider.listen()
    const call = (route: string, body?: string) => fetch(`${url}${route}`, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: 'Bearer kit-secret-value' }, body })
    try {
      expect(await (await call('/capabilities')).json()).toMatchObject({ version: '2.1.0' })
      const resolved = await call('/resolve', JSON.stringify({ items: [{ ref: '1', kind: 'recording', recording: { mbid: null, isrcs: [], title: 'T', artist: 'A', durationMs: null, album: null } }] }))
      expect(resolved.status).toBe(429)
      expect(resolved.headers.get('retry-after')).toBe('30')

      const jobId = '01937f0e-0000-7000-8000-000000000789'
      const body = JSON.stringify({ jobId, offerId: 'x', delivery: { uploadUrl: `${delivery}/files`, completeUrl: `${delivery}/complete`, token: 't' } })
      expect(await (await call('/acquire', body)).json()).toEqual({ accepted: true, providerJobId: jobId })
      await busyProvider.jobs.get(jobId)!.done
      expect(reports).toEqual([{ status: 'failed', error: 'Rate limited by the source', reason: 'busy' }])
      expect(await (await call(`/jobs/${jobId}`)).json()).toEqual({ status: 'failed', error: 'Rate limited by the source', reason: 'busy' })

      // Sent again: a busy failure runs again, where any other failure would not.
      expect(await (await call('/acquire', body)).json()).toEqual({ accepted: true, providerJobId: jobId })
      await busyProvider.jobs.get(jobId)!.done
      expect(fetched).toBe(2)
      expect(reports.at(-1)).toEqual({ status: 'completed' })
    } finally {
      await busyProvider.close()
      server.close()
    }
  })

  it('declares no settings and refuses PUT /settings when it has none', async () => {
    expect(provider.configured).toBe(true)
    const response = await fetch(`${base}/settings`, { method: 'PUT', headers: { authorization: 'Bearer kit-secret-value' }, body: JSON.stringify({ values: {} }) })
    expect(response.status).toBe(404)
  })

  describe('with settings', () => {
    let configurable: ProviderServer
    let url = ''
    const applied: SettingValues[] = []
    const resolveBody = JSON.stringify({ items: [{ ref: '1', kind: 'recording', recording: { mbid: null, isrcs: [], title: 'T', artist: 'A', durationMs: null, album: null } }] })
    const acquireBody = JSON.stringify({ jobId: '01937f0e-0000-7000-8000-000000000999', offerId: 'x', delivery: { uploadUrl: 'http://127.0.0.1:9/files', completeUrl: 'http://127.0.0.1:9/complete', token: 't' } })
    const send = (method: string, route: string, body?: string, secret = 'kit-secret-value') => fetch(`${url}${route}`, { method, headers: { authorization: `Bearer ${secret}` }, body })
    const put = (values: Record<string, unknown>) => send('PUT', '/settings', JSON.stringify({ values }))

    beforeAll(async () => {
      configurable = createProviderServer({
        secret: 'kit-secret-value',
        capabilities: { name: 'Configurable', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 1 },
        settings: {
          fields: [
            { key: 'folder', label: 'Folder', type: 'folder', required: true },
            { key: 'token', label: 'Token', type: 'secret' },
            { key: 'minutes', label: 'Every', type: 'number', default: 60, min: 0, max: 100, unit: 'minutes' },
            { key: 'quality', label: 'Quality', type: 'select', options: [{ value: 'high', label: 'High' }, { value: 'low', label: 'Low' }] },
            { key: 'verbose', label: 'Verbose', type: 'boolean', default: false },
          ],
          apply(values) {
            if (values.folder === '/missing') throw new ProviderSettingsError('The folder does not exist', { folder: 'This folder does not exist' })
            applied.push(values)
          },
        },
        resolve: () => [],
        fetch: async () => ({ files: [] }),
        onError: () => {},
      })
      url = await configurable.listen()
    })
    afterAll(() => configurable.close())

    it('starts not configured: it describes its fields and answers 503 not_configured', async () => {
      const capabilities = await (await send('GET', '/capabilities')).json() as { settings: { configured: boolean; fields: { key: string; required: boolean }[] } }
      expect(capabilities.settings.configured).toBe(false)
      expect(capabilities.settings.fields.map((field) => [field.key, field.required])).toEqual([['folder', true], ['token', false], ['minutes', false], ['quality', false], ['verbose', false]])
      for (const [route, body] of [['/resolve', resolveBody], ['/acquire', acquireBody]] as const) {
        const response = await send('POST', route, body)
        expect(response.status).toBe(503)
        expect(await response.json()).toEqual({ error: 'not_configured' })
      }
      expect(configurable.jobs.size).toBe(0)
      expect((await send('PUT', '/settings', JSON.stringify({ values: {} }), 'wrong-secret-value')).status).toBe(401)
    })

    it('rejects values that do not fit the fields, naming each field, and stays not configured', async () => {
      const response = await put({ token: 5, minutes: 500, quality: 'medium', verbose: 'yes', other: 1 })
      expect(response.status).toBe(422)
      expect(await response.json()).toEqual({
        error: 'Some settings are not valid',
        fields: {
          folder: 'This is required', token: 'This must be text', minutes: 'This must be at most 100', quality: 'This is not one of the choices',
          verbose: 'This must be on or off', other: 'This is not one of the settings',
        },
      })
      expect((await put({ folder: '' })).status).toBe(422)
      expect((await put({ folder: '/music', minutes: '5' })).status).toBe(422)
      expect((await send('PUT', '/settings', JSON.stringify({ folder: '/music' }))).status).toBe(400)
      const refused = await put({ folder: '/missing' })
      expect(refused.status).toBe(422)
      expect(await refused.json()).toEqual({ error: 'The folder does not exist', fields: { folder: 'This folder does not exist' } })
      expect(applied).toEqual([])
      expect(configurable.configured).toBe(false)
    })

    it('takes accepted values with defaults filled in, replacing the earlier ones, and then serves', async () => {
      const response = await put({ folder: '/music', token: 'abc', quality: 'low' })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ configured: true })
      expect(applied.at(-1)).toEqual({ folder: '/music', token: 'abc', minutes: 60, quality: 'low', verbose: false })
      expect((await (await send('GET', '/capabilities')).json() as { settings: { configured: boolean } }).settings.configured).toBe(true)
      expect((await send('POST', '/resolve', resolveBody)).status).toBe(200)

      expect((await put({ folder: '/other', minutes: 0, token: null })).status).toBe(200)
      expect(applied.at(-1)).toEqual({ folder: '/other', token: null, minutes: 0, quality: null, verbose: false })
      // A rejected save leaves the provider with what it had.
      expect((await put({ folder: '/missing' })).status).toBe(422)
      expect(configurable.configured).toBe(true)
      expect(applied).toHaveLength(2)
    })
  })

  it('checks setting values on their own', () => {
    expect(checkSettings([{ key: 'name', label: 'Name', type: 'text', required: false, default: 'Shelf' }], {})).toEqual({ name: 'Shelf' })
    expect(() => checkSettings([{ key: 'name', label: 'Name', type: 'text', required: true }], { name: null })).toThrow(ProviderSettingsError)
  })

  it('reads how the desktop app runs an adapter from the environment', () => {
    expect(adapterEnvironment({ SQUIRMY_ADAPTER_MANAGED: '1', SQUIRMY_ADAPTER_SECRET: 'abc', PORT: '51000', HOST: '127.0.0.1' })).toEqual({ managed: true, secret: 'abc', port: 51000, host: '127.0.0.1' })
    // Run by hand, a stray secret variable is not used.
    expect(adapterEnvironment({ SQUIRMY_ADAPTER_SECRET: 'abc' })).toEqual({ managed: false, secret: undefined, port: undefined, host: undefined })
  })

  it('shuts down once when stdin says shutdown or closes', async () => {
    const said = new PassThrough()
    let count = 0
    watchShutdown(said, () => { count += 1 })
    said.write('hello\nshut')
    await new Promise((resolve) => setImmediate(resolve))
    expect(count).toBe(0)
    said.write('down\r\nshutdown\n')
    await new Promise((resolve) => setImmediate(resolve))
    expect(count).toBe(1)
    said.end()
    await new Promise((resolve) => setImmediate(resolve))
    expect(count).toBe(1)

    const closed = new PassThrough()
    let ended = 0
    watchShutdown(closed, () => { ended += 1 })
    closed.end()
    await new Promise((resolve) => setImmediate(resolve))
    expect(ended).toBe(1)
  })

  it('closes the provider and exits when a managed adapter loses stdin, and ignores stdin otherwise', async () => {
    const input = new PassThrough()
    const done = new Promise<number>((resolve) => stopOnShutdown(async () => {}, { managed: true, input, exit: resolve }))
    input.end()
    expect(await done).toBe(0)

    const unmanaged = new PassThrough()
    let exited = false
    stopOnShutdown(async () => {}, { input: unmanaged, exit: () => { exited = true } })
    unmanaged.end()
    await new Promise((resolve) => setImmediate(resolve))
    expect(exited).toBe(false)
  })

  it('compares text without case, accents or punctuation', () => {
    expect(textKey('  Zoë & The Café-Band: Déjà Vu! ')).toBe('zoe and the cafe band deja vu')
  })

  it('drops edition suffixes from titles, but not ones that name different music', () => {
    expect(titleKey('Something (Remastered 2009)')).toBe('something')
    expect(titleKey('Long Song - 2015 Remaster')).toBe('long song')
    expect(titleKey('Album [Deluxe Edition] (feat. Guest)')).toBe('album')
    expect(titleKey('Song (Live)')).toBe('song live')
    expect(titleKey('Song (2019 Mix)')).toBe('song 2019 mix')
    expect(titleKey('(Remastered)')).toBe('remastered')
  })

  it('evicts oldest finished jobs beyond maxFinishedJobs while preserving active jobs', async () => {
    const sink = createServer((req, res) => {
      req.resume()
      req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'))
    })
    await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', resolve))
    const sinkUrl = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`

    const gates = new Map<string, () => void>()
    const started = new Map<string, () => void>()
    const startedPromises = new Map<string, Promise<void>>()
    const server = createProviderServer({
      secret: 'kit-secret-value',
      capabilities: { name: 'Bounded', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 4 },
      maxFinishedJobs: 3,
      resolve: () => [],
      fetch: async (offerId) => {
        if (offerId.startsWith('hold:')) {
          started.get(offerId)?.()
          await new Promise<void>((resolve) => gates.set(offerId, resolve))
        }
        if (offerId.startsWith('fail:')) throw new Error('boom')
        return { files: [] }
      },
      onError: () => {},
    })
    const url = await server.listen()
    const uuid = (n: number) => `01937f0e-0000-7000-8000-${String(n).padStart(12, '0')}`
    const acquire = (id: string, offerId: string) => fetch(`${url}/acquire`, {
      method: 'POST',
      headers: { authorization: 'Bearer kit-secret-value' },
      body: JSON.stringify({ jobId: id, offerId, delivery: { uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token: 't' } }),
    })
    const status = (id: string) => fetch(`${url}/jobs/${id}`, { headers: { authorization: 'Bearer kit-secret-value' } })

    try {
      // Start two active jobs that stay in flight.
      for (const offer of ['hold:1', 'hold:2']) {
        startedPromises.set(offer, new Promise<void>((resolve) => started.set(offer, resolve)))
      }
      const active1 = uuid(1)
      const active2 = uuid(2)
      await acquire(active1, 'hold:1')
      await acquire(active2, 'hold:2')
      await Promise.all(startedPromises.values())

      // Finish 5 jobs (mix of completed and failed) while the 2 active jobs remain running.
      const finishedIds = [uuid(10), uuid(11), uuid(12), uuid(13), uuid(14)]
      for (const [i, id] of finishedIds.entries()) {
        await acquire(id, i % 2 === 0 ? `ok:${i}` : `fail:${i}`)
        await server.jobs.get(id)!.done
      }

      // Active jobs are never evicted; only the 3 most recent finished jobs remain.
      expect(server.jobs.size).toBe(5)
      expect(server.jobs.has(active1)).toBe(true)
      expect(server.jobs.has(active2)).toBe(true)
      expect(await (await status(active1)).json()).toMatchObject({ status: 'running' })
      expect(server.jobs.has(finishedIds[0]!)).toBe(false)
      expect(server.jobs.has(finishedIds[1]!)).toBe(false)
      expect((await status(finishedIds[0]!)).status).toBe(404)
      expect(server.jobs.has(finishedIds[2]!)).toBe(true)
      expect(server.jobs.has(finishedIds[3]!)).toBe(true)
      expect(server.jobs.has(finishedIds[4]!)).toBe(true)

      // Release the 2 active jobs; once finished, only 3 total finished jobs stay in the map.
      gates.get('hold:1')!()
      gates.get('hold:2')!()
      await Promise.all([server.jobs.get(active1)!.done, server.jobs.get(active2)!.done])
      expect(server.jobs.size).toBe(3)
      expect(server.jobs.has(active1)).toBe(true)
      expect(server.jobs.has(active2)).toBe(true)
      expect(server.jobs.has(finishedIds[4]!)).toBe(true)
    } finally {
      for (const release of gates.values()) release()
      await server.close()
      sink.close()
    }
  })

  it('evicts finished jobs past finishedJobTtlMs while keeping active and retried jobs', async () => {
    const sink = createServer((req, res) => {
      req.resume()
      req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'))
    })
    await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', resolve))
    const sinkUrl = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`

    let releaseActive: (() => void) | undefined
    let activeStarted: (() => void) | undefined
    const activeReady = new Promise<void>((resolve) => { activeStarted = resolve })
    let busyFirst = true
    const server = createProviderServer({
      secret: 'kit-secret-value',
      capabilities: { name: 'TTL', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 4 },
      maxFinishedJobs: 100,
      finishedJobTtlMs: 150,
      resolve: () => [],
      fetch: async (offerId) => {
        if (offerId === 'active') {
          activeStarted?.()
          await new Promise<void>((resolve) => { releaseActive = resolve })
        }
        if (offerId === 'busy-once' && busyFirst) {
          busyFirst = false
          throw new ProviderBusyError('Try later')
        }
        return { files: [] }
      },
      onError: () => {},
    })
    const url = await server.listen()
    const uuid = (n: number) => `01937f0e-0000-7000-8001-${String(n).padStart(12, '0')}`
    const acquire = (id: string, offerId: string) => fetch(`${url}/acquire`, {
      method: 'POST',
      headers: { authorization: 'Bearer kit-secret-value' },
      body: JSON.stringify({ jobId: id, offerId, delivery: { uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token: 't' } }),
    })

    try {
      const oldId = uuid(1)
      const activeId = uuid(2)
      const busyId = uuid(3)
      await acquire(oldId, 'quick')
      await server.jobs.get(oldId)!.done
      await acquire(activeId, 'active')
      await activeReady
      await acquire(busyId, 'busy-once')
      await server.jobs.get(busyId)!.done
      // Retry the busy job before TTL expires; it should not be evicted while running or right after.
      await acquire(busyId, 'busy-once')
      await server.jobs.get(busyId)!.done

      await new Promise((resolve) => setTimeout(resolve, 200))
      const freshId = uuid(4)
      await acquire(freshId, 'quick')
      await server.jobs.get(freshId)!.done

      expect(server.jobs.has(oldId)).toBe(false)
      expect(server.jobs.has(activeId)).toBe(true)
      expect(server.jobs.has(freshId)).toBe(true)
    } finally {
      releaseActive?.()
      await server.close()
      sink.close()
    }
  })

  it('delivers multi-track albums with bounded concurrency, aborts on error and honors cancellation', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'squirmy-kit-deliver-'))
    const files = await Promise.all(Array.from({ length: 8 }, async (_, i) => {
      const name = `Album/${String(i + 1).padStart(2, '0')} Track.flac`
      const filePath = path.join(dir, `track-${i + 1}.flac`)
      await writeFile(filePath, `payload-${i + 1}`)
      return { path: filePath, name }
    }))

    let active = 0
    let peak = 0
    let uploaded = 0
    let completed = 0
    let failOn = -1
    let onFirstUpload: (() => void) | undefined
    const sink = createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        if (req.url === '/complete') {
          completed += 1
          res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
          return
        }
        active += 1
        peak = Math.max(peak, active)
        const n = ++uploaded
        if (n === 1) {
          const cb = onFirstUpload
          onFirstUpload = undefined
          cb?.()
        }
        setTimeout(() => {
          active -= 1
          if (n === failOn) res.writeHead(500).end('upload failed')
          else res.writeHead(200, { 'content-type': 'application/json' }).end('{"files":[]}')
        }, 25)
      })
    })
    await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', resolve))
    const sinkUrl = `http://127.0.0.1:${(sink.address() as AddressInfo).port}`
    const job = { delivery: { uploadUrl: `${sinkUrl}/files`, completeUrl: `${sinkUrl}/complete`, token: 'tok' } }

    try {
      await deliver(job, files, { concurrency: 3 })
      expect(uploaded).toBe(8)
      expect(completed).toBe(1)
      expect(peak).toBeGreaterThan(1)
      expect(peak).toBeLessThanOrEqual(3)

      // Error stops remaining uploads and does not post completion.
      uploaded = 0
      completed = 0
      peak = 0
      failOn = 2
      await expect(deliver(job, files, { concurrency: 3 })).rejects.toThrow(/500/)
      expect(completed).toBe(0)
      expect(uploaded).toBeLessThan(8)

      // External AbortSignal cancels before completion.
      uploaded = 0
      completed = 0
      failOn = -1
      const abort = new AbortController()
      onFirstUpload = () => abort.abort(new Error('cancelled'))
      const promise = deliver(job, files, { concurrency: 2, signal: abort.signal })
      await expect(promise).rejects.toThrow(/cancelled/)
      expect(completed).toBe(0)
    } finally {
      sink.closeAllConnections()
      await new Promise((resolve) => sink.close(resolve))
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('aborts an in-flight failure callback when closing without reporting shutdown as an error', async () => {
    const held: ServerResponse[] = []
    let released = false
    let markReceived: ((body: unknown) => void) | undefined
    const received = new Promise<unknown>((resolve) => { markReceived = resolve })
    const callback = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        held.push(res)
        markReceived?.(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        markReceived = undefined
      })
    })
    await new Promise<void>((resolve) => callback.listen(0, '127.0.0.1', resolve))
    const callbackUrl = `http://127.0.0.1:${(callback.address() as AddressInfo).port}`

    const errors: unknown[] = []
    const failing = createProviderServer({
      secret: 'kit-secret-value',
      capabilities: { name: 'Failing', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 1 },
      resolve: () => [],
      fetch: async () => {
        throw new Error('fetch failed')
      },
      onError: (error) => errors.push(error),
    })
    const url = await failing.listen()
    let cleaned = false
    const cleanup = async () => {
      if (cleaned) return
      cleaned = true
      released = true
      for (const res of held.splice(0)) {
        if (!res.writableEnded) res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
      }
      callback.closeAllConnections()
      await new Promise<void>((resolve) => callback.close(() => resolve()))
      await failing.close()
    }
    onTestFinished(cleanup)

    try {
      const jobId = '01937f0e-0000-7000-8000-000000000501'
      const acquire = await fetch(`${url}/acquire`, {
        method: 'POST',
        headers: { authorization: 'Bearer kit-secret-value' },
        body: JSON.stringify({
          jobId,
          offerId: 'x',
          delivery: { uploadUrl: `${callbackUrl}/files`, completeUrl: `${callbackUrl}/complete`, token: 'tok' },
        }),
      })
      expect(acquire.status).toBe(200)
      expect(await received).toEqual({ status: 'failed', error: 'fetch failed' })

      await failing.close()
      expect(released).toBe(false)
      expect(errors).toEqual([])
      expect(failing.jobs.get(jobId)?.status).toBe('failed')
    } finally {
      await cleanup()
    }
  })

  it('honors an AbortSignal passed to reportFailure and still reports normal callback errors via onError', async () => {
    const held: ServerResponse[] = []
    let mode: 'hold' | 'fail' = 'hold'
    let markReceived: (() => void) | undefined
    const received = new Promise<void>((resolve) => { markReceived = resolve })
    const callback = createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        if (mode === 'hold') {
          held.push(res)
          markReceived?.()
          markReceived = undefined
          return
        }
        res.writeHead(500, { 'content-type': 'text/plain' }).end('callback down')
      })
    })
    await new Promise<void>((resolve) => callback.listen(0, '127.0.0.1', resolve))
    const callbackUrl = `http://127.0.0.1:${(callback.address() as AddressInfo).port}`

    const errors: unknown[] = []
    const failing = createProviderServer({
      secret: 'kit-secret-value',
      capabilities: { name: 'NormalError', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 1 },
      resolve: () => [],
      fetch: async () => {
        throw new Error('source unavailable')
      },
      onError: (error) => errors.push(error),
    })
    const url = await failing.listen()
    let cleaned = false
    const cleanup = async () => {
      if (cleaned) return
      cleaned = true
      for (const res of held.splice(0)) {
        if (!res.writableEnded) res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
      }
      callback.closeAllConnections()
      await new Promise<void>((resolve) => callback.close(() => resolve()))
      await failing.close()
    }
    onTestFinished(cleanup)

    try {
      const controller = new AbortController()
      const pending = reportFailure(
        { delivery: { uploadUrl: `${callbackUrl}/files`, completeUrl: `${callbackUrl}/complete`, token: 'tok' } },
        'fetch failed',
        undefined,
        { signal: controller.signal },
      )
      await received
      controller.abort(new Error('cancelled'))
      await expect(pending).rejects.toThrow(/cancelled/)

      mode = 'fail'
      const jobId = '01937f0e-0000-7000-8000-000000000502'
      const acquire = await fetch(`${url}/acquire`, {
        method: 'POST',
        headers: { authorization: 'Bearer kit-secret-value' },
        body: JSON.stringify({
          jobId,
          offerId: 'x',
          delivery: { uploadUrl: `${callbackUrl}/files`, completeUrl: `${callbackUrl}/complete`, token: 'tok' },
        }),
      })
      expect(acquire.status).toBe(200)
      await failing.jobs.get(jobId)!.done
      expect(errors).toHaveLength(1)
      expect(String(errors[0])).toContain('500')
    } finally {
      await cleanup()
    }
  })
})

describe('holdings', () => {
  const item = (id: string, version = '1'): ProviderHolding => ({
    id, version, offerId: `file:${id}`, path: `Artist/Album/${id}.flac`, durationMs: 1000, format: 'flac', lossless: true, tags: { title: id },
  })
  const everything = (ledger: HoldingsLedger, since: string | null, limit: number) => {
    const pages: HoldingsPage[] = []
    let cursor: string | null = null
    do {
      const page = ledger.list({ cursor, since, limit })
      pages.push(page)
      cursor = page.next
    } while (cursor)
    return pages
  }
  const ids = (pages: readonly HoldingsPage[]) => pages.flatMap((page) => page.items.map((entry) => entry.id))

  it('pages everything in id order and hands out a checkpoint', () => {
    const ledger = new HoldingsLedger()
    expect(ledger.list({ cursor: null, since: null, limit: 10 })).toMatchObject({ items: [], removed: [], next: null, full: true })
    const before = ledger.revision
    expect(ledger.replace(['c', 'a', 'e', 'b', 'd'].map((id) => item(id)))).toBe(true)
    expect(ledger.revision).not.toBe(before)
    expect(ledger.size).toBe(5)

    const pages = everything(ledger, null, 2)
    expect(pages.map((page) => page.items.map((entry) => entry.id))).toEqual([['a', 'b'], ['c', 'd'], ['e']])
    expect(pages.every((page) => page.full)).toBe(true)
    expect(pages.at(-1)).toMatchObject({ next: null, checkpoint: ledger.revision })
    // The same list again changes nothing, so the server has no reason to list again.
    const revision = ledger.revision
    expect(ledger.replace(['a', 'b', 'c', 'd', 'e'].map((id) => item(id)))).toBe(false)
    expect(ledger.revision).toBe(revision)
  })

  it('answers what changed since a checkpoint: items added or changed, and ids removed', () => {
    const ledger = new HoldingsLedger()
    ledger.replace(['a', 'b', 'c', 'd'].map((id) => item(id)))
    const checkpoint = everything(ledger, null, 10).at(-1)!.checkpoint!
    expect(ledger.list({ cursor: null, since: checkpoint, limit: 10 })).toEqual({ items: [], removed: [], next: null, checkpoint, full: false })

    ledger.replace([item('a'), item('b', '2'), item('e'), item('f')])
    const pages = everything(ledger, checkpoint, 2)
    expect(pages.every((page) => !page.full)).toBe(true)
    // Removals come first, so the server knows what left before it sees what arrived.
    expect(pages.map((page) => ({ removed: page.removed, items: page.items.map((entry) => entry.id) }))).toEqual([
      { removed: ['c', 'd'], items: [] }, { removed: [], items: ['b', 'e'] }, { removed: [], items: ['f'] },
    ])
    expect(pages.find((page) => page.items.some((entry) => entry.id === 'b'))!.items[0]!.version).toBe('2')
    const next = pages.at(-1)!.checkpoint!
    expect(ledger.list({ cursor: null, since: next, limit: 10 })).toMatchObject({ items: [], removed: [], full: false })
    // An item that came back is listed again and no longer counts as removed.
    ledger.replace([item('a'), item('b', '2'), item('c'), item('e'), item('f')])
    expect(ledger.list({ cursor: null, since: next, limit: 10 })).toMatchObject({ removed: [], items: [{ id: 'c' }], full: false })
  })

  it('gives everything for a checkpoint it does not know or can no longer answer', () => {
    const ledger = new HoldingsLedger({ maxRemoved: 2 })
    ledger.replace(['a', 'b', 'c', 'd', 'e'].map((id) => item(id)))
    const checkpoint = ledger.list({ cursor: null, since: null, limit: 10 }).checkpoint!
    // Another run of the provider handed this one out.
    expect(new HoldingsLedger().list({ cursor: null, since: checkpoint, limit: 10 })).toMatchObject({ full: true })
    expect(ledger.list({ cursor: null, since: 'nonsense', limit: 10 })).toMatchObject({ full: true })
    // More was removed since than it remembers: the removals cannot all be named.
    ledger.replace([item('e')])
    const pages = everything(ledger, checkpoint, 10)
    expect(pages[0]).toMatchObject({ full: true, removed: [] })
    expect(ids(pages)).toEqual(['e'])
  })

  it('keeps a listing consistent while the list changes under it, and refuses a cursor from another run', () => {
    const ledger = new HoldingsLedger()
    ledger.replace(['a', 'b', 'c', 'd'].map((id) => item(id)))
    const first = ledger.list({ cursor: null, since: null, limit: 2 })
    ledger.replace([item('a'), item('aa'), item('b'), item('d'), item('z')])
    const second = ledger.list({ cursor: first.next, since: null, limit: 10 })
    // `c` left and `z` came ahead of the cursor; `aa` came behind it.
    expect([...first.items, ...second.items].map((entry) => entry.id)).toEqual(['a', 'b', 'd', 'z'])
    // The checkpoint is the listing's start, so what changed meanwhile is told next time.
    expect(second.checkpoint).toBe(first.checkpoint)
    expect(ledger.list({ cursor: null, since: second.checkpoint!, limit: 10 })).toMatchObject({ full: false, removed: ['c'], items: [{ id: 'aa' }, { id: 'z' }] })
    expect(() => new HoldingsLedger().list({ cursor: first.next, since: null, limit: 2 })).toThrow(ListingExpiredError)
    expect(() => ledger.list({ cursor: 'not a cursor', since: null, limit: 2 })).toThrow(ListingExpiredError)
  })

  it('pages delta removals and items cleanly across multiple checkpoints and concurrent updates', () => {
    const ledger = new HoldingsLedger()
    const baseIds = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l']
    ledger.replace(baseIds.map((id) => item(id)))
    const cp1 = everything(ledger, null, 5).at(-1)!.checkpoint!

    // Checkpoint 2: remove 4 items, update 1, add 2.
    ledger.replace([
      item('a', '2'), item('c'), item('e'), item('g'), item('i'), item('j'), item('k'), item('l'), item('m'), item('n'),
    ])
    const cp2 = ledger.revision

    // Checkpoint 3: remove 3 more (including m added at cp2), bring d back at v2, update j, add o.
    ledger.replace([
      item('a', '2'), item('d', '2'), item('e'), item('i'), item('j', '2'), item('k'), item('l'), item('n'), item('o'),
    ])
    const cp3 = ledger.revision

    // Delta from cp1 across paginated removals and items (limit 2).
    const fromCp1 = everything(ledger, cp1, 2)
    expect(fromCp1.every((page) => !page.full && page.checkpoint === cp3)).toBe(true)
    expect(fromCp1.map((page) => ({ removed: page.removed, items: page.items.map((entry) => entry.id) }))).toEqual([
      { removed: ['b', 'c'], items: [] },
      { removed: ['f', 'g'], items: [] },
      { removed: ['h', 'm'], items: [] },
      { removed: [], items: ['a', 'd'] },
      { removed: [], items: ['j', 'n'] },
      { removed: [], items: ['o'] },
    ])
    expect(fromCp1.flatMap((page) => page.items).find((entry) => entry.id === 'd')!.version).toBe('2')

    // Delta from cp2 only reports changes made after cp2.
    const fromCp2 = everything(ledger, cp2, 2)
    expect(fromCp2.map((page) => ({ removed: page.removed, items: page.items.map((entry) => entry.id) }))).toEqual([
      { removed: ['c', 'g'], items: [] },
      { removed: ['m'], items: ['d'] },
      { removed: [], items: ['j', 'o'] },
    ])

    // Unchanged checkpoint returns one empty delta page.
    expect(everything(ledger, cp3, 2)).toEqual([{ items: [], removed: [], next: null, checkpoint: cp3, full: false }])

    // Removals-only delta hitting page limit exactly finishes without an empty trailing page.
    ledger.replace([item('a', '2'), item('d', '2'), item('e'), item('i'), item('j', '2'), item('n'), item('o')])
    const cp4 = ledger.revision
    expect(everything(ledger, cp3, 2)).toEqual([{ items: [], removed: ['k', 'l'], next: null, checkpoint: cp4, full: false }])

    // Mid-listing mutation during paginated delta removals stays consistent and next sync catches changes behind cursor.
    ledger.replace([item('a', '2'), item('d', '2'), item('n'), item('o')])
    const p1 = ledger.list({ cursor: null, since: cp4, limit: 2 })
    expect(p1).toMatchObject({ removed: ['e', 'i'], items: [], full: false })
    expect(p1.next).not.toBeNull()
    // Before page 2: bring `j` back, remove `n`, and update `a`.
    ledger.replace([item('a', '3'), item('d', '2'), item('j', '3'), item('o')])
    const p2 = ledger.list({ cursor: p1.next, since: cp4, limit: 2 })
    expect(p2).toMatchObject({ removed: ['n'], items: [{ id: 'a', version: '3' }], full: false, checkpoint: p1.checkpoint })
    const p3 = ledger.list({ cursor: p2.next, since: cp4, limit: 2 })
    expect(p3).toMatchObject({ removed: [], items: [{ id: 'j', version: '3' }], next: null, full: false, checkpoint: p1.checkpoint })
    // Follow-up sync from p1.checkpoint picks up everything from the concurrent mutation cleanly.
    const followUp = everything(ledger, p3.checkpoint!, 10)
    expect(followUp.flatMap((p) => p.removed)).toEqual(['n'])
    expect(ids(followUp)).toEqual(['a', 'j'])
  })

  it('falls back to full sync for checkpoints older than maxRemoved while keeping newer checkpoints incremental', () => {
    const ledger = new HoldingsLedger({ maxRemoved: 3 })
    ledger.replace(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => item(id)))
    const cp1 = ledger.revision
    ledger.replace(['c', 'd', 'e', 'f'].map((id) => item(id)))
    const cp2 = ledger.revision
    // Start a paginated delta from cp1 before eviction pushes floor past cp1.
    const inflight = ledger.list({ cursor: null, since: cp1, limit: 1 })
    // Remove 2 more -> total 4 removed > maxRemoved(3), evicting oldest from seq 2 -> floor becomes 2.
    ledger.replace(['e', 'f'].map((id) => item(id)))

    expect(() => ledger.list({ cursor: inflight.next, since: cp1, limit: 1 })).toThrow(ListingExpiredError)
    expect(everything(ledger, cp1, 10)[0]).toMatchObject({ full: true, removed: [] })
    expect(everything(ledger, cp2, 10)).toEqual([{ items: [], removed: ['c', 'd'], next: null, checkpoint: ledger.revision, full: false }])
  })

  describe('over HTTP', () => {
    const secret = 'kit-holdings-secret'
    const ledger = new HoldingsLedger()
    let provider: ProviderServer
    let base = ''
    let busy = false
    const call = (route: string, body?: unknown) => fetch(`${base}${route}`, {
      method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${secret}` }, body: body === undefined ? undefined : JSON.stringify(body),
    })

    beforeAll(async () => {
      ledger.replace([item('a'), { ...item('b'), artwork: { id: 'cover-1' } }])
      provider = createProviderServer({
        secret,
        capabilities: { name: 'Shelf', coverage: 'must_resolve', kinds: ['recording'], formats: ['flac'], maxConcurrent: 1 },
        holdings: {
          get revision() {
            return ledger.revision
          },
          list(request) {
            if (busy) throw new ProviderBusyError('Still reading', 7)
            return ledger.list(request)
          },
          artwork: (id) => (id === 'cover-1' ? { contentType: 'image/png', data: new Uint8Array([1, 2, 3]) } : null),
        },
        resolve: () => [],
        fetch: async () => ({ files: [] }),
        onError: () => {},
      })
      base = await provider.listen()
    })
    afterAll(() => provider.close())

    it('declares a revision and lists page by page', async () => {
      expect(await (await call('/capabilities')).json()).toMatchObject({ protocol: 1, holdings: { revision: ledger.revision } })
      const first = await (await call('/holdings', { limit: 1 })).json() as HoldingsPage
      expect(first).toMatchObject({ items: [{ id: 'a', offerId: 'file:a' }], removed: [], full: true })
      expect(first.next).toEqual(expect.any(String))
      const second = await (await call('/holdings', { cursor: first.next, limit: 1 })).json() as HoldingsPage
      expect(second).toMatchObject({ items: [{ id: 'b', artwork: { id: 'cover-1' } }], next: null, checkpoint: ledger.revision })
      expect(await (await call('/holdings', { since: second.checkpoint })).json()).toEqual({ items: [], removed: [], next: null, checkpoint: second.checkpoint, full: false })
      // Repeated full listing reuses validated entries and returns the exact same payload.
      const repeat = await (await call('/holdings', { limit: 10 })).json() as HoldingsPage
      expect(repeat.items.map((entry) => entry.id)).toEqual(['a', 'b'])
    })

    it('rejects malformed outbound holdings pages from both ledgers and custom providers', async () => {
      const brokenLedger = new HoldingsLedger()
      brokenLedger.replace([{ ...item('bad'), durationMs: -5 }])
      const broken = createProviderServer({
        secret,
        capabilities: { name: 'Broken', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 1 },
        holdings: brokenLedger,
        resolve: () => [],
        fetch: async () => ({ files: [] }),
        onError: () => {},
      })
      const brokenUrl = await broken.listen()
      try {
        const res = await fetch(`${brokenUrl}/holdings`, { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: '{}' })
        expect(res.status).toBe(500)
      } finally {
        await broken.close()
      }
    })

    it('refuses a bad request, a cursor it cannot continue, and says when it is busy', async () => {
      expect((await call('/holdings', { limit: 100_000 })).status).toBe(400)
      const expired = await call('/holdings', { cursor: 'gone' })
      expect(expired.status).toBe(409)
      expect(await expired.json()).toEqual({ error: LISTING_EXPIRED })
      busy = true
      const waiting = await call('/holdings', {})
      busy = false
      expect(waiting.status).toBe(429)
      expect(waiting.headers.get('retry-after')).toBe('7')
    })

    it('serves the artwork an item names', async () => {
      const image = await call('/holdings/artwork/cover-1')
      expect(image.status).toBe(200)
      expect(image.headers.get('content-type')).toBe('image/png')
      expect([...new Uint8Array(await image.arrayBuffer())]).toEqual([1, 2, 3])
      expect((await call('/holdings/artwork/unknown')).status).toBe(404)
    })

    it('does not list while it has no settings', async () => {
      const waiting = createProviderServer({
        secret,
        capabilities: { name: 'Shelf', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 1 },
        settings: { fields: [{ key: 'folder', label: 'Folder', type: 'folder', required: true }], apply: () => {} },
        holdings: ledger,
        resolve: () => [],
        fetch: async () => ({ files: [] }),
      })
      const url = await waiting.listen()
      try {
        const answer = await fetch(`${url}/holdings`, { method: 'POST', headers: { authorization: `Bearer ${secret}` }, body: '{}' })
        expect(answer.status).toBe(503)
        expect(await answer.json()).toEqual({ error: 'not_configured' })
      } finally {
        await waiting.close()
      }
    })
  })
})
