import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import {
  ApproveUserRequest, CreateUserRequest, DirectoryQuery, Id, queryKeys, UpdateServerSettings, UpdateUserRequest,
  type DirectoryListing, type JobQueueStats, type Ok, type ServerSettings, type SsoTestResult, type User, type UserList, type UserSecurity,
} from '@squirmy/contracts'
import { and, asc, eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { db } from '../../database/client.js'
import { users } from '../../database/schema.js'
import { requireAdmin } from '../../lib/auth.js'
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js'
import { getServerSettings, invalidateServerSettings, updateServerSettings } from '../../lib/settings.js'
import { getQueueStats } from '../../jobs/index.js'
import { disconnectSockets, invalidate } from '../../realtime/index.js'
import { dropUserChallenges } from '../auth/challenges.js'
import { forgetSsoDiscovery, hasSsoIdentity, ssoProvider, testSsoProvider } from '../auth/sso.js'
import {
  deleteAccount, emailKey, hashPassword, insertUser, keepAnAdmin, listSessions, uniqueUserConflict, revokeAppPasswords, revokeUserSession, revokeUserSessions, toUser,
} from '../auth/service.js'
import { listPasskeys, revokePasskeys } from '../auth/passkeys.js'
import { disableTwoFactor, twoFactorEnabled } from '../auth/two-factor.js'
import { markEnrichmentStale } from '../enrichment/stale.js'
import { explicitRoots } from '../userdata/settings.js'
import { queueNewlyPossibleMatching } from '../matching/retry.js'
import { queueSonicSweep } from '../sonic/index.js'
import { checkImportSettings } from '../imports/settings.js'
import { remotes } from '../sessions/service.js'
import { registerHostRoutes } from './host.js'

const IdParams = z.object({ id: Id })
const SessionParams = z.object({ id: Id, sessionId: Id })

async function requireUserRow(id: string) {
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.id, id))
  if (!row) throw notFound('No such user')
}

const DRIVE_LETTERS = Array.from({ length: 26 }, (_, index) => `${String.fromCharCode(65 + index)}:\\`)
const WINDOWS_DRIVE_ROOT = /^[A-Za-z]:[\\/]$/

export type DirectoryFs = {
  platform?: NodeJS.Platform
  realpath?: (target: string) => Promise<string>
  stat?: (target: string) => Promise<{ isDirectory(): boolean }>
  readdir?: (target: string) => Promise<Array<{ name: string; isDirectory(): boolean; isSymbolicLink(): boolean }>>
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
  let entries
  try {
    entries = await readDir(directory)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EACCES' || code === 'EPERM') throw forbidden('The server cannot read that directory', 'permission_denied')
    throw error
  }
  const directories: DirectoryListing['directories'] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const full = pathApi.join(directory, entry.name)
    // A symlink counts when it points at a directory; broken links are skipped.
    const isDirectory = entry.isDirectory() || (entry.isSymbolicLink() && await statPath(full).then((info) => info.isDirectory(), () => false))
    if (isDirectory) directories.push({ name: entry.name, path: full })
  }
  directories.sort((a, b) => a.name.localeCompare(b.name))
  const rawParent = pathApi.dirname(directory)
  // On Windows a drive root's dirname is itself, so point parent at the virtual '/' drive list.
  const parent = platform === 'win32' && WINDOWS_DRIVE_ROOT.test(directory)
    ? '/'
    : rawParent === directory ? null : rawParent
  return { path: directory, parent, directories }
}

export async function adminRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (request) => {
    requireAdmin(request)
  })

  // Accounts waiting for approval first, oldest first, as they joined; then everyone by name.
  app.get('/admin/users', async (): Promise<UserList> => {
    const rows = await db.select().from(users)
      .orderBy(sql`${users.role} = 'pending' desc`, sql`case when ${users.role} = 'pending' then ${users.createdAt} end`, asc(users.usernameKey))
    return { items: rows.map(toUser), nextCursor: null }
  })

  app.post('/admin/users', async (request, reply): Promise<User> => {
    const body = CreateUserRequest.parse(request.body)
    const user = await insertUser(db, body)
    await invalidate('admins', [queryKeys.adminUsers()])
    reply.code(201)
    return toUser(user)
  })

  app.patch('/admin/users/:id', async (request): Promise<User> => {
    const { id } = IdParams.parse(request.params)
    const body = UpdateUserRequest.parse(request.body)
    const updated = await db.transaction(async (tx) => {
      if (body.email !== undefined) {
        await tx.update(users).set({ email: body.email, emailKey: emailKey(body.email) }).where(eq(users.id, id)).catch(uniqueUserConflict)
      }
      const [current] = await tx.select().from(users).where(eq(users.id, id)).for('update')
      if (!current) throw notFound('No such user')
      // A waiting account gets its role by approval, which says what it was approved as.
      if (current.role === 'pending' && body.role !== undefined) throw conflict('Approve this account first', 'pending_approval')
      const losesAdmin = current.role === 'admin' && !current.disabledAt && (body.role === 'member' || body.disabled === true)
      if (losesAdmin) await keepAnAdmin(tx, id)
      const [row] = await tx.update(users).set({
        displayName: body.displayName,
        role: body.role,
        canUpload: body.canUpload,
        canAcquire: body.canAcquire,
        explicitRestricted: body.explicitRestricted,
        ...(body.disabled !== undefined && { disabledAt: body.disabled ? current.disabledAt ?? new Date() : null }),
        ...(body.password !== undefined && { passwordHash: await hashPassword(body.password) }),
        updatedAt: new Date(),
      }).where(eq(users.id, id)).returning()
      if (body.password !== undefined || body.disabled) {
        await revokeUserSessions(tx, id)
        await dropUserChallenges(tx, id)
        // An app password or a passkey added by whoever had the account would survive the reset.
        await revokeAppPasswords(tx, id)
        await revokePasskeys(tx, id)
      }
      return row!
    })
    // Sockets carry the role and session they connected with; make them reconnect.
    if (body.role !== undefined || body.disabled || body.password !== undefined) await disconnectSockets(id)
    if (body.disabled || body.password !== undefined) await remotes.endForUser(id)
    await invalidate('admins', [queryKeys.adminUsers()])
    const catalogChanged = body.explicitRestricted !== undefined || body.canAcquire !== undefined || body.role !== undefined
    await invalidate({ user: id }, catalogChanged ? [...explicitRoots, queryKeys.wants()] : [queryKeys.me()])
    return toUser(updated)
  })

  /** Lets a waiting account in, as what the admin picks. Denying one is deleting it. */
  app.post('/admin/users/:id/approve', async (request): Promise<User> => {
    const { id } = IdParams.parse(request.params)
    const body = ApproveUserRequest.parse(request.body ?? {})
    const [row] = await db.update(users)
      .set({ role: body.role, canUpload: body.canUpload, canAcquire: body.canAcquire, updatedAt: new Date() })
      .where(and(eq(users.id, id), eq(users.role, 'pending')))
      .returning()
    if (!row) {
      await requireUserRow(id)
      throw conflict('This account isn’t waiting for approval', 'not_pending')
    }
    // Its sockets connected while it waited, without the session; on reconnecting they get it,
    // and the waiting screen, asking who it is, finds the account approved and opens the app.
    await invalidate({ user: id }, [queryKeys.me()])
    await disconnectSockets(id)
    await invalidate('admins', [queryKeys.adminUsers()])
    return toUser(row)
  })

  app.delete('/admin/users/:id', async (request): Promise<Ok> => {
    const { id } = IdParams.parse(request.params)
    if (!await deleteAccount(id)) throw notFound('No such user')
    await disconnectSockets(id)
    await remotes.endForUser(id, true)
    await invalidate('admins', [queryKeys.adminUsers()])
    return { ok: true }
  })

  app.get('/admin/users/:id/security', async (request): Promise<UserSecurity> => {
    const { id } = IdParams.parse(request.params)
    await requireUserRow(id)
    return { twoFactorEnabled: await twoFactorEnabled(id), sessions: await listSessions(id, request.authSessionId), passkeys: await listPasskeys(id) }
  })

  app.delete('/admin/users/:id/sessions/:sessionId', async (request): Promise<Ok> => {
    const { id, sessionId } = SessionParams.parse(request.params)
    if (!await revokeUserSession(id, sessionId)) throw notFound('No such session')
    await disconnectSockets(id, { only: sessionId })
    return { ok: true }
  })

  app.delete('/admin/users/:id/sessions', async (request): Promise<Ok> => {
    const { id } = IdParams.parse(request.params)
    await requireUserRow(id)
    // An admin signing themselves out everywhere keeps the session they are using.
    const keep = id === request.user!.id ? request.authSessionId ?? undefined : undefined
    await revokeUserSessions(db, id, keep)
    await disconnectSockets(id, keep ? { except: keep } : {})
    return { ok: true }
  })

  /** For someone who lost their authenticator and their recovery codes. Their sessions stay. */
  app.delete('/admin/users/:id/two-factor', async (request): Promise<Ok> => {
    const { id } = IdParams.parse(request.params)
    // An admin's own second factor is turned off from their settings, with their password and a
    // code, so a borrowed admin session cannot remove it here.
    if (id === request.user!.id) throw forbidden('Turn off your own two-factor authentication in Settings → Security', 'own_two_factor')
    await requireUserRow(id)
    await disableTwoFactor(db, id)
    return { ok: true }
  })

  app.get('/admin/settings', async (): Promise<ServerSettings> => getServerSettings())

  app.patch('/admin/settings', async (request): Promise<ServerSettings> => {
    const admin = requireAdmin(request)
    const patch = await checkImportSettings(UpdateServerSettings.parse(request.body))
    invalidateServerSettings()
    const before = await getServerSettings()
    // Password sign-in goes off only while single sign-on works and this admin can use it, so
    // nobody locks the server's admins out with one switch.
    const next = { ...before, ...patch }
    if (next.passwordLoginDisabled && (patch.passwordLoginDisabled || patch.ssoEnabled === false || patch.ssoIssuerUrl !== undefined || patch.ssoClientId !== undefined)) {
      const ready = next.ssoEnabled && next.ssoIssuerUrl && next.ssoClientId && before.ssoCallbackUrl
      if (!ready || !await hasSsoIdentity(admin.id)) {
        throw conflict('Turn password sign-in off once single sign-on is set up and you have signed in with it (Settings → Security → Connect).', 'sso_required')
      }
    }
    if (Object.keys(patch).some((key) => key.startsWith('sso'))) forgetSsoDiscovery()
    const settings = await updateServerSettings(patch)
    // Owned by the enrichment module: music enriched without a source that is now on.
    await markEnrichmentStale(before, settings)
    // Owned by the matching module: identification that was not possible before.
    await queueNewlyPossibleMatching(before, settings)
    // Owned by the sonic module: analysis switched on starts now.
    await queueSonicSweep(before, settings)
    await invalidate('admins', [queryKeys.admin()])
    // Sign-in screens, waiting screens and web file-download menus read these from the setup status.
    const statusFields = ['serverName', 'ssoEnabled', 'ssoName', 'passwordLoginDisabled', 'newAccounts', 'pendingMessage', 'fileDownloads'] as const
    if (statusFields.some((key) => before[key] !== settings[key])) {
      await invalidate('all', [queryKeys.setupStatus()])
    }
    if (before.lrclibEnabled !== settings.lrclibEnabled) {
      await invalidate('all', [['track'], ['album'], queryKeys.home(), queryKeys.library(), queryKeys.likes(), queryKeys.playlists(), queryKeys.search(), ['lyrics']])
    }
    // Clients read the switch from the setup status, and Home and the wantlist answer
    // differently with it off, so open apps show or hide the wantlist without a reload.
    if (before.wantlistEnabled !== settings.wantlistEnabled) {
      await invalidate('all', [queryKeys.setupStatus(), queryKeys.home(), queryKeys.wants()])
    }
    // Owned by the share module: clients offer Share from the setup status.
    if (before.sharingEnabled !== settings.sharingEnabled) await invalidate('all', [queryKeys.setupStatus(), queryKeys.shares()])
    return settings
  })

  /** Loads the provider's discovery document with the saved settings, so the admin knows before anyone signs in. */
  app.post('/admin/sso/test', async (): Promise<SsoTestResult> => {
    const provider = await ssoProvider({ evenIfOff: true })
    if (!provider) return { ok: false, issuer: null, message: 'Set the issuer URL and the client ID first. PUBLIC_URL must be set too, for the callback address.' }
    try {
      const { issuer } = await testSsoProvider(provider)
      return { ok: true, issuer, message: `Found ${issuer}.` }
    } catch (error) {
      return { ok: false, issuer: null, message: `Couldn’t load the provider’s configuration: ${(error as Error).message}` }
    }
  })

  app.get('/admin/jobs', async (): Promise<JobQueueStats[]> => getQueueStats())

  app.get('/admin/fs', async (request): Promise<DirectoryListing> => {
    const query = DirectoryQuery.parse(request.query)
    if (query.path !== undefined && !path.isAbsolute(query.path)) throw badRequest('Give an absolute path', 'relative_path')
    return listDirectories(query.path ?? homedir())
  })

  registerHostRoutes(app)
}
