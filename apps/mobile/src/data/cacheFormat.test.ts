import { QueryClient, type DehydratedState } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { dataSerialiser, decodeSaved, encodeSaved, hydrateSaved, serialiseQueries } from './cacheFormat';

const hour = 3600_000;
const now = 100 * hour;

function query(queryKey: unknown[], data: unknown, dataUpdatedAt = now) {
  return { queryKey, queryHash: JSON.stringify(queryKey), state: { data, dataUpdatedAt, status: 'success' } } as unknown as DehydratedState['queries'][number];
}

const state = (...queries: DehydratedState['queries']): DehydratedState => ({ queries, mutations: [] });
const keysOf = (lines: string[]) => lines.map(line => (JSON.parse(line) as { queryKey: unknown[] }).queryKey);
const limits = { maxQueryLength: 300, maxPagesLength: 500 };

describe('serialiseQueries', () => {
  it('keeps lists apart from detail pages, the most recent pages first', () => {
    const { lists, pages } = serialiseQueries(state(
      query(['album', 'a'], {}, now - 2 * hour),
      query(['home'], { sections: [] }),
      query(['artist', 'b'], {}, now - hour),
      query(['playlists', 'list'], { pages: [], pageParams: [] }),
    ), limits);
    expect(keysOf(lists)).toEqual([['home'], ['playlists', 'list']]);
    expect(keysOf(pages)).toEqual([['artist', 'b'], ['album', 'a']]);
  });

  it('leaves out a query too large to read back quickly', () => {
    const { lists, pages } = serialiseQueries(state(
      query(['artist', 'huge'], { albums: 'x'.repeat(300) }),
      query(['library', 'albums'], { items: 'x'.repeat(300) }),
      query(['album', 'small'], {}),
    ), limits);
    expect(lists).toEqual([]);
    expect(keysOf(pages)).toEqual([['album', 'small']]);
  });

  it('keeps detail pages only up to their total size', () => {
    const page = (id: string, age: number) => query(['album', id], { title: 'x'.repeat(100) }, now - age);
    const { pages } = serialiseQueries(state(page('old', 3 * hour), page('new', hour), page('mid', 2 * hour)), limits);
    expect(keysOf(pages)).toEqual([['album', 'new'], ['album', 'mid']]);
  });
});

describe('dataSerialiser', () => {
  const big = { pages: [{ items: ['a', '$&'] }, { items: ['b'] }], pageParams: [null, 'cursor'] };
  const queries = () => state(
    query(['home'], { sections: [{ title: 'Jump back in $1' }] }),
    query(['library', 'items'], big),
    query(['album', 'a'], null),
    query(['playlists', 'list'], { pages: [], pageParams: [] }),
  );

  it('writes what plain JSON would', () => {
    const plain = serialiseQueries(queries(), limits);
    const remembered = serialiseQueries(queries(), limits, dataSerialiser());
    expect(remembered).toEqual(plain);
    expect(remembered.lists.map(line => JSON.parse(line) as unknown)).toEqual(plain.lists.map(line => JSON.parse(line) as unknown));
  });

  it('serialises data once while it stays the same object', () => {
    const serialise = dataSerialiser();
    const saved = queries();
    const first = serialiseQueries(saved, limits, serialise);
    const stringify = vi.spyOn(JSON, 'stringify');
    const second = serialiseQueries(saved, limits, serialise);
    const dataCalls = stringify.mock.calls.filter(([value]) => value === saved.queries[0]!.state.data || value === big.pages[0]);
    stringify.mockRestore();
    expect(second).toEqual(first);
    expect(dataCalls).toEqual([]);
  });

  it('reuses the pages of a paged list as more are loaded', () => {
    const serialise = dataSerialiser();
    const page = { items: ['a'] };
    serialise({ pages: [page], pageParams: [null] });
    const stringify = vi.spyOn(JSON, 'stringify');
    const json = serialise({ pages: [page, { items: ['b'] }], pageParams: [null, 'c'] });
    const pageCalls = stringify.mock.calls.filter(([value]) => value === page);
    stringify.mockRestore();
    expect(pageCalls).toEqual([]);
    expect(JSON.parse(json!)).toEqual({ pages: [{ items: ['a'] }, { items: ['b'] }], pageParams: [null, 'c'] });
  });
});

describe('encodeSaved and decodeSaved', () => {
  const lines = [JSON.stringify(query(['home'], { text: 'two\nlines' }))];

  it('reads back what was saved for the same account', () => {
    const saved = encodeSaved({ buster: 'me', timestamp: now }, lines);
    expect(decodeSaved(saved, 'me', now + hour, 24 * hour)).toEqual(lines);
    expect(decodeSaved(encodeSaved({ buster: 'me', timestamp: now }, []), 'me', now, hour)).toEqual([]);
  });

  it('refuses another account, an old save and a damaged one', () => {
    const saved = encodeSaved({ buster: 'me', timestamp: now }, lines);
    expect(decodeSaved(saved, 'someone else', now, hour)).toBeUndefined();
    expect(decodeSaved(saved, 'me', now + 2 * hour, hour)).toBeUndefined();
    expect(decodeSaved('{"buster":', 'me', now, hour)).toBeUndefined();
  });
});

describe('hydrateSaved', () => {
  it('adds a saved query, keeps newer data and skips a damaged line', () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(['album', 'a'], { title: 'fresh' }, { updatedAt: now });
    hydrateSaved(queryClient, JSON.stringify(query(['album', 'a'], { title: 'saved' }, now - hour)));
    hydrateSaved(queryClient, JSON.stringify(query(['home'], { sections: [] }, now - hour)));
    hydrateSaved(queryClient, '{"queryKey":');
    expect(queryClient.getQueryData(['album', 'a'])).toEqual({ title: 'fresh' });
    expect(queryClient.getQueryData(['home'])).toEqual({ sections: [] });
  });
});
