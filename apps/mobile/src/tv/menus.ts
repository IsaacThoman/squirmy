import type { SleepTimerChoice } from '@squirmy/client-core';
import { queryKeys, type PlaylistSummary, type SleepTimerRequest, type TrackSummary } from '@squirmy/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigationContainerRef, useRouter } from 'expo-router';
import { createContext, createElement, useCallback, useContext, useMemo, useRef, type ReactNode } from 'react';
import { useAccount, useSignedInApi } from '../account/AccountProvider';
import { useRealtime } from '../data/realtime';
import { useViewer } from '../downloads/DownloadsProvider';
import { useAlbumPlayer, usePinCollection } from '../library/collectionActions';
import type { RowAction } from '../library/BrowseControls';
import { collectionActions } from '../library/collectionMenu';
import type { Collection } from '../library/shared';
import { usePlaylistActions } from '../data/library';
import { useAllPlaylists } from '../data/queries';
import { pageHref, type Page } from '../library/links';
import { tabIn } from '../library/tabs';
import { trackActionKey, useTrackActions, type TrackActionOptions } from '../library/trackActions';
import { playbackStatus } from '../player/usePlaybackStatus';
import { cleanA11yLabel } from './format';
import type { MenuAction } from './Menu';
import {
  choicesMenu, chosenCredit, chosenOption, chosenPlaylist, chosenSleepTimer, libraryActionLabel, nowPlayingMenu,
  playlistSubmenu, rowMenu, sleepTimerSubmenu, tvMenuTitle, tvTrackActions, tvTrackMenuEntries,
  type SleepTimerMenuState,
} from './menuModel';

export {
  choicesMenu, chosenOption, chosenPlaylist, chosenSleepTimer, libraryActionLabel, nowPlayingMenu,
  playlistSubmenu, rowMenu, sleepTimerSubmenu, tvMenuTitle, tvTrackMenuEntries,
};

const noPlaylists: PlaylistSummary[] = [];
const OwnPlaylistsContext = createContext<PlaylistSummary[]>(noPlaylists);

/**
 * The viewer's own playlists, for every menu's Add to Playlist, read once for the app rather
 * than by each row that has a menu.
 */
export function OwnPlaylistsProvider({ children }: { children: ReactNode }) {
  const { state } = useAccount();
  const viewer = state.status === 'signedIn' ? state.user.id : null;
  const list = useAllPlaylists(viewer !== null);
  const own = useMemo(() => list.items.filter(playlist => playlist.ownerId === viewer), [list.items, viewer]);
  return createElement(OwnPlaylistsContext.Provider, { value: own.length ? own : noPlaylists }, children);
}

/** The viewer's own playlists of songs, which songs can be added to, newest first as the server lists them. */
export function useOwnPlaylists(): PlaylistSummary[] {
  return useContext(OwnPlaylistsContext);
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
    const target = cleanA11yLabel([what]);
    playlists.add(playlist, tracks).then(
      result => playbackStatus.report({
        message: result.skipped
          ? cleanA11yLabel([`“${playlist.name}” already has`, target])
          : cleanA11yLabel(['Added', target, 'to', `“${playlist.name}”`]),
      }),
      () => playbackStatus.report({
        message: cleanA11yLabel(['Couldn’t add', target, 'to', `“${playlist.name}”`]),
      }),
    );
  };
}

/** A menu of the phone's rows as they are, such as a list's ⋯ (Play Next, Add to Queue). */
export function rowsMenu(rows: readonly RowAction[]): { actions: MenuAction[]; onAction: (id: string) => void } {
  return { actions: rowMenu(rows, []), onAction: id => rows[Number(id)]?.onPress() };
}

/** Optional TV-specific action callbacks accepted by `useTrackMenu` alongside shared `TrackActionOptions`. */
export type TvTrackMenuOptions = TrackActionOptions & {
  /** Custom handler for Track Info (defaults to opening the `/track-info` route). */
  trackInfo?: () => void;
  /** Handler for Listen Together; when provided, adds Listen Together to the menu. */
  listenTogether?: () => void;
  /** Whether a Listen Together session is currently active. */
  listeningTogether?: boolean;
  /** Custom handler for Start Radio / Similar Songs. */
  startRadio?: () => void;
};

/**
 * A song's context menu, the phone's song menu in the system's glass menu: queue, the
 * heart, the stars (for a user who shows ratings), radio, similar songs, its album and artist,
 * a playlist, its credits, and removing or blocking it (without redundant Play / Play Now).
 */
export function useTrackMenu(track: TrackSummary | undefined, options: TvTrackMenuOptions = {}): { actions: MenuAction[]; onAction: (id: string) => void } {
  // The page the song is shown on is not offered again (Go to Album on its own album page).
  const base = tvTrackActions(useTrackActions(track, options));
  const playlists = useOwnPlaylists();
  const open = useOpenPage();
  const add = useAddToPlaylist();
  const router = useRouter();
  const entries = tvTrackMenuEntries(base, playlists, track);
  const actions: MenuAction[] = options.listenTogether
    ? insertBeforeDestructive(entries, {
      id: 'listenTogether',
      title: options.listeningTogether ? 'Listening Together' : 'Listen Together',
      image: 'person.2.fill',
    })
    : entries;

  const onAction = (id: string) => {
    if (!track) return;
    if (id === 'listenTogether') return options.listenTogether?.();
    if (id === 'startRadio') return options.startRadio?.();
    const playlist = chosenPlaylist(id, playlists);
    if (playlist) return add(playlist, [track], `“${track.title}”`);
    const credited = chosenCredit(id, track);
    if (credited) return open('artist', credited);
    // Rating's stars are a submenu: what was chosen may be one of them.
    const action = base.flatMap(item => [item, ...item.children ?? []]).find(item => trackActionKey(item) === id);
    if (!action) {
      if (id === 'info') options.trackInfo?.();
      return;
    }
    if (action.id === 'similarSongs' && options.startRadio) return options.startRadio();
    if (action.id === 'info') {
      if (options.trackInfo) return options.trackInfo();
      if (action.href) return router.push(action.href);
      return;
    }
    action.run?.();
    if (action.page) open(action.page.page, action.page.id);
  };
  return { actions, onAction };
}

/** Options for Now Playing's compact 3-group `⋯` menu (`useNowPlayingMenu`). */
export type NowPlayingMenuOptions = TrackActionOptions & {
  /** Sleep timer state and handler when the device can set a timer. */
  sleep?: (SleepTimerMenuState & {
    choices: readonly SleepTimerChoice[];
    onSelect: (request: SleepTimerRequest | null) => void;
  }) | null;
  /** Handler for Listen Together; when provided, adds Listen Together to Group 2. */
  listenTogether?: (() => void) | null;
  /** Whether a Listen Together session is currently active. */
  listeningTogether?: boolean;
  /** Custom handler for Track Info (defaults to opening the `/track-info` route). */
  trackInfo?: (() => void) | null;
  /** Custom handler for Start Radio (defaults to opening the song's Similar Songs page). */
  startRadio?: (() => void) | null;
};

/**
 * Now Playing's `⋯` menu, organized into three tight inline groups (Library/Playlist,
 * Navigation/Info/Session, Destructive) with Title Case labels, no redundant Play entry,
 * and callbacks for Listen Together and Track Info.
 */
export function useNowPlayingMenu(
  track: TrackSummary | undefined,
  options: NowPlayingMenuOptions = {},
): { actions: MenuAction[]; onAction: (id: string) => void } {
  const base = tvTrackActions(useTrackActions(track, options));
  const playlists = useOwnPlaylists();
  const open = useOpenPage();
  const add = useAddToPlaylist();
  const router = useRouter();

  const actions = nowPlayingMenu({
    actions: base,
    playlists,
    sleep: options.sleep ?? null,
    listenTogether: Boolean(options.listenTogether),
    listeningTogether: options.listeningTogether,
    startRadio: Boolean(options.startRadio),
    trackInfo: Boolean(options.trackInfo),
  });

  const onAction = (id: string) => {
    if (!track) return;
    if (id === 'listenTogether') return options.listenTogether?.();
    if (id === 'startRadio') return options.startRadio?.();
    if (options.sleep) {
      const timer = chosenSleepTimer(id, options.sleep.choices);
      if (timer !== undefined) return options.sleep.onSelect(timer);
    }
    const playlist = chosenPlaylist(id, playlists);
    if (playlist) return add(playlist, [track], `“${track.title}”`);
    const action = base.flatMap(item => [item, ...item.children ?? []]).find(item => trackActionKey(item) === id);
    if (!action) {
      if (id === 'info') {
        if (options.trackInfo) options.trackInfo();
        else router.push('/track-info');
      }
      return;
    }
    if (action.id === 'similarSongs' && options.startRadio) return options.startRadio();
    if (action.id === 'info') {
      if (options.trackInfo) return options.trackInfo();
      if (action.href) return router.push(action.href);
      return;
    }
    action.run?.();
    if (action.page) open(action.page.page, action.page.id);
  };

  return { actions, onAction };
}

function insertBeforeDestructive(entries: readonly MenuAction[], extra: MenuAction): MenuAction[] {
  const at = entries.findIndex(entry => entry.destructive || entry.id === 'section:block');
  if (at < 0) return [...entries, extra];
  return [...entries.slice(0, at), extra, ...entries.slice(at)];
}

/**
 * The menu of a tile: an album's (play, queue, similar songs, a playlist, its artists) or Open for anything
 * else, as on the phone, with the playlists as a submenu.
 */
export function useCollectionMenu() {
  const router = useRouter();
  const { offline } = useRealtime();
  const viewer = useViewer();
  const albumPlayer = useAlbumPlayer();
  const pin = usePinCollection();
  const playlists = useOwnPlaylists();
  const add = useAddToPlaylist();
  const api = useSignedInApi();
  const queryClient = useQueryClient();
  // The commands are read when they run, so the function changes only when what the menus show
  // does, and tiles that take it stay memoized.
  const live = useRef({ router, albumPlayer, pin, add, api, queryClient });
  live.current = { router, albumPlayer, pin, add, api, queryClient };
  return useCallback((item: Collection): { actions: MenuAction[]; onAction: (id: string) => void } => {
    const rows = collectionActions(item, { offline, viewer }, {
      playAlbum: (albumId, shuffle) => live.current.albumPlayer.play(albumId, shuffle),
      enqueueAlbum: (collection, placement) => live.current.albumPlayer.enqueue(collection.key, collection.title, placement),
      addAlbumToPlaylist: () => undefined,
      open: href => live.current.router.push(href),
      pin: (collection, pinned) => live.current.pin(collection, pinned),
    });
    // The playlists submenu stands in for the album's Add to Playlist row.
    const addRow = rows.find(row => row.icon === 'text.badge.plus');
    return {
      actions: rowMenu(rows, playlists, addRow?.onPress),
      onAction: id => {
        const playlist = chosenPlaylist(id, playlists);
        if (playlist) return addAlbum(item, playlist, live.current);
        rows[Number(id)]?.onPress();
      },
    };
  }, [offline, playlists, viewer]);
}

/** Adds every song of an album to a playlist, loading the album when it is not cached. */
function addAlbum(item: Collection, playlist: PlaylistSummary, { api, queryClient, add }: {
  api: ReturnType<typeof useSignedInApi>; queryClient: ReturnType<typeof useQueryClient>; add: ReturnType<typeof useAddToPlaylist>;
}) {
  if (!api) return;
  void queryClient.ensureQueryData({ queryKey: queryKeys.album(item.key), queryFn: () => api.catalog.album(item.key) })
    .then(album => add(playlist, album.discs.flatMap(disc => disc.tracks), `“${item.title}”`),
      () => playbackStatus.report({ message: cleanA11yLabel([`Couldn’t add “${item.title}” to “${playlist.name}”`]) }));
}
