// @vitest-environment jsdom
import { JUMP_BACK_IN } from '@squirmy/client-core';
import { queryKeys, type HomeItem, type HomeResponse, type LibraryItem, type PlaybackContext } from '@squirmy/contracts';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installPlayedOrdering, markPlayedOptimistically } from '../data/played';
import { pinnedFirst } from '../library/playlistFolders';
import { createScreenShown, ScreenShownContext } from '../screenVisibility';
import { LibraryStoreContext, useStoredLibraryItems } from './hooks';
import { attachLibraryStore } from './registry';
import { LibraryStore } from './store';
import { album, artist, changes, id, library, LIKED_SONGS_ID, mix, page, playlist } from './testRows';

function itemId(item: LibraryItem | HomeItem): string {
  switch (item.kind) {
    case 'album': return item.album.id;
    case 'artist': return item.artist.id;
    case 'playlist': return item.playlist.id;
    case 'mix': return item.mix.id;
    case 'liked': return LIKED_SONGS_ID;
  }
}

function CoveredLibrary({ kind }: { kind: LibraryItem['kind'] }) {
  const items = useStoredLibraryItems('played', true) ?? [];
  const keys = items.map(itemId);
  const collectionKind = kind === 'liked' ? 'playlist' : kind;
  const peers = items.filter(item => item.kind === collectionKind || (collectionKind === 'playlist' && item.kind === 'liked'));
  const category = collectionKind === 'playlist' || collectionKind === 'mix'
    ? pinnedFirst([...peers].reverse().map(item => ({ key: itemId(item) })), new Set(), new Map(keys.map((key, index) => [key, index]))).map(item => item.key)
    : peers.map(itemId);
  return <><output id="all">{keys.join(',')}</output><output id="category">{category.join(',')}</output></>;
}

function CoveredHome() {
  const { data } = useQuery<HomeResponse>({ queryKey: queryKeys.home(), enabled: false });
  const section = data?.sections[0];
  return <output id="home">{section?.kind === 'items' ? section.items.map(itemId).join(',') : ''}</output>;
}

describe('play ordering with the source screen still covered', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(['album', 'artist', 'playlist', 'mix', 'liked'] as const)('updates the mounted %s lists and Home before the cover is removed', async kind => {
    const target = kind === 'liked' ? LIKED_SONGS_ID : id(`${kind}2`);
    const initialOrder = ['album', 'artist', 'playlist', 'mix'].flatMap(type => [id(`${type}1`), id(`${type}2`)]);
    initialOrder.push(LIKED_SONGS_ID);
    const nextOrder = [target, ...initialOrder.filter(key => key !== target)];
    const snapshot = page({
      library: library(initialOrder),
      albums: [album('album1', []), album('album2', [])],
      artists: [artist('artist1'), artist('artist2')],
      playlists: [playlist('playlist1', []), playlist('playlist2', [])],
      mixes: [mix('mix1', []), mix('mix2', [], { custom: true })],
    });
    const at = '2026-12-08T00:00:00.000Z';
    const store = new LibraryStore({
      snapshot: async () => snapshot,
      changes: async () => changes({ library: { hash: 'confirmed', order: { played: nextOrder }, playedAt: { [target]: at } } }),
      tracks: async () => ({ tracks: [] }),
      rows: async () => ({ tracks: [], albums: [], artists: [], playlists: [], mixes: [] }),
    }, {
      load: async index => { index.addSnapshotPage(snapshot); return true; },
      save: async () => {}, replace: async () => {}, remove: async () => {},
    });
    await store.start();
    const client = new QueryClient();
    installPlayedOrdering(client);
    const detach = attachLibraryStore(client, store);
    const first = store.homeItem({ kind: 'album', id: id('album1') })!;
    client.setQueryData<HomeResponse>(queryKeys.home(), {
      sections: [{ id: JUMP_BACK_IN, kind: 'items', title: 'Jump back in', items: [first] }],
    });
    const context: PlaybackContext = { type: kind, id: kind === 'liked' ? null : target, title: 'Collection' };
    const covered = createScreenShown(false);
    const host = document.createElement('div');
    const root = createRoot(host);
    const firstIn = (selector: string) => host.querySelector(selector)?.textContent?.split(',')[0];

    try {
      await act(() => root.render(<QueryClientProvider client={client}><LibraryStoreContext value={store}>
        <ScreenShownContext value={covered}><CoveredLibrary kind={kind} /><CoveredHome /></ScreenShownContext>
        <article id="detail">Open collection</article>
      </LibraryStoreContext></QueryClientProvider>));
      expect(firstIn('#all')).toBe(id('album1'));
      expect(firstIn('#home')).toBe(id('album1'));

      let settle: ((ok: boolean) => void) | undefined;
      await act(async () => {
        settle = markPlayedOptimistically(client, context, () => Date.parse(at));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(covered.shown).toBe(false);
      expect(host.querySelector('#detail')?.textContent).toBe('Open collection');
      expect(firstIn('#all')).toBe(target);
      expect(firstIn('#category')).toBe(target);
      expect(firstIn('#home')).toBe(target);

      await act(async () => {
        settle?.(true);
        await store.pull();
        await client.fetchQuery({ queryKey: queryKeys.home(), queryFn: async () => ({
          sections: [{ id: JUMP_BACK_IN, kind: 'items', title: 'Jump back in', items: [store.homeItem({ kind, id: target })!, first] }],
        } satisfies HomeResponse) });
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(firstIn('#all')).toBe(target);
      expect(firstIn('#category')).toBe(target);
      expect(firstIn('#home')).toBe(target);
    } finally {
      await act(() => root.unmount());
      detach();
      store.stop();
      client.clear();
    }
  });
});
