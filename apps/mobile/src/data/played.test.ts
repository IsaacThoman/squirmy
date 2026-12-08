import { JUMP_BACK_IN } from '@squirmy/client-core';
import {
  queryKeys, type AlbumDetail, type AlbumSummary, type HomeResponse, type LibraryItem, type Page, type PlaylistSummary,
} from '@squirmy/contracts';
import { QueryClient, type InfiniteData } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { attachLibraryStore } from '../library-store/registry';
import { markPlayedOptimistically } from './played';

const album = (id: string): AlbumSummary => ({
  id, mbid: null, title: `Album ${id}`, artistCredit: 'Artist', artists: [], year: 2024, type: 'album',
  artwork: null, availability: 'full', trackCount: 8, ownedTrackCount: 8,
});

const playlist = (id: string): PlaylistSummary => ({
  id, name: `Playlist ${id}`, description: null, ownerId: 'u1', ownerName: 'User', isPublic: false,
  trackCount: 4, durationMs: 400_000, artworks: [], updatedAt: '2026-12-01T00:00:00.000Z', smart: false,
});

describe('markPlayedOptimistically (mobile)', () => {
  it('updates LibraryStore, cached libraryItems (played), and Home Jump back in while preserving updatedAt', () => {
    const queryClient = new QueryClient();
    const markPlayed = vi.fn();
    const freshAlbum = album('a3');
    const detach = attachLibraryStore(queryClient, {
      patch: () => undefined,
      covers: () => false,
      markPlayed,
      homeItem: played => (played.kind === 'album' && played.id === 'a3' ? { kind: 'album', album: freshAlbum } : undefined),
    });

    const libraryKey = [...queryKeys.libraryItems(), 'played'];
    queryClient.setQueryData<InfiniteData<Page<LibraryItem>>>(libraryKey, {
      pages: [{
        items: [
          { kind: 'playlist', playlist: playlist('p-pin'), playedAt: null, pinned: true },
          { kind: 'album', album: album('a1'), playedAt: null, pinned: false },
          { kind: 'album', album: freshAlbum, playedAt: null, pinned: false },
        ],
        nextCursor: null,
      }],
      pageParams: [undefined],
    }, { updatedAt: 1000 });

    queryClient.setQueryData<HomeResponse>(queryKeys.home(), {
      sections: [{
        kind: 'items',
        id: JUMP_BACK_IN,
        title: 'Jump back in',
        items: [{ kind: 'album', album: album('a1') }],
      }],
    }, { updatedAt: 2000 });

    const context = { type: 'album' as const, id: 'a3', title: 'Album a3' };
    markPlayedOptimistically(queryClient, context, () => Date.UTC(2026, 11, 8));

    expect(markPlayed).toHaveBeenCalledWith(context);
    const library = queryClient.getQueryData<InfiniteData<Page<LibraryItem>>>(libraryKey)!;
    expect(library.pages[0]!.items.map(item => (item.kind === 'album' ? item.album.id : item.kind === 'playlist' ? item.playlist.id : item.kind)))
      .toEqual(['p-pin', 'a3', 'a1']);
    expect(queryClient.getQueryState(libraryKey)?.dataUpdatedAt).toBe(1000);

    const home = queryClient.getQueryData<HomeResponse>(queryKeys.home())!;
    expect(home.sections[0]).toMatchObject({
      id: JUMP_BACK_IN,
      items: [{ kind: 'album', album: { id: 'a3' } }, { kind: 'album', album: { id: 'a1' } }],
    });
    expect(queryClient.getQueryState(queryKeys.home())?.dataUpdatedAt).toBe(2000);
    detach();
  });

  it('resolves a cached album detail page into a stripped summary for Home Jump back in', () => {
    const queryClient = new QueryClient();
    const detail: AlbumDetail = {
      ...album('a9'),
      releaseDate: null, genres: [], description: null, label: null, durationMs: 0, discs: [],
      liked: false, wanted: false, library: null, versions: [], moreBy: null, ownedVersions: [], versionId: null,
    };
    queryClient.setQueryData(queryKeys.album('a9'), detail);
    queryClient.setQueryData<HomeResponse>(queryKeys.home(), {
      sections: [{ kind: 'items', id: JUMP_BACK_IN, title: 'Jump back in', items: [{ kind: 'liked' }] }],
    });

    markPlayedOptimistically(queryClient, { type: 'album', id: 'a9', title: 'Album a9' });

    const home = queryClient.getQueryData<HomeResponse>(queryKeys.home())!;
    const first = home.sections[0]!.kind === 'items' ? home.sections[0]!.items[0] : undefined;
    expect(first).toEqual({ kind: 'album', album: { ...album('a9'), liked: false } });
    expect(first && first.kind === 'album' && 'discs' in first.album).toBe(false);
  });
});
