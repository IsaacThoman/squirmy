import { Id, parseUserSettings, type TrackSonic } from '@squirmy/contracts'
import { and, eq, isNull } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { db } from '../../database/client.js'
import { mediaFiles } from '../../database/schema.js'
import { requireUser } from '../../lib/auth.js'
import { notFound } from '../../lib/errors.js'
import { assertFileAllowed } from '../catalog/explicit.js'
import { resolveOne } from '../catalog/redirects.js'
import { selectFile } from '../streaming/select.js'
import { trackSonic } from './profile.js'
import { openVisualizerEnvelope } from './visualizer.js'

const IdParams = z.object({ id: Id })
const VisualizerQuery = z.object({ fileId: Id.optional(), albumId: Id.optional() })

export async function sonicRoutes(app: FastifyInstance) {
  app.get('/tracks/:id/sonic', async (request): Promise<TrackSonic> => {
    requireUser(request)
    return trackSonic(IdParams.parse(request.params).id)
  })

  app.get('/tracks/:id/visualizer', async (request, reply) => {
    const user = requireUser(request)
    const { id } = IdParams.parse(request.params)
    const query = VisualizerQuery.parse(request.query)
    const [trackId, albumId] = await Promise.all([
      resolveOne('recordings', id).then((resolved) => resolved ?? id),
      query.albumId ? resolveOne('albums', query.albumId).then((resolved) => resolved ?? query.albumId) : undefined,
    ])
    let file = null
    if (query.fileId) {
      const [direct] = await db.select().from(mediaFiles)
        .where(and(eq(mediaFiles.id, query.fileId), eq(mediaFiles.recordingId, trackId), isNull(mediaFiles.missingSince)))
      file = direct ?? null
    }
    if (!file) {
      const selection = await selectFile(trackId, { albumId, quality: 'original', userId: user.id, userSettings: parseUserSettings(user.settings) })
      file = selection?.file ?? null
    }
    if (!file) throw notFound('No audio file available for this track', 'not_available')
    await assertFileAllowed(user.id, file)

    const result = await openVisualizerEnvelope(file)
    reply.type('application/octet-stream').header('x-content-type-options', 'nosniff')
    if (result.kind === 'cached') {
      if (request.headers['if-none-match'] === result.etag) return reply.code(304).send()
      reply.header('etag', result.etag).header('cache-control', 'private, max-age=86400')
      return reply.send(result.body)
    }
    reply.header('cache-control', 'private, no-store').header('x-accel-buffering', 'no')
    return reply.send(result.body)
  })
}
