import { formatReleaseDate } from '@squirmy/client-core';
import type { AlbumDetail } from '@squirmy/contracts';

/** What a station's tile says under its title: starting, a start that failed, or that it is a station. Phone and TV. */
export function stationSubtitle(playback: { starting: string | null; failures: { has: (id: string) => boolean } }, id: string): string {
  if (playback.starting === id) return 'Starting…';
  return playback.failures.has(id) ? 'Couldn’t start' : 'Station';
}

/** The heading over one disc of an album with several: "Disc 2", or "Disc 2 · Live at Leeds". */
export function discHeading(disc: Pick<AlbumDetail['discs'][number], 'disc' | 'title'>): string {
  return disc.title ? `Disc ${disc.disc} · ${disc.title}` : `Disc ${disc.disc}`;
}

/** The banner on a blocked artist's page, on the phone and the TV. */
export const blockedArtistTitle = 'You’ve blocked this artist';
export const blockedArtistBody = (name: string) => `Songs by ${name} won’t play and will be skipped in queues, mixes, and autoplay.`;

/**
 * Under an album's songs, as on a record's back and on web: when it came out, and who put it
 * out ("℗ 1997 Parlophone"), the year falling back to the release date's. Null for what it lacks.
 */
export function albumFooter(album: Pick<AlbumDetail, 'releaseDate' | 'year' | 'label'>): { date: string | null; label: string | null } {
  const date = album.releaseDate ? formatReleaseDate(album.releaseDate) : null;
  const year = album.year ?? (album.releaseDate ? Number(album.releaseDate.slice(0, 4)) || null : null);
  return { date, label: album.label ? ['℗', year, album.label].filter(Boolean).join(' ') : null };
}
