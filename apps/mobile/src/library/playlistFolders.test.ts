import type { PlaylistSummary } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { pinnedFirst, playlistsShown } from './playlistFolders';

const playlist = (id: string, folderId?: string) => ({ id, folderId: folderId ?? null }) as PlaylistSummary;
const playlists = [playlist('a'), playlist('b', 'f1'), playlist('c', 'gone'), playlist('d', 'f1')];
const folders = [{ id: 'f1', name: 'Workouts' }];

describe('playlistsShown', () => {
  it('lists the playlists in no folder at the top, with those in a folder that is gone', () => {
    expect(playlistsShown(playlists, { folder: undefined, folders, searching: false }).map(item => item.id)).toEqual(['a', 'c']);
  });

  it('lists a folder’s playlists inside it, and every one while searching', () => {
    expect(playlistsShown(playlists, { folder: folders[0], folders, searching: false }).map(item => item.id)).toEqual(['b', 'd']);
    expect(playlistsShown(playlists, { folder: undefined, folders, searching: true })).toHaveLength(4);
  });
});

describe('pinnedFirst', () => {
  it('puts the pins first and keeps the order otherwise', () => {
    const items = [{ key: 'a' }, { key: 'b' }, { key: 'c' }];
    expect(pinnedFirst(items, new Set(['c'])).map(item => [item.key, item.pinned])).toEqual([['c', true], ['a', false], ['b', false]]);
  });
});
