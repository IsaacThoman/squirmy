import { acquisitionHoldings, acquisitionProviders, assets, libraryRoots, mediaFiles, plays } from '../database/schema.js'
import { db } from '../database/client.js'
import { newId, newPublicId } from '../lib/ids.js'
import { sealSecret } from '../modules/acquisition/settings.js'

/** Rows the catalog and userdata tests need beyond `factories.ts`. */

export async function createAsset(color = '#112233') {
  const [row] = await db.insert(assets).values({
    id: newPublicId(), kind: 'cover', source: 'test', sha256: newId(), mime: 'image/webp', width: 1, height: 1, bytes: 1,
    color, thumbhash: 'AAAA', storagePath: 'test',
  }).returning()
  return row!
}

/** Records a play that started `minutesAgo` minutes ago. */
export async function createPlay(input: { userId: string; recordingId: string; albumId?: string | null; minutesAgo?: number; completed?: boolean }) {
  const [row] = await db.insert(plays).values({
    id: newId(),
    userId: input.userId,
    recordingId: input.recordingId,
    albumId: input.albumId ?? null,
    startedAt: new Date(Date.now() - (input.minutesAgo ?? 0) * 60_000),
    msPlayed: 60_000,
    completed: input.completed ?? true,
  }).returning()
  return row!
}

/** Links a new present file to a recording, which makes the recording owned. */
export async function createFile(input: { rootId: string; recordingId: string; albumId?: string | null; addedAt?: Date; source?: string; relPath?: string }) {
  const id = newId()
  await db.insert(mediaFiles).values({
    id,
    rootId: input.rootId,
    relPath: input.relPath ?? `extra/${id}.flac`,
    size: 1_000_000,
    mtime: new Date(),
    container: 'flac',
    codec: 'flac',
    lossless: true,
    durationMs: 180_000,
    recordingId: input.recordingId,
    albumId: input.albumId ?? null,
    probeStage: 1,
    addedAt: input.addedAt,
    source: input.source,
  })
  return id
}

/**
 * A provider row whose holdings count as part of the collection, with the stand-in root its
 * holdings hang from, as the holdings sync leaves them. No provider answers at `baseUrl`.
 */
export async function createHoldingProvider(input: Partial<{ name: string; baseUrl: string; secret: string; includeInCollection: boolean; enabled: boolean }> = {}) {
  const id = newId()
  await db.insert(acquisitionProviders).values({
    id, name: input.name ?? 'Archive', baseUrl: input.baseUrl ?? 'http://127.0.0.1:9', secretEncrypted: sealSecret(input.secret ?? 'holding-secret'),
    enabled: input.enabled ?? true, includeInCollection: input.includeInCollection ?? true,
    capabilities: { protocol: 1, name: 'Archive', coverage: 'must_resolve', kinds: ['recording'], formats: [], maxConcurrent: 2, holdings: { revision: '1' } },
  })
  const rootId = newId()
  await db.insert(libraryRoots).values({ id: rootId, name: input.name ?? 'Archive', path: `holding:${id}`, kind: 'provider', mode: 'read_only', enabled: false, watch: false })
  return { id, rootId }
}

/** A holding: a file the provider keeps, linked to a recording, with no file on this server. */
export async function createHolding(input: {
  provider: { id: string; rootId: string }; recordingId?: string | null; albumId?: string | null; relPath?: string
  addedAt?: Date; missingSince?: Date; audioHash?: string; durationMs?: number; itemId?: string
}) {
  const id = newId()
  await db.insert(mediaFiles).values({
    id,
    rootId: input.provider.rootId,
    relPath: input.relPath ?? `held/${id}.flac`,
    size: 1_000_000,
    mtime: new Date(),
    container: 'flac',
    codec: 'flac',
    lossless: true,
    durationMs: input.durationMs ?? 180_000,
    recordingId: input.recordingId ?? null,
    albumId: input.albumId ?? null,
    probeStage: 1,
    addedAt: input.addedAt,
    audioHash: input.audioHash,
    source: `holding:${input.provider.id}`,
    missingSince: input.missingSince ?? new Date(),
  })
  const itemId = input.itemId ?? id
  await db.insert(acquisitionHoldings).values({
    fileId: id, providerId: input.provider.id, itemId, version: '1',
    offer: { offerId: itemId, format: 'flac', lossless: true },
  })
  return id
}
