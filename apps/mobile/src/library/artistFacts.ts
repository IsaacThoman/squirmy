import { artistAvailabilityNote, type Viewer } from '@squirmy/client-core';
import type { ArtistDetail } from '@squirmy/contracts';

/**
 * The line under an artist's name, on the phone and the TV: what tells them apart from others
 * of the same name ("60s band from the UK"), two genres, and for someone who may not fetch
 * music how much of their discography plays, as on web. The phone leads with what the page is
 * (`Artist`, the TV's artist pages need no such word); a blocked artist says so.
 */
export function artistFacts(artist: Pick<ArtistDetail, 'disambiguation' | 'genres' | 'releaseCount' | 'ownedReleaseCount'>, {
  blocked, placeholder, viewer, lead,
}: { blocked: boolean; placeholder: boolean; viewer: Viewer | null | undefined; lead: boolean }): string {
  const kind = lead ? (blocked ? 'Artist · Blocked' : 'Artist') : blocked ? 'Blocked' : null;
  return [kind, artist.disambiguation, ...artist.genres.slice(0, 2), !placeholder && artistAvailabilityNote(artist, viewer)].filter(Boolean).join(' · ');
}
