import { mergeSearch, playlistScore, type ApiClient, type SearchItem, type Viewer } from '@squirmy/client-core';
import type { PlaylistSummary, SearchKind, SearchResults, TrackSummary } from '@squirmy/contracts';
import type { PlayOptions, PlaybackActions } from '../playback';
import type { MediaIntent } from './bridge';

export type MediaContext = {
  api: ApiClient;
  viewer: Viewer | null;
  offline: boolean;
  actions: Pick<PlaybackActions, 'playHere' | 'playRadioHere' | 'resumeHere'>;
  canPlay: (track: TrackSummary) => boolean;
  signal: AbortSignal;
  isCurrent: () => boolean;
  prime?: (tracks: readonly TrackSummary[]) => void;
};

async function findPlaylist(api: ApiClient, query: string, signal: AbortSignal): Promise<PlaylistSummary | undefined> {
  let cursor: string | undefined;
  let best: PlaylistSummary | undefined;
  let bestScore = 0;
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

function mediaQuery(intent: MediaIntent) {
  return intent.query?.trim().slice(0, 200);
}

async function findMedia(intent: MediaIntent, context: MediaContext): Promise<SearchItem | undefined> {
  const { api, offline, canPlay, viewer, signal, isCurrent } = context;
  const valid = () => !signal.aborted && isCurrent();
  const query = mediaQuery(intent);
  if (!query || offline || !valid()) return;

  let result: SearchItem | undefined;
  if (intent.mediaType === 'playlist') {
    const playlist = await findPlaylist(api, query, signal);
    if (playlist) result = { type: 'playlist', playlist };
  } else {
    const type: SearchKind | undefined = intent.mediaType === 'track' || intent.mediaType === 'artist' || intent.mediaType === 'album'
      ? intent.mediaType : undefined;
    const params = { q: query, type, limit: 12 };
    const library = api.search.library(params, { signal }).catch(() => undefined);
    // Local music can answer immediately while the catalog lookup is still running.
    const catalogRequest = api.search.catalog(params, { signal }).catch(() => undefined);
    let timer: number | ReturnType<typeof setTimeout> | undefined;
    const catalog = Promise.race<SearchResults | undefined>([
      catalogRequest,
      new Promise<undefined>(resolve => { timer = setTimeout(resolve, 1200); }),
    ]);
    const [local, remote] = await Promise.all([library, catalog]);
    clearTimeout(timer);
    const usable = (item: SearchItem | null) => item && (!type || item.type === type)
      && (item.type !== 'track' || canPlay(item.track));
    const merged = mergeSearch(local, remote, viewer, { query });
    result = usable(merged.top) ? merged.top! : merged.items.find(usable);
    if (!result && !remote && valid()) {
      const full = mergeSearch(local, await catalogRequest, viewer, { query });
      result = usable(full.top) ? full.top! : full.items.find(usable);
    }
  }
  return valid() ? result : undefined;
}

/** Resolve Siri's requested item without starting playback during the resolution phase. */
export async function resolveMedia(intent: MediaIntent, context: MediaContext) {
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
  const { api, actions, offline, canPlay, signal, isCurrent } = context;
  const valid = () => !signal.aborted && isCurrent();
  const query = mediaQuery(intent);
  if (!query && !intent.mediaId) return Boolean(intent.resume && valid() && actions.resumeHere());
  if (offline || !valid()) return false;
  const start = (tracks: readonly TrackSummary[], options: PlayOptions) => {
    if (!valid()) return false;
    context.prime?.(tracks);
    return actions.playHere(tracks, { ...options, shuffle: intent.shuffle ?? false });
  };

  const found = intent.mediaId ? undefined : await findMedia(intent, context);
  const type = intent.mediaId ? intent.mediaType : found?.type;
  if (!valid()) return false;

  switch (type) {
    case 'track': {
      const track = intent.mediaId ? await api.catalog.track(intent.mediaId) : found?.type === 'track' ? found.track : undefined;
      return Boolean(track && canPlay(track) && start([track], { start: 0, context: { type: 'search', id: null, title: query ?? track.title } }));
    }
    case 'album': {
      const id = intent.mediaId ?? (found?.type === 'album' ? found.album.id : undefined);
      if (!id) return false;
      const album = await api.catalog.album(id);
      return start(album.discs.flatMap(disc => disc.tracks), { context: { type: 'album', id: album.id, title: album.title } });
    }
    case 'playlist': {
      const id = intent.mediaId ?? (found?.type === 'playlist' ? found.playlist.id : undefined);
      if (!id) return false;
      const playlist = await api.userdata.playlist(id);
      return start(playlist.items.map(item => item.track), { context: { type: 'playlist', id: playlist.id, title: playlist.name } });
    }
    case 'artist': {
      const id = intent.mediaId ?? (found?.type === 'artist' ? found.artist.id : undefined);
      if (!id) return false;
      const artist = await api.catalog.artist(id);
      if (artist.radio && valid()) {
        const radio = await api.radio.artist(artist.id).catch(() => null);
        if (radio && valid()) return actions.playRadioHere(radio, intent.shuffle);
      }
      return start(artist.topTracks, { context: { type: 'artist', id: artist.id, title: artist.name } });
    }
    default: return false;
  }
}
