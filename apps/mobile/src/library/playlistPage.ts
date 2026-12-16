import type { PlaylistDetail } from '@squirmy/contracts';

type Playlist = Pick<PlaylistDetail, 'collaborative' | 'ownerId' | 'collaboratorRole' | 'items'>;

/** What a playlist's page says it is, under its name, on the phone and the TV. */
export function playlistInfoLabel(playlist: Pick<Playlist, 'collaborative'>, { collaborative = true }: { collaborative?: boolean } = {}): string {
  return collaborative && playlist.collaborative ? 'Collaborative Playlist' : 'Playlist';
}

/**
 * Whether the viewer can remove and move this playlist's songs: its owner, or a collaborator with
 * edit rights. Edits need the server's copy (a downloaded one has no item ids) and a connection.
 */
export function playlistEditsItems(playlist: Playlist, { viewer, loaded, offline }: { viewer: string | null; loaded: boolean; offline: boolean }): boolean {
  if (!loaded || offline) return false;
  return playlist.ownerId === viewer || playlist.collaboratorRole === 'edit';
}

/** Who added each song, for a collaborative playlist's rows; undefined for any other. */
export function addedByNames(playlist: Pick<Playlist, 'collaborative' | 'items'>): (string | null | undefined)[] | undefined {
  return playlist.collaborative ? playlist.items.map(item => item.addedByName) : undefined;
}
