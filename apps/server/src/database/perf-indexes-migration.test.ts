import { readFile } from 'node:fs/promises'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { useTestDatabase } from '../test/database.js'
import { createAlbum } from '../test/factories.js'
import { db } from './client.js'
import { albums } from './schema.js'

describe('migration 0063_perf_indexes', () => {
  useTestDatabase()

  it('can replay while a catalog merge holds likes and then updates collection plays', async () => {
    const file = await readFile(new URL('../../drizzle/0063_perf_indexes.sql', import.meta.url), 'utf8')
    const statements = file.split('--> statement-breakpoint')
    const names = [...file.matchAll(/CREATE INDEX IF NOT EXISTS "([^"]+)"/g)].map((match) => match[1]!)
    const definitions = () => db.execute<{ name: string; definition: string }>(sql`
      select indexname as name, indexdef as definition from pg_indexes
      where schemaname = 'public' and indexname in ${names}
      order by indexname`)
    const before = await definitions()
    expect(before).toHaveLength(15)
    const { albumId } = await createAlbum({ title: 'Existing Album' })
    await db.update(albums).set({ releaseDate: '2026-08-05' }).where(eq(albums.id, albumId))

    const replay = () => db.transaction(async (tx) => {
      for (const statement of statements) await tx.execute(sql.raw(statement))
    })

    let migrating: Promise<void> | undefined
    try {
      await db.transaction(async (tx) => {
        // Both mergeAlbum and mergeArtist write likes before collection_plays.
        await tx.execute(sql`update likes set created_at = created_at where false`)
        migrating = replay()
        void migrating.catch(() => {})
        await vi.waitFor(async () => {
          const [row] = await tx.execute<{ waiting: boolean }>(sql`
            select exists (
              select 1 from pg_locks
              where not granted and relation = 'likes'::regclass and pg_backend_pid() = any(pg_blocking_pids(pid))
            ) as waiting`)
          expect(row?.waiting).toBe(true)
        }, { timeout: 5_000 })
        await tx.execute(sql`update collection_plays set played_at = played_at where false`)
      })
      await migrating
    } finally {
      await migrating?.catch(() => {})
    }
    expect(await definitions()).toEqual(before)

    await replay()
    expect(await definitions()).toEqual(before)
    const [album] = await db.select().from(albums).where(eq(albums.id, albumId))
    expect(album).toMatchObject({ title: 'Existing Album', releaseDate: '2026-08-05' })
  })
})

describe('migration 0070_perf_indexes_3', () => {
  useTestDatabase()

  it('creates lower_text_array and new indexes, drops dead trigram indexes, and replays idempotently', async () => {
    const file = await readFile(new URL('../../drizzle/0070_perf_indexes_3.sql', import.meta.url), 'utf8')
    const statements = file.split('--> statement-breakpoint')
    const created = [...file.matchAll(/CREATE INDEX IF NOT EXISTS "([^"]+)"/g)].map((match) => match[1]!)
    const dropped = [...file.matchAll(/DROP INDEX IF EXISTS "([^"]+)"/g)].map((match) => match[1]!)
    expect(created).toHaveLength(18)
    expect(dropped).toEqual(['albums_title_key_trgm', 'recordings_title_key_trgm'])

    const definitions = (names: string[]) => db.execute<{ name: string; definition: string }>(sql`
      select indexname as name, indexdef as definition from pg_indexes
      where schemaname = 'public' and indexname in ${names}
      order by indexname`)

    const before = await definitions(created)
    expect(before).toHaveLength(created.length)
    expect(before.find((row) => row.name === 'media_files_cached_evict')?.definition).toContain('INCLUDE (size)')
    expect(await definitions(dropped)).toEqual([])

    const [fn] = await db.execute<{
      lowered: string[]
      empty: string[]
      nullResult: string[] | null
      volatile: string
    }>(sql`
      select lower_text_array(array['Rock', 'KrautRock', 'JAZZ']) as lowered,
        lower_text_array('{}'::text[]) as empty,
        lower_text_array(null::text[]) as "nullResult",
        (select provolatile from pg_proc where proname = 'lower_text_array' limit 1) as volatile`)
    expect(fn).toEqual({
      lowered: ['rock', 'krautrock', 'jazz'],
      empty: [],
      nullResult: null,
      volatile: 'i',
    })

    for (let round = 0; round < 2; round++) {
      await db.transaction(async (tx) => {
        for (const statement of statements) await tx.execute(sql.raw(statement))
      })
    }
    expect(await definitions(created)).toEqual(before)
    expect(await definitions(dropped)).toEqual([])
  })
})
