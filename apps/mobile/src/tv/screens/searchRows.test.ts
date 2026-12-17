import type { SearchItem } from '@squirmy/client-core';
import type { ArtistSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { genreColumns, searchHeadingTitle, searchRows } from './searchRows';

const artist = (id: string): SearchItem => ({ type: 'artist', artist: { id, name: id } as ArtistSummary });

describe('searchRows', () => {
  it('lays results three to a row under their Title Case heading', () => {
    const rows = searchRows({ active: true, title: 'Top results', items: ['a', 'b', 'c', 'd'].map(artist), recents: [artist('x')], genres: ['Jazz'] });
    expect(rows.map(row => row.kind)).toEqual(['heading', 'results', 'results']);
    expect(rows[0]).toMatchObject({ title: 'Top Results' });
    expect(rows[1]).toMatchObject({ key: 'r:artist:a' });
    expect(rows[2]).toMatchObject({ items: [artist('d')] });
  });

  it('lists nothing for a search without results, so the notice stands alone', () => {
    expect(searchRows({ active: true, title: 'Top results', items: [], recents: [artist('x')], genres: ['Jazz'] })).toEqual([]);
  });

  it('shows Recently Viewed and 4-column Browse by Genre rows before anything is typed', () => {
    expect(genreColumns).toBe(4);
    const rows = searchRows({
      active: false, title: '', items: [], recents: [artist('x')],
      genres: ['Jazz', 'Rock', 'Pop', 'Folk', 'Soul', 'Blues', 'Metal', 'Ambient'],
    });
    expect(rows.map(row => row.kind)).toEqual(['heading', 'results', 'heading', 'genres', 'genres']);
    expect(rows[0]).toMatchObject({ title: 'Recently Viewed', clear: true });
    expect(rows[2]).toMatchObject({ title: 'Browse by Genre' });
    expect(rows[3]).toMatchObject({ names: ['Jazz', 'Rock', 'Pop', 'Folk'], start: 0 });
    expect(rows[4]).toMatchObject({ names: ['Soul', 'Blues', 'Metal', 'Ambient'], start: 4 });
  });

  it('leaves out an empty history and normalizes standard headings', () => {
    expect(searchRows({ active: false, title: '', items: [], recents: [], genres: ['Jazz'] }).map(row => row.kind)).toEqual(['heading', 'genres']);
    expect(searchHeadingTitle('Top results')).toBe('Top Results');
    expect(searchHeadingTitle('Songs')).toBe('Songs');
  });
});
