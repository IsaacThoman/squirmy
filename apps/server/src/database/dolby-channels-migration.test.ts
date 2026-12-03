import { readFile } from 'node:fs/promises'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { useTestDatabase } from '../test/database.js'
import { createAlbum } from '../test/factories.js'
import { db } from './client.js'
import { mediaFiles } from './schema.js'

/** Migration 0050, replayed from its file against rows the old probe wrote. */
describe('migration 0050_dolby_channels', () => {
  useTestDatabase()

  const replay = async () => {
    const file = await readFile(new URL('../../drizzle/0050_dolby_channels.sql', import.meta.url), 'utf8')
    // Twice, since a migration's data fix must be idempotent.
    for (let run = 0; run < 2; run++) for (const statement of file.split('--> statement-breakpoint')) await db.execute(sql.raw(statement))
  }
  const file = async (codec: string) => {
    const { tracks: [track] } = await createAlbum({ owned: true, tracks: [{ title: codec }] })
    await db.update(mediaFiles).set({ codec, container: 'mp4', channels: 2, tagVersion: 1, probeStage: 2 }).where(eq(mediaFiles.id, track!.fileId!))
    return track!.fileId!
  }
  const row = async (id: string) => (await db.select().from(mediaFiles).where(eq(mediaFiles.id, id)))[0]!

  it('forgets the channel count of AC-3 and E-AC-3 files and has the next scan read them again', async () => {
    const eac3 = await file('eac3')
    const ac3 = await file('ac-3')
    const aac = await file('aac')
    await replay()
    expect(await row(eac3)).toMatchObject({ channels: null, tagVersion: 0, probeStage: 2 })
    expect(await row(ac3)).toMatchObject({ channels: null, tagVersion: 0 })
    expect(await row(aac)).toMatchObject({ channels: 2, tagVersion: 1 })
  })
})
