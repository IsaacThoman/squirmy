import { cachedInLibrary, planChanges } from '@squirmy/client-core';
import { queryKeys, type EntityChange } from '@squirmy/contracts';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { applyChanges, cachedAnswers, EntityChangeBatch } from './changes';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const row = (n: number) => ({ id: id(n), title: `Song ${n}`, availability: 'on_demand', liked: false, inLibrary: false });

describe('EntityChangeBatch', () => {
  it('ignores just the superseded heart and its membership, keeping independent and remote changes', () => {
    const client = new QueryClient();
    const key = queryKeys.artist(id(1));
    client.setQueryData(key, { id: id(1), liked: true, inLibrary: true, blocked: false });
    const applied = vi.fn();
    const batch = new EntityChangeBatch(client, vi.fn(), applied, 100, () => true);
    const heart = { kind: 'patch', entity: 'artist', id: id(1), fields: { liked: false, inLibrary: false, blocked: true } } as const;
    batch.add({ own: true, changes: [heart] });
    batch.run();
    expect(client.getQueryData(key)).toMatchObject({ liked: true, inLibrary: true, blocked: true });
    batch.add({ own: true, changes: [{ ...heart, fields: { inLibrary: false } }] });
    batch.run();
    expect(client.getQueryData(key)).toMatchObject({ liked: true, inLibrary: false });
    batch.add({ own: false, changes: [{ ...heart, fields: { liked: false, inLibrary: true } }] });
    batch.run();
    expect(client.getQueryData(key)).toMatchObject({ liked: false, inLibrary: true });
    expect(applied).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      remoteLikes: [expect.objectContaining({ id: id(1), fields: { liked: false, inLibrary: true } })],
    }));
  });
});

describe('applyChanges', () => {
  it('patches rows in place without fetching or reordering, keeping when the data was loaded', () => {
    const client = new QueryClient();
    const search = [...queryKeys.search(), 'catalog', 'radiohead'];
    client.setQueryData(search, { tracks: [row(1), row(2), row(3)] }, { updatedAt: 1000 });
    const fetch = vi.spyOn(client, 'invalidateQueries');
    const changes: EntityChange[] = [
      { kind: 'availability', tracks: [{ id: id(2), availability: 'none' }], albums: [] },
      { kind: 'patch', entity: 'track', id: id(3), fields: { liked: true, inLibrary: true } },
    ];
    applyChanges(client, planChanges(changes), { own: false });
    const data = client.getQueryData<{ tracks: ReturnType<typeof row>[] }>(search)!;
    expect(data.tracks.map(track => track.id)).toEqual([id(1), id(2), id(3)]);
    expect(data.tracks[1]).toMatchObject({ availability: 'none' });
    expect(data.tracks[2]).toMatchObject({ liked: true, inLibrary: true });
    expect(client.getQueryState(search)!.dataUpdatedAt).toBe(1000);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reuses untouched page indexes across patches and updates every matching page and cursor', () => {
    const client = new QueryClient();
    const key = ['custom', 'feed'];
    const items = [row(1)];
    const read = vi.fn(() => items);
    const first = { get items() { return read(); } };
    const source = {
      pages: [first, { items: [row(2)] }, { items: [row(2)] }],
      pageParams: [undefined, { after: row(2) }, undefined],
    };
    client.setQueryData(key, source, { updatedAt: 56 });
    const set = (liked: boolean) => applyChanges(client, planChanges([
      { kind: 'patch', entity: 'track', id: id(2), fields: { liked, inLibrary: liked } },
    ]), { own: false });
    set(true);
    expect(read).toHaveBeenCalled();
    const data = client.getQueryData<typeof source>(key)!;
    expect(data.pages[0]).toBe(first);
    expect(data.pages.slice(1).map(page => page.items[0]?.liked)).toEqual([true, true]);
    expect(data.pageParams[1]?.after.liked).toBe(true);
    expect(client.getQueryState(key)?.dataUpdatedAt).toBe(56);
    read.mockClear();
    expect(cachedInLibrary(cachedAnswers(client), id(2))).toBe(true);
    set(false);
    expect(read).not.toHaveBeenCalled();
    expect(cachedInLibrary(cachedAnswers(client), id(2))).toBe(false);
  });

  it('keeps the first matching answer in order, including page parameters and custom metadata', () => {
    const client = new QueryClient();
    const key = ['custom', 'shelf'];
    const pageParams = [{ cursor: { ...row(1), inLibrary: true } }, null];
    const pages = [{ items: [row(1)] }, { items: [row(2)] }];
    client.setQueryData(key, { pageParams, pages });
    expect(cachedInLibrary(cachedAnswers(client), id(1))).toBe(true);

    const extra = { featured: row(3), pages, pageParams };
    client.setQueryData(key, extra);
    expect(cachedInLibrary(cachedAnswers(client), id(3))).toBe(false);
    applyChanges(client, planChanges([
      { kind: 'patch', entity: 'track', id: id(3), fields: { inLibrary: true } },
    ]), { own: true });
    expect(client.getQueryData<typeof extra>(key)?.featured.inLibrary).toBe(true);
    client.clear();
    client.setQueryData(key, { pages, pageParams });
    expect(cachedInLibrary(cachedAnswers(client), id(1))).toBe(false);
    expect(cachedInLibrary(cachedAnswers(client), id(3))).toBeUndefined();
  });

  it('refetches the page of an updated entity, only marking it stale for a change made here', () => {
    const client = new QueryClient();
    const fetch = vi.spyOn(client, 'invalidateQueries');
    const changes: EntityChange[] = [{ kind: 'updated', entity: 'album', ids: [id(9)] }];
    applyChanges(client, planChanges(changes), { own: false });
    expect(fetch).toHaveBeenLastCalledWith({ queryKey: queryKeys.album(id(9)), refetchType: 'active' });
    applyChanges(client, planChanges(changes), { own: true });
    expect(fetch).toHaveBeenLastCalledWith({ queryKey: queryKeys.album(id(9)), refetchType: 'none' });

    const refetch = vi.fn();
    applyChanges(client, planChanges(changes), { own: false, refetch });
    expect(refetch).toHaveBeenCalledExactlyOnceWith([queryKeys.album(id(9))]);
  });

  it('drops the old copy of a playlist deleted on another device', async () => {
    const client = new QueryClient();
    client.setQueryData(queryKeys.playlist(id(5)), { id: id(5), name: 'Gone', items: [] });
    applyChanges(client, planChanges([{ kind: 'deleted', entity: 'playlist', ids: [id(5)] }]), { own: false });
    expect(client.getQueryData(queryKeys.playlist(id(5)))).toBeUndefined();
  });
});
