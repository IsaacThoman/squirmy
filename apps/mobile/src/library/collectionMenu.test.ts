import { describe, expect, it, vi } from 'vitest';
import { besideArtist, collectionActions, pinTarget } from './collectionMenu';
import { albumCollection, artistCollection, likedCollection, mixCollection, playlistCollection, recentCollection } from './collections';
import { artist, mix, playlist, track } from '../library-store/testRows';
import type { Collection } from './shared';

const album = albumCollection({
  id: 'a1', mbid: null, title: 'Kid A', artistCredit: 'Radiohead', artwork: null, availability: 'full', type: 'album',
  year: 2000, trackCount: 10, ownedTrackCount: 10, artists: [{ id: 'r1', name: 'Radiohead' }],
}, (page, id) => `/${page}/${id}`);
const online = { offline: false, viewer: null };
const runners = () => ({ playAlbum: vi.fn(), enqueueAlbum: vi.fn(), addAlbumToPlaylist: vi.fn(), open: vi.fn(), pin: vi.fn() });
const albumEntries = ['Play', 'Shuffle', 'Play next', 'Add to queue', 'Similar songs', 'Add to playlist'];

describe('collectionActions', () => {
  it('gives an album its page’s menu but for saving, each entry running what it says', () => {
    const run = runners();
    const actions = collectionActions(album, online, run);
    expect(actions.map(action => action.title)).toEqual([...albumEntries, 'Go to artist']);
    for (const action of actions) action.onPress();
    expect(run.playAlbum.mock.calls).toEqual([['a1', false], ['a1', true]]);
    expect(run.enqueueAlbum.mock.calls).toEqual([[album, 'next'], [album, 'last']]);
    expect(run.addAlbumToPlaylist).toHaveBeenCalledWith('a1');
    expect(run.open.mock.calls).toEqual([['/songs/similar-album~a1'], ['/artist/r1']]);
  });

  it('leaves the page\'s own artist out on an artist\'s page, naming any other', () => {
    expect(collectionActions(besideArtist(album, 'r1'), online, runners()).map(action => action.title))
      .toEqual(albumEntries);
    const duet = { ...album, artists: [{ id: 'a', name: 'A', href: '/artist/a' }, { id: 'b', name: 'B', href: '/artist/b' }] };
    const run = runners();
    const actions = collectionActions(besideArtist(duet, 'a'), online, run);
    expect(actions.map(action => action.title)).toEqual([...albumEntries, 'Go to B']);
    actions.at(-1)!.onPress();
    expect(run.open).toHaveBeenCalledWith('/artist/b');
    expect(besideArtist(album, 'elsewhere')).toBe(album);
  });

  it('names each artist of an album with several', () => {
    const titles = collectionActions({ ...album, artists: [{ id: 'a', name: 'A', href: '/artist/a' }, { id: 'b', name: 'B', href: '/artist/b' }] }, online,
      runners()).map(action => action.title);
    expect(titles).toEqual([...albumEntries, 'Go to A', 'Go to B']);
  });

  it('offers no playing or queueing for a gray album, and offline nothing that needs the server', () => {
    const run = runners();
    // As on web, a gray album's songs can still go in a playlist.
    expect(collectionActions({ ...album, dim: true }, online, run).map(action => action.title)).toEqual(['Add to playlist', 'Go to artist']);
    expect(collectionActions({ ...album, availability: 'on_demand' }, online, run).map(action => action.title)).toEqual(['Add to playlist', 'Go to artist']);
    expect(collectionActions({ ...album, availability: 'on_demand' }, { offline: false, viewer: { role: 'member', canAcquire: true } }, run)
      .map(action => action.title)).toEqual([...albumEntries, 'Go to artist']);
    expect(collectionActions(album, { offline: true, viewer: null }, run).map(action => action.title)).toEqual(['Go to artist']);
  });

  it('offers Similar songs for an artist tile online, and only Open offline or when dimmed', () => {
    const run = runners();
    const artist = artistCollection({ id: 'r1', mbid: null, name: 'Radiohead', image: null, inLibrary: true, blocked: false }, (page, id) => `/${page}/${id}`);
    const actions = collectionActions(artist, online, run);
    expect(actions.map(action => action.title)).toEqual(['Open', 'Similar songs']);
    actions[1]!.onPress();
    expect(run.open).toHaveBeenCalledWith('/songs/similar-artist~r1');
    expect(collectionActions(artist, { offline: true, viewer: null }, run).map(action => action.title)).toEqual(['Open']);
    expect(collectionActions({ ...artist, dim: true }, online, run).map(action => action.title)).toEqual(['Open']);
  });

  it('opens anything else', () => {
    const run = runners();
    const actions = collectionActions({ key: 'liked', kind: 'liked', title: 'Liked Songs', subtitle: 'Playlist', href: '/playlist/liked' }, online, run);
    expect(actions.map(action => action.title)).toEqual(['Open']);
    actions[0]!.onPress();
    expect(run.open).toHaveBeenCalledWith('/playlist/liked');
  });

  it('ends with Pin or Unpin where it is known whether the item is pinned, and runs it', () => {
    const run = runners();
    const liked: Collection = { key: 'liked', kind: 'liked', title: 'Liked Songs', subtitle: 'Playlist', href: '/playlist/liked', pinned: false };
    const actions = collectionActions(liked, online, run);
    expect(actions.map(action => action.title)).toEqual(['Open', 'Pin to top']);
    actions[1]!.onPress();
    expect(run.pin).toHaveBeenCalledWith(liked, true);
    expect(collectionActions({ ...album, pinned: true }, online, run).map(action => action.title)).toEqual([...albumEntries, 'Go to artist', 'Unpin']);
    // Not where it is unknown, nor offline.
    expect(collectionActions(album, online, run).map(action => action.title)).not.toContain('Pin to top');
    expect(collectionActions({ ...liked, pinned: true }, { offline: true, viewer: null }, run).map(action => action.title)).toEqual(['Open']);
  });

  it('pins Liked Songs by its own id, and anything else by its key', () => {
    expect(pinTarget({ key: 'liked', kind: 'liked', title: 'Liked Songs', subtitle: '', href: '/' })).toEqual(['liked', '00000000-0000-0000-0000-000000000000']);
    expect(pinTarget(album)).toEqual(['album', 'a1']);
    expect(pinTarget({ key: 'recent', kind: 'recent', title: 'Recently Played', subtitle: '', href: '/' })).toBeNull();
  });

  describe('Android collection sheets', () => {
    const quick = () => ({ play: vi.fn(), enqueue: vi.fn() });
    const link = (page: string, id: string) => `/${page}/${id}`;
    const song = track('1', '2');
    const playing = ['Play', 'Shuffle', 'Play next', 'Add to queue'];
    const list = playlistCollection(playlist('3', [song]), link);
    const liked = likedCollection(link);
    const recently = recentCollection(link);
    const performer = artistCollection(artist('4'), link);

    it.each([list, liked, recently, performer])('gives $kind a working quick row above Open', item => {
      const run = { ...runners(), quick: quick() };
      const actions = collectionActions(item, online, run);
      expect(actions.filter(action => action.quick).map(action => action.title)).toEqual(playing);
      expect(actions.slice(4).map(action => action.title)).toEqual(item.kind === 'artist' ? ['Open', 'Similar songs'] : ['Open']);
      for (const action of actions.slice(0, 5)) action.onPress();
      expect(run.quick.play.mock.calls).toEqual([[item, false], [item, true]]);
      expect(run.quick.enqueue.mock.calls).toEqual([[item, 'next'], [item, 'last']]);
      expect(run.open).toHaveBeenCalledExactlyOnceWith(item.href);
    });

    it('retains pinning, offline and dimmed fallbacks, and the album’s own menu', () => {
      const run = { ...runners(), quick: quick() };
      const pinned = { ...list, pinned: true };
      expect(collectionActions(pinned, online, run).map(action => action.title)).toEqual([...playing, 'Open', 'Unpin']);
      expect(collectionActions({ ...recently, pinned: false }, online, run).map(action => action.title)).toEqual([...playing, 'Open']);
      expect(collectionActions(album, online, run).map(action => action.title)).toEqual([...albumEntries, 'Go to artist']);
      for (const item of [pinned, liked, recently, performer]) {
        expect(collectionActions(item, { ...online, offline: true }, run).map(action => action.title)).toEqual(['Open']);
        expect(collectionActions({ ...item, pinned: undefined, dim: true }, online, run).map(action => action.title)).toEqual(['Open']);
      }
      expect(collectionActions(playlistCollection(playlist('5', []), link), online, run).map(action => action.title)).toEqual(['Open']);
      const viewer = { role: 'member' as const, canAcquire: true, blockedArtistIds: [performer.key] };
      expect(collectionActions(performer, { ...online, viewer }, run).map(action => action.title)).toEqual(['Open']);
    });

    it('keeps quick playback when the server lacks similar songs and playlist editing', () => {
      const run = { ...runners(), quick: quick() };
      const limited = { ...online, similarArtist: false, similarAlbum: false, playlists: false };
      expect(collectionActions(performer, limited, run).map(action => action.title)).toEqual([...playing, 'Open']);
      expect(collectionActions(album, limited, run).map(action => action.title)).toEqual([...playing, 'Go to artist']);
    });

    it('keeps a custom mix’s editing actions in sentence case, even for an empty mix', () => {
      const run = { ...runners(), quick: quick(), mix: { play: vi.fn(), actions: () => ({ refresh: vi.fn(), edit: vi.fn(), snapshot: vi.fn(), remove: vi.fn() }) } };
      const item = mixCollection(mix('6', [song], { custom: true }), link);
      const rest = ['Open', 'Refresh now', 'Edit mix', 'Save as playlist', 'Delete mix'];
      const actions = collectionActions(item, online, run);
      expect(actions.map(action => action.title)).toEqual([...playing, ...rest]);
      actions[3]!.onPress();
      expect(run.quick.enqueue).toHaveBeenCalledWith(item, 'last');
      const empty = mixCollection(mix('7', [], { custom: true }), link);
      expect(collectionActions(empty, online, run).map(action => action.title)).toEqual(rest);
      expect(collectionActions(item, { ...online, offline: true }, run).map(action => action.title)).toEqual(['Open']);
    });
  });

  describe('on iOS, as its page’s ⋯', () => {
    const full = () => ({ play: vi.fn(), enqueue: vi.fn(), share: vi.fn((item: Collection) => ({ title: 'Share', icon: 'square.and.arrow.up', onPress: () => item })) });
    const playing = ['Play', 'Shuffle', 'Play next', 'Add to queue'];

    it('plays, queues and shares a playlist, and never offers a lone Open', () => {
      const run = { ...runners(), full: full() };
      const playlist: Collection = { key: 'p1', kind: 'playlist', title: 'Night Drive', subtitle: 'Playlist', href: '/playlist/p1', pinned: false };
      const actions = collectionActions(playlist, online, run);
      expect(actions.map(action => action.title)).toEqual([...playing, 'Share', 'Pin to top']);
      for (const action of actions.slice(0, 4)) action.onPress();
      expect(run.full.play.mock.calls).toEqual([[playlist, false], [playlist, true]]);
      expect(run.full.enqueue.mock.calls).toEqual([[playlist, 'next'], [playlist, 'last']]);
      expect(actions.map(action => action.title)).not.toContain('Open');
    });

    it('gives an artist Similar songs and Share after what plays its top songs', () => {
      const run = { ...runners(), full: full() };
      const artist = artistCollection({ id: 'r1', mbid: null, name: 'Radiohead', image: null, inLibrary: true, blocked: false }, (page, id) => `/${page}/${id}`);
      expect(collectionActions(artist, online, run).map(action => action.title)).toEqual([...playing, 'Similar songs', 'Share']);
    });

    it('leaves Share out where the tile has none, adds it to an album’s, and offers nothing offline', () => {
      const run = { ...runners(), full: { ...full(), share: vi.fn(() => null) } };
      const liked: Collection = { key: 'liked', kind: 'liked', title: 'Liked Songs', subtitle: 'Playlist', href: '/playlist/liked' };
      expect(collectionActions(liked, online, run).map(action => action.title)).toEqual(playing);
      expect(collectionActions(album, online, { ...runners(), full: full() }).map(action => action.title)).toEqual([...albumEntries, 'Go to artist', 'Share']);
      expect(collectionActions(liked, { offline: true, viewer: null }, run)).toEqual([]);
    });

    it('gates sharing, similar songs, playlists and pins by server capability', () => {
      const run = { ...runners(), full: full() };
      const artist = artistCollection({ id: 'r1', mbid: null, name: 'Radiohead', image: null, inLibrary: true, blocked: false }, (page, id) => `/${page}/${id}`);
      expect(collectionActions({ ...album, pinned: false }, { ...online, sharing: false, similarAlbum: true, playlists: true, pins: true }, run).map(a => a.title))
        .toEqual([...albumEntries, 'Go to artist', 'Pin to top']);
      expect(collectionActions(album, { ...online, sharing: false, similarAlbum: false, playlists: false }, run).map(a => a.title))
        .toEqual([...playing, 'Go to artist']);
      expect(collectionActions(artist, { ...online, sharing: false, similarArtist: false }, run).map(a => a.title))
        .toEqual(playing);
    });
  });
});
