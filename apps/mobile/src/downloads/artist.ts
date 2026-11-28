import { ApiError } from '@squirmy/client-core';
import { ArtistSummary, type AlbumSummary, type TrackSummary } from '@squirmy/contracts';
import type { Api } from '../account/AccountProvider';
import { appearsOnKey, isArtistSectionKey, releaseGroups } from '../data/artists';
import { loadRest, uniqueTracks } from '../library/loadAll';

const pageSize = 200;
const albumBatch = 4;

/** Read the full discography, and only the artist's own recordings on appearances. */
export async function artistDownload(catalog: Pick<Api['catalog'], 'artist' | 'artistReleases' | 'album'>, id: string) {
  const detail = await catalog.artist(id);
  const albums = new Map<string, { album: AlbumSummary; appearance: boolean }>();
  for (const group of releaseGroups(detail)) {
    const { key } = group;
    let releases = group.albums;
    if (group.paged && group.total > releases.length && isArtistSectionKey(key)) {
      const first = await catalog.artistReleases(detail.id, { section: key, limit: pageSize });
      releases = await loadRest(first.items, first.nextCursor,
        (cursor, limit) => catalog.artistReleases(detail.id, { section: key, cursor, limit }), Infinity);
    }
    for (const album of releases) {
      if (album.ownedTrackCount > 0 && !albums.has(album.id)) albums.set(album.id, { album, appearance: key === appearsOnKey });
    }
  }

  const owned = [...albums.values()];
  const tracks: TrackSummary[] = [];
  for (let start = 0; start < owned.length; start += albumBatch) {
    const batch = await Promise.all(owned.slice(start, start + albumBatch).map(async ({ album, appearance }) => {
      try {
        const page = await catalog.album(album.id);
        return page.discs.flatMap(disc => disc.tracks).filter(track => track.availability === 'server'
          && (!appearance || track.artists.some(artist => artist.id === detail.id)));
      } catch (error) {
        // A release removed between the two reads no longer has anything to download.
        if (error instanceof ApiError && error.status === 404) return [];
        throw error;
      }
    }));
    tracks.push(...batch.flat());
  }
  return { artist: ArtistSummary.parse(detail), tracks: uniqueTracks(tracks) };
}
