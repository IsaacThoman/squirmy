import { describe, expect, it } from 'vitest'
import {
  MIX_TEMPLATES, activeMixVibes, adjustAdjacentSourceWeights, defaultCustomMixConfig, defaultMixSource, describeMixSources,
  discoveryBalanceOf, formatMixSchedule, isSeedSimpleSources, mixRefreshPhrase, requestFromSeeds, requestFromTemplate,
  seedMixName, selectedEraDecades, sourcePercentages, sourcesForDiscoveryBalance, templateCaption, toggleEraDecade, toggleMixVibe,
} from './mix-config.js'

describe('mix-config', () => {
  it('normalizes source weights to sum to 100', () => {
    expect(sourcePercentages([{ weight: 1 }, { weight: 1 }, { weight: 1 }])).toEqual([34, 33, 33])
    expect(sourcePercentages([{ weight: 70 }, { weight: 30 }])).toEqual([70, 30])
    expect(sourcePercentages([{ weight: 50 }])).toEqual([100])
  })

  it('formats schedules cleanly', () => {
    expect(formatMixSchedule({ cadence: 'manual', daysOfWeek: [1], dayOfMonth: 1, hour: 6, timezone: 'UTC', paused: false })).toBe('Manual refresh')
    expect(formatMixSchedule({ cadence: 'daily', daysOfWeek: [1], dayOfMonth: 1, hour: 6, timezone: 'UTC', paused: false })).toBe('Daily at 6:00 AM')
    expect(formatMixSchedule({ cadence: 'weekly', daysOfWeek: [1, 5], dayOfMonth: 1, hour: 18, timezone: 'UTC', paused: false })).toBe('Every Mon, Fri at 6:00 PM')
    expect(formatMixSchedule({ cadence: 'monthly', daysOfWeek: [1], dayOfMonth: 1, hour: 0, timezone: 'UTC', paused: true })).toBe('Paused · Monthly on the 1st at 12:00 AM')
  })

  it('creates requests from templates with local timezone', () => {
    const discover = MIX_TEMPLATES.find((t) => t.id === 'new-to-you')!
    const req = requestFromTemplate(discover, 'America/New_York')
    expect(req.name).toBe('New to you')
    expect(req.schedule.timezone).toBe('America/New_York')
    expect(req.config.sources).toEqual([{ kind: 'discover', weight: 100, familiarity: 'new' }])
  })
})

describe('describeMixSources and mixRefreshPhrase', () => {
  const template = (id: string) => MIX_TEMPLATES.find(t => t.id === id)!
  it('reads the sources as one sentence, biggest share first', () => {
    expect(describeMixSources(template('new-to-you').config.sources)).toBe('New artists')
    expect(describeMixSources([
      { kind: 'discover', weight: 70, familiarity: 'new' }, { kind: 'library', weight: 30, scope: 'library', focus: 'deepCuts' },
    ])).toBe('Mostly new artists, plus deep cuts')
    expect(describeMixSources(template('new-releases').config.sources)).toBe('New releases')
    expect(describeMixSources([defaultMixSource('trending', 50), defaultMixSource('library', 50)])).toBe('What’s trending and your library')
    expect(describeMixSources(template('daily-library').config.sources)).toBe('Your favorites, deep cuts and old favorites')
  })
  it('says when a mix refreshes in a few words', () => {
    expect(mixRefreshPhrase(template('new-to-you').schedule)).toBe('Refreshes Mondays')
    expect(mixRefreshPhrase({ ...template('new-to-you').schedule, daysOfWeek: [1, 3, 5] })).toBe('Refreshes Mondays, Wednesdays and Fridays')
    expect(mixRefreshPhrase({ ...template('new-to-you').schedule, daysOfWeek: [0, 6] })).toBe('Refreshes Saturdays and Sundays')
    expect(mixRefreshPhrase(template('daily-library').schedule)).toBe('Refreshes daily')
    expect(mixRefreshPhrase({ ...template('new-to-you').schedule, paused: true })).toBe('Refresh paused')
    expect(mixRefreshPhrase(template('blank').schedule)).toBeNull()
  })
})

describe('seed-first studio helpers', () => {
  it('builds natural names and valid seed-first requests', () => {
    const a1 = '00000000-0000-4000-8000-000000000001'
    const a2 = '00000000-0000-4000-8000-000000000002'
    expect(seedMixName([])).toBe('')
    expect(seedMixName(['Beach House'])).toBe('Beach House Mix')
    expect(seedMixName(['Beach House', 'Alvvays'])).toBe('Beach House & Alvvays Mix')
    expect(seedMixName(['Beach House', 'Alvvays', 'Slowdive'])).toBe('Beach House, Alvvays & More')

    const req = requestFromSeeds({ artists: [a1, a2, a1], genres: ['Dream Pop'] }, ['Beach House', 'Alvvays'], 'America/New_York')
    expect(req.name).toBe('Beach House & Alvvays Mix')
    expect(req.schedule.timezone).toBe('America/New_York')
    expect(req.config.sources).toEqual([
      { kind: 'seeds', weight: 60, artists: [a1, a2], albums: [], tracks: [], genres: ['Dream Pop'], mode: 'balanced' },
      { kind: 'discover', weight: 40, familiarity: 'balanced' },
    ])
    expect(isSeedSimpleSources(req.config.sources)).toBe(true)
    expect(discoveryBalanceOf(req.config.sources)).toBe('balanced')
  })

  it('switches discovery balance while preserving picked seeds', () => {
    const a1 = '00000000-0000-4000-8000-000000000001'
    const start = requestFromSeeds({ artists: [a1], genres: ['Shoegaze'] }, ['Slowdive']).config.sources
    const lib = sourcesForDiscoveryBalance(start, 'library')
    expect(discoveryBalanceOf(lib)).toBe('library')
    expect(lib[0]).toMatchObject({ kind: 'seeds', artists: [a1], genres: ['Shoegaze'], mode: 'strict' })
    expect(lib[1]).toMatchObject({ kind: 'library', scope: 'library' })

    const disc = sourcesForDiscoveryBalance(lib, 'discover')
    expect(discoveryBalanceOf(disc)).toBe('discover')
    expect(disc[0]).toMatchObject({ kind: 'seeds', artists: [a1], genres: ['Shoegaze'], mode: 'sonic' })
    expect(disc[1]).toMatchObject({ kind: 'discover', familiarity: 'new' })
  })

  it('adjusts adjacent source weights while keeping sum 100 and enforcing floor', () => {
    expect(adjustAdjacentSourceWeights([{ weight: 60 }, { weight: 40 }], 0, 10)).toEqual([70, 30])
    expect(adjustAdjacentSourceWeights([{ weight: 60 }, { weight: 40 }], 0, 50, 5)).toEqual([95, 5])
    expect(adjustAdjacentSourceWeights([{ weight: 50 }, { weight: 30 }, { weight: 20 }], 1, -10)).toEqual([50, 20, 30])
  })

  it('maps vibe chips bidirectionally and keeps lowEnergy and upbeat mutually exclusive', () => {
    const base = defaultCustomMixConfig()
    expect(activeMixVibes(base)).toEqual({ lowEnergy: false, upbeat: false, deepCuts: false, lossless: false, private: false })

    const calmPatch = toggleMixVibe(base, 'lowEnergy')
    const calm = { ...base, filters: { ...base.filters, ...calmPatch.filters } }
    expect(activeMixVibes(calm).lowEnergy).toBe(true)

    const upbeatPatch = toggleMixVibe(calm, 'upbeat')
    const upbeat = { ...calm, filters: { ...calm.filters, ...upbeatPatch.filters } }
    expect(activeMixVibes(upbeat).lowEnergy).toBe(false)
    expect(activeMixVibes(upbeat).upbeat).toBe(true)

    const privPatch = toggleMixVibe(upbeat, 'private')
    expect(privPatch.excludeFromTaste).toBe(true)
  })

  it('maps decade chips to contiguous year ranges', () => {
    expect(selectedEraDecades({ yearFrom: null, yearTo: null })).toEqual([])
    const nineties = toggleEraDecade({ yearFrom: null, yearTo: null }, '90s')
    expect(nineties).toEqual({ yearFrom: 1990, yearTo: 1999 })
    const spanned = toggleEraDecade(nineties, '10s')
    expect(spanned).toEqual({ yearFrom: 1990, yearTo: 2019 })
    expect(selectedEraDecades(spanned)).toEqual(['90s', '00s', '10s'])
    const cleared = toggleEraDecade(nineties, '90s')
    expect(cleared).toEqual({ yearFrom: null, yearTo: null })
  })

  it('gives every template a short blueprint caption', () => {
    for (const template of MIX_TEMPLATES) {
      expect(templateCaption(template).length).toBeGreaterThan(3)
    }
  })
})
