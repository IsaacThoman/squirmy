import { queuePageItems, type QueuePageInput, type QueuePageItem } from '../../player/queueLayout';
import { autoplayHint } from '../../player/queueList';

export type SongItem = Extract<QueuePageItem, { kind: 'row' }>;

export type QueueBarHeading = { title: string; detail?: string; autoplay?: boolean };
export type QueueBarState = { heading: QueueBarHeading | null; inPast: boolean };
/** A heading's half-open `[start, end)` row range in `items`, precomputed once per queue change. */
export type QueueHeadingRange = { start: number; end: number; heading: QueueBarHeading };

const autoplayBarHeading: QueueBarHeading = { title: 'Autoplay', detail: autoplayHint(true), autoplay: true };
const defaultQueueHeading: QueueBarHeading = { title: 'Queue' };

function headingRangesOf(items: readonly QueuePageItem[]): QueueHeadingRange[] {
  const headings: QueueHeadingRange[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (item.kind === 'row') continue;
    // Any non-row item (next heading, autoplay divider, or empty marker) ends the previous section.
    if (headings.length && headings[headings.length - 1]!.end === items.length) {
      headings[headings.length - 1]!.end = i;
    }
    if (item.kind === 'heading') {
      headings.push({ start: i, end: items.length, heading: { title: item.title, detail: item.detail } });
    } else if (item.kind === 'autoplay') {
      headings.push({ start: i, end: items.length, heading: { title: 'Autoplay', detail: autoplayHint(item.on), autoplay: true } });
    }
  }
  return headings;
}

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
  const headings = headingRangesOf(items);
  return { items, home, pastCount, autoplayOnly, headings };
}

/** Whether two queue bar states render identically (avoids React re-renders on every scroll tick). */
export function sameQueueBarState(a: QueueBarState, b: QueueBarState): boolean {
  return a.inPast === b.inPast
    && a.heading?.title === b.heading?.title
    && a.heading?.detail === b.heading?.detail
    && Boolean(a.heading?.autoplay) === Boolean(b.heading?.autoplay);
}

/** What the bar above the Apple TV queue shows for the current scroll position (in row units). */
export function queueBarState(
  items: readonly QueuePageItem[],
  { home, pastCount, autoplayOnly, headings }: { home: number; pastCount: number; autoplayOnly: boolean; headings?: readonly QueueHeadingRange[] },
  scrollIndex: number,
): QueueBarState {
  const inPast = pastCount > 0 && scrollIndex < home - 0.1;
  if (autoplayOnly && !inPast) {
    return { heading: autoplayBarHeading, inPast: false };
  }
  const ranges = headings ?? headingRangesOf(items);
  let heading: QueueBarHeading | null = null;
  for (let i = 0; i < ranges.length; i++) {
    const range = ranges[i]!;
    if (range.start + 0.9 <= scrollIndex && range.end > scrollIndex) {
      heading = range.heading;
    }
  }
  if (heading) return { heading, inPast };
  return { heading: autoplayOnly ? null : defaultQueueHeading, inPast };
}
