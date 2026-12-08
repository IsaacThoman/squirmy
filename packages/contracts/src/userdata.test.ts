import { describe, expect, it } from 'vitest'
import { CreateCustomMixRequest, CustomMixConfig, MixFilters, MixSchedule } from './mixes.js'
import { MixDetail, PlaylistDetail } from './userdata.js'

describe('CustomMixConfig', () => {
  it('parses multi-source recipes with defaults', () => {
    const parsed = CustomMixConfig.parse({
      sources: [
        { kind: 'discover', weight: 60, familiarity: 'new' },
        { kind: 'trending', weight: 40, scope: 'global' },
      ],
    })
    expect(parsed.trackCount).toBe(30)
    expect(parsed.order).toBe('flow')
    expect(parsed.maxPerArtist).toBe(2)
    expect(parsed.maxPerAlbum).toBe(1)
    expect(parsed.cooldownRuns).toBe(3)
    expect(parsed.excludeFromTaste).toBe(false)
    expect(parsed.filters.excludeSkipped).toBe(true)
    expect(parsed.filters.availability).toBe('playable')
  })

  it('validates filter range bounds', () => {
    expect(MixFilters.safeParse({ yearFrom: 2020, yearTo: 2010 }).success).toBe(false)
    expect(MixFilters.safeParse({ bpmMin: 140, bpmMax: 100 }).success).toBe(false)
    expect(MixFilters.safeParse({ energyMin: 0.8, energyMax: 0.3 }).success).toBe(false)
    expect(MixFilters.safeParse({ yearFrom: 1990, yearTo: 2000, bpmMin: 90, bpmMax: 130 }).success).toBe(true)
  })

  it('parses CreateCustomMixRequest with default schedule', () => {
    const request = CreateCustomMixRequest.parse({
      name: 'Discover Weekly',
      config: {
        sources: [{ kind: 'discover', weight: 100 }],
      },
    })
    expect(request.schedule).toEqual(MixSchedule.parse({}))
  })

  it('reads regular playlists and custom mixes', () => {
    const playlist = {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Mine',
      description: null,
      ownerId: '00000000-0000-4000-8000-000000000002',
      ownerName: 'mira',
      isPublic: false,
      trackCount: 0,
      durationMs: 0,
      artworks: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
      items: [],
    }
    expect(PlaylistDetail.parse(playlist)).toEqual(playlist)

    const mix = MixDetail.parse({
      id: '00000000-0000-4000-8000-000000000003',
      name: 'Late Night',
      description: 'Ambient & chill',
      artworks: [],
      trackCount: 0,
      durationMs: 0,
      generatedAt: '2026-01-01T00:00:00.000Z',
      seed: null,
      liked: true,
      custom: true,
      tracks: [],
      config: { sources: [{ kind: 'library', weight: 100 }] },
    })
    expect(mix.custom).toBe(true)
    expect(mix.config?.sources).toHaveLength(1)
  })
})
