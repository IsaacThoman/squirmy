import { queryKeys, syncTrackKey } from '@squirmy/contracts/runtime';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { LibraryIndex } from '../library-store/model';
import { album, id, library, mix, page, playlist, track } from '../library-store/testRows';
import { offlineMusic } from './offlineIntents';

function setup() {
  const index = new LibraryIndex();
  const one = track('1', 'al1', { title: 'Étoile', liked: true });
  const two = track('2', 'al1', { position: 2 });
  const blocked = track('3', 'al1', { blocked: true });
  const missing = track('4', 'al1');
  const other = track('5', null, { inLibrary: false });
  const tracks = [one, two, blocked, missing];
  index.addSnapshotPage(page({
    library: library([id('al1'), id('pl1'), id('m1')]), tracks, albums: [album('al1', tracks)],
    playlists: [playlist('pl1', [two, one, two, blocked])], mixes: [mix('m1', [one, blocked, missing])],
    likes: [{ id: one.id, key: syncTrackKey(one), likedAt: '2026-11-01T00:00:00.000Z' }],
  }));
  index.loaded = true;
  const client = new QueryClient();
  const saved = [two, { ...blocked, blocked: false }, { ...one, liked: false }, other];
  const cache = {
    tracks: () => saved,
    has: (key: string) => saved.some(song => song.id === key),
    summary: () => ({ count: saved.length, usedBytes: 0 }),
  };
  const local = offlineMusic(client, { index }, null, cache, song => !song.blocked);
  return { local, index, one, two, blocked, missing, other, client, cache };
}

describe('offline CarPlay shortcuts', () => {
  it('uses current library metadata and collection order for cached songs, excluding blocked and absent files', () => {
    const { local, one, two, other } = setup();
    expect(local.tracks({ kind: 'album', id: 'album:' + id('al1') })).toEqual([one, two]);
    expect(local.tracks({ kind: 'playlist', id: 'playlist:' + id('pl1') })).toEqual([two, one, two]);
    expect(local.tracks({ kind: 'mix', id: 'mix:' + id('m1') })).toEqual([one]);
    expect(local.tracks({ kind: 'artist', id: 'artist:' + id('a1') })).toEqual([two, one, other]);
    expect(local.tracks({ kind: 'liked', id: 'liked' })).toEqual([one]);
    expect(local.tracks({ kind: 'track', id: 'track:' + one.id })).toEqual([one]);
    expect(local.library()).toEqual([two, one]);
  });

  it('resolves Siri names and saved entity ids without the network', () => {
    const { local, one } = setup();
    expect(local.search('etoile')).toMatchObject([{ kind: 'track', id: 'track:' + one.id }]);
    expect(local.lookup(['liked', 'mix:' + id('m1'), 'track:missing'])).toMatchObject([{ kind: 'liked' }, { kind: 'mix' }]);
  });

  it('can play a cached preset mix by its entity id when the account has no synced library', () => {
    const { client, cache, two } = setup();
    client.setQueryData(queryKeys.presetMix('focus'), { id: 'm2', name: 'Focus', tracks: [two] });
    const local = offlineMusic(client, null, null, cache, song => !song.blocked);
    expect(local.tracks({ kind: 'mix', id: 'mix:m2' })).toEqual([two]);
  });

  it('recovers metadata-less cached streams from a loaded library index across direct, artist, lookup, search and library', () => {
    const { client, index, one, blocked, missing } = setup();
    const unlisted = track('6', null, { title: 'Unlisted', inLibrary: false });
    index.putTrack(unlisted);
    const cachedIds = new Set([one.id, blocked.id, unlisted.id]);
    const cache = {
      tracks: () => [],
      has: (key: string) => cachedIds.has(key),
      summary: () => ({ count: cachedIds.size, usedBytes: 0 }),
    };
    const local = offlineMusic(client, { index }, null, cache, song => !song.blocked);

    expect(local.tracks({ kind: 'album', id: 'album:' + id('al1') })).toEqual([one]);
    expect(local.tracks({ kind: 'track', id: 'track:' + one.id })).toEqual([one]);
    expect(local.tracks({ kind: 'track', id: 'track:' + blocked.id })).toEqual([]);
    expect(local.tracks({ kind: 'track', id: 'track:' + missing.id })).toEqual([]);
    expect(local.tracks({ kind: 'artist', id: 'artist:' + id('a1') })).toEqual([one, unlisted]);
    expect(local.lookup([
      'track:' + one.id, 'album:' + id('al1'), 'artist:' + id('a1'), 'track:' + blocked.id, 'track:' + missing.id,
    ])).toMatchObject([
      { kind: 'track', id: 'track:' + one.id, title: one.title },
      { kind: 'album', id: 'album:' + id('al1') },
      { kind: 'artist', id: 'artist:' + id('a1') },
    ]);
    expect(local.search('etoile')).toMatchObject([{ kind: 'track', id: 'track:' + one.id }]);
    expect(local.library()).toEqual([one]);
  });

  it('preserves fresh library metadata and deduplicates tracks present in both cache metadata and the library index', () => {
    const { client, index, one, two } = setup();
    index.putTrack(track('1', 'al2', { title: 'Étoile', liked: true }));
    const saved = [{ ...one, liked: false, title: 'Old Title' }];
    const cachedIds = new Set([one.id, two.id]);
    const cache = {
      tracks: () => saved,
      has: (key: string) => cachedIds.has(key),
      summary: () => ({ count: cachedIds.size, usedBytes: 0 }),
    };
    const local = offlineMusic(client, { index }, null, cache, song => !song.blocked);

    expect(local.tracks({ kind: 'artist', id: 'artist:' + id('a1') })).toEqual([one, two]);
    expect(local.library()).toEqual([one, two]);
    expect(saved).toHaveLength(1);
  });

  it('avoids whole-library track traversal when cache summaries are complete or direct lookups suffice', () => {
    const { client, index, one, two, cache } = setup();
    const valuesSpy = vi.spyOn(index.tracks, 'values');

    const complete = offlineMusic(client, { index }, null, cache, song => !song.blocked);
    expect(complete.tracks({ kind: 'track', id: 'track:' + one.id })).toEqual([one]);
    expect(complete.tracks({ kind: 'artist', id: 'artist:' + id('a1') })).toHaveLength(3);
    expect(complete.search('etoile')).toHaveLength(1);
    expect(complete.lookup(['track:' + one.id])).toHaveLength(1);
    expect(complete.library()).toEqual([two, one]);
    expect(valuesSpy).not.toHaveBeenCalled();

    const missingMetaCache = {
      tracks: () => [],
      has: (key: string) => key === one.id,
      summary: () => ({ count: 1, usedBytes: 0 }),
    };
    const sparse = offlineMusic(client, { index }, null, missingMetaCache, song => !song.blocked);
    expect(sparse.tracks({ kind: 'album', id: 'album:' + id('al1') })).toEqual([one]);
    expect(sparse.tracks({ kind: 'playlist', id: 'playlist:' + id('pl1') })).toEqual([one]);
    expect(sparse.tracks({ kind: 'mix', id: 'mix:' + id('m1') })).toEqual([one]);
    expect(sparse.tracks({ kind: 'liked', id: 'liked' })).toEqual([one]);
    expect(sparse.tracks({ kind: 'track', id: 'track:' + one.id })).toEqual([one]);
    expect(valuesSpy).not.toHaveBeenCalled();

    expect(sparse.tracks({ kind: 'artist', id: 'artist:' + id('a1') })).toEqual([one]);
    expect(sparse.library()).toEqual([one]);
    expect(valuesSpy).toHaveBeenCalledTimes(1);
  });
});
