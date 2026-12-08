import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { forgetScreen, ownQuery, showScreen } from '../screenVisibility';
import { refreshAfterReconnect } from './reconnect';

const pages = (count: number) => ({ pages: Array.from({ length: count }, (_, index) => ({ items: [index] })), pageParams: Array.from({ length: count }, (_, index) => index) });

function setup() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const fetched: string[] = [];
  const watch = (key: string[], data: unknown) => {
    queryClient.setQueryData(key, data);
    return new QueryObserver(queryClient, { queryKey: key, queryFn: () => { fetched.push(key.join('/')); return data; } }).subscribe(() => undefined);
  };
  return { queryClient, fetched, watch };
}

describe('refreshAfterReconnect', () => {
  it('refetches what is on screen, except searches, and marks the rest stale', async () => {
    const { queryClient, fetched, watch } = setup();
    watch(['home'], { sections: [] });
    watch(['search', 'library', 'x'], {});
    queryClient.setQueryData(['album', 'a'], { id: 'a' });
    await refreshAfterReconnect(queryClient);
    expect(fetched).toEqual(['home']);
    expect(queryClient.getQueryState(['album', 'a'])?.isInvalidated).toBe(true);
  });

  it('keeps only the first page of a list that is not on screen, and every page of one that is', async () => {
    const { queryClient, watch } = setup();
    queryClient.setQueryData(['likes', 'track'], pages(3));
    const stop = watch(['library', 'tracks'], pages(2));
    vi.spyOn(queryClient, 'refetchQueries').mockResolvedValue();
    await refreshAfterReconnect(queryClient);
    expect(queryClient.getQueryData(['likes', 'track'])).toEqual(pages(1));
    expect(queryClient.getQueryData(['library', 'tracks'])).toEqual(pages(2));
    stop();
  });

  it('keeps every page of a list a screen behind another still shows', async () => {
    const { queryClient } = setup();
    queryClient.setQueryData(['library', 'albums'], pages(3));
    const release = ownQuery(queryClient.getQueryCache().find({ queryKey: ['library', 'albums'] })!.queryHash, 'behind');
    vi.spyOn(queryClient, 'refetchQueries').mockResolvedValue();
    await refreshAfterReconnect(queryClient);
    expect(queryClient.getQueryData(['library', 'albums'])).toEqual(pages(3));
    expect(queryClient.getQueryState(['library', 'albums'])?.isInvalidated).toBe(true);
    release();
    forgetScreen('behind');
  });

  it('leaves what frozen screens behind others show for them to refetch when they come back', async () => {
    const { queryClient, fetched, watch } = setup();
    const stop = watch(['album', 'a'], { id: 'a' });
    const hash = queryClient.getQueryCache().find({ queryKey: ['album', 'a'] })!.queryHash;
    const release = ownQuery(hash, 'album-screen');
    showScreen(queryClient, 'album-screen', false);
    await refreshAfterReconnect(queryClient);
    expect(fetched).toEqual([]);
    showScreen(queryClient, 'album-screen', true);
    await vi.waitFor(() => expect(fetched).toEqual(['album/a']));
    release();
    forgetScreen('album-screen');
    stop();
  });

  it('hands warm hidden root tab queries to onWarm, skipping searches and covered pages', async () => {
    const { queryClient, fetched, watch } = setup();
    const stopHome = watch(['home'], { sections: [] });
    const stopSearch = watch(['search', 'combined', 'rock'], {});
    const stopCovered = watch(['playlists', 'p1'], { id: 'p1' });
    const releaseHome = ownQuery(queryClient.getQueryCache().find({ queryKey: ['home'] })!.queryHash, 'home-tab');
    const releaseSearch = ownQuery(queryClient.getQueryCache().find({ queryKey: ['search', 'combined', 'rock'] })!.queryHash, 'search-tab');
    const releaseCovered = ownQuery(queryClient.getQueryCache().find({ queryKey: ['playlists', 'p1'] })!.queryHash, 'library-tab');
    showScreen(queryClient, 'home-tab', 'warm');
    showScreen(queryClient, 'search-tab', 'warm');
    showScreen(queryClient, 'library-tab', 'warm');

    const warmKeys: unknown[][] = [];
    await refreshAfterReconnect(queryClient, key => key[0] === 'playlists', queries => warmKeys.push(...queries.map(q => [...q.queryKey])));
    expect(fetched).toEqual([]);
    expect(warmKeys).toEqual([['home']]);

    releaseHome();
    releaseSearch();
    releaseCovered();
    forgetScreen('home-tab');
    forgetScreen('search-tab');
    forgetScreen('library-tab');
    stopHome();
    stopSearch();
    stopCovered();
  });
});
