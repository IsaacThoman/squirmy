import { useSyncExternalStore } from 'react';
import { accountItem } from '../data/accountStorage';

/**
 * How the iOS queue's pinned headings meet the rows going under them. `clip`: rows are cut off
 * at the heading's bottom edge, as the queue has always done. `soft`: rows scroll on under the
 * heading, under iOS 26's soft scroll edge. A trial: Settings offers both until one is chosen.
 */
export type QueueHeaderMode = 'clip' | 'soft';

export const queueHeaderOptions: readonly { value: QueueHeaderMode; label: string }[] = [
  { value: 'clip', label: 'Hard Edge' },
  { value: 'soft', label: 'Soft Edge' },
];

export const queueHeaderNote = 'How the queue’s headings meet the songs scrolling under them. A trial setting, for choosing one.';

/** Kept on this device only. */
const item = accountItem<QueueHeaderMode>('queueHeaders', 'device');
const listeners = new Set<() => void>();
let mode: QueueHeaderMode | null = null;

function current(): QueueHeaderMode {
  mode ??= item.read() === 'soft' ? 'soft' : 'clip';
  return mode;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The queue's heading edge, following changes made in Settings. */
export function useQueueHeaderMode(): QueueHeaderMode {
  return useSyncExternalStore(subscribe, current);
}

export function setQueueHeaderMode(next: QueueHeaderMode): void {
  mode = next;
  item.write(next);
  for (const listener of listeners) listener();
}
