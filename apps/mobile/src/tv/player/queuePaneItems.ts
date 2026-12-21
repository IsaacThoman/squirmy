import { queuePageItems, type QueuePageInput, type QueuePageItem } from '../../player/queueLayout';

export type SongItem = Extract<QueuePageItem, { kind: 'row' }>;

/** Keep the newest past song directly above the first upcoming section. */
export function queuePaneItems(input: QueuePageInput) {
  const { items, home } = queuePageItems(input);
  return {
    home,
    items: items.filter(item => {
      if (item.kind === 'empty') return !input.autoplay;
      if (item.kind === 'autoplay') return item.on;
      return true;
    }),
  };
}
