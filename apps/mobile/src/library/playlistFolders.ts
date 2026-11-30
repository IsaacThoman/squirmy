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
export function pinnedFirst<T extends { key: string }>(items: readonly T[], pins: ReadonlySet<string>): (T & { pinned: boolean })[] {
  return items.map(item => ({ ...item, pinned: pins.has(item.key) })).sort((a, b) => Number(b.pinned) - Number(a.pinned));
}
