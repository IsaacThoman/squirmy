import { describe, expect, it, vi } from 'vitest';
import { ratingAction, trackActionKey, type TrackAction } from '../library/trackActionList';
import { findEntry, menuEntriesJson, runTrackEntry, trackMenuEntries } from './menuEntries';

const actions: TrackAction[] = [
  { id: 'play', title: 'Play now', icon: 'play.fill' },
  { id: 'artist', title: 'Go to Björk', subtitle: 'Björk', icon: 'music.mic', page: { page: 'artist', id: 'ar1' } },
  { id: 'artist', title: 'Go to Thom Yorke', subtitle: 'Thom Yorke', icon: 'music.mic', page: { page: 'artist', id: 'ar2' } },
  ratingAction({ rating: 4 }),
  { id: 'remove', title: 'Remove from playlist', icon: 'minus.circle', destructive: true },
];

describe('trackMenuEntries', () => {
  it('names each entry by its action key, keeping the order, the icons and the submenu', () => {
    const entries = trackMenuEntries(actions);
    expect(entries.map(entry => entry.id)).toEqual(['play', 'artist:ar1', 'artist:ar2', 'rating', 'remove']);
    expect(entries[3]!.children!.map(entry => [entry.id, entry.title, entry.icon]))
      .toEqual([['rate:5', '5 stars', 'star'], ['rate:4', '4 stars', 'checkmark'], ['rate:3', '3 stars', 'star'],
        ['rate:2', '2 stars', 'star'], ['rate:1', '1 star', 'star'], ['rate:0', 'No rating', 'star.slash']]);
    expect(entries[4]).toMatchObject({ title: 'Remove from playlist', destructive: true });
  });

  it('gives the native menu only what it draws, so the same menu is the same string', () => {
    const json = menuEntriesJson(trackMenuEntries(actions));
    expect(json).toBe(menuEntriesJson(trackMenuEntries(actions.map(action => ({ ...action })))));
    expect(JSON.parse(json)[1]).toEqual({ id: 'artist:ar1', title: 'Go to Björk', icon: 'music.mic' });
    expect(json).not.toContain('subtitle');
  });
});

describe('runTrackEntry', () => {
  it('runs the chosen action, in a submenu too, and nothing for an unknown entry', () => {
    const run = vi.fn();
    runTrackEntry(actions, 'artist:ar2', run);
    runTrackEntry(actions, 'rate:0', run);
    runTrackEntry(actions, 'gone', run);
    expect(run.mock.calls.map(([action]) => trackActionKey(action))).toEqual(['artist:ar2', 'rate:0']);
  });
});

describe('findEntry', () => {
  it('looks through nested entries by the given name', () => {
    const tree = [{ name: 'a' }, { name: 'b', children: [{ name: 'c' }] }];
    expect(findEntry(tree, 'c', item => item.name)).toEqual({ name: 'c' });
    expect(findEntry(tree, 'd', item => item.name)).toBeUndefined();
  });
});
