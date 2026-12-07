import type { SongPageSection } from './SongListPage';

const noTracks: SongPageSection['songs']['tracks'] = [];

/**
 * A page's sections without their rows, for its first frames: the same sections as once the
 * rows arrive, so the list keeps its kind (one long list, or discs in a scroll view) and its
 * header is not drawn anew, which blanked the cover for a few frames as the push landed.
 */
export function withoutRows(sections: readonly SongPageSection[]): readonly SongPageSection[] {
  return sections.map(section => ({ ...section, songs: { ...section.songs, tracks: noTracks } }));
}
