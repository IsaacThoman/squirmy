import { acquireAndWait } from '../acquisition/coverage.js'
import { collectionProviderIds, holdingSource, remoteRecordings } from '../acquisition/holdings.js'
import { requestTrack } from '../acquisition/jobs.js'
import { getAcquisitionPolicy } from '../acquisition/policy.js'
import { activeProviders } from '../acquisition/providers.js'
import { trackAvailability } from '../catalog/availability.js'
import { blockedRecordingsFor, recordingBlockedFor } from '../catalog/blocked.js'
import { assertFileAllowed, explicitAllowed, explicitRecordings } from '../catalog/explicit.js'
import { trackSummaries } from '../catalog/summaries.js'
import { resolveOne } from '../catalog/redirects.js'
import { shownVersion } from '../catalog/versions.js'
import { albumTrackList } from '../catalog/pages.js'
import { selectFile, streamSignal } from '../streaming/index.js'
import type { SubsonicUser } from './auth.js'
import { ErrorCode, notAuthorized, notFound, SubsonicError, type Context } from './protocol.js'

export async function onDemandPolicy(user: SubsonicUser) {
  if (!(user.canAcquire || user.role === 'admin')) return null
  const policy = await getAcquisitionPolicy()
  return policy.subsonicOnDemand && (await activeProviders()).length ? policy : null
}

/**
 * The `media_files.source` values of the holdings Subsonic shows: those of the providers
 * whose holdings count as part of the collection, while streams may wait for a fetch
 * (`subsonicOnDemand`). They are shown to everyone, since everyone who can play the
 * collection can play a holding. With the setting off a client would list songs it cannot
 * start, so none are shown.
 */
export async function shownHoldingSources(): Promise<string[]> {
  const providers = await collectionProviderIds()
  if (providers.length === 0) return []
  return (await getAcquisitionPolicy()).subsonicOnDemand ? providers.map(holdingSource) : []
}

/**
 * The policy under which a stream of this song may wait for a fetch: the user may have
 * music fetched, or the song is one a provider holds for the collection.
 */
export async function waitPolicy(user: SubsonicUser, recordingId: string) {
  const policy = await onDemandPolicy(user)
  if (policy) return policy
  const all = await getAcquisitionPolicy()
  if (!all.subsonicOnDemand) return null
  return (await remoteRecordings([recordingId])).has(recordingId) ? all : null
}

const waiting = new Map<string, number>()
let total = 0

/** File selection shared by ordinary streams, downloads and negotiated playback. */
export async function playableFile(context: Context, id: string, prefetch = false) {
  const { user } = context
  const options = { quality: 'original', userId: user.id } as const
  let selection = await selectFile(id, options)
  let album: string | null = null
  if (!selection) {
    const currentId = (await resolveOne('recordings', id)) ?? id
    const policy = await waitPolicy(user, currentId)
    if (!policy) throw notFound('Song')
    if (await recordingBlockedFor(user.id, currentId)) throw notAuthorized()
    const count = waiting.get(user.id) ?? 0
    if (count >= 6 || total >= 24) throw new SubsonicError(ErrorCode.generic, 'Too many songs preparing')
    waiting.set(user.id, count + 1)
    total++
    try {
      const [track] = await trackSummaries(user.id, [{ id: currentId }])
      if (track && await recordingBlockedFor(user.id, track.id)) throw notAuthorized()
      if (track?.explicit && !await explicitAllowed(user.id)) throw notAuthorized()
      if (!track || track.availability === 'none') throw notFound('Song')
      album = track.album?.id ?? null
      const result = await acquireAndWait(user.id, currentId, policy.subsonicStreamWaitSeconds * 1000, streamSignal(context.reply.raw), album)
      if (result === 'aborted' && context.reply.raw.destroyed) return null
      if (result === 'unavailable') throw notFound('Song')
      if (result !== 'ready') throw new SubsonicError(ErrorCode.generic, 'Song could not be prepared. Try again shortly.')
      const deliveredId = await resolveOne('recordings', currentId)
      selection = deliveredId ? await selectFile(deliveredId, options) : null
      if (!selection) throw notFound('Song')
    } finally {
      const remaining = waiting.get(user.id)! - 1
      if (remaining) waiting.set(user.id, remaining)
      else waiting.delete(user.id)
      total--
    }
  }
  await assertFileAllowed(user.id, selection.file)
  if (prefetch) prefetchAlbum(context, selection.file.recordingId ?? id, album ?? selection.file.albumId)
  return selection.file
}

export function prefetchAlbum(context: Context, id: string, album: string | null) {
  if (context.request.method === 'HEAD' || /^bytes=0-1$/i.test(context.request.headers.range?.trim() ?? '')) return
  async function queue() {
    // Anyone's next songs are fetched ahead when a provider holds them; other music only for a user who may have it fetched.
    const fetches = !!await onDemandPolicy(context.user)
    if (!fetches && (await shownHoldingSources()).length === 0) return
    const albumId = album ?? (await trackSummaries(context.user.id, [{ id }]))[0]?.album?.id
    if (!albumId) return
    const shown = await shownVersion(context.user.id, albumId)
    const list = await albumTrackList(albumId, shown.editionId)
    const at = list.findIndex((track) => track.recordingId === id)
    if (at < 0) return
    const next = [...new Set(list.slice(at + 1, at + 3).map((track) => track.recordingId))]
    const [availability, explicitBlocked, blocked] = await Promise.all([
      trackAvailability(next),
      explicitAllowed(context.user.id).then((allowed) => (allowed ? new Set<string>() : explicitRecordings(next))),
      blockedRecordingsFor(context.user.id, next),
    ])
    for (const recording of next) {
      const state = availability.get(recording)
      if ((state === 'remote' || (fetches && state === 'on_demand')) && !explicitBlocked.has(recording) && !blocked.has(recording)) {
        await requestTrack(context.user.id, recording, albumId, 'prefetch')
          .catch((err: unknown) => context.request.log.debug({ err }, 'Subsonic track prefetch skipped'))
      }
    }
  }
  void queue().catch((err: unknown) => context.request.log.debug({ err }, 'Subsonic album prefetch skipped'))
}
