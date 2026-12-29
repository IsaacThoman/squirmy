import type { AlbumDetail, HomeResponse, MixDetail, Page, PlaylistDetail, TrackSummary } from '@squirmy/contracts';
import { queryKeys } from '@squirmy/contracts/runtime';
import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type { IntentItem } from '../../modules/app-intents';
import type { DownloadManager } from '../downloads/manager';
import type { LibraryStore } from '../library-store/store';
import { uniqueTracks } from '../library/loadAll';
import { localMatch } from '../library/localSearch';
import type { StreamingCache } from '../streamingCache/manager';

/** Resolve App Entity ids against this account's files, in collection order when known. */
export function offlineMusic(
  client: QueryClient,
  library: Pick<LibraryStore, 'index'> | null,
  downloads: Pick<DownloadManager, 'tracks' | 'collectionTracks' | 'summary' | 'isDownloaded'> | null,
  cache: Pick<StreamingCache, 'tracks' | 'has' | 'summary'> | null,
  canPlay: (track: TrackSummary) => boolean,
) {
  const index = library?.index.loaded ? library.index : undefined;
  const playable = (tracks: readonly TrackSummary[]) => tracks
    .map(track => index?.currentTrack(track) ?? track)
    .filter(track => (downloads?.isDownloaded(track.id) || cache?.has(track.id)) && canPlay(track));
  let cachedStreams: TrackSummary[] | undefined;
  const keptStreams = () => (cachedStreams ??= cache?.tracks() ?? []);
  let cachedFiles: TrackSummary[] | undefined;
  const files = (): TrackSummary[] => {
    if (cachedFiles) return cachedFiles;
    const streams = keptStreams();
    const recovered: TrackSummary[] = [];
    // A stream may have been saved before the player knew the recording's name.
    if (cache && index && cache.summary().count > streams.length) {
      for (const track of index.tracks.values()) {
        if (cache.has(track.id)) recovered.push(track);
      }
    }
    cachedFiles = uniqueTracks(playable([...(downloads?.tracks() ?? []), ...streams, ...recovered]));
    return cachedFiles;
  };
  // A preset or similar mix is cached by its seed. Shortcuts only keep the resulting id.
  const mixes = client.getQueriesData<MixDetail>({ queryKey: queryKeys.home() })
    .flatMap(([, mix]) => mix?.id && Array.isArray(mix.tracks) ? [mix] : []);
  for (const section of client.getQueryData<HomeResponse>(queryKeys.home())?.sections ?? []) {
    if (section.kind === 'tracks' && section.mix) mixes.push({ ...section.mix, tracks: section.tracks });
  }

  function tracks(item: Pick<IntentItem, 'kind' | 'id'>): TrackSummary[] {
    const id = item.id.slice(item.id.indexOf(':') + 1);
    switch (item.kind) {
      case 'track': {
        const direct = playable([...(downloads?.tracks() ?? []), ...keptStreams()].filter(song => song.id === id));
        if (direct.length) return uniqueTracks(direct);
        const stored = index?.recording(id);
        return stored ? playable([stored]) : [];
      }
      case 'artist': return files().filter(song => song.artists.some(artist => artist.id === id));
      case 'album': {
        const album = index?.album(id) ?? client.getQueryData<AlbumDetail>(queryKeys.album(id));
        const songs = playable(album?.discs.flatMap(disc => disc.tracks) ?? downloads?.collectionTracks(item.id) ?? []);
        if (songs.length) return songs;
        return files().filter(song => song.album?.id === id).sort((a, b) =>
          (a.disc ?? 1) - (b.disc ?? 1) || (a.position ?? Infinity) - (b.position ?? Infinity));
      }
      case 'playlist': {
        const playlist = index?.playlist(id) ?? client.getQueryData<PlaylistDetail>(queryKeys.playlist(id));
        return playable(playlist?.items.map(entry => entry.track) ?? downloads?.collectionTracks(item.id) ?? []);
      }
      case 'mix': {
        const mix = index?.mix(id) ?? mixes.find(candidate => candidate.id === id);
        return playable(mix?.tracks ?? []);
      }
      case 'liked': {
        const liked = index?.likedTracks();
        if (liked) return playable(liked);
        const cached = client.getQueryData<InfiniteData<Page<TrackSummary>>>([...queryKeys.likes(), 'track']);
        const listed = cached?.pages.flatMap(page => page.items) ?? [];
        return uniqueTracks([...playable(listed), ...playable(downloads?.collectionTracks('liked') ?? []), ...files().filter(song => song.liked)]);
      }
    }
  }

  // Siri may first ask for matches by name or for a saved shortcut's forgotten entity.
  function items() {
    const found = new Map<string, IntentItem>();
    const add = (kind: IntentItem['kind'], key: string, title: string, subtitle?: string) => {
      const id = kind === 'liked' ? kind : `${kind}:${key}`;
      if (!found.has(id)) found.set(id, { id, kind, title, subtitle });
    };
    for (const song of files()) {
      add('track', song.id, song.title, song.artistCredit);
      if (song.album) add('album', song.album.id, song.album.title, song.artistCredit);
      for (const artist of song.artists) add('artist', artist.id, artist.name);
    }
    if (tracks({ kind: 'liked', id: 'liked' }).length) add('liked', '', 'Liked Songs');
    for (const playlist of index?.playlistSummaries() ?? []) add('playlist', playlist.id, playlist.name);
    for (const [, playlist] of client.getQueriesData<PlaylistDetail>({ queryKey: queryKeys.playlists() })) {
      if (playlist?.id && Array.isArray(playlist.items)) add('playlist', playlist.id, playlist.name);
    }
    for (const { playlist } of downloads?.summary().collections ?? []) {
      if (playlist) add('playlist', playlist.id, playlist.name);
    }
    for (const mix of [...(index?.mixSummaries() ?? []), ...mixes]) add('mix', mix.id, mix.name);
    return found;
  }

  return {
    tracks,
    library: () => files().filter(song => song.inLibrary || downloads?.isDownloaded(song.id)),
    search: (query: string) => [...items().values()]
      .map(item => ({ item, score: localMatch(query, item.title, item.subtitle ? [item.subtitle] : null) }))
      .filter(({ item, score }) => score > 0 && (item.kind !== 'playlist' && item.kind !== 'mix' || tracks(item).length))
      .sort((a, b) => b.score - a.score)
      .map(({ item }) => item),
    lookup: (ids: readonly string[]) => {
      const known = items();
      return ids.flatMap(id => known.get(id) ?? []);
    },
  };
}
