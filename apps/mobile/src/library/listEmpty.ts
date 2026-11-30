/** What an empty list of songs says, on the phone and the TV alike. */
export type ListEmpty = { title: string; description: string };

export const emptyMix: ListEmpty = { title: 'Nothing in this mix plays right now', description: 'Its songs are back once their music is on the server again.' };
export const emptyTopSongs: ListEmpty = { title: 'No top songs', description: 'The server has no top songs for this artist yet.' };
export const emptyHomeSongs: ListEmpty = { title: 'Nothing here yet', description: 'Play some music and it shows up here.' };
export const emptyHistory: ListEmpty = { title: 'Nothing played yet', description: 'Play a song and it will appear in your history.' };

/**
 * An empty playlist. A smart playlist's songs come from its rules, so nothing is added to it by
 * hand: it waits for music that fits them.
 */
export function emptyPlaylist(smart: boolean): ListEmpty {
  return smart
    ? { title: 'No songs match yet', description: 'Songs show up here as soon as music that fits its rules arrives.' }
    : { title: 'No songs yet', description: 'Add songs from any song’s menu with Add to playlist.' };
}
