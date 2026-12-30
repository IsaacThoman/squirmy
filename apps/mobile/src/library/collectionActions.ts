import type { AlbumDetail, MixDetail, PlaybackContext, PlaylistDetail } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useRouter, type Href } from 'expo-router';
import { useCallback, useMemo, useRef } from 'react';
import { Platform, Share } from 'react-native';
import { useServerUrl, useSignedInApi, type Api } from '../account/AccountProvider';
import { useTrackStore } from '../data/library';
import { presetMixQuery, similarMixQuery } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { useViewer } from '../downloads/DownloadsProvider';
import { useLibraryStore } from '../library-store/hooks';
import { usePlaybackActions } from '../playback';
import { playbackStatus } from '../player/usePlaybackStatus';
import type { RowAction } from './BrowseControls';
import { useCapabilities } from './capabilities';
import { loadFailure } from '../data/errors';
import { collectionActions, pinTarget, type CollectionPlayer, type CollectionRunners } from './collectionMenu';
import { useCollectionStart } from './useCollectionStart';
import { reportQueued } from './queued';
import type { Collection } from './shared';
import { showAlert } from '../dialog';
import { pageHref, useCurrentTab } from './links';
import { loadQueueSongs, loadRest, maxPlayed, uniqueTracks } from './loadAll';
import { emptyHistory, emptyLiked, emptyTopSongs } from './listEmpty';
import { useShareChoices } from './shareLink';
import { useMixCommands } from './useMixCommands';

/**
 * Plays or queues an album from its tile: its tracks come from the cached page when there is
 * one, otherwise from the server. `pending` is true while that request is out; taps meanwhile
 * are ignored. The menu has closed by then, so a failure to queue shows in the player.
 */
export function useAlbumPlayer() {
  const tracks = useTrackStore();
  const actions = usePlaybackActions();
  const starts = useCollectionStart();
  const load = async (api: Api, albumId: string) => {
    const stored = !api.external && starts.store?.serves() ? starts.store.index.album(albumId) : undefined;
    const album: AlbumDetail = stored ?? await starts.queryClient.ensureQueryData({ queryKey: queryKeys.album(albumId), queryFn: () => api.catalog.album(albumId) });
    return { album, list: album.discs.flatMap(disc => disc.tracks) };
  };
  const play = (albumId: string, shuffle = false) => {
    starts.run(albumId, api => load(api, albumId), ({ album, list }) => {
      tracks.prime(list);
      actions.playTracks(list, { shuffle, context: { type: 'album', id: album.id, title: album.title } });
    }, 'Couldn’t play this album');
  };
  const enqueue = (albumId: string, title: string, placement: 'next' | 'last') => {
    starts.run(`${albumId}:${placement}`, api => load(api, albumId), ({ list }) => {
      tracks.prime(list);
      if (actions.enqueue(list, placement)) reportQueued(title, placement);
    }, `Couldn’t queue “${title}”`, 'enqueue');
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
  const store = useLibraryStore();
  return (item: Collection, pinned: boolean) => {
    const target = pinTarget(item);
    if (!api || !pins || !target) return;
    const [kind, id] = target;
    const settle = store?.markPinned(id, pinned);
    void (pinned ? api.userdata.pin(kind, id) : api.userdata.unpin(kind, id))
      .then(() => {
        settle?.(true);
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
        settle?.(false);
        const { connection, description } = loadFailure(error);
        showAlert(pinned ? `Couldn’t pin “${item.title}”` : `Couldn’t unpin “${item.title}”`, connection ? 'Check your connection to the server.' : description);
      });
  };
}

/** A discovery or artist preview may have a temporary id until the server generates it. */
function previewLoader(item: Collection) {
  const preview = item.preview;
  if (preview?.kind !== 'mix' || preview.summary.trackCount !== 0) return;
  const { presetSlug, seed } = preview.summary;
  if (presetSlug) return (api: Api, client: QueryClient) => client.ensureQueryData(presetMixQuery(api, client, presetSlug));
  if (seed?.type === 'artist') return (api: Api, client: QueryClient) => client.ensureQueryData(similarMixQuery(api, client, seed));
}

/** Save the generated mix by its playback id, sharing any pending request from the page or tile. */
export function useMixSnapshot(snapshot: ReturnType<typeof useMixCommands>['snapshot'], open: (id: string) => void) {
  const starts = useCollectionStart();
  return (item: Collection) => {
    const load = previewLoader(item);
    if (!load) return snapshot({ id: item.key, name: item.title }, open);
    starts.run(item.key, api => load(api, starts.queryClient), mix => snapshot(mix, open),
      `Couldn’t save “${item.title}” as a playlist`, 'snapshot');
  };
}

/** A song as the playback actions take it. */
type Song = Parameters<ReturnType<typeof usePlaybackActions>['playTracks']>[0][number];

/** The most songs a page of the server's lists holds. */
const bulkPage = 200;

function emptyCollectionMessage(item: Collection, unavailable = false) {
  switch (item.kind) {
    case 'liked': return unavailable ? 'No liked songs are available to play' : emptyLiked('phone').title;
    case 'recent': return emptyHistory.title;
    case 'artist': return emptyTopSongs.title;
    default: return `“${item.title}” is empty`;
  }
}

/**
 * Plays or queues a collection from its tile. Playlists and Liked Songs come from the device's
 * library when it holds them, Recently Played from the server, an artist's top songs and a
 * mix from their pages' answers. As for an album, taps while one is loading are ignored,
 * and a failure shows in the player.
 */
export function useCollectionPlayer(): CollectionPlayer {
  const tracks = useTrackStore();
  const actions = usePlaybackActions();
  const starts = useCollectionStart();
  const { queryClient, store } = starts;
  const loadLikes = async (api: Api, play: boolean, live: () => boolean) => {
    const stored = store?.serves() ? store.index.likedTracks() : undefined;
    // When adding to an existing queue, read one eligible song past the limit so the player
    // can reject the whole request instead of reporting that a partial addition succeeded.
    const songs: Song[] = [];
    const limit = play ? maxPlayed : maxPlayed + 1;
    let hasLikes = false;
    let cursor: string | undefined;
    do {
      const page = stored ? { items: stored, nextCursor: null } : await api.userdata.likes('track', { cursor, limit: bulkPage });
      if (!live()) break;
      hasLikes ||= page.items.length > 0;
      for (const song of page.items) {
        if (actions.countsForQueue(song)) songs.push(song);
        if (songs.length === limit) break;
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor && songs.length < limit);
    return { songs, unavailable: hasLikes && !songs.length };
  };
  const load = async (api: Api, item: Collection, play: boolean, live: () => boolean): Promise<{ songs: readonly Song[]; context: PlaybackContext; unavailable?: boolean }> => {
    switch (item.kind) {
      case 'playlist': {
        // A local edit can be newer than Squirmy's last library pull. External servers
        // don't send playlist invalidations, so read their current order before queueing.
        const cached = api.external ? undefined : queryClient.getQueryState<PlaylistDetail>(queryKeys.playlist(item.key));
        const playlist = (!cached?.isInvalidated ? cached?.data : undefined)
          ?? (store?.serves() ? store.index.playlist(item.key) : undefined)
          ?? await api.userdata.playlist(item.key);
        return { songs: playlist.items.map(entry => entry.track), context: { type: 'playlist', id: playlist.id, title: playlist.name } };
      }
      case 'liked':
        return { ...await loadLikes(api, play, live), context: { type: 'liked', id: null, title: 'Liked Songs' } };
      case 'recent': {
        const page = (cursor?: string, limit = bulkPage) => {
          if (!live()) throw new Error('Selection changed');
          return api.userdata.history({ cursor, limit });
        };
        const first = await page();
        const songs = play
          ? uniqueTracks((await loadRest(first.items, first.nextCursor, page)).map(entry => entry.track))
          : await loadQueueSongs(first.items, first.nextCursor, page, items => items.map(entry => entry.track), actions.countsForQueue, true);
        return { songs, context: { type: 'history', id: null, title: 'Recently Played' } };
      }
      case 'artist': {
        const artist = await queryClient.ensureQueryData({ queryKey: queryKeys.artist(item.key), queryFn: () => api.catalog.artist(item.key) });
        return { songs: artist.topTracks, context: { type: 'artist', id: artist.id, title: artist.name } };
      }
      case 'mix': {
        const stored = !api.external && store?.serves() ? store.index.mix(item.key) : undefined;
        const preview = previewLoader(item);
        const mix: MixDetail = stored ?? (preview ? await preview(api, queryClient)
          : await queryClient.ensureQueryData({ queryKey: queryKeys.mix(item.key), queryFn: () => api.radio.mix(item.key) }));
        return { songs: mix.tracks, context: { type: 'mix', id: mix.id, title: mix.name } };
      }
      case 'album': {
        const stored = !api.external && store?.serves() ? store.index.album(item.key) : undefined;
        const album: AlbumDetail = stored ?? await queryClient.ensureQueryData({ queryKey: queryKeys.album(item.key), queryFn: () => api.catalog.album(item.key) });
        return { songs: album.discs.flatMap(disc => disc.tracks), context: { type: 'album', id: album.id, title: album.title } };
      }
    }
  };
  const start = (item: Collection, action: { shuffle: boolean } | { placement: 'next' | 'last' }) => {
    const play = 'shuffle' in action;
    const key = `${item.kind}:${item.key}`;
    starts.run(play ? key : `${key}:${action.placement}`, (api, live) => load(api, item, play, live), ({ songs, context, unavailable }) => {
      if (!songs.length) {
        playbackStatus.report({ message: emptyCollectionMessage(item, unavailable) });
        return;
      }
      tracks.prime(songs);
      if (play) actions.playTracks(songs, { shuffle: action.shuffle, context });
      else if (actions.enqueue(songs, action.placement)) reportQueued(item.title, action.placement);
    }, `Couldn’t ${play ? 'play' : 'queue'} “${item.title}”`, play ? 'play' : 'enqueue');
  };
  return {
    play: (item, shuffle) => start(item, { shuffle }),
    enqueue: (item, placement) => start(item, { placement }),
  };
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

/** The add-to-playlist sheet for every song of an album: no `trackId`. */
export const albumPlaylistSheet = (albumId: string): Href => ({ pathname: '/add-to-playlist', params: { albumId } });

/** `collectionActions` for the signed-in viewer. The function changes only when what the menus offer does. */
export function useCollectionActions(): (item: Collection) => RowAction[] {
  const router = useRouter();
  const { offline } = useRealtime();
  const viewer = useViewer();
  const capabilities = useCapabilities();
  const albumPlayer = useAlbumPlayer();
  const mixCommands = useMixCommands();
  const tab = useCurrentTab();
  const pin = usePinCollection();
  const player = useCollectionPlayer();
  const share = useTileShare();
  const snapshot = useMixSnapshot(mixCommands.snapshot, id => router.navigate(pageHref(tab, 'playlist', id)));
  const current = { albumPlayer, mixCommands, pin, player, router, share, snapshot };
  const latest = useRef(current);
  latest.current = current;
  // All tiles share the runners. A menu that's already open still reads the latest commands.
  const run = useMemo<CollectionRunners>(() => {
    const playback: CollectionPlayer = {
      play: (item, shuffle) => latest.current.player.play(item, shuffle),
      enqueue: (item, placement) => latest.current.player.enqueue(item, placement),
    };
    return {
      playAlbum: (id, shuffle) => latest.current.albumPlayer.play(id, shuffle),
      enqueueAlbum: (item, placement) => latest.current.albumPlayer.enqueue(item.key, item.title, placement),
      addAlbumToPlaylist: id => latest.current.router.push(albumPlaylistSheet(id)),
      open: href => latest.current.router.push(href),
      pin: (item, pinned) => latest.current.pin(item, pinned),
      mix: {
        play: playback.play,
        actions: item => {
          const mix = { id: item.key, name: item.title };
          return {
            refresh: () => latest.current.mixCommands.refresh(mix),
            edit: () => latest.current.router.push({ pathname: '/custom-mix', params: { id: item.key } }),
            snapshot: () => latest.current.snapshot(item),
            remove: () => latest.current.mixCommands.remove(mix),
          };
        },
      },
      ...!Platform.isTV && Platform.OS === 'ios' ? { full: { ...playback, share: item => latest.current.share(item) } } : {},
      ...!Platform.isTV && Platform.OS === 'android' ? { quick: playback } : {},
    };
  }, []);
  return useCallback((item: Collection) => collectionActions(item, { offline, viewer, ...capabilities }, run),
    [capabilities, offline, run, viewer]);
}
