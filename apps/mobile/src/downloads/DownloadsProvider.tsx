import { ApiError, artworkUrl, canFetch, streamUrl, type Viewer } from '@squirmy/client-core';
import type { AlbumDetail, PlaylistDetail, TrackSummary } from '@squirmy/contracts';
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type PropsWithChildren,
} from 'react';
import { Platform } from 'react-native';
import { useAccount, useAccountKey, useServerUrl, useSignedInApi, type Api } from '../account/AccountProvider';
import { audioFormatsChanged, audioFormatsKey } from '../audioFormats';
import { accountItem } from '../data/accountStorage';
import { useTrackStore } from '../data/library';
import { useUserSettings } from '../data/queries';
import { useRealtime } from '../data/realtime';
import { playbackRequest, supportedCodecs } from '../player/engine';
import { useCached, useCacheFilesVersion, useStreamingCache } from '../streamingCache/context';
import { otherAccountsBytes } from '../account/accounts';
import { downloadIndex, downloadUsageAsync } from './database';
import { downloadFiles, downloadNetwork } from './files';
import { DownloadManager, type CollectionContent, type DownloadSource } from './manager';
import {
  albumCollectionId, albumSnapshot, canPlay, collectionMark, likedId, markKey, playlistCollectionId, playlistSnapshot, savedLimit, tileDownloadId,
  type CollectionDownload, type CollectionKind, type DownloadMark, type TrackDownload,
} from './model';
import { useShownSubscription } from '../screenVisibility';

/** Covers are kept at the size the lock screen uses. */
const keptArtSize = 600;
const likedPageSize = 200;
const syncIntervalMs = 6 * 3600_000;
const resyncAfterMs = 10 * 60_000;
/** Server changes come in bursts (a scan, a playlist edit); collections are re-read once they settle. */
const invalidateDelayMs = 3000;
/**
 * Songs the server was getting are looked up this long after the first word that one
 * arrived, gathering the rest of a burst without waiting for the burst to end: an album
 * fetched song by song announces one every few seconds.
 */
const arrivalDelayMs = 1000;

/** `viewer`: the signed-in user, whose role, `canAcquire` and `allowsExplicit` decide what plays (client-core's `isPlayable`). */
type DownloadsValue = { manager: DownloadManager | null; offline: boolean; viewer: Viewer | null };

const DownloadsContext = createContext<DownloadsValue>({ manager: null, offline: false, viewer: null });

const noSubscription = () => () => undefined;
const noVersion = () => 0;
const noTrack = { id: '', availability: 'none' } as const;

/** The storage limit, kept on this device only. Null is no limit. */
const capItem = accountItem<number | null>('downloadCap', 'device');

/** `current` gives the latest client, so a replaced one does not rebuild the manager. */
function source(current: () => Api, serverUrl: string): DownloadSource {
  return {
    // Ask for the same profiles playback uses so downloads are gapless and cached streams are
    // adopted into downloads without a second fetch.
    describe: (trackId, albumId, quality) => current().streaming.playback(trackId, {
      albumId: albumId ?? undefined, quality, ...playbackRequest(), download: true, intent: 'download',
    }),
    url: descriptor => streamUrl(serverUrl, descriptor),
    artworkUrl: artwork => artworkUrl(serverUrl, artwork, keptArtSize),
    collection: async (kind, id): Promise<CollectionContent> => {
      if (kind === 'album') {
        const album = await current().catalog.album(id);
        return { album, tracks: album.discs.flatMap(disc => disc.tracks) };
      }
      if (kind === 'playlist') {
        const playlist = await current().userdata.playlist(id);
        return { playlist, tracks: playlist.items.map(item => item.track) };
      }
      const tracks: TrackSummary[] = [];
      let cursor: string | undefined;
      do {
        const page = await current().userdata.likes('track', { cursor, limit: likedPageSize });
        tracks.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return { tracks };
    },
    summaries: async tracks => (await current().catalog.trackSummaries({ tracks: tracks.map(track => ({ id: track.id, albumId: track.albumId })) })).tracks,
    acquireTrack: (trackId, query) => current().acquisition.acquireTrack(trackId, query),
    acquireAlbum: (albumId, query) => current().acquisition.acquireAlbum(albumId, query),
    lyrics: async trackId => {
      try {
        return await current().catalog.lyrics(trackId);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
  };
}

/**
 * Downloads for the signed-in account. The manager follows the user's download quality and
 * Wi-Fi setting and the device's storage limit, runs only while the server is reachable,
 * and re-reads downloaded collections when the server says they changed, when it comes
 * back, and every few hours.
 */
export function DownloadsProvider({ children }: PropsWithChildren) {
  const api = useSignedInApi();
  const account = useAccountKey();
  const serverUrl = useServerUrl();
  const settings = useUserSettings().data;
  const tracks = useTrackStore();
  const { offline, socket, onInvalidate } = useRealtime();
  const [manager, setManager] = useState<DownloadManager | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const { state } = useAccount();
  const user = state.status === 'signedIn' ? state.user : null;
  const signedIn = state.status === 'signedIn';
  const allowed = signedIn && state.server.external?.canDownload !== false;
  const online = allowed && Boolean(socket || api?.external) && !offline;
  const role = user?.role;
  const canAcquire = user?.canAcquire;
  // Signed out, nothing is kept back.
  const allowsExplicit = user?.allowsExplicit ?? true;
  const blockedKey = (user?.blockedArtistIds ?? []).join(',');
  // Rebuilt only when what decides playability changes, not on every new user object.
  const viewer = useMemo(
    () => role === undefined ? null : { role, canAcquire: canAcquire ?? false, allowsExplicit, blockedArtistIds: blockedKey ? blockedKey.split(',') : [] },
    [allowsExplicit, blockedKey, canAcquire, role],
  );
  const fetches = canFetch(viewer);

  // Built once per account: rebuilding would cancel the downloads in flight and start them over.
  // Another account's downloads stay on the device, in the same folder, and wait for it to be opened again.
  useEffect(() => {
    if (!signedIn || Platform.isTV || !apiRef.current || !account) return;
    const network = downloadNetwork();
    const next = new DownloadManager({
      canDownload: allowed,
      index: downloadIndex(account), files: downloadFiles({ external: Boolean(apiRef.current.external) }), network, source: source(() => {
        if (!apiRef.current) throw new Error('Signed out');
        return apiRef.current;
      }, serverUrl),
      options: {
        quality: settings?.downloadQuality ?? 'original', wifiOnly: settings?.downloadOnWifiOnly ?? true, capBytes: savedLimit(capItem.read()), canFetch: fetches, viewer,
      },
      codecs: supportedCodecs,
    });
    // Read off the JavaScript thread; until the index is read there are no downloads, and
    // playback waits for it (`ready`).
    let current = true;
    // The limit is the device's: the other accounts' downloads, kept for when they are opened again, count too.
    void downloadUsageAsync().then(usage => next.setOptions({ otherBytes: otherAccountsBytes(usage, account) }), () => undefined)
      .then(() => current ? next.start() : undefined)
      .then(() => { if (current) tracks.prime(next.tracks(), { onlyMissing: true }); })
      .catch(error => console.warn('[downloads] couldn’t read the downloads index; downloads stay empty until the next launch', error));
    setManager(next);
    return () => {
      current = false;
      next.dispose();
      network.dispose();
      setManager(null);
    };
  }, [account, allowed, serverUrl, signedIn, tracks]);

  useEffect(() => {
    if (settings) manager?.setOptions({ quality: settings.downloadQuality, wifiOnly: settings.downloadOnWifiOnly });
  }, [manager, settings?.downloadQuality, settings?.downloadOnWifiOnly]);

  // The audio format order (and which formats are fetched) can change which file the server
  // chooses for downloaded tracks.
  const formatsKey = audioFormatsKey(settings?.audioFormats);
  useEffect(() => {
    if (!manager || !account || formatsKey === null) return;
    const item = accountItem<string>('audioFormatsDownloads', account);
    const previous = item.read();
    if (previous === formatsKey) return;
    item.write(formatsKey);
    if (audioFormatsChanged(previous, formatsKey)) manager.recheck();
  }, [account, manager, formatsKey]);

  useEffect(() => {
    manager?.setOptions({ canFetch: fetches, viewer });
  }, [manager, fetches, viewer]);

  // Coming back online re-reads everything at most every few minutes: a phone on a weak
  // network can drop and regain its connection many times in that time.
  const lastSync = useRef({ manager: null as DownloadManager | null, at: -Infinity });
  useEffect(() => {
    if (!manager) return;
    manager.setOnline(online);
    if (!online) return;
    const sync = () => {
      lastSync.current = { manager, at: Date.now() };
      void manager.sync();
    };
    if (lastSync.current.manager !== manager || Date.now() - lastSync.current.at >= resyncAfterMs) sync();
    const timer = setInterval(sync, syncIntervalMs);
    return () => clearInterval(timer);
  }, [manager, online]);

  useEffect(() => {
    if (!manager) return;
    const kinds = new Set<CollectionKind>();
    const arrived = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let arrivalTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = onInvalidate((keys, { own, favorite }) => {
      if (favorite) manager.keepFavorite(favorite.trackId, favorite.liked);
      if (!manager.canDownload) return;
      for (const [root, id] of keys) {
        // The server invalidates a song when it has it, or when it could not get it.
        if (root === 'track' && typeof id === 'string' && manager.awaits(id)) arrived.add(id);
        // A like made here changes which songs are liked, not what a playlist or album holds.
        if (root === 'likes' && manager.collectionRow(likedId)) kinds.add('liked');
        if (own) continue;
        if (root === 'playlists') kinds.add('playlist');
        if (root === 'library' || (root === 'album' && typeof id === 'string' && manager.collectionRow(albumCollectionId(id)))) kinds.add('album');
      }
      if (arrived.size && !arrivalTimer) {
        arrivalTimer = setTimeout(() => {
          arrivalTimer = undefined;
          void manager.refreshTracks([...arrived]);
          arrived.clear();
        }, arrivalDelayMs);
      }
      if (!kinds.size) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        void manager.syncKinds([...kinds]);
        kinds.clear();
      }, invalidateDelayMs);
    });
    return () => {
      clearTimeout(timer);
      clearTimeout(arrivalTimer);
      stop();
    };
  }, [manager, onInvalidate]);

  const value = useMemo(() => ({ manager, offline, viewer }), [manager, offline, viewer]);
  return <DownloadsContext.Provider value={value}>{children}</DownloadsContext.Provider>;
}

export function useDownloadManager(): DownloadManager | null {
  return useContext(DownloadsContext).manager;
}

/** Re-renders on every change to the downloads, progress included. */
function useVersion(manager: DownloadManager | null): number {
  return useSyncExternalStore(useShownSubscription(manager?.subscribe ?? noSubscription), manager?.getVersion ?? noVersion);
}

/** Re-renders when a download arrives or is removed. */
function useFilesVersion(manager: DownloadManager | null): number {
  return useSyncExternalStore(useShownSubscription(manager?.subscribeFiles ?? noSubscription), manager?.getFilesVersion ?? noVersion);
}

export function useTrackDownload(trackId: string | undefined): TrackDownload | undefined {
  const manager = useDownloadManager();
  const subscribe = useCallback(
    (listener: () => void) => (manager && trackId ? manager.subscribeTrack(trackId, listener) : noUnsubscribe),
    [manager, trackId],
  );
  return useSyncExternalStore(useShownSubscription(subscribe), () => trackId ? manager?.track(trackId) : undefined);
}

export function useCollectionDownload(id: string): CollectionDownload | undefined {
  const manager = useDownloadManager();
  return useSyncExternalStore(useShownSubscription(manager?.subscribe ?? noSubscription), () => manager?.collection(id));
}

/**
 * The download mark of a tile (`collectionMark`) by its kind and key. It changes only when a
 * mark does: a ring moves in steps (`markProgress`), not with every byte, so the grids that
 * show it are not built again four times a second while something downloads.
 */
export function useCollectionMarks(): (item: { kind: string; key: string }) => DownloadMark | undefined {
  const manager = useDownloadManager();
  const signature = useSyncExternalStore(useShownSubscription(manager?.subscribe ?? noSubscription), () => manager
    ? manager.summary().collections.map(row => `${row.id}=${markKey(collectionMark(manager.collection(row.id)))}`).join('|')
    : '');
  return useMemo(() => {
    const marks = new Map<string, DownloadMark>();
    // Read again whenever `signature` changes, which is when a mark does.
    for (const row of signature && manager ? manager.summary().collections : []) {
      const mark = collectionMark(manager?.collection(row.id));
      if (mark) marks.set(row.id, mark);
    }
    return (item: { kind: string; key: string }) => {
      const id = tileDownloadId(item.kind, item.key);
      return id === null ? undefined : marks.get(id);
    };
  }, [manager, signature]);
}

export function useDownloadsSummary() {
  const manager = useDownloadManager();
  useVersion(manager);
  return manager?.summary() ?? null;
}

type PlayableTrack = Pick<TrackSummary, 'id' | 'availability'> & { explicit?: boolean | null };

/**
 * What `useAvailability` answers, read when it is called: its functions look at the downloads
 * and the streaming cache as they are then. It changes only with the connection and the
 * viewer, so holding it re-renders nothing when a file arrives: for commands, which decide
 * what plays when they run.
 */
export function useAvailabilityNow() {
  const { manager, offline, viewer } = useContext(DownloadsContext);
  const cache = useStreamingCache();
  return useMemo(() => {
    const downloaded = (trackId: string) => manager?.isDownloaded(trackId) ?? false;
    const onDevice = (trackId: string) => downloaded(trackId) || (cache?.has(trackId) ?? false);
    return {
      offline, viewer, downloaded,
      canPlay: (track: PlayableTrack) => canPlay(track, { offline, onDevice, viewer }),
    };
  }, [cache, manager, offline, viewer]);
}

/**
 * Whether the server can be reached, and what can be played: with no connection only what
 * is on the device, as a download or in the streaming cache; otherwise what the server
 * has as well. Re-renders when that changes, not on download progress, but on every file
 * either keeps: a page asks `useAnyPlayable`, a row `useCanPlay`.
 */
export function useAvailability() {
  const now = useAvailabilityNow();
  const version = useFilesVersion(useContext(DownloadsContext).manager);
  const cacheVersion = useCacheFilesVersion();
  return useMemo(() => ({ ...now }), [cacheVersion, now, version]);
}

/** Whether the server can be reached and who is asking, without following which files are on the device. */
export function useAvailabilityFlags(): { offline: boolean; viewer: Viewer | null } {
  const { offline, viewer } = useContext(DownloadsContext);
  return useMemo(() => ({ offline, viewer }), [offline, viewer]);
}

/**
 * Whether any of `tracks` can be played now: a page's Play and Shuffle. Re-renders only when
 * that answer changes, not each time the streaming cache keeps a song or a download moves.
 */
export function useAnyPlayable(tracks: readonly PlayableTrack[]): boolean {
  const { manager, offline, viewer } = useContext(DownloadsContext);
  const cache = useStreamingCache();
  // Online, if any track is already playable from the server, downloads/cache cannot make it false.
  const onlinePlayable = useMemo(
    () => !offline && tracks.some(track => canPlay(track, { offline: false, onDevice: noOnDevice, viewer })),
    [offline, tracks, viewer],
  );
  const subscribe = useCallback((listener: () => void) => {
    if (onlinePlayable) return noUnsubscribe;
    const stops = [manager?.subscribeFiles(listener), cache?.subscribe(listener)];
    return () => stops.forEach(stop => stop?.());
  }, [cache, manager, onlinePlayable]);
  const onDevice = (trackId: string) => (manager?.isDownloaded(trackId) ?? false) || (cache?.has(trackId) ?? false);
  return useSyncExternalStore(useShownSubscription(subscribe), () => onlinePlayable || tracks.some(track => canPlay(track, { offline, onDevice, viewer })));
}

/** Whether one track can be played now; re-renders only when the answer changes. */
export function useCanPlay(track: (Pick<TrackSummary, 'id' | 'availability'> & { explicit?: boolean | null }) | undefined): boolean {
  const { manager, offline, viewer } = useContext(DownloadsContext);
  const subject = track ?? noTrack;
  const onlinePlayable = !offline && canPlay(subject, { offline: false, viewer, onDevice: noOnDevice });
  const cached = useCached(onlinePlayable ? undefined : track?.id);
  const subscribe = useShownSubscription(onlinePlayable || !manager ? noSubscription : manager.subscribeFiles);
  return useSyncExternalStore(subscribe,
    () => onlinePlayable || canPlay(subject, { offline, viewer, onDevice: trackId => cached || (manager?.isDownloaded(trackId) ?? false) }));
}

/** An album's page as last downloaded, for opening it with no connection. */
export function useDownloadedAlbum(id: string): AlbumDetail | null {
  const manager = useDownloadManager();
  const version = useFilesVersion(manager);
  const row = useSyncExternalStore(useShownSubscription(manager?.subscribe ?? noSubscription), () => manager?.collectionRow(albumCollectionId(id)));
  return useMemo(() => row && manager ? manager.downloadedAlbum(row.id) : null, [row, manager, version]);
}

/** A playlist as last downloaded. Offline edits still need the server's current order. */
export function useDownloadedPlaylist(id: string): PlaylistDetail | null {
  const manager = useDownloadManager();
  const version = useFilesVersion(manager);
  const row = useSyncExternalStore(useShownSubscription(manager?.subscribe ?? noSubscription), () => manager?.collectionRow(playlistCollectionId(id)));
  return useMemo(() => row && manager ? manager.downloadedPlaylist(row.id) : null, [row, manager, version]);
}

/**
 * The albums, artists and playlists that have something on the device, downloaded or in the
 * streaming cache: what stays lit offline, since some of it plays.
 */
export function useKeptCollections() {
  const manager = useDownloadManager();
  const cache = useStreamingCache();
  // Followed only offline, where nothing else is kept: online downloads and the cache fill as
  // songs arrive, and following them then would redraw every list for nothing (`collectionDim` lights all online).
  const { offline } = useContext(DownloadsContext);
  const version = useFilesVersion(offline ? manager : null);
  const followCache = useCallback((listener: () => void) => offline && cache ? cache.subscribe(listener) : noUnsubscribe, [cache, offline]);
  const cacheVersion = useSyncExternalStore(useShownSubscription(followCache), () => offline ? cache?.getFilesVersion() ?? 0 : 0);
  return useMemo(() => {
    if (!offline) return { albums: noIds, artists: noIds, playlists: noIds };
    const albums = new Set<string>();
    const artists = new Set<string>();
    const keep = (track: TrackSummary) => {
      if (track.album) albums.add(track.album.id);
      for (const artist of track.artists) artists.add(artist.id);
    };
    for (const track of manager?.tracks() ?? []) if (manager?.isDownloaded(track.id)) keep(track);
    for (const track of cache?.tracks() ?? []) if (cache?.has(track.id)) keep(track);
    const playlists = new Set((manager?.summary().collections ?? []).filter(row => row.kind === 'playlist').map(row => row.id.slice('playlist:'.length)));
    return { albums, artists, playlists };
  }, [cache, cacheVersion, manager, offline, version]);
}
const noIds: ReadonlySet<string> = new Set();
const noUnsubscribe = () => undefined;
const noOnDevice = () => false;

/** Liked Songs as last downloaded. */
export function useDownloadedLikes(): TrackSummary[] | null {
  const manager = useDownloadManager();
  const version = useFilesVersion(manager);
  return useMemo(() => manager?.collectionRow(likedId) ? manager.collectionTracks(likedId) : null, [manager, version]);
}

/** Starting and removing downloads. */
export function useDownloadActions() {
  const manager = useDownloadManager();
  const [cap, setCapState] = useState(() => savedLimit(capItem.read()));
  const setCap = useCallback((bytes: number | null) => {
    capItem.write(bytes);
    setCapState(bytes);
    manager?.setOptions({ capBytes: bytes });
  }, [manager]);
  return useMemo(() => ({
    album: (album: AlbumDetail) => {
      manager?.addCollection({
        id: albumCollectionId(album.id), kind: 'album', title: album.title, subtitle: album.artistCredit,
        artworks: album.artwork ? [album.artwork] : [], album: albumSnapshot(album),
      }, album.discs.flatMap(disc => disc.tracks));
    },
    playlist: (playlist: PlaylistDetail) => {
      manager?.addCollection({
        id: playlistCollectionId(playlist.id), kind: 'playlist', title: playlist.name, subtitle: `Playlist · ${playlist.ownerName}`,
        artworks: playlist.artworks, playlist: playlistSnapshot(playlist),
      }, playlist.items.map(item => item.track));
    },
    /** Starts with the liked songs loaded so far; the rest are read from the server. */
    liked: (tracks: readonly TrackSummary[]) => {
      manager?.addCollection({ id: likedId, kind: 'liked', title: 'Liked Songs', subtitle: 'Playlist', artworks: [] }, tracks);
      void manager?.syncKinds(['liked']);
    },
    track: (track: TrackSummary) => manager?.addTrack(track),
    removeCollection: (id: string) => manager?.removeCollection(id),
    removeTrack: (trackId: string) => manager?.removeTrack(trackId),
    removeAll: () => manager?.removeAll(),
    retry: () => manager?.retry(),
    cap,
    setCap,
  }), [cap, manager, setCap]);
}

/** The signed-in user as the availability rules see them, or null while signed out. */
export function useViewer(): Viewer | null {
  return useContext(DownloadsContext).viewer;
}
