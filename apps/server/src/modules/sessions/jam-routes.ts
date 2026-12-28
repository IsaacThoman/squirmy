import { fileSection, signalSections } from '@squirmy/client-core'
import {
  ArtistReleasesQuery, DetailQuery, Id, JamCommandRequest, JamJoinRequest, JamNameRequest, JamSearchQuery, JamSessionQuery, TrackQuery, TrackSummariesRequest,
  parseUserSettings,
  type JamCommandResponse, type JamLink, type JamTrackDetails, type Ok, type SearchResponse, type TrackSummariesResponse,
} from '@squirmy/contracts'
import { and, eq, isNull } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { renderSVG } from 'uqr'
import { z } from 'zod'
import { getConfig, isPublicHostname } from '../../config.js'
import { db } from '../../database/client.js'
import { mediaFiles, users } from '../../database/schema.js'
import { requireUser } from '../../lib/auth.js'
import { badRequest, conflict, notFound } from '../../lib/errors.js'
import { addressKey } from '../../lib/proxy.js'
import { discoverLanIpv4, isLoopbackIp } from '../admin/host.js'
import { limiter } from '../auth/routes.js'
import { albumDetail, artistDetail, artistReleases, trackDetail, trackLyrics } from '../catalog/pages.js'
import { alignedTrackSummaries } from '../catalog/summaries.js'
import { searchMusic } from '../search/routes.js'
import { openVisualizerEnvelope } from '../sonic/index.js'
import { codecFamily } from '../streaming/profiles.js'
import { selectFile } from '../streaming/select.js'
import { browse, remote } from './jam-access.js'
import { jamLibrary } from './jam-library.js'
import { guestVisualizer, guestVisualizerSync } from './visualizer.js'
import { guestCommand, remotes } from './service.js'

const IdParams = z.object({ id: Id })

/** Resolve an unloaded speaker's current recording using the host's selection. */
async function currentFile(userId: string, current: { trackId: string; albumId: string | null }) {
  const [host] = await db.select({ settings: users.settings }).from(users).where(eq(users.id, userId))
  const selection = await selectFile(current.trackId, {
    albumId: current.albumId ?? undefined, quality: 'original', userId, userSettings: parseUserSettings(host?.settings),
  })
  return selection?.file ?? null
}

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
  const bridge = config.SQUIRMY_IOS_APP_CLIP_BRIDGE_URL
  const canBridge = Boolean(
    bridge && !config.SQUIRMY_IOS_APP_CLIP_PARENT_ID
    && base.protocol === 'https:' && isPublicHostname(base.hostname)
    && base.origin !== bridge,
  )
  const authority = base.port && base.port !== '443'
    ? `${base.hostname.toLowerCase()}:${base.port}`
    : base.hostname.toLowerCase()
  const url = canBridge
    ? new URL(`/s/${authority}/${token}`, bridge).href
    : new URL(`/jam/${token}`, base.origin).href
  const svg = renderSVG(url, { ecc: 'M', border: 4, pixelSize: 8, whiteColor: '#fff' })
  return { url, qrCodeDataUrl: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` }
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
    guestApi.get('/visualizer', { compress: false }, (request, reply) => {
      const stream = guestVisualizer(remote(request, 'reads'))
      reply.raw.once('close', () => stream.destroy())
      return reply.type('application/octet-stream').header('X-Accel-Buffering', 'no').send(stream)
    })
    guestApi.get('/visualizer/sync', { compress: false }, (request, reply) => {
      const stream = guestVisualizerSync(remote(request, 'reads'))
      reply.raw.once('close', () => stream.destroy())
      return reply.type('application/x-ndjson').header('X-Accel-Buffering', 'no').send(stream)
    })
    guestApi.get('/visualizer/envelope', async (request, reply) => {
      const guest = remote(request, 'reads')
      const { session, signal, userId } = guest.record
      const current = session.current
      if (!current || current.state !== 'ready' || current.blocked) return reply.code(204).send()
      let file = null
      const playingFileId = signal && signal.deviceId === session.activeDeviceId && signal.entryId === current.id ? signal.fileId : undefined
      if (playingFileId) {
        const [direct] = await db.select().from(mediaFiles)
          .where(and(eq(mediaFiles.id, playingFileId), eq(mediaFiles.recordingId, current.trackId), isNull(mediaFiles.missingSince)))
        file = direct ?? null
      }
      if (!file) file = await currentFile(userId, current)
      guest.check()
      if (!file) throw notFound('No visualizer data available for this track', 'not_available')
      const result = await openVisualizerEnvelope(file)
      try {
        guest.check()
      } catch (error) {
        result.body.destroy()
        throw error
      }
      reply.type('application/octet-stream').header('x-content-type-options', 'nosniff')
      if (result.kind === 'stream') reply.header('x-accel-buffering', 'no')
      return reply.send(result.body)
    })
    guestApi.get('/session', async (request, reply) => {
      const guest = remote(request, 'polls')
      const query = JamSessionQuery.parse(request.query)
      const controller = new AbortController()
      const close = () => controller.abort()
      reply.raw.once('close', close)
      try {
        const snap = await remotes.poll(guest, query, controller.signal)
        if (request.headers['x-no-compression'] === undefined) {
          const encoded = await remotes.encodeSnapshot(guest, snap, request.headers['accept-encoding'])
          if (encoded) {
            reply.type('application/json; charset=utf-8')
            if (encoded.encoding) {
              reply.header('content-encoding', encoded.encoding).header('vary', 'accept-encoding')
            }
            return reply.send(encoded.body)
          }
        }
        return snap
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
    await guestApi.register(jamLibrary, { prefix: '/library' })
  }, { prefix: '/jam' })
}

async function guestCatalog(app: FastifyInstance) {
  app.get('/search', async (request, reply): Promise<SearchResponse> => {
    const controller = new AbortController()
    const onClose = () => {
      if (!reply.raw.writableEnded) controller.abort()
    }
    reply.raw.once('close', onClose)
    try {
      return await browse(request, async (_hostId, show, guest) => {
        const query = JamSearchQuery.parse(request.query)
        const found = await searchMusic(guest.id, { ...query, scope: 'server' }, request.log, show.allowsExplicit, controller.signal)
        const [library, catalog] = await Promise.all([show.results(found.library), found.catalog && show.results(found.catalog)])
        return { library, catalog, catalogStatus: found.catalogStatus }
      })
    } finally {
      reply.raw.off('close', onClose)
    }
  })

  app.get('/albums/:id', async request => browse(request, async (hostId, show) => {
    const page = await albumDetail(hostId, IdParams.parse(request.params).id, {
      waitMs: DetailQuery.parse(request.query).wait,
    })
    return show.albumPage(page)
  }))
  app.get('/artists/:id', async request => browse(request, async (hostId, show) => {
    const page = await artistDetail(hostId, IdParams.parse(request.params).id, { waitMs: DetailQuery.parse(request.query).wait })
    return show.artistPage(page)
  }))
  app.get('/artists/:id/releases', async request => browse(request, async (_hostId, show) => {
    const page = await artistReleases(IdParams.parse(request.params).id, ArtistReleasesQuery.parse(request.query))
    return { ...page, items: page.items.map((await show.cards(page.items)).album) }
  }))
  app.get('/tracks/:id', (request): Promise<JamTrackDetails> => browse(request, async (hostId, show, guest) => {
    const track = await trackDetail(hostId, IdParams.parse(request.params).id, TrackQuery.parse(request.query).albumId)
    const presented = (await show.tracks([track]))(track)
    const { session: { current, activeDeviceId }, signal } = guest.record
    // Only the active speaker can describe the current file. Keep paths, ids,
    // file size, local copies and device preferences out of the guest response.
    if (current?.trackId !== track.id || current.state !== 'ready' || current.blocked || presented.availability === 'none') return presented
    if (signal?.entryId === current.id && signal.deviceId === activeDeviceId && signal.trackId === track.id) {
      const file = fileSection({ ...signal.source, bytes: null })
      const playback = signalSections(signal).find(section => section.title === 'Playback')
      const rows = playback?.rows.filter(row => row.label === 'Stream' || row.label === 'Sample rate') ?? []
      return { ...presented, audioSections: rows.length ? [file, { title: 'Playback', rows }] : [file] }
    }
    const file = await currentFile(hostId, current)
    if (!file || guest.record.session.current?.id !== current.id) return presented
    const { lossless, bitrate, sampleRate, bitDepth, channels } = file
    const format = fileSection({ codec: codecFamily(file), lossless, bitrate, sampleRate, bitDepth, channels, bytes: null, versionId: null })
    return { ...presented, audioSections: [format] }
  }))
  app.get('/tracks/:id/lyrics', async request => browse(request, async () =>
    trackLyrics(IdParams.parse(request.params).id, { waitMs: DetailQuery.parse(request.query).wait })))
  app.post('/tracks/summaries', async (request): Promise<TrackSummariesResponse> => browse(request, async (hostId, show) => {
    const { tracks } = TrackSummariesRequest.parse(request.body)
    const summaries = await alignedTrackSummaries(hostId, tracks)
    const found = summaries.flatMap((summary, i) => summary ? [{ summary, requested: tracks[i]!.id }] : [])
    const items = found.map(one => one.summary)
    return { tracks: items.map(await show.tracks(items)), requestedIds: found.map(one => one.requested) }
  }))
}
