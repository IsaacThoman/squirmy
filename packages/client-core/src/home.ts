import type { HomeSection } from '@squirmy/contracts'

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
