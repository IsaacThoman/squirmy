import type { ExternalPlay, SavedSession, SessionClient, TrackStore } from '@squirmy/client-core';
import type { SessionQueue, SessionState, TrackSummary } from '@squirmy/contracts';
import { accountItem } from '../data/accountStorage';
import { joinSaved, SAVED_FORMAT, sameQueue, splitSaved, type SavedQueue, type SavedStateItem } from './sessionHalves';

/** Summaries kept: the current entry, what comes next and a little history, not a whole long queue. */
const keptAhead = 200;
const keptBehind = 20;

const stateItem = (account: string) => accountItem<SavedStateItem>('session', account);
const queueItem = (account: string) => accountItem<SavedQueue>('sessionQueue', account);
export const pendingPlaysItem = (account: string) => accountItem<ExternalPlay[]>('plays', account);

/** The session as the last run left it, with the summaries its entries need to show offline. */
export function loadSession(account: string): { session: SavedSession; tracks: TrackSummary[] } | null {
  return joinSaved(stateItem(account).read(), queueItem(account).read());
}

/**
 * Returns a function that saves the session. The state half is small and written every
 * time; the queue half (thousands of entries on a long queue) only when it changed, or when
 * a summary loaded or changed (including a heart). Both are written off the JS thread.
 */
export function sessionSaver(account: string, client: SessionClient, tracks: TrackStore): (sync?: boolean) => void {
  let savedQueue: SessionQueue | null = null;
  let savedTracks: TrackSummary[] = [];
  return (sync = false) => {
    const { state, queue } = splitSaved(client.save());
    const snapshot = client.getSnapshot();
    const summaries = summariesOf(snapshot.session, snapshot.queue, tracks);
    const queueStore = queueItem(account);
    const stateStore = stateItem(account);
    const write = <T,>(item: ReturnType<typeof accountItem<T>>, value: T) =>
      sync && item.write ? item.write(value) : item.writeAsync(value);
    if (!sameQueue(savedQueue, queue) || summaries.length !== savedTracks.length || summaries.some((track, i) => track !== savedTracks[i])) {
      write(queueStore, { format: SAVED_FORMAT, queue, tracks: summaries });
      savedQueue = queue;
      savedTracks = summaries;
    }
    write(stateStore, { format: SAVED_FORMAT, session: state });
  };
}

/** Summaries of the session as this device shows it, its unsent commands applied. */
function summariesOf(state: SessionState, queue: SessionQueue, tracks: TrackStore): TrackSummary[] {
  const entries = [
    ...state.current ? [state.current] : [],
    ...queue.manual.slice(0, keptAhead),
    ...queue.queue.slice(0, keptAhead),
    ...queue.autoplayQueue.slice(0, keptAhead),
    ...queue.history.slice(-keptBehind),
  ];
  return entries.flatMap(entry => tracks.peek(entry.trackId, entry.albumId) ?? []);
}
