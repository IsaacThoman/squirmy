import { canFetch } from '@squirmy/client-core'
import { defaultAudioFormats, dolbyAtmosFromFormats, isDefaultStereoFormats, type AudioTier, type QueueSeed } from '@squirmy/contracts'
import { and, eq, inArray, isNull, max, sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { albums, mediaFiles, recordings, users } from '../../database/schema.js'
import { onDemandRecordings } from '../acquisition/coverage.js'
import { remoteRecordings } from '../acquisition/holdings.js'
import { acquirableRecordingTiers } from '../acquisition/formats.js'
import { activeProviders, providerSupportsTier } from '../acquisition/providers.js'
import { blockedRecordingsFor, recordingBlocked } from '../catalog/blocked.js'
import { cleanVersions, explicitAllowed, recordingExplicit } from '../catalog/explicit.js'
import { resolveMerged } from '../catalog/redirects.js'
import { uuidArray } from '../catalog/sql.js'
import { pickedTierDetailsFor, tierOf } from '../catalog/versions.js'
import { getUserSettings } from '../userdata/settings.js'
import type { FormatHint } from './store.js'

/**
 * Queue entries the server can trust. Clients send track ids with durations and states;
 * the server keeps only the ids and looks up the rest.
 */

export type TrackAvailability = 'server' | 'on_demand' | 'none'

/**
 * A recording can merge while its entry sits in the queue or undo stack. Blocks move
 * to the surviving recording, but the player still knows the original id. Only follow
 * redirects when the block lookup actually encounters one.
 */
export async function blockedQueueRecordings(userId: string, ids: readonly string[]): Promise<Set<string>> {
  const rows = await db.execute<{ id: string; target: string | null }>(sql`
    select r.id, r.merged_into_id as target from recordings r
    where r.id = any(${uuidArray([...new Set(ids)])})
      and (r.merged_into_id is not null or ${recordingBlocked(sql`r.id`, sql`r.primary_artist_id`, userId)})`)
  const blocked = new Set<string>()
  const redirects = new Map<string, string>()
  for (const row of rows) {
    if (row.target) redirects.set(row.id, row.target)
    else blocked.add(row.id)
  }
  if (redirects.size) {
    const targets = await resolveMerged('recordings', [...redirects.values()])
    const matches = await blockedRecordingsFor(userId, [...targets.values()])
    for (const [id, target] of redirects) {
      const resolved = targets.get(target)
      if (resolved && matches.has(resolved)) blocked.add(id)
    }
  }
  return blocked
}

export type TrackInfo = {
  id: string
  durationMs: number
  availability: TrackAvailability
  explicit: boolean
  /** Tiers currently held as present files on the server. */
  tiers: Set<AudioTier>
  /** True when at least one present file is mono or stereo (<= 2 channels). */
  hasStereo: boolean
  /**
   * An `on_demand` track a provider keeps as a covered holding (the wire's `remote`): it is
   * fetched for any user, not only one who may fetch music, and always as the file the
   * provider holds, so no format is planned for it.
   */
  held: boolean
}

/** Merge chains longer than this are treated as broken. */
const MAX_MERGE_DEPTH = 8

/** Maps each id to the row it was finally merged into; ids with no row are left out. */
async function followMerges(table: typeof recordings | typeof albums, ids: readonly string[]): Promise<Map<string, string>> {
  const resolved = new Map<string, string>()
  let pending = new Map([...new Set(ids)].map(id => [id, [id]]))
  for (let depth = 0; depth < MAX_MERGE_DEPTH && pending.size; depth += 1) {
    const rows = await db.select({ id: table.id, mergedIntoId: table.mergedIntoId }).from(table).where(inArray(table.id, [...pending.keys()]))
    const next = new Map<string, string[]>()
    for (const row of rows) {
      const origins = pending.get(row.id)!
      if (row.mergedIntoId) next.set(row.mergedIntoId, [...(next.get(row.mergedIntoId) ?? []), ...origins])
      else for (const origin of origins) resolved.set(origin, row.id)
    }
    pending = next
  }
  return resolved
}

/**
 * Availability and duration of recordings, keyed by the requested id. `id` is the
 * recording the request resolves to after merges; unknown ids are left out.
 *
 * Kept private to sessions until `catalog/availability.ts` provides the shared rule;
 * this follows the same one: a present file makes a track `server`, otherwise an
 * acquisition provider can make it `on_demand` (`held` when it is a covered holding).
 */
export async function lookupTracks(ids: readonly string[]): Promise<Map<string, TrackInfo>> {
  if (!ids.length) return new Map()
  const resolved = await followMerges(recordings, ids)
  const targets = [...new Set(resolved.values())]
  if (!targets.length) return new Map()
  const [rows, files] = await Promise.all([
    db.select({ id: recordings.id, durationMs: recordings.durationMs, explicit: recordingExplicit(sql`${recordings.id}`, sql`${recordings.explicit}`).mapWith(Boolean) })
      .from(recordings).where(inArray(recordings.id, targets)),
    db.select({
      recordingId: mediaFiles.recordingId,
      durationMs: max(mediaFiles.durationMs),
      tiers: sql<AudioTier[]>`array_agg(distinct ${tierOf('media_files')})`,
      hasStereo: sql<boolean>`bool_or(coalesce(${mediaFiles.channels}, 2) <= 2)`,
    }).from(mediaFiles)
      .where(and(inArray(mediaFiles.recordingId, targets), isNull(mediaFiles.missingSince)))
      .groupBy(mediaFiles.recordingId),
  ])
  const owned = new Map(files.map(file => [file.recordingId!, {
    durationMs: file.durationMs ?? 0,
    tiers: new Set<AudioTier>(file.tiers ?? []),
    hasStereo: Boolean(file.hasStereo),
  }]))
  const unowned = targets.filter(id => !owned.has(id))
  const remote = unowned.length ? await remoteRecordings(unowned) : new Set<string>()
  const onDemand = new Set([...remote, ...await onDemandRecordings(unowned.filter(id => !remote.has(id)))])
  const info = new Map(rows.map(row => {
    const held = owned.get(row.id)
    return [row.id, {
      id: row.id,
      durationMs: row.durationMs ?? held?.durationMs ?? 0,
      availability: held ? 'server' as const : onDemand.has(row.id) ? 'on_demand' as const : 'none' as const,
      explicit: row.explicit,
      tiers: held?.tiers ?? new Set<AudioTier>(),
      hasStereo: held?.hasStereo ?? false,
      held: !held && remote.has(row.id),
    }]
  }))
  const result = new Map<string, TrackInfo>()
  for (const [requested, target] of resolved) {
    const track = info.get(target)
    if (track) result.set(requested, track)
  }
  return result
}

/**
 * Whether tracks may be fetched for the user: an admin or a member with `canAcquire`
 * whose account is enabled, the same rule acquisition applies to a request.
 */
export async function isRequester(userId: string): Promise<boolean> {
  const [user] = await db.select({ role: users.role, canAcquire: users.canAcquire, disabledAt: users.disabledAt }).from(users).where(eq(users.id, userId))
  return Boolean(user && !user.disabledAt && canFetch(user))
}

export type FormatPlanOptions = {
  /** Whether the active playback device supports native Dolby Atmos (E-AC-3). Defaults to true. */
  atmosCapable?: boolean
  /** Tiers already attempted and failed in this session, keyed by recording id. */
  attemptedTiers?: ReadonlyMap<string, ReadonlySet<AudioTier>>
}

/**
 * Checks every entry's format requirement against the user's explicit picks and prioritized
 * `audioFormats` setting (skipping `dolby_atmos` when the active device explicitly reported
 * `atmosCapable: false`).
 * - `needing`: `${trackId}:${albumId ?? ''}` keys for already-owned (`availability === 'server'`)
 *   entries that still need to enter `preparing` to fetch a higher-priority or picked format.
 * - `hints`: per-entry target format (`tier`, `requireStereo`, or `unacquirable`) for
 *   `requestRecording`, covering both `on_demand` entries and `needing` entries.
 */
export async function entriesNeedingFormat(
  userId: string,
  entries: readonly { trackId: string; albumId: string | null }[],
  tracks: ReadonlyMap<string, TrackInfo>,
  fetchable: boolean,
  options: FormatPlanOptions = {},
): Promise<{ needing: Set<string>; hints: Map<string, FormatHint> }> {
  const needing = new Set<string>()
  const hints = new Map<string, FormatHint>()
  if (!fetchable || entries.length === 0) return { needing, hints }
  const relevant = entries.filter(({ trackId }) => {
    const track = tracks.get(trackId)
    // A holding is fetched as the file its provider keeps, whatever formats the user prefers.
    return track?.availability === 'server' || (track?.availability === 'on_demand' && !track.held)
  })
  if (relevant.length === 0) return { needing, hints }
  const [picks, settings] = await Promise.all([
    pickedTierDetailsFor(userId, relevant.map(({ trackId, albumId }) => ({ recordingId: trackId, albumId }))),
    getUserSettings(userId).catch(() => null),
  ])

  const formats = settings?.audioFormats ?? defaultAudioFormats()
  const atmosCapable = options.atmosCapable !== false
  const defaultStereo = isDefaultStereoFormats(formats)
  const atmosPreferred = atmosCapable && dolbyAtmosFromFormats(formats) === 'auto'
  const effectiveFormats = atmosCapable ? formats : formats.filter((rule) => rule.tier !== 'dolby_atmos')
  const enabledTiers = effectiveFormats.filter((rule) => rule.acquireOnDemand).map((rule) => rule.tier)
  const providers = !defaultStereo && enabledTiers.length > 0 ? await activeProviders() : []
  const anyEnabledTierSupported = enabledTiers.some((tier) => providers.some((provider) => providerSupportsTier(provider, tier)))

  const tierPairs: { recordingId: string; tier: AudioTier; pickedAt?: Date }[] = []
  const atmosOnly: { key: string; recordingId: string }[] = []

  const collectFormatPairs = (track: TrackInfo, attempted: ReadonlySet<AudioTier> | undefined, key: string) => {
    if (defaultStereo) {
      if (track.availability === 'server' && !track.hasStereo && track.tiers.has('dolby_atmos') && !atmosPreferred) {
        atmosOnly.push({ key, recordingId: track.id })
      }
      return
    }
    if (!anyEnabledTierSupported) return
    for (const rule of effectiveFormats) {
      if (track.tiers.has(rule.tier)) break
      if (rule.acquireOnDemand && !attempted?.has(rule.tier)) {
        tierPairs.push({ recordingId: track.id, tier: rule.tier })
      }
    }
  }

  for (const { trackId, albumId } of relevant) {
    const track = tracks.get(trackId)
    if (!track) continue
    const key = `${trackId}:${albumId ?? ''}`
    const attempted = options.attemptedTiers?.get(trackId)
    const picked = picks.get(key)
    if (picked) {
      if (track.tiers.has(picked.tier)) continue
      if (!attempted?.has(picked.tier)) {
        tierPairs.push({ recordingId: trackId, tier: picked.tier, pickedAt: picked.pickedAt })
        if (track.availability === 'on_demand') collectFormatPairs(track, attempted, key)
      } else if (track.availability === 'on_demand') {
        collectFormatPairs(track, attempted, key)
      }
    } else {
      collectFormatPairs(track, attempted, key)
    }
  }

  const [acquirable, coveredStereo] = await Promise.all([
    tierPairs.length > 0 ? acquirableRecordingTiers(tierPairs) : Promise.resolve(new Set<string>()),
    atmosOnly.length > 0 ? onDemandRecordings(atmosOnly.map((item) => item.recordingId)) : Promise.resolve(new Set<string>()),
  ])

  const planFromFormats = (key: string, track: TrackInfo, attempted: ReadonlySet<AudioTier> | undefined) => {
    if (defaultStereo) {
      if (track.availability === 'on_demand') return
      if (!track.hasStereo && track.tiers.has('dolby_atmos') && !atmosPreferred && coveredStereo.has(track.id)) {
        needing.add(key)
        hints.set(key, { requireStereo: true })
      }
      return
    }
    for (const rule of effectiveFormats) {
      if (track.tiers.has(rule.tier)) return
      if (rule.acquireOnDemand && !attempted?.has(rule.tier) && acquirable.has(`${track.id}:${rule.tier}`)) {
        if (track.availability === 'server') needing.add(key)
        hints.set(key, { tier: rule.tier })
        return
      }
    }
    if (track.availability === 'on_demand') {
      // Only mark unacquirable when the user turned off every playable on-demand tier or an
      // active provider can supply an enabled tier (and ruled out this track). When no active
      // provider supports any enabled tier (e.g. a FLAC-only provider under the lossy-first
      // default), fall through to the generic stereo acquisition policy so on-demand tracks play.
      if (enabledTiers.length === 0 || anyEnabledTierSupported) {
        hints.set(key, { unacquirable: true })
      }
    }
  }

  for (const { trackId, albumId } of relevant) {
    const track = tracks.get(trackId)
    if (!track) continue
    const key = `${trackId}:${albumId ?? ''}`
    const attempted = options.attemptedTiers?.get(trackId)
    const picked = picks.get(key)
    if (picked) {
      if (track.tiers.has(picked.tier)) continue
      if (!attempted?.has(picked.tier) && acquirable.has(`${trackId}:${picked.tier}`)) {
        if (track.availability === 'server') needing.add(key)
        hints.set(key, { tier: picked.tier })
        continue
      }
      if (track.availability === 'on_demand') {
        planFromFormats(key, track, attempted)
      }
      continue
    }
    planFromFormats(key, track, attempted)
  }

  return { needing, hints }
}

/**
 * Rebuilds client-sent seeds from the database for `userId`: canonical recording and
 * album ids, the recording's duration, and `ready` or `preparing` by availability and the
 * user's picked format. Tracks the user cannot play are dropped: `none` for everyone, and
 * `on_demand` for a user who may not have tracks fetched, whose entry would otherwise sit
 * preparing and then fail. A covered holding is kept for everyone.
 * For a user who does not allow explicit content, an explicit track gives way to a known
 * clean version that plays for them (`cleanVersions`), with no album context, and is
 * dropped when there is none.
 * `indexes[i]` is the position in `seeds` of the i-th kept seed.
 */
export async function trustSeeds(
  userId: string,
  seeds: readonly QueueSeed[],
  options: { keepBlocked?: boolean; atmosCapable?: boolean } = {},
): Promise<{ seeds: QueueSeed[]; indexes: number[]; formatHints: Map<string, FormatHint> }> {
  const albumIds = seeds.flatMap(seed => (seed.albumId ? [seed.albumId] : []))
  const [tracks, albumMap, allowsExplicit] = await Promise.all([
    lookupTracks(seeds.map(seed => seed.trackId)),
    albumIds.length ? followMerges(albums, albumIds) : new Map<string, string>(),
    explicitAllowed(userId),
  ])
  const explicitBlocked = (track: TrackInfo) => track.explicit && !allowsExplicit
  const clean = await cleanTracks([...tracks.values()].filter(explicitBlocked).map(track => track.id))
  const allTracks = new Map<string, TrackInfo>()
  for (const track of [...tracks.values(), ...[...clean.values()].flat()]) allTracks.set(track.id, track)
  const allTargets = [...allTracks.keys()]
  const [fetchable, artistBlocked] = await Promise.all([
    allTargets.length ? isRequester(userId) : Promise.resolve(false),
    blockedRecordingsFor(userId, allTargets),
  ])
  const available = (track: TrackInfo) => !explicitBlocked(track) && (track.availability === 'server' || (track.availability === 'on_demand' && (fetchable || track.held)))
  const plays = (track: TrackInfo) => available(track) && !artistBlocked.has(track.id)

  const kept: { track: TrackInfo; albumId: string | null; blocked: boolean; index: number }[] = []
  for (const [index, seed] of seeds.entries()) {
    const original = tracks.get(seed.trackId)
    const track = original && explicitBlocked(original) ? clean.get(original.id)?.find(plays) : original
    if (!track || !available(track)) continue
    const blocked = artistBlocked.has(track.id)
    if (blocked && !options.keepBlocked) continue
    kept.push({
      track,
      // A clean version is on another release, so the explicit one's album is not its.
      albumId: track === original && seed.albumId ? albumMap.get(seed.albumId) ?? null : null,
      blocked,
      index,
    })
  }
  const { needing: needingFormat, hints: formatHints } = await entriesNeedingFormat(
    userId,
    kept.map(({ track, albumId }) => ({ trackId: track.id, albumId })),
    allTracks,
    fetchable,
    { atmosCapable: options.atmosCapable },
  )
  const trusted: QueueSeed[] = []
  const indexes: number[] = []
  for (const { track, albumId, blocked, index } of kept) {
    const needsFormat = needingFormat.has(`${track.id}:${albumId ?? ''}`)
    trusted.push({
      trackId: track.id,
      albumId,
      durationMs: track.durationMs,
      state: track.availability === 'server' && !needsFormat ? 'ready' : 'preparing',
      ...(blocked ? { blocked: true } : {}),
    })
    indexes.push(index)
  }
  return { seeds: trusted, indexes, formatHints }
}

/** The known clean versions of explicit recordings, best first, with their availability. */
async function cleanTracks(explicitIds: readonly string[]): Promise<Map<string, TrackInfo[]>> {
  if (!explicitIds.length) return new Map()
  const versions = await cleanVersions(explicitIds)
  const info = await lookupTracks([...new Set([...versions.values()].flat())])
  return new Map([...versions].map(([id, cleanIds]) => [id, cleanIds.flatMap(cleanId => info.get(cleanId) ?? [])]))
}

type HeldEntry = { trackId: string; albumId: string | null; durationMs: number }

/**
 * What the catalog says now of tracks entries were made from: the row each was merged
 * into, if any, and its length; the same for albums. Only what differs from the entries
 * is returned, ready for `updateTracks`. A length the catalog does not know is not taken.
 */
export async function entryUpdates(entries: readonly HeldEntry[]): Promise<{
  tracks: { trackId: string; id: string; durationMs: number }[]
  albums: { albumId: string; id: string }[]
}> {
  const trackIds = [...new Set(entries.map(entry => entry.trackId))]
  const albumIds = [...new Set(entries.flatMap(entry => (entry.albumId ? [entry.albumId] : [])))]
  const [tracks, albumMap] = await Promise.all([lookupTracks(trackIds), albumIds.length ? followMerges(albums, albumIds) : new Map<string, string>()])
  const lengths = new Map<string, Set<number>>()
  for (const entry of entries) lengths.set(entry.trackId, (lengths.get(entry.trackId) ?? new Set()).add(entry.durationMs))
  const changedTracks = trackIds.flatMap(trackId => {
    const track = tracks.get(trackId)
    if (!track) return []
    const durationMs = track.durationMs || [...lengths.get(trackId)!][0]!
    const same = track.id === trackId && [...lengths.get(trackId)!].every(length => length === durationMs)
    return same ? [] : [{ trackId, id: track.id, durationMs }]
  })
  const changedAlbums = albumIds.flatMap(albumId => {
    const id = albumMap.get(albumId)
    return id && id !== albumId ? [{ albumId, id }] : []
  })
  return { tracks: changedTracks, albums: changedAlbums }
}
