import type { HomeSection } from '@squirmy/contracts';
import { songsId } from './pageIds';

/** Songs a Home song row shows before See all, on the phone. */
export const homeSongLimit = 5;

/**
 * Where a Home section's See all leads, as on web: Recently played to the history, New on
 * this server (`recently-added`) to the server's music (On this server), and a song row of more
 * than `homeSongLimit` songs to a page of them all, since Play plays them all. Null for none.
 */
export function homeSeeAll(section: Pick<HomeSection, 'id' | 'kind'> & { tracks?: readonly unknown[] }):
  { page: 'playlist' | 'songs'; id: string } | 'server' | null {
  if (section.id === 'recently-played') return { page: 'playlist', id: 'recent' };
  if (section.id === 'recently-added') return 'server';
  if (section.kind === 'tracks' && (section.tracks?.length ?? 0) > homeSongLimit) return { page: 'songs', id: songsId('home', section.id) };
  return null;
}
