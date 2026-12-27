import type { AlbumSummary, ArtistDetail, ArtistSectionKey, ArtistSummary } from '@squirmy/contracts';
import { ARTIST_SECTION_KEYS } from '@squirmy/contracts/runtime';
import { findCached } from './albums';

/** How long an artist page the server is still filling in (`detailPending`) keeps asking for more (`useFollowPending`). */
export const pendingArtistFollowMs = 2 * 60_000;

function isArtistSummary(value: object, id: string): value is ArtistSummary {
  // An album or a track has an `artistCredit`; an artist is the object with this id and none.
  return (value as { id?: unknown }).id === id && 'name' in value && 'image' in value && !('artistCredit' in value);
}

/**
 * The artist as a list already on the phone showed it (a search result, Home, a library
 * page, an album's credits), so the page can draw its header at once; the first answer for
 * an artist the server has not filled in yet takes seconds.
 */
export function findArtistSummary(cached: readonly unknown[], id: string): ArtistSummary | undefined {
  return findCached(cached, (value): value is ArtistSummary => isArtistSummary(value, id), id);
}

/** An artist page to show while the real one loads: the summary, with nothing under it yet. */
export function artistPlaceholder(artist: ArtistSummary): ArtistDetail {
  return {
    ...artist, sortName: null, disambiguation: null, bio: null, bioUrl: null, genres: [], liked: false,
    topTracks: [], sections: [], releaseCount: 0, ownedReleaseCount: 0, similar: [],
  };
}

/**
 * One heading of an artist's discography: one of the server's sections. `albums` is what the
 * page shows; `total` how many there are in all, the rest of which `GET /artists/:id/releases` pages.
 */
export type ReleaseGroup = { key: ArtistSectionKey; title: string; albums: readonly AlbumSummary[]; total: number };

export const appearsOnKey = 'appears_on';

/** Headings in the app's words. */
const sectionTitles: Record<ArtistSectionKey, string> = {
  album: 'Albums', mixtape: 'Mixtapes', ep: 'EPs', single: 'Singles', live: 'Live Albums', compilation: 'Compilations',
  soundtrack: 'Soundtracks', other: 'Other Releases', appears_on: 'Appears On',
};

export function isArtistSectionKey(key: string): key is ArtistSectionKey {
  return (ARTIST_SECTION_KEYS as readonly string[]).includes(key);
}

/** The artist's releases under the server's headings (`sections`: the first few of each, with a count), empty headings left out. */
export function releaseGroups(artist: Pick<ArtistDetail, 'sections'>): ReleaseGroup[] {
  return artist.sections.filter(section => section.items.length).map(section => ({
    key: section.key, title: sectionTitles[section.key], albums: section.items, total: Math.max(section.total, section.items.length),
  }));
}
