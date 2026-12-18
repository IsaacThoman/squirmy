import type { PlaylistFolder, PlaylistSummary } from '@squirmy/contracts';

/**
 * The playlists the Library's Playlists list shows, on the phone and the TV: those in the
 * folder open, or at the top level those in no folder (or in one that no longer exists).
 * A search looks through every folder.
 */
export function playlistsShown(playlists: readonly PlaylistSummary[], { folder, folders, searching }: {
  folder: PlaylistFolder | undefined; folders: readonly PlaylistFolder[] | undefined; searching: boolean;
}): PlaylistSummary[] {
  if (folder) return playlists.filter(playlist => playlist.folderId === folder.id);
  if (searching) return [...playlists];
  const ids = new Set(folders?.map(item => item.id));
  return playlists.filter(playlist => !playlist.folderId || !ids.has(playlist.folderId));
}

/** Pinned first, most recently pinned first as the server lists the pins, then the rest in their order. */
export function pinnedFirst<T extends { key: string; pinned?: boolean }>(
  items: readonly T[], pins: ReadonlySet<string>, playedOrder?: ReadonlyMap<string, number>,
): (T & { pinned: boolean })[] {
  const position = (key: string) => playedOrder?.get(key) ?? Number.MAX_SAFE_INTEGER;
  return items.map(item => {
    const pinned = pins.has(item.key);
    return item.pinned === pinned ? (item as T & { pinned: boolean }) : { ...item, pinned };
  }).sort((a, b) => Number(b.pinned) - Number(a.pinned) || position(a.key) - position(b.key));
}
