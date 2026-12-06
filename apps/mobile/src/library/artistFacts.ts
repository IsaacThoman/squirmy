import { artistAvailabilityNote, type Viewer } from '@squirmy/client-core';
import type { ArtistDetail, ArtistSectionKey } from '@squirmy/contracts';

/**
 * The line under an artist's name, on the phone and the TV: what tells them apart from others
 * of the same name ("60s band from the UK"), two genres, and for someone who may not fetch
 * music how much of their discography plays, as on web. A blocked artist says so first.
 */
export function artistFacts(artist: Pick<ArtistDetail, 'disambiguation' | 'genres' | 'releaseCount' | 'ownedReleaseCount'>, {
  blocked, placeholder, viewer,
}: { blocked: boolean; placeholder: boolean; viewer: Viewer | null | undefined }): string {
  return [blocked && 'Blocked', artist.disambiguation, ...artist.genres.slice(0, 2), !placeholder && artistAvailabilityNote(artist, viewer)].filter(Boolean).join(' · ');
}

/** How each kind of the artist's own releases is counted, in one and in many. Appears On is others' releases. */
const releaseNouns: Partial<Record<ArtistSectionKey, readonly [string, string]>> = {
  album: ['album', 'albums'], mixtape: ['mixtape', 'mixtapes'], ep: ['EP', 'EPs'], single: ['single', 'singles'],
  live: ['live album', 'live albums'], compilation: ['compilation', 'compilations'], soundtrack: ['soundtrack', 'soundtracks'],
};

/** Kinds counted on the line, at most: a long line wraps under a phone's banner. */
const summaryKinds = 3;

/**
 * The phone's line under an artist's facts: the artist's own releases by kind, in the page's
 * order ("4 albums · 1 EP · 3 singles"), the first three kinds of them. Null with none.
 */
export function releaseSummary(artist: { sections: readonly Pick<ArtistDetail['sections'][number], 'key' | 'total'>[] }): string | null {
  const parts = artist.sections.flatMap(section => {
    const noun = releaseNouns[section.key];
    return noun && section.total > 0 ? [`${section.total.toLocaleString('en-US')} ${section.total === 1 ? noun[0] : noun[1]}`] : [];
  });
  return parts.length ? parts.slice(0, summaryKinds).join(' · ') : null;
}
