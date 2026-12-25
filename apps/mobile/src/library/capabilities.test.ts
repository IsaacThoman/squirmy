import { describe, expect, it, vi } from 'vitest';

vi.mock('../account/AccountProvider', () => ({}));

import {
  capabilitiesFor, liftPinnedCollections, uniqueCollections, visibleLibraryCategories, visibleSearchFilters, visibleSearchSections,
  type ExternalAccountLike, type ExternalBackendLike,
} from './capabilities';
import type { Collection } from './collections';

const subsonicAccount = (overrides: Partial<ExternalAccountLike> = {}): ExternalAccountLike => ({
  kind: 'subsonic', canDownload: true, serverName: 'Navidrome', ...overrides,
});

const jellyfinAccount = (overrides: Partial<ExternalAccountLike> = {}): ExternalAccountLike => ({
  kind: 'jellyfin', canDownload: true, serverName: 'Jellyfin', ...overrides,
});

const item = (kind: Collection['kind'], key: string, pinned?: boolean): Collection => ({
  key, kind, title: `${kind}-${key}`, subtitle: '', href: `/${kind}/${key}` as never, pinned,
});

describe('capabilitiesFor', () => {
  it('enables the full native feature set when there is no external account', () => {
    expect(capabilitiesFor(undefined, undefined)).toEqual({
      external: false,
      externalKind: null,
      canDownload: true,
      customMixes: true,
      blocks: true,
      sharing: true,
      wantlist: true,
      playlistFolders: true,
      playlistCollaborators: true,
      playlists: true,
      playlistReorderOwnerOnly: false,
      ratings: true,
      formatPicker: true,
      sonicAnalysis: true,
      watch: true,
      similarTrack: true,
      similarAlbum: true,
      similarArtist: true,
      mixSnapshot: true,
      saveMix: true,
      genreRecommendations: true,
      pins: true,
    });
  });

  it.each([['plex', true], ['emby', false]] as const)('respects %s ratings and download policy', (kind, ratings) => {
    const backend: ExternalBackendLike = { userdata: { rate: async () => ({ ok: true }) } };
    expect(capabilitiesFor({ kind, serverName: 'Music', canDownload: false }, backend)).toMatchObject({
      externalKind: kind, ratings, canDownload: false, customMixes: false, watch: false,
    });
  });

  it('gates native-only features and preserves Subsonic capabilities', () => {
    const backend: ExternalBackendLike = {
      catalog: { sonic: async () => ({} as never) },
      userdata: { createPlaylist: async () => ({} as never), rate: async () => ({ ok: true }) },
      radio: { trackMix: async () => ({} as never), albumMix: async () => ({} as never), artistMix: async () => ({} as never) },
    };
    const caps = capabilitiesFor(subsonicAccount({ canDownload: false }), backend);
    expect(caps).toMatchObject({
      external: true,
      externalKind: 'subsonic',
      canDownload: false,
      customMixes: false,
      blocks: false,
      sharing: false,
      wantlist: false,
      playlistFolders: false,
      playlistCollaborators: false,
      playlists: true,
      playlistReorderOwnerOnly: true,
      ratings: true,
      formatPicker: false,
      sonicAnalysis: true,
      watch: false,
      similarTrack: true,
      similarAlbum: true,
      similarArtist: true,
      mixSnapshot: false,
      saveMix: false,
      genreRecommendations: false,
      pins: true,
    });
  });

  it('gates ratings and sonic analysis on Jellyfin while preserving Jellyfin features', () => {
    const backend: ExternalBackendLike = {
      catalog: { genreRecommendations: async () => ({ albums: [] }) },
      userdata: { createPlaylist: async () => ({} as never) },
      radio: { trackMix: async () => ({} as never), albumMix: async () => ({} as never), artistMix: async () => ({} as never) },
    };
    const caps = capabilitiesFor(jellyfinAccount({ canDownload: true }), backend);
    expect(caps).toMatchObject({
      external: true,
      externalKind: 'jellyfin',
      canDownload: true,
      customMixes: false,
      blocks: false,
      sharing: false,
      wantlist: false,
      playlistFolders: false,
      playlistCollaborators: false,
      playlists: true,
      playlistReorderOwnerOnly: false,
      ratings: false,
      formatPicker: false,
      sonicAnalysis: false,
      watch: false,
      similarTrack: true,
      similarAlbum: true,
      similarArtist: true,
      mixSnapshot: false,
      saveMix: false,
      genreRecommendations: true,
      pins: true,
    });
  });

  it('hides optional similar songs and playlist actions when an external backend omits them', () => {
    const caps = capabilitiesFor(subsonicAccount(), { catalog: {}, userdata: {}, radio: {} });
    expect(caps.playlists).toBe(false);
    expect(caps.ratings).toBe(false);
    expect(caps.similarTrack).toBe(false);
    expect(caps.similarAlbum).toBe(false);
    expect(caps.similarArtist).toBe(false);
    expect(caps.sonicAnalysis).toBe(false);
  });
});

describe('visible categories and search scopes', () => {
  it('omits Mixes on external accounts', () => {
    expect(visibleLibraryCategories({ customMixes: true })).toEqual(['Library', 'Playlists', 'Mixes', 'Albums', 'Artists', 'Songs']);
    expect(visibleLibraryCategories({ customMixes: false })).toEqual(['Library', 'Playlists', 'Albums', 'Artists', 'Songs']);
  });

  it('omits native-only mix, lyrics and credits search kinds on external accounts', () => {
    expect(visibleSearchFilters({ external: false })).toEqual(['all', 'track', 'album', 'artist', 'playlist', 'mix', 'lyrics', 'credits']);
    expect(visibleSearchFilters({ external: true })).toEqual(['all', 'track', 'album', 'artist', 'playlist']);
    expect(visibleSearchSections({ external: false })).toHaveLength(2);
    expect(visibleSearchSections({ external: false }, { titleCase: true })[1]?.title).toBe('Words in Songs');
    expect(visibleSearchSections({ external: true })).toEqual([{ options: ['all', 'track', 'album', 'artist', 'playlist'] }]);
    expect(visibleSearchSections({ external: true }, { titleCase: true })).toEqual([{ options: ['all', 'track', 'album', 'artist', 'playlist'] }]);
  });
});

describe('paged collection combining', () => {
  it('deduplicates collections by kind and key, keeping the first occurrence', () => {
    const first = item('album', 'a1', true);
    const duplicate = item('album', 'a1', false);
    const sameKeyOtherKind = item('artist', 'a1', false);
    const second = item('album', 'a2', false);
    expect(uniqueCollections([first, second, duplicate, sameKeyOtherKind])).toEqual([first, second, sameKeyOtherKind]);
  });

  it('lifts pinned collections from later pages ahead of unpinned ones in stable order', () => {
    const p1 = item('liked', 'liked', true);
    const a1 = item('album', 'a1', false);
    const a2 = item('album', 'a2', false);
    const p2 = item('album', 'a3', true);
    const a4 = item('artist', 'ar1', false);
    expect(liftPinnedCollections([p1, a1, a2, p2, a4])).toEqual([p1, p2, a1, a2, a4]);

    const alreadyOrdered = [p1, p2, a1];
    expect(liftPinnedCollections(alreadyOrdered)).toBe(alreadyOrdered);
  });
});
