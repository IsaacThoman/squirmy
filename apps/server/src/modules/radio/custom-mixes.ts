/**
 * User-created custom mixes (`custom_mixes` & `custom_mix_runs`): recipe-driven, scheduled
 * mixes that blend weighted sources, apply filters and variety/cooldown rules, archive prior
 * runs for restore and repeat avoidance, and support snapshotting any mix to a static playlist.
 */
import { sourcePercentages } from '@squirmy/client-core'
import {
  CUSTOM_MIX_LIMIT,
  CUSTOM_MIX_RUN_HISTORY,
  PLAYLIST_NAME_MAX_LENGTH,
  PlaylistSummary,
  queryKeys,
  type CreateCustomMixRequest,
  type CustomMixConfig,
  type CustomMixRunList,
  type MixDetail,
  type MixPage,
  type MixPreview,
  type MixSource,
  type TrackSummary,
  type UpdateCustomMixRequest,
} from '@squirmy/contracts'
import { and, asc, desc, eq, isNotNull, lte, sql } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '../../database/client.js'
import { customMixRuns, customMixes } from '../../database/schema.js'
import { conflict, notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { invalidate, publishChanges } from '../../realtime/index.js'
import { blockedArtistIds } from '../catalog/blocked.js'
import { viewerFlags } from '../catalog/explicit.js'
import { uuidArray } from '../catalog/sql.js'
import { recordCollectionAdd } from '../sessions/collection-plays.js'
import { sonicPoints } from '../sonic/index.js'
import { addPlaylistItems, createPlaylist } from '../userdata/playlists.js'
import { filterMixCandidates, sonicBoundsOf, type FilteredCandidate } from './custom-filter.js'
import { computeNextRunAt } from './custom-schedule.js'
import { parseReleaseDateMs, resolveMixSource, type SourceContext } from './custom-sources.js'
import { artistLine, mixDetailOf, seededRandom, smoothOrder, summaries, type MixTrack } from './mix-shared.js'
import { mixDetail } from './mixes.js'
import { deduplicateMixSources } from './preset-catalog.js'
import { calibratePresetSonicBounds, type SonicBounds } from './sonic.js'

const PREVIEW_TRACKS = 25
const LEADING_ARTISTS = 6
const DUE_SWEEP_BATCH = 50
const uuidSchema = z.uuid()

const customMixInvalidations = (id?: string) => [
  queryKeys.customMixes(),
  ...(id ? [queryKeys.mixRuns(id)] : []),
  queryKeys.home(),
  queryKeys.libraryItems(),
  queryKeys.likes(),
]

function leadArtistOf(track: TrackSummary): string {
  return track.artists[0]?.id ?? track.artistCredit
}

function leadingArtistIds(tracks: readonly TrackSummary[]): string[] {
  const counts = new Map<string, number>()
  for (const track of tracks) {
    const id = track.artists[0]?.id
    if (!id) continue
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, LEADING_ARTISTS)
    .map(([id]) => id)
}

function allocateQuotas(sources: readonly Pick<MixSource, 'weight'>[], total: number): number[] {
  if (sources.length === 0 || total <= 0) return []
  const pcts = sourcePercentages(sources)
  const raw = pcts.map((pct) => (pct / 100) * total)
  const floors = raw.map((v) => Math.floor(v))
  let remainder = total - floors.reduce((sum, v) => sum + v, 0)
  const order = raw
    .map((v, index) => ({ index, frac: v - floors[index]! }))
    .sort((a, b) => b.frac - a.frac)
  for (const item of order) {
    if (remainder <= 0) break
    floors[item.index]! += 1
    remainder -= 1
  }
  return floors
}

function avoidBackToBack<T extends { track: TrackSummary }>(items: readonly T[]): T[] {
  if (items.length <= 2) return [...items]
  const remaining = [...items]
  const result: T[] = []
  while (remaining.length > 0) {
    const prev = result.at(-1)
    const prevArtist = prev ? leadArtistOf(prev.track) : null
    const index = prevArtist ? remaining.findIndex((item) => leadArtistOf(item.track) !== prevArtist) : 0
    result.push(remaining.splice(index >= 0 ? index : 0, 1)[0]!)
  }
  return result
}

function shuffleInPlace<T>(items: T[], random: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[items[i], items[j]] = [items[j]!, items[i]!]
  }
  return items
}

export type GenerateMixOptions = {
  /** Reuse the preview sample only when the personalized sources yielded no eligible songs. */
  discoveryFallback?: (requester: boolean) => Promise<{ id: string; albumId: string }[]>
  cooldownTrackIds?: ReadonlySet<string>
  seed?: string
  /** `strict` (default): require analyzed tracks strictly inside sonic bounds. `soft`: score & guardrails for presets so on-demand tracks stay eligible. */
  sonicMode?: 'strict' | 'soft'
  /** Calibrate preset energy bounds against the library's own energy distribution. */
  calibrateSonic?: boolean
  /** Preset topic genres for soft-sonic coherence & on-demand genre discovery. */
  topicGenres?: readonly string[]
  /** Anchor genre/mood seeds in the user's own favorites for that genre. */
  tasteAnchor?: boolean
  /** Exclude short interludes (< 60s) and isolated-vocal / commentary / skit stems. */
  excludeNonSongs?: boolean
  /** Allow `(instrumental)` stems when `excludeNonSongs` is true. */
  allowInstrumental?: boolean
  /** Max ms to wait on live external enrichment (Deezer/ListenBrainz); defaults to 700ms interactive / 2500ms background. */
  externalBudgetMs?: number
  /** Recordings to exclude up front (e.g. when backfilling past a primary tier). */
  excludeTrackIds?: ReadonlySet<string>
}

export type GeneratedMix = {
  artistIds: string[]
  tracks: TrackSummary[]
  storedTracks: MixTrack[]
}

/**
 * Resolves all sources in `config`, applies `config.filters`, selects up to `config.trackCount`
 * tracks proportionally respecting variety caps (`maxPerArtist`, `maxPerAlbum`) and
 * `cooldownTrackIds`, and orders them per `config.order`.
 */
export async function generateCustomMixTracks(
  userId: string,
  config: CustomMixConfig,
  options: GenerateMixOptions = {},
): Promise<GeneratedMix> {
  const rawBounds = sonicBoundsOf(config.filters)
  const [viewer, sonicBounds] = await Promise.all([
    viewerFlags(userId),
    rawBounds && options.calibrateSonic
      ? calibratePresetSonicBounds(rawBounds)
      : Promise.resolve<SonicBounds | null>(rawBounds),
  ])
  const { requester, allowsExplicit, libraryIncludesServerMusic: includesServer } = viewer
  const ownedOnly = config.filters.availability === 'owned' || !requester
  const random = options.seed ? seededRandom(options.seed) : Math.random
  const salt = Math.floor(random() * 2 ** 32)
  const cooldown = options.cooldownTrackIds ?? new Set<string>()
  const effectiveSources = deduplicateMixSources(config.sources, includesServer)
  const softSonic = options.sonicMode === 'soft' && sonicBounds !== null

  const ctx: SourceContext = {
    userId,
    requester,
    ownedOnly,
    includesServer,
    filters: config.filters,
    random,
    salt,
    exclude: options.excludeTrackIds ?? new Set(),
    sonicBounds,
    softSonic,
    topicGenres: options.topicGenres ?? [],
    tasteAnchor: options.tasteAnchor === true,
    externalBudgetMs: options.externalBudgetMs ?? 1200,
    similarMemo: new Map(),
    radioMemo: new Map(),
  }

  const perSourceRaw = await Promise.all(effectiveSources.map((source) => resolveMixSource(source, ctx)))

  // Dedupe refs across all sources for one batched filter pass, preserving trusted-topic provenance.
  const refMap = new Map<string, string | null>()
  const trustedTopicIds = new Set<string>()
  for (const list of perSourceRaw) {
    for (const candidate of list) {
      if (options.excludeTrackIds?.has(candidate.recordingId)) continue
      if (!refMap.has(candidate.recordingId) || (!refMap.get(candidate.recordingId) && candidate.albumId)) {
        refMap.set(candidate.recordingId, candidate.albumId)
      }
      if (candidate.trustedTopic) trustedTopicIds.add(candidate.recordingId)
    }
  }
  const allRefs = [...refMap.entries()].map(([id, albumId]) => ({ id, albumId }))
  const filter = (refs: typeof allRefs) => filterMixCandidates(userId, refs, config.filters, {
    requester,
    allowsExplicit,
    sonicMode: options.sonicMode ?? 'strict',
    sonicBounds,
    topicGenres: options.topicGenres,
    trustedTopicIds,
    excludeNonSongs: options.excludeNonSongs,
    allowInstrumental: options.allowInstrumental,
  })

  let surviving = await filter(allRefs)
  if (surviving.size === 0 && options.discoveryFallback) {
    const discovery = effectiveSources.findIndex(source => source.kind === 'discover')
    if (discovery >= 0) {
      // Cached previews are shared. Recheck coverage, listener restrictions and year bounds.
      const refs = (await options.discoveryFallback(requester)).filter(ref => !options.excludeTrackIds?.has(ref.id))
      surviving = await filter(refs)
      perSourceRaw[discovery] = refs.map(({ id, albumId }) => ({ recordingId: id, albumId, score: 0 }))
    }
  }

  if (surviving.size === 0) {
    return { artistIds: [], tracks: [], storedTracks: [] }
  }

  type ScoredItem = { item: FilteredCandidate; score: number }
  const sourceBuckets = perSourceRaw.map((list) => {
    const fresh: ScoredItem[] = []
    const cooled: ScoredItem[] = []
    const seenInSource = new Set<string>()
    for (const candidate of list) {
      const filtered = surviving.get(candidate.recordingId)
      if (!filtered || seenInSource.has(filtered.track.id)) continue
      seenInSource.add(filtered.track.id)
      const entry = { item: filtered, score: candidate.score + filtered.scoreBonus }
      if (cooldown.has(filtered.track.id)) cooled.push(entry)
      else fresh.push(entry)
    }
    if (softSonic || (options.topicGenres?.length ?? 0) > 0) {
      fresh.sort((a, b) => b.score - a.score)
      cooled.sort((a, b) => b.score - a.score)
    }
    return { fresh, cooled }
  })

  const quotas = allocateQuotas(effectiveSources, config.trackCount)
  const picked: ScoredItem[] = []
  const pickedIds = new Set<string>()
  const artistCounts = new Map<string, number>()
  const albumCounts = new Map<string, number>()
  const takenPerSource = quotas.map(() => 0)

  const canPick = (item: FilteredCandidate): boolean => {
    if (pickedIds.has(item.track.id)) return false
    const artist = leadArtistOf(item.track)
    if ((artistCounts.get(artist) ?? 0) >= config.maxPerArtist) return false
    const albumId = item.track.album?.id
    if (albumId && (albumCounts.get(albumId) ?? 0) >= config.maxPerAlbum) return false
    return true
  }

  const accept = (entry: ScoredItem, sourceIndex?: number) => {
    picked.push(entry)
    pickedIds.add(entry.item.track.id)
    const artist = leadArtistOf(entry.item.track)
    artistCounts.set(artist, (artistCounts.get(artist) ?? 0) + 1)
    const albumId = entry.item.track.album?.id
    if (albumId) albumCounts.set(albumId, (albumCounts.get(albumId) ?? 0) + 1)
    if (sourceIndex !== undefined) takenPerSource[sourceIndex] = (takenPerSource[sourceIndex] ?? 0) + 1
  }

  // Pass 1: proportional round-robin from fresh candidates respecting per-source quotas.
  const sourceOrder = effectiveSources
    .map((source, index) => ({ index, weight: source.weight }))
    .sort((a, b) => b.weight - a.weight)
    .map((one) => one.index)

  let progress = true
  while (picked.length < config.trackCount && progress) {
    progress = false
    for (const sourceIndex of sourceOrder) {
      if (picked.length >= config.trackCount) break
      if (takenPerSource[sourceIndex]! >= quotas[sourceIndex]!) continue
      const list = sourceBuckets[sourceIndex]!.fresh
      const nextIndex = list.findIndex((entry) => canPick(entry.item))
      if (nextIndex < 0) continue
      const [chosen] = list.splice(nextIndex, 1)
      accept(chosen!, sourceIndex)
      progress = true
    }
  }

  // Pass 2: spillover from remaining fresh candidates across any source.
  if (picked.length < config.trackCount) {
    const remainingFresh = sourceOrder.flatMap((idx) => sourceBuckets[idx]!.fresh)
    for (const entry of remainingFresh) {
      if (picked.length >= config.trackCount) break
      if (canPick(entry.item)) accept(entry)
    }
  }

  // Pass 3: cooldown fallback only if the fresh pool could not fill `trackCount`.
  if (picked.length < config.trackCount && cooldown.size > 0) {
    const remainingCooled = sourceOrder.flatMap((idx) => sourceBuckets[idx]!.cooled)
    for (const entry of remainingCooled) {
      if (picked.length >= config.trackCount) break
      if (canPick(entry.item)) accept(entry)
    }
  }

  // Ordering
  let orderedTracks: TrackSummary[]
  if (config.order === 'newest') {
    orderedTracks = [...picked]
      .sort((a, b) => {
        const da = parseReleaseDateMs(a.item.releaseDate, a.item.year) ?? -Infinity
        const dbDate = parseReleaseDateMs(b.item.releaseDate, b.item.year) ?? -Infinity
        return dbDate - da || b.score - a.score || a.item.track.id.localeCompare(b.item.track.id)
      })
      .map((entry) => entry.item.track)
  } else if (config.order === 'mostPlayed') {
    orderedTracks = [...picked]
      .sort((a, b) => b.item.playCount - a.item.playCount || b.score - a.score || a.item.track.id.localeCompare(b.item.track.id))
      .map((entry) => entry.item.track)
  } else if (config.order === 'leastPlayed') {
    orderedTracks = [...picked]
      .sort((a, b) => a.item.playCount - b.item.playCount || b.score - a.score || a.item.track.id.localeCompare(b.item.track.id))
      .map((entry) => entry.item.track)
  } else if (config.order === 'recentlyAdded') {
    orderedTracks = [...picked]
      .sort((a, b) => (b.item.addedAt?.getTime() ?? 0) - (a.item.addedAt?.getTime() ?? 0) || b.score - a.score || a.item.track.id.localeCompare(b.item.track.id))
      .map((entry) => entry.item.track)
  } else if (config.order === 'shuffle') {
    const shuffled = shuffleInPlace([...picked], random)
    orderedTracks = avoidBackToBack(shuffled.map((entry) => entry.item)).map((item) => item.track)
  } else {
    // 'flow'
    const separated = avoidBackToBack(picked.map((entry) => entry.item))
    const tracks = separated.map((item) => item.track)
    const points = await sonicPoints(tracks.map((track) => track.id))
    orderedTracks = smoothOrder(tracks, new Set(), points)
  }

  return {
    artistIds: leadingArtistIds(orderedTracks),
    tracks: orderedTracks,
    storedTracks: orderedTracks.map((track) => ({ id: track.id, albumId: track.album?.id ?? null, durationMs: track.durationMs })),
  }
}

async function archiveRunInTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  mixId: string,
  artistIds: string[],
  tracks: MixTrack[],
  createdAt: Date,
) {
  if (tracks.length === 0) return
  await tx.insert(customMixRuns).values({
    id: newId(),
    mixId,
    artistIds,
    tracks,
    createdAt,
  })
  await tx.execute(sql`
    delete from custom_mix_runs
    where mix_id = ${mixId}
      and id not in (
        select id from custom_mix_runs
        where mix_id = ${mixId}
        order by created_at desc, id desc
        limit ${CUSTOM_MIX_RUN_HISTORY}
      )`)
}

async function cooldownIdsFor(mixId: string, currentTracks: readonly MixTrack[], cooldownRuns: number): Promise<Set<string>> {
  if (cooldownRuns <= 0) return new Set()
  const ids = new Set<string>(currentTracks.map((track) => track.id))
  const olderCount = cooldownRuns - 1
  if (olderCount <= 0) return ids
  const priorRuns = await db.select({ tracks: customMixRuns.tracks })
    .from(customMixRuns)
    .where(eq(customMixRuns.mixId, mixId))
    .orderBy(desc(customMixRuns.createdAt), desc(customMixRuns.id))
    .limit(olderCount)
  for (const run of priorRuns) {
    for (const track of run.tracks) ids.add(track.id)
  }
  return ids
}

// ---------------------------------------------------------------------------
// CRUD & Actions
// ---------------------------------------------------------------------------

/** Lists the user's custom mixes, newest first (`GET /mixes`). */
export async function listCustomMixes(userId: string, options: { limit?: number } = {}): Promise<MixPage> {
  if (options.limit !== undefined && options.limit <= 0) return { items: [], nextCursor: null }
  const query = db.select().from(customMixes)
    .where(eq(customMixes.userId, userId))
    .orderBy(desc(customMixes.createdAt), desc(customMixes.id))
  const rows = options.limit !== undefined ? await query.limit(options.limit) : await query
  return { items: await summaries(userId, rows), nextCursor: null }
}

/** Dry-runs a custom mix recipe without persisting anything (`POST /mixes/preview`). */
export async function previewCustomMix(userId: string, config: CustomMixConfig): Promise<MixPreview> {
  const seed = newId()
  const generated = await generateCustomMixTracks(userId, config, { seed, externalBudgetMs: 700 })
  return {
    trackCount: generated.tracks.length,
    durationMs: generated.tracks.reduce((sum, track) => sum + track.durationMs, 0),
    tracks: generated.tracks.slice(0, PREVIEW_TRACKS),
    seed,
  }
}

/** Creates a custom mix, runs its initial generation, and adds it to the user's library (`POST /mixes`). */
export async function createCustomMix(userId: string, body: CreateCustomMixRequest): Promise<MixDetail> {
  // Fast pre-check before running candidate generation.
  if (await db.$count(customMixes, eq(customMixes.userId, userId)) >= CUSTOM_MIX_LIMIT) {
    throw conflict(`You can have at most ${CUSTOM_MIX_LIMIT.toLocaleString('en')} custom mixes`, 'too_many_mixes')
  }

  const generated = await generateCustomMixTracks(userId, body.config, {
    seed: body.seed,
    externalBudgetMs: body.seed ? 700 : 1800,
  })
  const now = new Date()
  const nextRunAt = computeNextRunAt(body.schedule, now)
  const description = body.description?.trim() ? body.description.trim() : null

  const row = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`squirmy:custom-mixes:${userId}`}, 0))`)
    if (await tx.$count(customMixes, eq(customMixes.userId, userId)) >= CUSTOM_MIX_LIMIT) {
      throw conflict(`You can have at most ${CUSTOM_MIX_LIMIT.toLocaleString('en')} custom mixes`, 'too_many_mixes')
    }
    const [inserted] = await tx.insert(customMixes).values({
      id: newId(),
      userId,
      name: body.name,
      description,
      config: body.config,
      schedule: body.schedule,
      artistIds: generated.artistIds,
      tracks: generated.storedTracks,
      generatedAt: now,
      nextRunAt,
      lastRunError: null,
      createdAt: now,
      updatedAt: now,
    }).returning()
    return inserted!
  })

  await recordCollectionAdd(userId, { type: 'mix', id: row.id })
  await publishChanges({ user: userId }, [{ kind: 'updated', entity: 'mix', ids: [row.id] }])
  await invalidate({ user: userId }, customMixInvalidations())
  return mixDetailOf(userId, row)
}

/** Updates a custom mix's metadata, recipe and/or schedule (`PATCH /mixes/:id`). */
export async function updateCustomMix(userId: string, id: string, body: UpdateCustomMixRequest): Promise<MixDetail> {
  const [existing] = await db.select().from(customMixes).where(and(eq(customMixes.id, id), eq(customMixes.userId, userId)))
  if (!existing) throw notFound('No such mix')

  const nextConfig = body.config ?? existing.config
  const nextSchedule = body.schedule ?? existing.schedule
  const configChanged = body.config !== undefined && JSON.stringify(body.config) !== JSON.stringify(existing.config)
  const scheduleChanged = body.schedule !== undefined && JSON.stringify(body.schedule) !== JSON.stringify(existing.schedule)

  const now = new Date()
  let artistIds = existing.artistIds
  let storedTracks = existing.tracks
  let generatedAt = existing.generatedAt
  let lastRunError = existing.lastRunError

  if (configChanged) {
    const cooldown = body.seed ? new Set<string>() : await cooldownIdsFor(id, existing.tracks, nextConfig.cooldownRuns)
    const generated = await generateCustomMixTracks(userId, nextConfig, {
      cooldownTrackIds: cooldown,
      seed: body.seed,
      externalBudgetMs: body.seed ? 700 : 1800,
    })
    artistIds = generated.artistIds
    storedTracks = generated.storedTracks
    generatedAt = now
    lastRunError = null
  }

  const nextRunAt = scheduleChanged ? computeNextRunAt(nextSchedule, now) : existing.nextRunAt
  const nextDescription = body.description === undefined
    ? existing.description
    : (body.description?.trim() ? body.description.trim() : null)

  const updated = await db.transaction(async (tx) => {
    if (configChanged && existing.tracks.length > 0) {
      await archiveRunInTx(tx, id, existing.artistIds, existing.tracks, existing.generatedAt)
    }
    const [row] = await tx.update(customMixes).set({
      name: body.name ?? existing.name,
      description: nextDescription,
      config: nextConfig,
      schedule: nextSchedule,
      artistIds,
      tracks: storedTracks,
      generatedAt,
      nextRunAt,
      lastRunError,
      updatedAt: now,
    }).where(and(eq(customMixes.id, id), eq(customMixes.userId, userId))).returning()
    return row
  })

  if (!updated) throw notFound('No such mix')
  await publishChanges({ user: userId }, [{ kind: 'updated', entity: 'mix', ids: [id] }])
  await invalidate({ user: userId }, customMixInvalidations(configChanged ? id : undefined))
  return mixDetailOf(userId, updated)
}

/** Deletes a custom mix and cleans up its pins and play history (`DELETE /mixes/:id`). */
export async function deleteCustomMix(userId: string, id: string): Promise<void> {
  const deleted = await db.transaction(async (tx) => {
    const [row] = await tx.delete(customMixes)
      .where(and(eq(customMixes.id, id), eq(customMixes.userId, userId)))
      .returning({ id: customMixes.id })
    if (!row) return null
    await tx.execute(sql`delete from library_pins where user_id = ${userId} and entity_type = 'mix' and entity_id = ${id}`)
    await tx.execute(sql`delete from collection_plays where user_id = ${userId} and entity_type = 'mix' and entity_id = ${id}`)
    await tx.execute(sql`delete from likes where user_id = ${userId} and entity_type = 'mix' and entity_id = ${id}`)
    return row
  })
  if (!deleted) throw notFound('No such mix')
  await publishChanges({ user: userId }, [{ kind: 'deleted', entity: 'mix', ids: [id] }])
  await invalidate({ user: userId }, customMixInvalidations())
}

/** Rebuilds a custom mix immediately, archiving the current run for cooldown and restore (`POST /mixes/:id/refresh`). */
export async function refreshCustomMix(userId: string, id: string, now = new Date()): Promise<MixDetail> {
  const [existing] = await db.select().from(customMixes).where(and(eq(customMixes.id, id), eq(customMixes.userId, userId)))
  if (!existing) throw notFound('No such mix')

  const cooldown = await cooldownIdsFor(id, existing.tracks, existing.config.cooldownRuns)
  const generated = await generateCustomMixTracks(userId, existing.config, { cooldownTrackIds: cooldown })
  const nextRunAt = computeNextRunAt(existing.schedule, now)

  const updated = await db.transaction(async (tx) => {
    if (existing.tracks.length > 0) {
      await archiveRunInTx(tx, id, existing.artistIds, existing.tracks, existing.generatedAt)
    }
    const [row] = await tx.update(customMixes).set({
      artistIds: generated.artistIds,
      tracks: generated.storedTracks,
      generatedAt: now,
      nextRunAt,
      lastRunError: null,
      updatedAt: now,
    }).where(and(eq(customMixes.id, id), eq(customMixes.userId, userId))).returning()
    return row
  })

  if (!updated) throw notFound('No such mix')
  await publishChanges({ user: userId }, [{ kind: 'updated', entity: 'mix', ids: [id] }])
  await invalidate({ user: userId }, customMixInvalidations(id))
  return mixDetailOf(userId, updated)
}

/** Snapshots any mix owned by the user (system or custom) into a static playlist (`POST /mixes/:id/snapshot`). */
export async function snapshotMixToPlaylist(userId: string, id: string, name?: string): Promise<PlaylistSummary> {
  const mix = await mixDetail(userId, id)
  const playlistName = (name?.trim() || mix.name).slice(0, PLAYLIST_NAME_MAX_LENGTH)
  const created = await createPlaylist(userId, {
    name: playlistName,
    description: mix.description || null,
  })
  if (mix.tracks.length === 0) return created
  const detail = await addPlaylistItems(
    userId,
    created.id,
    mix.tracks.map((track) => ({ trackId: track.id, albumId: track.album?.id ?? null })),
  )
  return PlaylistSummary.parse(detail)
}

/** Lists archived runs of a custom mix, newest first (`GET /mixes/:id/runs`). */
export async function listCustomMixRuns(userId: string, id: string): Promise<CustomMixRunList> {
  const [mix] = await db.select({ id: customMixes.id }).from(customMixes)
    .where(and(eq(customMixes.id, id), eq(customMixes.userId, userId)))
  if (!mix) throw notFound('No such mix')

  const runs = await db.select().from(customMixRuns)
    .where(eq(customMixRuns.mixId, id))
    .orderBy(desc(customMixRuns.createdAt), desc(customMixRuns.id))

  if (runs.length === 0) return { items: [] }

  const artistIds = [...new Set(runs.flatMap((run) => run.artistIds))]
  const [names, blocked] = await Promise.all([
    artistIds.length > 0
      ? db.execute<{ id: string; name: string }>(sql`
          select requested.id, coalesce(merged.name, a.name) as name
          from unnest(${uuidArray(artistIds)}) requested(id)
          join artists a on a.id = requested.id
          left join artists merged on merged.id = a.merged_into_id`)
      : [],
    blockedArtistIds(userId).then((list) => new Set(list)),
  ])
  const nameOf = new Map(names.map((row) => [row.id, row.name]))

  return {
    items: runs.map((run) => ({
      id: run.id,
      createdAt: run.createdAt.toISOString(),
      trackCount: run.tracks.length,
      durationMs: run.tracks.reduce((sum, track) => sum + track.durationMs, 0),
      description: artistLine(run.artistIds.filter((artistId) => !blocked.has(artistId)).flatMap((artistId) => nameOf.get(artistId) ?? [])),
    })),
  }
}

/** Restores an archived run into the custom mix, archiving the current tracks first (`POST /mixes/:id/runs/:runId/restore`). */
export async function restoreCustomMixRun(userId: string, id: string, runId: string): Promise<MixDetail> {
  const [existing] = await db.select().from(customMixes).where(and(eq(customMixes.id, id), eq(customMixes.userId, userId)))
  if (!existing) throw notFound('No such mix')
  const [run] = await db.select().from(customMixRuns).where(and(eq(customMixRuns.id, runId), eq(customMixRuns.mixId, id)))
  if (!run) throw notFound('No such mix run')

  const now = new Date()
  const updated = await db.transaction(async (tx) => {
    await tx.delete(customMixRuns).where(eq(customMixRuns.id, runId))
    if (existing.tracks.length > 0) {
      await archiveRunInTx(tx, id, existing.artistIds, existing.tracks, existing.generatedAt)
    }
    const [row] = await tx.update(customMixes).set({
      artistIds: run.artistIds,
      tracks: run.tracks,
      generatedAt: now,
      lastRunError: null,
      updatedAt: now,
    }).where(and(eq(customMixes.id, id), eq(customMixes.userId, userId))).returning()
    return row
  })

  if (!updated) throw notFound('No such mix')
  await publishChanges({ user: userId }, [{ kind: 'updated', entity: 'mix', ids: [id] }])
  await invalidate({ user: userId }, customMixInvalidations(id))
  return mixDetailOf(userId, updated)
}

/**
 * Scheduled sweep (`radio.custom-mixes-sweep`): finds custom mixes whose `next_run_at <= now`
 * and refreshes each one. Per-mix errors are recorded in `last_run_error` while still advancing
 * `next_run_at` so a broken mix never stalls the sweep.
 */
export async function runDueCustomMixes(now = new Date()): Promise<{ refreshed: number; failed: number }> {
  const due = await db.select().from(customMixes)
    .where(and(isNotNull(customMixes.nextRunAt), lte(customMixes.nextRunAt, now)))
    .orderBy(asc(customMixes.nextRunAt))
    .limit(DUE_SWEEP_BATCH)

  let refreshed = 0
  let failed = 0
  for (const row of due) {
    try {
      await refreshCustomMix(row.userId, row.id, now)
      refreshed += 1
    } catch (error) {
      failed += 1
      const message = error instanceof Error ? error.message : String(error)
      const nextRunAt = computeNextRunAt(row.schedule, now)
      await db.update(customMixes).set({
        lastRunError: message.slice(0, 500),
        nextRunAt,
        updatedAt: now,
      }).where(eq(customMixes.id, row.id))
      await publishChanges({ user: row.userId }, [{ kind: 'updated', entity: 'mix', ids: [row.id] }])
      await invalidate({ user: row.userId }, [queryKeys.customMixes()])
    }
  }
  return { refreshed, failed }
}

/** Whether a mix context id refers to a custom mix configured to exclude plays from taste. */
export async function isCustomMixTasteExcluded(userId: string, mixId: string): Promise<boolean> {
  if (!uuidSchema.safeParse(mixId).success) return false
  const [row] = await db.execute<{ excluded: boolean }>(sql`
    select coalesce((config->>'excludeFromTaste')::boolean, false) as excluded
    from custom_mixes
    where id = ${mixId} and user_id = ${userId}`)
  return Boolean(row?.excluded)
}
