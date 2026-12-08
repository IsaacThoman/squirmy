import type { MixSeed } from '@squirmy/contracts';

/** The songs page for a seed, before the server has returned the mix's own id. */
export const similarSongsId = (type: MixSeed['type'], id: string) => `similar-${type}~${id}`;

/** The seed from a songs page's source and reference. */
export function similarSongsSeed(source: string, id: string): MixSeed | null {
  if (source === 'similar-track') return { type: 'track', id };
  if (source === 'similar-album') return { type: 'album', id };
  if (source === 'similar-artist') return { type: 'artist', id };
  return null;
}
