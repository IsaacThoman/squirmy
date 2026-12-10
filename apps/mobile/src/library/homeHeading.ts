import type { HomeSection } from '@squirmy/contracts';

/** How servers before "Similar to <artist>" titled the `because-you-listened` rail. */
const olderBecausePrefix = 'Because you listened to ';

/**
 * A rail's heading, one line in the size every rail's title has: "Similar to Glass Orchard"
 * names its artist in the title's own font. An older server's "Because you listened to Glass
 * Orchard" reads the same way here.
 */
export function homeRailHeading(section: Pick<HomeSection, 'id' | 'title'>): { title: string } {
  if (section.id === 'because-you-listened' && section.title.startsWith(olderBecausePrefix) && section.title.length > olderBecausePrefix.length) {
    return { title: `Similar to ${section.title.slice(olderBecausePrefix.length)}` };
  }
  return { title: section.title };
}

/** Home's rail of the server's newest music, which opens the server's music (`LibraryScreen`'s `server`). */
export const recentlyAddedSection = 'recently-added';

/**
 * iOS's name for that rail and the page it opens: short enough for one line of large title
 * ("New on This Server" wrapped), in Apple Music's words for the newest music in a library.
 */
export const serverPageTitle = 'Recently Added';
