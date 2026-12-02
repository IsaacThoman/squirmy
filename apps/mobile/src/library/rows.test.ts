import type { TrackSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { chunk, endThreshold, gridSections, nearListEnd, pressVerb, rowsOfTrack, sameRow, songRows } from './rows';

const track = (id: string, position: number | null = null) => ({ id, position } as TrackSummary);

describe('songRows', () => {
  it('marks the rows that open their album when they can’t play: only in a list that asks, and only with an album', () => {
    const tracks = [{ id: 'a', album: { id: 'al', title: 'Album', artwork: null } }, { id: 'b', album: null }] as unknown as TrackSummary[];
    expect(songRows({ tracks, opens: true }).map(row => row.opens)).toEqual([true, false]);
    expect(songRows({ tracks }).map(row => row.opens)).toEqual([false, false]);
    expect(sameRow(songRows({ tracks, opens: true })[0]!, songRows({ tracks })[0]!)).toBe(false);
  });

  it('keys rows by track and index, numbering by album position', () => {
    const rows = songRows({ tracks: [track('a', 3), track('a')], numbered: true });
    expect(rows.map(row => [row.key, row.number])).toEqual([['a:0', 3], ['a:1', 2]]);
    expect(rows[0]!.playlist).toBeUndefined();
  });

  it('keys a playlist’s rows by item, so moving one keeps it', () => {
    const playlist = { id: 'p', itemIds: ['i1', 'i2'], editing: false, onMove: () => undefined, onRemove: () => undefined };
    const rows = songRows({ tracks: [track('a'), track('b')], playlist });
    expect(rows.map(row => row.key)).toEqual(['i1', 'i2']);
    expect(rows[1]!.playlist).toEqual({ id: 'p', itemId: 'i2' });
  });
});

describe('songRows from a row on', () => {
  it('builds only the rows from there, as the whole list would', () => {
    const tracks = [track('a', 1), track('b', 2), track('c', 3)];
    const whole = songRows({ tracks, numbered: true });
    const tail = songRows({ tracks, numbered: true }, 2);
    expect(tail).toHaveLength(1);
    expect(tail[0]).toEqual(whole[2]);
    expect(songRows({ tracks }, 1).map(row => [row.key, row.index])).toEqual([['b:1', 1], ['c:2', 2]]);
  });
});

describe('sameRow', () => {
  it('compares what a row shows, not the object', () => {
    const tracks = [track('a')];
    const [first] = songRows({ tracks });
    const [again] = songRows({ tracks });
    expect(sameRow(first!, again!)).toBe(true);
    expect(sameRow(first!, songRows({ tracks: [track('a')] })[0]!)).toBe(false);
  });

  it('tells rows of another list apart by its kind and id', () => {
    const tracks = [track('a')];
    const album = songRows({ tracks, context: { type: 'album', id: 'al', title: 'Album' } })[0]!;
    expect(album.context).toEqual({ type: 'album', id: 'al', title: 'Album' });
    expect(sameRow(album, songRows({ tracks, context: { type: 'album', id: 'al', title: 'Renamed' } })[0]!)).toBe(true);
    expect(sameRow(album, songRows({ tracks, context: { type: 'liked', id: null, title: null } })[0]!)).toBe(false);
  });
});

describe('chunk', () => {
  it('splits into rows, the last one shorter', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 3)).toEqual([]);
  });
});

describe('pressVerb', () => {
  it('says the current song pauses or resumes, and any other plays', () => {
    expect([pressVerb('playing'), pressVerb('paused'), pressVerb(null)]).toEqual(['Pause', 'Resume', 'Play']);
  });
});

describe('nearListEnd', () => {
  it('asks for the next page once the bottom of the screen is within the threshold of the end', () => {
    const content = 10_000;
    const visible = 800;
    expect(nearListEnd(content - visible - endThreshold - 1, visible, content)).toBe(false);
    expect(nearListEnd(content - visible - endThreshold + 1, visible, content)).toBe(true);
    // A list shorter than the threshold is near its end from the start.
    expect(nearListEnd(0, visible, 1_000)).toBe(true);
  });
});

describe('rowsOfTrack', () => {
  it('finds every row of the song, and keeps one empty array when there is none', () => {
    const rows = songRows({ tracks: [track('a'), track('b'), track('a')] });
    expect(rowsOfTrack(rows, 'a')).toEqual(['a:0', 'a:2']);
    // The list's prop stays the same array while no row plays, so the native list isn't updated for it.
    expect(rowsOfTrack(rows, 'c')).toBe(rowsOfTrack(rows, null));
    expect(rowsOfTrack([], 'a')).toBe(rowsOfTrack(rows, null));
  });
});

describe('gridSections', () => {
  const tile = (key: string) => ({ key });

  it('heads each section and lays its tiles out in rows of the same columns', () => {
    const entries = gridSections([
      { title: 'Recommended', items: ['a', 'b', 'c', 'd'].map(tile) },
      { title: 'In your library', items: ['e', 'f'].map(tile) },
    ], 3);
    expect(entries.map(entry => 'heading' in entry ? [entry.heading, entry.first] : entry.row.map(item => item.key))).toEqual([
      ['Recommended', true], ['a', 'b', 'c'], ['d'], ['In your library', false], ['e', 'f'],
    ]);
  });

  it('leaves out an empty section with its heading, and keys tiles by section so one can be in two', () => {
    const entries = gridSections([{ title: 'Recommended', items: [] }, { title: 'In your library', items: [tile('a')] }, { items: [tile('a')] }], 3);
    expect(entries.map(entry => 'heading' in entry && entry.first)).toEqual([true, false, false]);
    expect(new Set(entries.map(entry => entry.key)).size).toBe(entries.length);
  });
});
