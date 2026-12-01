import { albumPresentation, searchKey, type SearchItem } from '@squirmy/client-core';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useAvailability, useDownloadManager, useKeptCollections } from '../downloads/DownloadsProvider';
import { localLibrary, type KeptDownloads } from './localLibrary';
import { localIndex, searchLocalIndex } from './localSearch';

/**
 * What the phone holds that matches `text`, best first (`localSearch` over `localLibrary`):
 * Search's results while the server can't be reached. Null while `enabled` is false or
 * nothing is typed. What the phone holds is gathered and made ready to search once
 * (`localIndex`), not for every key typed: again when downloads arrive or go, and when the
 * cache gains a query. The answers it holds do not change while offline.
 */
export function useLocalSearch(text: string, scope: 'all' | 'library', enabled: boolean): SearchItem[] | null {
  const queryClient = useQueryClient();
  const manager = useDownloadManager();
  const { canPlay, offline, viewer } = useAvailability();
  const kept = useKeptCollections();
  const term = searchKey(text);
  const cached = enabled ? queryClient.getQueryCache().getAll().length : 0;
  const index = useMemo(() => {
    if (!enabled) return null;
    const collections = manager?.summary().collections ?? [];
    const downloads: KeptDownloads = {
      tracks: manager?.tracks() ?? [],
      albums: collections.flatMap(row => row.album ?? []),
      artists: collections.flatMap(row => row.artist ? [{ ...row.artist, id: row.id.slice('artist:'.length) }] : []),
      playlists: collections.flatMap(row => row.playlist ?? []),
    };
    const queries = queryClient.getQueryCache().getAll().map(query => ({ queryKey: query.queryKey, data: query.state.data }));
    return localIndex(localLibrary(queries, downloads, scope));
    // `kept` and `cached` stand for what the manager and the cache hold.
  }, [cached, enabled, kept, manager, queryClient, scope]);
  return useMemo(() => {
    if (!index || !term) return null;
    // Offline only what is on the phone plays: an album or artist with something downloaded, as the Library dims the rest.
    const plays = (item: SearchItem) => {
      switch (item.type) {
        case 'track': return canPlay(item.track);
        case 'album': return offline ? kept.albums.has(item.album.id) : albumPresentation(item.album, viewer) === 'normal';
        case 'artist': return !offline || kept.artists.has(item.artist.id);
        case 'playlist': return !offline || kept.playlists.has(item.playlist.id);
      }
    };
    return searchLocalIndex(term, index, { plays });
  }, [canPlay, index, kept, offline, term, viewer]);
}
