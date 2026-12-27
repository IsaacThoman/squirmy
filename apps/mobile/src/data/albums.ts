import { entityIds } from '@squirmy/client-core';
import type { AlbumDetail, AlbumSummary, PlaylistDetail, PlaylistSummary } from '@squirmy/contracts';

/** How deep `findAlbumSummary` looks into a cached answer. */
const maxDepth = 5;

/**
 * How long an album page waits for songs the server is still looking up (asking with `wait`,
 * `useFollowPending`) and says it is looking, before it says the songs are late. As on web.
 */
export const trackListWaitMs = 60_000;

/**
 * Whether the server is still looking up an album's songs: it lists none yet and says its
 * detail is pending (`detailPending`). An album the server has only heard of (from search or
 * a discography) comes back like that first; the answers that follow have the songs. The
 * same rule as web's `awaitsTrackList`.
 */
export function awaitsTrackList(album: Pick<AlbumDetail, 'discs' | 'detailPending'> | undefined): boolean {
  return album !== undefined && album.discs.every(disc => !disc.tracks.length) && Boolean(album.detailPending);
}

function isAlbumSummary(value: object, id: string): value is AlbumSummary {
  return (value as { id?: unknown }).id === id && 'artistCredit' in value && 'availability' in value && 'trackCount' in value;
}

/**
 * The album as a list already on the phone showed it (a search result, a library page,
 * Home, an artist's discography), so its page can draw the header at once while the full
 * album loads; the first answer for an album the server has not filled in yet takes seconds.
 */
export function findAlbumSummary(cached: readonly unknown[], id: string): AlbumSummary | undefined {
  return findCached(cached, (value): value is AlbumSummary => isAlbumSummary(value, id), id);
}

/** The first object in cached answers that `matches`, looking `maxDepth` levels deep. */
export function findCached<T>(cached: readonly unknown[], matches: (value: object) => value is T & object, id?: string): T | undefined {
  const visit = (value: unknown, depth: number): T | undefined => {
    if (depth > maxDepth || value === null || typeof value !== 'object') return undefined;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const found = visit(value[i], depth + 1);
        if (found) return found;
      }
      return undefined;
    }
    if (matches(value)) return value as T;
    const record = value as Record<string, unknown>;
    for (const key in record) {
      const found = visit(record[key], depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  for (let i = 0; i < cached.length; i++) {
    const value = cached[i];
    if (id !== undefined && !entityIds(value).has(id)) continue;
    const found = visit(value, 0);
    if (found) return found;
  }
  return undefined;
}

/** An album page to show while the real one loads: the summary, with no songs yet. */
export function albumPlaceholder(album: AlbumSummary): AlbumDetail {
  return {
    ...album, releaseDate: null, genres: [], description: null, label: null, durationMs: 0, discs: [], liked: false, wanted: false,
    library: null, versions: [], moreBy: null, ownedVersions: [], versionId: null,
  };
}

/** A playlist page to show while the real one loads: the summary, with no songs yet. */
export function playlistPlaceholder(playlist: PlaylistSummary): PlaylistDetail {
  return { ...playlist, items: [] };
}
