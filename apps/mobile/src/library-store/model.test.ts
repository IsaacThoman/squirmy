import { planChanges } from '@squirmy/client-core';
import { syncTrackKey } from '@squirmy/contracts/runtime';
import { describe, expect, it, vi } from 'vitest';
import { LibraryIndex } from './model';
import { album, artist, changes, id, library, LIKED_SONGS_ID, mix, page, playlist, track } from './testRows';

function filled() {
  const one = track('t1', 'al1');
  const two = track('t2', 'al1', { position: 2 });
  const loose = track('t3', 'al9');
  const index = new LibraryIndex();
  index.addSnapshotPage(page({
    library: library([id('al1'), id('ar1'), id('pl1'), LIKED_SONGS_ID], [id('pl1')]),
    albums: [album('al1', [one, two])],
    artists: [artist('ar1')],
    playlists: [playlist('pl1', [loose, one])],
    likes: [{ id: one.id, key: syncTrackKey(one), likedAt: '2026-11-01T00:00:00.000Z' }, { id: loose.id, key: syncTrackKey(loose), likedAt: '2026-11-02T00:00:00.000Z' }],
    tracks: [one, two, loose],
  }));
  index.loaded = true;
  return { index, one, two, loose };
}

describe('LibraryIndex', () => {
  it('composes an album page as the server answers it, less its other versions', () => {
    const { index, one, two } = filled();
    const page = index.album(id('al1'))!;
    expect(page.discs).toEqual([{ disc: 1, title: null, tracks: [{ ...one, disc: 1, position: 1 }, { ...two, disc: 1, position: 2 }] }]);
    expect(page.versions).toEqual([]);
    expect(page.library).toBe('saved');
    // The same object while nothing it is made of changed.
    expect(index.album(id('al1'))).toBe(page);
  });

  it('composes nothing before the saved rows are read, or while a song is missing', () => {
    const { index } = filled();
    index.loaded = false;
    expect(index.album(id('al1'))).toBeUndefined();
    index.loaded = true;
    index.tracks.delete(syncTrackKey(track('t2', 'al1')));
    expect(index.album(id('al1'))).toBeUndefined();
  });

  it('holds one copy of an album and artists its songs share', () => {
    const { index, one, two } = filled();
    const first = index.tracks.get(syncTrackKey(one))!;
    const second = index.tracks.get(syncTrackKey(two))!;
    expect(second.album).toBe(first.album);
    expect(second.artists).toBe(first.artists);
    expect(first).toEqual(one);
  });

  it('reads recording fields across albums while keeping an exact copy’s album and position', () => {
    const { index, one } = filled();
    const elsewhere = track('t1', 'al2', { disc: 2, position: 4, inLibrary: false });
    expect(index.recording(one.id)).toBe(one);
    expect(index.recording(id('unknown'))).toBeUndefined();
    expect(index.currentTrack(elsewhere)).toEqual({ ...elsewhere, inLibrary: one.inLibrary });
    index.putTrack(elsewhere);
    expect(index.currentTrack(elsewhere)).toBe(index.tracks.get(syncTrackKey(elsewhere)));
    index.patch(planChanges([{ kind: 'patch', entity: 'track', id: one.id, fields: { blocked: true } }]));
    expect(index.recording(one.id)?.blocked).toBe(true);
    expect(index.currentTrack(elsewhere).blocked).toBe(true);
  });

  it('composes playlists and Liked Songs, newest like first', () => {
    const { index, one, loose } = filled();
    expect(index.playlist(id('pl1'))!.items.map(item => item.track)).toEqual([loose, one]);
    expect(index.likedTracks()).toEqual([loose, one]);
    expect(index.likedTracks()).toBe(index.likedTracks());
  });

  it('lists the Library with pins first', () => {
    const { index } = filled();
    const items = index.libraryItems('recent')!;
    expect(items.map(item => item.kind)).toEqual(['playlist', 'album', 'artist', 'liked']);
    expect(items[0]).toMatchObject({ pinned: true, playlist: { id: id('pl1') } });
    expect(items[1]).toEqual({ kind: 'album', pinned: false, playedAt: null, album: expect.not.objectContaining({ discs: expect.anything() }) });
    expect(items[0]!.kind === 'playlist' && 'items' in items[0].playlist).toBe(false);
  });

  it('keeps rows the server sends again unchanged, and the Library items made from them', () => {
    const { index, one } = filled();
    const items = index.libraryItems('recent')!;
    const page = index.album(id('al1'))!;
    index.takeDirty();
    expect(index.absorbAlbum({ ...page, discs: page.discs.map(disc => ({ ...disc, tracks: disc.tracks.map(track => ({ ...track })) })) })).toBe(true);
    expect(index.album(id('al1'))).toBe(page);
    expect(index.takeDirty().albums.size).toBe(0);
    index.patch(planChanges([{ kind: 'patch', entity: 'album', id: id('al1'), fields: { liked: false } }]));
    const next = index.libraryItems('recent')!;
    expect(next).not.toBe(items);
    expect(next[0]).toBe(items[0]);
    expect(next[1]).not.toBe(items[1]);
    expect(index.tracks.get(syncTrackKey(one))).toBe(one);
  });

  it('patches every row of a recording and moves it in and out of Liked Songs', () => {
    const { index, one } = filled();
    const before = index.album(id('al1'));
    expect(index.patch(planChanges([{ kind: 'patch', entity: 'track', id: one.id, fields: { liked: false, rating: 4 } }]))).toBe(true);
    expect(index.album(id('al1'))).not.toBe(before);
    expect(index.album(id('al1'))!.discs[0]!.tracks[0]).toMatchObject({ rating: 4, liked: false });
    expect(index.likedTracks()!.map(song => song.id)).toEqual([id('t3')]);
    index.patch(planChanges([{ kind: 'patch', entity: 'track', id: one.id, fields: { liked: true } }]));
    expect(index.likedTracks()!.map(song => song.id)).toEqual([one.id, id('t3')]);
    expect(index.patch(planChanges([{ kind: 'patch', entity: 'track', id: id('unknown'), fields: { liked: true } }]))).toBe(false);
  });

  it('patches album rows with availability and hearts', () => {
    const { index } = filled();
    index.patch(planChanges([{ kind: 'availability', tracks: [], albums: [{ id: id('al1'), availability: 'partial', trackCount: 2, ownedTrackCount: 1 }] }]));
    expect(index.album(id('al1'))).toMatchObject({ availability: 'partial', ownedTrackCount: 1 });
  });

  it('applies changes and drops rows the Library no longer lists', () => {
    const { index, one } = filled();
    const fresh = track('t4', 'al2');
    index.takeDirty();
    index.applyChanges(changes({
      seq: '12',
      albums: [album('al2', [fresh])],
      tracks: [fresh],
      likes: [{ id: one.id, key: syncTrackKey(one), likedAt: null }],
      library: library([id('al2'), id('pl1'), LIKED_SONGS_ID]),
    }));
    expect(index.seq).toBe('12');
    expect(index.album(id('al2'))!.discs[0]!.tracks[0]!.id).toBe(fresh.id);
    expect(index.albums.has(id('al1'))).toBe(false);
    expect(index.artists.has(id('ar1'))).toBe(false);
    expect(index.likedTracks()!.map(song => song.id)).toEqual([id('t3')]);
    const dirty = index.takeDirty();
    expect([...dirty.albums].sort()).toEqual([id('al1'), id('al2')].sort());
    expect(dirty.meta).toBe(true);
    expect(dirty.library).toBe(true);
    // Songs only the dropped album listed go too.
    index.dropUnlisted();
    expect(index.tracks.has(syncTrackKey(track('t2', 'al1')))).toBe(false);
    expect(index.tracks.has(syncTrackKey(one))).toBe(true);
  });

  it('takes the parts of the Library’s order that changed and keeps the rest', () => {
    const { index } = filled();
    const before = index.library!;
    index.applyChanges(changes({ seq: '13', library: { hash: 'next', order: { recent: [LIKED_SONGS_ID, id('al1'), id('ar1')] } } }));
    expect(index.library).toEqual({ ...before, hash: 'next', order: { ...before.order, recent: [LIKED_SONGS_ID, id('al1'), id('ar1')] } });
    expect(index.libraryItems('recent')!.map(item => item.kind)).toEqual(['playlist', 'liked', 'album', 'artist']);
    expect(index.albums.has(id('al1'))).toBe(true);
  });

  it('names playlist items whose rows it lacks', () => {
    const { index } = filled();
    const added = track('t5', null);
    index.applyChanges(changes({ playlists: [playlist('pl1', [added])] }));
    expect(index.missingKeys()).toEqual([syncTrackKey(added)]);
    expect(index.playlist(id('pl1'))).toBeUndefined();
    index.putTrack(added);
    expect(index.playlist(id('pl1'))!.items[0]!.track).toEqual(added);
  });

  it('takes the server’s album and playlist pages for rows it keeps', () => {
    const { index, one } = filled();
    const renamed = { ...one, title: 'Renamed' };
    const page = index.album(id('al1'))!;
    expect(index.absorbAlbum({ ...page, discs: [{ disc: 1, title: null, tracks: [renamed] }], versions: [] })).toBe(true);
    expect(index.album(id('al1'))!.discs[0]!.tracks).toEqual([{ ...renamed, disc: 1, position: 1 }]);
    expect(index.absorbAlbum({ ...page, id: id('outside') })).toBe(false);
    const list = index.playlist(id('pl1'))!;
    expect(index.absorbPlaylist({ ...list, items: list.items.slice(1) })).toBe(true);
    expect(index.playlist(id('pl1'))!.items).toHaveLength(1);
  });

  it('composes saved mixes, lists them in the library, patches their heart, and drops them when removed', () => {
    const index = new LibraryIndex();
    const one = track('t1', 'al1');
    const two = track('t2', null);
    const saved = mix('m1', [one, two]);
    index.addSnapshotPage(page({
      library: library([saved.id, LIKED_SONGS_ID], [saved.id]),
      mixes: [saved],
      tracks: [one, two],
    }));
    index.loaded = true;

    const detail = index.mix(saved.id)!;
    expect(detail.tracks).toEqual([one, two]);
    expect(detail.liked).toBe(true);
    expect(index.libraryItems('played')).toMatchObject([
      { kind: 'mix', pinned: true, mix: { id: saved.id, name: 'Mix m1', liked: true } },
      { kind: 'liked', pinned: false },
    ]);

    expect(index.patch(planChanges([{ kind: 'patch', entity: 'mix', id: saved.id, fields: { liked: false } }]))).toBe(true);
    expect(index.mix(saved.id)!.liked).toBe(false);

    expect(index.absorbMix({ ...detail, name: 'Mix m1 · Refreshed', tracks: [one] })).toBe(true);
    expect(index.mix(saved.id)!.name).toBe('Mix m1 · Refreshed');
    expect(index.mix(saved.id)!.tracks).toEqual([one]);

    index.applyChanges(changes({ removedMixes: [saved.id], library: { hash: 'h2', pins: [], order: { played: [LIKED_SONGS_ID] } } }));
    expect(index.mix(saved.id)).toBeUndefined();
    index.dropUnlisted();
    expect(index.tracks.size).toBe(0);
  });

  it('projects local plays onto Recently played without changing the stored server order', () => {
    const { index } = filled();
    const originalLibrary = index.library;
    // Warm the composition cache so `setLocalPlays` must invalidate the fast path.
    expect(index.libraryItems('played')!.map(item => item.kind)).toEqual(['playlist', 'album', 'artist', 'liked']);
    const at = '2026-12-01T00:00:00.000Z';
    const pinnedAt = '2026-12-01T00:03:00.000Z';
    index.setLocalPlays(new Map([[LIKED_SONGS_ID, at], [id('outside'), at], [id('pl1'), pinnedAt]]));
    expect(index.library).toBe(originalLibrary);
    expect(index.libraryItems('played')!.map(item => item.kind)).toEqual(['playlist', 'liked', 'album', 'artist']);
    expect(index.libraryItems('played')?.[0]).toMatchObject({ pinned: true, playedAt: pinnedAt });
    expect(index.libraryItems('played')?.[1]).toMatchObject({ pinned: false, playedAt: at });
  });

  it('composes visible playlist summaries newest-updated first and saved mix summaries in pin + recent order', () => {
    const index = new LibraryIndex();
    const one = track('t1', 'al1');
    const plOld = { ...playlist('pl1', [one]), updatedAt: '2026-11-01T00:00:00.000Z' };
    const plNew = { ...playlist('pl2', [one]), updatedAt: '2026-12-01T00:00:00.000Z' };
    const m1 = mix('m1', [one]);
    const m2 = mix('m2', [one]);
    const baseLibrary = library([m2.id, m1.id, plOld.id, plNew.id], [m1.id]);
    index.addSnapshotPage(page({
      library: {
        ...baseLibrary,
        order: { ...baseLibrary.order, played: [m2.id, plOld.id, plNew.id], recent: [m2.id, plNew.id, plOld.id] },
      },
      playlists: [plOld, plNew],
      mixes: [m1, m2],
      tracks: [one],
    }));
    index.loaded = true;

    const playlists = index.playlistSummaries()!;
    expect(playlists.map(item => item.id)).toEqual([plNew.id, plOld.id]);
    expect(index.playlistSummaries()).toBe(playlists);

    const mixes = index.mixSummaries()!;
    expect(mixes.map(item => item.id)).toEqual([m1.id, m2.id]);
    expect(index.mixSummaries()).toBe(mixes);
    // Unrelated library play updates keep the same mixSummaries identity when mix order is unchanged.
    index.setLocalPlays(new Map([[plNew.id, '2026-12-02T00:00:00.000Z']]));
    expect(index.mixSummaries()).toBe(mixes);
    index.applyChanges(changes({
      seq: '2',
      library: {
        hash: 'h2',
        order: { played: [plNew.id, m2.id, plOld.id] },
        playedAt: { [plNew.id]: '2026-12-02T00:00:00.000Z' },
      },
    }));
    expect(index.mixSummaries()).toBe(mixes);
  });

  it('bounds detail page composition cache while preserving stable list identities', () => {
    const index = new LibraryIndex();
    const tracks = Array.from({ length: 80 }, (_, i) => track(`t${i}`, `al${i}`));
    const albums = tracks.map((t, i) => album(`al${i}`, [t]));
    index.addSnapshotPage(page({
      library: library(albums.map(a => a.id)),
      albums,
      tracks,
    }));
    index.loaded = true;
    const first = index.album(id('al0'))!;
    expect(index.album(id('al0'))).toBe(first);
    for (let i = 1; i < 80; i++) expect(index.album(id(`al${i}`))).toBeDefined();
    // Evicted after exceeding the 64-entry detail LRU, recomposing cleanly on demand.
    const recomposed = index.album(id('al0'))!;
    expect(recomposed).toEqual(first);
    expect(recomposed).not.toBe(first);
  });

  it.each(['album', 'playlist', 'mix', 'artistSummary'] as const)('promotes a %s fast-path hit before eviction', getter => {
    const index = new LibraryIndex();
    const fillers = Array.from({ length: 64 }, (_, i) => artist(`fill${i}`));
    const song = track('t1', 'hot');
    index.addSnapshotPage(page({
      albums: [album('hot', [song])], playlists: [playlist('hot', [song])], mixes: [mix('hot', [song])],
      artists: [artist('hot'), ...fillers], tracks: [song],
    }));
    index.loaded = true;
    const hot = index[getter](id('hot'));
    expect(hot).toBeDefined();
    const oldest = index.artistSummary(fillers[0]!.id);
    for (const artist of fillers.slice(1, -1)) index.artistSummary(artist.id);
    expect(index[getter](id('hot'))).toBe(hot);
    index.artistSummary(fillers.at(-1)!.id);
    expect(index[getter](id('hot'))).toBe(hot);
    expect(index.artistSummary(fillers[0]!.id)).not.toBe(oldest);
  });

  it('invalidates only affected compositions when patching a track and updates likedOrder incrementally', () => {
    const t1 = track('t1', 'al1');
    const t2 = track('t2', 'al2');
    const t3 = track('t3', 'al3');
    const al1 = album('al1', [t1]);
    const al2 = album('al2', [t2]);
    const pl1 = playlist('pl1', [t1]);
    const pl2 = playlist('pl2', [t2]);
    const m1 = mix('m1', [t1]);
    const m2 = mix('m2', [t2]);
    const index = new LibraryIndex();
    index.addSnapshotPage(page({
      library: library([al1.id, al2.id, pl1.id, pl2.id, m1.id, m2.id, LIKED_SONGS_ID]),
      albums: [al1, al2],
      playlists: [pl1, pl2],
      mixes: [m1, m2],
      likes: [
        { id: t2.id, key: syncTrackKey(t2), likedAt: '2026-11-01T00:00:00.000Z' },
        { id: t3.id, key: syncTrackKey(t3), likedAt: '2026-11-03T00:00:00.000Z' },
      ],
      tracks: [t1, t2, t3],
    }));
    index.loaded = true;

    const album1 = index.album(al1.id)!;
    const album2 = index.album(al2.id)!;
    const playlist1 = index.playlist(pl1.id)!;
    const playlist2 = index.playlist(pl2.id)!;
    const mix1 = index.mix(m1.id)!;
    const mix2 = index.mix(m2.id)!;
    const likedBefore = index.likedTracks()!;
    expect(likedBefore.map(song => song.id)).toEqual([t3.id, t2.id]);

    // Patching rating on t1 must not touch al2, pl2, m2, or likedTracks (t1 isn't liked).
    index.patch(planChanges([{ kind: 'patch', entity: 'track', id: t1.id, fields: { rating: 5 } }]));
    const readTrack = vi.spyOn(index.tracks, 'get');
    expect(index.album(al2.id)).toBe(album2);
    expect(index.playlist(pl2.id)).toBe(playlist2);
    expect(index.mix(m2.id)).toBe(mix2);
    expect(index.likedTracks()).toBe(likedBefore);
    expect(readTrack).not.toHaveBeenCalled();

    // Affected compositions recompose cleanly.
    expect(index.album(al1.id)).not.toBe(album1);
    expect(index.playlist(pl1.id)).not.toBe(playlist1);
    expect(index.mix(m1.id)).not.toBe(mix1);
    expect(index.album(al1.id)!.discs[0]!.tracks[0]!.rating).toBe(5);

    // Liking and unliking updates likedOrder incrementally without sorting all likes again.
    const sortSpy = vi.spyOn(Array.prototype, 'sort');
    index.putLike({ id: t1.id, key: syncTrackKey(t1), likedAt: '2026-11-02T00:00:00.000Z' });
    expect(index.likedTracks()!.map(song => song.id)).toEqual([t3.id, t1.id, t2.id]);
    index.dropLike(t1.id);
    expect(index.likedTracks()!.map(song => song.id)).toEqual([t3.id, t2.id]);
    index.patch(planChanges([{ kind: 'patch', entity: 'track', id: t1.id, fields: { liked: true } }]));
    expect(index.likedTracks()!.map(song => song.id)).toEqual([t1.id, t3.id, t2.id]);
    expect(sortSpy).not.toHaveBeenCalled();
    sortSpy.mockRestore();
    readTrack.mockRestore();
  });

  it('tracks single and multi-album keys per recording across patch and dropUnlisted', () => {
    const index = new LibraryIndex();
    const copyA = track('shared', 'al1');
    const copyB = track('shared', 'al2');
    const solo = track('solo', 'al1');
    const al1 = album('al1', [copyA, solo]);
    const al2 = album('al2', [copyB]);
    index.putTrack(copyA);
    index.putTrack(solo);
    index.putAlbum(al1);
    expect(index.recording(copyA.id)?.album?.id).toBe(id('al1'));

    // Adding a second album copy promotes keysOf to a Set and patches both rows.
    index.putTrack(copyB);
    index.putAlbum(al2);
    expect(index.patch(planChanges([{ kind: 'patch', entity: 'track', id: copyA.id, fields: { rating: 4, liked: true } }]))).toBe(true);
    expect(index.tracks.get(syncTrackKey(copyA))?.rating).toBe(4);
    expect(index.tracks.get(syncTrackKey(copyB))?.rating).toBe(4);
    expect(index.likes.has(copyA.id)).toBe(true);

    // Dropping album 2 demotes keysOf back to a single string and keeps copyA patchable.
    index.albums.delete(al2.id);
    index.dropUnlisted();
    expect(index.tracks.has(syncTrackKey(copyB))).toBe(false);
    expect(index.recording(copyA.id)?.album?.id).toBe(id('al1'));
    expect(index.patch(planChanges([{ kind: 'patch', entity: 'track', id: copyA.id, fields: { rating: 5 } }]))).toBe(true);
    expect(index.tracks.get(syncTrackKey(copyA))?.rating).toBe(5);
  });

  it('supports scoped missingRows and missingKeys checks for incremental deltas', () => {
    const { index } = filled();
    const extraTrack = track('t9', null);
    const newPlaylist = playlist('pl2', [extraTrack]);
    index.putPlaylist(newPlaylist);

    expect(index.missingRows({ hash: 'h2', order: { played: [id('al1'), id('missing-row'), LIKED_SONGS_ID] } })).toEqual([id('missing-row')]);
    expect(index.missingRows({ hash: 'h2', order: { played: [id('al1'), LIKED_SONGS_ID] } })).toEqual([]);
    expect(index.missingKeys({ playlists: [], albums: [], mixes: [], likes: [] })).toEqual([]);
    expect(index.missingKeys({ playlists: [newPlaylist] })).toEqual([syncTrackKey(extraTrack)]);
  });

  it('keeps cached detail views and likedTracks valid when unrelated tracks are added or dropped, while invalidating on targeted edits, deletes, likes and merges', () => {
    const t1 = track('t1', 'al1');
    const t2 = track('t2', 'al2');
    const t3 = track('t3', 'al3');
    const al1 = album('al1', [t1]);
    const al2 = album('al2', [t2]);
    const pl1 = playlist('pl1', [t1]);
    const m1 = mix('m1', [t1]);
    const index = new LibraryIndex();
    index.addSnapshotPage(page({
      library: library([al1.id, al2.id, pl1.id, m1.id, LIKED_SONGS_ID]),
      albums: [al1, al2],
      playlists: [pl1],
      mixes: [m1],
      likes: [{ id: t3.id, key: syncTrackKey(t3), likedAt: '2026-11-01T00:00:00.000Z' }],
      tracks: [t1, t2, t3],
    }));
    index.loaded = true;

    const album1 = index.album(al1.id)!;
    const playlist1 = index.playlist(pl1.id)!;
    const mix1 = index.mix(m1.id)!;
    const liked1 = index.likedTracks()!;

    // Adding unrelated tracks and an album grows tracks.size but must not invalidate cached detail views or likedTracks.
    const unrelatedTrack = track('t99', 'al99');
    const unrelatedAlbum = album('al99', [unrelatedTrack]);
    index.applyChanges(changes({
      seq: '2',
      albums: [unrelatedAlbum],
      tracks: [unrelatedTrack],
      library: library([al1.id, al2.id, unrelatedAlbum.id, pl1.id, m1.id, LIKED_SONGS_ID]),
    }));
    const readTrack = vi.spyOn(index.tracks, 'get');
    expect(index.album(al1.id)).toBe(album1);
    expect(index.playlist(pl1.id)).toBe(playlist1);
    expect(index.mix(m1.id)).toBe(mix1);
    expect(index.likedTracks()).toBe(liked1);
    expect(readTrack).not.toHaveBeenCalled();

    // Removing an unrelated album and dropping its unlisted track also preserves unrelated caches.
    index.applyChanges(changes({
      seq: '3',
      removedAlbums: [unrelatedAlbum.id],
      library: library([al1.id, al2.id, pl1.id, m1.id, LIKED_SONGS_ID]),
    }));
    index.dropUnlisted();
    expect(index.tracks.has(syncTrackKey(unrelatedTrack))).toBe(false);
    expect(index.album(al1.id)).toBe(album1);
    expect(index.playlist(pl1.id)).toBe(playlist1);
    expect(index.mix(m1.id)).toBe(mix1);
    expect(index.likedTracks()).toBe(liked1);
    expect(readTrack).not.toHaveBeenCalled();
    readTrack.mockRestore();

    // Direct tracks.delete on a track in a cached album/playlist/mix invalidates those details immediately.
    const album2 = index.album(al2.id)!;
    index.tracks.delete(syncTrackKey(t1));
    expect(index.album(al1.id)).toBeUndefined();
    expect(index.playlist(pl1.id)).toBeUndefined();
    expect(index.mix(m1.id)).toBeUndefined();
    // Unrelated cached album2 and likedTracks remain valid O(1) hits.
    const readAfterDelete = vi.spyOn(index.tracks, 'get');
    expect(index.album(al2.id)).toBe(album2);
    expect(index.likedTracks()).toBe(liked1);
    expect(readAfterDelete).not.toHaveBeenCalled();
    readAfterDelete.mockRestore();

    // Re-inserting a track restores the invalidated details with updated data.
    const t1Updated = { ...t1, title: 'Updated Track 1' };
    index.putTrack(t1Updated);
    expect(index.album(al1.id)?.discs[0]?.tracks[0]?.title).toBe('Updated Track 1');
    expect(index.playlist(pl1.id)?.items[0]?.track.title).toBe('Updated Track 1');
    expect(index.mix(m1.id)?.tracks[0]?.title).toBe('Updated Track 1');

    // Direct tracks.set mutation invalidates watching detail and likedTracks when liked.
    const t3Updated = { ...t3, title: 'Liked Renamed' };
    index.tracks.set(syncTrackKey(t3), t3Updated);
    expect(index.likedTracks()?.[0]?.title).toBe('Liked Renamed');

    // Merge scenario: recording merged under a new key updates album, playlist, mix and like while keeping unrelated caches intact.
    const mergedTrack = track('t1-merged', 'al1');
    const mergedAlbum = album('al1', [mergedTrack]);
    const mergedPlaylist = playlist('pl1', [mergedTrack]);
    const mergedMix = mix('m1', [mergedTrack]);
    index.applyChanges(changes({
      seq: '4',
      tracks: [mergedTrack],
      albums: [mergedAlbum],
      playlists: [mergedPlaylist],
      mixes: [mergedMix],
      likes: [{ id: t3.id, key: syncTrackKey(mergedTrack), likedAt: '2026-11-05T00:00:00.000Z' }],
    }));
    index.dropUnlisted();
    expect(index.album(al1.id)?.discs[0]?.tracks[0]?.id).toBe(mergedTrack.id);
    expect(index.playlist(pl1.id)?.items[0]?.track.id).toBe(mergedTrack.id);
    expect(index.mix(m1.id)?.tracks[0]?.id).toBe(mergedTrack.id);
    expect(index.likedTracks()?.[0]?.id).toBe(mergedTrack.id);
    const readAfterMerge = vi.spyOn(index.tracks, 'get');
    expect(index.album(al2.id)).toBe(album2);
    expect(readAfterMerge).not.toHaveBeenCalled();
    readAfterMerge.mockRestore();

    // tracks.clear() invalidates every cached detail and likedTracks.
    index.tracks.clear();
    expect(index.album(al2.id)).toBeUndefined();
    expect(index.likedTracks()).toBeUndefined();
  });

  it('serves playlistSummaries once synced without waiting for loaded track hydration', () => {
    const index = new LibraryIndex();
    const one = track('t1', 'al1');
    const pl = playlist('pl1', [one]);
    expect(index.playlistSummaries()).toBeUndefined();
    index.playlists.set(pl.id, { ...pl });
    index.seq = '1';
    index.library = library([pl.id]);
    expect(index.loaded).toBe(false);
    expect(index.synced).toBe(true);
    expect(index.playlistSummaries()?.map(item => item.id)).toEqual([pl.id]);
  });
});
