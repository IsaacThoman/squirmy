import type { AddressInfo } from 'node:net'
import type { SquirmySocket } from '@squirmy/client-core/socket'
import { AccountDeletion, AuthResponse, RecoveryCodes, TwoFactorSetup } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance, InjectOptions } from 'fastify'
import { io as connect } from 'socket.io-client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { appPasswords, authSessions, imports, likes, playlists, users } from '../../database/schema.js'
import { newId } from '../../lib/ids.js'
import { updateServerSettings } from '../../lib/settings.js'
import { startRealtime } from '../../realtime/index.js'
import { body, errorCode } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum } from '../../test/factories.js'
import { sessionsModule } from '../sessions/index.js'
import { signStreamUrl, verifyStreamSignature } from '../streaming/playback.js'
import { createAppPassword, createSession, insertSsoUser } from './service.js'
import { base32Decode, hotp, totpStep } from './totp.js'

/** Accounts made by signing up: waiting for approval, and deleting your own. */
describe('accounts', () => {
  useTestDatabase()
  let app: FastifyInstance
  let url = ''
  let admin: Record<string, string>
  let adminId = ''

  beforeAll(async () => {
    app = await buildApp()
    await sessionsModule.realtime!(await startRealtime(app))
    await app.listen({ host: '127.0.0.1', port: 0 })
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
    const setup = body(await call({ method: 'POST', url: '/api/v1/setup', payload: { username: 'root', password: 'root password' } }), AuthResponse)
    admin = bearer(setup.token)
    adminId = setup.user.id
  })
  afterAll(async () => {
    await sessionsModule.stop!()
    await app.close()
  })

  const call = (options: InjectOptions) => app.inject(options)
  const bearer = (token: string) => ({ authorization: `Bearer ${token}` })
  const signup = async (username: string) => {
    const response = body(await call({ method: 'POST', url: '/api/v1/auth/signup', payload: { username, password: `${username} password` } }), AuthResponse)
    return { user: response.user, headers: bearer(response.token), token: response.token }
  }
  const remove = (headers: Record<string, string>, payload: object) => call({ method: 'DELETE', url: '/api/v1/me', headers, payload })
  const deletion = async (headers: Record<string, string>) => body(await call({ url: '/api/v1/me/deletion', headers }), AccountDeletion)

  describe('waiting for approval', () => {
    it('reads only its own account until an admin approves it', async () => {
      const { user, headers } = await signup('waiting')
      expect(user.role).toBe('pending')

      expect((await call({ url: '/api/v1/auth/me', headers })).json()).toMatchObject({ username: 'waiting', role: 'pending' })
      expect((await call({ url: '/api/v1/setup/status' })).json().pendingMessage).toEqual(expect.any(String))
      expect(await deletion(headers)).toEqual({ confirm: 'password', twoFactor: false, blocked: null })
      for (const [method, path] of [
        ['GET', '/api/v1/me/settings'], ['GET', '/api/v1/library/albums'], ['GET', '/api/v1/home'], ['GET', '/api/v1/search?q=a'],
        ['GET', '/api/v1/auth/app-passwords'], ['GET', '/api/v1/auth/security'], ['GET', '/api/v1/admin/users'],
        ['GET', `/api/v1/tracks/${newId()}/playback`], ['GET', `/api/v1/stream/${newId()}`], ['PUT', `/api/v1/me/likes/album/${newId()}`],
      ] as const) {
        expect(errorCode(await call({ method, url: path, headers }), 403), `${method} ${path}`).toBe('pending_approval')
      }
      // Nor a credential that would outlive the wait.
      const created = await call({ method: 'POST', url: '/api/v1/auth/app-passwords', headers, payload: { name: 'Phone', currentPassword: 'waiting password' } })
      expect(errorCode(created, 403)).toBe('pending_approval')
      expect((await call({ method: 'POST', url: '/api/v1/auth/logout', headers })).statusCode).toBe(200)
    })

    it('refuses its app passwords, API tokens and stream links', async () => {
      const { user } = await signup('planted')
      // As if made before it went back to waiting: nothing it holds lets it in.
      const subsonic = await createAppPassword(user.id, 'Subsonic')
      const token = await createAppPassword(user.id, 'Token', { scopes: ['library:read'] })
      const ping = (await call({ url: `/rest/ping?f=json&apiKey=${subsonic.secret}` })).json()['subsonic-response']
      expect(ping).toMatchObject({ status: 'failed', error: { code: 50 } })
      const classic = (await call({ url: `/rest/ping?f=json&u=planted&p=${subsonic.secret}` })).json()['subsonic-response']
      expect(classic).toMatchObject({ status: 'failed', error: { code: 50 } })
      expect(errorCode(await call({ url: '/api/v1/library/albums', headers: bearer(token.secret!) }), 403)).toBe('pending_approval')

      const album = await createAlbum({ owned: true, tracks: [{ title: 'Quiet', durationMs: 1000 }] })
      const fileId = album.tracks[0]!.fileId!
      const signed = new URL(signStreamUrl(fileId, 'original', user.id).url, url)
      expect(await verifyStreamSignature(fileId, 'original', Object.fromEntries(signed.searchParams))).toBeNull()
      expect((await call({ url: `${signed.pathname}${signed.search}` })).statusCode).toBe(403)
    })

    it('hears its approval over the socket, which then carries the session', async () => {
      const { user, token } = await signup('listener')
      const socket: SquirmySocket = connect(url, { path: '/socket.io', transports: ['websocket'], reconnection: false, auth: { token } })
      try {
        await new Promise<void>((resolve, reject) => {
          socket.once('connect', resolve)
          socket.once('connect_error', reject)
        })
        // Connected, but nothing answers for the session while it waits.
        const hello = socket.timeout(500).emitWithAck('session:hello', { device: { id: 'waiting-phone', name: 'Phone', kind: 'ios' }, canPlay: true, detached: false })
        await expect(hello).rejects.toThrow()

        const heard = new Promise<readonly (readonly unknown[])[]>((resolve) => socket.once('invalidate', ({ keys }) => resolve(keys)))
        const closed = new Promise<string>((resolve) => socket.once('disconnect', resolve))
        const approved = await call({ method: 'POST', url: `/api/v1/admin/users/${user.id}/approve`, headers: admin, payload: {} })
        expect(approved.json().role).toBe('member')
        expect(await heard).toContainEqual(['me'])
        expect(await closed).toBe('io server disconnect')

        socket.connect()
        await new Promise<void>((resolve) => socket.once('connect', resolve))
        const answer = await socket.timeout(2000).emitWithAck('session:hello', { device: { id: 'waiting-phone', name: 'Phone', kind: 'ios' }, canPlay: true, detached: false })
        expect(answer).toMatchObject({ devices: [expect.objectContaining({ id: 'waiting-phone' })] })
      } finally {
        socket.disconnect()
      }
    })
  })

  describe('deleting your own account', () => {
    it('confirms with the password, then removes everything that was only theirs', async () => {
      const { user, headers } = await signup('leaving')
      await call({ method: 'POST', url: `/api/v1/admin/users/${user.id}/approve`, headers: admin, payload: { canUpload: true } })
      const appPassword = await createAppPassword(user.id, 'Car')
      const album = await createAlbum({ owned: true, tracks: [{ title: 'Kept', durationMs: 1000 }] })
      await db.insert(likes).values({ userId: user.id, entityType: 'album', entityId: album.albumId })
      const uploadId = newId()
      await db.insert(imports).values({ id: uploadId, kind: 'upload', source: 'upload', status: 'completed', userId: user.id, stagingPath: '/nowhere' })
      const created = await call({ method: 'POST', url: '/api/v1/playlists', headers, payload: { name: 'Mine' } })
      expect(created.statusCode).toBe(201)

      expect(errorCode(await remove(headers, {}), 400)).toBe('current_password_required')
      const wrong = await remove(headers, { currentPassword: 'not it' })
      expect(errorCode(wrong, 403)).toBe('invalid_credentials')
      expect((await call({ url: '/api/v1/auth/me', headers })).statusCode).toBe(200)

      const web = await call({ method: 'DELETE', url: '/api/v1/me', headers: { ...headers, 'x-squirmy-client': 'web' }, payload: { currentPassword: 'leaving password' } })
      expect(web.statusCode).toBe(200)
      expect(web.cookies).toContainEqual(expect.objectContaining({ name: 'squirmy_session', value: '' }))
      expect((await call({ url: '/api/v1/auth/me', headers })).statusCode).toBe(401)
      expect((await call({ url: `/rest/ping?f=json&apiKey=${appPassword.secret}` })).json()['subsonic-response'].status).toBe('failed')
      expect(await db.select().from(users).where(eq(users.id, user.id))).toEqual([])
      for (const table of [authSessions, appPasswords, likes]) expect(await db.select().from(table).where(eq(table.userId, user.id))).toEqual([])
      expect(await db.select().from(playlists).where(eq(playlists.ownerId, user.id))).toEqual([])
      // What they gave the shared library stays, with no uploader.
      expect((await db.select().from(imports).where(eq(imports.id, uploadId)))[0]?.userId).toBeNull()
    })

    it('asks for a code too when two-factor is on', async () => {
      const { user, headers } = await signup('careful')
      await call({ method: 'POST', url: `/api/v1/admin/users/${user.id}/approve`, headers: admin, payload: {} })
      const setup = body(await call({ method: 'POST', url: '/api/v1/auth/two-factor/setup', headers, payload: { currentPassword: 'careful password' } }), TwoFactorSetup)
      const key = base32Decode(setup.secret)
      const { recoveryCodes } = body(await call({ method: 'POST', url: '/api/v1/auth/two-factor/enable', headers, payload: { code: hotp(key, totpStep()) } }), RecoveryCodes)
      expect(await deletion(headers)).toMatchObject({ confirm: 'password', twoFactor: true })

      expect(errorCode(await remove(headers, { currentPassword: 'careful password' }), 400)).toBe('code_required')
      expect(errorCode(await remove(headers, { currentPassword: 'careful password', code: '000000' }), 403)).toBe('invalid_code')
      expect((await remove(headers, { currentPassword: 'careful password', code: recoveryCodes[0] })).statusCode).toBe(200)
      expect(await db.select().from(users).where(eq(users.id, user.id))).toEqual([])
    })

    it('has an account without a password type its username', async () => {
      const user = await insertSsoUser({ username: 'Sky', displayName: null, email: null, role: 'member', identity: { issuer: 'https://id.example', subject: 'sky', claims: {} } })
      const headers = bearer((await createSession(db, { userId: user.id, clientKind: 'test', method: 'sso' })).token)
      expect(await deletion(headers)).toMatchObject({ confirm: 'username', twoFactor: false })
      expect(errorCode(await remove(headers, { username: 'someone' }), 403)).toBe('username_mismatch')
      expect((await remove(headers, { username: 'sky' })).statusCode).toBe(200)
    })

    it('lets a waiting account delete itself', async () => {
      const { user, headers } = await signup('changed-mind')
      expect((await remove(headers, { currentPassword: 'changed-mind password' })).statusCode).toBe(200)
      expect(await db.select().from(users).where(eq(users.id, user.id))).toEqual([])
    })

    it('never deletes the last active admin', async () => {
      expect(await deletion(admin)).toMatchObject({ blocked: 'last_admin' })
      expect(errorCode(await remove(admin, { currentPassword: 'root password' }), 409)).toBe('last_admin')

      const deputy = await call({ method: 'POST', url: '/api/v1/admin/users', headers: admin, payload: { username: 'deputy', password: 'deputy password', role: 'admin' } })
      expect(await deletion(admin)).toMatchObject({ blocked: null })
      const deputyLogin = body(await call({ method: 'POST', url: '/api/v1/auth/login', payload: { username: 'deputy', password: 'deputy password' } }), AuthResponse)
      expect((await remove(bearer(deputyLogin.token), { currentPassword: 'deputy password' })).statusCode).toBe(200)
      expect(await db.select().from(users).where(eq(users.id, deputy.json().id))).toEqual([])
      expect(await db.select().from(users).where(eq(users.id, adminId))).toHaveLength(1)
    })

    it('is refused while the admin has turned it off', async () => {
      const { headers } = await signup('stuck')
      await updateServerSettings({ accountDeletionEnabled: false })
      try {
        expect(await deletion(headers)).toMatchObject({ blocked: 'disabled' })
        expect(errorCode(await remove(headers, { currentPassword: 'stuck password' }), 403)).toBe('account_deletion_disabled')
        expect((await call({ url: '/api/v1/auth/me', headers })).statusCode).toBe(200)
      } finally {
        await updateServerSettings({ accountDeletionEnabled: true })
      }
    })
  })
})
