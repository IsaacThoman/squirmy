import { describe, expect, it } from 'vitest'
import { mostPlayedEmptyDescription, mostPlayedWindowLabel, mostPlayedWindows } from './home.js'

describe('mostPlayedWindow helpers', () => {
  it('formats sentence-case and title-case labels for every supported window', () => {
    expect(mostPlayedWindows).toEqual(['7d', '30d', '90d', '365d', 'all'])
    expect(mostPlayedWindows.map(w => mostPlayedWindowLabel(w))).toEqual([
      'Last 7 days', 'Last 30 days', 'Last 90 days', 'Last 365 days', 'All time',
    ])
    expect(mostPlayedWindows.map(w => mostPlayedWindowLabel(w, { titleCase: true }))).toEqual([
      'Last 7 Days', 'Last 30 Days', 'Last 90 Days', 'Last 365 Days', 'All Time',
    ])
  })

  it('provides a tailored empty-state message for each window', () => {
    expect(mostPlayedEmptyDescription('7d')).toContain('last 7 days')
    expect(mostPlayedEmptyDescription('365d')).toContain('last 365 days')
    expect(mostPlayedEmptyDescription('all')).toContain('Play some music')
  })
})
