import { readMigrationFiles } from 'drizzle-orm/migrator'
import { eq, sql } from 'drizzle-orm'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { newId } from '../lib/ids.js'
import { useTestDatabase } from '../test/database.js'
import { db } from './client.js'
import { runMigrations } from './migrate.js'
import { acquisitionJobs, acquisitionProviders } from './schema.js'

describe('migration 0059_acquisition_tier', () => {
  useTestDatabase()

  it('backfills existing Atmos jobs and leaves ordinary jobs in the default tier', async () => {
    const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url))
    const tierMigration = readMigrationFiles({ migrationsFolder })[59]!
    // The test harness already migrated this database. Restore the schema and journal at 0058.
    await db.execute(sql`alter table acquisition_jobs drop column tier`)
    await db.execute(sql`delete from drizzle.__drizzle_migrations where created_at >= ${tierMigration.folderMillis}`)
    const providerId = newId()
    await db.insert(acquisitionProviders).values({ id: providerId, name: 'Provider', baseUrl: 'http://provider.invalid', secretEncrypted: 'test' })
    const atmosphere = newId()
    const ordinary = newId()
    await db.execute(sql`
      insert into acquisition_jobs (id, provider_id, idempotency_key, spatial) values
        (${atmosphere}, ${providerId}, ${`album:${atmosphere}:dolby_atmos`}, 'dolby_atmos'),
        (${ordinary}, ${providerId}, ${`album:${ordinary}`}, null)`)

    await runMigrations()

    const [atmosJob] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.id, atmosphere))
    expect(atmosJob).toMatchObject({ tier: 'dolby_atmos', spatial: 'dolby_atmos', idempotencyKey: `album:${atmosphere}:dolby_atmos` })
    const [ordinaryJob] = await db.select().from(acquisitionJobs).where(eq(acquisitionJobs.id, ordinary))
    expect(ordinaryJob).toMatchObject({ tier: null, spatial: null, idempotencyKey: `album:${ordinary}` })
  })
})
