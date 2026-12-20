import { access, readFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { ART_SIZES, type ArtSize } from '@squirmy/contracts'
import type { FastifyInstance } from 'fastify'
import sharp from 'sharp'
import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { assets } from '../../database/schema.js'
import { etagMatches } from '../../lib/conditional.js'
import { notFound } from '../../lib/errors.js'
import { readOriginal } from './recover.js'
import { dataPath, writeAtomic } from './store.js'

const Params = z.object({
  assetId: z.uuid(),
  // `300`, `300.webp` or `300.jpg`. The extension lets a CDN in front keep renditions at the edge
  // (Cloudflare caches by file extension); the web app asks with it. `.jpg` is for clients
  // without a WebP decoder (watchOS).
  size: z.string().regex(/^\d+(\.(webp|jpg))?$/).transform((size) => ({
    size: Number.parseInt(size, 10),
    format: (size.endsWith('.jpg') ? 'jpeg' : 'webp') as RenditionFormat,
  })).pipe(z.object({ size: z.union(ART_SIZES.map((size) => z.literal(size))), format: z.enum(['webp', 'jpeg']) })),
})

/** The sizes grids and lists ask for, rendered as soon as an image is stored (`artwork.render`). */
export const PRERENDERED_SIZES: readonly ArtSize[] = [96, 160, 300, 600]

/** Renders in progress, so concurrent requests for one rendition share a single render. */
const rendering = new Map<string, Promise<Buffer>>()
type RenditionFormat = 'webp' | 'jpeg'

// Cap concurrent Sharp pipelines so a cold cover grid cannot starve streaming I/O or spike RAM.
const maxConcurrentRenders = Math.max(2, Math.floor(availableParallelism() / 2))
let activeRenders = 0
const renderQueue: (() => void)[] = []

async function withRenderSlot<T>(work: () => Promise<T>): Promise<T> {
  if (activeRenders >= maxConcurrentRenders) {
    await new Promise<void>((resolve) => renderQueue.push(resolve))
  }
  activeRenders++
  try {
    return await work()
  } finally {
    activeRenders--
    renderQueue.shift()?.()
  }
}

/**
 * A square rendition of an asset, cropped to fill. Rendered on first request and
 * kept under `<data>/art/<assetId>/<size>.<format>`; that folder is safe to delete. A remote
 * image is downloaded first, and a lost original is rebuilt (see `recover.ts`).
 */
export async function rendition(assetId: string, size: ArtSize, format: RenditionFormat = 'webp'): Promise<Buffer> {
  const key = `${assetId}/${size}.${format}`
  const file = dataPath('art', key)
  const cached = await readFile(file).catch(() => null)
  if (cached) return cached
  let pending = rendering.get(key)
  if (!pending) {
    pending = render(assetId, size, file, format).finally(() => rendering.delete(key))
    rendering.set(key, pending)
  }
  return pending
}

export type RenderJob = { assetId: string }

/**
 * `artwork.render`: writes the common renditions of a newly stored image, so the first
 * grid that shows it reads files instead of waiting on a resize per cover. The original is
 * read and decoded once for all missing sizes; sizes already on disk are skipped.
 */
export async function prerender({ assetId }: RenderJob) {
  const [asset] = await db.select({ status: assets.status, storagePath: assets.storagePath }).from(assets).where(eq(assets.id, assetId))
  if (asset?.status !== 'ready' || !asset.storagePath) return
  const missing: { size: ArtSize; file: string }[] = []
  for (const size of [...PRERENDERED_SIZES].sort((a, b) => b - a)) {
    const file = dataPath('art', assetId, `${size}.webp`)
    if (!await access(file).then(() => true, () => false)) missing.push({ size, file })
  }
  if (missing.length === 0) return
  // Only what is on disk: rebuilding a lost original (and marking it missing when that
  // fails) is for a request to decide, not a head start.
  const original = await readFile(dataPath(asset.storagePath)).catch(() => undefined)
  if (!original) return
  if (missing.length === 1) {
    await render(assetId, missing[0]!.size, missing[0]!.file, 'webp', original)
    return
  }
  const [largest, ...smaller] = missing
  // Decode and auto-orient the full-resolution original once to the largest target size,
  // then encode it and downsample the smaller sizes from that raw buffer.
  const outputs = await withRenderSlot(async () => {
    const { data, info } = await sharp(original)
      .autoOrient()
      .toColourspace('srgb')
      .resize(largest!.size, largest!.size, { fit: 'cover' })
      .raw()
      .toBuffer({ resolveWithObject: true })
    const raw = { width: info.width, height: info.height, channels: info.channels } as const
    const encoded: { file: string; bytes: Buffer }[] = []
    encoded.push({ file: largest!.file, bytes: await sharp(data, { raw }).webp({ quality: 82 }).toBuffer() })
    for (const target of smaller) {
      const bytes = await sharp(data, { raw }).resize(target.size, target.size, { fit: 'cover' }).webp({ quality: 82 }).toBuffer()
      encoded.push({ file: target.file, bytes })
    }
    return encoded
  })
  for (const { file, bytes } of outputs) await writeAtomic(file, bytes)
}

async function render(assetId: string, size: ArtSize, file: string, format: RenditionFormat, original?: Buffer) {
  original ??= (await readOriginal(assetId)).bytes
  const output = await withRenderSlot(async () => {
    const resized = sharp(original).autoOrient().resize(size, size, { fit: 'cover' })
    return (format === 'jpeg' ? resized.jpeg({ quality: 85 }) : resized.webp({ quality: 82 })).toBuffer()
  })
  await writeAtomic(file, output)
  return output
}

export async function artworkRoutes(app: FastifyInstance) {
  // Unauthenticated on purpose: ids are unguessable and the bytes never change, so
  // <img> tags, AVPlayer and Subsonic clients can load art without credentials.
  app.get('/art/:assetId/:size', async (request, reply) => {
    const parsed = Params.safeParse(request.params)
    if (!parsed.success) throw notFound('No such artwork')
    const { assetId, size: { size, format } } = parsed.data
    const etag = `"${assetId}-${size}${format === 'jpeg' ? '-jpeg' : ''}"`
    const cacheForever = 'public, max-age=31536000, immutable'
    if (etagMatches(request.headers['if-none-match'], etag)) return reply.code(304).header('cache-control', cacheForever).header('etag', etag).send()
    // Only a rendered image is cacheable; a failed remote fetch may succeed later.
    const image = await rendition(assetId, size, format)
    return reply.header('cache-control', cacheForever).header('etag', etag).type(`image/${format}`).send(image)
  })
}
