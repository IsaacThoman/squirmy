import { albumNeedsPreparing, artworkUrl, plural } from '@squirmy/client-core';
import type { AlbumDetail, AlbumSummary, ArtistDetail, MixDetail, Page, PlaylistDetail, QueueEntry, TrackSummary } from '@squirmy/contracts';
import { queryKeys, syncTrackKey } from '@squirmy/contracts/runtime';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useAccount, useAccountKey, useServerUrl, useSignedInApi, useWantlistEnabled } from '../account/AccountProvider';
import { atmosCapable } from '../audioFormats';
import { awaitsTrackList } from '../data/albums';
import { isArtistSectionKey, releaseGroups } from '../data/artists';
import { peekSavedPage } from '../data/cache';
import { isNotFound, loadFailure } from '../data/errors';
import { useTrackStore } from '../data/library';
import {
  useAlbum, useArtist, useArtistReleases, useHome, useLibraryItems, useLikedTracks, useMix, usePagePrefetch, usePlaylist,
  usePresetMix, useSimilarMix, useUserSettings,
} from '../data/queries';
import { useAvailability, useDownloadManager } from '../downloads/DownloadsProvider';
import { albumCollectionId, likedId, playlistCollectionId, type CollectionRow } from '../downloads/model';
import { useLibraryStore } from '../library-store/hooks';
import { useCapabilities } from '../library/capabilities';
import { loadRest, uniqueTracks } from '../library/loadAll';
import { supportedCodecs } from '../player/engine';
import { useStreamingCache } from '../streamingCache/context';
import {
  artistPage, downloadsPage, homePage, homeTab, libraryPage, libraryRows, libraryTab, loadingPage, messagePage, offlineMessage,
  pageOffset, pageSize, pendingApprovalMessage, queuePage, routeHeader, signInMessage, songsPage,
  type ArtistRelease, type BrowsePage, type BrowsePresentation, type BrowseRoute, type CarPlayLimits, type DownloadCollection, type Paging,
} from './templates';

const defaultImagePixels = 96;
const defaultCoverPixels = 300;
const noSubscription = () => () => undefined;
const canOpen = () => true;
const noVersion = () => 0;
const emptyTracks: readonly TrackSummary[] = [];
const emptyDownloads = { count: 0, collections: [] as readonly CollectionRow[] };
const homePrefetchLimit = 6;

function usePresentation(limits: CarPlayLimits, currentTrackId?: string, subscribeAvailability = false) {
  const availability = useAvailability(subscribeAvailability);
  const api = useSignedInApi();
  const store = useLibraryStore();
  const version = useSyncExternalStore(subscribeAvailability && store ? store.subscribe : noSubscription, store?.getVersion ?? noVersion);
  // The store and file predicates keep stable identities while SQLite and the file indices change.
  const currentTrack = useCallback((track: TrackSummary) => store?.index.loaded ? store.index.currentTrack(track) : track, [store, version]);
  const serverUrl = useServerUrl();
  const manager = useDownloadManager();
  const cache = useStreamingCache();
  const downloadArt = useSyncExternalStore(subscribeAvailability && manager ? manager.subscribe : noSubscription, manager?.getArtVersion ?? noVersion);
  const streamArt = useSyncExternalStore(subscribeAvailability && cache ? cache.subscribe : noSubscription, cache?.getArtVersion ?? noVersion);
  const { offline, viewer } = availability;
  const { listImagePixels, chipImagePixels, imageRowImagePixels, headerImagePixels } = limits;
  // External artwork registrations can change with the API even when the base URL stays put.
  const ui = useMemo<BrowsePresentation>(() => ({
    limits, offline, viewer, currentTrackId, canOpen,
    canPlay: track => availability.canPlay(currentTrack(track)),
    artwork: (art, placement) => {
      if (!art) return undefined;
      const kept = manager?.artworkUri(art.id) ?? cache?.artworkUri(art.id);
      if (kept || offline) return kept ?? undefined;
      const pixels = placement === 'header' ? headerImagePixels ?? defaultCoverPixels
        : placement === 'rail' ? imageRowImagePixels ?? defaultCoverPixels
          : placement === 'chip' ? chipImagePixels ?? listImagePixels ?? defaultImagePixels
            : listImagePixels ?? defaultImagePixels;
      return artworkUrl(serverUrl, art, pixels) ?? undefined;
    },
  }), [api, availability, cache, chipImagePixels, currentTrack, currentTrackId, downloadArt, headerImagePixels, imageRowImagePixels,
    limits, listImagePixels, manager, offline, serverUrl, streamArt, viewer]);
  return { api, availability, ui, manager, cache, store, currentTrack };
}

function isAbort(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  return ('name' in error && error.name === 'AbortError') || ('code' in error && error.code === 'aborted');
}

function queryMessage(header: Pick<BrowsePage['list'], 'id' | 'title' | 'tabIcon'>, offline: boolean, error: unknown, refresh: () => Promise<unknown>): BrowsePage {
  if (offline) return messagePage(header, 'Offline', offlineMessage);
  if (error) {
    const failure = loadFailure(error);
    return messagePage(header, 'Couldn’t load music', failure.description, failure.retry ? async () => { await refresh(); } : undefined);
  }
  const page = messagePage(header, 'Loading…');
  page.list.loading = true;
  return page;
}

function downloadedCollection(row: CollectionRow, count: number, albums?: ReadonlyMap<string, AlbumSummary>): DownloadCollection[] {
  let route: DownloadCollection['route'];
  if (row.kind === 'album' && row.album) route = { type: 'album', id: row.album.id, title: row.title, downloaded: true };
  else if (row.kind === 'playlist' && row.playlist) route = { type: 'playlist', id: row.playlist.id, title: row.title, downloaded: true };
  else if (row.kind === 'liked') route = { type: 'liked', title: row.title, downloaded: true };
  else return [];
  const detail = row.kind === 'album' && row.subtitle ? `${row.subtitle} · ${plural(count, 'song')}` : plural(count, 'song');
  const album = row.album ? albums?.get(row.album.id) ?? row.album : undefined;
  return [{ route, detail, artwork: row.artworks[0], album }];
}

function sortByAlbumOrder(tracks: TrackSummary[], albumId: string): TrackSummary[] {
  // Shared recordings can carry positions from a different release. Keep the collection's order then.
  if (tracks.some(track => track.album?.id !== albumId)) return tracks;
  return tracks.slice().sort((a, b) => (a.disc ?? Infinity) - (b.disc ?? Infinity) || (a.position ?? Infinity) - (b.position ?? Infinity));
}

// A queued collection may omit songs that were streamed later. Keep its order, including
// repeated recordings, and fill gaps from the cache only when there is no saved track list.
function localAlbumSongs(id: string, collection: TrackSummary[], kept: readonly TrackSummary[]): TrackSummary[] {
  if (!kept.length) return sortByAlbumOrder(collection, id);
  const listed = new Set(collection.map(track => track.id));
  const extra = kept.filter(track => track.album?.id === id && !listed.has(track.id));
  return sortByAlbumOrder(collection.concat(extra), id);
}

type Cursor = { offset: number; starts: number[] };
const initialCursor: Cursor = { offset: 0, starts: [0] };
type Screens = readonly { id: string }[];

/** Keep the actual start of each page, including a short last slice before a network fetch. */
function usePaging(account: string | null, generation: number | undefined, enabled: boolean) {
  const scope = useMemo(() => ({}), [account, generation, enabled]);
  const [state, setState] = useState({ scope, byId: new Map<string, Cursor>() });
  const pages = state.scope === scope ? state.byId : undefined;
  const paging = useCallback((id: string, initial = false): Paging => {
    const { offset, starts } = initial ? initialCursor : pages?.get(id) ?? initialCursor;
    const index = starts.indexOf(offset);
    return {
      offset, previous: starts[index - 1], next: starts[index + 1],
      onPage: to => {
        const byId = new Map(pages);
        byId.set(id, { offset: to, starts: starts.includes(to) ? starts : [...starts.slice(0, index + 1), to] });
        setState({ scope, byId });
      },
    };
  }, [pages, scope]);
  const reconcile = useCallback((visible: (BrowsePage | null)[], screens: Screens | undefined, route: BrowseRoute | null) => {
    if (!pages?.size) return;
    const next = new Map(pages);
    for (const [id, cursor] of pages) {
      const tab = id === 'library' || id === 'downloads';
      const page = visible.find(page => page?.list.id === id);
      if (!page && (tab || (screens ? !screens.some(screen => screen.id === id) : !route))) {
        next.delete(id);
      } else if (page?.offset !== undefined && page.offset !== cursor.offset) {
        const offset = page.offset;
        next.set(id, { offset, starts: [...cursor.starts.filter(start => start < offset), offset] });
      }
    }
    if (next.size !== pages.size || [...next].some(([id, cursor]) => pages.get(id) !== cursor)) setState({ scope, byId: next });
  }, [pages, scope]);
  return { paging, reconcile };
}

function withNextPage(paging: Paging, length: number, online: boolean, query: {
  hasNextPage: boolean; fetchNextPage: (options: { throwOnError: boolean }) => Promise<unknown>;
}): Paging {
  if (!online || !query.hasNextPage) return paging;
  return {
    ...paging, hasMore: true,
    onPage: async offset => {
      if (offset >= length) await query.fetchNextPage({ throwOnError: true });
      await paging.onPage(offset);
    },
  };
}

/** The same query keys and availability rules as phone browsing, with downloaded metadata
 * and LibraryStore data available even when the phone hasn't loaded the matching browse page before. */
export function useCarPlayBrowse({
  enabled, limits, route, currentTrackId, screens,
}: { enabled: boolean; limits: CarPlayLimits; route: BrowseRoute | null; currentTrackId?: string; screens?: Screens }) {
  const { state } = useAccount();
  const account = useAccountKey();
  const client = useQueryClient();
  const settings = useUserSettings();
  const capabilities = useCapabilities();
  const wantlist = useWantlistEnabled();
  const { api, ui: base, manager, cache, availability, store, currentTrack } = usePresentation(limits, currentTrackId, enabled);
  const { offline } = base;
  const observing = enabled && state.status === 'signedIn';
  const online = observing && !offline;
  const downloaded = route && 'downloaded' in route && route.downloaded === true;

  const mixRouteTarget = route?.type === 'mix' ? route : null;
  const storedMixForRoute = mixRouteTarget && store?.index.loaded ? store.index.mix(mixRouteTarget.id) : undefined;
  const usePresetRoute = Boolean(mixRouteTarget?.presetSlug && !storedMixForRoute);
  const useArtistMixRoute = Boolean(mixRouteTarget && !usePresetRoute && mixRouteTarget.seedArtistId && !storedMixForRoute);

  const home = useHome(online, { subscribed: observing });
  // Keep `enabled: observing` so synced LibraryStore items and Liked Songs still serve offline;
  // gate only the fallback network fetch on `online`.
  const library = useLibraryItems('played', observing, { network: online });
  const albums = useAlbum(route?.type === 'album' ? route.id : '', {
    enabled: online && route?.type === 'album' && !downloaded,
    background: true,
    libraryOnly: true,
  });
  const artistRoute = route?.type === 'artist' ? route : null;
  const section = artistRoute?.section;
  const releaseSection = section && isArtistSectionKey(section) ? section : undefined;
  const artist = useArtist(artistRoute?.id ?? '', { enabled: online && !!artistRoute && !releaseSection, background: true });
  const releases = useArtistReleases(releaseSection ? artistRoute!.id : '', releaseSection ?? 'album', online && !!releaseSection);
  const playlist = usePlaylist(route?.type === 'playlist' ? route.id : '', online && route?.type === 'playlist' && !downloaded);
  const mix = useMix(mixRouteTarget && !usePresetRoute && !useArtistMixRoute ? mixRouteTarget.id : '', online && Boolean(mixRouteTarget) && !usePresetRoute && !useArtistMixRoute);
  const presetMix = usePresetMix(usePresetRoute && mixRouteTarget?.presetSlug ? mixRouteTarget.presetSlug : '', online && usePresetRoute);
  const artistMix = useSimilarMix(
    { type: 'artist', id: useArtistMixRoute && mixRouteTarget?.seedArtistId ? mixRouteTarget.seedArtistId : '' },
    { enabled: online && useArtistMixRoute },
  );
  const likes = useLikedTracks(observing && route?.type === 'liked' && !downloaded, { network: online && route?.type === 'liked' && !downloaded });

  // Warm the top visible unsaved Home items (Jump back in + Made for you) in the background so
  // opening them on CarPlay feels instant despite CarPlay having no touch-down event.
  const prefetch = usePagePrefetch(useMemo(() => ({ offline, viewer: base.viewer }), [offline, base.viewer]));
  const prefetchedFor = useRef<{ account: string | null; ids: Set<string> }>({ account: null, ids: new Set() });
  useEffect(() => {
    if (!online || !home.data) return;
    if (prefetchedFor.current.account !== account) {
      prefetchedFor.current = { account, ids: new Set() };
    }
    const seen = prefetchedFor.current.ids;
    let queued = 0;
    for (const section of home.data.sections) {
      if (section.kind !== 'items' || (section.id !== 'jump-back-in' && section.id !== 'made-for-you')) continue;
      for (const item of section.items.slice(0, section.id === 'jump-back-in' ? 8 : 4)) {
        if (queued >= homePrefetchLimit) return;
        let kind: 'album' | 'artist' | 'playlist' | 'mix' | undefined;
        let id: string | undefined;
        let key: readonly unknown[] | undefined;
        if (item.kind === 'album') {
          if (store?.index.loaded && store.index.album(item.album.id)) continue;
          kind = 'album'; id = item.album.id; key = queryKeys.album(id);
        } else if (item.kind === 'artist') {
          kind = 'artist'; id = item.artist.id; key = queryKeys.artist(id);
        } else if (item.kind === 'playlist') {
          if (store?.index.loaded && store.index.playlist(item.playlist.id)) continue;
          kind = 'playlist'; id = item.playlist.id; key = queryKeys.playlist(id);
        } else if (item.kind === 'mix') {
          // Only prefetch already-materialized mixes (never lazy presets/empty artist seeds that generate on demand).
          if (item.mix.trackCount === 0) continue;
          if (store?.index.loaded && store.index.mix(item.mix.id)) continue;
          kind = 'mix';
          id = item.mix.presetSlug ? `preset:${item.mix.presetSlug}` : item.mix.id;
          key = item.mix.presetSlug ? queryKeys.presetMix(item.mix.presetSlug) : queryKeys.mix(id);
        }
        if (!kind || !id || !key) continue;
        const token = `${kind}:${id}`;
        if (seen.has(token)) continue;
        seen.add(token);
        if (client.getQueryData(key) !== undefined) continue;
        prefetch(kind, id, { later: true });
        queued += 1;
      }
    }
  }, [account, client, home.data, online, prefetch, store]);

  const downloadSnapshot = useMemo(() => {
    let last = emptyDownloads;
    return () => {
      if (!observing || !manager) return emptyDownloads;
      const { count, collections } = manager.summary();
      if (count !== last.count || collections.length !== last.collections.length || collections.some((row, i) => row !== last.collections[i])) {
        last = { count, collections };
      }
      return last;
    };
  }, [manager, observing]);
  // Subscribe to state changes only (not 4 Hz download progress ticks).
  const downloads = useSyncExternalStore(observing && manager ? manager.subscribeState : noSubscription, downloadSnapshot);
  // Credits arrive with the album row, even when a missing song prevents composing its detail page.
  const indexedAlbums = store?.index.loaded ? store.index.albums : undefined;
  const local = useMemo(() => {
    const downloadedTracks = observing && manager ? manager.tracks().filter(track => availability.downloaded(track.id)).map(currentTrack) : [];
    const keptTracks = offline && observing ? uniqueTracks([...downloadedTracks, ...(cache?.tracks().map(currentTrack) ?? [])]) : emptyTracks;
    const keptAlbumIds = new Set<string>();
    const keptArtistIds = new Set<string>();
    const playableDownloadedIds = new Set<string>();
    for (const track of keptTracks) {
      if (!availability.canPlay(track)) continue;
      if (availability.downloaded(track.id)) playableDownloadedIds.add(track.id);
      if (track.album?.id) keptAlbumIds.add(track.album.id);
      for (const artist of track.artists) keptArtistIds.add(artist.id);
    }
    const collections = downloads.collections.flatMap(row => {
      const count = row.trackIds.filter(availability.downloaded).length;
      return count ? [{ row, count }] : [];
    });
    const playableDownloads = new Set<string>();
    for (const { row } of collections) {
      if (row.trackIds.some(id => playableDownloadedIds.has(id))) playableDownloads.add(row.id);
    }
    const sortedCollections = collections
      .flatMap(({ row, count }) => downloadedCollection(row, count, indexedAlbums))
      .sort((a, b) => a.route.title.localeCompare(b.route.title));
    const sortedDownloadedTracks = downloadedTracks.slice().sort((a, b) => a.title.localeCompare(b.title));
    return {
      keptTracks,
      keptAlbumIds,
      keptArtistIds,
      downloadedTracks,
      sortedDownloadedTracks,
      sortedCollections,
      playableDownloads,
    };
  }, [availability, cache, currentTrack, downloads, indexedAlbums, manager, observing, offline]);

  const savedMix = useCallback((target: Extract<BrowseRoute, { type: 'mix' }>): MixDetail | undefined => {
    const cached = (store?.index.loaded ? store.index.mix(target.id) : undefined)
      ?? (target.presetSlug ? peekSavedPage<MixDetail>(client, queryKeys.presetMix(target.presetSlug)) : undefined)
      ?? (target.seedArtistId ? peekSavedPage<MixDetail>(client, queryKeys.similarMix('artist', target.seedArtistId)) : undefined)
      ?? peekSavedPage<MixDetail>(client, queryKeys.mix(target.id));
    if (cached) return cached;
    for (const section of home.data?.sections ?? []) {
      if (section.kind === 'tracks' && section.mix?.id === target.id) return { ...section.mix, tracks: section.tracks };
    }
    return undefined;
  }, [client, home.data, store, currentTrack]);

  const savedAlbum = useCallback((id: string) =>
    (store?.index.loaded ? store.index.album(id) : undefined) ?? peekSavedPage<AlbumDetail>(client, queryKeys.album(id)),
  [client, store, currentTrack]);

  const savedPlaylist = useCallback((id: string) =>
    (store?.index.loaded ? store.index.playlist(id) : undefined) ?? peekSavedPage<PlaylistDetail>(client, queryKeys.playlist(id)),
  [client, store, currentTrack]);

  const likedSongs = useMemo(() => {
    const stored = store?.serves() ? store.index.likedTracks() : undefined;
    const cached = likes.data ? likes.items : client.getQueryData<InfiniteData<Page<TrackSummary>>>([...queryKeys.likes(), 'track'])
      ?.pages.flatMap(page => page.items);
    // An incomplete external page may omit local favorites. A complete synced list also
    // knows which downloads were unliked since they were saved, so trust it exclusively.
    const known = likes.all ?? stored ?? cached;
    if (!offline) return known;
    const tracks = stored ?? likes.all ?? uniqueTracks([
      ...(known ?? []), ...(manager?.collectionTracks(likedId) ?? []), ...local.keptTracks.filter(track => track.liked),
    ]);
    const playable: TrackSummary[] = [];
    const unavailable: TrackSummary[] = [];
    for (const song of tracks) {
      const track = currentTrack(song);
      (availability.canPlay(track) ? playable : unavailable).push(track);
    }
    return playable.concat(unavailable);
  }, [availability, client, currentTrack, likes.all, likes.data, likes.items, local.keptTracks, manager, offline, store]);

  const ui = useMemo<BrowsePresentation>(() => ({
    ...base,
    canOpen: destination => {
      if (!offline) return true;
      switch (destination.type) {
        case 'album': {
          const id = albumCollectionId(destination.id);
          if (destination.downloaded) return local.playableDownloads.has(id);
          const album = savedAlbum(destination.id);
          if (album?.discs.some(disc => disc.tracks.length)) return album.discs.some(disc => disc.tracks.some(base.canPlay));
          return local.keptAlbumIds.has(destination.id) || !!manager?.collectionTracks(id).some(base.canPlay);
        }
        case 'artist': return local.keptArtistIds.has(destination.id);
        case 'playlist': {
          const id = playlistCollectionId(destination.id);
          if (destination.downloaded) return local.playableDownloads.has(id);
          return savedPlaylist(destination.id)?.items.some(item => base.canPlay(item.track))
            ?? !!manager?.collectionTracks(id).some(base.canPlay);
        }
        case 'mix': return !!savedMix(destination)?.tracks.some(base.canPlay);
        case 'liked': return destination.downloaded
          ? local.playableDownloads.has(likedId)
          : !!likedSongs?.some(base.canPlay);
        case 'downloaded-songs': return true;
      }
    },
  }), [base, likedSongs, local, manager, offline, savedAlbum, savedMix, savedPlaylist]);

  const { paging, reconcile } = usePaging(account, limits.generation, observing);
  const signedOut = enabled && (state.status === 'signIn' || state.status === 'connect');
  const pendingApproval = enabled && state.status === 'pending';
  const libraryItems = useMemo(() => libraryRows(library.items, capabilities.external), [capabilities.external, library.items]);

  const homeTabPage = useMemo(() => {
    if (!observing) return null;
    if (!home.data) return queryMessage(homeTab, offline, home.error, home.refetch);
    const sections = home.data.sections.filter(section =>
      (wantlist || section.id !== 'wantlist')
      && (capabilities.customMixes || (section.id !== 'made-for-you' && section.id !== 'your-mixes')),
    ).map(section => section.kind === 'tracks' ? { ...section, tracks: section.tracks.map(currentTrack) } : section);
    return homePage({ sections }, ui);
  }, [capabilities.customMixes, currentTrack, home.data, home.error, home.refetch, observing, offline, ui, wantlist]);

  const libraryTabPage = useMemo(() => {
    if (!observing) return null;
    if (!library.data) return queryMessage(libraryTab, offline, library.error, library.refetch);
    return libraryPage(libraryItems, ui, withNextPage(paging('library'), libraryItems.length, online, library));
  }, [library, libraryItems, observing, offline, online, paging, ui]);

  const downloadsTabPage = useMemo(() => {
    if (!observing || !local.downloadedTracks.length) return null;
    const allSongs: DownloadCollection = {
      route: { type: 'downloaded-songs', title: 'Songs' },
      detail: plural(local.downloadedTracks.length, 'song'),
    };
    return downloadsPage([allSongs, ...local.sortedCollections], ui, paging('downloads'));
  }, [local.downloadedTracks.length, local.sortedCollections, observing, paging, ui]);

  const visibleTabs = useMemo(() => {
    if (!observing) {
      if (!enabled) return [];
      const title = pendingApproval ? 'Waiting for approval' : signedOut ? 'Sign In' : 'Loading…';
      const detail = pendingApproval ? pendingApprovalMessage : signedOut ? signInMessage : undefined;
      // Leave `tabIcon` unset when signed out or pending so CarPlay shows a clean single list root.
      const root = messagePage({ id: homeTab.id, title: homeTab.title }, title, detail);
      if (!signedOut && !pendingApproval) root.list.loading = true;
      return [root];
    }
    const list = [homeTabPage!, libraryTabPage!, ...(downloadsTabPage ? [downloadsTabPage] : [])];
    // If tabs are limited, keep Library and Downloads ahead of the Home previews.
    const tabCount = Math.max(1, limits.maximumTabCount);
    if (tabCount === 1) return [offline && downloadsTabPage ? downloadsTabPage : libraryTabPage!];
    return downloadsTabPage ? list.slice(-tabCount) : list.slice(0, tabCount);
  }, [downloadsTabPage, enabled, homeTabPage, libraryTabPage, limits.maximumTabCount, observing, offline, pendingApproval, signedOut]);

  // Initial pushes and subsequent renders resolve the same local sources. Only an active
  // page has a matching observer, so never use its data or failure for an incoming route.
  const buildPage = (target: BrowseRoute, initial: boolean): BrowsePage => {
    if (!observing) return loadingPage(target);
    const header = routeHeader(target);
    const cursor = paging(header.id, initial);
    const fromDownloads = 'downloaded' in target && target.downloaded;
    const kept = (id: string) => (manager?.collectionTracks(id) ?? emptyTracks).map(currentTrack);
    const isDownloaded = (track: TrackSummary) => availability.downloaded(track.id);
    const removed = () => messagePage(header, 'Download removed', 'This music is no longer downloaded on this iPhone.');

    switch (target.type) {
      case 'album': {
        const query = albums.query;
        if (!initial && online && !fromDownloads && isNotFound(query.error)) return queryMessage(header, offline, query.error, albums.checkAgain);
        const album = fromDownloads ? undefined
          : (!initial && online && !query.isPlaceholderData ? query.data : undefined)
            ?? savedAlbum(target.id);
        const id = albumCollectionId(target.id);
        const localAlbum = manager?.collectionRow(id)?.album;
        const downloadedAlbum = kept(id);
        const albumTracks = album?.discs.flatMap(disc => disc.tracks);
        const songs = fromDownloads ? sortByAlbumOrder(downloadedAlbum.filter(isDownloaded), target.id)
          : albumTracks?.length ? albumTracks.map(currentTrack)
            : localAlbumSongs(target.id, downloadedAlbum, local.keptTracks);
        if (!songs.length) {
          if (fromDownloads) return removed();
          if (initial && online) prefetch('album', target.id);
          if (initial) return loadingPage(target);
          if (!album && !localAlbum) return queryMessage(header, offline, query.error, albums.checkAgain);
          if (awaitsTrackList(album)) return messagePage(header, 'Songs are loading…', undefined, async () => { await albums.checkAgain(); });
        }
        const title = album?.title ?? localAlbum?.title ?? target.title;
        const prepare = online && !fromDownloads && albumNeedsPreparing(album, ui.viewer, {
          audioFormats: settings.data?.audioFormats, atmosCapable: atmosCapable(supportedCodecs()),
        });
        return songsPage({ ...target, title }, songs, { type: 'album', id: album?.id ?? target.id, title }, ui, cursor, {
          subtitle: album?.artistCredit ?? localAlbum?.artistCredit, artwork: album?.artwork ?? localAlbum?.artwork ?? songs[0]?.album?.artwork,
          prepare,
        });
      }
      case 'artist': {
        if (target.section && target.section !== 'songs') {
          const cached = peekSavedPage<InfiniteData<Page<AlbumSummary>>>(client, queryKeys.artistReleases(target.id, target.section));
          const items = !initial && releases.data ? releases.items : cached?.pages.flatMap(page => page.items);
          if (!items) return initial ? loadingPage(target) : queryMessage(header, offline, releases.error, releases.refetch);
          return artistPage(target, { id: target.id, name: target.title, albums: items, topTracks: [] }, ui,
            initial ? cursor : withNextPage(cursor, items.length, online, releases));
        }
        const data = (!initial && !artist.isPlaceholderData ? artist.data : undefined)
          ?? peekSavedPage<ArtistDetail>(client, queryKeys.artist(target.id));
        const localTracks = local.keptTracks.filter(track => track.artists.some(a => a.id === target.id) && ui.canPlay(track));
        if (!data && !localTracks.length) {
          if (initial && online) prefetch('artist', target.id);
          return initial ? loadingPage(target) : queryMessage(header, offline, artist.error, artist.refetch);
        }
        const top = data?.topTracks.map(currentTrack) ?? emptyTracks;
        const topTracks = offline ? uniqueTracks([...top.filter(ui.canPlay), ...localTracks, ...top]) : top;
        const albums: ArtistRelease[] = [];
        const listed = new Set<string>();
        for (const group of data ? releaseGroups(data) : []) {
          for (const album of group.albums) {
            if (!listed.has(album.id)) albums.push(album);
            listed.add(album.id);
          }
          if (group.total > group.albums.length && isArtistSectionKey(group.key) && (online ||
            client.getQueryData(queryKeys.artistReleases(target.id, group.key)))) {
            albums.push({ section: group.key, title: group.title, total: group.total });
          }
        }
        for (const { album } of localTracks) {
          if (!album || listed.has(album.id)) continue;
          listed.add(album.id);
          albums.push(indexedAlbums?.get(album.id) ?? manager?.collectionRow(albumCollectionId(album.id))?.album ?? album);
        }
        if (data?.detailPending && !albums.length && !topTracks.length && online) {
          return initial ? loadingPage(target) : messagePage(header, 'Songs are loading…', undefined, async () => { await artist.refetch(); });
        }
        return artistPage(target, {
          id: data?.id ?? target.id, name: data?.name ?? target.title, albums, topTracks,
          savedAlbum: id => peekSavedPage<AlbumDetail>(client, queryKeys.album(id)),
        }, ui, cursor);
      }
      case 'mix': {
        const activeMix = usePresetRoute ? presetMix : useArtistMixRoute ? artistMix : mix;
        if (!initial && online && isNotFound(activeMix.error)) return queryMessage(header, offline, activeMix.error, activeMix.refetch);
        const resolved = (!initial && online && !activeMix.isPlaceholderData ? activeMix.data : undefined) ?? savedMix(target);
        if (!resolved) {
          if (initial && online) {
            if (target.presetSlug) prefetch('mix', `preset:${target.presetSlug}`);
            else if (!target.seedArtistId) prefetch('mix', target.id);
          }
          return initial ? loadingPage(target) : queryMessage(header, offline, activeMix.error, activeMix.refetch);
        }
        const { id, name, tracks, description, artworks } = resolved;
        return songsPage({ ...target, title: name }, tracks.map(currentTrack), { type: 'mix', id, title: name }, ui,
          cursor, { subtitle: description, artwork: artworks[0] });
      }
      case 'playlist': {
        if (!initial && online && !fromDownloads && isNotFound(playlist.error)) return queryMessage(header, offline, playlist.error, playlist.refetch);
        const details = fromDownloads ? undefined
          : (!initial && online && !playlist.isPlaceholderData ? playlist.data : undefined) ?? savedPlaylist(target.id);
        const id = playlistCollectionId(target.id);
        const localPlaylist = manager?.collectionRow(id)?.playlist;
        const localTracks = kept(id);
        const songs = fromDownloads ? localTracks.filter(isDownloaded) : details?.items.map(item => currentTrack(item.track)) ?? localTracks;
        if (fromDownloads && !songs.length) return removed();
        if (!details && !localPlaylist && !songs.length) {
          if (initial && online) prefetch('playlist', target.id);
          return initial ? loadingPage(target) : queryMessage(header, offline, playlist.error, playlist.refetch);
        }
        const title = details?.name ?? localPlaylist?.name ?? target.title;
        const meta = details ?? localPlaylist;
        return songsPage({ ...target, title }, songs, { type: 'playlist', id: meta?.id ?? target.id, title }, ui,
          cursor, { subtitle: meta?.ownerName, artwork: meta?.artworks[0] });
      }
      case 'liked': {
        const songs = fromDownloads ? kept(likedId).filter(isDownloaded) : likedSongs ?? kept(likedId);
        if (fromDownloads && !songs.length) return removed();
        if (!songs.length && !likedSongs) return initial ? loadingPage(target) : queryMessage(header, offline, likes.error, likes.refetch);
        const paged = !fromDownloads && !likes.all && online && likes.hasNextPage;
        const next = paged ? likes.data?.pages.at(-1)?.nextCursor : null;
        const loadTracks = api && next ? async (signal?: AbortSignal) => {
          try {
            return await loadRest(songs, next, (cursor, limit) => api.userdata.likes('track', { cursor, limit }, { signal }), undefined, signal);
          } catch (error) {
            if (signal?.aborted || isAbort(error)) throw error;
            const local = songs.filter(track => (isDownloaded(track) || cache?.has(track.id)) && availability.fileAllowed(track.id) && ui.canPlay(track));
            if (!local.length) throw error;
            return local;
          }
        } : undefined;
        return songsPage(target, songs, { type: 'liked', id: null, title: target.title }, ui,
          withNextPage(cursor, songs.length, paged, likes), { loadTracks });
      }
      case 'downloaded-songs':
        return songsPage(target, local.sortedDownloadedTracks, { type: 'other', id: null, title: 'Downloaded Songs' }, ui, cursor);
    }
  };
  const activePage = route && observing ? buildPage(route, false) : null;
  useEffect(() => {
    reconcile([libraryTabPage, downloadsTabPage, activePage], screens, route);
  }, [activePage, downloadsTabPage, libraryTabPage, reconcile, route, screens]);
  return { tabs: visibleTabs, page: activePage, signedOut, pendingApproval, buildInitialPage: (target: BrowseRoute) => buildPage(target, true) };
}

export function useCarPlayQueue({
  enabled, limits, current, entries, offset, onPage, playingHere = true,
}: {
  enabled: boolean;
  limits: CarPlayLimits;
  current: QueueEntry | null;
  playingHere?: boolean;
  entries: readonly QueueEntry[];
  offset: number;
  onPage: (offset: number) => void;
}): BrowsePage | null {
  const store = useTrackStore();
  const { ui, manager, cache, store: library, currentTrack } = usePresentation(limits, playingHere ? current?.trackId : undefined, enabled);
  const snapshot = useMemo(() => {
    const size = pageSize(limits, current && playingHere && !current.blocked && current.state !== 'failed' ? 1 : 0);
    const upcoming = entries.filter(entry => entry.id !== current?.id);
    const from = upcoming.length <= size + 2 ? 0 : pageOffset(offset, upcoming.length, size);
    // Include navigation row slack when a short queue is displayed on one page.
    const visible = [...(current ? [current] : []), ...upcoming.slice(from, from + size + 2)];
    let previous = new Map<string, TrackSummary>();
    return () => {
      if (!enabled) return previous;
      const next = new Map<string, TrackSummary>();
      const index = library?.index.loaded ? library.index : undefined;
      for (const { id, trackId, albumId } of visible) {
        const track = ui.offline
          ? index?.tracks.get(syncTrackKey({ id: trackId, album: albumId ? { id: albumId, title: '', artwork: null } : null }))
            ?? store.peek(trackId, albumId) ?? index?.recording(trackId) ?? manager?.savedTrack(trackId) ?? cache?.savedTrack(trackId)
          : store.get(trackId, albumId);
        if (track) next.set(id, track);
      }
      if (next.size !== previous.size || [...next].some(([id, track]) => previous.get(id) !== track)) previous = next;
      return previous;
    };
  }, [cache, current, currentTrack, enabled, entries, library, limits, manager, offset, playingHere, store, ui]);
  const visibleTracks = useSyncExternalStore(enabled ? store.subscribe : noSubscription, snapshot);
  return useMemo(() => {
    if (!enabled) return null;
    const tracks = new Map([...visibleTracks].map(([id, track]) => [id, currentTrack(track)]));
    return queuePage({ entries, current, tracks, presentation: ui, offset, onPage, playingHere });
  }, [current, currentTrack, enabled, entries, offset, onPage, playingHere, visibleTracks, ui]);
}
