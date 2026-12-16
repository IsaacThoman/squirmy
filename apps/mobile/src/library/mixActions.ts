import type { RowAction } from './BrowseControls';

/**
 * What a mix's menu runs. `runs` is there only when the mix has past runs to restore; `edit` and
 * `remove` only where their form and confirmation can be shown (not on the TV).
 */
export type MixMenuRunners = {
  refresh: () => void;
  edit?: () => void;
  snapshot: () => void;
  runs?: () => void;
  remove?: () => void;
};

/**
 * A mix's own entries, after what plays it: a custom mix is made again now, edited, saved as a
 * playlist, put back to a past run, or deleted (last, in red); any other mix is only saved as a
 * playlist. `titleCase`: iOS's page menus are title case, Android's and tiles' sentence case.
 * Offline nothing here can reach the server, so there is nothing to offer. `featured` puts Edit
 * under the page's header on Android too.
 */
export function mixActions(mix: { custom?: boolean }, { offline, titleCase = false, featured = false, snapshot: allowSnapshot = true }: {
  offline: boolean; titleCase?: boolean; featured?: boolean; snapshot?: boolean;
}, run: MixMenuRunners): RowAction[] {
  if (offline) return [];
  const title = (sentence: string, title: string) => (titleCase ? title : sentence);
  const snapshot: RowAction[] = allowSnapshot ? [{ title: title('Save as playlist', 'Save as Playlist'), icon: 'text.badge.plus', onPress: run.snapshot }] : [];
  if (!mix.custom) return snapshot;
  return [
    { title: title('Refresh now', 'Refresh Now'), icon: 'arrow.clockwise', onPress: run.refresh },
    ...run.edit ? [{ title: title('Edit mix', 'Edit Mix'), icon: 'slider.horizontal.3', onPress: run.edit, ...featured && { featured: true } }] : [],
    ...snapshot,
    ...run.runs ? [{ title: title('Past runs', 'Past Runs'), icon: 'clock.arrow.circlepath', onPress: run.runs }] : [],
    ...run.remove ? [{ title: title('Delete mix', 'Delete Mix'), icon: 'trash', destructive: true, onPress: run.remove }] : [],
  ];
}

/** A past run as its row in the list to restore from: when it was made, and its size and first artists. */
export function runChoice(run: { createdAt: string; trackCount: number; description: string }, now = new Date()): { title: string; subtitle: string } {
  const made = new Date(run.createdAt);
  const sameYear = made.getFullYear() === now.getFullYear();
  const title = Number.isNaN(made.getTime()) ? 'Earlier run'
    : made.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...sameYear ? {} : { year: 'numeric' } });
  const songs = `${run.trackCount} ${run.trackCount === 1 ? 'song' : 'songs'}`;
  return { title, subtitle: run.description ? `${songs} · ${run.description}` : songs };
}
