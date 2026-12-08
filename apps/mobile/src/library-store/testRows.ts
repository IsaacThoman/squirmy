import {
  LIKED_SONGS_ID, syncTrackKey, type SyncAlbum, type SyncArtist, type SyncChanges, type SyncLibrary, type SyncMix, type SyncPlaylist, type SyncSnapshotPage, type TrackSummary,
} from '@squirmy/contracts';

/** A UUID-shaped id from a short name, so fixtures read well and still match `Id`. */
export const id = (name: string) => `00000000-0000-4000-8000-${name.padStart(12, '0').slice(-12)}`;

export function track(name: string, album: string | null, extra: Partial<TrackSummary> = {}): TrackSummary {
  return {
    id: id(name), mbid: null, title: `Song ${name}`, artistCredit: 'Mira Vale', artists: [{ id: id('a1'), name: 'Mira Vale' }],
    durationMs: 4000, album: album ? { id: id(album), title: `Album ${album}`, artwork: null } : null, disc: 1, position: 1,
    availability: 'server', liked: false, explicit: null, hasLyrics: false, inLibrary: true, rating: null, blocked: false, ...extra,
  };
}

export function album(name: string, tracks: readonly TrackSummary[], extra: Partial<SyncAlbum> = {}): SyncAlbum {
  return {
    id: id(name), mbid: null, title: `Album ${name}`, artistCredit: 'Mira Vale', artists: [{ id: id('a1'), name: 'Mira Vale' }], year: 2020,
    type: 'album', artwork: null, availability: 'full', trackCount: tracks.length, ownedTrackCount: tracks.length, releaseDate: '2020-01-01',
    genres: [], description: null, label: null, durationMs: tracks.length * 4000, liked: true, wanted: false, library: 'saved',
    ownedVersions: [], versionId: null,
    discs: [{ disc: 1, title: null, tracks: tracks.map((one, index) => ({ key: syncTrackKey(one), position: index + 1 })) }],
    ...extra,
  };
}

export function artist(name: string): SyncArtist {
  return { id: id(name), mbid: null, name: `Artist ${name}`, image: null, inLibrary: true, blocked: false, liked: false };
}

export function playlist(name: string, tracks: readonly TrackSummary[], extra: Partial<SyncPlaylist> = {}): SyncPlaylist {
  return {
    id: id(name), name: `Playlist ${name}`, description: null, ownerId: id('u1'), ownerName: 'bench', isPublic: false,
    trackCount: tracks.length, durationMs: tracks.length * 4000, artworks: [], updatedAt: '2026-11-30T10:00:00.000Z', smart: false, rules: null,
    items: tracks.map((one, index) => ({ itemId: id(`i${name}${index}`), addedAt: '2026-11-30T10:00:00.000Z', key: syncTrackKey(one) })),
    ...extra,
  };
}

export function mix(name: string, tracks: readonly TrackSummary[], extra: Partial<SyncMix> = {}): SyncMix {
  return {
    id: id(name), name: `Mix ${name}`, description: 'Mira Vale', artworks: [], trackCount: tracks.length,
    durationMs: tracks.length * 4000, generatedAt: '2026-11-30T10:00:00.000Z', seed: null, liked: true,
    tracks: tracks.map(syncTrackKey),
    ...extra,
  };
}

/** The Library holding `ids`, `pins` (some of them) first and left out of the orders, as the server sends it. */
export function library(ids: string[], pins: string[] = []): SyncLibrary {
  const listed = ids.filter(one => !pins.includes(one));
  const order = { played: listed, recent: listed, title: listed, artist: listed, year: listed };
  return { hash: ids.join(',').slice(0, 22) || 'empty', pins, order, playedAt: {} };
}

export function page(extra: Partial<SyncSnapshotPage>): SyncSnapshotPage {
  return { seq: '10', library: null, albums: [], artists: [], playlists: [], mixes: [], likes: [], tracks: [], nextCursor: null, ...extra };
}

export function changes(extra: Partial<SyncChanges>): SyncChanges {
  return {
    seq: '11', resync: false, albums: [], removedAlbums: [], artists: [], removedArtists: [], playlists: [], removedPlaylists: [],
    mixes: [], removedMixes: [], tracks: [], likes: [], liked: null, library: null, ...extra,
  };
}

export { LIKED_SONGS_ID };
