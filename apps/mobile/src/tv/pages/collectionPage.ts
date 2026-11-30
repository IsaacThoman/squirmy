import { albumTypeLabel, songCountLabel } from '@squirmy/client-core';
import type { AlbumDetail, MixDetail, TrackSummary } from '@squirmy/contracts';

/**
 * The facts under an album's artist: "Album" goes without saying on an album's page, so only
 * another type is named (EP, Single, Live), then the genre and the year, as on the phone.
 */
export function albumFacts(album: Pick<AlbumDetail, 'type' | 'genres' | 'year'>): string {
  return [album.type !== 'album' && albumTypeLabel(album.type), album.genres[0], album.year].filter(Boolean).join(' · ');
}

/**
 * The count over a collection's buttons, `11 songs · 41 min` (`CollectionHeader` sets it in
 * spaced capitals), or `60+ songs` for a list with more pages to load, whose length would
 * undercount. Nothing for an empty list.
 */
export function songCountLine(tracks: readonly Pick<TrackSummary, 'durationMs'>[], { durationMs, complete = true }: { durationMs?: number; complete?: boolean } = {}): string | null {
  if (!tracks.length) return null;
  const total = durationMs ?? tracks.reduce((sum, track) => sum + track.durationMs, 0);
  return songCountLabel(tracks.length, { durationMs: total, complete });
}

/** Songs to a column of an album's Similar songs, and the most shown before See All. */
export const similarRows = 3;
export const similarLimit = 12;

export type SimilarItem =
  | { kind: 'songs'; key: string; tracks: TrackSummary[] }
  | { kind: 'all'; key: 'all' };

/**
 * The shelf at the end of an album page: the first songs of its Similar songs mix that are not
 * from the album itself (the mix opens on the album's best-known song, which the page has just
 * listed), in columns of `similarRows`, then See All for the whole mix. Nothing when the mix
 * holds only the album's own songs.
 */
export function similarShelf(mix: Pick<MixDetail, 'tracks'>, albumId: string): SimilarItem[] {
  const shown = mix.tracks.filter(track => track.album?.id !== albumId).slice(0, similarLimit);
  if (!shown.length) return [];
  const items: SimilarItem[] = [];
  for (let start = 0; start < shown.length; start += similarRows) {
    const tracks = shown.slice(start, start + similarRows);
    items.push({ kind: 'songs', key: tracks[0]!.id, tracks });
  }
  items.push({ kind: 'all', key: 'all' });
  return items;
}
