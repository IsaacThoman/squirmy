/**
 * Artists the user does not have, like the ones they play (`GET /artists/recommended`), shown
 * on Search before anything is typed. The seeds are the artists they played most this month,
 * already picked once a day for Home (home-picks.ts); who is similar comes from radio's
 * similar-artist data (Deezer and ListenBrainz, whose answers are cached for a day). Nothing
 * else about the artists is fetched until one is opened.
 */
import type { ArtistRecommendations } from '@squirmy/contracts'
import { similarArtists } from '../radio/index.js'
import { homePicksOf } from './home-picks.js'
import { artistSummaries } from './summaries.js'

const SEEDS = 3
const SIMILAR_PER_SEED = 25
const PICKS = 20

export async function artistRecommendations(userId: string): Promise<ArtistRecommendations> {
  const seeds = (await homePicksOf(userId))?.topArtistIds.slice(0, SEEDS) ?? []
  const answers = await Promise.all(seeds.map((id) => similarArtists(id, { limit: SIMILAR_PER_SEED }).catch(() => [])))
  // An artist like several of the seeds comes before one like a single seed.
  const scores = new Map<string, number>()
  for (const one of answers.flat()) scores.set(one.artistId, (scores.get(one.artistId) ?? 0) + one.score)
  const ranked = [...scores].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id]) => id)
  const artists = await artistSummaries(ranked, userId)
  return { artists: artists.filter((artist) => !artist.inLibrary && !artist.blocked && !seeds.includes(artist.id)).slice(0, PICKS) }
}
