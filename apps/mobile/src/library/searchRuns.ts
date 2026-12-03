import { searchItemKey, type SearchItem } from '@squirmy/client-core';
import type { TrackSummary } from '@squirmy/contracts';

/** A result that is not a song: an artist, album or playlist. */
export type CollectionResult = Exclude<SearchItem, { type: 'track' }>;

/** Results of one kind in a row: songs (with the first song's index among the songs found), or the rest. */
export type ResultRun =
  | { kind: 'songs'; id: string; start: number; tracks: TrackSummary[]; snippet?: string }
  | { kind: 'rows'; id: string; items: CollectionResult[] };

/**
 * The results as runs of one kind, in their order: a run of songs becomes a section of song rows,
 * a run of artists, albums and playlists one of collection rows. A song with what in it matched
 * (lyrics, credits) ends its run, the excerpt under it.
 */
export function resultRuns(shown: readonly SearchItem[]): ResultRun[] {
  const runs: ResultRun[] = [];
  let songs = 0;
  for (const item of shown) {
    const last = runs.at(-1);
    if (item.type === 'track') {
      if (last?.kind === 'songs' && last.snippet === undefined) last.tracks.push(item.track);
      else runs.push({ kind: 'songs', id: `songs:${searchItemKey(item)}`, start: songs, tracks: [item.track] });
      const run = runs.at(-1) as Extract<ResultRun, { kind: 'songs' }>;
      if (item.matchDetail) run.snippet = item.matchDetail;
      songs++;
    } else if (last?.kind === 'rows') {
      last.items.push(item);
    } else {
      runs.push({ kind: 'rows', id: `rows:${searchItemKey(item)}`, items: [item] });
    }
  }
  return runs;
}
