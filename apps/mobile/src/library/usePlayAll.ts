import type { LibrarySort, Page, TrackSummary } from '@squirmy/contracts';
import { useState } from 'react';
import type { Api } from '../account/AccountProvider';
import { useTrackStore } from '../data/library';
import { announce, useBriefFailures } from '../inlineFeedback';
import { playAllFailure } from './failures';
import { loadQueueSongs, loadRest, maxPlayed } from './loadAll';
import { cancelPendingPlay } from './pending';
import { playbackStatus } from '../player/usePlaybackStatus';
import { useCollectionStart } from './useCollectionStart';

/**
 * A list loaded page by page as it scrolls, as `usePagedQuery` returns it. `all`: the whole
 * list, when the phone holds it (the library store) and only draws part of it.
 */
type PagedList<T> = { items: readonly T[]; hasNextPage: boolean; data?: { pages: readonly Page<T>[] }; all?: readonly T[] };

export type PlayAllSource<T> = {
  list: PagedList<T>;
  fetchPage: (api: Api, cursor: string, limit: number) => Promise<Page<T>>;
  tracksOf: (items: readonly T[]) => TrackSummary[];
  /** A different order can change what follows even if the first song stays put. */
  sort?: LibrarySort;
  /** A bounded part of a long catalog, starting with the song tapped (Library > Songs). */
  windowSize?: number;
  /** Only history can contain the same song on more than one page. */
  history?: boolean;
};

const key = 'all';

/**
 * Plays a list that may not be fully loaded yet: the rest is fetched first, so Play,
 * Shuffle and a tap on a row play the whole list and not just the rows scrolled past.
 * A second tap on the same selection is ignored. A different selection wins.
 * When the rest can't be loaded it plays what was, and `failed` says which button started it
 * for a few seconds, so the page can say so under it.
 */
export function usePlayAll<T>({ list, fetchPage, tracksOf, sort, windowSize, history }: PlayAllSource<T>) {
  const store = useTrackStore();
  const starts = useCollectionStart();
  const [request, setRequest] = useState({ key, sort, mode: 'play' as 'play' | 'shuffle' });
  const { failures, fail, drop } = useBriefFailures<'play' | 'shuffle'>();

  const run = (start: number | undefined, shuffle: boolean, play: (tracks: TrackSummary[]) => void) => {
    const loaded = list.all ?? list.items;
    // The same row can name a different recording after sorting or a list update.
    // History collapses repeated plays before assigning the visible row indexes.
    const selected = start === undefined ? undefined
      : history ? tracksOf(loaded)[start] : tracksOf(loaded.slice(start, start + 1))[0];
    const selection = `${sort ?? ''}:${start ?? 'all'}:${selected?.id ?? ''}:${shuffle}`;
    if (starts.pending(selection)) return;
    if (starts.api) cancelPendingPlay(starts.api);
    // A tap names a row in the full list. The player windows eligible songs
    // around that row, after accounting for blocked and unavailable tracks.
    const end = windowSize ? (start ?? 0) + windowSize : undefined;
    if (end !== undefined && loaded.length >= end) return play(tracksOf(loaded.slice(0, end)));
    const cursor = list.data?.pages.at(-1)?.nextCursor;
    if (list.all || !list.hasNextPage || !cursor || !starts.api) return play(tracksOf(loaded));
    setRequest({ key: selection, sort, mode: shuffle ? 'shuffle' : 'play' });
    drop(key);
    // A late tap may follow many repeated plays. Preserve the entire loaded prefix.
    const limit = end ?? Math.max(list.items.length, (start ?? 0) + maxPlayed);
    starts.run(selection, (api, live) => loadRest(list.items, cursor, (next, size) => {
      if (!live()) throw new Error('Playback selection changed');
      return fetchPage(api, next, size);
    }, limit), items => {
      const tracks = tracksOf(items);
      store.prime(tracks);
      play(tracks);
    }, () => {
      fail(key, shuffle ? 'shuffle' : 'play');
      announce(playAllFailure);
      play(tracksOf(list.items));
    });
  };

  const enqueue = (countsForQueue: (song: TrackSummary) => boolean, add: (tracks: TrackSummary[]) => void) => {
    const cursor = list.data?.pages.at(-1)?.nextCursor;
    if (list.all || !list.hasNextPage || !cursor) return add(tracksOf(list.all ?? list.items));
    const failure = 'Couldn’t load the whole list. Nothing was added to the queue.';
    if (!starts.api) {
      playbackStatus.report({ message: failure });
      return;
    }
    starts.run('enqueue', (api, live) => loadQueueSongs(list.items, cursor, (next, size) => {
      if (!live()) throw new Error('Signed out');
      return fetchPage(api, next, size);
    }, tracksOf, countsForQueue, history), tracks => {
      store.prime(tracks);
      add(tracks);
    }, failure, 'enqueue');
  };
  const busy = request.sort === sort && starts.pending(request.key) ? request.mode : starts.pending('enqueue') ? 'play' : null;
  return { busy, failed: failures.get(key) ?? null, run, enqueue };
}
