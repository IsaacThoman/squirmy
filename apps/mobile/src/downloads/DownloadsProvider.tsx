import { ApiError, artistBlocked, artworkUrl, canFetch, explicitBlocked, isTrackBlocked, streamUrl, type Viewer } from '@squirmy/client-core';
import type { AlbumDetail, MixDetail, PlaylistDetail, PlaylistItem, SyncPlaylistItem, TrackSummary } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { useQueryClient } from '@tanstack/react-query';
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
import { useLibraryStore } from '../library-store/hooks';
import { playbackRequest, supportedCodecs } from '../player/engine';
import { useStreamingCache } from '../streamingCache/context';
import { otherAccountsBytes } from '../account/accounts';
import { downloadIndex, downloadUsageAsync } from './database';
import { downloadFiles, downloadNetwork } from './files';
import { DownloadManager, type CollectionContent, type DownloadSource } from './manager';
import {
  albumCollectionId, albumSnapshot, canPlay, likedId, playlistCollectionId, playlistSnapshot, savedLimit, tileDownloadId,
  type CollectionDownload, type CollectionKind, type DownloadMark, type TrackDownload,
} from './model';
import { useShownSubscription } from '../screenVisibility';

/** Covers are kept at the size the lock screen uses. */
const keptArtSize = 600;
const likedPageSize = 200;
const syncIntervalMs = 6 * 3600_000;
const resyncAfterMs = 10 * 60_000;
/** Delay cold-launch download reconciliation briefly so it doesn't compete with Home startup requests. */
const initialSyncDelayMs = 2500;
/** Server changes come in bursts (a scan, a playlist edit); collections are re-read once they settle. */
const invalidateDelayMs = 3000;
/**
 * Songs the server was getting are looked up this long after the first word that one
 * arrived, gathering the rest of a burst without waiting for the burst to end: an album
 * fetched song by song announces one every few seconds.
 */
const arrivalDelayMs = 1000;

/** `viewer`: the signed-in user, whose role, `canAcquire` and `allowsExplicit` decide what plays (client-core's `isPlayable`). */
type DownloadsValue = {
  manager: DownloadManager | null;
  offline: boolean;
  viewer: Viewer | null;
  tracks?: ReturnType<typeof useTrackStore>;
  keptFiles?: ReturnType<typeof keptFileReader>;
};

const DownloadsContext = createContext<DownloadsValue>({ manager: null, offline: false, viewer: null });
/** Split from `DownloadsContext` so setting `manager` after mount does not re-render `useViewer()` consumers. */
const ViewerContext = createContext<Viewer | null>(null);

const noSubscription = () => () => undefined;
const noVersion = () => 0;
const noMarks: ReadonlyMap<string, DownloadMark> = new Map();
const emptyMarks = () => noMarks;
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
  const initialOptions = useRef({ settings, fetches, viewer });
  initialOptions.current = { settings, fetches, viewer };

  // Built once per account without triggering a post-mount setState cascade across consumers.
  // Another account's downloads stay on the device, in the same folder, and wait for it to be opened again.
  const created = useMemo(() => {
    if (!signedIn || Platform.isTV || !apiRef.current || !account) return null;
    const network = downloadNetwork();
    const { settings: initSettings, fetches: initFetches, viewer: initViewer } = initialOptions.current;
    const next = new DownloadManager({
      canDownload: allowed,
      index: downloadIndex(account), files: downloadFiles({ external: Boolean(apiRef.current.external) }), network, source: source(() => {
        if (!apiRef.current) throw new Error('Signed out');
        return apiRef.current;
      }, serverUrl),
      options: {
        quality: initSettings?.downloadQuality ?? 'original', wifiOnly: initSettings?.downloadOnWifiOnly ?? true, capBytes: null, canFetch: initFetches, viewer: initViewer,
      },
      codecs: supportedCodecs,
    });
    return { manager: next, network };
  }, [account, allowed, serverUrl, signedIn]);
  const manager = created?.manager ?? null;

  useEffect(() => {
    if (!created || !account) return;
    const { manager: next, network } = created;
    const capBytes = savedLimit(capItem.read());
    if (capBytes !== null) next.setOptions({ capBytes });
    // Read off the JavaScript thread; until the index is read there are no downloads, and
    // playback waits for it (`ready`). Start index load in parallel with measuring other accounts' usage.
    let current = true;
    void downloadUsageAsync().then(usage => {
      if (current) next.setOptions({ otherBytes: otherAccountsBytes(usage, account) });
    }, () => undefined);
    void Promise.resolve(next.start())
      .then(() => { if (current) tracks.prime(next.tracks(), { onlyMissing: true }); })
      .catch(error => console.warn('[downloads] couldn’t read the downloads index; downloads stay empty until the next launch', error));
    const stopBlocks = tracks.onBlock((id, blocked) => next.setBlocked(id, blocked));
    return () => {
      stopBlocks();
      current = false;
      next.dispose();
      network.dispose();
    };
  }, [account, created, tracks]);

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
    let initialTimer: ReturnType<typeof setTimeout> | undefined;
    if (lastSync.current.manager !== manager) {
      initialTimer = setTimeout(sync, initialSyncDelayMs);
    } else if (Date.now() - lastSync.current.at >= resyncAfterMs) {
      sync();
    }
    const timer = setInterval(sync, syncIntervalMs);
    return () => {
      clearTimeout(initialTimer);
      clearInterval(timer);
    };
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

  const keptFiles = useMemo(() => offline ? keptFileReader(manager) : undefined, [manager, offline]);
  const value = useMemo(() => ({ manager, offline, viewer, tracks, keptFiles }), [manager, offline, viewer, tracks, keptFiles]);
  return (
    <ViewerContext.Provider value={viewer}>
      <DownloadsContext.Provider value={value}>{children}</DownloadsContext.Provider>
    </ViewerContext.Provider>
  );
}

export function useDownloadManager(): DownloadManager | null {
  return useContext(DownloadsContext).manager;
}

/** Re-renders when download state or counts change, skipping 4 Hz progress ticks. */
function useStateVersion(manager: DownloadManager | null): number {
  return useSyncExternalStore(useShownSubscription(manager?.subscribeState ?? noSubscription), manager?.getStateVersion ?? noVersion);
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

/** A single row follows its own collection, skipping 4 Hz progress ticks from other downloads. */
export function useCollectionDownload(id: string | null | undefined): CollectionDownload | undefined {
  const manager = useDownloadManager();
  const subscribe = useCallback(
    (listener: () => void) => (id && manager ? manager.subscribeCollection(id, listener) : noUnsubscribe),
    [id, manager],
  );
  return useSyncExternalStore(useShownSubscription(subscribe),
    () => id && manager?.collectionRow(id) ? manager.collection(id) : undefined);
}

/**
 * The download mark of a tile (`collectionMark`) by its kind and key. Subscribes to the
 * manager's coarse quantized mark channel so grids only re-render when a mark actually steps,
 * never on every 4 Hz progress tick.
 */
export function useCollectionMarks(): (item: { kind: string; key: string }) => DownloadMark | undefined {
  const manager = useDownloadManager();
  const marks = useSyncExternalStore(
    useShownSubscription(manager?.subscribeMarks ?? noSubscription),
    manager?.collectionMarks ?? emptyMarks,
  );
  return useCallback((item: { kind: string; key: string }) => {
    const id = tileDownloadId(item.kind, item.key);
    return id === null ? undefined : marks.get(id);
  }, [marks]);
}

export function useDownloadsSummary() {
  const manager = useDownloadManager();
  useStateVersion(manager);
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
  const { manager, offline, viewer, tracks } = useContext(DownloadsContext);
  const cache = useStreamingCache();
  const library = useLibraryStore();
  return useMemo(() => {
    const downloaded = (trackId: string) => manager?.isDownloaded(trackId) ?? false;
    // A saved queue or page can predate a block. Recheck before both dispatch and
    // file resolution, including commands from the lock screen or a remote device.
    const fileAllowed = (id: string) => {
      const known = (library?.index.loaded ? library.index.recording(id) : undefined)
        ?? manager?.savedTrack(id) ?? cache?.savedTrack(id);
      if (known) return !isTrackBlocked(known, viewer) && !explicitBlocked(known, viewer);
      // A direct stream may have metadata only in the queue. Use its credits and
      // explicit flag, but keep the cache's confirmed song block over a stale row.
      if (cache?.isBlocked(id)) return false;
      const queued = tracks?.recording(id);
      return !queued || (!artistBlocked(queued, viewer) && !explicitBlocked(queued, viewer));
    };
    const onDevice = (id: string) => (downloaded(id) || !!cache?.has(id)) && fileAllowed(id);
    return {
      offline, viewer, downloaded, fileAllowed,
      canPlay: (track: PlayableTrack) => canPlay(track, { offline, onDevice, viewer }),
    };
  }, [cache, library, manager, offline, tracks, viewer]);
}

/**
 * Whether the server can be reached, and what can be played: with no connection only what
 * is on the device, as a download or in the streaming cache; otherwise what the server
 * has as well. Re-renders when that changes, not on download progress, but on every file
 * either keeps: a page asks `useAnyPlayable`, a row `useCanPlay`.
 */
export function useAvailability(enabled = true) {
  const now = useAvailabilityNow();
  const { manager } = useContext(DownloadsContext);
  const cache = useStreamingCache();
  const version = useFilesVersion(enabled ? manager : null);
  // While online, streaming-cache completions never change whether a track is playable;
  // only subscribe to cache writes when offline so prefetched songs don't re-render open lists.
  const followCache = enabled && now.offline && Boolean(cache);
  const cacheVersion = useSyncExternalStore(
    useShownSubscription(followCache && cache ? cache.subscribe : noSubscription),
    followCache && cache ? cache.getFilesVersion : noVersion,
  );
  return useMemo(() => ({ ...now }), [cacheVersion, now, version]);
}

/** Whether the server can be reached and who is asking, without following which files are on the device. */
export function useAvailabilityFlags(): { offline: boolean; viewer: Viewer | null } {
  const { offline, viewer } = useContext(DownloadsContext);
  return useMemo(() => ({ offline, viewer }), [offline, viewer]);
}

/** Follow the inputs to local playability, redrawing only when the answer changes. */
function usePlayableFiles(onlinePlayable: boolean, read: () => boolean): boolean {
  const manager = useDownloadManager();
  const cache = useStreamingCache();
  const library = useLibraryStore();
  const subscribe = useCallback((listener: () => void) => {
    if (onlinePlayable) return noUnsubscribe;
    const stops = [manager?.subscribeFiles(listener), cache?.subscribe(listener), library?.subscribe(listener)];
    return () => stops.forEach(stop => stop?.());
  }, [cache, library, manager, onlinePlayable]);
  return useSyncExternalStore(useShownSubscription(subscribe), () => onlinePlayable || read());
}

/** A page's Play and Shuffle. A playable server row needs no file subscription. */
export function useAnyPlayable(tracks: readonly PlayableTrack[]): boolean {
  const now = useAvailabilityNow();
  const onlinePlayable = useMemo(
    () => !now.offline && tracks.some(track => canPlay(track, { offline: false, onDevice: noOnDevice, viewer: now.viewer })),
    [now.offline, now.viewer, tracks],
  );
  return usePlayableFiles(onlinePlayable, () => tracks.some(now.canPlay));
}

const countBatch = 200;

/**
 * Only an open, complete album or playlist knows the denominator. Count entries (a
 * repeated song counts twice), not files: a cached stream plays, a blocked file doesn't.
 * Keep large lists off the navigation path and discard unfinished work on a change.
 * Null when inactive, undefined while counting this account's current page.
 */
export function useOfflineMatches(tracks: readonly TrackSummary[], total: number | undefined, page: string | null) {
  const now = useAvailabilityNow();
  const active = page !== null && now.offline && tracks.length > 0 && tracks.length === total;
  const manager = useDownloadManager();
  const cache = useStreamingCache();
  const library = useLibraryStore();
  const files = useFilesVersion(active ? manager : null);
  const streams = useSyncExternalStore(useShownSubscription(active && cache ? cache.subscribe : noSubscription),
    active && cache ? cache.getFilesVersion : noVersion);
  const revision = useSyncExternalStore(useShownSubscription(active && library ? library.subscribe : noSubscription),
    active && library ? library.getVersion : noVersion);
  // File and library revisions change the answer even when the page and predicate stay the same.
  const source = useMemo(() => active ? { page, tracks, canPlay: now.canPlay } : null, [active, page, tracks, now, files, streams, revision]);
  const [finished, setFinished] = useState<{ source: typeof source; matches: OfflineMatches } | null>(null);
  const immediate = useMemo(() => source && source.tracks.length <= countBatch
    ? countMatches(source, 0, source.tracks.length) : null, [source]);
  useEffect(() => {
    if (!source || source.tracks.length <= countBatch) return;
    let index = 0;
    const matches: OfflineMatches = { count: 0, durationMs: 0, rows: new Set() };
    const step = () => {
      const end = Math.min(source.tracks.length, index + countBatch);
      countMatches(source, index, end, matches);
      index = end;
      if (index < source.tracks.length) timer = setTimeout(step, 0);
      else setFinished({ source, matches });
    };
    let timer = setTimeout(step, 0);
    return () => clearTimeout(timer);
  }, [source]);
  if (!source) return null;
  return immediate ?? (finished?.source === source ? finished.matches : undefined);
}

type OfflineMatches = { count: number; durationMs: number; rows: Set<TrackSummary> };

/** Count every occurrence but let each disc and playlist keep its original rows and order. */
function countMatches(source: { tracks: readonly TrackSummary[]; canPlay: (track: TrackSummary) => boolean },
  from: number, to: number, matches: OfflineMatches = { count: 0, durationMs: 0, rows: new Set() }) {
  for (let i = from; i < to; i++) {
    const track = source.tracks[i]!;
    if (source.canPlay(track)) {
      matches.count++;
      matches.durationMs += track.durationMs;
      matches.rows.add(track);
    }
  }
  return matches;
}

/** Whether one track can be played now; re-renders only when the answer changes. */
export function useCanPlay(track: PlayableTrack | undefined): boolean {
  const now = useAvailabilityNow();
  const subject = track ?? noTrack;
  const onlinePlayable = !now.offline && canPlay(subject, { offline: false, viewer: now.viewer, onDevice: noOnDevice });
  return usePlayableFiles(onlinePlayable, () => now.canPlay(subject));
}

/** An album's page as last downloaded, for opening it with no connection. */
export function useDownloadedAlbum(id: string): AlbumDetail | null {
  const manager = useDownloadManager();
  const version = useFilesVersion(manager);
  const row = useSyncExternalStore(useShownSubscription(manager?.subscribeState ?? noSubscription), () => manager?.collectionRow(albumCollectionId(id)));
  return useMemo(() => row && manager ? manager.downloadedAlbum(row.id) : null, [row, manager, version]);
}

/** A playlist as last downloaded. Offline edits still need the server's current order. */
export function useDownloadedPlaylist(id: string): PlaylistDetail | null {
  const manager = useDownloadManager();
  const version = useFilesVersion(manager);
  const row = useSyncExternalStore(useShownSubscription(manager?.subscribeState ?? noSubscription), () => manager?.collectionRow(playlistCollectionId(id)));
  return useMemo(() => row && manager ? manager.downloadedPlaylist(row.id) : null, [row, manager, version]);
}

/** Check only lists a screen uses, once each even as a search changes. */
function keptLists(plays: (id: string) => boolean) {
  const checked = new Map<string, boolean>();
  const has = (id: string) => {
    if (!checked.has(id)) checked.set(id, plays(id));
    return checked.get(id)!;
  };
  return { has };
}

type StreamFiles = ReturnType<typeof useStreamingCache>;

/**
 * Shared by all rails and screens in this account while offline. Only the files are
 * indexed here. Viewer permissions and the latest library records are checked separately.
 */
function keptFileReader(manager: DownloadManager | null) {
  let last: { cache: StreamFiles; version: number; cacheVersion: number; files: ReturnType<typeof indexKeptFiles> } | undefined;
  return (cache: StreamFiles, version: number, cacheVersion: number) => {
    if (!last || last.cache !== cache || last.version !== version || last.cacheVersion !== cacheVersion) {
      last = { cache, version, cacheVersion, files: indexKeptFiles(manager, cache) };
    }
    return last.files;
  };
}

function indexKeptFiles(manager: DownloadManager | null, cache: StreamFiles) {
  const cacheCount = cache?.summary().count ?? 0;
  if (!cacheCount && !manager?.summary().count) return null;
  const albums = new Map<string, TrackSummary[]>();
  const artists = new Map<string, TrackSummary[]>();
  const list = (group: Map<string, TrackSummary[]>, id: string, track: TrackSummary) => {
    const entries = group.get(id);
    if (entries) entries.push(track);
    else group.set(id, [track]);
  };
  const keep = (track: TrackSummary) => {
    if (track.album) list(albums, track.album.id, track);
    for (const artist of track.artists) list(artists, artist.id, track);
  };
  const downloads = new Map<string, TrackSummary>();
  for (const track of manager?.tracks() ?? []) {
    downloads.set(track.id, track);
    if (manager?.isDownloaded(track.id)) keep(track);
  }
  const cached = cache?.tracks() ?? [];
  const streams = new Map<string, TrackSummary>();
  for (const track of cached) {
    streams.set(track.id, track);
    keep(track);
  }
  // A stream can be kept without a track summary. Only then is a per-quality lookup needed.
  const missing = cached.length < cacheCount;
  const onDevice = (id: string) => !!manager?.isDownloaded(id) || streams.has(id)
    || (missing && !!cache?.has(id) && !cache.isBlocked(id));
  return { albums, artists, onDevice, downloads, streams };
}

/** Collections that have something on the device, downloaded or in the streaming cache. */
export function useKeptCollections(enabled = true) {
  const manager = useDownloadManager();
  const cache = useStreamingCache();
  const library = useLibraryStore();
  const client = useQueryClient();
  // Followed only offline, where nothing else is kept: online downloads and the cache fill as
  // songs arrive, and following them then would redraw every list for nothing (`collectionDim` lights all online).
  const { offline, viewer, keptFiles } = useContext(DownloadsContext);
  const active = enabled && offline;
  const store = active ? library : null;
  const revision = useSyncExternalStore(useShownSubscription(store?.subscribe ?? noSubscription), store?.getVersion ?? noVersion);
  const version = useFilesVersion(active ? manager : null);
  const followCache = useCallback((listener: () => void) => active && cache ? cache.subscribe(listener) : noUnsubscribe, [active, cache]);
  const cacheVersion = useSyncExternalStore(useShownSubscription(followCache), () => active ? cache?.getFilesVersion() ?? 0 : 0);
  // A playlist edit may settle after the connection drops, before the next library pull.
  const [pageRevision, setPageRevision] = useState(0);
  const followPages = useShownSubscription(useCallback((listener: () => void) => client.getQueryCache().subscribe(event => {
    const key = event.query.queryKey;
    if (key.length !== 2 || key[0] !== 'playlists' || key[1] === 'folders' || key[1] === 'list') return;
    if (event.type === 'removed' || (event.type === 'updated' && event.action.type === 'success')) listener();
  }), [client]));
  useEffect(() => active ? followPages(() => setPageRevision(previous => previous + 1)) : undefined, [active, followPages]);
  const files = active ? keptFiles?.(cache, version, cacheVersion) : undefined;
  return useMemo(() => {
    if (!files) return { albums: noIds, artists: noIds, playlists: noIds, mixes: noIds, playlistPlayableCount: undefined };
    const { onDevice, downloads, streams } = files;
    const index = store?.index.loaded ? store.index : undefined;
    const availability = { offline: true, onDevice, viewer };
    const plays = (track: TrackSummary | undefined) => !!track && canPlay(track, availability);
    const playsSaved = (track: TrackSummary) => plays(index?.recording(track.id)
      ?? (manager?.isDownloaded(track.id) ? downloads.get(track.id) : undefined) ?? streams.get(track.id) ?? track);
    const albums = keptLists(id => files.albums.get(id)?.some(playsSaved) ?? false);
    const artists = keptLists(id => files.artists.get(id)?.some(playsSaved) ?? false);
    // Use the same songs as the page. Reading the synced keys directly avoids composing
    // every playlist and mix page and stops as soon as one song plays.
    const playsKey = (key: string) => plays(index?.tracks.get(key));
    // Local edits update the page first. Compare server timestamps, preferring a
    // complete page on a tie since an optimistic removal keeps the old timestamp.
    const playlist = (id: string) => {
      const head = index?.playlists.get(id);
      const items = index?.items.get(id);
      const page = client.getQueryData<PlaylistDetail>(queryKeys.playlist(id));
      if (!head || !items) return page;
      if (page && (page.updatedAt > head.updatedAt || (page.updatedAt === head.updatedAt && page.items.length === page.trackCount))) return page;
      return { items, trackCount: head.trackCount };
    };
    const playsItem = (item: PlaylistItem | SyncPlaylistItem) => {
      if ('track' in item) return plays(item.track) && playsSaved(item.track);
      const track = index?.tracks.get(item.key);
      return track && plays(track);
    };
    const playlists = keptLists(id => {
      const detail = playlist(id);
      if (detail) return detail.items.some(playsItem);
      const row = manager?.collectionRow(playlistCollectionId(id));
      return !!row?.playlist && row.trackIds.some(trackId => plays(index?.recording(trackId) ?? downloads.get(trackId) ?? streams.get(trackId)));
    });
    // Search may show many playlists at once. Count only small, fully hydrated
    // lists once per revision. Larger lists get their exact count on the page.
    const counts = new Map<string, number>();
    const playlistPlayableCount = (id: string, total: number) => {
      if (total > countBatch) return;
      const detail = playlist(id);
      if (!detail || detail.trackCount !== total || detail.items.length !== total) return;
      if (counts.has(id)) return counts.get(id);
      let count = 0;
      for (const item of detail.items) {
        const playable = playsItem(item);
        if (playable === undefined) return;
        if (playable) count++;
      }
      counts.set(id, count);
      return count;
    };
    const mixes = keptLists(id => index?.mixes.get(id)?.tracks.some(playsKey)
      ?? client.getQueryData<MixDetail>(queryKeys.mix(id))?.tracks.some(playsSaved) ?? false);
    return { albums, artists, playlists, mixes, playlistPlayableCount };
  }, [client, files, manager, pageRevision, revision, store, viewer]);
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
  return useContext(ViewerContext);
}
