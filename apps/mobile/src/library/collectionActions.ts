import { queryKeys, type PlaybackContext } from '@squirmy/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter, type Href } from 'expo-router';
import { useCallback, useRef } from 'react';
import { Platform, Share } from 'react-native';
import { useServerUrl, useSignedInApi, type Api } from '../account/AccountProvider';
import { useTrackStore } from '../data/library';
import { useLibraryStore } from '../library-store/hooks';
import { useRealtime } from '../data/realtime';
import { useViewer } from '../downloads/DownloadsProvider';
import { usePlaybackActions } from '../playback';
import { playbackStatus } from '../player/usePlaybackStatus';
import type { RowAction } from './BrowseControls';
import { useCapabilities } from './capabilities';
import { loadFailure } from '../data/errors';
import { collectionActions, pinTarget, type CollectionRunners } from './collectionMenu';
import { useStartGuard } from './pending';
import { reportQueued } from './queued';
import type { Collection } from './shared';
import { showAlert } from '../dialog';
import { pageHref, useCurrentTab } from './links';
import { loadRest, uniqueTracks } from './loadAll';
import { useShareChoices } from './shareLink';
import { useMixCommands } from './useMixCommands';

/**
 * Plays or queues an album from its tile: its tracks come from the cached page when there is
 * one, otherwise from the server. `pending` is true while that request is out; taps meanwhile
 * are ignored. The menu has closed by then, so a failure to queue shows in the player.
 */
export function useAlbumPlayer() {
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const tracks = useTrackStore();
  const actions = usePlaybackActions();
  const starts = useStartGuard();
  const load = (api: Api, albumId: string) => queryClient.ensureQueryData({ queryKey: queryKeys.album(albumId), queryFn: () => api.catalog.album(albumId) })
    .then(album => {
      const list = album.discs.flatMap(disc => disc.tracks);
      tracks.prime(list);
      return { album, list };
    });
  const play = (albumId: string, shuffle = false) => {
    if (!api) return;
    starts.run(albumId, () => load(api, albumId).then(({ album, list }) => {
      actions.playTracks(list, { shuffle, context: { type: 'album', id: album.id, title: album.title } });
    }, () => playbackStatus.report({ message: 'Couldn’t play this album' })));
  };
  const enqueue = (albumId: string, title: string, placement: 'next' | 'last') => {
    if (!api) return;
    starts.run(`${albumId}:${placement}`, () => load(api, albumId).then(({ list }) => {
      actions.enqueue(list, placement);
      reportQueued(title, placement);
    }, () => playbackStatus.report({ message: `Couldn’t queue “${title}”` })));
  };
  return { play, enqueue, pending: starts.pending };
}

/**
 * Pins a collection to the top of the Library, on every device, or unpins it. The Library is
 * read again once the server has it, which moves the item; a refusal is said in an alert.
 */
export function usePinCollection() {
  const api = useSignedInApi();
  const { pins } = useCapabilities();
  const queryClient = useQueryClient();
  return (item: Collection, pinned: boolean) => {
    const target = pinTarget(item);
    if (!api || !pins || !target) return;
    const [kind, id] = target;
    void (pinned ? api.userdata.pin(kind, id) : api.userdata.unpin(kind, id))
      .then(() => {
        const preview = item.preview;
        if (pinned && preview && api.external?.rememberPin) {
          const info = { playedAt: null, pinned: true };
          if (preview.kind === 'album') api.external.rememberPin({ ...info, kind: 'album', album: preview.summary });
          if (preview.kind === 'artist') api.external.rememberPin({ ...info, kind: 'artist', artist: preview.summary });
          if (preview.kind === 'playlist') api.external.rememberPin({ ...info, kind: 'playlist', playlist: preview.summary });
        }
        return queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() });
      })
      .catch((error: unknown) => {
        const { connection, description } = loadFailure(error);
        showAlert(pinned ? `Couldn’t pin “${item.title}”` : `Couldn’t unpin “${item.title}”`, connection ? 'Check your connection to the server.' : description);
      });
  };
}

/**
 * Plays a mix from its tile: its songs from the cached page when there is one, otherwise from
 * the server, as `useAlbumPlayer` does for an album.
 */
export function useMixPlayer() {
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const tracks = useTrackStore();
  const actions = usePlaybackActions();
  const starts = useStartGuard();
  return (mixId: string, shuffle = false) => {
    if (!api) return;
    starts.run(mixId, () => queryClient.ensureQueryData({ queryKey: queryKeys.mix(mixId), queryFn: () => api.radio.mix(mixId) }).then(mix => {
      tracks.prime(mix.tracks);
      actions.playTracks(mix.tracks, { shuffle, context: { type: 'mix', id: mix.id, title: mix.name } });
    }, () => playbackStatus.report({ message: 'Couldn’t play this mix' })));
  };
}

/** A song as the playback actions take it. */
type Song = Parameters<ReturnType<typeof usePlaybackActions>['playTracks']>[0][number];

/** The most songs a page of the server's lists holds. */
const bulkPage = 200;

/**
 * iOS: plays or queues any collection from its tile (`CollectionRunners.full`): a playlist,
 * Liked Songs and Recently Played from the device's library when it holds them, else from the
 * server, an artist's top songs and a mix from their pages' answers. As for an album, taps while
 * one is loading are ignored, and a failure shows in the player.
 */
export function useCollectionPlayer() {
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  const tracks = useTrackStore();
  const store = useLibraryStore();
  const actions = usePlaybackActions();
  const starts = useStartGuard();
  const load = async (api: Api, item: Collection): Promise<{ songs: readonly Song[]; context: PlaybackContext }> => {
    switch (item.kind) {
      case 'playlist': {
        const playlist = store?.index.playlist(item.key) ?? await api.userdata.playlist(item.key);
        return { songs: playlist.items.map(entry => entry.track), context: { type: 'playlist', id: playlist.id, title: playlist.name } };
      }
      case 'liked': {
        const stored = store?.serves() ? store.index.likedTracks() : undefined;
        const page = (cursor?: string, limit = bulkPage) => api.userdata.likes('track', { cursor, limit });
        const songs: readonly Song[] = stored ?? await page().then(first => loadRest(first.items, first.nextCursor, page));
        return { songs, context: { type: 'liked', id: null, title: 'Liked Songs' } };
      }
      case 'recent': {
        const page = (cursor?: string, limit = bulkPage) => api.userdata.history({ cursor, limit });
        const items = await page().then(first => loadRest(first.items, first.nextCursor, page));
        return { songs: uniqueTracks(items.map(entry => entry.track)), context: { type: 'history', id: null, title: 'Recently Played' } };
      }
      case 'artist': {
        const artist = await queryClient.ensureQueryData({ queryKey: queryKeys.artist(item.key), queryFn: () => api.catalog.artist(item.key) });
        return { songs: artist.topTracks, context: { type: 'artist', id: artist.id, title: artist.name } };
      }
      case 'mix': {
        const mix = await queryClient.ensureQueryData({ queryKey: queryKeys.mix(item.key), queryFn: () => api.radio.mix(item.key) });
        return { songs: mix.tracks, context: { type: 'mix', id: mix.id, title: mix.name } };
      }
      case 'album': {
        const album = await queryClient.ensureQueryData({ queryKey: queryKeys.album(item.key), queryFn: () => api.catalog.album(item.key) });
        return { songs: album.discs.flatMap(disc => disc.tracks), context: { type: 'album', id: album.id, title: album.title } };
      }
    }
  };
  const loaded = (api: Api, item: Collection) => load(api, item).then(result => {
    tracks.prime(result.songs);
    if (!result.songs.length) throw new Error('empty');
    return result;
  });
  const play = (item: Collection, shuffle: boolean) => {
    if (!api) return;
    starts.run(`${item.kind}:${item.key}`, () => loaded(api, item).then(({ songs, context }) => {
      actions.playTracks(songs, { shuffle, context });
    }, () => playbackStatus.report({ message: `Couldn’t play “${item.title}”` })));
  };
  const enqueue = (item: Collection, placement: 'next' | 'last') => {
    if (!api) return;
    starts.run(`${item.kind}:${item.key}:${placement}`, () => loaded(api, item).then(({ songs }) => {
      actions.enqueue(songs, placement);
      reportQueued(item.title, placement);
    }, () => playbackStatus.report({ message: `Couldn’t queue “${item.title}”` })));
  };
  return { play, enqueue };
}

/**
 * iOS: a tile's Share. An album or playlist shares a public link, chosen in a submenu of how
 * long it works (`useShareChoices`), where the server allows links; an artist (which has no link
 * of its own) and anything when links are off share the page's address on the server's web app.
 * Liked Songs, Recently Played and mixes are the viewer's own and have no Share.
 */
function useTileShare() {
  const choices = useShareChoices();
  const serverUrl = useServerUrl();
  const { sharing } = useCapabilities();
  return (item: Collection): RowAction | null => {
    if (!sharing) return null;
    const page = item.kind === 'album' || item.kind === 'playlist' || item.kind === 'artist' ? item.kind : null;
    if (!page) return null;
    const linked = page !== 'artist' ? choices({
      kind: page, id: item.key, title: item.title, artwork: item.artwork ?? item.artworks?.[0],
      by: item.kind === 'album' && item.preview?.kind === 'album' ? item.preview.summary.artistCredit : null,
    }) : undefined;
    const icon = 'square.and.arrow.up';
    if (linked) return { title: 'Share', icon, onPress: () => undefined, children: linked };
    return { title: 'Share', icon, onPress: () => void Share.share({ message: `${item.title}\n${serverUrl}/${page}/${encodeURIComponent(item.key)}` }).catch(() => undefined) };
  };
}

/** Full tile menus: the phone and iPad, never the TV (`src/tv/menus.ts`) or Android. */
const fullMenus = Platform.OS === 'ios' && !Platform.isTV;

/** The add-to-playlist sheet for every song of an album: no `trackId`. */
export const albumPlaylistSheet = (albumId: string): Href => ({ pathname: '/add-to-playlist', params: { albumId } });

/** `collectionActions` for the signed-in viewer. The function changes only when what the menus offer does. */
export function useCollectionActions(): (item: Collection) => RowAction[] {
  const router = useRouter();
  const { offline } = useRealtime();
  const viewer = useViewer();
  const capabilities = useCapabilities();
  const albumPlayer = useAlbumPlayer();
  const playMix = useMixPlayer();
  const mixCommands = useMixCommands();
  const tab = useCurrentTab();
  const pin = usePinCollection();
  const player = useCollectionPlayer();
  const share = useTileShare();
  const latest = useRef<CollectionRunners>(null!);
  latest.current = {
    playAlbum: (albumId, shuffle) => albumPlayer.play(albumId, shuffle),
    enqueueAlbum: (item, placement) => albumPlayer.enqueue(item.key, item.title, placement),
    addAlbumToPlaylist: albumId => router.push(albumPlaylistSheet(albumId)),
    open: href => router.push(href),
    pin,
    mix: {
      play: (item, shuffle) => playMix(item.key, shuffle),
      actions: item => {
        const mix = { id: item.key, name: item.title };
        return {
          refresh: () => mixCommands.refresh(mix),
          edit: () => router.push({ pathname: '/custom-mix', params: { id: item.key } }),
          snapshot: () => mixCommands.snapshot(mix, playlistId => router.navigate(pageHref(tab, 'playlist', playlistId))),
          remove: () => mixCommands.remove(mix),
        };
      },
    },
    full: { play: player.play, enqueue: player.enqueue, share },
  };
  return useCallback((item: Collection) => collectionActions(item, {
    offline, viewer,
    sharing: capabilities.sharing,
    similarAlbum: capabilities.similarAlbum,
    similarArtist: capabilities.similarArtist,
    playlists: capabilities.playlists,
    customMixes: capabilities.customMixes,
    pins: capabilities.pins,
  }, {
    playAlbum: (albumId, shuffle) => latest.current.playAlbum(albumId, shuffle),
    enqueueAlbum: (collection, placement) => latest.current.enqueueAlbum(collection, placement),
    addAlbumToPlaylist: albumId => latest.current.addAlbumToPlaylist(albumId),
    open: href => latest.current.open(href),
    pin: (collection, pinned) => latest.current.pin(collection, pinned),
    mix: {
      play: (collection, shuffle) => latest.current.mix!.play(collection, shuffle),
      actions: collection => latest.current.mix!.actions(collection),
    },
    ...fullMenus ? { full: {
      play: (collection, shuffle) => latest.current.full!.play(collection, shuffle),
      enqueue: (collection, placement) => latest.current.full!.enqueue(collection, placement),
      share: collection => latest.current.full!.share(collection),
    } } : {},
  }), [capabilities.customMixes, capabilities.pins, capabilities.playlists, capabilities.sharing, capabilities.similarAlbum, capabilities.similarArtist, offline, viewer]);
}
