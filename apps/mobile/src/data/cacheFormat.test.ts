import { QueryClient, type DehydratedState } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { dataSerialiser, decodeSaved, encodeSaved, hydrateSaved, serialiseQueries, withSavedParts } from './cacheFormat';

const hour = 3600_000;
const now = 100 * hour;

function query(queryKey: unknown[], data: unknown, dataUpdatedAt = now) {
  return { queryKey, queryHash: JSON.stringify(queryKey), dehydratedAt: now, state: { data, dataUpdatedAt, status: 'success' } } as unknown as DehydratedState['queries'][number];
}

const state = (...queries: DehydratedState['queries']): DehydratedState => ({ queries, mutations: [] });
const keysOf = (lines: string[]) => lines.map(line => (JSON.parse(line) as { queryKey: unknown[] }).queryKey);
const limits = { maxQueryLength: 300 };
const pageKeys = (pages: { json: string }[]) => keysOf(pages.map(page => page.json));

describe('serialiseQueries', () => {
  it('keeps lists apart from detail pages, each page by its query hash', () => {
    const { lists, pages } = serialiseQueries(state(
      query(['album', 'a'], {}, now - 2 * hour),
      query(['home'], { sections: [] }),
      query(['artist', 'b'], {}, now - hour),
      query(['playlists', 'list'], { pages: [], pageParams: [] }),
    ), limits);
    expect(keysOf(lists)).toEqual([['home'], ['playlists', 'list']]);
    expect(pageKeys(pages)).toEqual([['album', 'a'], ['artist', 'b']]);
    expect(pages.map(page => [page.hash, page.updatedAt])).toEqual([['["album","a"]', now - 2 * hour], ['["artist","b"]', now - hour]]);
  });

  it('leaves out a query too large to read back quickly', () => {
    const { lists, pages } = serialiseQueries(state(
      query(['artist', 'huge'], { albums: 'x'.repeat(300) }),
      query(['library', 'albums'], { items: 'x'.repeat(300) }),
      query(['album', 'small'], {}),
    ), limits);
    expect(lists).toEqual([]);
    expect(pageKeys(pages)).toEqual([['album', 'small']]);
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
  const lines = serialiseQueries(state(query(['home'], { text: 'two\nlines' }))).lists;

  it('reads back what was saved for the same account', () => {
    const saved = encodeSaved({ buster: 'me', timestamp: now }, lines);
    expect(decodeSaved(saved, 'me', now + hour, 24 * hour)?.map(line => JSON.parse(line) as unknown))
      .toEqual([{ ...JSON.parse(lines[0]!), dehydratedAt: now }]);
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

  it('drops corrupted mixDiscover entries that contain a Home Jump back in section and keeps valid ones', () => {
    const queryClient = new QueryClient();
    const corrupted = {
      sections: [
        { id: 'jump-back-in', title: 'Jump back in', kind: 'items', items: [{ kind: 'album', album: { id: 'a1' } }] },
        { category: 'mood', title: 'Moods & vibes', items: [{ id: 'm1', name: 'Chill Mix' }] },
      ],
      totalCount: 1,
    };
    hydrateSaved(queryClient, JSON.stringify(query(['home', 'mixes', 'discover'], corrupted, now - hour)));
    expect(queryClient.getQueryData(['home', 'mixes', 'discover'])).toBeUndefined();

    const valid = {
      sections: [{ category: 'mood', title: 'Moods & vibes', items: [{ id: 'm1', name: 'Chill Mix' }] }],
      totalCount: 1,
    };
    hydrateSaved(queryClient, JSON.stringify(query(['home', 'mixes', 'discover'], valid, now - hour)));
    expect(queryClient.getQueryData(['home', 'mixes', 'discover'])).toEqual(valid);
  });
});

describe('withSavedParts', () => {
  const stored = { id: 'a', title: 'Store title', discs: [{ disc: 1, tracks: ['store song'] }], versions: [], moreBy: null };
  const saved = (data: unknown) => JSON.stringify(query(['album', 'a'], data, now - hour));

  it('takes an album’s other versions and More by from the saved answer, and the rest from the store', () => {
    const answer = { id: 'a', title: 'Old title', discs: [{ disc: 1, tracks: ['old song'] }], versions: [{ id: 'b' }], moreBy: { artist: { id: 'r' }, albums: [{ id: 'c' }] } };
    expect(withSavedParts(['album', 'a'], stored, saved(answer))).toEqual({ ...stored, versions: [{ id: 'b' }], moreBy: { artist: { id: 'r' }, albums: [{ id: 'c' }] } });
  });

  it('adds nothing to another kind of page, from an answer without versions, or from a damaged line', () => {
    expect(withSavedParts(['playlists', 'p'], stored, saved({ versions: [{ id: 'b' }] }))).toBeUndefined();
    expect(withSavedParts(['album', 'a', 'extra'], stored, saved({ versions: [{ id: 'b' }] }))).toBeUndefined();
    expect(withSavedParts(['album', 'a'], stored, saved({ title: 'no versions' }))).toBeUndefined();
    expect(withSavedParts(['album', 'a'], stored, '{"queryKey":')).toBeUndefined();
  });
});
