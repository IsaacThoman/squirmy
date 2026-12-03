import type { SavedSession } from '@squirmy/client-core';
import type { SessionQueue, TrackSummary } from '@squirmy/contracts';

/**
 * The shape both halves are saved in. Bump it whenever the session's shape changes: a save in
 * another format is dropped, since a build's code assumes its own shape and would fail on an
 * older one at launch.
 */
export const SAVED_FORMAT = 2;

/** The small half, saved after every change: playback state and the commands not yet sent. */
export type SavedState = Omit<SavedSession, 'queue'>;
export type SavedStateItem = { format: number; session: SavedState };
/** The large half (up to 5,000 entries per list), saved only when it changed, with the summaries its entries show. */
export type SavedQueue = { format: number; queue: SessionQueue; tracks: TrackSummary[] };

export function splitSaved(session: SavedSession): { state: SavedState; queue: SessionQueue } {
  const { queue, ...state } = session;
  return { state, queue };
}

/** The saved session, or null when there is none, a half is missing, or either is in another format. */
export function joinSaved(
  state: SavedStateItem | null,
  queue: SavedQueue | null,
): { session: SavedSession; tracks: TrackSummary[] } | null {
  if (!state || !queue || state.format !== SAVED_FORMAT || queue.format !== SAVED_FORMAT) return null;
  return { session: { ...state.session, queue: queue.queue }, tracks: queue.tracks };
}

/**
 * The session client keeps each list of the queue half by identity until it changes, so
 * comparing the lists themselves is enough, and cheap.
 */
export function sameQueue(a: SessionQueue | null, b: SessionQueue): boolean {
  return a !== null && a.manual === b.manual && a.queue === b.queue && a.history === b.history && a.autoplayQueue === b.autoplayQueue
    && a.playOrder === b.playOrder && a.playedInCycle === b.playedInCycle;
}
