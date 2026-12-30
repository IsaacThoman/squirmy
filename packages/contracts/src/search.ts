import { z } from 'zod'
import { AlbumSummary, ArtistSummary, LibraryShow, TrackCredit, TrackSummary } from './catalog.js'
import { Id } from './common.js'
import { MAX_DETAIL_WAIT_MS } from './runtime.js'
import { MixSummary, PlaylistSummary } from './userdata.js'
export { hasSearchFacets, isCatalogSearchKind } from './runtime.js'

/** The kinds of result a search lists. */
export const SearchKind = z.enum(['artist', 'album', 'track'])
export type SearchKind = z.infer<typeof SearchKind>

export const SearchResultKind = z.enum([...SearchKind.options, 'playlist', 'mix', 'lyrics', 'credits'])
export type SearchResultKind = z.infer<typeof SearchResultKind>

export const SearchFacets = z.object({
  /** Match a present source file. Hi-res means lossless with depth above 16 bits or rate above 48 kHz. */
  quality: z.enum(['lossless', 'hi-res']).optional(),
  /** The first year of an album's release decade. */
  decade: z.coerce.number().int().min(1000).max(2990).multipleOf(10).optional(),
  liked: z.stringbool().optional(),
})
export type SearchFacets = z.infer<typeof SearchFacets>

export const SearchQuery = SearchFacets.extend({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(50).default(10),
  /** Only this kind; the other lists come back empty. For a client's filter, which pages one kind. */
  type: SearchResultKind.optional(),
  /** Skips this many results of each kind: the next page of a `type` search. */
  offset: z.coerce.number().int().min(0).max(450).default(0),
  /** Global search includes everything playable from files on the server. */
  scope: z.enum(['library', 'server']).optional(),
  /** With the library scope, search what the Library shows (`LibraryShow`) rather than what the user's setting includes. */
  show: LibraryShow.optional(),
  /** Restrict the library to albums in this genre, their tracks, and their artists. */
  genre: z.string().trim().min(1).optional(),
  /** Set false for a library-only lookup. Genre and facet searches are also library-only. */
  catalog: z.stringbool().optional(),
  /**
   * Hold a pending catalog lookup for up to this many milliseconds instead of returning
   * `catalogStatus: 'pending'` right away, so a follow-up request answers the moment the
   * provider finishes rather than polling.
   */
  wait: z.coerce.number().int().min(0).max(MAX_DETAIL_WAIT_MS).optional(),
})
export type SearchQuery = z.infer<typeof SearchQuery>

/**
 * The single result a client can lead with, one of the items in `artists`, `albums` or
 * `tracks`. Chosen by how exactly its name matches the query (the whole name, or artist
 * and title together, also with edition suffixes such as "(Deluxe Edition)" or a leading
 * article dropped; then the name starting with the query; then a name one typo away),
 * ties broken by the article as typed, popularity, the order of the lists, then artist
 * before album before track.
 */
export const SearchTopResult = z.object({
  type: z.enum(['artist', 'album', 'track']),
  id: Id,
  /**
   * How exactly it matched: 3 the whole name as typed (edition suffixes ignored), 2 the
   * whole name only once a leading article is ignored, 1 a prefix or one typo. A higher
   * score is a match the ranking above puts first. Lets a client pick between the
   * library's and the catalog's top results, which are ranked separately.
   */
  score: z.number().int().min(1).max(3),
})
export type SearchTopResult = z.infer<typeof SearchTopResult>

/**
 * One result's place in the single list a client shows, all kinds mixed. `score` is 0..1:
 * how well the name matches the query (the whole name, its start, a word of it, its
 * artist; for a song, also its lyrics holding the query as a phrase), scaled by how prominent the item is (the provider's fans and play counts, the
 * viewer's library, plays and likes), so a famous artist whose name starts with the query
 * leads an obscure one named exactly that. Scores of the library's and the catalog's
 * answers to the same query are on one scale and may be compared.
 */
export const SearchRanked = z.object({
  type: SearchKind,
  id: Id,
  score: z.number().min(0).max(1),
})
export type SearchRanked = z.infer<typeof SearchRanked>

export const LyricSearchResult = z.object({ track: TrackSummary, snippet: z.string() })
export type LyricSearchResult = z.infer<typeof LyricSearchResult>

export const CreditSearchResult = z.object({ track: TrackSummary, matched: z.array(TrackCredit) })
export type CreditSearchResult = z.infer<typeof CreditSearchResult>

export const SearchResults = z.object({
  artists: z.array(ArtistSummary),
  albums: z.array(AlbumSummary),
  tracks: z.array(TrackSummary),
  playlists: z.array(PlaylistSummary).optional(),
  mixes: z.array(MixSummary).optional(),
  /** Server-computed relevance scores (0..1) for `mixes`, on the same scale as `ranked`. */
  mixRank: z.array(z.object({ id: Id, score: z.number().min(0).max(1) })).optional(),
  lyrics: z.array(LyricSearchResult).optional(),
  credits: z.array(CreditSearchResult).optional(),
  /** Which provider answered a catalog search: deezer, musicbrainz, local-index. */
  provider: z.string().nullable(),
  /**
   * The best match across kinds, or null when no name matches the query at least as a
   * prefix.
   */
  top: SearchTopResult.nullable(),
  /**
   * Every item of the lists, best first across kinds. The catalog's answer also scores the
   * library answer's items for the same query, offset and limit (the provider may know how
   * popular they are), so it can name ids that are only in that answer; a client takes the
   * higher score of an item named twice and skips ids it has no item for.
   */
  ranked: z.array(SearchRanked),
})
export type SearchResults = z.infer<typeof SearchResults>

/** GET /search. Catalog entries already have ids usable by the normal detail routes. */
export const SearchResponse = z.object({
  library: SearchResults,
  catalog: SearchResults.nullable(),
  /** Ask again for this page while pending. A failed catalog still leaves the library usable. */
  catalogStatus: z.enum(['ready', 'pending', 'failed']),
})
export type SearchResponse = z.infer<typeof SearchResponse>
