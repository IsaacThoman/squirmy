/*
 * What a collection page's first screen holds: the placeholder rows a page draws while its songs
 * load, and on Android the rows a page commits with its push. The push's first frame waits for its
 * commit to be laid out and mounted on the UI thread, where every text view builds its own
 * layout (about half a millisecond each on an emulator), so a page that mounts its whole track
 * list and the rails under it starts its container transform 100–200 ms later than one that
 * mounts only what its first screen shows. The rest follows once the push has landed.
 */

/** The least a page's header takes above its first song: the status bar, the buttons and a cover beside the title. */
export const shortestHeader = 260;

/** Song rows the first screen can show under the shortest header, and one more, so the rows reach past the bottom edge. */
export function firstScreenRows(screenHeight: number, rowHeight: number): number {
  return Math.max(1, Math.ceil((screenHeight - shortestHeader) / rowHeight) + 1);
}

/**
 * `sections` cut to their first `rows` songs in all: the sections after them are left out and the
 * last one shown is cut short. Rows keep their indexes, so a tap plays the song it shows. Returns
 * `sections` itself when nothing is cut.
 */
export function firstScreenSections<S extends { songs: { tracks: readonly unknown[] } }>(sections: readonly S[], rows: number): readonly S[] {
  let left = rows;
  const shown: S[] = [];
  for (const section of sections) {
    if (left <= 0) break;
    const tracks = section.songs.tracks;
    shown.push(tracks.length <= left ? section : { ...section, songs: { ...section.songs, tracks: tracks.slice(0, left) } });
    left -= tracks.length;
  }
  return shown.length === sections.length && shown.every((section, index) => section === sections[index]) ? sections : shown;
}
