import type { PlaylistDetail } from '@squirmy/contracts';
import { describe, expect, it } from 'vitest';
import { addedByNames, playlistEditsItems, playlistInfoLabel } from './playlistPage';

const playlist = (parts: Partial<PlaylistDetail> = {}) => ({
  collaborative: false, ownerId: 'me', collaboratorRole: null, items: [], ...parts,
}) as unknown as PlaylistDetail;

describe('playlistInfoLabel', () => {
  it('names a collaborative playlist for what it is', () => {
    expect(playlistInfoLabel(playlist())).toBe('Playlist');
    expect(playlistInfoLabel(playlist({ collaborative: true }))).toBe('Collaborative Playlist');
    expect(playlistInfoLabel(playlist({ collaborative: true }), { collaborative: false })).toBe('Playlist');
  });
});

describe('playlistEditsItems', () => {
  const online = { viewer: 'me', loaded: true, offline: false };

  it('lets the owner and a collaborator with edit rights change the songs', () => {
    expect(playlistEditsItems(playlist(), online)).toBe(true);
    expect(playlistEditsItems(playlist({ ownerId: 'them', collaboratorRole: 'edit' }), online)).toBe(true);
    expect(playlistEditsItems(playlist({ ownerId: 'them', collaboratorRole: 'add' }), online)).toBe(false);
    expect(playlistEditsItems(playlist({ ownerId: 'them' }), online)).toBe(false);
  });

  it('edits nothing offline or from a downloaded copy', () => {
    expect(playlistEditsItems(playlist(), { ...online, offline: true })).toBe(false);
    expect(playlistEditsItems(playlist(), { ...online, loaded: false })).toBe(false);
  });
});

describe('addedByNames', () => {
  it('names who added each song only in a collaborative playlist', () => {
    const items = [{ addedByName: 'Sam' }, { addedByName: null }] as PlaylistDetail['items'];
    expect(addedByNames(playlist({ collaborative: true, items }))).toEqual(['Sam', null]);
    expect(addedByNames(playlist({ items }))).toBeUndefined();
  });
});
