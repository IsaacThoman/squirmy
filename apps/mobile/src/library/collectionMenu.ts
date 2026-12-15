import { albumPresentation, type Viewer } from '@squirmy/client-core';
import { LIKED_SONGS_ID, type LibraryPinKind } from '@squirmy/contracts';
import type { Href } from 'expo-router';
import { albumActions, playActions } from './albumActions';
import { mixActions, type MixMenuRunners } from './mixActions';
import type { RowAction } from './BrowseControls';
import type { Collection } from './shared';

/** What a collection's menu runs; `open` pushes a page of the tab, `pin` pins or unpins it. */
export type CollectionRunners = {
  playAlbum: (albumId: string, shuffle: boolean) => void;
  /** Loads the album's songs when they are not cached, then queues what plays. */
  enqueueAlbum: (item: Collection, placement: 'next' | 'last') => void;
  /** Opens the add-to-playlist sheet for the whole album. */
  addAlbumToPlaylist: (albumId: string) => void;
  open: (href: Href) => void;
  pin: (item: Collection, pinned: boolean) => void;
  /** A mix's tile plays it and offers its own entries (`mixActions`); without these it only opens. */
  mix?: { play: (item: Collection, shuffle: boolean) => void; actions: (item: Collection) => MixMenuRunners };
  /**
   * iOS: a tile's menu is its page's ⋯, never a lone Open (a tap opens it already). `play` and
   * `enqueue` load and play the songs of any collection (a playlist, Liked Songs, Recently
   * Played, an artist's top songs, a mix); `share` is the tile's Share entry, or null where it has
   * none (Liked Songs, a mix, offline).
   */
  full?: {
    play: (item: Collection, shuffle: boolean) => void;
    enqueue: (item: Collection, placement: 'next' | 'last') => void;
    share: (item: Collection) => RowAction | null;
  };
};

/** An album tile on an artist's page: its menu goes to the album's other artists only. */
export function besideArtist(collection: Collection, artistId: string): Collection {
  const artists = collection.artists?.filter(artist => artist.id !== artistId);
  return artists && artists.length !== collection.artists?.length ? { ...collection, artists, otherArtists: true } : collection;
}

/** The kind and id that pin a collection to the top of the Library (`PUT /me/pins/:kind/:id`); null for what cannot be pinned. */
export function pinTarget(item: Collection): [LibraryPinKind, string] | null {
  switch (item.kind) {
    case 'liked': return ['liked', LIKED_SONGS_ID];
    case 'recent': return null;
    default: return [item.kind, item.key];
  }
}

export type CollectionMenuContext = {
  offline: boolean;
  viewer: Viewer | null | undefined;
  sharing?: boolean;
  similarAlbum?: boolean;
  similarArtist?: boolean;
  playlists?: boolean;
  customMixes?: boolean;
  pins?: boolean;
};

/**
 * The menu of a tile: an album has its page's menu (`albumActions`) but for saving, as its
 * row in Search does; anything else opens (Android, the TV). On iOS (`full`) every kind has its
 * page's: Play, Shuffle, Play Next, Add to Queue, then Similar Songs and Share where it has
 * them, and a mix its own entries. Saving and downloading stay on the pages, which show their
 * state. In the Library, where it is known whether an item is pinned, Pin or Unpin ends the
 * menu. Offline only what opens a page is offered, which on iOS is no menu at all.
 */
export function collectionActions(item: Collection, context: CollectionMenuContext, run: CollectionRunners): RowAction[] {
  const actions = ownActions(item, context, run);
  if (context.pins === false || item.pinned === undefined || context.offline || !pinTarget(item)) return actions;
  const pinned = item.pinned;
  return [...actions, pinned
    ? { title: 'Unpin', icon: 'pin.slash', onPress: () => run.pin(item, false) }
    : { title: 'Pin to top', icon: 'pin', onPress: () => run.pin(item, true) }];
}

function ownActions(item: Collection, context: CollectionMenuContext, run: CollectionRunners): RowAction[] {
  if (run.full) return fullActions(item, context, run, run.full);
  const { offline, viewer, similarAlbum = true, similarArtist = true, playlists = true, customMixes = true } = context;
  const open = { title: 'Open', icon: 'music.note.list', onPress: () => run.open(item.href) };
  if (item.kind === 'album') {
    const { similarSongsHref } = item;
    const plays = !offline && !item.dim && albumPresentation({ availability: item.availability ?? 'full', artists: item.artists }, viewer) === 'normal';
    const artists = item.artists ?? [];
    const entries = albumActions({ plays, offline, artists, named: item.otherArtists }, {
      play: shuffle => run.playAlbum(item.key, shuffle),
      enqueue: placement => run.enqueueAlbum(item, placement),
      openSimilar: similarAlbum && similarSongsHref ? () => run.open(similarSongsHref) : undefined,
      addToPlaylist: playlists ? () => run.addAlbumToPlaylist(item.key) : undefined,
      goToArtist: index => run.open(artists[index]!.href),
    });
    return entries.length ? entries : [open];
  }
  if (item.kind === 'mix' && run.mix && !offline) {
    const mix = run.mix;
    return [
      { title: 'Play', icon: 'play.fill', onPress: () => mix.play(item, false), quick: true },
      { title: 'Shuffle', icon: 'shuffle', onPress: () => mix.play(item, true), quick: true },
      open,
      ...customMixes ? mixActions(item, { offline }, mix.actions(item)) : [],
    ];
  }
  if (item.kind === 'artist' && !offline && !item.dim && similarArtist && item.similarSongsHref) {
    return [open, { title: 'Similar songs', icon: 'waveform', onPress: () => run.open(item.similarSongsHref!) }];
  }
  return [open];
}

/** iOS: a tile's menu as its page's ⋯ (`CollectionRunners.full`). */
function fullActions(item: Collection, { offline, viewer, sharing = true, similarAlbum = true, similarArtist = true, playlists = true, customMixes = true }: CollectionMenuContext,
  run: CollectionRunners, full: NonNullable<CollectionRunners['full']>): RowAction[] {
  if (offline) return [];
  const share = sharing ? full.share(item) : null;
  const plays = (shuffle: boolean) => full.play(item, shuffle);
  const queues = (placement: 'next' | 'last') => full.enqueue(item, placement);
  if (item.kind === 'album') {
    const { similarSongsHref } = item;
    const plays = !item.dim && albumPresentation({ availability: item.availability ?? 'full', artists: item.artists }, viewer) === 'normal';
    const artists = item.artists ?? [];
    return [...albumActions({ plays, offline, artists, named: item.otherArtists }, {
      play: shuffle => run.playAlbum(item.key, shuffle),
      enqueue: placement => run.enqueueAlbum(item, placement),
      openSimilar: similarAlbum && similarSongsHref ? () => run.open(similarSongsHref) : undefined,
      addToPlaylist: playlists ? () => run.addAlbumToPlaylist(item.key) : undefined,
      goToArtist: index => run.open(artists[index]!.href),
    }), ...share ? [share] : []];
  }
  if (item.dim) return [];
  const similar: RowAction[] = item.kind === 'artist' && similarArtist && item.similarSongsHref
    ? [{ title: 'Similar songs', icon: 'waveform', onPress: () => run.open(item.similarSongsHref!) }] : [];
  const own = item.kind === 'mix' && run.mix && customMixes ? mixActions(item, { offline, titleCase: true }, run.mix.actions(item)) : [];
  return [...playActions(true, { play: plays, enqueue: queues }), ...similar, ...share ? [share] : [], ...own];
}
