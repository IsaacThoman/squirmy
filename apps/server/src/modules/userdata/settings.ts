import {
  applyDolbyAtmosMode, changeEqualizerProfiles, dolbyAtmosFromFormats, parseUserSettings, queryKeys,
  type EqualizerProfileChange, type UpdateUserSettings, type UserSettings,
} from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { users } from '../../database/schema.js'
import { AppError, forbidden, notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { invalidate, publishChanges } from '../../realtime/index.js'
import { invalidateAuthUser } from '../auth/service.js'
import { homeMixId } from '../radio/index.js'

const libraryRoots = [['library'], ['home'], ['album'], ['artist'], ['track'], ['search'], ['likes'], ['playlists']] as const

/**
 * What changes when explicit content is turned on or off for a user: the lists and pages that
 * hide explicit songs or show clean versions in their place (Home, search, album pages), the
 * user (`User.allowsExplicit`, by which clients gray explicit songs) and everything cached
 * with the songs in it. Admins changing a restriction invalidate the same.
 */
export const explicitRoots = [...libraryRoots, ['me'], queryKeys.customMixes()] as const

/** The user's settings with defaults filled in for keys never set. */
export async function getUserSettings(userId: string): Promise<UserSettings> {
  const [row] = await db.select({ settings: users.settings }).from(users).where(eq(users.id, userId))
  if (!row) throw notFound('No such user')
  return parseUserSettings(row.settings)
}

/** Serialize edits on the account so two devices can add or edit different profiles at once. */
export async function editEqualizerProfile(userId: string, change: EqualizerProfileChange): Promise<UserSettings> {
  const settings = await db.transaction(async tx => {
    const [row] = await tx.select({ settings: users.settings }).from(users).where(eq(users.id, userId)).for('update')
    if (!row) throw notFound('No such user')
    const current = parseUserSettings(row.settings)
    const result = changeEqualizerProfiles(current.equalizerProfiles ?? [], change, newId)
    if ('status' in result) throw new AppError(result.status, result.code, result.message)
    await tx.update(users)
      .set({ settings: sql`${users.settings} || ${JSON.stringify(result)}::jsonb`, updatedAt: new Date() })
      .where(eq(users.id, userId))
    return { ...current, ...result }
  })
  invalidateAuthUser(userId)
  await invalidate({ user: userId }, [queryKeys.settings()])
  return settings
}

/**
 * Merges a partial update into the stored settings in one statement. Keys the update
 * leaves out, including ones this version does not know (and per-user secrets), are kept.
 */
export async function updateUserSettings(userId: string, patch: UpdateUserSettings): Promise<UserSettings> {
  let storedPatch: UpdateUserSettings = patch
  if (patch.allowExplicit === true || (patch.dolbyAtmos !== undefined && patch.audioFormats === undefined)) {
    const [user] = await db.select({ restricted: users.explicitRestricted, settings: users.settings }).from(users).where(eq(users.id, userId))
    if (!user) throw notFound('No such user')
    // The admin's restriction is the point: the user may not lift it from their own settings.
    if (patch.allowExplicit === true && user.restricted) {
      throw forbidden('An admin has turned explicit content off for this account', 'explicit_restricted')
    }
    if (patch.dolbyAtmos !== undefined && patch.audioFormats === undefined) {
      const current = parseUserSettings(user.settings)
      storedPatch = { ...patch, audioFormats: applyDolbyAtmosMode(current.audioFormats, patch.dolbyAtmos) }
    }
  }
  if (storedPatch.audioFormats !== undefined) {
    storedPatch = { ...storedPatch, dolbyAtmos: dolbyAtmosFromFormats(storedPatch.audioFormats) }
  }
  const [row] = await db.update(users)
    .set({ settings: sql`${users.settings} || ${JSON.stringify(storedPatch)}::jsonb`, updatedAt: new Date() })
    .where(eq(users.id, userId))
    .returning({ settings: users.settings })
  if (!row) throw notFound('No such user')
  invalidateAuthUser(userId)
  // The scrobbling status reports each service's switch.
  const scrobbling = patch.scrobbleListenBrainz !== undefined || patch.scrobbleLastFm !== undefined
  const mostPlayedId = patch.mostPlayedWindow !== undefined ? homeMixId(userId, 'most-played') : null
  await invalidate({ user: userId }, [
    queryKeys.settings(),
    ...scrobbling ? [queryKeys.scrobbling()] : [],
    ...mostPlayedId ? [queryKeys.home(), queryKeys.mix(mostPlayedId), queryKeys.likes(), queryKeys.library()] : [],
    // Whether the collection is in the library changes membership on every list and page
    // that shows it (`inLibrary`, an album's `library`), so all of them are read again.
    ...patch.libraryIncludesServerMusic !== undefined ? libraryRoots : [],
    ...patch.allowExplicit !== undefined ? explicitRoots : [],
  ])
  if (mostPlayedId) {
    await publishChanges({ user: userId }, [{ kind: 'updated', entity: 'mix', ids: [mostPlayedId] }])
  }
  return parseUserSettings(row.settings)
}
