import { describe, expect, it } from 'vitest'
import { MIX_TEMPLATES, formatMixSchedule, requestFromTemplate, sourcePercentages } from './mix-config.js'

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
    const discover = MIX_TEMPLATES.find((t) => t.id === 'discover-weekly')!
    const req = requestFromTemplate(discover, 'America/New_York')
    expect(req.name).toBe('Discover Weekly')
    expect(req.schedule.timezone).toBe('America/New_York')
    expect(req.config.sources).toHaveLength(2)
  })
})
