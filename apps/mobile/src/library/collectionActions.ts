import { queryKeys } from '@squirmy/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter, type Href } from 'expo-router';
import { useCallback, useRef } from 'react';
import { useSignedInApi, type Api } from '../account/AccountProvider';
import { useTrackStore } from '../data/library';
import { useRealtime } from '../data/realtime';
import { useViewer } from '../downloads/DownloadsProvider';
import { usePlaybackActions } from '../playback';
import { playbackStatus } from '../player/usePlaybackStatus';
import type { RowAction } from './BrowseControls';
import { loadFailure } from '../data/errors';
import { collectionActions, pinTarget, type CollectionRunners } from './collectionMenu';
import { useStartGuard } from './pending';
import { reportQueued } from './queued';
import type { Collection } from './shared';
import { showAlert } from '../dialog';
import { pageHref, useCurrentTab } from './links';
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
    }));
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
  const queryClient = useQueryClient();
  return (item: Collection, pinned: boolean) => {
    const target = pinTarget(item);
    if (!api || !target) return;
    const [kind, id] = target;
    void (pinned ? api.userdata.pin(kind, id) : api.userdata.unpin(kind, id))
      .then(() => queryClient.invalidateQueries({ queryKey: queryKeys.libraryItems() }))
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

/** The add-to-playlist sheet for every song of an album: no `trackId`. */
export const albumPlaylistSheet = (albumId: string): Href => ({ pathname: '/add-to-playlist', params: { albumId } });

/** `collectionActions` for the signed-in viewer. The function changes only when what the menus offer does. */
export function useCollectionActions(): (item: Collection) => RowAction[] {
  const router = useRouter();
  const { offline } = useRealtime();
  const viewer = useViewer();
  const albumPlayer = useAlbumPlayer();
  const playMix = useMixPlayer();
  const mixCommands = useMixCommands();
  const tab = useCurrentTab();
  const pin = usePinCollection();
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
  };
  return useCallback((item: Collection) => collectionActions(item, { offline, viewer }, {
    playAlbum: (albumId, shuffle) => latest.current.playAlbum(albumId, shuffle),
    enqueueAlbum: (collection, placement) => latest.current.enqueueAlbum(collection, placement),
    addAlbumToPlaylist: albumId => latest.current.addAlbumToPlaylist(albumId),
    open: href => latest.current.open(href),
    pin: (collection, pinned) => latest.current.pin(collection, pinned),
    mix: {
      play: (collection, shuffle) => latest.current.mix!.play(collection, shuffle),
      actions: collection => latest.current.mix!.actions(collection),
    },
  }), [offline, viewer]);
}
