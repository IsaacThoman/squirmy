import { ArtistRecommendations } from '@squirmy/contracts'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { blockedArtists, homePicks, likes } from '../../database/schema.js'
import { body, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createArtist } from '../../test/factories.js'
import { similarArtists } from '../radio/similar.js'

vi.mock('../radio/similar.js', () => ({ similarArtists: vi.fn() }))

describe('artist recommendations', () => {
  useTestDatabase()
  let app: FastifyInstance
  beforeAll(async () => { app = await buildApp() })
  afterAll(async () => { await app.close() })
  beforeEach(() => { vi.mocked(similarArtists).mockReset().mockResolvedValue([]) })

  const picks = async (user: { headers: Record<string, string> }) =>
    body(await app.inject({ url: '/api/v1/artists/recommended', headers: user.headers }), ArtistRecommendations).artists.map((artist) => artist.name)
  const played = (userId: string, topArtistIds: string[]) => db.insert(homePicks).values({ userId, generatedAt: new Date(), topArtistIds })

  it('lists artists like the ones played most, without those saved, blocked or played', async () => {
    const listener = await signIn({ role: 'member' })
    const [one, two, both, once, saved, blocked] = await Promise.all(['One', 'Two', 'Both', 'Once', 'Saved', 'Blocked'].map((name) => createArtist({ name })))
    await played(listener.id, [one!.id, two!.id])
    await db.insert(likes).values({ userId: listener.id, entityType: 'artist', entityId: saved!.id })
    await db.insert(blockedArtists).values({ userId: listener.id, artistId: blocked!.id })
    const like = (artist: { id: string; name: string }, score: number) => ({ artistId: artist.id, name: artist.name, score })
    vi.mocked(similarArtists).mockImplementation(async (id) => id === one!.id
      ? [like(two!, 1), like(once!, 0.8), like(both!, 0.5), like(saved!, 0.9), like(blocked!, 0.9)]
      : [like(both!, 0.5)])
    expect(await picks(listener)).toEqual(['Both', 'Once'])
  })

  it('still answers when a source of similar artists fails', async () => {
    const listener = await signIn({ role: 'member' })
    const [down, up, found] = await Promise.all(['Down', 'Up', 'Found'].map((name) => createArtist({ name })))
    await played(listener.id, [down!.id, up!.id])
    vi.mocked(similarArtists).mockImplementation(async (id) => {
      if (id === down!.id) throw new Error('unreachable')
      return [{ artistId: found!.id, name: 'Found', score: 1 }]
    })
    expect(await picks(listener)).toEqual(['Found'])
  })

  it('asks no one for a user who has played nothing', async () => {
    expect(await picks(await signIn({ role: 'member' }))).toEqual([])
    expect(similarArtists).not.toHaveBeenCalled()
  })
})
