import { ActivityResponse, UserSettings } from '@squirmy/contracts'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { recordings, users } from '../../database/schema.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createUser } from '../../test/factories.js'
import { createSession } from '../auth/service.js'
import { joinDevice, leaveDevice } from './presence.js'
import { loadRecord, unloadAll } from './store.js'

describe('listening activity', () => {
  useTestDatabase()

  const device = { id: 'activity-test-device', kind: 'web', name: 'Private device' } as const
  const connected: string[] = []
  afterEach(async () => {
    for (const userId of connected.splice(0)) leaveDevice(userId, userId, device.id)
    await unloadAll(async () => {})
  })

  it('shows only other opted-in accounts while their device is playing, subject to the viewer’s explicit setting', async () => {
    const viewer = await createUser({ settings: { shareActivity: true } })
    const listener = await createUser({ settings: { shareActivity: true } })
    const declined = await createUser()
    const legacy = await createUser({ settings: { shareNowPlaying: true } })
    const disabled = await createUser({ settings: { shareActivity: true } })
    const paused = await createUser({ settings: { shareActivity: true } })
    const absent = await createUser({ settings: { shareActivity: true } })
    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, disabled.id))
    await db.update(users).set({ displayName: 'Rae' }).where(eq(users.id, listener.id))
    const album = await createAlbum({ title: 'Blue Hour', tracks: [{ title: 'Night Swimming', explicit: false }] })
    const trackId = album.tracks[0]!.recordingId
    const anchorAt = Date.now()
    const entry = { id: 'private-entry', trackId, albumId: album.albumId, durationMs: 180_000, state: 'ready' as const }
    for (const user of [viewer, listener, declined, legacy, disabled, paused, absent]) {
      const record = await loadRecord(user.id, async () => {})
      record.session = {
        ...record.session,
        current: entry, playing: user !== paused, activeDeviceId: device.id, anchorAt,
        context: { type: 'playlist', title: 'Private playlist', id: 'private-playlist' },
      }
      if (user === absent) continue
      joinDevice(user.id, user.id, device, true, anchorAt)
      connected.push(user.id)
    }

    const token = (await createSession(db, { userId: viewer.id, clientKind: 'test' })).token
    const app = await buildApp()
    try {
      const url = '/api/v1/me/activity'
      const headers = { authorization: `Bearer ${token}` }
      const get = () => app.inject({ url, headers })
      const activity = async () => {
        const result = await get()
        expect(result.statusCode).toBe(200)
        expect(result.headers['cache-control']).toContain('no-store')
        const payload: unknown = result.json()
        const parsed = ActivityResponse.parse(payload)
        expect(payload).toEqual(parsed)
        return parsed.items
      }
      expect(UserSettings.parse({}).shareActivity).toBe(false)
      expect((await app.inject({ url })).statusCode).toBe(401)
      expect(await activity()).toEqual([{
        username: listener.username, displayName: 'Rae',
        track: { id: trackId, title: 'Night Swimming', artistCredit: album.artist.name, explicit: false },
        albumTitle: 'Blue Hour', updatedAt: new Date(anchorAt).toISOString(),
      }])

      await db.update(recordings).set({ explicit: true }).where(eq(recordings.id, trackId))
      expect(await activity()).toHaveLength(1)
      await db.update(users).set({ explicitRestricted: true }).where(eq(users.id, viewer.id))
      expect(await activity()).toEqual([])
      await db.update(users).set({ explicitRestricted: false, settings: { allowExplicit: false } }).where(eq(users.id, viewer.id))
      expect(await activity()).toEqual([])
      await db.update(users).set({ settings: {} }).where(eq(users.id, viewer.id))
      expect(await activity()).toHaveLength(1)

      const listenerToken = (await createSession(db, { userId: listener.id, clientKind: 'test' })).token
      const optedOut = await app.inject({
        method: 'PATCH', url: '/api/v1/me/settings', headers: { authorization: `Bearer ${listenerToken}` },
        payload: { shareActivity: false },
      })
      expect(optedOut.statusCode).toBe(200)
      expect(UserSettings.parse(optedOut.json()).shareActivity).toBe(false)
      expect(await activity()).toEqual([])
    } finally {
      await app.close()
    }
  })
})
