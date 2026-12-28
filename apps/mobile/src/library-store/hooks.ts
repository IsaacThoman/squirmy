import type { AlbumDetail, ArtistSummary, LibraryItem, LibraryItemsSort, MixDetail, MixSummary, PlaylistDetail, PlaylistSummary, TrackSummary } from '@squirmy/contracts';
import { createContext, useContext, useSyncExternalStore } from 'react';
import type { LibraryIndex } from './model';
import type { LibraryStore } from './store';
import { useShownSubscription } from '../screenVisibility';

/** The signed-in account's library store (`LibraryStoreProvider`), or null before it runs. */
export const LibraryStoreContext = createContext<LibraryStore | null>(null);

export function useLibraryStore(): LibraryStore | null {
  return useContext(LibraryStoreContext);
}

const noStore = () => () => undefined;

/**
 * What `read` makes of the store's index, kept in step with it. `read` must answer the same
 * object while what it reads is unchanged (the index's compositions do), so a change
 * elsewhere in the library does not re-render this reader.
 */
function useStoreRead<T>(read: (index: LibraryIndex) => T | undefined, whileCovered = false, enabled = true): T | undefined {
  const store = useLibraryStore();
  const subscribe = enabled && store ? store.subscribe : noStore;
  const shown = useShownSubscription(subscribe);
  return useSyncExternalStore(whileCovered ? subscribe : shown, () => (enabled && store ? read(store.index) : undefined));
}

/** A library album's page from the device, less its other versions; undefined for an album outside the library. */
export function useStoredAlbum(id: string): AlbumDetail | undefined {
  return useStoreRead(index => (id ? index.album(id) : undefined), false, Boolean(id));
}

/** A library artist's summary, from the device. */
export function useStoredArtist(id: string): ArtistSummary | undefined {
  return useStoreRead(index => (id ? index.artistSummary(id) : undefined), false, Boolean(id));
}

/** A playlist the user can see, from the device. */
export function useStoredPlaylist(id: string): PlaylistDetail | undefined {
  return useStoreRead(index => (id ? index.playlist(id) : undefined), false, Boolean(id));
}

/** A saved mix, from the device; undefined unless it is saved in the library. */
export function useStoredMix(id: string): MixDetail | undefined {
  return useStoreRead(index => (id ? index.mix(id) : undefined), false, Boolean(id));
}

/**
 * Liked Songs, whole, from the device; undefined until the library has been synced, and while
 * the store cannot keep up with the server (`LibraryStore.serves`): the list is then the server's.
 */
export function useStoredLiked(enabled = true): readonly TrackSummary[] | undefined {
  const store = useLibraryStore();
  return useStoreRead(index => (store?.serves() ? index.likedTracks() : undefined), false, enabled);
}

/** The Library's All in `sort`'s order, from the device, as for `useStoredLiked`. */
export function useStoredLibraryItems(sort: LibraryItemsSort, whileCovered: boolean, enabled = true): readonly LibraryItem[] | undefined {
  const store = useLibraryStore();
  return useStoreRead(index => (store?.serves() ? index.libraryItems(sort) : undefined), whileCovered, enabled);
}

/** Visible playlists, newest updated first, from the device once the library has synced. */
export function useStoredPlaylists(enabled = true): readonly PlaylistSummary[] | undefined {
  const store = useLibraryStore();
  return useStoreRead(index => (store?.serves() ? index.playlistSummaries() : undefined), false, enabled);
}

/** Saved mixes, newest saved first, from the device once the library has synced. */
export function useStoredMixes(enabled = true): readonly MixSummary[] | undefined {
  const store = useLibraryStore();
  return useStoreRead(index => (store?.serves() ? index.mixSummaries() : undefined), false, enabled);
}
