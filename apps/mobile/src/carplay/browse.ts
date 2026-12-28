import { artworkUrl, plural } from '@squirmy/client-core';
import type { AlbumDetail, ArtistDetail, MixDetail, PlaylistDetail, QueueEntry, TrackSummary } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useAccount, useAccountKey, useServerUrl, useSignedInApi, useWantlistEnabled } from '../account/AccountProvider';
import { awaitsTrackList } from '../data/albums';
import { releaseGroups } from '../data/artists';
import { peekSavedPage } from '../data/cache';
import { isNotFound, loadFailure } from '../data/errors';
import { useTrackStore } from '../data/library';
import {
  useAlbum, useArtist, useHome, useLibraryItems, useLikedTracks, useMix, usePagePrefetch, usePlaylist, usePresetMix, useSimilarMix,
} from '../data/queries';
import { useAvailability, useAvailabilityNow, useDownloadManager } from '../downloads/DownloadsProvider';
import { albumCollectionId, likedId, playlistCollectionId, type CollectionRow } from '../downloads/model';
import { useLibraryStore } from '../library-store/hooks';
import { useCapabilities } from '../library/capabilities';
import { loadRest, uniqueTracks } from '../library/loadAll';
import { useStreamingCache } from '../streamingCache/context';
import {
  artistPage, downloadsPage, homePage, homeTab, libraryPage, libraryTab, loadingPage, messagePage, offlineMessage,
  pageOffset, pageSize, pendingApprovalMessage, queuePage, routeHeader, signInMessage, songsPage,
  type BrowsePage, type BrowsePresentation, type BrowseRoute, type CarPlayLimits, type DownloadCollection,
} from './templates';

const defaultImagePixels = 96;
const defaultCoverPixels = 300;
const noSubscription = () => () => undefined;
const canOpen = () => true;
const emptyTracks: readonly TrackSummary[] = [];
const emptyDownloads = { count: 0, collections: [] as readonly CollectionRow[] };
const homePrefetchLimit = 6;

function usePresentation(limits: CarPlayLimits, currentTrackId?: string, subscribeAvailability = false) {
  const availabilityNow = useAvailabilityNow();
  const availabilityLive = useAvailability(subscribeAvailability);
  const availability = subscribeAvailability ? availabilityLive : availabilityNow;
  const serverUrl = useServerUrl();
  const manager = useDownloadManager();
  const cache = useStreamingCache();
  const { offline, viewer, canPlay } = availability;
  const { listImagePixels, chipImagePixels, imageRowImagePixels, headerImagePixels } = limits;
  const ui = useMemo<BrowsePresentation>(() => ({
    limits, offline, viewer, canPlay, currentTrackId, canOpen,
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
  }), [cache, canPlay, chipImagePixels, currentTrackId, headerImagePixels, imageRowImagePixels, limits, listImagePixels, manager, offline, serverUrl, viewer]);
  return { availability, ui, manager, cache };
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

function downloadedCollection(row: CollectionRow, count: number): DownloadCollection[] {
  let route: DownloadCollection['route'];
  if (row.kind === 'album' && row.album) route = { type: 'album', id: row.album.id, title: row.title, downloaded: true };
  else if (row.kind === 'playlist' && row.playlist) route = { type: 'playlist', id: row.playlist.id, title: row.title, downloaded: true };
  else if (row.kind === 'liked') route = { type: 'liked', title: row.title, downloaded: true };
  else return [];
  const detail = row.kind === 'album' && row.subtitle ? `${row.subtitle} · ${plural(count, 'song')}` : plural(count, 'song');
  return [{ route, detail, artwork: row.artworks[0] }];
}

function sortByAlbumOrder(tracks: readonly TrackSummary[]): TrackSummary[] {
  return tracks.slice().sort((a, b) => (a.disc ?? 0) - (b.disc ?? 0) || (a.position ?? 0) - (b.position ?? 0));
}

/** The same query keys and availability rules as phone browsing, with downloaded metadata
 * and LibraryStore data available even when the phone hasn't loaded the matching browse page before. */
export function useCarPlayBrowse({
  enabled, limits, route, currentTrackId,
}: { enabled: boolean; limits: CarPlayLimits; route: BrowseRoute | null; currentTrackId?: string }) {
  const { state } = useAccount();
  const account = useAccountKey();
  const api = useSignedInApi();
  const client = useQueryClient();
  const store = useLibraryStore();
  const capabilities = useCapabilities();
  const wantlist = useWantlistEnabled();
  const { ui: base, manager, cache, availability } = usePresentation(limits, currentTrackId, enabled);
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
  const artist = useArtist(route?.type === 'artist' ? route.id : '', { enabled: online && route?.type === 'artist', background: true });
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
      for (const item of section.items) {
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
          if (item.mix.trackCount === 0 || item.mix.presetSlug) continue;
          if (store?.index.loaded && store.index.mix(item.mix.id)) continue;
          kind = 'mix'; id = item.mix.id; key = queryKeys.mix(id);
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
  const local = useMemo(() => {
    const downloadedTracks = observing && manager ? manager.tracks().filter(track => availability.downloaded(track.id)) : [];
    const keptTracks = offline && observing ? uniqueTracks([...downloadedTracks, ...(cache?.tracks() ?? [])]) : emptyTracks;
    const keptAlbumIds = new Set<string>();
    const keptArtistIds = new Set<string>();
    const keptTrackIds = new Set<string>();
    for (const track of keptTracks) {
      keptTrackIds.add(track.id);
      if (track.album?.id) keptAlbumIds.add(track.album.id);
      for (const artist of track.artists) keptArtistIds.add(artist.id);
    }
    const collections = downloads.collections.flatMap(row => {
      const count = row.trackIds.filter(availability.downloaded).length;
      return count ? [{ row, count }] : [];
    });
    const downloadedPlaylistIds = new Set<string>();
    for (const { row } of collections) {
      if (row.playlist?.id) downloadedPlaylistIds.add(row.playlist.id);
    }
    const sortedCollections = collections
      .flatMap(({ row, count }) => downloadedCollection(row, count))
      .sort((a, b) => a.route.title.localeCompare(b.route.title));
    const sortedDownloadedTracks = downloadedTracks.slice().sort((a, b) => a.title.localeCompare(b.title));
    return {
      keptTracks,
      keptAlbumIds,
      keptArtistIds,
      keptTrackIds,
      downloadedTracks,
      sortedDownloadedTracks,
      collections,
      sortedCollections,
      downloadedPlaylistIds,
    };
  }, [availability, cache, downloads, manager, observing, offline]);

  const ui = useMemo<BrowsePresentation>(() => ({
    ...base,
    canOpen: destination => {
      if (!offline || ('downloaded' in destination && destination.downloaded)) return true;
      switch (destination.type) {
        case 'album': return local.keptAlbumIds.has(destination.id);
        case 'artist': return local.keptArtistIds.has(destination.id);
        case 'playlist': {
          if (local.downloadedPlaylistIds.has(destination.id)) return true;
          const stored = store?.index.loaded ? store.index.playlist(destination.id) : undefined;
          const items = stored?.items ?? client.getQueryData<PlaylistDetail>(queryKeys.playlist(destination.id))?.items ?? [];
          return items.some(item => base.canPlay(item.track));
        }
        case 'mix': {
          const stored = store?.index.loaded ? store.index.mix(destination.id) : undefined;
          const tracks = stored?.tracks ?? client.getQueryData<MixDetail>(queryKeys.mix(destination.id))?.tracks ?? [];
          return tracks.some(base.canPlay);
        }
        case 'liked':
        case 'downloaded-songs': return true;
      }
    },
  }), [base, client, local.downloadedPlaylistIds, local.keptAlbumIds, local.keptArtistIds, offline, store]);

  const detailId = route ? routeHeader(route).id : null;
  const [libraryPaging, setLibraryPaging] = useState({ account, offset: 0 });
  const [downloadPaging, setDownloadPaging] = useState({ account, offset: 0 });
  const [detailPaging, setDetailPaging] = useState({ account, id: detailId, offset: 0 });
  const detailOffset = detailPaging.account === account && detailPaging.id === detailId ? detailPaging.offset : 0;
  const onPage = useCallback((offset: number) => setDetailPaging({ account, id: detailId, offset }), [account, detailId]);

  const signedOut = enabled && (state.status === 'signIn' || state.status === 'connect');
  const pendingApproval = enabled && state.status === 'pending';

  const libraryItems = library.items;
  const libraryOffset = libraryPaging.account === account ? libraryPaging.offset : 0;

  const homeTabPage = useMemo(() => {
    if (!observing) return null;
    if (!home.data) return queryMessage(homeTab, offline, home.error, home.refetch);
    const sections = home.data.sections.filter(section =>
      (wantlist || section.id !== 'wantlist')
      && (capabilities.customMixes || (section.id !== 'made-for-you' && section.id !== 'your-mixes')),
    );
    return homePage({ sections }, ui);
  }, [capabilities.customMixes, home.data, home.error, home.refetch, observing, offline, ui, wantlist]);

  const libraryTabPage = useMemo(() => {
    if (!observing) return null;
    if (!library.data) return queryMessage(libraryTab, offline, library.error, library.refetch);
    return libraryPage(libraryItems, ui, {
      offset: libraryOffset,
      hasMore: !offline && library.hasNextPage,
      onPage: async offset => {
        if (offset >= libraryItems.length && !offline && library.hasNextPage) await library.fetchNextPage({ throwOnError: true });
        setLibraryPaging({ account, offset });
      },
    });
  }, [account, library, libraryItems, libraryOffset, observing, offline, ui]);

  const downloadsTabPage = useMemo(() => {
    if (!observing || !local.downloadedTracks.length) return null;
    const allSongs: DownloadCollection = {
      route: { type: 'downloaded-songs', title: 'Songs' },
      detail: plural(local.downloadedTracks.length, 'song'),
    };
    return downloadsPage([allSongs, ...local.sortedCollections], ui, {
      offset: downloadPaging.account === account ? downloadPaging.offset : 0,
      onPage: offset => setDownloadPaging({ account, offset }),
    });
  }, [account, downloadPaging, local.downloadedTracks.length, local.sortedCollections, observing, ui]);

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
    return downloadsTabPage ? list.slice(-tabCount) : list.slice(0, tabCount);
  }, [downloadsTabPage, enabled, homeTabPage, libraryTabPage, limits.maximumTabCount, observing, pendingApproval, signedOut]);

  /** Finds Home's already-loaded tracks for Rediscover / Most played mixes so they open instantly. */
  const homeSectionMix = useCallback((mixId: string): MixDetail | undefined => {
    if (!home.data) return undefined;
    for (const section of home.data.sections) {
      if (section.kind === 'tracks' && section.mix?.id === mixId) {
        return { ...section.mix, tracks: section.tracks };
      }
    }
    return undefined;
  }, [home.data]);

  /**
   * Synchronously builds a populated page from local memory/SQLite/v4 disk cache/downloads when
   * `CarPlayController.open(route)` runs, so cached albums, playlists, mixes, artists, and Liked
   * Songs push populated on frame 0 with zero loading spinner flash.
   */
  const buildInitialPage = useCallback((target: BrowseRoute): BrowsePage => {
    if (!observing) return loadingPage(target);
    const isDownloadedTarget = 'downloaded' in target && target.downloaded === true;
    const kept = (id: string) => manager?.collectionTracks(id) ?? emptyTracks;
    const isDownloaded = (track: TrackSummary) => availability.downloaded(track.id);
    const noopPage = (offset: number) => setDetailPaging({ account, id: routeHeader(target).id, offset });

    switch (target.type) {
      case 'album': {
        const stored = !isDownloadedTarget && store?.index.loaded ? store.index.album(target.id) : undefined;
        const cached = stored ?? (!isDownloadedTarget ? peekSavedPage<AlbumDetail>(client, queryKeys.album(target.id)) : undefined);
        const localAlbum = manager?.collectionRow(albumCollectionId(target.id))?.album;
        const downloadedAlbum = kept(albumCollectionId(target.id));
        const keptTracks = sortByAlbumOrder(downloadedAlbum.length ? downloadedAlbum : local.keptTracks.filter(track => track.album?.id === target.id));
        const albumTracks = cached?.discs.flatMap(disc => disc.tracks);
        const songs = isDownloadedTarget ? keptTracks.filter(isDownloaded) : albumTracks?.length ? albumTracks : keptTracks;
        if (!songs.length) {
          if (online && !isDownloadedTarget) prefetch('album', target.id);
          return loadingPage(target);
        }
        const title = cached?.title ?? localAlbum?.title ?? target.title;
        return songsPage({ ...target, title }, songs, { type: 'album', id: cached?.id ?? target.id, title }, ui,
          { offset: 0, onPage: noopPage }, { subtitle: cached?.artistCredit ?? localAlbum?.artistCredit, artwork: cached?.artwork ?? localAlbum?.artwork ?? songs[0]?.album?.artwork });
      }
      case 'artist': {
        const cached = peekSavedPage<ArtistDetail>(client, queryKeys.artist(target.id));
        const localTracks = local.keptTracks.filter(track => track.artists.some(a => a.id === target.id));
        if (!cached && !localTracks.length) {
          if (online) prefetch('artist', target.id);
          return loadingPage(target);
        }
        const albums = cached ? releaseGroups(cached).flatMap(group => group.albums) : [];
        const top = cached?.topTracks ?? emptyTracks;
        const topTracks = offline ? uniqueTracks([...top.filter(ui.canPlay), ...localTracks, ...top]) : top;
        if (!albums.length && !topTracks.length) {
          if (online) prefetch('artist', target.id);
          return loadingPage(target);
        }
        return artistPage(target, { id: cached?.id ?? target.id, name: cached?.name ?? target.title, albums, topTracks }, ui,
          { offset: 0, onPage: noopPage });
      }
      case 'mix': {
        const stored = store?.index.loaded ? store.index.mix(target.id) : undefined;
        const cached = stored
          ?? (target.presetSlug ? peekSavedPage<MixDetail>(client, queryKeys.presetMix(target.presetSlug)) : undefined)
          ?? (target.seedArtistId ? peekSavedPage<MixDetail>(client, queryKeys.similarMix('artist', target.seedArtistId)) : undefined)
          ?? peekSavedPage<MixDetail>(client, queryKeys.mix(target.id))
          ?? homeSectionMix(target.id);
        if (!cached) {
          if (online) {
            if (target.presetSlug) prefetch('mix', `preset:${target.presetSlug}`);
            else if (!target.seedArtistId) prefetch('mix', target.id);
          }
          return loadingPage(target);
        }
        return songsPage({ ...target, title: cached.name }, cached.tracks, { type: 'mix', id: cached.id, title: cached.name }, ui,
          { offset: 0, onPage: noopPage }, { subtitle: cached.description, artwork: cached.artworks[0] });
      }
      case 'playlist': {
        const stored = !isDownloadedTarget && store?.index.loaded ? store.index.playlist(target.id) : undefined;
        const cached = stored ?? (!isDownloadedTarget ? peekSavedPage<PlaylistDetail>(client, queryKeys.playlist(target.id)) : undefined);
        const localPlaylist = manager?.collectionRow(playlistCollectionId(target.id))?.playlist;
        const localTracks = kept(playlistCollectionId(target.id));
        if (!cached && !localPlaylist && !localTracks.length) {
          if (online && !isDownloadedTarget) prefetch('playlist', target.id);
          return loadingPage(target);
        }
        const songs = isDownloadedTarget ? localTracks.filter(isDownloaded) : cached?.items.map(item => item.track) ?? localTracks;
        const title = cached?.name ?? localPlaylist?.name ?? target.title;
        const meta = cached ?? localPlaylist;
        return songsPage({ ...target, title }, songs, { type: 'playlist', id: meta?.id ?? target.id, title }, ui,
          { offset: 0, onPage: noopPage }, { subtitle: meta?.ownerName, artwork: meta?.artworks[0] });
      }
      case 'liked': {
        const storedLikes = !isDownloadedTarget && store?.serves() ? store.index.likedTracks() : undefined;
        const localTracks = kept(likedId);
        const songs = isDownloadedTarget
          ? localTracks.filter(isDownloaded)
          : storedLikes ?? (localTracks.length ? localTracks : local.keptTracks.filter(track => track.liked));
        if (!songs.length && !storedLikes && !isDownloadedTarget) return loadingPage(target);
        return songsPage(target, songs, { type: 'liked', id: null, title: target.title }, ui, { offset: 0, onPage: noopPage });
      }
      case 'downloaded-songs': {
        return songsPage(target, local.sortedDownloadedTracks, { type: 'other', id: null, title: 'Downloaded Songs' }, ui,
          { offset: 0, onPage: noopPage });
      }
    }
  }, [account, availability, client, homeSectionMix, local.keptTracks, local.sortedDownloadedTracks, manager, observing, offline, online, prefetch, store, ui]);

  const activePage = useMemo((): BrowsePage | null => {
    if (!observing || !route) return null;
    const kept = (id: string) => manager?.collectionTracks(id) ?? emptyTracks;
    const isDownloaded = (track: TrackSummary) => availability.downloaded(track.id);
    const header = routeHeader(route);

    switch (route.type) {
      case 'album': {
        const album = albums.query.isPlaceholderData || downloaded ? undefined : albums.query.data;
        const localAlbum = manager?.collectionRow(albumCollectionId(route.id))?.album;
        const downloadedAlbum = kept(albumCollectionId(route.id));
        const keptTracks = sortByAlbumOrder(downloadedAlbum.length ? downloadedAlbum : local.keptTracks.filter(track => track.album?.id === route.id));
        const albumTracks = album?.discs.flatMap(disc => disc.tracks);
        const songs = downloaded ? keptTracks.filter(isDownloaded)
          : albumTracks?.length ? albumTracks : keptTracks;
        if (!songs.length) {
          if (!album && !localAlbum) return queryMessage(header, offline, albums.query.error, albums.checkAgain);
          if (awaitsTrackList(album)) return messagePage(header, 'Songs are loading…', undefined, async () => { await albums.checkAgain(); });
        }
        const title = album?.title ?? localAlbum?.title ?? route.title;
        return songsPage({ ...route, title }, songs, { type: 'album', id: album?.id ?? route.id, title }, ui,
          { offset: detailOffset, onPage }, { subtitle: album?.artistCredit ?? localAlbum?.artistCredit, artwork: album?.artwork ?? localAlbum?.artwork ?? songs[0]?.album?.artwork });
      }
      case 'artist': {
        const data = artist.isPlaceholderData ? undefined : artist.data;
        const localTracks = local.keptTracks.filter(track => track.artists.some(a => a.id === route.id));
        if (!data && !localTracks.length) return queryMessage(header, offline, artist.error, artist.refetch);
        const artistAlbums = data ? releaseGroups(data).flatMap(group => group.albums) : [];
        const top = data?.topTracks ?? emptyTracks;
        const topTracks = offline ? uniqueTracks([...top.filter(ui.canPlay), ...localTracks, ...top]) : top;
        if (data?.detailPending && !artistAlbums.length && !topTracks.length && online) {
          return messagePage(header, 'Songs are loading…', undefined, async () => { await artist.refetch(); });
        }
        return artistPage(route, { id: data?.id ?? route.id, name: data?.name ?? route.title, albums: artistAlbums, topTracks }, ui,
          { offset: detailOffset, onPage });
      }
      case 'mix': {
        const activeMix = usePresetRoute ? presetMix : useArtistMixRoute ? artistMix : mix;
        const resolved = (!activeMix.isPlaceholderData ? activeMix.data : undefined) ?? homeSectionMix(route.id);
        if (!resolved) return queryMessage(header, offline, activeMix.error, activeMix.refetch);
        const { id, name, tracks, description, artworks } = resolved;
        return songsPage({ ...route, title: name }, tracks, { type: 'mix', id, title: name }, ui,
          { offset: detailOffset, onPage }, { subtitle: description, artwork: artworks[0] });
      }
      case 'playlist': {
        const details = !downloaded && !playlist.isPlaceholderData ? playlist.data : undefined;
        const localPlaylist = manager?.collectionRow(playlistCollectionId(route.id))?.playlist;
        const localTracks = kept(playlistCollectionId(route.id));
        if ((!downloaded && isNotFound(playlist.error)) || (!details && !localPlaylist && !localTracks.length)) {
          return queryMessage(header, offline, playlist.error, playlist.refetch);
        }
        const songs = downloaded ? localTracks.filter(isDownloaded) : details?.items.map(item => item.track) ?? localTracks;
        const title = details?.name ?? localPlaylist?.name ?? route.title;
        const meta = details ?? localPlaylist;
        return songsPage({ ...route, title }, songs, { type: 'playlist', id: meta?.id ?? route.id, title }, ui,
          { offset: detailOffset, onPage }, { subtitle: meta?.ownerName, artwork: meta?.artworks[0] });
      }
      case 'liked': {
        const localTracks = kept(likedId);
        // Prefer `likes.all` when backed by LibraryStore so all liked songs are playable and page cleanly past 300.
        const allLikes = likes.all ?? (likes.data ? likes.items : undefined);
        const songs = downloaded ? localTracks.filter(isDownloaded)
          : allLikes ?? (localTracks.length ? localTracks : local.keptTracks.filter(track => track.liked));
        if (!songs.length && !allLikes && !downloaded) return queryMessage(header, offline, likes.error, likes.refetch);
        const hasMore = !downloaded && !likes.all && online && likes.hasNextPage;
        const cursor = hasMore ? likes.data?.pages.at(-1)?.nextCursor : null;
        const loadTracks = api && cursor
          ? () => loadRest(songs, cursor, (next, limit) => api.userdata.likes('track', { cursor: next, limit }))
          : undefined;
        return songsPage(route, songs, { type: 'liked', id: null, title: route.title }, ui, {
          offset: detailOffset, hasMore,
          onPage: async offset => {
            if (offset >= songs.length && hasMore) await likes.fetchNextPage({ throwOnError: true });
            onPage(offset);
          },
        }, { loadTracks });
      }
      case 'downloaded-songs': {
        return songsPage(route, local.sortedDownloadedTracks, { type: 'other', id: null, title: 'Downloaded Songs' }, ui,
          { offset: detailOffset, onPage });
      }
    }
  }, [
    albums, api, artist, artistMix, availability, detailOffset, downloaded, homeSectionMix, likes,
    local.keptTracks, local.sortedDownloadedTracks, manager, mix, observing, offline, onPage, online,
    playlist, presetMix, route, ui, useArtistMixRoute, usePresetRoute,
  ]);

  return { tabs: visibleTabs, page: activePage, signedOut, pendingApproval, buildInitialPage };
}

export function useCarPlayQueue({
  enabled, limits, current, entries, offset, onPage,
}: {
  enabled: boolean;
  limits: CarPlayLimits;
  current: QueueEntry | null;
  entries: readonly QueueEntry[];
  offset: number;
  onPage: (offset: number) => void;
}): BrowsePage | null {
  const store = useTrackStore();
  const { ui, manager, cache } = usePresentation(limits, current?.trackId, enabled);
  const snapshot = useMemo(() => {
    const size = pageSize(limits, current ? 1 : 0);
    const upcoming = entries.filter(entry => entry.id !== current?.id);
    const from = pageOffset(offset, upcoming.length, size);
    // Include navigation row slack when a short queue is displayed on one page.
    const visible = [...(current ? [current] : []), ...upcoming.slice(from, from + size + 2)];
    let previous = new Map<string, TrackSummary>();
    return () => {
      if (!enabled) return previous;
      const next = new Map<string, TrackSummary>();
      for (const { id, trackId, albumId } of visible) {
        const track = ui.offline
          ? store.peek(trackId, albumId) ?? manager?.savedTrack(trackId) ?? cache?.savedTrack(trackId)
          : store.get(trackId, albumId);
        if (track) next.set(id, track);
      }
      if (next.size !== previous.size || [...next].some(([id, track]) => previous.get(id) !== track)) previous = next;
      return previous;
    };
  }, [cache, current, enabled, entries, limits, manager, offset, store, ui.offline]);
  const tracks = useSyncExternalStore(enabled ? store.subscribe : noSubscription, snapshot);
  return useMemo(
    () => (enabled ? queuePage({ entries, current, tracks, presentation: ui, offset, onPage }) : null),
    [current, enabled, entries, offset, onPage, tracks, ui],
  );
}
