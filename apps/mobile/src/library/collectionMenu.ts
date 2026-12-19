import { albumPresentation, isArtistBlocked, type Viewer } from '@squirmy/client-core';
import type { LibraryPinKind } from '@squirmy/contracts';
import { LIKED_SONGS_ID } from '@squirmy/contracts/runtime';
import type { Href } from 'expo-router';
import { albumActions, playActions } from './albumActions';
import { mixActions, type MixMenuRunners } from './mixActions';
import type { RowAction } from './BrowseControls';
import type { Collection } from './shared';

/** Load and play a whole collection, or an artist's top songs, directly from its tile. */
export type CollectionPlayer = {
  play: (item: Collection, shuffle: boolean) => void;
  enqueue: (item: Collection, placement: 'next' | 'last') => void;
};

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
  /** Android's sheet keeps Open and puts the page's quick playback row above it. */
  quick?: CollectionPlayer;
  /** iOS uses the page's menu, including Share where available, and omits Open. */
  full?: CollectionPlayer & { share: (item: Collection) => RowAction | null };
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
 * row in Search does. On the phones the other collections get the same playback actions.
 * Android and the TV keep Open. Saving and downloading stay on the pages, which show their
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
  if (offline) return [open];
  const { quick } = run;
  const blocked = quick && item.kind === 'artist' && (isArtistBlocked(item.key, viewer) || (item.preview?.kind === 'artist' && item.preview.summary.blocked));
  const playback = quick ? playActions(!item.dim && !item.empty && !blocked, {
    play: shuffle => quick.play(item, shuffle),
    enqueue: placement => quick.enqueue(item, placement),
  }) : [];
  if (item.kind === 'mix' && run.mix) {
    const mix = run.mix;
    return [
      ...quick ? playback : [
        { title: 'Play', icon: 'play.fill', onPress: () => mix.play(item, false), quick: true },
        { title: 'Shuffle', icon: 'shuffle', onPress: () => mix.play(item, true), quick: true },
      ],
      open,
      ...customMixes ? mixActions(item, { offline }, mix.actions(item)) : [],
    ];
  }
  if (item.kind === 'artist' && !item.dim && !blocked && similarArtist && item.similarSongsHref) {
    return [...playback, open, { title: 'Similar songs', icon: 'waveform', onPress: () => run.open(item.similarSongsHref!) }];
  }
  return [...playback, open];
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
