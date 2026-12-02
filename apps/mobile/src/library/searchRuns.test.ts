import type { SearchItem } from '@squirmy/client-core';
import { describe, expect, it } from 'vitest';
import { resultRuns } from './searchRuns';

const track = (id: string, matchDetail?: string) => ({ type: 'track', track: { id, title: id }, ...matchDetail ? { matchDetail } : {} }) as unknown as SearchItem;
const album = (id: string) => ({ type: 'album', album: { id, title: id } }) as unknown as SearchItem;
const artist = (id: string) => ({ type: 'artist', artist: { id, name: id } }) as unknown as SearchItem;

describe('resultRuns', () => {
  it('groups results of one kind that follow each other, in their order', () => {
    const runs = resultRuns([album('a1'), artist('r1'), track('t1'), track('t2'), album('a2'), track('t3')]);
    expect(runs.map(run => [run.kind, run.id])).toEqual([
      ['rows', 'rows:album:a1'], ['songs', 'songs:track:t1'], ['rows', 'rows:album:a2'], ['songs', 'songs:track:t3'],
    ]);
    expect(runs[0]).toMatchObject({ items: [{ type: 'album' }, { type: 'artist' }] });
  });

  it('counts each run\'s first song among all the songs found, for playing it from the whole list', () => {
    const runs = resultRuns([track('t1'), track('t2'), album('a1'), track('t3')]);
    expect(runs.flatMap(run => run.kind === 'songs' ? [[run.start, run.tracks.map(item => item.id)]] : [])).toEqual([[0, ['t1', 't2']], [2, ['t3']]]);
  });

  it('ends a run after a song with what in it matched, which goes under it', () => {
    const runs = resultRuns([track('t1'), track('t2', 'in the lyrics'), track('t3'), track('t4', 'composer')]);
    expect(runs.map(run => run.kind === 'songs' && [run.tracks.map(item => item.id), run.snippet])).toEqual([
      [['t1', 't2'], 'in the lyrics'], [['t3', 't4'], 'composer'],
    ]);
  });

  it('has no runs for no results', () => {
    expect(resultRuns([])).toEqual([]);
  });
});
