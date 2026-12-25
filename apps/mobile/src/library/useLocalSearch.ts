import { albumPresentation, explicitBlocked, searchKey, type SearchItem } from '@squirmy/client-core';
import { useQueryClient } from '@tanstack/react-query';
import { useDeferredValue, useMemo, useSyncExternalStore } from 'react';
import { useAvailability, useDownloadManager, useKeptCollections } from '../downloads/DownloadsProvider';
import { useLibraryStore } from '../library-store/hooks';
import { useShownSubscription } from '../screenVisibility';
import { useStreamingCache } from '../streamingCache/context';
import { localLibrary, type KeptDownloads } from './localLibrary';
import { localIndex, searchLocalIndex } from './localSearch';

const noSubscription = () => () => undefined;
const noVersion = () => 0;

/**
 * What the phone holds that matches `text`, best first (`localSearch` over `localLibrary`):
 * Search's results while the server can't be reached. Null while `enabled` is false or
 * nothing is typed, undefined while reading the saved Library. The index is built once
 * (`localIndex`), then again when the saved Library changes, downloads arrive or go, or
 * the cache gains an answer. Empty search queries created while typing must not rebuild it.
 */
export function useLocalSearch(text: string, scope: 'all' | 'library', enabled: boolean): SearchItem[] | null | undefined {
  const queryClient = useQueryClient();
  const manager = useDownloadManager();
  const cache = useStreamingCache();
  const rawTerm = enabled ? searchKey(text) : '';
  const deferredTerm = useDeferredValue(rawTerm);
  const term = rawTerm ? deferredTerm : '';
  const active = enabled && Boolean(term);
  const { canPlay, offline, viewer } = useAvailability(active);
  const kept = useKeptCollections(active);
  const library = useLibraryStore();
  const store = active ? library : null;
  const version = useSyncExternalStore(useShownSubscription(store?.subscribe ?? noSubscription), store?.getVersion ?? noVersion);
  const cached = active ? queryClient.getQueryCache().getAll().reduce((count, query) =>
    count + Number(query.queryKey[0] !== 'search' && query.state.data !== undefined), 0) : 0;
  const index = useMemo(() => {
    if (!active) return null;
    if (store && !store.index.loaded) return undefined;
    const collections = manager?.summary().collections ?? [];
    const downloads: KeptDownloads = {
      tracks: manager?.tracks() ?? [],
      streams: cache?.tracks(),
      albums: collections.flatMap(row => row.album ?? []),
      playlists: collections.flatMap(row => row.playlist ?? []),
    };
    const queries = queryClient.getQueryCache().getAll().map(query => ({ queryKey: query.queryKey, data: query.state.data }));
    const synced = store?.serves() ? {
      items: store.index.libraryItems('recent') ?? [],
      tracks: store.index.tracks.values(),
      currentTrack: store.index.currentTrack.bind(store.index),
    } : undefined;
    const rows = localLibrary(queries, downloads, scope, synced);
    // As in server search, exclude explicit recordings before ranking. An older
    // page may also list the same recording without its advisory.
    if (viewer?.allowsExplicit === false) {
      const hidden = new Set<string>();
      for (const track of rows.tracks) if (explicitBlocked(track, viewer)) hidden.add(track.id);
      if (hidden.size) rows.tracks = rows.tracks.filter(track => !hidden.has(track.id));
    }
    return localIndex(rows);
    // `kept`, `cached` and `version` stand for the downloads, saved queries and device store.
  }, [active, cache, cached, kept, manager, queryClient, scope, store, version, viewer]);
  return useMemo(() => {
    if (!index) return index;
    // Offline only what is on the phone plays: an album or artist with something downloaded, as the Library dims the rest.
    const plays = (item: SearchItem) => {
      switch (item.type) {
        case 'track': return canPlay(item.track);
        case 'album': return offline ? kept.albums.has(item.album.id) : albumPresentation(item.album, viewer) === 'normal';
        case 'artist': return !offline || kept.artists.has(item.artist.id);
        case 'playlist': return !offline || kept.playlists.has(item.playlist.id);
        case 'mix': return !offline || kept.mixes.has(item.mix.id);
      }
    };
    return searchLocalIndex(term, index, { plays });
  }, [canPlay, index, kept, offline, term, viewer]);
}
