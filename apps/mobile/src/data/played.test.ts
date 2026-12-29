import { JUMP_BACK_IN } from '@squirmy/client-core';
import {
  queryKeys, type AlbumDetail, type AlbumSummary, type HomeResponse, type LibraryItem, type MixDiscoverResponse, type Page, type PlaylistSummary,
} from '@squirmy/contracts';
import { QueryClient, type InfiniteData } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { attachLibraryStore } from '../library-store/registry';
import { installPlayedOrdering, markPlayedOptimistically } from './played';

const album = (id: string): AlbumSummary => ({
  id, mbid: null, title: `Album ${id}`, artistCredit: 'Artist', artists: [], year: 2024, type: 'album',
  artwork: null, availability: 'full', trackCount: 8, ownedTrackCount: 8,
});

const playlist = (id: string): PlaylistSummary => ({
  id, name: `Playlist ${id}`, description: null, ownerId: 'u1', ownerName: 'User', isPublic: false,
  trackCount: 4, durationMs: 400_000, artworks: [], updatedAt: '2026-12-01T00:00:00.000Z',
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

    expect(markPlayed).toHaveBeenCalledWith({ context, at: '2026-12-08T00:00:00.000Z' });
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

  it('keeps the covered Home and HTTP fallback Library ordered through older reads and the server echo', async () => {
    const client = new QueryClient();
    installPlayedOrdering(client);
    const libraryKey = [...queryKeys.libraryItems(), 'played'];
    const homeKey = queryKeys.home();
    const first = { kind: 'album' as const, album: album('a1') };
    const second = { kind: 'album' as const, album: album('a2') };
    const library = (items: typeof first[], at: string | null = null): InfiniteData<Page<LibraryItem>> => ({
      pages: [{ items: items.map(item => ({ ...item, pinned: false, playedAt: item === second ? at : null })), nextCursor: null }],
      pageParams: [undefined],
    });
    const home = (items: typeof first[]): HomeResponse => ({ sections: [{ kind: 'items', id: JUMP_BACK_IN, title: 'Jump back in', items }] });
    const oldLibrary = library([first, second]);
    const oldHome = home([first, second]);
    client.setQueryData(libraryKey, oldLibrary);
    client.setQueryData(homeKey, oldHome);
    const pendingHome = Promise.withResolvers<HomeResponse>();
    const pendingLibrary = Promise.withResolvers<InfiniteData<Page<LibraryItem>>>();
    const homeRead = client.fetchQuery({ queryKey: homeKey, queryFn: () => pendingHome.promise });
    const libraryRead = client.fetchQuery({ queryKey: libraryKey, queryFn: () => pendingLibrary.promise });

    const at = '2026-12-08T00:00:00.000Z';
    const settle = markPlayedOptimistically(client, { type: 'album', id: second.album.id, title: second.album.title }, () => Date.parse(at))!;
    expect(client.getQueryData(libraryKey)).toEqual(library([second, first], at));
    expect(client.getQueryData(homeKey)).toEqual(home([second, first]));
    pendingHome.resolve(oldHome);
    pendingLibrary.resolve(oldLibrary);
    await Promise.all([homeRead, libraryRead]);
    expect(client.getQueryData(libraryKey)).toEqual(library([second, first], at));
    expect(client.getQueryData(homeKey)).toEqual(home([second, first]));

    settle(true);
    const confirmedAt = '2026-12-09T00:00:00.000Z';
    await Promise.all([
      client.fetchQuery({ queryKey: libraryKey, queryFn: async () => library([second, first], confirmedAt) }),
      client.fetchQuery({ queryKey: homeKey, queryFn: async () => home([second, first]) }),
    ]);
    expect(client.getQueryData(libraryKey)).toEqual(library([second, first], confirmedAt));
    expect(client.getQueryData(homeKey)).toEqual(home([second, first]));
  });

  it('does not inject Home Jump back in sections into mixDiscover queries under the home prefix', async () => {
    const client = new QueryClient();
    installPlayedOrdering(client);
    const playedAlbum = album('a1');
    const detach = attachLibraryStore(client, {
      patch: () => undefined,
      covers: () => false,
      homeItem: played => (played.kind === 'album' && played.id === playedAlbum.id ? { kind: 'album', album: playedAlbum } : undefined),
    });
    const discover: MixDiscoverResponse = {
      sections: [{
        category: 'mood',
        title: 'Moods & vibes',
        items: [{
          id: 'mix-1', name: 'Chill Mix', description: 'Laid-back tracks', artworks: [],
          trackCount: 0, durationMs: 0, generatedAt: '1970-01-01T00:00:00.000Z',
          seed: null, liked: false, custom: false, presetSlug: 'mood:chill', presetCategory: 'mood',
        }],
      }],
      totalCount: 1,
    };

    const settle = markPlayedOptimistically(client, { type: 'album', id: playedAlbum.id, title: playedAlbum.title })!;
    await client.fetchQuery({ queryKey: queryKeys.mixDiscover(), queryFn: async () => discover });
    expect(client.getQueryData(queryKeys.mixDiscover())).toEqual(discover);

    // Even an empty MixDiscoverResponse must not be mistaken for an empty HomeResponse.
    const emptyDiscover: MixDiscoverResponse = { sections: [], totalCount: 0 };
    await client.fetchQuery({ queryKey: queryKeys.mixDiscover(), queryFn: async () => emptyDiscover });
    expect(client.getQueryData(queryKeys.mixDiscover())).toEqual(emptyDiscover);

    settle(true);
    detach();
  });
});
