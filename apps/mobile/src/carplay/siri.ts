import { mergeSearch, searchPollMs, playlistScore, type ApiClient, type SearchItem, type Viewer } from '@squirmy/client-core';
import type { AlbumDetail, ArtistDetail, PlaylistDetail, PlaylistSummary, SearchKind, TrackSummary } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import type { QueryClient } from '@tanstack/react-query';
import type { Api } from '../account/AccountProvider';
import type { DownloadManager } from '../downloads/manager';
import { albumCollectionId, likedId, playlistCollectionId } from '../downloads/model';
import type { LibraryStore } from '../library-store/store';
import type { PlayOptions, PlaybackActions } from '../playback';
import type { MediaIntent } from './bridge';

export type MediaContext = {
  api: Api;
  viewer: Viewer | null;
  offline: boolean;
  actions: Pick<PlaybackActions, 'playHere' | 'resumeHere'>;
  canPlay: (track: TrackSummary) => boolean;
  signal: AbortSignal;
  isCurrent: () => boolean;
  prime?: (tracks: readonly TrackSummary[]) => void;
  queryClient?: QueryClient;
  libraryStore?: LibraryStore | null;
  downloads?: DownloadManager | null;
};

function isLikedSongsQuery(query: string): boolean {
  const normalized = query.trim().toLowerCase();
  return normalized === 'liked songs' || normalized === 'my liked songs' || normalized === 'favorites' || normalized === 'favourites';
}

function findLocalPlaylist(context: MediaContext, query: string): PlaylistSummary | undefined {
  const summaries: PlaylistSummary[] = [];
  if (context.libraryStore?.index.loaded) {
    summaries.push(...(context.libraryStore.index.playlistSummaries() ?? []));
  }
  if (!summaries.length && context.downloads) {
    for (const row of context.downloads.summary().collections) {
      if (row.kind === 'playlist' && row.playlist) summaries.push(row.playlist);
    }
  }
  let best: PlaylistSummary | undefined;
  let bestScore = 0;
  for (const playlist of summaries) {
    const score = playlistScore(query, playlist.name);
    if (score <= bestScore) continue;
    best = playlist;
    bestScore = score;
  }
  return best;
}

async function findPlaylist(api: ApiClient, query: string, signal: AbortSignal, context?: MediaContext): Promise<PlaylistSummary | undefined> {
  const local = context ? findLocalPlaylist(context, query) : undefined;
  if (local && (context?.offline || local.name.localeCompare(query, undefined, { sensitivity: 'base' }) === 0)) return local;
  if (context?.offline) return local;
  let cursor: string | undefined;
  let best: PlaylistSummary | undefined = local;
  let bestScore = local ? playlistScore(query, local.name) : 0;
  while (!signal.aborted) {
    const page = await api.userdata.playlists({ cursor, limit: 100 });
    for (const playlist of page.items) {
      const score = playlistScore(query, playlist.name);
      if (score <= bestScore) continue;
      best = playlist;
      bestScore = score;
    }
    if (best?.name.localeCompare(query, undefined, { sensitivity: 'base' }) === 0) return best;
    if (!page.nextCursor || cursor === page.nextCursor) return best;
    cursor = page.nextCursor;
  }
  return best;
}

function findOfflineMedia(query: string, mediaType: string | undefined, context: MediaContext): SearchItem | undefined {
  const lowered = query.toLowerCase();
  if (mediaType === 'playlist' || !mediaType) {
    const playlist = findLocalPlaylist(context, query);
    if (playlist) return { type: 'playlist', playlist };
  }
  const tracks = context.downloads?.tracks().filter(context.canPlay) ?? [];
  if (mediaType === 'album' || !mediaType) {
    const match = tracks.find(track => track.album && track.album.title.toLowerCase().includes(lowered));
    if (match?.album) {
      const stored = context.libraryStore?.index.loaded ? context.libraryStore.index.album(match.album.id) : undefined;
      if (stored) return { type: 'album', album: stored };
      const downloadedRow = context.downloads?.collectionRow(albumCollectionId(match.album.id))?.album;
      if (downloadedRow) return { type: 'album', album: downloadedRow };
    }
  }
  if (mediaType === 'track' || !mediaType) {
    const track = tracks.find(song =>
      song.title.toLowerCase().includes(lowered)
      || `${song.title} ${song.artistCredit}`.toLowerCase().includes(lowered));
    if (track) return { type: 'track', track };
  }
  if (mediaType === 'artist' || !mediaType) {
    const match = tracks.find(track => track.artists.some(artist => artist.name.toLowerCase().includes(lowered)));
    const artist = match?.artists.find(item => item.name.toLowerCase().includes(lowered));
    if (artist) {
      return { type: 'artist', artist: { id: artist.id, mbid: null, name: artist.name, image: null, inLibrary: true, blocked: false } };
    }
  }
  return undefined;
}

function mediaQuery(intent: MediaIntent) {
  return intent.query?.trim().slice(0, 200);
}

async function findMedia(intent: MediaIntent, context: MediaContext): Promise<SearchItem | undefined> {
  const { api, offline, canPlay, viewer, signal, isCurrent } = context;
  const valid = () => !signal.aborted && isCurrent();
  const query = mediaQuery(intent);
  if (!query || !valid()) return;
  if (offline) return findOfflineMedia(query, intent.mediaType, context);

  let result: SearchItem | undefined;
  if (intent.mediaType === 'playlist') {
    const playlist = await findPlaylist(api, query, signal, context);
    if (playlist) result = { type: 'playlist', playlist };
  } else {
    const type: SearchKind | undefined = intent.mediaType === 'track' || intent.mediaType === 'artist' || intent.mediaType === 'album'
      ? intent.mediaType : undefined;
    const params = { q: query, type, limit: 12, ...api.external ? { scope: 'server' as const } : {} };
    const usable = (item: SearchItem | null) => item && (!type || item.type === type)
      && (item.type !== 'track' || canPlay(item.track));
    let answer = await api.search.find(params, { signal }).catch(() => undefined);
    while (answer && valid()) {
      const merged = mergeSearch(answer.library, answer.catalog, viewer, { query });
      result = usable(merged.top) ? merged.top! : merged.items.find(usable);
      if (result || answer.catalogStatus !== 'pending' || Date.now() + searchPollMs >= intent.expiresAt) break;
      await new Promise(resolve => setTimeout(resolve, searchPollMs));
      if (!valid()) break;
      answer = await api.search.find(params, { signal }).catch(() => undefined);
    }
  }
  return valid() ? result : undefined;
}

/** Resolve Siri's requested item without starting playback during the resolution phase. */
export async function resolveMedia(intent: MediaIntent, context: MediaContext) {
  const query = mediaQuery(intent);
  if (query && isLikedSongsQuery(query)) {
    return { id: likedId, type: 'playlist', title: 'Liked Songs' };
  }
  const found = await findMedia(intent, context);
  switch (found?.type) {
    case 'track': return { id: found.track.id, type: 'track', title: found.track.title };
    case 'album': return { id: found.album.id, type: 'album', title: found.album.title };
    case 'playlist': return { id: found.playlist.id, type: 'playlist', title: found.playlist.name };
    case 'artist': return { id: found.artist.id, type: 'artist', title: found.artist.name };
  }
}

/** Play the item Siri resolved, or look it up when Siri supplies only a request. */
export async function playMedia(intent: MediaIntent, context: MediaContext): Promise<boolean> {
  const { api, actions, offline, canPlay, isCurrent, libraryStore, downloads, queryClient } = context;
  const valid = () => !context.signal.aborted && isCurrent();
  const query = mediaQuery(intent);
  if (!query && !intent.mediaId) return Boolean(intent.resume && valid() && actions.resumeHere());
  if (!valid()) return false;
  const start = (tracks: readonly TrackSummary[], options: PlayOptions) => {
    if (!valid()) return false;
    context.prime?.(tracks);
    return actions.playHere(tracks, { ...options, shuffle: intent.shuffle ?? false });
  };

  if (intent.mediaId === likedId || (!intent.mediaId && query && isLikedSongsQuery(query))) {
    const stored = libraryStore?.serves() ? libraryStore.index.likedTracks() : undefined;
    const downloadedLikes = downloads?.collectionTracks(likedId).filter(canPlay);
    if (stored?.length) return start(stored, { context: { type: 'liked', id: null, title: 'Liked Songs' } });
    if (offline) return Boolean(downloadedLikes?.length && start(downloadedLikes, { context: { type: 'liked', id: null, title: 'Liked Songs' } }));
    const first = await api.userdata.likes('track', { limit: 200 });
    return start(first.items, { context: { type: 'liked', id: null, title: 'Liked Songs' } });
  }

  const found = intent.mediaId ? undefined : await findMedia(intent, context);
  const type = intent.mediaId ? intent.mediaType : found?.type;
  if (!valid()) return false;

  switch (type) {
    case 'track': {
      const localTrack = intent.mediaId ? (downloads?.savedTrack(intent.mediaId) ?? (libraryStore?.index.loaded ? libraryStore.index.recording(intent.mediaId) : undefined)) : undefined;
      const track = intent.mediaId
        ? (offline ? localTrack : localTrack ?? await api.catalog.track(intent.mediaId))
        : found?.type === 'track' ? found.track : undefined;
      return Boolean(track && canPlay(track) && start([track], { start: 0, context: { type: 'search', id: null, title: query ?? track.title } }));
    }
    case 'album': {
      const id = intent.mediaId ?? (found?.type === 'album' ? found.album.id : undefined);
      if (!id) return false;
      const stored = libraryStore?.index.loaded ? libraryStore.index.album(id) : undefined;
      const cached = stored ?? queryClient?.getQueryData<AlbumDetail>(queryKeys.album(id));
      if (cached) {
        return start(cached.discs.flatMap(disc => disc.tracks), { context: { type: 'album', id: cached.id, title: cached.title } });
      }
      if (offline) {
        const tracks = downloads?.collectionTracks(albumCollectionId(id)).filter(canPlay) ?? [];
        const title = downloads?.collectionRow(albumCollectionId(id))?.title ?? query ?? 'Album';
        return Boolean(tracks.length && start(tracks, { context: { type: 'album', id, title } }));
      }
      const album = await api.catalog.album(id);
      return start(album.discs.flatMap(disc => disc.tracks), { context: { type: 'album', id: album.id, title: album.title } });
    }
    case 'playlist': {
      const id = intent.mediaId ?? (found?.type === 'playlist' ? found.playlist.id : undefined);
      if (!id) return false;
      const stored = libraryStore?.index.loaded ? libraryStore.index.playlist(id) : undefined;
      const cached = stored ?? queryClient?.getQueryData<PlaylistDetail>(queryKeys.playlist(id));
      if (cached) {
        return start(cached.items.map(item => item.track), { context: { type: 'playlist', id: cached.id, title: cached.name } });
      }
      if (offline) {
        const tracks = downloads?.collectionTracks(playlistCollectionId(id)).filter(canPlay) ?? [];
        const title = downloads?.collectionRow(playlistCollectionId(id))?.title ?? query ?? 'Playlist';
        return Boolean(tracks.length && start(tracks, { context: { type: 'playlist', id, title } }));
      }
      const playlist = await api.userdata.playlist(id);
      return start(playlist.items.map(item => item.track), { context: { type: 'playlist', id: playlist.id, title: playlist.name } });
    }
    case 'artist': {
      const id = intent.mediaId ?? (found?.type === 'artist' ? found.artist.id : undefined);
      if (!id) return false;
      const cached = queryClient?.getQueryData<ArtistDetail>(queryKeys.artist(id));
      if (cached?.topTracks.length) {
        return start(cached.topTracks, { context: { type: 'artist', id: cached.id, title: cached.name } });
      }
      if (offline) {
        const tracks = downloads?.tracks().filter(track => canPlay(track) && track.artists.some(artist => artist.id === id)) ?? [];
        const title = tracks[0]?.artists.find(artist => artist.id === id)?.name ?? query ?? 'Artist';
        return Boolean(tracks.length && start(tracks, { context: { type: 'artist', id, title } }));
      }
      const artist = await api.catalog.artist(id);
      return start(artist.topTracks, { context: { type: 'artist', id: artist.id, title: artist.name } });
    }
    default: return false;
  }
}
