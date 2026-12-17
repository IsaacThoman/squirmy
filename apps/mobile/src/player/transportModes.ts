import { useSyncExternalStore } from 'react';
import { accountItem } from '../data/accountStorage';

/**
 * Whether Now Playing's transport row shows Shuffle and Repeat beside Previous and Next,
 * in addition to the queue's toggles. Off by default; kept on this device only.
 */
const item = accountItem<boolean>('transportModes', 'device');
const listeners = new Set<() => void>();
let shown: boolean | null = null;

function current(): boolean {
  shown ??= item.read() === true;
  return shown;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Whether Now Playing shows Shuffle and Repeat in the main transport row. */
export function useShowTransportModes(): boolean {
  return useSyncExternalStore(subscribe, current);
}

export function setShowTransportModes(next: boolean): void {
  shown = next;
  item.write(next);
  for (const listener of listeners) listener();
}

/** Settings' row and its explanation (iOS footer; Android passes the label through `sentenceCase`). */
export const transportModesLabel = 'Shuffle and Repeat';
export const transportModesNote = 'Shows shuffle and repeat controls on Now Playing beside previous and next.';
export const transportModesSupporting = 'Show shuffle and repeat controls on Now Playing';
