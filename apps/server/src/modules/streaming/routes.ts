import { Id, PlaybackQuery, StreamIntent, StreamProfile, type PlaybackDescriptor } from '@squirmy/contracts'
import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { db } from '../../database/client.js'
import { libraryRoots, mediaFiles, recordings } from '../../database/schema.js'
import { requireUser } from '../../lib/auth.js'
import { forbidden, notFound, unauthorized } from '../../lib/errors.js'
import { getServerSettings } from '../../lib/settings.js'
import { assertFileAllowed } from '../catalog/explicit.js'
import { resolveOne } from '../catalog/redirects.js'
import { measureOnPlay } from '../loudness/index.js'
import { streamSignal } from './files.js'
import { buildPlaybackDescriptor, verifyStreamSignature, verifyStreamToken } from './playback.js'
import { isFragmented } from './profiles.js'
import { selectFile } from './select.js'
import { openStream } from './stream.js'

const TrackParams = z.object({ id: Id })
const DownloadQuery = z.object({ albumId: Id.optional() })
const StreamParams = z.object({ fileId: Id, profile: StreamProfile.default('original') })
const StreamQuery = z.object({
  exp: z.string().optional(),
  uid: z.string().optional(),
  sig: z.string().optional(),
  download: z.stringbool().optional(),
  intent: StreamIntent.default('play'),
  start: z.coerce.number().nonnegative().max(Number.MAX_SAFE_INTEGER / 1000).optional(),
})

/**
 * Resolves stream authorization, file metadata, library root path, and block/explicit
 * guards in a single database query on the hot Range-request path.
 */
async function resolveStreamAccess(request: FastifyRequest, fileId: string, profile: StreamProfile, query: z.infer<typeof StreamQuery>) {
  const signedUid = query.sig ? verifyStreamToken(fileId, profile, query) : null
  const sessionUserId = request.user ? requireUser(request).id : null
  const checkUserId = signedUid ?? sessionUserId
  if (!checkUserId) {
    throw query.sig ? forbidden('This link is invalid or has expired', 'invalid_signature') : unauthorized()
  }
  const [row] = await db.select({
    file: mediaFiles,
    rootPath: libraryRoots.path,
    signedUserValid: signedUid !== null
      ? sql<boolean>`exists (select 1 from users u where u.id = ${checkUserId} and u.disabled_at is null and u.role <> 'pending')`
      : sql<boolean>`true`,
    allowsExplicit: sql<boolean>`coalesce((
      select not u.explicit_restricted and coalesce((u.settings ->> 'allowExplicit')::boolean, true)
      from users u where u.id = ${checkUserId}
    ), true)`,
    recordingExplicit: recordings.explicit,
    artistBlocked: sql<boolean>`case
      when ${mediaFiles.recordingId} is not null then
        exists (select 1 from blocked_artists ba where ba.user_id = ${checkUserId} and ba.artist_id = ${recordings.primaryArtistId})
        or exists (
          select 1 from recording_artists ra
          join blocked_artists ba on ba.user_id = ${checkUserId} and ba.artist_id = ra.artist_id
          where ra.recording_id = ${mediaFiles.recordingId}
        )
      when ${mediaFiles.albumId} is not null then
        exists (
          select 1 from albums a
          where a.id = ${mediaFiles.albumId} and (
            exists (select 1 from blocked_artists ba where ba.user_id = ${checkUserId} and ba.artist_id = a.primary_artist_id)
            or exists (
              select 1 from album_artists aa
              join blocked_artists ba on ba.user_id = ${checkUserId} and ba.artist_id = aa.artist_id
              where aa.album_id = a.id
            )
          )
        )
      else false
    end`,
    trackBlocked: sql<boolean>`${mediaFiles.recordingId} is not null and exists (
      select 1 from blocked_tracks bt where bt.user_id = ${checkUserId} and bt.recording_id = ${mediaFiles.recordingId}
    )`,
  })
    .from(mediaFiles)
    .leftJoin(libraryRoots, eq(libraryRoots.id, mediaFiles.rootId))
    .leftJoin(recordings, eq(recordings.id, mediaFiles.recordingId))
    .where(eq(mediaFiles.id, fileId))

  if (!row) {
    if (signedUid && !sessionUserId && !await verifyStreamSignature(fileId, profile, query)) {
      throw forbidden('This link is invalid or has expired', 'invalid_signature')
    }
    throw notFound('No such file', 'not_available')
  }

  let userId = checkUserId
  if (signedUid && !row.signedUserValid) {
    if (!sessionUserId) throw forbidden('This link is invalid or has expired', 'invalid_signature')
    userId = sessionUserId
    await assertFileAllowed(userId, row.file)
  } else {
    if (row.artistBlocked) throw forbidden('You have blocked this artist', 'artist_blocked')
    if (row.trackBlocked) throw forbidden('You have blocked this song', 'track_blocked')
    const explicit = typeof row.file.tags?.explicit === 'boolean' ? row.file.tags.explicit : row.recordingExplicit === true
    if (explicit && !row.allowsExplicit) throw forbidden('Explicit content is turned off for this account', 'explicit_not_allowed')
  }
  return { userId, file: row.file, rootPath: row.rootPath }
}

async function stream(request: FastifyRequest, reply: FastifyReply) {
  const params = StreamParams.safeParse(request.params)
  if (!params.success) throw notFound()
  const { fileId, profile } = params.data
  const query = StreamQuery.parse(request.query)
  const { userId, file, rootPath } = await resolveStreamAccess(request, fileId, profile, query)
  const response = await openStream(file, profile, {
    range: request.headers.range,
    ifRange: [request.headers['if-range']].flat()[0],
    head: request.method === 'HEAD',
    download: query.download === true,
    intent: query.intent,
    startMs: isFragmented(profile) ? query.start : undefined,
    userId,
    rootPath,
    signal: profile === 'original' ? undefined : streamSignal(reply.raw),
  })
  if (response.body && !query.download) {
    void measureOnPlay(file).catch((error: unknown) => request.log.warn({ err: error, fileId }, 'Could not queue loudness measurement'))
  }
  reply.code(response.status).headers(response.headers)
  return reply.send(response.body ?? undefined)
}

async function downloadTrack(request: FastifyRequest, reply: FastifyReply) {
  const user = requireUser(request)
  const { fileDownloads } = await getServerSettings()
  if (fileDownloads === 'off') throw forbidden('File downloads are turned off on this server', 'file_downloads_disabled')
  if (fileDownloads === 'admins' && user.role !== 'admin') throw forbidden('Only admins can download files on this server', 'file_downloads_disabled')
  const { id } = TrackParams.parse(request.params)
  const query = DownloadQuery.parse(request.query)
  const [target, albumId] = await Promise.all([
    resolveOne('recordings', id).then((resolved) => resolved ?? id),
    query.albumId ? resolveOne('albums', query.albumId).then((resolved) => resolved ?? query.albumId) : undefined,
  ])
  const selection = await selectFile(target, { albumId, quality: 'original', originalOnly: true, userId: user.id })
  if (!selection) throw notFound('No file of this track is available', 'not_available')
  await assertFileAllowed(user.id, selection.file)
  const response = await openStream(selection.file, 'original', {
    range: request.headers.range,
    ifRange: [request.headers['if-range']].flat()[0],
    head: request.method === 'HEAD',
    download: true,
    intent: 'download',
    userId: user.id,
  })
  reply.code(response.status).headers(response.headers)
  return reply.send(response.body ?? undefined)
}

export async function streamingRoutes(app: FastifyInstance) {
  app.get('/tracks/:id/playback', async (request): Promise<PlaybackDescriptor> => {
    const user = requireUser(request)
    const { id } = TrackParams.parse(request.params)
    return buildPlaybackDescriptor(user.id, id, PlaybackQuery.parse(request.query))
  })

  app.route({ method: ['GET', 'HEAD'], url: '/tracks/:id/download', handler: downloadTrack })
  app.route({ method: ['GET', 'HEAD'], url: '/stream/:fileId', handler: stream })
  app.route({ method: ['GET', 'HEAD'], url: '/stream/:fileId/:profile', handler: stream })
}
