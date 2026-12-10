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
function useStoreRead<T>(read: (index: LibraryIndex) => T | undefined, whileCovered = false): T | undefined {
  const store = useLibraryStore();
  const subscribe = store?.subscribe ?? noStore;
  const shown = useShownSubscription(subscribe);
  return useSyncExternalStore(whileCovered ? subscribe : shown, () => (store ? read(store.index) : undefined));
}

/** A library album's page from the device, less its other versions; undefined for an album outside the library. */
export function useStoredAlbum(id: string): AlbumDetail | undefined {
  return useStoreRead(index => (id ? index.album(id) : undefined));
}

/** A library artist's summary, from the device. */
export function useStoredArtist(id: string): ArtistSummary | undefined {
  return useStoreRead(index => (id ? index.artistSummary(id) : undefined));
}

/** A playlist the user can see, from the device. */
export function useStoredPlaylist(id: string): PlaylistDetail | undefined {
  return useStoreRead(index => (id ? index.playlist(id) : undefined));
}

/** A saved mix, from the device; undefined unless it is saved in the library. */
export function useStoredMix(id: string): MixDetail | undefined {
  return useStoreRead(index => (id ? index.mix(id) : undefined));
}

/**
 * Liked Songs, whole, from the device; undefined until the library has been synced, and while
 * the store cannot keep up with the server (`LibraryStore.serves`): the list is then the server's.
 */
export function useStoredLiked(): readonly TrackSummary[] | undefined {
  const store = useLibraryStore();
  return useStoreRead(index => (store?.serves() ? index.likedTracks() : undefined));
}

/** The Library's All in `sort`'s order, from the device, as for `useStoredLiked`. */
export function useStoredLibraryItems(sort: LibraryItemsSort, whileCovered: boolean): readonly LibraryItem[] | undefined {
  const store = useLibraryStore();
  return useStoreRead(index => (store?.serves() ? index.libraryItems(sort) : undefined), whileCovered);
}

/** Visible playlists, newest updated first, from the device once the library has synced. */
export function useStoredPlaylists(): readonly PlaylistSummary[] | undefined {
  const store = useLibraryStore();
  return useStoreRead(index => (store?.serves() ? index.playlistSummaries() : undefined));
}

/** Saved mixes, newest saved first, from the device once the library has synced. */
export function useStoredMixes(): readonly MixSummary[] | undefined {
  const store = useLibraryStore();
  return useStoreRead(index => (store?.serves() ? index.mixSummaries() : undefined));
}

