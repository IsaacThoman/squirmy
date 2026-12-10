import type { SearchItem } from '@squirmy/client-core';
import { describe, expect, it } from 'vitest';
import { resultGroups } from './searchGroups';

const track = (id: string) => ({ type: 'track', track: { id } }) as unknown as SearchItem;
const album = (id: string) => ({ type: 'album', album: { id } }) as unknown as SearchItem;
const artist = (id: string) => ({ type: 'artist', artist: { id } }) as unknown as SearchItem;

describe('resultGroups', () => {
  it('lists nothing for no results', () => {
    expect(resultGroups([])).toEqual([]);
  });

  it('puts the best match first, then the kinds in the order of their best match', () => {
    const shown = [album('a1'), track('t1'), artist('r1'), album('a2'), track('t2')];
    const groups = resultGroups(shown);
    expect(groups.map(group => [group.title, group.filter])).toEqual([
      ['Top Result', undefined], ['Songs', 'track'], ['Artists', 'artist'], ['Albums', 'album'],
    ]);
    expect(groups[0]!.items).toEqual([shown[0]]);
    expect(groups[3]!.items).toEqual([shown[3]]);
  });

  it('keeps the songs in their order, so their indexes stay the same', () => {
    const shown = [track('t1'), album('a1'), track('t2'), track('t3')];
    const songs = resultGroups(shown).flatMap(group => group.items).filter(item => item.type === 'track');
    expect(songs).toEqual(shown.filter(item => item.type === 'track'));
  });
});
