import type { MixDetail, TrackSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { albumFacts, similarLimit, similarRows, similarShelf, songCountLine } from './collectionHeader';

const track = (id: string, albumId: string | null, durationMs = 60_000) =>
  ({ id, durationMs, album: albumId ? { id: albumId } : null } as TrackSummary);

describe('albumFacts', () => {
  it('leaves out the type of an album, and names any other', () => {
    expect(albumFacts({ type: 'album', genres: ['Electronic', 'House'], year: 2001 })).toBe('Electronic · 2001');
    expect(albumFacts({ type: 'ep', genres: [], year: 2019 })).toBe('EP · 2019');
    expect(albumFacts({ type: 'live', genres: ['Rock'], year: null })).toBe('Live · Rock');
    expect(albumFacts({ type: 'album', genres: [], year: null })).toBe('');
  });
});

describe('songCountLine', () => {
  it('counts the songs and their length', () => {
    expect(songCountLine([track('a', null, 20 * 60_000), track('b', null, 21 * 60_000)])).toBe('2 songs · 41 min');
    expect(songCountLine([track('a', null)], { durationMs: 90 * 60_000 })).toBe('1 song · 1 hr 30 min');
  });

  it('says a list still loading has more, and says nothing for none', () => {
    expect(songCountLine(Array.from({ length: 60 }, (_, index) => track(`t${index}`, null)), { complete: false })).toBe('60+ songs');
    expect(songCountLine([])).toBeNull();
  });
});

describe('similarShelf', () => {
  const mix = (tracks: TrackSummary[]) => ({ tracks } as Pick<MixDetail, 'tracks'>);

  it('leaves out the album’s own songs and lays the rest in columns, then See All', () => {
    const items = similarShelf(mix([track('own', 'this'), track('a', 'x'), track('own2', 'this'), track('b', 'y'), track('c', null), track('d', 'z')]), 'this');
    expect(items.map(item => item.kind === 'songs' ? item.tracks.map(song => song.id) : item.kind)).toEqual([['a', 'b', 'c'], ['d'], 'all']);
  });

  it('shows at most twelve songs', () => {
    const items = similarShelf(mix(Array.from({ length: 30 }, (_, index) => track(`t${index}`, 'other'))), 'this');
    const songs = items.flatMap(item => item.kind === 'songs' ? item.tracks : []);
    expect(songs).toHaveLength(similarLimit);
    expect(items.filter(item => item.kind === 'songs')).toHaveLength(similarLimit / similarRows);
    expect(items.at(-1)?.kind).toBe('all');
  });

  it('is empty when the mix holds only the album’s songs', () => {
    expect(similarShelf(mix([track('own', 'this')]), 'this')).toEqual([]);
  });
});
