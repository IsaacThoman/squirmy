import type { PlaylistSummary, TrackSummary } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigationContainerRef, useRouter } from 'expo-router';
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useAccount, useSignedInApi } from '../account/AccountProvider';
import { cacheLifetime } from '../data/cache';
import { useRealtime } from '../data/realtime';
import { useViewer } from '../downloads/DownloadsProvider';
import { useAlbumPlayer, useCollectionPlayer, useMixSnapshot, usePinCollection } from '../library/collectionActions';
import type { RowAction } from '../library/BrowseControls';
import { useCapabilities } from '../library/capabilities';
import { useMixCommands } from '../library/useMixCommands';
import type { Collection } from '../library/shared';
import { usePlaylistActions } from '../data/library';
import { useAllPlaylists } from '../data/queries';
import { pageHref, type Page } from '../library/links';
import { tabIn } from '../library/tabs';
import { trackActionKey, useTrackActions, type TrackActionOptions } from '../library/trackActions';
import { playbackStatus } from '../player/usePlaybackStatus';
import { focusClock } from './Focusable';
import type { MenuAction } from './Menu';
import { choicesMenu, chosenCredit, chosenOption, chosenPlaylist, creditsSubmenu, playlistSubmenu, rowMenu, tileMenu, trackMenuEntry, tvTrackActions } from './menuModel';

export { choicesMenu, chosenOption, chosenPlaylist, playlistSubmenu, rowMenu };

const noPlaylists: PlaylistSummary[] = [];
const noSubscription = () => () => undefined;
const emptyPlaylists = () => noPlaylists;
const deferredPlaylistsMs = 2000;

type OwnPlaylistsStore = {
  get: () => PlaylistSummary[];
  subscribe: (listener: () => void) => () => void;
  ensure: () => void;
};

const emptyStore: OwnPlaylistsStore = {
  get: emptyPlaylists,
  subscribe: noSubscription,
  ensure: () => undefined,
};

const OwnPlaylistsContext = createContext<OwnPlaylistsStore>(emptyStore);

/**
 * The viewer's own playlists, for every menu's Add to playlist, read once for the app rather
 * than by each row that has a menu. Defers the cold-launch fetch until playlists are needed
 * and publishes updates through a subscription so hydration never re-renders unfocused tiles.
 */
export function OwnPlaylistsProvider({ children }: { children: ReactNode }) {
  const { state } = useAccount();
  const viewer = state.status === 'signedIn' ? state.user.id : null;
  const [requestedFor, setRequestedFor] = useState<string | null>(null);
  const viewerRef = useRef(viewer);
  viewerRef.current = viewer;
  const list = useAllPlaylists(viewer !== null && requestedFor === viewer);
  const own = useMemo(() => {
    if (viewer === null) return noPlaylists;
    const filtered = list.items.filter(playlist => playlist.ownerId === viewer || Boolean(playlist.collaboratorRole));
    return filtered.length ? filtered : noPlaylists;
  }, [list.items, viewer]);
  const current = useRef<PlaylistSummary[]>(noPlaylists);
  const listeners = useRef(new Set<() => void>());
  const store = useMemo<OwnPlaylistsStore>(() => ({
    get: () => current.current,
    subscribe: listener => {
      listeners.current.add(listener);
      return () => { listeners.current.delete(listener); };
    },
    ensure: () => {
      const id = viewerRef.current;
      if (id !== null) setRequestedFor(prev => (prev === id ? prev : id));
    },
  }), []);
  useEffect(() => {
    if (current.current === own) return;
    current.current = own;
    for (const listener of [...listeners.current]) listener();
  }, [own]);
  return createElement(OwnPlaylistsContext.Provider, { value: store }, children);
}

/** Triggers loading the viewer's own playlists without subscribing the caller to updates. */
export function useEnsureOwnPlaylists(): void {
  const store = useContext(OwnPlaylistsContext);
  useEffect(() => store.ensure(), [store]);
}

/**
 * The viewer's own playlists of songs, which songs can be added to, newest first as the server
 * lists them. Pass `false` on unfocused tiles to avoid subscribing or fetching on cold launch;
 * `'deferred'` fetches immediately after the user moves focus, or after a brief idle delay.
 */
export function useOwnPlaylists(active: boolean | 'deferred' = true): PlaylistSummary[] {
  const store = useContext(OwnPlaylistsContext);
  useEffect(() => {
    if (!active) return;
    if (active === true || focusClock.previous > 0) {
      store.ensure();
      return;
    }
    const timer = setTimeout(() => store.ensure(), deferredPlaylistsMs);
    return () => clearTimeout(timer);
  }, [active, store]);
  return useSyncExternalStore(active ? store.subscribe : noSubscription, active ? store.get : emptyPlaylists);
}

/**
 * Opens a page in the tab on screen, or in Home from Now Playing and Settings. The tab is read
 * when it opens, so a row holding this does not redraw as the app navigates.
 */
export function useOpenPage() {
  const router = useRouter();
  const navigation = useNavigationContainerRef();
  return useCallback((page: Page, id: string) => router.navigate(pageHref(tabIn(navigation.getRootState()), page, id)), [navigation, router]);
}

/** Adds songs to a playlist from a menu, and says in the player's status line how it went. */
export function useAddToPlaylist() {
  const playlists = usePlaylistActions();
  return (playlist: PlaylistSummary, tracks: readonly TrackSummary[], what: string) => {
    if (!playlists.isCurrentSession()) return;
    playlists.add(playlist, tracks).then(
      ({ added, skipped }) => {
        if (!playlists.isCurrentSession()) return;
        const message = added === 0 ? `“${playlist.name}” already has ${what}`
          : skipped ? `Added ${added} new ${added === 1 ? 'song' : 'songs'} to “${playlist.name}”`
          : `Added ${what} to “${playlist.name}”`;
        playbackStatus.report({ message });
      },
      () => {
        if (playlists.isCurrentSession()) playbackStatus.report({ message: `Couldn’t add ${what} to “${playlist.name}”` });
      },
    );
  };
}

/** A menu of the phone's rows as they are, such as a list's ⋯ (Play next, Add to queue). */
export function rowsMenu(rows: readonly RowAction[]): { actions: MenuAction[]; onAction: (id: string) => void } {
  return { actions: rowMenu(rows, []), onAction: id => rows[Number(id)]?.onPress() };
}

/**
 * A song's context menu, the phone's song menu in the system's glass menu: play, queue, the
 * heart, the stars (for a user who shows ratings), radio, similar songs, its album and artist, a playlist,
 * its credits, and removing it from the playlist it is in.
 */
export function useTrackMenu(
  track: TrackSummary | undefined,
  options: TrackActionOptions & { playlists?: boolean | 'deferred' } = {},
): { actions: MenuAction[]; onAction: (id: string) => void } {
  // The page the song is shown on is not offered again (Go to album on its own album page).
  const base = tvTrackActions(useTrackActions(track, options));
  const canAdd = base.some(action => action.id === 'playlist');
  const store = useContext(OwnPlaylistsContext);
  const playlists = useOwnPlaylists(canAdd && (options.playlists ?? true));
  const open = useOpenPage();
  const add = useAddToPlaylist();
  const router = useRouter();
  // Keyed with the page too: a song by two artists has a Go to artist for each.
  const actions: MenuAction[] = base.map(action => action.id === 'playlist' ? playlistSubmenu(playlists)
    : action.id === 'credits' && track ? creditsSubmenu(track) : trackMenuEntry(action));
  const onAction = (id: string) => {
    if (!track) return;
    // The native menu can take focus before it sends the selection. The row has
    // stopped following playlists by then, but the provider still has the latest list.
    const playlist = canAdd && chosenPlaylist(id, store.get());
    if (playlist) return add(playlist, [track], `“${track.title}”`);
    const credited = chosenCredit(id, track);
    if (credited) return open('artist', credited);
    // Rating's stars are a submenu: what was chosen may be one of them.
    const action = base.flatMap(item => [item, ...item.children ?? []]).find(item => trackActionKey(item) === id);
    if (!action) return;
    action.run?.();
    if (action.page) open(action.page.page, action.page.id);
    // Track info is a panel of the TV's own, at the same route as the phone's sheet.
    else if (action.id === 'info' && action.href) router.push(action.href);
  };
  return { actions, onAction };
}

/**
 * Tile playback and queue actions use the phone's loaders. Only the focused tile subscribes
 * to the playlists, so hydrating the album submenu leaves the other tiles alone.
 */
export function useCollectionMenu() {
  const router = useRouter();
  const { offline } = useRealtime();
  const viewer = useViewer();
  const capabilities = useCapabilities();
  const albumPlayer = useAlbumPlayer();
  const player = useCollectionPlayer();
  const mixCommands = useMixCommands();
  const open = useOpenPage();
  const snapshot = useMixSnapshot(mixCommands.snapshot, id => open('playlist', id));
  const pin = usePinCollection();
  const add = useAddToPlaylist();
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  // Read commands when they run. A pending request need not redraw all the tiles.
  const current = { router, albumPlayer, player, mixCommands, snapshot, pin, add, api, queryClient };
  const live = useRef(current);
  live.current = current;
  return useCallback((item: Collection, playlists: readonly PlaylistSummary[] = noPlaylists) => {
    const play = (collection: Collection, shuffle: boolean) => live.current.player.play(collection, shuffle);
    return tileMenu(item, { offline, viewer, ...capabilities }, {
      playAlbum: (albumId, shuffle) => live.current.albumPlayer.play(albumId, shuffle),
      enqueueAlbum: (collection, placement) => live.current.albumPlayer.enqueue(collection.key, collection.title, placement),
      addAlbumToPlaylist: () => undefined,
      open: href => live.current.router.push(href),
      pin: (collection, pinned) => live.current.pin(collection, pinned),
      quick: { play, enqueue: (collection, placement) => live.current.player.enqueue(collection, placement) },
      mix: {
        play,
        actions: collection => {
          const mix = { id: collection.key, name: collection.title };
          return {
            refresh: () => live.current.mixCommands.refresh(mix),
            snapshot: () => live.current.snapshot(collection),
          };
        },
      },
    }, playlists, playlist => addAlbum(item, playlist, live.current));
  }, [capabilities, offline, viewer]);
}

/** Adds every song of an album to a playlist, loading the album when it is not cached. */
function addAlbum(item: Collection, playlist: PlaylistSummary, { api, queryClient, add }: {
  api: ReturnType<typeof useSignedInApi>; queryClient: ReturnType<typeof useQueryClient>; add: ReturnType<typeof useAddToPlaylist>;
}) {
  if (!api) return;
  const current = cacheLifetime();
  void queryClient.ensureQueryData({ queryKey: queryKeys.album(item.key), queryFn: () => api.catalog.album(item.key) })
    .then(album => {
      if (!current()) return;
      const tracks = album.discs.flatMap(disc => disc.tracks);
      if (!tracks.length) {
        playbackStatus.report({ message: `“${item.title}” has no songs yet` });
        return;
      }
      add(playlist, tracks, `“${item.title}”`);
    }, () => {
      if (current()) playbackStatus.report({ message: `Couldn’t add “${item.title}” to “${playlist.name}”` });
    });
}
