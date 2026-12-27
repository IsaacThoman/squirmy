/**
 * Lyric search: which stored lyrics hold what was typed, and how strongly.
 *
 * The GIN index (`lyrics_search`) finds the lyrics that contain every word of the query.
 * Most lines people type are made of common words ("like the best that you had"), which a
 * great many songs contain somewhere, so the order comes from how the words stand in each
 * lyric: the longest run of the query's words in its order, each next word at most one
 * extra word along ("you've had" for "you had", "the very best" for "the best"), with a
 * word or two of the query allowed missing. Words count by how rare they are among the
 * lyrics (the index's statistics), so a run of "like the that you" says little and "the
 * best that you had" a lot. `strength` is the run's share of the query's whole weight.
 */
import type { LyricSearchResult, SearchFacets } from '@squirmy/contracts'
import { sql } from 'drizzle-orm'
import { db } from '../../database/client.js'
import { recordingHeld } from '../catalog/availability.js'
import { recordingIsMember } from '../catalog/library.js'
import { uuidArray } from '../catalog/sql.js'
import { trackSummaries } from '../catalog/summaries.js'
import { searchFacetConditions } from './facets.js'
import { searchIndexValidity } from './indexes.js'

/** One word of the query: its lexeme, its place in the query, and how much it says. */
export type QueryWord = { lexeme: string; at: number; weight: number }

/** The best run of the query's words found in one lyric. */
export type PhraseMatch = {
  /** 0..1: the run's weight over the whole query's. */
  strength: number
  /** Query words in the run. */
  words: number
  /** Their summed weight: how much the run says, however long the query. */
  weight: number
  /** The run's lexemes and their places in the lyric, first to last. */
  run: { lexeme: string; at: number }[]
}

/**
 * When a lyric match is listed among songs in regular search. Both need a run of at least
 * three words that says something on its own (`weight`: common words count from 0.1, rare
 * ones 1), so a lyric that shares one word, or only common ones, stays in the Lyrics filter.
 *
 * - strong: nearly the whole query as a phrase ("like the best that you had" in "Like the
 *   best that you've had").
 * - moderate: most of it ("the best that you had" of a longer query).
 */
export const lyricTiers = {
  strong: { strength: 0.85, words: 3, weight: 1.5 },
  moderate: { strength: 0.6, words: 3, weight: 1.2 },
} as const

/** Extra lyric words allowed between two neighbouring query words ("you've" is "you" and "ve"). */
const slack = 1
/** Query words a run may skip between two of its words. */
const skippable = 2
/** The least a word weighs, however common: "the", "you". */
const minimumWeight = 0.1
/**
 * How many candidates are scored: enough for the contract's last page (offset 450, limit 50).
 * Exact phrases are picked first, then by cover density, which keeps near phrases among them.
 */
const candidateLimit = 500

/**
 * Whether `query` has enough words for a lyric match to reach a tier. The index's parser
 * also splits words at apostrophes and other punctuation, so this never undercounts.
 */
const mayReachLyricTier = (query: string) => query.split(/[^\p{L}\p{N}]+/u).filter(Boolean).length >= lyricTiers.moderate.words

export function lyricTier(match: Pick<PhraseMatch, 'strength' | 'words' | 'weight'>): 'strong' | 'moderate' | null {
  for (const tier of ['strong', 'moderate'] as const) {
    const { strength, words, weight } = lyricTiers[tier]
    if (match.words >= words && match.weight >= weight && match.strength >= strength) return tier
  }
  return null
}

/** A word's weight from the share of lyrics that contain it (0 for a word too rare to be counted). */
export const wordWeight = (frequency: number) => Math.min(1, Math.max(minimumWeight, 1 - frequency))

/**
 * The heaviest run of `query`'s words, in order, through `positions` (a lyric's places of
 * each lexeme, as its tsvector lists them).
 */
export function phraseMatch(query: readonly QueryWord[], positions: Readonly<Record<string, readonly number[]>>): PhraseMatch {
  const total = query.reduce((sum, word) => sum + word.weight, 0)
  type Link = { weight: number; words: number; lexeme: string; at: number; previous: Link | null }
  // For each query word, the best run ending with it at each place in the lyric.
  const ends: Map<number, Link>[] = query.map(() => new Map())
  let best: Link | null = null
  for (const [j, word] of query.entries()) {
    for (const at of positions[word.lexeme] ?? []) {
      let previous: Link | null = null
      for (let i = j - 1; i >= Math.max(0, j - 1 - skippable); i--) {
        const reach = word.at - query[i]!.at + slack
        for (let distance = 1; distance <= reach; distance++) {
          const link = ends[i]!.get(at - distance)
          if (link && (!previous || link.weight > previous.weight)) previous = link
        }
      }
      const link: Link = { weight: (previous?.weight ?? 0) + word.weight, words: (previous?.words ?? 0) + 1, lexeme: word.lexeme, at, previous }
      const there = ends[j]!.get(at)
      if (!there || link.weight > there.weight) ends[j]!.set(at, link)
      if (!best || link.weight > best.weight) best = link
    }
  }
  const run: PhraseMatch['run'] = []
  for (let link: Link | null = best; link; link = link.previous) run.unshift({ lexeme: link.lexeme, at: link.at })
  return { strength: total > 0 && best ? best.weight / total : 0, words: best?.words ?? 0, weight: best?.weight ?? 0, run }
}

/** A tsquery that finds `run` as it stands in the lyric, so the snippet shows that place. */
export function runQuery(run: PhraseMatch['run']): string | null {
  if (run.length < 2) return null
  const quote = (lexeme: string) => `'${lexeme.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`
  return run.map(({ lexeme, at }, index) => index === 0 ? quote(lexeme) : `<${at - run[index - 1]!.at}> ${quote(lexeme)}`).join(' ')
}

export type LyricMatch = PhraseMatch & { id: string }

type LyricOptions = { limit: number; offset: number; scope: 'library' | 'server'; facets: SearchFacets }

/** The query's words in order, each weighed by how many lyrics contain it. */
async function queryWords(query: string): Promise<QueryWord[]> {
  const rows = await db.execute<{ lexeme: string; positions: number[]; frequency: number | null }>(sql`
    select w.lexeme, w.positions, (
      select e.frequency from pg_stats s,
        unnest(s.most_common_elems::text::text[], s.most_common_elem_freqs) as e(lexeme, frequency)
      where s.schemaname = 'public' and s.tablename = 'lyrics' and s.attname = 'search_vector' and e.lexeme = w.lexeme
      limit 1
    ) as frequency
    from unnest(to_tsvector('simple', ${query})) w`)
  return rows
    .flatMap(({ lexeme, positions, frequency }) => positions.map((at) => ({ lexeme, at, weight: wordWeight(frequency ?? 0) })))
    .sort((a, b) => a.at - b.at)
}

type Candidate = { id: string; density: number; positions: Record<string, number[]> | null }
type CandidateOptions = Pick<LyricOptions, 'scope' | 'facets'> & {
  mode?: 'phrase' | 'terms'
  limit?: number
  excludeIds?: readonly string[]
}

/**
 * The lyrics matching `query` through the GIN index (`lyrics_search`), at most `limit`:
 * - `'phrase'` (default, Phase 1): exact phrases (`phraseto_tsquery`) capped before scoring,
 *   so common multi-word queries do not detoast and rank tens of thousands of scattered matches.
 * - `'terms'` (Phase 2 fallback): lyrics holding every word (`plainto_tsquery`), excluding
 *   Phase 1 ids, ordered by cover density.
 * Each comes with the places of the query's lexemes in it, which `phraseMatch` reads.
 */
export function lyricCandidates(userId: string, query: string, options: CandidateOptions) {
  const { scope, facets, mode = 'phrase', limit = candidateLimit, excludeIds = [] } = options
  const terms = sql`plainto_tsquery('simple', ${query})`
  const eligible = scope === 'server' ? recordingHeld('t.id') : recordingIsMember('t.id', userId)
  if (mode === 'phrase') {
    // Drive from `lyrics` through a lateral PK lookup so a `limit` cannot tempt Postgres into
    // a Merge Join over `lyrics_pkey`, `recordings_pkey` and `media_files_recording`.
    return sql`
      with exact as materialized (
        select t.id, l.search_vector as document
        from lyrics l
        cross join lateral (
          select t.id from recordings t
          where t.id = l.recording_id and t.merged_into_id is null
            and ${eligible}
            and ${searchFacetConditions('track', 't', userId, facets)}
          limit 1
        ) t
        where not l.instrumental and l.search_vector @@ phraseto_tsquery('simple', ${query})
        limit ${limit}
      ),
      query_lexemes as materialized (
        select q.lexeme from unnest(to_tsvector('simple', ${query})) q
      )
      select c.id, ts_rank_cd(c.document, ${terms}) as density,
        (select jsonb_object_agg(u.lexeme, u.positions) from unnest(c.document) u
          where u.lexeme in (select lexeme from query_lexemes)) as positions
      from exact c
      order by density desc, c.id`
  }
  const exclude = excludeIds.length > 0 ? sql`and t.id <> all(${uuidArray(excludeIds)})` : sql``
  return sql`
    with candidates as materialized (
      select t.id, l.search_vector as document
      from lyrics l join recordings t on t.id = l.recording_id
      where not l.instrumental and t.merged_into_id is null
        and l.search_vector @@ ${terms}
        ${exclude}
        and ${eligible}
        and ${searchFacetConditions('track', 't', userId, facets)}
    ),
    top as materialized (
      select c.id, c.document, ts_rank_cd(c.document, ${terms}) as density
      from candidates c
      order by density desc, c.id
      limit ${limit}
    ),
    query_lexemes as materialized (
      select q.lexeme from unnest(to_tsvector('simple', ${query})) q
    )
    select c.id, c.density,
      (select jsonb_object_agg(u.lexeme, u.positions) from unnest(c.document) u
        where u.lexeme in (select lexeme from query_lexemes)) as positions
    from top c
    order by c.density desc, c.id`
}

function scoreCandidates(words: readonly QueryWord[], rows: readonly Candidate[]): LyricMatch[] {
  const scored = rows.map(({ id, density, positions }) => ({ id, density, ...phraseMatch(words, positions ?? {}) }))
  scored.sort((a, b) => b.strength - a.strength || b.weight - a.weight || b.density - a.density || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return scored.map(({ density: _density, ...match }) => match)
}

async function resolveLyricMatches(
  userId: string,
  query: string,
  words: readonly QueryWord[],
  exact: readonly Candidate[],
  options: LyricOptions,
): Promise<LyricMatch[]> {
  const exactMatches = scoreCandidates(words, exact)
  const needed = Math.min(candidateLimit, options.offset + options.limit)
  // Exact phrases strictly outrank non-phrases; a single-word query has identical phrase and
  // term queries, so Phase 1 already returned every candidate up to candidateLimit.
  if (words.length <= 1 || exactMatches.length >= needed || exactMatches.length >= candidateLimit) {
    return exactMatches.slice(options.offset, options.offset + options.limit)
  }
  const fallback = await db.execute<Candidate>(lyricCandidates(userId, query, {
    scope: options.scope,
    facets: options.facets,
    mode: 'terms',
    limit: candidateLimit - exact.length,
    excludeIds: exact.map((row) => row.id),
  }))
  return [...exactMatches, ...scoreCandidates(words, fallback)].slice(options.offset, options.offset + options.limit)
}

/**
 * The lyrics holding every word of `query`, strongest match first (ties by the run's
 * weight, cover density, then id), with the run that matched.
 */
export async function lyricMatches(userId: string, query: string, options: LyricOptions): Promise<LyricMatch[]> {
  if (!(await searchIndexValidity(['lyrics_search'])).get('lyrics_search')) return []
  const [words, exact] = await Promise.all([
    queryWords(query),
    db.execute<Candidate>(lyricCandidates(userId, query, { scope: options.scope, facets: options.facets, mode: 'phrase', limit: candidateLimit })),
  ])
  if (words.length === 0) return []
  return resolveLyricMatches(userId, query, words, exact, options)
}

/**
 * Songs for regular search: the first `limit` lyric matches that reach a tier, with their
 * strengths. A query whose words are all too common to reach one ("like the that you") asks
 * nothing more of the index, which would otherwise read nearly every lyric.
 */
export async function lyricSongs(userId: string, query: string, options: Omit<LyricOptions, 'offset'>): Promise<Map<string, number>> {
  if (!mayReachLyricTier(query) || !(await searchIndexValidity(['lyrics_search'])).get('lyrics_search')) return new Map()
  const words = await queryWords(query)
  if (words.length < lyricTiers.moderate.words || words.reduce((sum, word) => sum + word.weight, 0) < lyricTiers.moderate.weight) return new Map()
  const exact = await db.execute<Candidate>(lyricCandidates(userId, query, { scope: options.scope, facets: options.facets, mode: 'phrase', limit: candidateLimit }))
  const matches = await resolveLyricMatches(userId, query, words, exact, { ...options, offset: 0 })
  return new Map(matches.filter((match) => lyricTier(match)).map(({ id, strength }) => [id, strength]))
}

/** Timestamps some lyrics keep inside their plain text: "[01:49.93]", "<00:12.40>". */
const timestamps = /[[<]\d+:\d+(?:[.:]\d+)?[\]>]/gu

/** The Lyrics filter's page: each song with the lines its match stands in. */
export async function searchLyrics(userId: string, query: string, options: LyricOptions): Promise<LyricSearchResult[]> {
  const matches = await lyricMatches(userId, query, options)
  if (matches.length === 0) return []
  const text = sql`search_lyric_text(l.plain, l.synced)`
  // One query for every snippet, each from the run that matched (else the query's words).
  const pages = sql.join(matches.map(({ id, run }) => sql`(${id}::uuid, ${runQuery(run)}::text)`), sql`, `)
  const [snippets, tracks] = await Promise.all([
    db.execute<{ id: string; snippet: string }>(sql`
      select l.recording_id as id, ts_headline('simple', ${text}, coalesce(m.run::tsquery, plainto_tsquery('simple', ${query})),
        'StartSel="", StopSel="", MaxWords=20, MinWords=8, MaxFragments=1') as snippet
      from (values ${pages}) as m(id, run) join lyrics l on l.recording_id = m.id`),
    trackSummaries(userId, matches.map(({ id }) => ({ id }))),
  ])
  const snippetOf = new Map(snippets.map(({ id, snippet }) => [id, snippet.replace(timestamps, ' ').replace(/\s+/gu, ' ').trim()]))
  const byId = new Map(tracks.map((track) => [track.id, track]))
  return matches.flatMap(({ id }) => {
    const track = byId.get(id)
    return track ? [{ track, snippet: snippetOf.get(id) ?? '' }] : []
  })
}
