/**
 * Inbound acquisition provider job lifecycle: accepting peer `POST /acquire` requests,
 * enforcing concurrency, streaming local or passthrough files back to the peer's delivery
 * endpoints with SSRF protection, and cleaning up expired offers and old jobs.
 */
import { openAsBlob } from 'node:fs'
import path from 'node:path'
import {
  Id, ProviderUploadResponse,
  type ProviderAcquireRequest, type ProviderAcquireResponse, type ProviderJobStatus,
} from '@squirmy/contracts'
import { and, eq, gt, inArray, lt, sql } from 'drizzle-orm'
import { getConfig } from '../../config.js'
import { db } from '../../database/client.js'
import { acquisitionProviderJobs, acquisitionProviderOffers, type mediaFiles } from '../../database/schema.js'
import { enqueue } from '../../jobs/index.js'
import { decrypt, encrypt } from '../../lib/crypto.js'
import { AppError, badRequest, notFound } from '../../lib/errors.js'
import { requestOutbound } from '../../lib/http.js'
import { newId } from '../../lib/ids.js'
import { withLibraryFile } from '../streaming/files.js'
import { loadDeliverableFiles } from './server-match.js'
import { acquirePassthroughRecording, type PassthroughOfferPayload } from './server-passthrough.js'
import { getProviderServerSettings } from './server-settings.js'

const deliveryTokenPurpose = 'acquisition-peer-delivery'
const UPLOAD_TIMEOUT_MS = 5 * 60_000
const COMPLETE_TIMEOUT_MS = 30_000
const STALE_JOB_MS = 30 * 60_000
const JOB_RETENTION_MS = 7 * 24 * 60 * 60_000

export type ServeJob = { jobId: string }

let shutdownController = new AbortController()
let passthroughTimeoutOverrideMs: number | null = null

/** Overrides the passthrough wait timeout (milliseconds) in tests. Pass null to restore policy value. */
export function configureProviderServer(options: { passthroughTimeoutMs: number | null }) {
  passthroughTimeoutOverrideMs = options.passthroughTimeoutMs
}

/** Aborts in-flight peer deliveries when the server shuts down. */
export function stopProviderServer() {
  shutdownController.abort()
  shutdownController = new AbortController()
}

function report(error: unknown) {
  if (getConfig().LOG_LEVEL !== 'silent') console.error('[acquisition:provider]', error)
}

/**
 * Validates that `uploadUrl` and `completeUrl` are clean http(s) URLs with no embedded
 * credentials or fragments and share the same origin.
 */
export function validateDeliveryUrls(uploadUrl: string, completeUrl: string): void {
  let upload: URL
  let complete: URL
  try {
    upload = new URL(uploadUrl)
    complete = new URL(completeUrl)
  } catch {
    throw badRequest('Delivery URLs must be valid http or https URLs', 'invalid_delivery_url')
  }
  for (const url of [upload, complete]) {
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
      throw badRequest('Delivery URLs must use http or https without credentials or fragments', 'invalid_delivery_url')
    }
  }
  if (upload.origin !== complete.origin) {
    throw badRequest('Delivery uploadUrl and completeUrl must share the same origin', 'invalid_delivery_url')
  }
}

/** Checks that `offerId` refers to an existing local file or an unexpired stored offer for `peerKeyId`. */
async function offerExists(peerKeyId: string, offerId: string, includeCachedFiles: boolean): Promise<boolean> {
  if (offerId.startsWith('local:file:')) {
    const fileId = offerId.slice('local:file:'.length)
    if (!Id.safeParse(fileId).success) return false
    const files = await loadDeliverableFiles([fileId], includeCachedFiles)
    return files.length === 1
  }
  if (offerId.startsWith('offer:')) {
    const id = offerId.slice('offer:'.length)
    if (!Id.safeParse(id).success) return false
    const [row] = await db.select({ id: acquisitionProviderOffers.id }).from(acquisitionProviderOffers).where(and(
      eq(acquisitionProviderOffers.id, id),
      eq(acquisitionProviderOffers.peerKeyId, peerKeyId),
      gt(acquisitionProviderOffers.expiresAt, new Date()),
    ))
    return row !== undefined
  }
  return false
}

/**
 * Handles `POST /acquisition/provider/acquire`: idempotent on `(peerKeyId, jobId)`, updates
 * delivery credentials on repeated requests, enforces `maxConcurrent`, and enqueues `acquisition.serve`.
 */
export async function acceptPeerAcquire(peerKeyId: string, request: ProviderAcquireRequest): Promise<ProviderAcquireResponse> {
  validateDeliveryUrls(request.delivery.uploadUrl, request.delivery.completeUrl)
  const settings = await getProviderServerSettings()
  const encryptedToken = encrypt(deliveryTokenPurpose, request.delivery.token)

  // Check idempotency first: a repeat of an existing job updates its delivery token without taking a new slot.
  const [existing] = await db.select().from(acquisitionProviderJobs).where(and(
    eq(acquisitionProviderJobs.peerKeyId, peerKeyId),
    eq(acquisitionProviderJobs.downstreamJobId, request.jobId),
  ))
  if (existing) {
    if (existing.status === 'failed' && existing.reason === 'busy') {
      await db.transaction(async (tx) => {
        await tx.update(acquisitionProviderJobs).set({
          status: 'queued',
          error: null,
          reason: null,
          completedAt: null,
          deliveryUploadUrl: request.delivery.uploadUrl,
          deliveryCompleteUrl: request.delivery.completeUrl,
          deliveryTokenEncrypted: encryptedToken,
          updatedAt: new Date(),
        }).where(eq(acquisitionProviderJobs.id, existing.id))
        await enqueue<ServeJob>('acquisition.serve', { jobId: existing.id }, { singletonKey: `${existing.id}:${Date.now()}`, tx })
      })
      return { accepted: true, providerJobId: existing.id }
    }
    await db.update(acquisitionProviderJobs).set({
      deliveryUploadUrl: request.delivery.uploadUrl,
      deliveryCompleteUrl: request.delivery.completeUrl,
      deliveryTokenEncrypted: encryptedToken,
      updatedAt: new Date(),
    }).where(eq(acquisitionProviderJobs.id, existing.id))
    return { accepted: true, providerJobId: existing.id }
  }

  if (!(await offerExists(peerKeyId, request.offerId, settings.includeCachedFiles))) {
    return { accepted: false, error: 'Offer is no longer available' }
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('squirmy:acquisition:server-slot'))`)
    const [active] = await tx.select({ count: sql<number>`count(*)::int` }).from(acquisitionProviderJobs)
      .where(inArray(acquisitionProviderJobs.status, ['queued', 'running']))
    if ((active?.count ?? 0) >= settings.maxConcurrent) {
      return { accepted: false, reason: 'busy', error: 'Provider is busy' }
    }
    const id = newId()
    const [inserted] = await tx.insert(acquisitionProviderJobs).values({
      id,
      peerKeyId,
      downstreamJobId: request.jobId,
      offerId: request.offerId,
      status: 'queued',
      deliveryUploadUrl: request.delivery.uploadUrl,
      deliveryCompleteUrl: request.delivery.completeUrl,
      deliveryTokenEncrypted: encryptedToken,
    }).onConflictDoNothing({ target: [acquisitionProviderJobs.peerKeyId, acquisitionProviderJobs.downstreamJobId] }).returning()
    if (!inserted) {
      const [raced] = await tx.select({ id: acquisitionProviderJobs.id }).from(acquisitionProviderJobs).where(and(
        eq(acquisitionProviderJobs.peerKeyId, peerKeyId),
        eq(acquisitionProviderJobs.downstreamJobId, request.jobId),
      ))
      return { accepted: true, providerJobId: raced?.id ?? id }
    }
    await enqueue<ServeJob>('acquisition.serve', { jobId: id }, { singletonKey: id, tx })
    return { accepted: true, providerJobId: id }
  })
}

/** Reads `GET /acquisition/provider/jobs/:jobId`, scoped to the authenticated peer key. */
export async function getPeerJobStatus(peerKeyId: string, providerJobId: string): Promise<ProviderJobStatus> {
  if (!Id.safeParse(providerJobId).success) throw notFound('No such job', 'job_not_found')
  const [job] = await db.select().from(acquisitionProviderJobs).where(and(
    eq(acquisitionProviderJobs.id, providerJobId),
    eq(acquisitionProviderJobs.peerKeyId, peerKeyId),
  ))
  if (!job) throw notFound('No such job', 'job_not_found')
  return {
    status: job.status,
    error: job.error,
    ...(job.reason ? { reason: job.reason } : {}),
  }
}

/** Builds a clean relative path (`Album/01 Track.flac`) without internal `_Fetched/` or `_Incoming/<id>/` prefixes. */
function deliveryRelativePath(file: Pick<typeof mediaFiles.$inferSelect, 'relPath'>): string {
  let clean = file.relPath.replace(/^\/+/, '')
  if (clean.startsWith('_Fetched/')) clean = clean.slice('_Fetched/'.length)
  else if (clean.startsWith('_Incoming/')) clean = clean.replace(/^_Incoming\/[^/]+\//, '')
  const parts = clean.split('/').filter(Boolean)
  if (parts.length === 0) return path.basename(file.relPath) || 'track'
  return parts.length > 1 ? parts.slice(-2).join('/') : parts[0]!
}

/** Reads the latest delivery URLs and decrypted token (picking up rotations from repeated `/acquire` calls). */
async function latestDelivery(jobId: string): Promise<{ uploadUrl: string; completeUrl: string; token: string } | null> {
  const [row] = await db.select({
    uploadUrl: acquisitionProviderJobs.deliveryUploadUrl,
    completeUrl: acquisitionProviderJobs.deliveryCompleteUrl,
    tokenEncrypted: acquisitionProviderJobs.deliveryTokenEncrypted,
  }).from(acquisitionProviderJobs).where(eq(acquisitionProviderJobs.id, jobId))
  if (!row?.tokenEncrypted) return null
  return {
    uploadUrl: row.uploadUrl,
    completeUrl: row.completeUrl,
    token: decrypt(deliveryTokenPurpose, row.tokenEncrypted),
  }
}

async function postComplete(jobId: string, payload: { status: 'completed' | 'failed'; error?: string; reason?: string }, allowLan: boolean) {
  const delivery = await latestDelivery(jobId)
  if (!delivery) return
  const response = await requestOutbound('peer-delivery', delivery.completeUrl, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${delivery.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(payload),
    timeoutMs: COMPLETE_TIMEOUT_MS,
  }, allowLan)
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`Peer answered HTTP ${response.status} to completion: ${text.slice(0, 200)}`)
  }
}

async function uploadFile(jobId: string, file: typeof mediaFiles.$inferSelect, allowLan: boolean) {
  const delivery = await latestDelivery(jobId)
  if (!delivery) throw new Error('Delivery token is missing')
  const relPath = deliveryRelativePath(file)
  const filename = path.posix.basename(relPath)

  await withLibraryFile(file, async (absolutePath) => {
    const blob = await openAsBlob(absolutePath)
    const form = new FormData()
    form.append('relativePath', relPath)
    form.append('file', blob, filename)
    const response = await requestOutbound('peer-delivery', delivery.uploadUrl, {
      method: 'POST',
      headers: { authorization: `Bearer ${delivery.token}` },
      body: form,
      timeoutMs: UPLOAD_TIMEOUT_MS,
    }, allowLan)
    const text = await response.text().catch(() => '')
    if (!response.ok) {
      throw new Error(`Peer answered HTTP ${response.status} to upload: ${text.slice(0, 200)}`)
    }
    const parsed = ProviderUploadResponse.safeParse(text ? JSON.parse(text) : {})
    if (parsed.success && parsed.data.files.length > 0 && parsed.data.files.every((entry) => entry.status === 'rejected')) {
      const reason = parsed.data.files[0]?.reason ?? 'rejected'
      throw new Error(`Peer rejected the uploaded file (${reason})`)
    }
    return true
  })
}

async function markFinished(jobId: string, status: 'completed' | 'failed', error: string | null = null, reason: string | null = null) {
  await db.update(acquisitionProviderJobs).set({
    status,
    error: error?.slice(0, 1000) ?? null,
    reason,
    deliveryTokenEncrypted: null,
    completedAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(acquisitionProviderJobs.id, jobId))
}

/**
 * `acquisition.serve`: fulfills an inbound peer acquire job by resolving local files or
 * executing a time-bounded passthrough fetch, streaming files to `delivery.uploadUrl`, and
 * posting completion.
 */
export async function runServeJob({ jobId }: ServeJob) {
  const [job] = await db.select().from(acquisitionProviderJobs).where(eq(acquisitionProviderJobs.id, jobId))
  if (!job || job.status === 'completed' || job.status === 'failed') return

  const settings = await getProviderServerSettings()
  await db.update(acquisitionProviderJobs).set({ status: 'running', updatedAt: new Date() })
    .where(and(eq(acquisitionProviderJobs.id, jobId), eq(acquisitionProviderJobs.status, 'queued')))

  let files: (typeof mediaFiles.$inferSelect)[] = []
  let failureReason: string | undefined

  try {
    if (job.offerId.startsWith('local:file:')) {
      const fileId = job.offerId.slice('local:file:'.length)
      files = await loadDeliverableFiles([fileId], settings.includeCachedFiles)
      if (files.length === 0) throw new Error('The offered file is no longer available on this server')
    } else if (job.offerId.startsWith('offer:')) {
      const offerRowId = job.offerId.slice('offer:'.length)
      const [offerRow] = await db.select().from(acquisitionProviderOffers).where(and(
        eq(acquisitionProviderOffers.id, offerRowId),
        eq(acquisitionProviderOffers.peerKeyId, job.peerKeyId),
      ))
      if (!offerRow) throw new Error('The offer has expired or is no longer available')

      if (offerRow.kind === 'local_album') {
        const fileIds = Array.isArray((offerRow.payload as { fileIds?: unknown }).fileIds)
          ? (offerRow.payload as { fileIds: string[] }).fileIds
          : []
        files = await loadDeliverableFiles(fileIds, settings.includeCachedFiles)
        if (files.length !== fileIds.length || files.length === 0) {
          throw new Error('One or more files of the offered album are no longer available')
        }
      } else {
        if (!settings.passthroughEnabled) throw new Error('Passthrough fetching is disabled on this server')
        const payload = offerRow.payload as unknown as PassthroughOfferPayload
        const result = await acquirePassthroughRecording({
          peerKeyId: job.peerKeyId,
          payload,
          timeoutMs: passthroughTimeoutOverrideMs ?? settings.passthroughTimeoutSeconds * 1000,
          signal: shutdownController.signal,
          onUpstreamJob: async (upstreamJobId) => {
            await db.update(acquisitionProviderJobs).set({ upstreamJobId, updatedAt: new Date() })
              .where(eq(acquisitionProviderJobs.id, jobId))
          },
        })
        if (result.status === 'failed') {
          if (result.busy) failureReason = 'busy'
          throw new Error(result.error)
        }
        if (result.status === 'timeout') {
          throw new Error(result.error)
        }
        files = [result.file]
      }
    } else {
      throw new Error('Unknown offer id')
    }

    for (const file of files) {
      shutdownController.signal.throwIfAborted()
      await uploadFile(jobId, file, settings.allowPrivateDelivery)
      await db.update(acquisitionProviderJobs).set({ updatedAt: new Date() }).where(eq(acquisitionProviderJobs.id, jobId))
    }
    await postComplete(jobId, { status: 'completed' }, settings.allowPrivateDelivery)
    await markFinished(jobId, 'completed')
  } catch (error) {
    const message = error instanceof AppError || error instanceof Error ? error.message : String(error)
    await postComplete(jobId, {
      status: 'failed',
      error: message,
      ...(failureReason ? { reason: failureReason } : {}),
    }, settings.allowPrivateDelivery).catch(report)
    await markFinished(jobId, 'failed', message, failureReason ?? null)
  }
}

/** Cleans up expired offers, stale unfinished jobs, and old completed peer jobs. */
export async function sweepProviderServer(now = Date.now()) {
  await db.delete(acquisitionProviderOffers).where(lt(acquisitionProviderOffers.expiresAt, new Date(now)))
  await db.update(acquisitionProviderJobs).set({
    status: 'failed',
    error: 'Peer delivery job timed out on the provider',
    deliveryTokenEncrypted: null,
    completedAt: new Date(now),
    updatedAt: new Date(now),
  }).where(and(
    inArray(acquisitionProviderJobs.status, ['queued', 'running']),
    lt(acquisitionProviderJobs.updatedAt, new Date(now - STALE_JOB_MS)),
  ))
  await db.delete(acquisitionProviderJobs).where(and(
    inArray(acquisitionProviderJobs.status, ['completed', 'failed']),
    lt(acquisitionProviderJobs.completedAt, new Date(now - JOB_RETENTION_MS)),
  ))
}
