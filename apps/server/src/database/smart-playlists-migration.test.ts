import { fileURLToPath } from 'node:url'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { describe, expect, it } from 'vitest'
import { newId } from '../lib/ids.js'
import { useTestDatabase } from '../test/database.js'
import { getSql } from './client.js'
import { runMigrations } from './migrate.js'

describe('migration 0062', () => {
  useTestDatabase()

  it('preserves smart playlist identities, collaborators and rules when upgrading from 0061', async () => {
    const sql = getSql()
    const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url))
    const mixes = readMigrationFiles({ migrationsFolder })[62]!
    await sql`alter table playlists add column rules jsonb`
    await sql`delete from drizzle.__drizzle_migrations where created_at >= ${mixes.folderMillis}`
    const owner = newId()
    const collaborator = newId()
    const smart = newId()
    const plain = newId()
    const rules = { limit: 20, filters: [{ field: 'year', value: 1999 }] }
    await sql`insert into users (id, username, username_key) values (${owner}, 'A', 'a'), (${collaborator}, 'B', 'b')`
    await sql`insert into playlists (id, owner_id, name, rules) values
      (${smart}, ${owner}, 'Smart', ${sql.json(rules)}), (${plain}, ${owner}, 'Plain', null)`
    await sql`insert into playlist_collaborators (playlist_id, user_id, can_edit) values (${smart}, ${collaborator}, false)`

    await runMigrations()
    await runMigrations()

    expect(await sql`select id, name from playlists order by name`).toEqual([{ id: plain, name: 'Plain' }, { id: smart, name: 'Smart' }])
    expect(await sql`select user_id from playlist_collaborators where playlist_id = ${smart}`).toEqual([{ user_id: collaborator }])
    expect(await sql`select playlist_id, rules from legacy_smart_playlist_rules`).toEqual([{ playlist_id: smart, rules }])
  })
})
