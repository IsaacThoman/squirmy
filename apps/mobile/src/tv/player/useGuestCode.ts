import type { JamInfo } from '@squirmy/contracts';
import { useSyncExternalStore } from 'react';
import { accountItem } from '../../data/accountStorage';

const item = accountItem<number | null>('tvGuestCode', 'device');
const listeners = new Set<() => void>();
let shownFor: number | null | undefined;

function current() {
  return shownFor === undefined ? shownFor = item.read() : shownFor;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Whether this Apple TV keeps the session's QR code on Now Playing. The host turns it on for one
 * session at a time. The start time names the session, as a new link changes its id.
 */
export function useGuestCode(jam: JamInfo | undefined) {
  const saved = useSyncExternalStore(subscribe, current);
  const setShown = (shown: boolean) => {
    shownFor = shown && jam ? jam.startedAt : null;
    item.write(shownFor);
    for (const listener of listeners) listener();
  };
  return [jam !== undefined && saved === jam.startedAt, setShown] as const;
}
