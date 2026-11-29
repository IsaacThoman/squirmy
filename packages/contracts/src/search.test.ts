import { describe, expect, it } from 'vitest'
import { SearchQuery, SearchResults } from './search.js'

const id = '00000000-0000-4000-8000-000000000001'
const empty = { artists: [], albums: [], tracks: [], provider: null, top: null, ranked: [] }

describe('SearchResults.top', () => {
  it('reads a hint with its score, or none', () => {
    expect(SearchResults.parse({ ...empty, top: { type: 'album', id, score: 3 } }).top?.score).toBe(3)
    expect(SearchResults.safeParse({ ...empty, top: { type: 'album', id } }).success).toBe(false)
    expect(SearchResults.parse(empty).top).toBeNull()
  })

  it('takes only the three match scores', () => {
    for (const score of [0, 4, 1.5]) expect(() => SearchResults.parse({ ...empty, top: { type: 'track', id, score } })).toThrow()
  })
})

describe('SearchQuery facets', () => {
  it('parses URL values for the new types and facets', () => {
    expect(SearchQuery.parse({ q: 'moon', type: 'lyrics', quality: 'hi-res', decade: '1990', liked: 'true' }))
      .toMatchObject({ type: 'lyrics', quality: 'hi-res', decade: 1990, liked: true })
    expect(SearchQuery.safeParse({ q: 'moon', type: 'playlist' }).success).toBe(true)
    expect(SearchQuery.safeParse({ q: 'moon', type: 'credits' }).success).toBe(true)
    expect(SearchQuery.safeParse({ q: 'moon', decade: '1995' }).success).toBe(false)
  })
})
