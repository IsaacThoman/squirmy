import { queuePageItems, type QueuePageInput, type QueuePageItem } from '../../player/queueLayout';
import { autoplayHint } from '../../player/queueList';

export type SongItem = Extract<QueuePageItem, { kind: 'row' }>;

export type QueueBarHeading = { title: string; detail?: string; autoplay?: boolean };
export type QueueBarState = { heading: QueueBarHeading | null; inPast: boolean };

/** Keep the newest past song directly above the first upcoming section. */
export function queuePaneItems(input: QueuePageInput) {
  const { items: raw, home: pastCount } = queuePageItems(input);
  const autoplayOnly = !input.queue.manual.length && !input.queue.queue.length && input.autoplay;
  const hasSuggestions = input.autoplay && input.queue.autoplayQueue.length > 0;
  const items = raw.filter(item => {
    if (item.kind === 'empty') return !input.autoplay;
    if (item.kind === 'autoplay') return item.on && !(autoplayOnly && pastCount === 0);
    return true;
  });
  // When Autoplay is promoted into the bar and past songs sit above it, keep the inline Autoplay
  // heading as a divider above `home` and rest on the first suggestion.
  const home = autoplayOnly && pastCount > 0 && hasSuggestions ? pastCount + 1 : pastCount;
  return { items, home, pastCount, autoplayOnly };
}

/** What the bar above the Apple TV queue shows for the current scroll position (in row units). */
export function queueBarState(
  items: readonly QueuePageItem[],
  { home, pastCount, autoplayOnly }: { home: number; pastCount: number; autoplayOnly: boolean },
  scrollIndex: number,
): QueueBarState {
  const inPast = pastCount > 0 && scrollIndex < home - 0.1;
  if (autoplayOnly && !inPast) {
    return { heading: { title: 'Autoplay', detail: autoplayHint(true), autoplay: true }, inPast: false };
  }
  let heading: QueueBarHeading | null = null;
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (item.kind !== 'heading' && item.kind !== 'autoplay') continue;
    let end = items.length;
    for (let j = i + 1; j < items.length; j++) {
      if (items[j]!.kind !== 'row') {
        end = j;
        break;
      }
    }
    if (i + 0.9 <= scrollIndex && end > scrollIndex) {
      heading = item.kind === 'autoplay'
        ? { title: 'Autoplay', detail: autoplayHint(item.on), autoplay: true }
        : { title: item.title, detail: item.detail };
    }
  }
  if (heading) return { heading, inPast };
  return { heading: autoplayOnly ? null : { title: 'Queue' }, inPast };
}
