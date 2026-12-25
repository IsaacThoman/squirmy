import type { HomeSection, MostPlayedWindow } from '@squirmy/contracts'
import { MOST_PLAYED_WINDOWS } from '@squirmy/contracts/runtime'

/** Home's first section: the places played lately, to pick up again. */
export const JUMP_BACK_IN = 'jump-back-in'

/**
 * Whether a Home section shows its title. Jump back in leads the page and its covers say what
 * they are, so every app draws it without one. The title still names it to screen readers and
 * as what a song in it plays from.
 */
export function homeSectionTitled(section: Pick<HomeSection, 'id'>): boolean {
  return section.id !== JUMP_BACK_IN
}

const windowSentenceLabels: Record<MostPlayedWindow, string> = {
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  '365d': 'Last 365 days',
  all: 'All time',
}

const windowTitleLabels: Record<MostPlayedWindow, string> = {
  '7d': 'Last 7 Days',
  '30d': 'Last 30 Days',
  '90d': 'Last 90 Days',
  '365d': 'Last 365 Days',
  all: 'All Time',
}

/** Ordered lookback choices for the built-in Most played mix. */
export const mostPlayedWindows: readonly MostPlayedWindow[] = MOST_PLAYED_WINDOWS

/** Human label for a Most played lookback window (`titleCase` for iOS labels and menus). */
export function mostPlayedWindowLabel(window: MostPlayedWindow, { titleCase = false }: { titleCase?: boolean } = {}): string {
  return (titleCase ? windowTitleLabels : windowSentenceLabels)[window]
}

/** Empty-state description when the chosen Most played window has no completed plays. */
export function mostPlayedEmptyDescription(window: MostPlayedWindow): string {
  switch (window) {
    case '7d': return 'You haven’t played any songs in the last 7 days. Try a longer time range.'
    case '30d': return 'You haven’t played any songs in the last 30 days. Try a longer time range.'
    case '90d': return 'You haven’t played any songs in the last 90 days. Try a longer time range.'
    case '365d': return 'You haven’t played any songs in the last 365 days. Try All time.'
    case 'all': return 'Play some music and your most played songs show up here.'
  }
}
