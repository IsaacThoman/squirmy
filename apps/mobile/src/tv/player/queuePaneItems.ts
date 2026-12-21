import { queuePageItems, type QueuePageInput, type QueuePageItem } from '../../player/queueLayout';

export type SongItem = Extract<QueuePageItem, { kind: 'row' }>;

/** The same sections as the phone, split at the current song so the TV never
 * has to scroll through history to reach the first upcoming song. */
export function queuePaneItems(input: QueuePageInput) {
  const { items, home } = queuePageItems(input);
  const history: QueuePageItem[] = [];
  // Newest first, keeping each section heading above its songs.
  let end = home;
  for (let i = home - 1; i >= 0; i--) {
    const heading = items[i]!;
    if (heading.kind !== 'heading') continue;
    history.push(heading);
    for (let j = end - 1; j > i; j--) history.push(items[j]!);
    end = i;
  }
  const upcoming = items.slice(home).filter(item => {
    if (item.kind === 'empty') return !input.autoplay;
    if (item.kind === 'autoplay') return item.on;
    return true;
  });
  return { history, upcoming };
}
