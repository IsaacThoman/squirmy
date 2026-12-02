import { readFile } from 'node:fs/promises'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { useTestDatabase } from '../test/database.js'
import { createAlbum } from '../test/factories.js'
import { db } from './client.js'
import { albums, releases } from './schema.js'

/**
 * Migration 0054 on an install with history: the test database is already migrated, so the
 * data fix is replayed from the migration file against rows written the old way.
 */
describe('migration 0054_digital_editions', () => {
  useTestDatabase()

  const replay = async () => {
    const file = await readFile(new URL('../../drizzle/0054_digital_editions.sql', import.meta.url), 'utf8')
    // Twice, since a migration's data fix must be idempotent.
    for (let run = 0; run < 2; run++) for (const statement of file.split('--> statement-breakpoint')) await db.execute(sql.raw(statement))
  }
  const fetchedAt = new Date('2026-11-20T00:00:00Z')
  const album = async (format: string, files: { owned?: boolean; source?: string } = {}) => {
    const created = await createAlbum({ mbid: crypto.randomUUID(), owned: files.owned ?? false, source: files.source, tracks: [{ title: 'Song' }] })
    await db.update(releases).set({ mbid: crypto.randomUUID(), format }).where(eq(releases.id, created.releaseId))
    await db.update(albums).set({ fetchedAt }).where(eq(albums.id, created.albumId))
    return created.albumId
  }
  const fetched = async (id: string) => (await db.select({ fetchedAt: albums.fetchedAt }).from(albums).where(eq(albums.id, id)))[0]!.fetchedAt

  it('has albums on a CD with no files of the collection choose their edition again', async () => {
    const onDemand = await album('CD')
    const fetchedOnly = await album('CD', { owned: true, source: 'provider:test' })
    const digital = await album('Digital Media')
    const collection = await album('CD', { owned: true })

    await replay()

    expect(await fetched(onDemand)).toBeNull()
    expect(await fetched(fetchedOnly)).toBeNull()
    expect(await fetched(digital)).toEqual(fetchedAt)
    expect(await fetched(collection)).toEqual(fetchedAt)
  })
})
