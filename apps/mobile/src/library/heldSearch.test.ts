import type { SearchItem } from '@squirmy/client-core';
import { describe, expect, it } from 'vitest';
import { heldSearch, type SearchFrame } from './heldSearch';

const item = (id: string) => ({ type: 'artist', artist: { id, name: id } }) as unknown as SearchItem;
const recents: SearchFrame = { items: [item('viewed')], active: false };
const results: SearchFrame = { items: [item('glass')], active: true };

describe('heldSearch', () => {
  it('shows what is found once it has come, and keeps it for the next search', () => {
    expect(heldSearch(recents, results, false)).toEqual({ frame: results, held: false, keep: results });
  });

  it('holds the recently viewed results while the first search loads, rather than blanking the page', () => {
    expect(heldSearch(recents, { items: [], active: true }, true)).toEqual({ frame: recents, held: true, keep: recents });
  });

  it('holds the genres even with nothing viewed lately', () => {
    const genresOnly: SearchFrame = { items: [], active: false };
    expect(heldSearch(genresOnly, { items: [], active: true }, true).held).toBe(true);
  });

  it('holds the previous results while a longer query or another filter loads', () => {
    const next = heldSearch(results, { items: [], active: true }, true);
    expect(next).toEqual({ frame: results, held: true, keep: results });
    // Still waiting: the same results stay.
    expect(heldSearch(next.keep, { items: [], active: true }, true).frame).toBe(results);
  });

  it('does not hold an empty answer: placeholder rows stand in instead', () => {
    const none: SearchFrame = { items: [], active: true };
    expect(heldSearch(none, { items: [], active: true }, true)).toEqual({ frame: null, held: false, keep: none });
    expect(heldSearch(null, { items: [], active: true }, true)).toEqual({ frame: null, held: false, keep: null });
  });
});
