/**
 * Routes for serving this Squirmy instance as a protocol v1 acquisition provider
 * (`/acquisition/provider/*`) and the admin management routes (`/admin/acquisition/server*`).
 */
import {
  CreateProviderPeerKeyRequest, Id, ProviderAcquireRequest, ProviderResolveRequest, UpdateProviderServerSettings,
  type Ok, type ProviderAcquireResponse, type ProviderCapabilities, type ProviderJobStatus,
  type ProviderOffer, type ProviderPeerKey, type ProviderPeerKeyList, type ProviderResolveResponse, type ProviderServerSettings,
} from '@squirmy/contracts'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { db } from '../../database/client.js'
import { acquisitionProviderOffers } from '../../database/schema.js'
import { requireAdmin } from '../../lib/auth.js'
import { AppError, badRequest, notFound, unauthorized } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { MAX_HOPS_HEADER, ORIGIN_CHAIN_HEADER } from './client.js'
import { acceptPeerAcquire, getPeerJobStatus } from './server-jobs.js'
import { authenticatePeerKey, createPeerKey, deletePeerKey, listPeerKeys } from './server-keys.js'
import { matchLocalAlbum, matchLocalRecordings } from './server-match.js'
import { resolvePassthroughRecordings } from './server-passthrough.js'
import {
  getInstanceId, getProviderServerSettings, providerServerCapabilities, updateProviderServerSettings,
} from './server-settings.js'

const IdParams = z.object({ id: Id })
const JobIdParams = z.object({ jobId: z.string().min(1).max(200) })

const LOCAL_ALBUM_OFFER_TTL_MS = 24 * 60 * 60_000
const MAX_CHAIN_ENTRIES = 20

type InboundTrace = {
  origins: string[]
  effectiveHops: number
}

/**
 * Parses `X-Squirmy-Origin-Chain` and `X-Squirmy-Max-Hops` from an inbound peer request,
 * refusing self-loops and multi-node cycles before any work starts.
 */
async function parseInboundTrace(request: FastifyRequest, maxHopsSetting: number): Promise<InboundTrace> {
  const selfId = await getInstanceId()
  const rawChain = String(request.headers[ORIGIN_CHAIN_HEADER] ?? '')
  const incoming = rawChain.split(',').map((entry) => entry.trim()).filter(Boolean).slice(0, MAX_CHAIN_ENTRIES)
  if (incoming.includes(selfId)) {
    throw badRequest('This provider points back to this server (loop detected)', 'loop_detected')
  }
  const rawHops = request.headers[MAX_HOPS_HEADER]
  let effectiveHops = maxHopsSetting
  if (typeof rawHops === 'string' && /^\d+$/.test(rawHops.trim())) {
    effectiveHops = Math.min(Number(rawHops.trim()), maxHopsSetting)
  }
  return { origins: [...incoming, selfId], effectiveHops }
}

/** Registers admin configuration routes and protocol v1 peer-provider routes. */
export async function providerServerRoutes(app: FastifyInstance) {
  const providerLimit = app.createRateLimit({
    max: 120,
    timeWindow: 60_000,
    keyGenerator: (request) => `acquisition-provider:${request.ip}`,
  })

  const guardPeer = async (request: FastifyRequest, reply: FastifyReply): Promise<{ peer: { id: string; name: string }; settings: ProviderServerSettings; trace: InboundTrace }> => {
    const limit = await providerLimit(request)
    if (!limit.isAllowed && limit.isExceeded) {
      reply.header('retry-after', limit.ttlInSeconds)
      throw new AppError(429, 'rate_limited', `Too many provider requests. Try again in ${limit.ttlInSeconds} seconds.`)
    }
    const settings = await getProviderServerSettings()
    if (!settings.enabled) throw notFound('Provider server is not enabled', 'not_found')
    const peer = await authenticatePeerKey(request.headers.authorization)
    if (!peer) throw unauthorized('Invalid provider secret', 'invalid_provider_secret')
    const trace = await parseInboundTrace(request, settings.passthroughMaxHops)
    return { peer, settings, trace }
  }

  // -------------------------------------------------------------------------
  // Admin management routes
  // -------------------------------------------------------------------------

  app.get('/admin/acquisition/server', async (request): Promise<ProviderServerSettings> => {
    requireAdmin(request)
    return getProviderServerSettings()
  })

  app.patch('/admin/acquisition/server', async (request): Promise<ProviderServerSettings> => {
    requireAdmin(request)
    return updateProviderServerSettings(UpdateProviderServerSettings.parse(request.body))
  })

  app.get('/admin/acquisition/server/keys', async (request): Promise<ProviderPeerKeyList> => {
    requireAdmin(request)
    return { items: await listPeerKeys(), nextCursor: null }
  })

  app.post('/admin/acquisition/server/keys', async (request, reply): Promise<ProviderPeerKey> => {
    requireAdmin(request)
    reply.code(201)
    return createPeerKey(CreateProviderPeerKeyRequest.parse(request.body))
  })

  app.delete('/admin/acquisition/server/keys/:id', async (request): Promise<Ok> => {
    requireAdmin(request)
    await deletePeerKey(IdParams.parse(request.params).id)
    return { ok: true }
  })

  // -------------------------------------------------------------------------
  // Protocol v1 endpoints for peer Squirmy instances
  // -------------------------------------------------------------------------

  app.get('/acquisition/provider/capabilities', async (request, reply): Promise<ProviderCapabilities> => {
    await guardPeer(request, reply)
    return providerServerCapabilities()
  })

  app.post('/acquisition/provider/resolve', async (request, reply): Promise<ProviderResolveResponse> => {
    const { peer, settings, trace } = await guardPeer(request, reply)
    const body = ProviderResolveRequest.parse(request.body)

    const recordingItems = body.items
      .filter((item): item is Extract<typeof item, { kind: 'recording' }> => item.kind === 'recording')
      .map((item) => ({ ref: item.ref, query: item.recording }))
    const albumItems = body.items
      .filter((item): item is Extract<typeof item, { kind: 'album' }> => item.kind === 'album')

    const localRecordings = await matchLocalRecordings(recordingItems, { includeCachedFiles: settings.includeCachedFiles })
    const albumOffers = new Map<string, ProviderOffer[]>()
    const albumRowsToStore: { id: string; fileIds: string[]; expiresAt: Date }[] = []
    const now = Date.now()

    for (const item of albumItems) {
      const matched = await matchLocalAlbum(item.album, { includeCachedFiles: settings.includeCachedFiles })
      if (matched.length === 0) continue
      const expiresAt = new Date(now + LOCAL_ALBUM_OFFER_TTL_MS)
      const built: ProviderOffer[] = matched.map((entry) => {
        const id = newId()
        albumRowsToStore.push({ id, fileIds: entry.fileIds, expiresAt })
        return { ...entry.offer, offerId: `offer:${id}`, expiresAt: expiresAt.toISOString() }
      })
      albumOffers.set(item.ref, built)
    }

    if (albumRowsToStore.length > 0) {
      await db.insert(acquisitionProviderOffers).values(albumRowsToStore.map((row) => ({
        id: row.id,
        peerKeyId: peer.id,
        kind: 'local_album' as const,
        payload: { fileIds: row.fileIds },
        expiresAt: row.expiresAt,
      })))
    }

    // Passthrough missing recordings when enabled and remaining hop budget allows it.
    let passthroughOffers = new Map<string, ProviderOffer[]>()
    let unanswered = new Set<string>()
    const unmatchedRecordings = recordingItems.filter((item) => !localRecordings.has(item.ref))
    if (settings.passthroughEnabled && trace.effectiveHops > 0 && unmatchedRecordings.length > 0) {
      const passthrough = await resolvePassthroughRecordings(
        unmatchedRecordings,
        peer.id,
        { origins: trace.origins, remainingHops: trace.effectiveHops - 1 },
      )
      if (passthrough.busyRetryAfter !== null && localRecordings.size === 0 && albumOffers.size === 0) {
        reply.header('retry-after', String(passthrough.busyRetryAfter))
        throw new AppError(429, 'provider_busy', 'Upstream provider is busy')
      }
      passthroughOffers = passthrough.offers
      unanswered = passthrough.unanswered
    }

    const items: ProviderResolveResponse['items'] = []
    for (const item of body.items) {
      if (item.kind === 'album') {
        items.push({ ref: item.ref, offers: albumOffers.get(item.ref) ?? [] })
        continue
      }
      const local = localRecordings.get(item.ref)
      if (local) {
        items.push({ ref: item.ref, offers: local })
        continue
      }
      const forwarded = passthroughOffers.get(item.ref)
      if (forwarded) {
        items.push({ ref: item.ref, offers: forwarded })
        continue
      }
      // Per protocol v1, omit items whose upstream resolve timed out or was busy so they are not cached as misses.
      if (unanswered.has(item.ref)) continue
      items.push({ ref: item.ref, offers: [] })
    }

    return { items }
  })

  app.post('/acquisition/provider/acquire', async (request, reply): Promise<ProviderAcquireResponse> => {
    const { peer } = await guardPeer(request, reply)
    const body = ProviderAcquireRequest.parse(request.body)
    return acceptPeerAcquire(peer.id, body)
  })

  app.get('/acquisition/provider/jobs/:jobId', async (request, reply): Promise<ProviderJobStatus> => {
    const { peer } = await guardPeer(request, reply)
    const { jobId } = JobIdParams.parse(request.params)
    return getPeerJobStatus(peer.id, jobId)
  })
}
