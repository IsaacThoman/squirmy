import { describe, expect, it } from 'vitest'
import { MIX_TEMPLATES, defaultMixSource, describeMixSources, formatMixSchedule, mixRefreshPhrase, requestFromTemplate, sourcePercentages } from './mix-config.js'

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
    expect(req.config.sources).toHaveLength(2)
  })
})

describe('describeMixSources and mixRefreshPhrase', () => {
  const template = (id: string) => MIX_TEMPLATES.find(t => t.id === id)!
  it('reads the sources as one sentence, biggest share first', () => {
    expect(describeMixSources(template('new-to-you').config.sources)).toBe('Mostly new artists, plus deep cuts')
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
