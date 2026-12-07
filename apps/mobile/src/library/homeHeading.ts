import type { HomeSection } from '@squirmy/contracts';

const becausePrefix = 'Because you listened to ';

/**
 * A rail's heading as Android draws it: a heading that names something after a phrase
 * ("Because you listened to Glass Orchard") is two tiers, the phrase as a small label over the
 * name in the section title's size, so it never wraps to two lines at that size. Others are one.
 */
export function homeRailHeading(section: Pick<HomeSection, 'id' | 'title'>): { overline?: string; title: string } {
  if (section.id === 'because-you-listened' && section.title.startsWith(becausePrefix) && section.title.length > becausePrefix.length) {
    return { overline: becausePrefix.trim(), title: section.title.slice(becausePrefix.length) };
  }
  return { title: section.title };
}
