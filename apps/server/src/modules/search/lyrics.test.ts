import { SearchResponse, type SearchResults } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../app.js'
import { db } from '../../database/client.js'
import { lyrics } from '../../database/schema.js'
import { body, signIn } from '../../test/api.js'
import { useTestDatabase } from '../../test/database.js'
import { createAlbum, createArtist } from '../../test/factories.js'
import { lyricTier, phraseMatch, runQuery, wordWeight, type QueryWord } from './lyrics.js'
import { matchOf } from './rank.js'

/** The query's words at their places, weighed as `weights` says (1 when not named). */
const words = (query: string, weights: Record<string, number> = {}): QueryWord[] =>
  query.split(' ').map((lexeme, index) => ({ lexeme, at: index + 1, weight: weights[lexeme] ?? 1 }))

/** A lyric's tsvector positions, as `to_tsvector('simple', …)` numbers its words. */
function positions(text: string): Record<string, number[]> {
  const found: Record<string, number[]> = {}
  text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).forEach((word, index) => {
    ;(found[word] ??= []).push(index + 1)
  })
  return found
}

const common = { like: 0.2, the: 0.1, that: 0.2, you: 0.1 }

describe('phraseMatch', () => {
  const query = words('like the lantern that you kept', common)

  it('finds a phrase with a contraction in it whole', () => {
    const match = phraseMatch(query, positions('Down by the water, like the lantern that you’ve kept for me'))
    expect(match.strength).toBe(1)
    expect(match.words).toBe(6)
    expect(lyricTier(match)).toBe('strong')
    expect(runQuery(match.run)).toBe("'like' <1> 'the' <1> 'lantern' <1> 'that' <1> 'you' <2> 'kept'")
  })

  it('counts scattered common words for little', () => {
    const match = phraseMatch(query, positions('You say that like it means the world, I kept my word, you kept the lantern lit, that’s just like you'))
    expect(match.strength).toBeLessThan(0.6)
    expect(lyricTier(match)).toBeNull()
  })

  it('allows a word of the query missing from the lyric', () => {
    const match = phraseMatch(query, positions('like the lantern you kept'))
    expect(match.words).toBe(5)
    expect(lyricTier(match)).toBe('strong')
  })

  it('needs most of the query, in its order, for a moderate match', () => {
    const moderate = phraseMatch(words('the lantern that you kept burning low tonight'), positions('the lantern that you kept was all I had'))
    expect(lyricTier(moderate)).toBe('moderate')
    const reversed = phraseMatch(query, positions('kept you that lantern the like'))
    expect(reversed.words).toBe(1)
  })

  it('never lists a run of common words alone', () => {
    const match = phraseMatch(words('like the that you', common), positions('like the that you'))
    expect(match.strength).toBe(1)
    expect(lyricTier(match)).toBeNull()
  })

  it('weighs words by the share of lyrics that contain them', () => {
    expect(wordWeight(0)).toBe(1)
    expect(wordWeight(0.95)).toBe(0.1)
    expect(wordWeight(0.4)).toBeCloseTo(0.6)
  })

  it('ranks a strong lyric match between a title that starts with the query and a weak title match', () => {
    const item = { type: 'track' as const, name: 'Low Tide', artistCredit: 'Someone', artistNames: ['Someone'], albumTitle: null }
    expect(matchOf('like the lantern that you kept', { ...item, lyricMatch: 1 }).total).toBe(0.75)
    expect(matchOf('like the lantern that you kept', item).total).toBe(0.3)
    expect(matchOf('lantern', { ...item, name: 'Lantern', lyricMatch: 1 }).total).toBe(1)
  })
})

describe('lyric search ranking', () => {
  useTestDatabase()
  let app: FastifyInstance
  let user: Awaited<ReturnType<typeof signIn>>
  const ids: Record<string, string> = {}

  // Lines written for these tests. The filler makes "like", "the", "that" and "you" common.
  const filler = [
    'You know that I like the morning', 'Like the river, that is all you are', 'I like that you call the tune',
    'The night is long and you are like the sea', 'That was the year you said it like a song', 'You and the city, like that',
  ]
  const songs: Record<string, string> = {
    'Paper Boats': 'Down by the water where the night birds sing\nLike the lantern that you’ve kept for me\nI will find the way back home',
    'Word Soup': 'You say that like it means the world\nI kept my word, you kept the lantern lit\nThat’s just like you, that’s like me',
  }

  beforeAll(async () => {
    app = await buildApp()
    user = await signIn()
    const artist = await createArtist({ name: 'Quiet Harbour' })
    const titles = [...Object.keys(songs), 'The Lantern That You Kept', ...Array.from({ length: 30 }, (_, index) => `Filler ${index + 1}`)]
    const album = await createAlbum({ title: 'Night Birds', artist, owned: true, tracks: titles.map((title) => ({ title })) })
    album.tracks.forEach((track, index) => { ids[titles[index]!] = track.recordingId })
    await db.insert(lyrics).values(titles.filter((title) => title !== 'The Lantern That You Kept').map((title, index) => ({
      recordingId: ids[title]!, plain: songs[title] ?? filler[index % filler.length]!, source: 'embedded',
    })))
    // Word weights come from the index's statistics, which autovacuum gathers in a real library.
    await db.execute(sql`analyze lyrics`)
  })
  afterAll(async () => { await app.close() })

  const search = async (q: string, options: Record<string, string> = {}) =>
    body(await app.inject({
      url: `/api/v1/search?catalog=false&${new URLSearchParams({ q, scope: 'server', ...options })}`,
      headers: user.headers,
    }), SearchResponse).library
  const rankedTracks = (answer: SearchResults) => answer.ranked.filter(({ type }) => type === 'track').map(({ id }) => answer.tracks.find((track) => track.id === id)!.title)

  it('puts a near-exact phrase ahead of the same words scattered on the Lyrics filter', async () => {
    const answer = await search('like the lantern that you kept', { type: 'lyrics' })
    expect(answer.lyrics?.map(({ track }) => track.title)).toEqual(['Paper Boats', 'Word Soup'])
    expect(answer.lyrics?.[0]?.snippet).toMatch(/Like the lantern that you’ve kept/)
    expect(answer.tracks).toEqual([])
  })

  it('lists a strong lyric match among songs, above weaker title matches, and leaves weak ones out', async () => {
    const answer = await search('like the lantern that you kept for me')
    expect(answer.lyrics).toBeUndefined()
    const order = rankedTracks(answer)
    // The title shares most of the words but not as typed: what the library search finds by similarity.
    expect(order).toEqual(['Paper Boats', 'The Lantern That You Kept'])
    expect(order).not.toContain('Word Soup')
  })

  it('keeps a title that is what was typed ahead of the lyric phrase', async () => {
    const answer = await search('the lantern that you kept')
    const order = rankedTracks(answer)
    expect(order.slice(0, 2)).toEqual(['The Lantern That You Kept', 'Paper Boats'])
    expect(answer.top).toMatchObject({ id: ids['The Lantern That You Kept'] })
  })

  it('lists strong lyric matches on the first page of Songs only', async () => {
    expect((await search('like the lantern that you kept for me', { type: 'track' })).tracks.map(({ title }) => title)).toContain('Paper Boats')
    expect((await search('like the lantern that you kept for me', { type: 'track', offset: '10' })).tracks.map(({ title }) => title)).not.toContain('Paper Boats')
  })

  it('leaves an exact phrase of common words out of regular search', async () => {
    // "I like the" is word for word in a filler line, but its words are in most of the lyrics.
    expect((await search('i like the', { type: 'lyrics' })).lyrics?.length).toBeGreaterThan(0)
    expect((await search('i like the')).tracks.filter(({ title }) => title.startsWith('Filler'))).toEqual([])
  })

  it('keeps a title match first for a word the lyrics share', async () => {
    const answer = await search('lantern')
    expect(rankedTracks(answer)[0]).toBe('The Lantern That You Kept')
    expect(rankedTracks(answer)).not.toContain('Paper Boats')
  })

  it('ranks exact-phrase lyric hits ahead of non-phrase matches and pages across both phases', async () => {
    const artist = await createArtist({ name: 'Breeze Quartet' })
    const album = await createAlbum({
      title: 'Harbor Winds',
      artist,
      owned: true,
      tracks: [
        { title: 'Exact Twice' },
        { title: 'Exact Once' },
        { title: 'Near Phrase' },
        { title: 'Scattered Words' },
      ],
    })
    await db.insert(lyrics).values([
      { recordingId: album.tracks[0]!.recordingId, plain: 'Golden harbor breeze\nSinging in the golden harbor breeze tonight', source: 'embedded' },
      { recordingId: album.tracks[1]!.recordingId, plain: 'We waited for the golden harbor breeze to pass', source: 'embedded' },
      { recordingId: album.tracks[2]!.recordingId, plain: 'Golden quiet harbor breeze over calm seas', source: 'embedded' },
      { recordingId: album.tracks[3]!.recordingId, plain: 'A cool breeze swept across the harbor under golden skies', source: 'embedded' },
    ])
    await db.execute(sql`analyze lyrics`)

    const full = (await search('golden harbor breeze', { type: 'lyrics', limit: '10' })).lyrics ?? []
    expect(full.map(({ track }) => track.title)).toEqual(['Exact Twice', 'Exact Once', 'Near Phrase', 'Scattered Words'])

    // Page 1 satisfied entirely by Phase 1 (exact phrases); page 2 falls through cleanly to Phase 2.
    const page1 = (await search('golden harbor breeze', { type: 'lyrics', limit: '2', offset: '0' })).lyrics ?? []
    const page2 = (await search('golden harbor breeze', { type: 'lyrics', limit: '2', offset: '2' })).lyrics ?? []
    expect(page1.map(({ track }) => track.title)).toEqual(['Exact Twice', 'Exact Once'])
    expect(page2.map(({ track }) => track.title)).toEqual(['Near Phrase', 'Scattered Words'])

    // Single-word query returns every matching lyric without needing a second phase.
    const single = (await search('breeze', { type: 'lyrics', limit: '10' })).lyrics ?? []
    expect(single.map(({ track }) => track.title).sort()).toEqual(['Exact Once', 'Exact Twice', 'Near Phrase', 'Scattered Words'])
  })
})
