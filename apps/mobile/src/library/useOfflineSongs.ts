import { isTrackBlocked, searchKey } from '@squirmy/client-core';
import type { LibrarySort, TrackSummary } from '@squirmy/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { use, useEffect, useMemo, useSyncExternalStore } from 'react';
import { useTrackStore } from '../data/library';
import { useAvailability, useDownloadManager } from '../downloads/DownloadsProvider';
import { useLibraryStore } from '../library-store/hooks';
import { ScreenShownContext, useShownSubscription } from '../screenVisibility';
import { useStreamingCache } from '../streamingCache/context';
import { localLibrary } from './localLibrary';

const noSubscription = () => () => undefined;
const sortKey = (text: string) => searchKey(text).replace(/^(the|a|an) /, '');

/** As in the server's song list, ignore a leading article and break ties with the other name. */
function byName(tracks: TrackSummary[], sort: 'title' | 'artist') {
  const keys = tracks.map(track => ({ track, title: sortKey(track.title), artist: sortKey(track.artistCredit) }));
  const second = sort === 'title' ? 'artist' : 'title';
  keys.sort((a, b) => a[sort].localeCompare(b[sort]) || a[second].localeCompare(b[second]));
  return keys.map(row => row.track);
}

/**
 * Offline Library → Songs. Keep the order of the pages already seen, then fill in what the
 * device knows. The synced row carries the current heart and block even for an old download.
 * A list of songs has no local equivalent of the server's per-file addition times.
 */
export function useOfflineSongs(cached: readonly TrackSummary[], sort: LibrarySort, enabled: boolean) {
  const client = useQueryClient();
  const trackStore = useTrackStore();
  const library = useLibraryStore();
  const manager = useDownloadManager();
  const cache = useStreamingCache();
  const availability = useAvailability();
  // Library's Recently played updates even when covered. Leave the walk of every song
  // until this screen comes back, including if the connection went away behind a page.
  const screen = use(ScreenShownContext);
  const subscribe = useShownSubscription(enabled && library ? library.subscribe : noSubscription);
  const version = useSyncExternalStore(subscribe, () => enabled && screen?.shown !== false ? library?.getVersion() ?? 0 : null);
  const songs = useMemo(() => {
    if (version === null) return undefined;
    // A download's old heart or block must never win a race with disk hydration.
    const index = library?.index;
    if (index && !index.loaded) return { tracks: [], queue: [], loading: true };
    const rows = new Map<string, TrackSummary>();
    for (const track of cached) rows.set(track.id, track);
    if (index) for (const track of index.tracks.values()) rows.set(track.id, track);

    // Before the first complete sync there may only be downloads and saved pages. As
    // in Library search, playing a song or putting it in a playlist doesn't add it.
    const queries = client.getQueryCache().getAll().map(query => ({ queryKey: query.queryKey, data: query.state.data }));
    const downloads = manager?.tracks().filter(track => manager.isDownloaded(track.id)) ?? [];
    const saved = localLibrary(queries, { tracks: downloads, albums: [], playlists: [] }, 'library');
    for (const track of saved.tracks) if (!rows.has(track.id)) rows.set(track.id, track);
    // A page can predate a block or unblock saved with a standalone file. Keep its
    // album and membership, with the synced library still authoritative when present.
    const includeFile = (file: TrackSummary) => {
      const listed = rows.get(file.id);
      if (!listed) rows.set(file.id, file);
      else if (listed !== file) {
        const updated = { ...listed, blocked: file.blocked, explicit: file.explicit, artists: file.artists };
        rows.set(file.id, index?.currentTrack(updated) ?? updated);
      }
    };
    for (const track of cache?.tracks() ?? []) includeFile(track);
    for (const track of downloads) includeFile(track);

    const playable: TrackSummary[] = [];
    const unavailable: TrackSummary[] = [];
    for (const track of rows.values()) {
      if (!track.inLibrary && !availability.downloaded(track.id)) continue;
      (availability.canPlay(track) ? playable : unavailable).push(track);
    }
    const tracks = sort === 'title' || sort === 'artist'
      ? byName(playable, sort).concat(byName(unavailable, sort))
      : playable.concat(unavailable);
    // Blocked songs can stay in the queue as gray rows, skipped during playback.
    const queue = playable.concat(unavailable.filter(track => isTrackBlocked(track, availability.viewer)));
    return { tracks, queue, loading: false };
  }, [availability, cache, cached, client, library, manager, sort, version]);
  // The queue and lock screen need the album used here, which can differ from the
  // one a download was saved under.
  useEffect(() => {
    if (songs?.queue.length) trackStore.prime(songs.queue);
  }, [songs, trackStore]);
  return songs;
}
