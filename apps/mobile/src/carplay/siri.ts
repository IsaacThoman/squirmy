import {
  albumPresentation, isArtistBlocked, mergeSearch, playlistScore, searchKey, searchPollMs, type SearchItem, type Viewer,
} from '@squirmy/client-core';
import type {
  AlbumDetail, ArtistDetail, MixDetail, Page, PlaylistDetail, PlaylistSummary, SearchKind, TrackSummary,
} from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type { Api } from '../account/AccountProvider';
import type { DownloadManager } from '../downloads/manager';
import { albumCollectionId, likedId, playlistCollectionId } from '../downloads/model';
import type { LibraryStore } from '../library-store/store';
import { maxPlayed, uniqueTracks } from '../library/loadAll';
import { localMatch } from '../library/localSearch';
import type { PlayOptions, PlaybackActions } from '../playback';
import type { StreamingCache } from '../streamingCache/manager';
import type { MediaIntent, MediaMatch } from './bridge';

export type MediaContext = {
  api: Api;
  viewer: Viewer | null;
  offline: boolean;
  /** While the socket is connecting, try files first without counting streamable songs as local. */
  preferLocal?: boolean;
  waitForConnection?: () => Promise<boolean>;
  actions: Pick<PlaybackActions, 'playHere' | 'resumeHere' | 'enqueue' | 'setRepeat'>;
  canPlay: (track: TrackSummary) => boolean;
  signal: AbortSignal;
  isCurrent: () => boolean;
  prime?: (tracks: readonly TrackSummary[]) => void;
  queryClient?: QueryClient;
  libraryStore?: LibraryStore | null;
  downloads?: DownloadManager | null;
  cache?: StreamingCache | null;
};

const valid = (context: MediaContext) => !context.signal.aborted && context.isCurrent();
const mediaQuery = (intent: MediaIntent) => intent.query?.trim().slice(0, 200);
const liked = { id: likedId, type: 'playlist', title: 'Liked Songs' };

function wantsLikes(intent: MediaIntent): boolean {
  if (intent.mediaId) return intent.mediaId === likedId;
  return (!intent.mediaType || intent.mediaType === 'playlist')
    && ['liked songs', 'my liked songs', 'favorites', 'favourites'].includes(searchKey(mediaQuery(intent) ?? ''));
}

function localPlaylists({ libraryStore, downloads }: MediaContext): PlaylistSummary[] {
  const stored = libraryStore?.index.loaded ? libraryStore.index.playlistSummaries() : undefined;
  const summaries = new Map((stored ?? []).map(item => [item.id, item]));
  for (const row of downloads?.summary().collections ?? []) {
    if (row.playlist && !summaries.has(row.playlist.id)) summaries.set(row.playlist.id, row.playlist);
  }
  return [...summaries.values()];
}

async function findPlaylist(query: string, context: MediaContext): Promise<PlaylistSummary | undefined> {
  let best: PlaylistSummary | undefined;
  let bestScore = 0;
  const consider = (playlist: PlaylistSummary) => {
    const score = playlistScore(query, playlist.name);
    if (score > bestScore) {
      best = playlist;
      bestScore = score;
    }
  };
  localPlaylists(context).forEach(consider);
  const seen = new Set<string>();
  let cursor: string | undefined;
  while (valid(context) && (!best || searchKey(best.name) !== searchKey(query))) {
    const page = await context.api.userdata.playlists({ cursor, limit: 100 }, { signal: context.signal });
    page.items.forEach(consider);
    if (!page.nextCursor || seen.has(page.nextCursor)) break;
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  return best;
}

function currentTracks(tracks: readonly TrackSummary[], context: MediaContext): TrackSummary[] {
  const index = context.libraryStore?.index;
  return tracks.map(track => index?.loaded ? index.currentTrack(track) : track).filter(context.canPlay);
}

function keptTracks(context: MediaContext) {
  const { cache, downloads, libraryStore } = context;
  const streams = cache?.tracks() ?? [];
  // A stream may have been saved before the player knew the recording's name.
  if (cache && libraryStore?.index.loaded && cache.summary().count > streams.length) {
    for (const track of libraryStore.index.tracks.values()) {
      if (cache.has(track.id)) streams.push(track);
    }
  }
  return uniqueTracks(currentTracks([...(downloads?.tracks() ?? []), ...streams], context));
}

function localPlaylist(id: string, context: MediaContext) {
  const { libraryStore, queryClient, downloads } = context;
  const stored = libraryStore?.index.loaded ? libraryStore.index.playlist(id) : undefined;
  const page = stored ?? queryClient?.getQueryData<PlaylistDetail>(queryKeys.playlist(id));
  const key = playlistCollectionId(id);
  const tracks = page?.items.map(item => item.track) ?? (context.offline ? downloads?.collectionTracks(key) : undefined);
  return { title: page?.name ?? downloads?.collectionRow(key)?.title, tracks };
}

function localMix(id: string, { libraryStore, queryClient }: MediaContext) {
  const stored = libraryStore?.index.loaded ? libraryStore.index.mix(id) : undefined;
  const key = id.startsWith('preset:') ? queryKeys.presetMix(id.slice(7))
    : id.startsWith('artist:') ? queryKeys.similarMix('artist', id.slice(7)) : queryKeys.mix(id);
  return stored ?? queryClient?.getQueryData<MixDetail>(key);
}

type Found = MediaMatch & { song?: TrackSummary };

/** Rank names with the phone's offline search rules, considering only music that can start here. */
function findOfflineMedia(query: string, type: string | undefined, context: MediaContext): Found | undefined {
  let best: Found | undefined;
  let bestScore = 0;
  const consider = (item: Found, artists: string[] | null = null, available?: () => boolean) => {
    const score = localMatch(query, item.title, artists);
    if (score <= bestScore || (available && !available())) return;
    best = item;
    bestScore = score;
  };
  const index = context.libraryStore?.index;
  if (type === 'playlist' || !type) {
    for (const list of localPlaylists(context)) {
      consider({ id: list.id, type: 'playlist', title: list.name }, null,
        () => currentTracks(localPlaylist(list.id, context).tracks ?? [], context).length > 0);
    }
  }
  if (type === 'mix' || !type) {
    for (const mix of index?.mixSummaries() ?? []) {
      consider({ id: mix.id, type: 'mix', title: mix.name }, null,
        () => currentTracks(localMix(mix.id, context)?.tracks ?? [], context).length > 0);
    }
  }
  if (type === 'mix' || type === 'playlist') return best;
  for (const song of keptTracks(context)) {
    const names = [song.artistCredit, ...song.artists.map(artist => artist.name)];
    if (type === 'artist' || !type) {
      for (const artist of song.artists) {
        if (!isArtistBlocked(artist.id, context.viewer)) consider({ id: artist.id, type: 'artist', title: artist.name });
      }
    }
    if (song.album && (type === 'album' || !type)) {
      consider({ id: song.album.id, type: 'album', title: song.album.title }, names);
    }
    if (type === 'track' || !type) consider({ id: song.id, type: 'track', title: song.title, song }, names);
  }
  return best;
}

function match(item: SearchItem): Found {
  switch (item.type) {
    case 'track': return { id: item.track.id, type: 'track', title: item.track.title, song: item.track };
    case 'album': return { id: item.album.id, type: 'album', title: item.album.title };
    case 'playlist': return { id: item.playlist.id, type: 'playlist', title: item.playlist.name };
    case 'artist': return { id: item.artist.id, type: 'artist', title: item.artist.name };
    case 'mix': {
      // Lazy search results have a synthetic id until the preset or artist mix is first opened.
      const { mix } = item;
      const id = mix.trackCount ? mix.id : mix.presetSlug ? `preset:${mix.presetSlug}`
        : mix.seed?.type === 'artist' ? `artist:${mix.seed.id}` : mix.id;
      return { id, type: 'mix', title: mix.name };
    }
  }
}

async function findMedia(intent: MediaIntent, context: MediaContext): Promise<Found | undefined> {
  const { api, offline, canPlay, viewer, signal } = context;
  if (!valid(context)) return;
  if (wantsLikes(intent)) return liked;
  const query = mediaQuery(intent);
  if (!query) return;
  if (offline) return findOfflineMedia(query, intent.mediaType, context);
  if (intent.mediaType === 'playlist') {
    const playlist = await findPlaylist(query, context);
    return playlist && valid(context) ? match({ type: 'playlist', playlist }) : undefined;
  }
  const type: SearchKind | 'mix' | undefined = intent.mediaType === 'track' || intent.mediaType === 'artist'
    || intent.mediaType === 'album' || intent.mediaType === 'mix' ? intent.mediaType : undefined;
  const params = { q: query, type, limit: 12, ...intent.libraryOnly ? { catalog: false }
    : api.external || !type ? { scope: 'server' as const } : {} };
  const usable = (item: SearchItem) => {
    if (type && item.type !== type) return false;
    switch (item.type) {
      case 'album': return albumPresentation(item.album, viewer) === 'normal';
      case 'artist': return !item.artist.blocked && !isArtistBlocked(item.artist.id, viewer);
      case 'track': return canPlay(item.track);
      case 'mix': return item.mix.trackCount > 0 || Boolean(item.mix.presetSlug
        || (item.mix.seed?.type === 'artist' && !isArtistBlocked(item.mix.seed.id, viewer)));
      case 'playlist': return item.playlist.trackCount > 0;
    }
  };
  while (valid(context)) {
    const answer = await api.search.find(params, { signal }).catch(() => undefined);
    if (!answer || !valid(context)) return;
    const merged = mergeSearch(answer.library, answer.catalog, viewer, { query });
    const result = merged.top && usable(merged.top) ? merged.top : merged.items.find(usable);
    if (result) return match(result);
    if (answer.catalogStatus !== 'pending' || Date.now() + searchPollMs >= intent.expiresAt) return;
    await new Promise(resolve => setTimeout(resolve, searchPollMs));
  }
}

function filesOnly(context: MediaContext): MediaContext {
  return {
    ...context, offline: true,
    canPlay: song => Boolean(context.downloads?.isDownloaded(song.id) || context.cache?.has(song.id)) && context.canPlay(song),
  };
}

/** Resolve without starting playback. Don't send internal track metadata over the native bridge. */
export async function resolveMedia(intent: MediaIntent, context: MediaContext): Promise<MediaMatch | undefined> {
  const local = context.preferLocal ? await findMedia(intent, filesOnly(context)) : undefined;
  const found = local ?? await findMedia(intent, context);
  if (found && valid(context)) return { id: found.id, type: found.type, title: found.title };
}

async function likedTracks(intent: MediaIntent, context: MediaContext): Promise<readonly TrackSummary[]> {
  const { libraryStore, downloads, queryClient, api, signal } = context;
  const stored = libraryStore?.serves() ? libraryStore.index.likedTracks() : undefined;
  if (stored) return stored;
  if (context.offline) {
    const pages = queryClient?.getQueryData<InfiniteData<Page<TrackSummary>>>([...queryKeys.likes(), 'track'])?.pages;
    return uniqueTracks([...(pages?.flatMap(page => page.items) ?? []), ...(downloads?.collectionTracks(likedId) ?? []),
      ...keptTracks(context).filter(track => track.liked)]);
  }
  const tracks: TrackSummary[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  // Reserve time to activate audio even if a later page stalls. Use one signal for the
  // whole list so Subsonic can serve every page from a single getStarred2 response.
  const pages = new AbortController();
  const stop = () => pages.abort();
  const timer = setTimeout(stop, Math.max(0, Math.min(4000, intent.expiresAt - Date.now() - 1500)));
  signal.addEventListener('abort', stop);
  try {
    do {
      const page = await api.userdata.likes('track', { limit: 200, cursor }, { signal: pages.signal });
      tracks.push(...page.items);
      if (!page.nextCursor || seen.has(page.nextCursor)) break;
      cursor = page.nextCursor;
      seen.add(cursor);
    } while (valid(context) && !pages.signal.aborted && tracks.length < maxPlayed);
  } catch (error) {
    if (!pages.signal.aborted || !tracks.length || !valid(context)) throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
  return uniqueTracks(tracks).slice(0, maxPlayed);
}

type Selection = { tracks: readonly TrackSummary[]; options: PlayOptions };

async function selection(intent: MediaIntent, context: MediaContext): Promise<Selection | undefined> {
  const { api, offline, libraryStore, downloads, cache, queryClient, signal, viewer } = context;
  const index = libraryStore?.index.loaded ? libraryStore.index : undefined;
  const found = intent.mediaId ? undefined : await findMedia(intent, context);
  const id = intent.mediaId ?? found?.id;
  const type = intent.mediaId ? intent.mediaType : found?.type;
  if (!id || !valid(context)) return;
  const select = (tracks: readonly TrackSummary[], options: PlayOptions) => {
    const songs = offline ? currentTracks(tracks, context) : tracks;
    return songs.some(context.canPlay) ? { tracks: songs, options } : undefined;
  };
  if (id === likedId) {
    return select(await likedTracks(intent, context), { context: { type: 'liked', id: null, title: liked.title } });
  }
  switch (type) {
    case 'track': {
      const local = index?.recording(id) ?? downloads?.savedTrack(id) ?? cache?.savedTrack(id);
      const track = found?.song ?? local ?? (offline ? undefined : await api.catalog.track(id, {}, { signal }));
      if (track) return select([track], { start: 0, context: { type: 'search', id: null, title: mediaQuery(intent) ?? track.title } });
      return;
    }
    case 'album': {
      const cached = index?.album(id) ?? queryClient?.getQueryData<AlbumDetail>(queryKeys.album(id));
      const album = cached ?? (offline ? undefined : await api.catalog.album(id, {}, { signal }));
      const tracks = album?.discs.flatMap(disc => disc.tracks) ?? [];
      if (offline && !currentTracks(tracks, context).length) {
        const local = keptTracks(context).filter(track => track.album?.id === id);
        const songs = uniqueTracks([...(downloads?.collectionTracks(albumCollectionId(id)) ?? []), ...local]);
        songs.sort((a, b) => (a.disc ?? Infinity) - (b.disc ?? Infinity) || (a.position ?? Infinity) - (b.position ?? Infinity));
        const title = album?.title ?? songs[0]?.album?.title ?? found?.title ?? intent.query ?? 'Album';
        return select(songs, { context: { type, id, title } });
      }
      if (album) return select(tracks, { context: { type, id: album.id, title: album.title } });
      return;
    }
    case 'playlist': {
      const local = localPlaylist(id, context);
      if (local.tracks) return select(local.tracks, { context: { type, id, title: local.title ?? found?.title ?? intent.query ?? 'Playlist' } });
      if (offline) return;
      const playlist = await api.userdata.playlist(id, { signal });
      return select(playlist.items.map(item => item.track), { context: { type, id: playlist.id, title: playlist.name } });
    }
    case 'artist': {
      if (isArtistBlocked(id, viewer)) return;
      const cached = queryClient?.getQueryData<ArtistDetail>(queryKeys.artist(id));
      const artist = cached?.topTracks.length || offline ? cached : await api.catalog.artist(id, {}, { signal });
      if (artist?.blocked) return;
      const top = artist?.topTracks ?? [];
      const songs = offline && !currentTracks(top, context).length
        ? keptTracks(context).filter(track => track.artists.some(credit => credit.id === id)) : top;
      const title = artist?.name ?? songs[0]?.artists.find(credit => credit.id === id)?.name ?? found?.title ?? intent.query ?? 'Artist';
      return select(songs, { context: { type, id: artist?.id ?? id, title } });
    }
    case 'mix': {
      let mix = localMix(id, context);
      if (!mix && !offline) {
        mix = await (id.startsWith('preset:') ? api.radio.presetMix(id.slice(7), { signal })
          : id.startsWith('artist:') ? api.radio.artistMix(id.slice(7), { signal }) : api.radio.mix(id, { signal }));
      }
      if (mix) return select(mix.tracks, { context: { type, id: mix.id, title: mix.name } });
      return;
    }
  }
}

/** A queue request must never start playback or replace the current context. */
export async function playMedia(intent: MediaIntent, context: MediaContext): Promise<boolean> {
  const { actions } = context;
  if (!valid(context)) return false;
  if (!mediaQuery(intent) && !intent.mediaId) {
    if (intent.placement || !intent.resume || !actions.resumeHere()) return false;
  } else {
    const local = context.preferLocal ? await selection(intent, filesOnly(context)) : undefined;
    if (!valid(context)) return false;
    const selected = local ?? await selection(intent, context);
    if (!selected || !valid(context)) return false;
    if (!local && context.waitForConnection && !await context.waitForConnection()) return false;
    if (!valid(context) || !selected.tracks.some(context.canPlay)) return false;
    const { tracks, options } = selected;
    context.prime?.(tracks);
    if (intent.placement) return Boolean(actions.enqueue(tracks, intent.placement));
    if (!actions.playHere(tracks, { ...options, shuffle: intent.shuffle })) return false;
  }
  if (intent.repeatMode) actions.setRepeat(intent.repeatMode);
  return true;
}
