import type { HomeSection } from '@squirmy/contracts';

const becausePrefix = 'Because you listened to ';

/**
 * A rail's heading as Android draws it: a heading that names something after a phrase
 * ("Because you listened to Glass Orchard") keeps the phrase as its title, one line in the size
 * every rail's title has, with the name under it as the subtitle, as the queue's sections put
 * their count under the title. It never wraps to two lines at the title's size. Others are one.
 */
export function homeRailHeading(section: Pick<HomeSection, 'id' | 'title'>): { title: string; subtitle?: string } {
  if (section.id === 'because-you-listened' && section.title.startsWith(becausePrefix) && section.title.length > becausePrefix.length) {
    return { title: becausePrefix.trim(), subtitle: section.title.slice(becausePrefix.length) };
  }
  return { title: section.title };
}
