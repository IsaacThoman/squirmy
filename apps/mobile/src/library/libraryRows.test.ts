import type { TrackSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { libraryRows, nextLibraryRows, reuseRows, updateCollectionsByKey, type CollectionsByKeyState, type LibraryRowsState } from './libraryRows';
import { songRows } from './rows';
import type { Collection } from './shared';

const item = (key: string) => ({ key, title: key }) as unknown as Collection;
const songs = songRows({ tracks: [{ id: 't1', title: 'Song' } as unknown as TrackSummary] });

describe('libraryRows', () => {
  it.each(['grid', 'list'] as const)('keeps saved and daily sections separate in %s mode', mode => {
    const groups = [
      { id: 'saved', title: 'Your mixes', items: [item('mine')] },
      { id: 'empty', title: 'Unused', items: [] },
      { id: 'made', title: 'Made for you', items: [item('today'), item('evening')] },
    ];
    const rows = libraryRows({ mode, items: [item('mine')], groups, songs: [], columns: 3 });
    expect(rows.map(row => row.key)).toEqual(mode === 'grid'
      ? ['heading:saved', 'tiles:saved:0', 'heading:made', 'tiles:made:0']
      : ['heading:saved', 'mine', 'heading:made', 'today', 'evening']);
    expect(rows.flatMap(row => row.kind === 'heading' ? [row.title] : [])).toEqual(['Your mixes', 'Made for you']);
    const after = reuseRows(rows, libraryRows({ mode, items: [], groups: groups.slice(2), songs: [], columns: 3 }));
    expect(after[1]).toBe(rows[3]);
  });

  it('lists the songs found after the collections, under a Songs heading', () => {
    const rows = libraryRows({ mode: 'grid', items: [item('a'), item('b'), item('c')], songs, columns: 2 });
    expect(rows.map(row => row.kind)).toEqual(['tiles', 'tiles', 'heading', 'song']);
    expect(rows[2]).toMatchObject({ title: 'Songs' });
  });

  it('shows the songs alone when no collection matched', () => {
    expect(libraryRows({ mode: 'list', items: [], songs, columns: 3 }).map(row => row.kind)).toEqual(['heading', 'song']);
  });

  it('keeps artists among the other collections, with no heading of their own, before the songs', () => {
    const rows = libraryRows({ mode: 'grid', items: [item('r1'), item('a'), item('r2')], songs, columns: 2 });
    expect(rows.map(row => row.kind)).toEqual(['tiles', 'tiles', 'heading', 'song']);
    expect(rows.filter(row => row.kind === 'heading')).toEqual([expect.objectContaining({ title: 'Songs' })]);
  });

  it('has no heading without songs', () => {
    expect(libraryRows({ mode: 'list', items: [item('a')], songs: [], columns: 3 }).map(row => row.kind)).toEqual(['row']);
  });

  it('keys rows of tiles by place, so filtering or sorting shows other tiles in the same rows', () => {
    const before = libraryRows({ mode: 'grid', items: [item('a'), item('b'), item('c')], songs: [], columns: 2 });
    const after = libraryRows({ mode: 'grid', items: [item('c'), item('b')], songs: [], columns: 2 });
    expect(before.map(row => row.key)).toEqual(['tiles:0', 'tiles:1']);
    expect(after.map(row => row.key)).toEqual(['tiles:0']);
    // A list keeps each row with its item.
    expect(libraryRows({ mode: 'list', items: [item('c'), item('b')], songs: [], columns: 2 }).map(row => row.key)).toEqual(['c', 'b']);
  });
});

describe('reuseRows', () => {
  it('keeps the rows that show the same items, and takes the rows that changed', () => {
    const [a, b, c, d] = [item('a'), item('b'), item('c'), item('d')];
    const before = libraryRows({ mode: 'grid', items: [a, b, c], songs, columns: 2 });
    const after = reuseRows(before, libraryRows({ mode: 'grid', items: [a, b, d], songs: songRows({ tracks: [{ id: 't1', title: 'Song' } as unknown as TrackSummary] }), columns: 2 }));
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[1]).toMatchObject({ key: 'tiles:1', items: [d] });
    // The same song in a new row object is the same row.
    expect(after[3]).not.toBe(before[3]);
    expect(reuseRows(before, libraryRows({ mode: 'grid', items: [a, b, c], songs: songRows({ tracks: songs.map(row => row.track) }), columns: 2 }))[3]).toBe(before[3]);
  });
});

describe('nextLibraryRows', () => {
  it('incrementally appends songs and ungrouped collections without rebuilding earlier rows', () => {
    const t1 = { id: 't1', title: 'One' } as unknown as TrackSummary;
    const t2 = { id: 't2', title: 'Two' } as unknown as TrackSummary;
    const t3 = { id: 't3', title: 'Three' } as unknown as TrackSummary;
    const s1 = songRows({ tracks: [t1, t2] });
    const s2 = s1.concat(songRows({ tracks: [t1, t2, t3] }, 2));

    let state: LibraryRowsState | null = nextLibraryRows(null, { mode: 'grid', items: [], songs: s1, columns: 3, showSongHeading: false });
    const firstRows = state.rows;
    state = nextLibraryRows(state, { mode: 'grid', items: [], songs: s2, columns: 3, showSongHeading: false });
    expect(state.rows).toHaveLength(3);
    expect(state.rows[0]).toBe(firstRows[0]);
    expect(state.rows[1]).toBe(firstRows[1]);
    expect(state.rows[2]).toMatchObject({ kind: 'song', key: s2[2]!.key });

    // Grid pagination with a partial tail row preserves complete earlier rows and rebuilds only the tail.
    const [a, b, c, d, e] = [item('a'), item('b'), item('c'), item('d'), item('e')];
    let gridState = nextLibraryRows(null, { mode: 'grid', items: [a, b, c], songs: [], columns: 2, showSongHeading: false });
    const prevGrid = gridState.rows;
    gridState = nextLibraryRows(gridState, { mode: 'grid', items: [a, b, c, d, e], songs: [], columns: 2, showSongHeading: false });
    expect(gridState.rows[0]).toBe(prevGrid[0]);
    expect(gridState.rows[1]).toEqual({ kind: 'tiles', key: 'tiles:1', items: [c, d] });
    expect(gridState.rows[2]).toEqual({ kind: 'tiles', key: 'tiles:2', items: [e] });

    // List pagination appends only the new collection rows.
    let listState = nextLibraryRows(null, { mode: 'list', items: [a, b], songs: [], columns: 2, showSongHeading: false });
    const prevList = listState.rows;
    listState = nextLibraryRows(listState, { mode: 'list', items: [a, b, c], songs: [], columns: 2, showSongHeading: false });
    expect(listState.rows[0]).toBe(prevList[0]);
    expect(listState.rows[1]).toBe(prevList[1]);
    expect(listState.rows[2]).toEqual({ kind: 'row', key: 'c', item: c });
  });
});

describe('updateCollectionsByKey', () => {
  it('replaces in-place updated mix previews in multi-group and single-group lists without keeping stale entries', () => {
    const state: CollectionsByKeyState = { groups: [], counts: [], map: new Map() };
    const calm = { key: 'calm', title: 'Calm Mix', artworks: [{ id: 'old-calm' }] } as unknown as Collection;
    const dreamyOld = { key: 'dreamy', title: 'Dreamy Mix', artworks: [{ id: 'old-dreamy' }] } as unknown as Collection;
    const dreamyNew = { key: 'dreamy', title: 'Dreamy Mix', artworks: [{ id: 'new-dreamy' }] } as unknown as Collection;

    const initialGroups = [
      { id: 'made', title: 'Made for You', items: [item('daily')] },
      { id: 'discover:mood', title: 'Moods', items: [calm, dreamyOld] },
    ];
    const map1 = updateCollectionsByKey(state, initialGroups);
    expect(map1.get('dreamy')).toBe(dreamyOld);

    // Replacing a non-first item in-place must update `byKey` instead of keeping the stale preview.
    const updatedGroups = [
      initialGroups[0]!,
      { id: 'discover:mood', title: 'Moods', items: [calm, dreamyNew] },
    ];
    const map2 = updateCollectionsByKey(state, updatedGroups);
    expect(map2.get('dreamy')).toBe(dreamyNew);
    expect(map2.get('calm')).toBe(calm);

    // Single-group incremental pagination appends new items and also refreshes in-place replacements.
    const singleState: CollectionsByKeyState = { groups: [], counts: [], map: new Map() };
    updateCollectionsByKey(singleState, [{ id: 'all', items: [calm, dreamyOld] }]);
    const third = item('stormy');
    const singleMap = updateCollectionsByKey(singleState, [{ id: 'all', items: [calm, dreamyNew, third] }]);
    expect(singleMap.get('dreamy')).toBe(dreamyNew);
    expect(singleMap.get('stormy')).toBe(third);

    // Key change (e.g. unmaterialized synthetic id replaced with materialized id) drops the stale key.
    const renamed = { key: 'real-id', title: 'Artist Mix' } as unknown as Collection;
    const renamedMap = updateCollectionsByKey(singleState, [{ id: 'all', items: [calm, renamed, third] }]);
    expect(renamedMap.has('dreamy')).toBe(false);
    expect(renamedMap.get('real-id')).toBe(renamed);
  });
});
