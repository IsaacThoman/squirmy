import { Id, type MixDetail } from '@squirmy/contracts'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { requireUser } from '../../lib/auth.js'
import { mixDetail } from './mixes.js'
import { openSimilarMix } from './similar-mixes.js'

const IdParams = z.object({ id: Id })

export async function radioRoutes(app: FastifyInstance) {
  // Before `/mixes/:id`, though the router prefers a static segment anyway. GET: to a client
  // it is a read, of a mix made once a day.
  app.get('/mixes/track/:id', async (request): Promise<MixDetail> =>
    openSimilarMix(requireUser(request).id, 'track', IdParams.parse(request.params).id))
  app.get('/mixes/album/:id', async (request): Promise<MixDetail> =>
    openSimilarMix(requireUser(request).id, 'album', IdParams.parse(request.params).id))
  app.get('/mixes/artist/:id', async (request): Promise<MixDetail> =>
    openSimilarMix(requireUser(request).id, 'artist', IdParams.parse(request.params).id))
  app.get('/mixes/:id', async (request): Promise<MixDetail> =>
    mixDetail(requireUser(request).id, IdParams.parse(request.params).id))
}
