import {
  CreateCustomMixRequest,
  CustomMixConfig,
  Id,
  MixDiscoverQuery,
  MixSnapshotRequest,
  UpdateCustomMixRequest,
  type CustomMixRunList,
  type MixDetail,
  type MixDiscoverResponse,
  type MixPage,
  type MixPreview,
  type Ok,
  type PlaylistSummary,
} from '@squirmy/contracts'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { requireUser } from '../../lib/auth.js'
import { cachedRead, type CacheTag } from '../../lib/read-cache.js'
import {
  createCustomMix,
  deleteCustomMix,
  listCustomMixRuns,
  listCustomMixes,
  previewCustomMix,
  refreshCustomMix,
  restoreCustomMixRun,
  snapshotMixToPlaylist,
  updateCustomMix,
} from './custom-mixes.js'
import { mixDetail } from './mixes.js'
import { discoverMixes, openPresetMix } from './preset-mixes.js'
import { openSimilarMix } from './similar-mixes.js'

const IdParams = z.object({ id: Id })
const RunParams = z.object({ id: Id, runId: Id })
const SlugParams = z.object({ slug: z.string().trim().min(1).max(160) })

const customMixList: CacheTag[] = ['mixes', 'library', 'likes', 'album', 'artist', 'track', 'blocked-artists']
const mixPage: CacheTag[] = ['home', 'mixes', 'library', 'likes', 'history', 'album', 'artist', 'track', 'blocked-artists']

export async function radioRoutes(app: FastifyInstance) {
  // Custom mixes collection and preview (static paths registered before `/mixes/:id`).
  app.get('/mixes', async (request, reply) => {
    const userId = requireUser(request).id
    return cachedRead(request, reply, { userId, tags: customMixList }, (): Promise<MixPage> => listCustomMixes(userId))
  })
  app.post('/mixes', async (request, reply): Promise<MixDetail> => {
    const created = await createCustomMix(requireUser(request).id, CreateCustomMixRequest.parse(request.body))
    reply.code(201)
    return created
  })
  app.post('/mixes/preview', async (request): Promise<MixPreview> =>
    previewCustomMix(requireUser(request).id, CustomMixConfig.parse(request.body)))
  app.get('/mixes/discover', async (request, reply) => {
    const userId = requireUser(request).id
    const query = MixDiscoverQuery.parse(request.query)
    return cachedRead(request, reply, { userId, tags: mixPage }, (): Promise<MixDiscoverResponse> => discoverMixes(userId, query))
  })
  app.get('/mixes/preset/:slug', async (request, reply) => {
    const userId = requireUser(request).id
    const { slug } = SlugParams.parse(request.params)
    return cachedRead(request, reply, { userId, tags: mixPage }, (): Promise<MixDetail> => openPresetMix(userId, slug))
  })

  // Similar songs mixes (before `/mixes/:id`). GET: to a client it is a read, made once a day.
  app.get('/mixes/track/:id', async (request, reply) => {
    const userId = requireUser(request).id
    const { id } = IdParams.parse(request.params)
    return cachedRead(request, reply, { userId, tags: mixPage }, (): Promise<MixDetail> => openSimilarMix(userId, 'track', id))
  })
  app.get('/mixes/album/:id', async (request, reply) => {
    const userId = requireUser(request).id
    const { id } = IdParams.parse(request.params)
    return cachedRead(request, reply, { userId, tags: mixPage }, (): Promise<MixDetail> => openSimilarMix(userId, 'album', id))
  })
  app.get('/mixes/artist/:id', async (request, reply) => {
    const userId = requireUser(request).id
    const { id } = IdParams.parse(request.params)
    return cachedRead(request, reply, { userId, tags: mixPage }, (): Promise<MixDetail> => openSimilarMix(userId, 'artist', id))
  })

  // Any mix owned by the user (daily, live Home, Similar songs, or custom).
  app.get('/mixes/:id', async (request, reply) => {
    const userId = requireUser(request).id
    const { id } = IdParams.parse(request.params)
    return cachedRead(request, reply, { userId, tags: mixPage }, (): Promise<MixDetail> => mixDetail(userId, id))
  })
  app.patch('/mixes/:id', async (request): Promise<MixDetail> =>
    updateCustomMix(requireUser(request).id, IdParams.parse(request.params).id, UpdateCustomMixRequest.parse(request.body)))
  app.delete('/mixes/:id', async (request): Promise<Ok> => {
    await deleteCustomMix(requireUser(request).id, IdParams.parse(request.params).id)
    return { ok: true }
  })
  app.post('/mixes/:id/refresh', async (request): Promise<MixDetail> =>
    refreshCustomMix(requireUser(request).id, IdParams.parse(request.params).id))
  app.post('/mixes/:id/snapshot', async (request, reply): Promise<PlaylistSummary> => {
    const playlist = await snapshotMixToPlaylist(
      requireUser(request).id,
      IdParams.parse(request.params).id,
      MixSnapshotRequest.parse(request.body ?? {}).name,
    )
    reply.code(201)
    return playlist
  })
  app.get('/mixes/:id/runs', async (request): Promise<CustomMixRunList> =>
    listCustomMixRuns(requireUser(request).id, IdParams.parse(request.params).id))
  app.post('/mixes/:id/runs/:runId/restore', async (request): Promise<MixDetail> => {
    const { id, runId } = RunParams.parse(request.params)
    return restoreCustomMixRun(requireUser(request).id, id, runId)
  })
}
