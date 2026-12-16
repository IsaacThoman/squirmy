import {
  ArtistReleasesQuery, DetailQuery, Id, JamCommandRequest, JamJoinRequest, JamNameRequest, JamSearchQuery, JamSessionQuery, TrackQuery, TrackSummariesRequest,
  type JamCommandResponse, type JamLink, type Ok, type SearchResponse, type TrackSummariesResponse,
} from '@squirmy/contracts'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { renderSVG } from 'uqr'
import { z } from 'zod'
import { getConfig } from '../../config.js'
import { requireUser } from '../../lib/auth.js'
import { AppError, badRequest, conflict } from '../../lib/errors.js'
import { addressKey } from '../../lib/proxy.js'
import { discoverLanIpv4, isLoopbackIp } from '../admin/host.js'
import { limiter } from '../auth/routes.js'
import { albumDetail, artistDetail, artistReleases, trackDetail, trackLyrics } from '../catalog/pages.js'
import { alignedTrackSummaries } from '../catalog/summaries.js'
import { searchMusic } from '../search/routes.js'
import { guestPresentation } from './jam-catalog.js'
import { guestCommand, remotes } from './service.js'

const IdParams = z.object({ id: Id })

/** A phone scanning a desktop's localhost URL would try to connect to itself. */
function linkFor(request: FastifyRequest, token: string): JamLink {
  const config = getConfig()
  const base = URL.parse(config.PUBLIC_URL ?? `${request.protocol}://${request.host}`)
  if (!base || !['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.href.length > 1000) {
    throw badRequest('The server address cannot be used for sharing.')
  }
  if (!config.PUBLIC_URL && isLoopbackIp(request.ip) && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)
    && ['0.0.0.0', '::'].includes(config.HOST)) {
    base.hostname = discoverLanIpv4()[0] ?? base.hostname
  }
  const url = new URL(`/jam/${token}`, base.origin).href
  const svg = renderSVG(url, { ecc: 'M', border: 4, pixelSize: 8, whiteColor: '#fff' })
  return { url, qrCodeDataUrl: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` }
}

function remote(request: FastifyRequest, bucket: 'reads' | 'commands' | 'polls') {
  const guest = remotes.guestFor(request.headers['x-jam-token'])
  if (!guest[bucket].take()) throw new AppError(429, 'rate_limited', 'Please wait a moment and try again.')
  return guest
}

const errors: Record<string, string> = {
  nothing_playable: 'That music isn’t available.',
  queue_full: 'The queue is full.',
  device_unavailable: 'Ask the host to open Squirmy on a playback device.',
  output_changed: 'The song or playback device changed. Try again.',
  entry_unavailable: 'That song is no longer in the queue.',
  nothing_to_undo: 'That edit can no longer be undone.',
}

export async function jamRoutes(app: FastifyInstance) {
  app.get('/me/jam/link', async (request, reply) => {
    reply.header('cache-control', 'private, no-store')
    return linkFor(request, remotes.tokenForHost(requireUser(request).id))
  })

  await app.register(async guestApi => {
    const address = (request: FastifyRequest) => addressKey(request.ip)
    const joinLimit = limiter(guestApi, 'jam-join', 120, address)
    // Leave room for many phones behind a single LAN or relay address.
    const publicLimit = limiter(guestApi, 'jam-remote', 6000, address)
    guestApi.addHook('onRequest', async (_request, reply) => { reply.header('cache-control', 'private, no-store') })
    guestApi.addHook('onRequest', publicLimit)
    guestApi.post('/join', { preHandler: joinLimit }, async request => remotes.join(JamJoinRequest.parse(request.body)))
    guestApi.get('/session', async (request, reply) => {
      const guest = remote(request, 'polls')
      const query = JamSessionQuery.parse(request.query)
      const controller = new AbortController()
      const close = () => controller.abort()
      reply.raw.once('close', close)
      try {
        return await remotes.poll(guest, query, controller.signal)
      } finally {
        reply.raw.off('close', close)
      }
    })
    guestApi.post('/command', async (request): Promise<JamCommandResponse> => {
      const result = await guestCommand(remote(request, 'commands'), JamCommandRequest.parse(request.body))
      if (!result.ok) throw conflict(errors[result.error] ?? 'That command could not be applied.', result.error)
      return result
    })
    guestApi.post('/name', async (request): Promise<Ok> => {
      await remotes.rename(remote(request, 'commands'), JamNameRequest.parse(request.body).name)
      return { ok: true }
    })
    guestApi.post('/leave', async (request): Promise<Ok> => {
      await remotes.leave(remote(request, 'commands'))
      return { ok: true }
    })
    await guestCatalog(guestApi)
  }, { prefix: '/jam' })
}

async function guestCatalog(app: FastifyInstance) {
  // Metadata and search may wait on a provider. Recheck access when the result is
  // ready without ever holding up a playback command or a host ending the session.
  async function browse<T>(request: FastifyRequest, read: (viewerId: string, show: Awaited<ReturnType<typeof guestPresentation>>) => Promise<T>) {
    const guest = remote(request, 'reads')
    const show = await guestPresentation(guest.record.userId)
    guest.check()
    const result = await read(guest.id, show)
    guest.check()
    return result
  }

  app.get('/search', async (request): Promise<SearchResponse> => browse(request, async (viewer, show) => {
    const query = JamSearchQuery.parse(request.query)
    const found = await searchMusic(viewer, { ...query, scope: 'server' }, request.log, show.allowsExplicit)
    const [library, catalog] = await Promise.all([show.results(found.library), found.catalog && show.results(found.catalog)])
    return { library, catalog, catalogStatus: found.catalogStatus }
  }))

  app.get('/albums/:id', async request => browse(request, async (viewer, show) => {
    const page = await albumDetail(viewer, IdParams.parse(request.params).id, {
      waitMs: DetailQuery.parse(request.query).wait, playbackUserId: show.playbackUserId,
    })
    return show.albumPage(page)
  }))
  app.get('/artists/:id', async request => browse(request, async (viewer, show) => {
    const page = await artistDetail(viewer, IdParams.parse(request.params).id, { waitMs: DetailQuery.parse(request.query).wait })
    return show.artistPage(page)
  }))
  app.get('/artists/:id/releases', async request => browse(request, async (_viewer, show) => {
    const page = await artistReleases(IdParams.parse(request.params).id, ArtistReleasesQuery.parse(request.query))
    return { ...page, items: page.items.map(show.album) }
  }))
  app.get('/tracks/:id', async request => browse(request, async (viewer, show) => {
    const track = await trackDetail(viewer, IdParams.parse(request.params).id, TrackQuery.parse(request.query).albumId)
    return (await show.tracks([track]))(track)
  }))
  app.get('/tracks/:id/lyrics', async request => browse(request, async () =>
    trackLyrics(IdParams.parse(request.params).id, { waitMs: DetailQuery.parse(request.query).wait })))
  app.post('/tracks/summaries', async (request): Promise<TrackSummariesResponse> => browse(request, async (viewer, show) => {
    const { tracks } = TrackSummariesRequest.parse(request.body)
    const summaries = await alignedTrackSummaries(viewer, tracks)
    const found = summaries.flatMap((summary, i) => summary ? [{ summary, requested: tracks[i]!.id }] : [])
    const items = found.map(one => one.summary)
    return { tracks: items.map(await show.tracks(items)), requestedIds: found.map(one => one.requested) }
  }))
}
