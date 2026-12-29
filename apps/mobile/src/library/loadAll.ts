import type { Page, TrackSummary } from '@squirmy/contracts';
import { COMMAND_TRACK_LIMIT } from '@squirmy/contracts/runtime';

/** The most tracks one play command takes (the session's seed limit). */
export const maxPlayed = COMMAND_TRACK_LIMIT;
/** The largest page the server sends. */
const bulkPageSize = 200;

export type FetchPage<T> = (cursor: string, limit: number) => Promise<Page<T>>;

/**
 * `loaded` and the pages after `cursor`, until the list ends or `limit` items are in hand.
 * Lists on screen load 60 at a time as they scroll; playing one needs the rest, fetched in
 * the largest pages the server allows.
 */
export async function loadRest<T>(
  loaded: readonly T[], cursor: string | null | undefined, fetchPage: FetchPage<T>, limit = maxPlayed, signal?: AbortSignal,
): Promise<T[]> {
  if (signal?.aborted) throw signal.reason ?? new Error('Aborted');
  const items = [...loaded];
  let next = cursor ?? null;
  while (next && items.length < limit) {
    const page = await fetchPage(next, bulkPageSize);
    // Some servers page a shared result locally, even after the original fetch finished.
    if (signal?.aborted) throw signal.reason ?? new Error('Aborted');
    items.push(...page.items);
    next = page.nextCursor;
  }
  return items.slice(0, limit);
}

/**
 * A queue edit takes the whole list or none of it. Count eligible songs, not raw rows.
 * Keep only the first play of each song in Recently Played, even across page boundaries.
 * The extra song lets the player reject an oversized addition before it changes the queue.
 */
export async function loadQueueSongs<T>(
  loaded: readonly T[], cursor: string | null, fetchPage: FetchPage<T>,
  tracksOf: (items: readonly T[]) => TrackSummary[], countsForQueue: (song: TrackSummary) => boolean, history = false,
) {
  const songs: TrackSummary[] = [];
  const seen = history ? new Set<string>() : null;
  let rows = loaded;
  let next = cursor;
  for (;;) {
    for (const track of tracksOf(rows)) {
      if (seen?.has(track.id)) continue;
      seen?.add(track.id);
      if (countsForQueue(track)) songs.push(track);
      if (songs.length > maxPlayed) return songs;
    }
    if (!next) return songs;
    const page = await fetchPage(next, bulkPageSize);
    rows = page.items;
    next = page.nextCursor;
  }
}

/** Each track once, where it first appears: the latest play, in a history that is newest first. */
export function uniqueTracks(tracks: readonly TrackSummary[]): TrackSummary[] {
  const seen = new Set<string>();
  return tracks.filter(track => !seen.has(track.id) && Boolean(seen.add(track.id)));
}
