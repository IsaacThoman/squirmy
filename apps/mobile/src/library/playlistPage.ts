import type { PlaylistDetail } from '@squirmy/contracts';

type Playlist = Pick<PlaylistDetail, 'collaborative' | 'smart' | 'ownerId' | 'collaboratorRole' | 'items'>;

/** What a playlist's page says it is, under its name, on the phone and the TV. */
export function playlistInfoLabel(playlist: Pick<Playlist, 'collaborative' | 'smart'>): string {
  return playlist.collaborative ? 'Collaborative Playlist' : playlist.smart ? 'Smart Playlist' : 'Playlist';
}

/**
 * Whether the viewer can remove and move this playlist's songs: its owner, or a collaborator with
 * edit rights. Edits need the server's copy (a downloaded one has no item ids) and a connection,
 * and a smart playlist's songs come from its rules (Edit Rules), so none are edited by hand.
 */
export function playlistEditsItems(playlist: Playlist, { viewer, loaded, offline }: { viewer: string | null; loaded: boolean; offline: boolean }): boolean {
  if (playlist.smart || !loaded || offline) return false;
  return playlist.ownerId === viewer || playlist.collaboratorRole === 'edit';
}

/** Who added each song, for a collaborative playlist's rows; undefined for any other. */
export function addedByNames(playlist: Pick<Playlist, 'collaborative' | 'items'>): (string | null | undefined)[] | undefined {
  return playlist.collaborative ? playlist.items.map(item => item.addedByName) : undefined;
}
