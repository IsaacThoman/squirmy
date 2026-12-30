import { createHash, timingSafeEqual } from 'node:crypto'
import { APP_PASSWORD_LIMIT, type ApiTokenScope, type AppPassword, type AuthSession, type ClientDevice, type SignInMethod, type User } from '@squirmy/contracts'
import argon2 from 'argon2'
import { and, count, desc, eq, getTableColumns, gt, isNull, lt, ne, or, sql } from 'drizzle-orm'
import { getConfig } from '../../config.js'
import { db, type Executor, type Transaction } from '../../database/client.js'
import { appPasswords, authSessions, blockedArtists, devices, ssoIdentities, users } from '../../database/schema.js'
import type { AuthUser } from '../../lib/auth.js'
import { AppError, conflict } from '../../lib/errors.js'
import { decrypt, encrypt, hashToken, randomToken } from '../../lib/crypto.js'
import { newId } from '../../lib/ids.js'

const sessionLifetimeMs = 180 * 24 * 60 * 60 * 1000
/** Devices kept per user; clients choose their ids, so the least recently seen go first. */
const deviceLimit = 100
const lastSeenIntervalMs = 60 * 1000
const defaultAuthCacheTtlMs = 15_000
const authCacheLimit = 2_048

type CachedSession = { user: AuthUser; sessionId: string; lastSeenAt: Date; expiresAt: Date; cachedUntil: number }
type CachedApiToken = { user: AuthUser; appPasswordId: string; scopes: ApiTokenScope[]; lastUsedAt: Date | null; expiresAt: Date | null; cachedUntil: number }
type CachedAppKey = { user: AuthUser; appPasswordId: string; lastUsedAt: Date | null; expiresAt: Date | null; cachedUntil: number }
type CachedAppSecret = { id: string; secret: string; lastUsedAt: Date | null; expiresAt: Date | null }
type CachedUserAppPasswords = { user: AuthUser; passwords: CachedAppSecret[]; cachedUntil: number }

const sessionCache = new Map<string, CachedSession>()
const apiTokenCache = new Map<string, CachedApiToken>()
const appKeyCache = new Map<string, CachedAppKey>()
const userAppPasswordCache = new Map<string, CachedUserAppPasswords>()

const sessionInFlight = new Map<string, Promise<{ user: AuthUser; sessionId: string; expiresAt: Date } | null>>()
const apiTokenInFlight = new Map<string, Promise<{ user: AuthUser; scopes: ApiTokenScope[] } | null>>()
const appKeyInFlight = new Map<string, Promise<(AuthUser & { appPasswordId: string }) | null>>()
const userAppPasswordInFlight = new Map<string, Promise<CachedUserAppPasswords | null>>()

const touchingSessions = new Set<string>()
const touchingAppPasswords = new Set<string>()
let authCacheGeneration = 0
let authCacheTtlOverride: number | undefined

function authCacheTtl(): number {
  return authCacheTtlOverride ?? (getConfig().NODE_ENV === 'test' ? 0 : defaultAuthCacheTtlMs)
}

/** Overrides the in-process auth cache TTL (for tests). Pass undefined to restore defaults. */
export function setAuthCacheTtl(ms: number | undefined) {
  authCacheTtlOverride = ms
  if (ms === 0) clearAuthCache()
}

export function clearAuthCache() {
  sessionCache.clear()
  apiTokenCache.clear()
  appKeyCache.clear()
  userAppPasswordCache.clear()
  authCacheGeneration += 1
}

export function invalidateAuthSession(sessionId: string) {
  authCacheGeneration += 1
  for (const [key, entry] of sessionCache) {
    if (entry.sessionId === sessionId) sessionCache.delete(key)
  }
}

function dropUserAppPasswordCaches(userId: string) {
  for (const [key, entry] of apiTokenCache) {
    if (entry.user.id === userId) apiTokenCache.delete(key)
  }
  for (const [key, entry] of appKeyCache) {
    if (entry.user.id === userId) appKeyCache.delete(key)
  }
  for (const [key, entry] of userAppPasswordCache) {
    if (entry.user.id === userId) userAppPasswordCache.delete(key)
  }
}

function invalidateUserAppPasswords(userId: string) {
  authCacheGeneration += 1
  dropUserAppPasswordCaches(userId)
}

function invalidateAppPassword(userId: string, id: string) {
  authCacheGeneration += 1
  for (const [key, entry] of apiTokenCache) {
    if (entry.appPasswordId === id) apiTokenCache.delete(key)
  }
  for (const [key, entry] of appKeyCache) {
    if (entry.appPasswordId === id) appKeyCache.delete(key)
  }
  for (const [key, entry] of userAppPasswordCache) {
    if (entry.user.id === userId) userAppPasswordCache.delete(key)
  }
}

export function invalidateAuthUser(userId: string, options: { except?: string } = {}) {
  authCacheGeneration += 1
  for (const [key, entry] of sessionCache) {
    if (entry.user.id === userId && entry.sessionId !== options.except) sessionCache.delete(key)
  }
  dropUserAppPasswordCaches(userId)
}

function storeBounded<T>(cache: Map<string, T>, key: string, entry: T) {
  cache.delete(key)
  cache.set(key, entry)
  if (cache.size > authCacheLimit) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
}

function touchSessionAsync(sessionId: string, now: Date, expiresAt: Date) {
  if (touchingSessions.has(sessionId)) return
  touchingSessions.add(sessionId)
  void (async () => {
    try {
      await db.update(authSessions)
        .set({ lastSeenAt: now, expiresAt })
        .where(eq(authSessions.id, sessionId))
    } catch {
      // Sliding-expiry refresh is best-effort and retried on a subsequent request.
    } finally {
      touchingSessions.delete(sessionId)
    }
  })()
}

function touchAppPasswordAsync(id: string, now: Date) {
  if (touchingAppPasswords.has(id)) return
  touchingAppPasswords.add(id)
  void (async () => {
    try {
      await db.update(appPasswords).set({ lastUsedAt: now }).where(and(
        eq(appPasswords.id, id),
        or(isNull(appPasswords.lastUsedAt), lt(appPasswords.lastUsedAt, new Date(now.getTime() - lastSeenIntervalMs))),
      ))
    } catch {
      // Last-used refresh is best-effort and retried on a subsequent request.
    } finally {
      touchingAppPasswords.delete(id)
    }
  })()
}

const { passwordHash: _passwordHash, ...userColumns } = getTableColumns(users)

export function usernameKey(username: string) {
  return username.trim().toLowerCase()
}

/**
 * Whether explicit songs play for the user: their own `allowExplicit` setting, unless an admin
 * restricted it. `catalog/explicit.ts` applies the same rule in SQL (`explicitAllowed`).
 */
function allowsExplicit(row: Pick<AuthUser, 'explicitRestricted' | 'settings'>): boolean {
  return !row.explicitRestricted && row.settings.allowExplicit !== false
}

export function toUser(row: AuthUser): User {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
    canUpload: row.canUpload,
    canAcquire: row.canAcquire,
    createdAt: row.createdAt.toISOString(),
    disabled: row.disabledAt !== null,
    email: row.email,
    explicitRestricted: row.explicitRestricted,
    allowsExplicit: allowsExplicit(row),
    blockedArtistIds: [],
  }
}

/** `toUser` with the user's blocked artists loaded on `executor` (for `/auth/me` and sign-in). */
export async function toCurrentUser(row: AuthUser, executor: Executor = db): Promise<User> {
  const blocked = await executor
    .select({ artistId: blockedArtists.artistId })
    .from(blockedArtists)
    .where(eq(blockedArtists.userId, row.id))
    .orderBy(desc(blockedArtists.createdAt), desc(blockedArtists.artistId))
  return { ...toUser(row), blockedArtistIds: blocked.map((one) => one.artistId) }
}

/**
 * Each argon2 run takes 64 MiB and one of libuv's four threads, which also serve file
 * reads for streaming and artwork. At most two run at once and a bounded number wait, so
 * a flood of sign-ins slows sign-ins rather than playback for everyone.
 */
const hashSlots = 2
const hashQueueLimit = 64
let hashing = 0
const waiting: (() => void)[] = []

async function withHashSlot<T>(work: () => Promise<T>): Promise<T> {
  if (hashing < hashSlots) hashing += 1
  else if (waiting.length >= hashQueueLimit) throw new AppError(503, 'busy', 'The server is busy. Try again in a moment.')
  else await new Promise<void>((resolve) => waiting.push(resolve))
  try {
    return await work()
  } finally {
    // A waiter takes over this slot; otherwise it is free again.
    const next = waiting.shift()
    if (next) next()
    else hashing -= 1
  }
}

export function hashPassword(password: string) {
  return withHashSlot(() => argon2.hash(password, { type: argon2.argon2id }))
}

let dummyHash: Promise<string> | undefined

/**
 * Checks a username and password. An unknown username still costs one argon2 verification,
 * so response time does not reveal which usernames exist.
 */
export async function verifyCredentials(username: string, password: string): Promise<(AuthUser & { passwordHash: string | null }) | null> {
  const [row] = await db.select().from(users).where(eq(users.usernameKey, usernameKey(username)))
  dummyHash ??= hashPassword(randomToken()).catch((error: unknown) => {
    dummyHash = undefined
    throw error
  })
  const hash = row?.passwordHash ?? await dummyHash
  const valid = await withHashSlot(() => argon2.verify(hash, password)).catch((error: unknown) => {
    if (error instanceof AppError) throw error
    return false
  })
  // An account without a password (made by single sign-on) never matches, at the same cost.
  return row?.passwordHash && valid ? row : null
}

export type NewSession = { token: string; sessionId: string }

/** Opens a session. Only the token's hash is stored; the token goes back to the client once. */
export async function createSession(executor: Executor, input: {
  userId: string
  device?: ClientDevice
  clientKind: string
  userAgent?: string
  method?: SignInMethod
}): Promise<NewSession> {
  const token = randomToken()
  const sessionId = newId()
  await executor.insert(authSessions).values({
    id: sessionId,
    userId: input.userId,
    tokenHash: hashToken(token),
    deviceId: input.device?.id,
    clientKind: input.clientKind,
    userAgent: input.userAgent?.slice(0, 500),
    method: input.method,
    expiresAt: new Date(Date.now() + sessionLifetimeMs),
  })
  if (input.device) await rememberDevice(executor, input.userId, input.device)
  return { token, sessionId }
}

/**
 * Records a device as seen. A new device also prunes the user's list: devices not seen
 * for as long as a session lasts (none of their sign-ins can still be valid, so they only
 * come back by signing in again, which records them anew), then all but the `deviceLimit`
 * most recently seen.
 */
export async function rememberDevice(executor: Executor, userId: string, device: ClientDevice) {
  const { id, name, kind } = device
  const [row] = await executor.insert(devices).values({ userId, id, name, kind })
    .onConflictDoUpdate({ target: [devices.userId, devices.id], set: { name, kind, lastSeenAt: new Date() } })
    .returning({ inserted: sql<boolean>`xmax = 0` })
  if (!row?.inserted) return
  await executor.execute(sql`
    delete from ${devices} where ${devices.userId} = ${userId} and (${devices.lastSeenAt} < now() - ${`${sessionLifetimeMs} milliseconds`}::interval or ${devices.id} not in (
      select ${devices.id} from ${devices} where ${devices.userId} = ${userId}
      order by ${devices.lastSeenAt} desc limit ${deviceLimit}))`)
}

/** The device a sign-in was made from, when it named one. */
export async function sessionDevice(sessionId: string): Promise<string | null> {
  const [row] = await db.select({ deviceId: authSessions.deviceId }).from(authSessions).where(eq(authSessions.id, sessionId))
  return row?.deviceId ?? null
}

/**
 * Resolves a session token. Sessions slide: each use pushes the expiry out again, written
 * at most once a minute in the background. Active sessions are cached briefly in-process
 * and dropped immediately when revoked or when the account changes.
 */
export async function authenticateToken(token: string): Promise<{ user: AuthUser; sessionId: string; expiresAt: Date } | null> {
  const tokenHash = hashToken(token)
  const now = new Date()
  const nowMs = now.getTime()
  const ttl = authCacheTtl()
  if (ttl > 0) {
    const hit = sessionCache.get(tokenHash)
    if (hit) {
      if (hit.cachedUntil > nowMs && hit.expiresAt.getTime() > nowMs) {
        sessionCache.delete(tokenHash)
        sessionCache.set(tokenHash, hit)
        if (nowMs - hit.lastSeenAt.getTime() > lastSeenIntervalMs) {
          const nextExpiresAt = new Date(nowMs + sessionLifetimeMs)
          hit.lastSeenAt = now
          hit.expiresAt = nextExpiresAt
          touchSessionAsync(hit.sessionId, now, nextExpiresAt)
        }
        return { user: hit.user, sessionId: hit.sessionId, expiresAt: hit.expiresAt }
      }
      sessionCache.delete(tokenHash)
    }
  }
  const generation = authCacheGeneration
  const flightKey = `${generation}:${tokenHash}`
  const existing = sessionInFlight.get(flightKey)
  if (existing) return existing
  const pending = (async () => {
    const [row] = await db
      .select({ user: userColumns, sessionId: authSessions.id, lastSeenAt: authSessions.lastSeenAt, expiresAt: authSessions.expiresAt })
      .from(authSessions)
      .innerJoin(users, eq(users.id, authSessions.userId))
      .where(and(eq(authSessions.tokenHash, tokenHash), gt(authSessions.expiresAt, now)))
    if (!row || row.user.disabledAt) return null
    let lastSeenAt = row.lastSeenAt
    let expiresAt = row.expiresAt
    if (nowMs - row.lastSeenAt.getTime() > lastSeenIntervalMs) {
      lastSeenAt = now
      expiresAt = new Date(nowMs + sessionLifetimeMs)
      touchSessionAsync(row.sessionId, now, expiresAt)
    }
    if (ttl > 0 && authCacheGeneration === generation) {
      storeBounded(sessionCache, tokenHash, {
        user: row.user,
        sessionId: row.sessionId,
        lastSeenAt,
        expiresAt,
        cachedUntil: Math.min(nowMs + ttl, expiresAt.getTime()),
      })
    }
    return { user: row.user, sessionId: row.sessionId, expiresAt }
  })().finally(() => {
    sessionInFlight.delete(flightKey)
  })
  sessionInFlight.set(flightKey, pending)
  return pending
}

export async function revokeSession(sessionId: string) {
  await db.delete(authSessions).where(eq(authSessions.id, sessionId))
  invalidateAuthSession(sessionId)
}

/** A user's live sessions, most recently used first, with the name of the device each came from. */
export async function listSessions(userId: string, currentSessionId: string | null): Promise<AuthSession[]> {
  const rows = await db.select({ session: authSessions, deviceName: devices.name })
    .from(authSessions)
    .leftJoin(devices, and(eq(devices.userId, authSessions.userId), eq(devices.id, authSessions.deviceId)))
    .where(and(eq(authSessions.userId, userId), gt(authSessions.expiresAt, new Date())))
    .orderBy(desc(authSessions.lastSeenAt))
  return rows.map(({ session, deviceName }) => ({
    id: session.id,
    current: session.id === currentSessionId,
    clientKind: session.clientKind,
    deviceName: deviceName ?? null,
    userAgent: session.userAgent,
    method: session.method,
    createdAt: session.createdAt.toISOString(),
    lastSeenAt: session.lastSeenAt.toISOString(),
    expiresAt: session.expiresAt.toISOString(),
  }))
}

/** Ends one of a user's sessions. Resolves to whether it was theirs and still open. */
export async function revokeUserSession(userId: string, sessionId: string): Promise<boolean> {
  const deleted = await db.delete(authSessions)
    .where(and(eq(authSessions.id, sessionId), eq(authSessions.userId, userId)))
    .returning({ id: authSessions.id })
  if (deleted.length > 0) invalidateAuthSession(sessionId)
  return deleted.length > 0
}

/** Ends every session of a user, or every one but `except`. */
export async function revokeUserSessions(executor: Executor, userId: string, except?: string) {
  await executor.delete(authSessions)
    .where(except ? and(eq(authSessions.userId, userId), ne(authSessions.id, except)) : eq(authSessions.userId, userId))
  invalidateAuthUser(userId, { except })
}

// ---------------------------------------------------------------------------
// App passwords: generated secrets for Subsonic clients
// ---------------------------------------------------------------------------

const appPasswordPurpose = 'app-password'

type TokenOptions = { scopes?: ApiTokenScope[]; expiresAt?: Date }

function toAppPassword(row: typeof appPasswords.$inferSelect, secret?: string): AppPassword {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    ...(secret !== undefined && { secret }),
    ...(row.scopes && { scopes: row.scopes }),
    ...(row.expiresAt && { expiresAt: row.expiresAt.toISOString() }),
  }
}

export async function listAppPasswords(userId: string): Promise<AppPassword[]> {
  const rows = await db.select().from(appPasswords).where(eq(appPasswords.userId, userId)).orderBy(desc(appPasswords.createdAt))
  return rows.map((row) => toAppPassword(row))
}

/** Creates an app password. The response is the only time the secret is shown. */
export async function createAppPassword(userId: string, name: string, options: TokenOptions = {}): Promise<AppPassword> {
  const secret = options.scopes ? `sq_${randomToken(32)}` : randomToken(18)
  const created = await db.transaction(async (tx) => {
    // Subsonic auth decrypts every app password of the user on each request; bound them.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update')
    const [held] = await tx.select({ count: count() }).from(appPasswords).where(eq(appPasswords.userId, userId))
    if ((held?.count ?? 0) >= APP_PASSWORD_LIMIT) {
      throw conflict(`An account can have at most ${APP_PASSWORD_LIMIT} app passwords. Delete one you no longer use.`, 'too_many_app_passwords')
    }
    const [row] = await tx.insert(appPasswords).values({
      id: newId(),
      userId,
      name,
      scopes: options.scopes ? [...new Set(options.scopes)] : null,
      expiresAt: options.expiresAt,
      secretEncrypted: options.scopes ? '' : encrypt(appPasswordPurpose, secret),
      keyHash: hashToken(secret),
    }).returning()
    return toAppPassword(row!, secret)
  })
  invalidateUserAppPasswords(userId)
  return created
}

/** Deletes every app password of a user, for password resets and lost devices. */
export async function revokeAppPasswords(executor: Executor, userId: string) {
  await executor.delete(appPasswords).where(eq(appPasswords.userId, userId))
  invalidateUserAppPasswords(userId)
}

export async function deleteAppPassword(userId: string, id: string): Promise<boolean> {
  const deleted = await db.delete(appPasswords)
    .where(and(eq(appPasswords.id, id), eq(appPasswords.userId, userId)))
    .returning({ id: appPasswords.id })
  if (deleted.length > 0) invalidateAppPassword(userId, id)
  return deleted.length > 0
}

/** Subsonic clients authenticate every request, cover art included, so this writes at most once a minute. */
async function touchAppPassword(id: string, lastUsedAt: Date | null) {
  const now = new Date()
  if (lastUsedAt && now.getTime() - lastUsedAt.getTime() <= lastSeenIntervalMs) return
  await db.update(appPasswords).set({ lastUsedAt: now }).where(and(
    eq(appPasswords.id, id),
    or(isNull(appPasswords.lastUsedAt), lt(appPasswords.lastUsedAt, new Date(now.getTime() - lastSeenIntervalMs))),
  ))
}

function validExpiry(now = new Date()) {
  return or(isNull(appPasswords.expiresAt), gt(appPasswords.expiresAt, now))
}

/** OpenSubsonic `apiKey` auth: the key is an app password's secret. */
export async function findAppPasswordByKey(apiKey: string): Promise<(AuthUser & { appPasswordId: string }) | null> {
  const keyHash = hashToken(apiKey)
  const now = new Date()
  const nowMs = now.getTime()
  const ttl = authCacheTtl()
  if (ttl > 0) {
    const hit = appKeyCache.get(keyHash)
    if (hit) {
      if (hit.cachedUntil > nowMs && (hit.expiresAt === null || hit.expiresAt.getTime() > nowMs)) {
        appKeyCache.delete(keyHash)
        appKeyCache.set(keyHash, hit)
        if (!hit.lastUsedAt || nowMs - hit.lastUsedAt.getTime() > lastSeenIntervalMs) {
          hit.lastUsedAt = now
          touchAppPasswordAsync(hit.appPasswordId, now)
        }
        return { ...hit.user, appPasswordId: hit.appPasswordId }
      }
      appKeyCache.delete(keyHash)
    }
  }
  const generation = authCacheGeneration
  const flightKey = `${generation}:${keyHash}`
  const existing = appKeyInFlight.get(flightKey)
  if (existing) return existing
  const pending = (async () => {
    const [row] = await db.select({
      user: userColumns,
      id: appPasswords.id,
      lastUsedAt: appPasswords.lastUsedAt,
      expiresAt: appPasswords.expiresAt,
    })
      .from(appPasswords)
      .innerJoin(users, eq(users.id, appPasswords.userId))
      .where(and(eq(appPasswords.keyHash, keyHash), isNull(appPasswords.scopes), validExpiry(now)))
    if (!row || row.user.disabledAt) return null
    let lastUsedAt = row.lastUsedAt
    if (ttl > 0) {
      if (!lastUsedAt || nowMs - lastUsedAt.getTime() > lastSeenIntervalMs) {
        lastUsedAt = now
        touchAppPasswordAsync(row.id, now)
      }
      if (authCacheGeneration === generation) {
        storeBounded(appKeyCache, keyHash, {
          user: row.user,
          appPasswordId: row.id,
          lastUsedAt,
          expiresAt: row.expiresAt,
          cachedUntil: row.expiresAt ? Math.min(nowMs + ttl, row.expiresAt.getTime()) : nowMs + ttl,
        })
      }
    } else {
      await touchAppPassword(row.id, lastUsedAt)
    }
    return { ...row.user, appPasswordId: row.id }
  })().finally(() => {
    appKeyInFlight.delete(flightKey)
  })
  appKeyInFlight.set(flightKey, pending)
  return pending
}

const apiTokenPattern = /^sq_[A-Za-z0-9_-]{43}$/

/** Scoped API tokens are `sq_` plus 32 random base64url bytes (46 chars), distinct from 43-char session tokens. */
export function isApiToken(token: string): boolean {
  return apiTokenPattern.test(token)
}

export async function authenticateApiToken(token: string) {
  if (!isApiToken(token)) return null
  const tokenHash = hashToken(token)
  const now = new Date()
  const nowMs = now.getTime()
  const ttl = authCacheTtl()
  if (ttl > 0) {
    const hit = apiTokenCache.get(tokenHash)
    if (hit) {
      if (hit.cachedUntil > nowMs && (hit.expiresAt === null || hit.expiresAt.getTime() > nowMs)) {
        apiTokenCache.delete(tokenHash)
        apiTokenCache.set(tokenHash, hit)
        if (!hit.lastUsedAt || nowMs - hit.lastUsedAt.getTime() > lastSeenIntervalMs) {
          hit.lastUsedAt = now
          touchAppPasswordAsync(hit.appPasswordId, now)
        }
        return { user: hit.user, scopes: hit.scopes }
      }
      apiTokenCache.delete(tokenHash)
    }
  }
  const generation = authCacheGeneration
  const flightKey = `${generation}:${tokenHash}`
  const existing = apiTokenInFlight.get(flightKey)
  if (existing) return existing
  const pending = (async () => {
    const [row] = await db.select({
      user: userColumns,
      id: appPasswords.id,
      scopes: appPasswords.scopes,
      lastUsedAt: appPasswords.lastUsedAt,
      expiresAt: appPasswords.expiresAt,
    })
      .from(appPasswords)
      .innerJoin(users, eq(users.id, appPasswords.userId))
      .where(and(eq(appPasswords.keyHash, tokenHash), validExpiry(now)))
    if (!row?.scopes || row.user.disabledAt) return null
    let lastUsedAt = row.lastUsedAt
    if (ttl > 0) {
      if (!lastUsedAt || nowMs - lastUsedAt.getTime() > lastSeenIntervalMs) {
        lastUsedAt = now
        touchAppPasswordAsync(row.id, now)
      }
      if (authCacheGeneration === generation) {
        storeBounded(apiTokenCache, tokenHash, {
          user: row.user,
          appPasswordId: row.id,
          scopes: row.scopes,
          lastUsedAt,
          expiresAt: row.expiresAt,
          cachedUntil: row.expiresAt ? Math.min(nowMs + ttl, row.expiresAt.getTime()) : nowMs + ttl,
        })
      }
    } else {
      await touchAppPassword(row.id, lastUsedAt)
    }
    return { user: row.user, scopes: row.scopes }
  })().finally(() => {
    apiTokenInFlight.delete(flightKey)
  })
  apiTokenInFlight.set(flightKey, pending)
  return pending
}

const md5 = (value: string) => createHash('md5').update(value).digest('hex')

function sameText(a: string, b: string) {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

async function loadUserAppPasswords(userKey: string, now: Date, nowMs: number, ttl: number): Promise<CachedUserAppPasswords | null> {
  if (ttl > 0) {
    const hit = userAppPasswordCache.get(userKey)
    if (hit) {
      if (hit.cachedUntil > nowMs) {
        userAppPasswordCache.delete(userKey)
        userAppPasswordCache.set(userKey, hit)
        return hit
      }
      userAppPasswordCache.delete(userKey)
    }
  }
  const generation = authCacheGeneration
  const flightKey = `${generation}:${userKey}`
  const existing = userAppPasswordInFlight.get(flightKey)
  if (existing) return existing
  const pending = (async () => {
    const rows = await db.select({
      user: userColumns,
      id: appPasswords.id,
      secretEncrypted: appPasswords.secretEncrypted,
      lastUsedAt: appPasswords.lastUsedAt,
      expiresAt: appPasswords.expiresAt,
    })
      .from(appPasswords)
      .innerJoin(users, eq(users.id, appPasswords.userId))
      .where(and(eq(users.usernameKey, userKey), isNull(appPasswords.scopes), validExpiry(now)))
    const first = rows[0]
    if (!first || first.user.disabledAt) return null
    const passwords: CachedAppSecret[] = rows.map((row) => ({
      id: row.id,
      secret: decrypt(appPasswordPurpose, row.secretEncrypted),
      lastUsedAt: row.lastUsedAt,
      expiresAt: row.expiresAt,
    }))
    const entry: CachedUserAppPasswords = { user: first.user, passwords, cachedUntil: nowMs + ttl }
    if (ttl > 0 && authCacheGeneration === generation) {
      storeBounded(userAppPasswordCache, userKey, entry)
    }
    return entry
  })().finally(() => {
    userAppPasswordInFlight.delete(flightKey)
  })
  userAppPasswordInFlight.set(flightKey, pending)
  return pending
}

/**
 * Classic Subsonic auth against the user's app passwords: either the password itself
 * (`p`, already hex-decoded) or the token `t = md5(password + s)`.
 */
export async function verifyAppPassword(
  username: string,
  credential: { password: string } | { token: string; salt: string },
): Promise<(AuthUser & { appPasswordId: string }) | null> {
  const now = new Date()
  const nowMs = now.getTime()
  const ttl = authCacheTtl()
  const loaded = await loadUserAppPasswords(usernameKey(username), now, nowMs, ttl)
  if (!loaded || loaded.user.disabledAt) return null
  for (const item of loaded.passwords) {
    if (item.expiresAt && item.expiresAt.getTime() <= nowMs) continue
    const matches = 'password' in credential
      ? sameText(item.secret, credential.password)
      : sameText(md5(item.secret + credential.salt), credential.token.toLowerCase())
    if (matches) {
      if (ttl > 0) {
        if (!item.lastUsedAt || nowMs - item.lastUsedAt.getTime() > lastSeenIntervalMs) {
          item.lastUsedAt = now
          touchAppPasswordAsync(item.id, now)
        }
      } else {
        await touchAppPassword(item.id, item.lastUsedAt)
      }
      return { ...loaded.user, appPasswordId: item.id }
    }
  }
  return null
}

function isUniqueViolation(error: unknown) {
  // drizzle wraps the driver's error in `cause`.
  const candidate = error as { code?: unknown; cause?: { code?: unknown } }
  return candidate.code === '23505' || candidate.cause?.code === '23505'
}

/** The unique key of an email address, or null for none. */
export function emailKey(email: string | null | undefined): string | null {
  return email ? email.trim().toLowerCase() : null
}

function isUniqueViolationOf(error: unknown, constraint: string) {
  const candidate = error as { constraint_name?: unknown; cause?: { constraint_name?: unknown } }
  return isUniqueViolation(error) && (candidate.constraint_name === constraint || candidate.cause?.constraint_name === constraint)
}

/** A taken username or email as the 409 that says which. */
export function uniqueUserConflict(error: unknown): never {
  if (isUniqueViolationOf(error, 'users_email_key')) throw conflict('Another account has that email address', 'email_taken')
  if (isUniqueViolation(error)) throw conflict('That username is taken', 'username_taken')
  throw error
}

/** Creates an account. A taken username is a 409 `username_taken`, a taken email `email_taken`. */
export async function insertUser(
  executor: Executor,
  input: Omit<typeof users.$inferInsert, 'id' | 'usernameKey' | 'passwordHash' | 'emailKey'> & { password: string },
): Promise<typeof users.$inferSelect> {
  const { password, ...values } = input
  try {
    const [row] = await executor.insert(users)
      .values({ ...values, id: newId(), usernameKey: usernameKey(values.username), emailKey: emailKey(values.email), passwordHash: await hashPassword(password) })
      .returning()
    return row!
  } catch (error) {
    return uniqueUserConflict(error)
  }
}

/**
 * Creates an account for someone single sign-on let in, with no password, linked to their
 * provider account. The email is kept only when the provider verified it and no one has it.
 */
export async function insertSsoUser(input: {
  username: string
  displayName: string | null
  email: string | null
  /** `pending` while the server's new accounts wait for an admin. */
  role: 'member' | 'pending'
  identity: { issuer: string; subject: string; claims: Record<string, unknown> }
}): Promise<typeof users.$inferSelect> {
  return db.transaction(async (tx) => {
    const key = emailKey(input.email)
    const [owner] = key ? await tx.select({ id: users.id }).from(users).where(eq(users.emailKey, key)) : []
    let row
    try {
      [row] = await tx.insert(users).values({
        id: newId(),
        username: input.username,
        usernameKey: usernameKey(input.username),
        displayName: input.displayName,
        email: owner ? null : input.email,
        emailKey: owner ? null : key,
        passwordHash: null,
        role: input.role,
      }).returning()
    } catch (error) {
      return uniqueUserConflict(error)
    }
    const reported = typeof input.identity.claims.email === 'string' ? input.identity.claims.email : null
    await tx.insert(ssoIdentities).values({ id: newId(), userId: row!.id, issuer: input.identity.issuer, subject: input.identity.subject, email: reported, lastUsedAt: new Date() })
    return row!
  })
}

/** Whether the account has a password to sign in or confirm things with. */
export async function hasPassword(userId: string): Promise<boolean> {
  const [row] = await db.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId))
  return !!row?.passwordHash
}

export async function countUsers(executor: Executor = db): Promise<number> {
  const [row] = await executor.select({ count: sql<number>`count(*)::int` }).from(users)
  return row?.count ?? 0
}

/**
 * Fails unless another enabled admin would remain once `userId` stops being one. Holds a
 * transaction lock so two requests cannot each remove a different last-but-one admin.
 */
export async function keepAnAdmin(tx: Transaction, userId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('squirmy:admins'))`)
  if (!await hasOtherAdmin(tx, userId)) throw conflict('The server needs at least one active admin', 'last_admin')
}

/** Whether an enabled admin other than `userId` exists. */
export async function hasOtherAdmin(executor: Executor, userId: string): Promise<boolean> {
  const [other] = await executor.select({ id: users.id }).from(users)
    .where(and(eq(users.role, 'admin'), isNull(users.disabledAt), ne(users.id, userId)))
    .limit(1)
  return !!other
}

/**
 * Deletes an account, for an admin (`DELETE /admin/users/:id`, denying a waiting account) and
 * for its owner (`DELETE /me`). Deleting the row takes everything that is only theirs with it:
 * sessions, app passwords and API tokens, passkeys, two-factor, single sign-on links, share
 * links, likes, ratings, playlists, history, settings and devices. What they gave the shared
 * library stays: their uploads lose their uploader, as acquisition requests and webhooks
 * their creator. The last active admin cannot be deleted. Resolves to false for no such user;
 * the caller closes the account's sockets.
 */
export async function deleteAccount(userId: string): Promise<boolean> {
  const deleted = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(users).where(eq(users.id, userId)).for('update')
    if (!current) return false
    if (current.role === 'admin' && !current.disabledAt) await keepAnAdmin(tx, userId)
    await tx.delete(users).where(eq(users.id, userId))
    return true
  })
  if (deleted) invalidateAuthUser(userId)
  return deleted
}
