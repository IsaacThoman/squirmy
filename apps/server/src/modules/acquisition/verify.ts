/**
 * Deciding whether a delivery is what was asked for.
 *
 * A requested recording is satisfied when:
 * 1. it (after following merges) has a present file, which is the case when the pipeline
 *    linked a delivered file to it, or the library already had it; or
 * 2. a delivered file is plainly the same recording: its recording shares an ISRC with the
 *    requested one (from the catalog or the file's tags), or has the same title (edition
 *    suffixes such as "(Remastered 2009)" aside) and artist with a duration within
 *    {@link DURATION_TOLERANCE_MS}; with an AcoustID key set and a
 *    requested MusicBrainz id, AcoustID must not name other recordings for the file. Two
 *    rows with different MusicBrainz ids are never the same.
 * 3. When the file is linked to a recording the server already has other files for (the
 *    provider tagged it as a track the library owns), what the provider claims is not
 *    enough: ISRCs in the file's tags and matching titles do not count. The requested row
 *    must share an ISRC with that recording's own row, from the server's catalog, or
 *    AcoustID must name that recording (or the requested one) for the file. Otherwise a
 *    provider could swap the audio of a track everyone plays by tagging a file with the
 *    requested ISRC and the owned track's MusicBrainz id.
 *
 * A holding job (holdings.ts) has a rule of its own, ahead of 2: the one audio file its
 * provider delivers for the one recording asked is the file it listed, when its length is
 * within {@link DURATION_TOLERANCE_MS} of the listing's. The holding was matched with its
 * whole album in view, perhaps by an admin, so that match stands over the delivered file's
 * tags, which may spell the title another way than the catalog does: the file is linked to
 * the holding's recording, on the holding's album. Where the file comes from is what is
 * trusted here, so the rule never applies to another provider's delivery, to a job for more
 * than one recording, or to a delivery of more than one file. A file of another length is
 * left to the rules above; when they do not accept it the job fails, without a miss.
 *
 * A delivery whose audio the library already has counts through that library file: the
 * import deletes the delivered copy as a duplicate, and the file it kept (`copies`) is
 * checked in its place. Otherwise a second request for a song the server has under another
 * row would fail, and the track would turn gray for a day while its audio sits on disk.
 *
 * In case 2 the two recordings are merged, so the id sessions and playlists hold plays:
 * - a row with a MusicBrainz id beats one without (a search stub is merged into the
 *   identified row the pipeline matched the file to; a local-only row from the file's tags
 *   is merged into an identified requested row);
 * - otherwise the requested row wins, because it is the one users already refer to.
 * The loser keeps a redirect, and ids that point at it keep resolving.
 *
 * The check runs twice. `early` runs while the import is still identifying, on files that
 * are usable now: tags read, audio hashed, linked to the catalog, and not a copy of another
 * library file (de-duplication would delete those). That is what makes an on-demand track
 * play seconds after it arrives. The final run, after matching and filing, decides the job.
 * Matching may still relink a file the early run accepted to a recording with another
 * MusicBrainz id; the final run then finds the request unsatisfied and the job fails (see
 * `finishDelivery` in jobs.ts for what that does to a session already playing it).
 *
 * This file only decides which recording a delivered file is. Which album it goes on, and
 * the linking itself, are in place.ts.
 */
import path from 'node:path'
import type { AudioTier } from '@squirmy/contracts'
import { and, eq, gte, inArray, isNotNull, isNull, notInArray, or, sql } from 'drizzle-orm'
import { getConfig } from '../../config.js'
import { getServerSettings } from '../../lib/settings.js'
import { db } from '../../database/client.js'
import { acquisitionHoldings, imports, libraryRoots, mediaFiles, recordings } from '../../database/schema.js'
import { heldFiles } from '../catalog/availability.js'
import { resolveMerged } from '../catalog/redirects.js'
import { tierMatchesFile } from '../catalog/versions.js'
import { incomingFolder } from '../imports/service.js'
import { lockCatalog } from '../library/cleanup.js'
import { placeFiles } from '../matching/index.js'
import { announce } from '../matching/match.js'
import { mergeRecording, resolveMerged as resolveMergedIn } from '../matching/merge.js'
import { editionFreeKey } from '../search/keys.js'
import { requestedTier, type TierRequest } from './tiers.js'
import { acoustid } from '../metadata/index.js'
import { ownedRecordings } from './catalog.js'
import type { JobRow } from './jobs.js'

/** How far a delivered file's length may be from the requested recording's. */
export const DURATION_TOLERANCE_MS = 5000

export type Recording = typeof recordings.$inferSelect
export type DeliveredFile = { id: string; recordingId: string; durationMs: number; isrcs: string[]; fingerprint: string | null; absolutePath: string }

const artistOf = (matchKey: string) => matchKey.split('|')[0] ?? ''
/** One credit is the other with more names after it ("artist" and "artist feat other"). */
const sameArtist = (a: string, b: string) => a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `)

function report(error: unknown) {
  if (getConfig().LOG_LEVEL !== 'silent') console.error('[acquisition]', error)
}

/** The MusicBrainz recordings AcoustID names for the file; null without a key or an answer. */
async function acoustIdNames(file: DeliveredFile): Promise<string[] | null> {
  if (!(await getServerSettings()).acoustIdKeySet) return null
  try {
    const print = file.fingerprint
      ? { fingerprint: file.fingerprint, durationSec: Math.round(file.durationMs / 1000) }
      : await acoustid.fingerprint(file.absolutePath)
    if (!print) return null
    return (await acoustid.lookup(print.fingerprint, print.durationSec)).map((match) => match.recordingMbid)
  } catch (error) {
    report(error)
    return null
  }
}

/** True when AcoustID knows the file and names recordings other than `mbid` only. No verdict leaves the decision to the tags. */
async function acoustIdDisagrees(file: DeliveredFile, mbid: string): Promise<boolean> {
  const names = await acoustIdNames(file)
  return names !== null && names.length > 0 && !names.includes(mbid)
}

/** True only when AcoustID names one of `mbids` for the file. */
async function acoustIdAgrees(file: DeliveredFile, mbids: readonly (string | null)[]): Promise<boolean> {
  const wanted = mbids.filter((mbid): mbid is string => Boolean(mbid))
  if (wanted.length === 0) return false
  const names = await acoustIdNames(file)
  return names !== null && names.some((name) => wanted.includes(name))
}

/**
 * Whether `delivered` (the recording a delivered file is linked to) is plainly `requested`.
 * `catalog` is for two rows the catalog already had (a search stub and an album's own
 * recording), not a row built from the file's tags: two such rows that both carry ISRCs and
 * share none are different recordings (a live take, a re-recording) however alike their
 * titles and lengths. `owned`: the server has other files for `delivered`, so only the
 * server's own identifiers or AcoustID count (rule 3 in the module comment).
 */
export async function sameRecording(requested: Recording, delivered: Recording, file: DeliveredFile, { catalog = false, owned = false } = {}): Promise<boolean> {
  if (requested.mbid && delivered.mbid && requested.mbid !== delivered.mbid) return false
  if (owned) {
    const known = new Set(delivered.isrcs.map((isrc) => isrc.toUpperCase()))
    if (requested.isrcs.some((isrc) => known.has(isrc.toUpperCase()))) return true
    return acoustIdAgrees(file, [delivered.mbid, requested.mbid])
  }
  const isrcs = new Set([...delivered.isrcs, ...file.isrcs].map((isrc) => isrc.toUpperCase()))
  if (requested.isrcs.some((isrc) => isrcs.has(isrc.toUpperCase()))) return true
  if (catalog && requested.isrcs.length > 0 && isrcs.size > 0) return false
  if (editionFreeKey(requested.title) !== editionFreeKey(delivered.title) || !sameArtist(artistOf(requested.matchKey), artistOf(delivered.matchKey))) return false
  if (requested.durationMs === null || Math.abs(requested.durationMs - file.durationMs) > DURATION_TOLERANCE_MS) return false
  return !(requested.mbid && await acoustIdDisagrees(file, requested.mbid))
}

/**
 * Merges the two rows the way the module comment describes, under the catalog lock and only
 * while the file still links to `delivered`: ingest and matching relink files while an
 * import runs. Returns whether it merged.
 */
export async function mergeDelivered(requested: Recording, delivered: Recording, fileId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockCatalog(tx)
    const [file] = await tx.select({ recordingId: mediaFiles.recordingId }).from(mediaFiles).where(and(eq(mediaFiles.id, fileId), isNull(mediaFiles.missingSince)))
    if (!file?.recordingId || await resolveMergedIn(tx, recordings, file.recordingId) !== delivered.id) return false
    if (delivered.mbid && !requested.mbid) await mergeRecording(requested.id, delivered.id, tx)
    else await mergeRecording(delivered.id, requested.id, tx)
    return true
  })
}

/**
 * Present files the job's import brought in that are linked to a recording: marked with the
 * import, or still in its `_Incoming` folder (the import marks its rows only every so
 * often). `early` keeps only files that are hashed and have no copy in the library.
 */
export function deliveredFiles(importId: string, early: boolean, targetTier?: AudioTier | null) {
  const ofImport = or(eq(mediaFiles.importId, importId), sql`exists (
    select 1 from imports i where i.id = ${importId} and i.target_root_id = ${mediaFiles.rootId}
      and starts_with(${mediaFiles.relPath}, ${`${incomingFolder(importId)}/`}))`)
  const usable = early ? and(gte(mediaFiles.probeStage, 2), isNull(mediaFiles.probeError), sql`not exists (
    select 1 from media_files other where other.audio_hash = ${mediaFiles.audioHash} and other.id <> ${mediaFiles.id} and other.missing_since is null)`) : undefined
  return db.select({ file: mediaFiles, rootPath: libraryRoots.path }).from(mediaFiles).innerJoin(libraryRoots, eq(libraryRoots.id, mediaFiles.rootId))
    .where(and(ofImport, isNull(mediaFiles.missingSince), isNotNull(mediaFiles.recordingId), usable, targetTier ? tierMatchesFile('media_files', targetTier) : undefined))
    .orderBy(mediaFiles.relPath)
}

/**
 * The holding rule of the module comment: links the one file a holding job's provider
 * delivered to the holding's recording and album, when it is not linked to that recording
 * already. Under the catalog lock and only while everything still holds: the holding is
 * there, at the job's provider, for the recording asked; the import brought one audio file;
 * the file is present and its match was not fixed by hand. Returns whether it relinked.
 */
async function linkToHolding(
  job: { holdingFileId: string; providerId: string; recordingId: string; importId: string },
  delivered: typeof mediaFiles.$inferSelect,
): Promise<boolean> {
  const [delivery] = await db.select({ stats: imports.stats }).from(imports).where(eq(imports.id, job.importId))
  if ((delivery?.stats?.audioFiles ?? 0) !== 1) return false
  const placed = await db.transaction(async (tx) => {
    await lockCatalog(tx)
    const [holding] = await tx.select({ recordingId: mediaFiles.recordingId, albumId: mediaFiles.albumId, durationMs: mediaFiles.durationMs })
      .from(mediaFiles).innerJoin(acquisitionHoldings, eq(acquisitionHoldings.fileId, mediaFiles.id))
      .where(and(eq(mediaFiles.id, job.holdingFileId), eq(mediaFiles.remote, true), eq(acquisitionHoldings.providerId, job.providerId)))
    if (!holding?.recordingId || !holding.albumId) return null
    const requested = await resolveMergedIn(tx, recordings, job.recordingId)
    if (await resolveMergedIn(tx, recordings, holding.recordingId) !== requested) return null
    const [file] = await tx.select({ recordingId: mediaFiles.recordingId, durationMs: mediaFiles.durationMs }).from(mediaFiles)
      .where(and(eq(mediaFiles.id, delivered.id), isNull(mediaFiles.missingSince), eq(mediaFiles.matchLocked, false), eq(mediaFiles.cached, true)))
    if (!file?.recordingId || await resolveMergedIn(tx, recordings, file.recordingId) === requested) return null
    if (Math.abs(file.durationMs - holding.durationMs) > DURATION_TOLERANCE_MS) return null
    return placeFiles(tx, { albumId: holding.albumId, files: [{ fileId: delivered.id, recordingId: requested }] })
  })
  if (!placed || placed.changedFileIds.length === 0) return false
  await announce(placed.albumIds, placed.artistIds, [job.recordingId]).catch(report)
  return true
}

/** A file as `sameRecording` looks at it. */
export function asDelivered(row: { file: typeof mediaFiles.$inferSelect; rootPath: string }, recordingId: string): DeliveredFile {
  const { file } = row
  return {
    id: file.id, recordingId, durationMs: file.durationMs, isrcs: file.tags.isrcs ?? [],
    fingerprint: file.fingerprint, absolutePath: path.join(row.rootPath, file.relPath),
  }
}

/**
 * Checks a delivery against the job's recordings, merging where a delivered file is plainly
 * a requested recording. Returns the requested ids (as the job holds them) that now play.
 * With `early`, only files usable now count, as the module comment describes. `copies` are
 * the library files the import kept instead of delivered duplicates of them.
 */
export async function verifyDelivery(
  job: Pick<JobRow, 'recordingIds' | 'importId'> & Partial<Pick<JobRow, 'holdingFileId' | 'providerId'>> & TierRequest,
  { early = false, copies = [] as readonly string[] } = {},
): Promise<string[]> {
  const targetTier = requestedTier(job)
  // A holding is the file its provider keeps, whatever its channels.
  const stereoOnly = targetTier === null && !job.holdingFileId
  if (!job.importId) return early ? [] : [...await ownedRecordings(job.recordingIds, targetTier, { stereoOnly })]
  let delivered = await deliveredFiles(job.importId, early, targetTier)
  if (job.holdingFileId && job.providerId && job.recordingIds.length === 1 && delivered.length === 1
    && await linkToHolding({ holdingFileId: job.holdingFileId, providerId: job.providerId, recordingId: job.recordingIds[0]!, importId: job.importId }, delivered[0]!.file)) {
    delivered = await deliveredFiles(job.importId, early, targetTier)
  }
  const kept = copies.length === 0 ? [] : await db.select({ file: mediaFiles, rootPath: libraryRoots.path }).from(mediaFiles)
    .innerJoin(libraryRoots, eq(libraryRoots.id, mediaFiles.rootId))
    .where(and(inArray(mediaFiles.id, [...copies]), isNull(mediaFiles.missingSince), isNotNull(mediaFiles.recordingId), targetTier ? tierMatchesFile('media_files', targetTier) : undefined))
  const files = [...delivered, ...kept.filter((copy) => !delivered.some((row) => row.file.id === copy.file.id))].map((row) => ({ ...row.file, rootPath: row.rootPath }))
  // A kept copy is linked to a row the catalog already had, not one built from its tags.
  const keptIds = new Set(kept.map((row) => row.file.id))
  const resolved = await resolveMerged('recordings', [...job.recordingIds, ...files.map((file) => file.recordingId!)])
  const target = (id: string) => resolved.get(id) ?? id
  const satisfied = early
    ? new Set(job.recordingIds.filter((id) => files.some((file) => target(file.recordingId!) === target(id))))
    : await ownedRecordings(job.recordingIds, targetTier, { stereoOnly })
  const open = job.recordingIds.filter((id) => !satisfied.has(id))
  if (open.length === 0) return job.recordingIds.filter((id) => satisfied.has(id))

  const rows = new Map<string, Recording>()
  const load = async (id: string) => {
    if (!rows.has(id)) {
      const [row] = await db.select().from(recordings).where(eq(recordings.id, id))
      if (row) rows.set(id, row)
    }
    return rows.get(id)
  }

  const considered = files.map((file) => file.id)
  const ownedElsewhere = new Map<string, boolean>()
  /** Whether the server has files for the recording besides the ones this check looks at. */
  const hasOtherFiles = async (recordingId: string) => {
    if (!ownedElsewhere.has(recordingId)) {
      // A holding counts: a track of the collection must not start playing another provider's audio.
      const [other] = await db.select({ id: mediaFiles.id }).from(mediaFiles).where(and(
        eq(mediaFiles.recordingId, recordingId), heldFiles, notInArray(mediaFiles.id, considered),
      )).limit(1)
      ownedElsewhere.set(recordingId, Boolean(other))
    }
    return ownedElsewhere.get(recordingId)!
  }

  const used = new Set<string>()
  for (const requestedId of open) {
    const requested = await load(target(requestedId))
    if (!requested) continue
    for (const file of files) {
      if (used.has(file.id)) continue
      const delivered = await load(target(file.recordingId!))
      if (!delivered || delivered.id === requested.id) continue
      const candidate: DeliveredFile = {
        id: file.id, recordingId: delivered.id, durationMs: file.durationMs, isrcs: file.tags.isrcs ?? [],
        fingerprint: file.fingerprint, absolutePath: path.join(file.rootPath, file.relPath),
      }
      const owned = await hasOtherFiles(delivered.id)
      if (!await sameRecording(requested, delivered, candidate, { catalog: keptIds.has(file.id), owned }) || !await mergeDelivered(requested, delivered, file.id)) continue
      used.add(file.id)
      satisfied.add(requestedId)
      break
    }
  }
  return job.recordingIds.filter((id) => satisfied.has(id))
}
