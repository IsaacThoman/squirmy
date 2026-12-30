/**
 * What Siri, Shortcuts and the widgets' buttons ask of the app, done with the same rules as
 * its own screens: commands go to the session (so they act on whichever device plays), and
 * only what plays for this listener is offered or started. Plain logic over `IntentDeps`, so
 * it is tested without React Native; `SystemSurfaces` gives it the app's clients.
 */
import { albumPresentation, publicArtworkUrl, mergeSearch, searchPollMs, type SearchItem, type Viewer } from '@squirmy/client-core';
import type { Artwork, HomeResponse, PlaybackContext, TrackSummary } from '@squirmy/contracts';
import type { IntentItem, MediaSuggestionItem } from '../../modules/app-intents';
import type { Api } from '../account/AccountProvider';
import { homeItemCollection } from '../library/collections';
import { mixSubtitle } from '../library/customMix';
import { loadRest, maxPlayed } from '../library/loadAll';
import type { offlineMusic } from './offlineIntents';

export type IntentDeps = {
  api: Api | null;
  serverUrl: string;
  viewer: Viewer | null;
  offline: boolean;
  /** A connected car owns explicit music selections. Transport controls keep their shared-session behavior. */
  carPlay?: boolean;
  local?: ReturnType<typeof offlineMusic>;
  signal?: AbortSignal;
  isCurrent?: () => boolean;
  /** Whether playback is currently active, so `togglePlayback`, `next` and `previous` wait for audio when playing. */
  playing?: boolean;
  /** Whether a current entry is loaded in the session; when explicitly false, playback controls refuse. */
  hasCurrent?: boolean;
  /** Whether the queue has any entries that can start on resume. */
  hasQueue?: boolean;
  canPlay: (track: TrackSummary) => boolean;
  prime: (tracks: readonly TrackSummary[]) => void;
  actions: {
    playPause: () => void;
    play: () => void;
    pause: () => void;
    next: () => void;
    previous: () => void;
    playTracks: (tracks: readonly TrackSummary[], options: { start?: number; shuffle?: boolean; context?: PlaybackContext }) => void;
    playHere: (tracks: readonly TrackSummary[], options: { start?: number; shuffle?: boolean; context?: PlaybackContext }) => boolean;
    resumeHere: () => boolean;
  };
  /** Shuffling the library stops loading pages after this long, and shuffles what it has. */
  libraryBudgetMs?: number;
  now?: () => number;
};

/**
 * What a request waits for before it is answered: the server taking the command, or for a
 * play, also the music starting (iOS lets the app start audio from the background only
 * while the intent runs).
 */
export type IntentOutcome = { wait: 'none' | 'command' | 'playback'; result: Record<string, unknown> };

/** A refusal in words Siri can say. */
export class IntentRefusal extends Error {}

export const intentText = {
  signedOut: 'Open Squirmy and sign in first.',
  offline: 'Squirmy can’t reach your server right now.',
  notFound: 'Squirmy couldn’t find that.',
  nothingPlaying: 'Nothing is playing in Squirmy.',
  unplayable: (title: string) => `Nothing in “${title}” can play right now.`,
  noLiked: 'You haven’t liked any songs yet.',
  emptyLibrary: 'Your library has no songs to shuffle yet.',
  failed: 'Squirmy couldn’t finish that request.',
  unknown: 'Squirmy can’t do that.',
} as const;

const searchLimit = 12;
const libraryBudgetMs = 4000;
const pageSize = 200;
const artworkSize = 300;

const kinds = new Set(['album', 'artist', 'playlist', 'track', 'liked', 'mix']);

function checkCurrent(deps: IntentDeps) {
  if (deps.signal?.aborted || deps.isCurrent?.() === false) throw new IntentRefusal(intentText.failed);
}

export async function runIntent(action: string, payload: Record<string, unknown>, deps: IntentDeps): Promise<IntentOutcome> {
  checkCurrent(deps);
  const command = (run: () => void): IntentOutcome => {
    run();
    return { wait: 'command', result: {} };
  };
  switch (action) {
    case 'togglePlayback': {
      if (deps.hasCurrent === false && deps.hasQueue === false) throw new IntentRefusal(intentText.nothingPlaying);
      const resuming = deps.playing === false;
      deps.actions.playPause();
      return { wait: resuming ? 'playback' : 'command', result: {} };
    }
    case 'pause':
      if (deps.hasCurrent === false) throw new IntentRefusal(intentText.nothingPlaying);
      return command(deps.actions.pause);
    case 'resume':
      if (deps.hasCurrent === false && deps.hasQueue === false) throw new IntentRefusal(intentText.nothingPlaying);
      return { ...command(deps.actions.play), wait: 'playback' };
    case 'resumeHere':
      if (deps.hasCurrent === false && deps.hasQueue === false) throw new IntentRefusal(intentText.nothingPlaying);
      if (!deps.actions.resumeHere()) throw new IntentRefusal(intentText.failed);
      return { wait: 'playback', result: {} };
    case 'next':
      if (deps.hasCurrent === false) throw new IntentRefusal(intentText.nothingPlaying);
      return { ...command(deps.actions.next), wait: deps.playing ? 'playback' : 'command' };
    case 'previous':
      if (deps.hasCurrent === false) throw new IntentRefusal(intentText.nothingPlaying);
      return { ...command(deps.actions.previous), wait: deps.playing ? 'playback' : 'command' };
    case 'play': return play(itemOf(payload.item), payload.shuffle === true, deps, deps.carPlay);
    case 'playSearch': {
      const [first] = await search(String(payload.query ?? ''), deps);
      if (!first) throw new IntentRefusal(intentText.notFound);
      checkCurrent(deps);
      return play(first, payload.shuffle === true, deps, true);
    }
    case 'playSuggestion': return play(itemOf(payload.item), payload.shuffle === true, deps, true);
    case 'shuffleLibrary': return shuffleLibrary(deps);
    case 'search': return { wait: 'none', result: { items: await search(String(payload.query ?? ''), deps) } };
    case 'lookup': return { wait: 'none', result: { items: await lookup(Array.isArray(payload.ids) ? payload.ids.map(String) : [], deps) } };
    default: throw new IntentRefusal(intentText.unknown);
  }
}

function itemOf(value: unknown): Pick<IntentItem, 'id' | 'kind' | 'title'> {
  const item = value as Partial<IntentItem> | undefined;
  if (!item || typeof item.id !== 'string' || typeof item.kind !== 'string' || !kinds.has(item.kind)) throw new IntentRefusal(intentText.notFound);
  return { id: item.id, kind: item.kind, title: typeof item.title === 'string' ? item.title : '' };
}

function online(deps: IntentDeps): Api {
  if (!deps.api || deps.offline) throw new IntentRefusal(intentText.offline);
  return deps.api;
}

/** The id after the kind: `album:<id>` is `<id>`. */
function idOf(id: string): string {
  return id.slice(id.indexOf(':') + 1);
}

function startPlayback(
  tracks: readonly TrackSummary[], shuffle: boolean, context: PlaybackContext, deps: IntentDeps, here: boolean, refusal: string,
): IntentOutcome {
  checkCurrent(deps);
  if (!tracks.some(deps.canPlay)) throw new IntentRefusal(refusal);
  deps.prime(tracks);
  if (here) {
    if (!deps.actions.playHere(tracks, { shuffle, context })) throw new IntentRefusal(intentText.failed);
  } else {
    deps.actions.playTracks(tracks, { shuffle, context });
  }
  return { wait: 'playback', result: {} };
}

async function play(item: Pick<IntentItem, 'id' | 'kind' | 'title'>, shuffle: boolean, deps: IntentDeps, here = false): Promise<IntentOutcome> {
  const start = (tracks: readonly TrackSummary[], context: PlaybackContext, title = item.title) =>
    startPlayback(tracks, shuffle, context, deps, here, intentText.unplayable(title));
  const id = idOf(item.id);
  if (deps.local) {
    const context: PlaybackContext = item.kind === 'track' ? { type: 'search', id: null, title: item.title }
      : item.kind === 'liked' ? { type: 'liked', id: null, title: 'Liked Songs' }
      : { type: item.kind, id, title: item.title };
    return start(deps.local.tracks(item), context);
  }
  const api = online(deps);
  const call = deps.signal ? { signal: deps.signal } : undefined;
  switch (item.kind) {
    case 'album': {
      const album = await api.catalog.album(id, {}, { signal: deps.signal });
      return start(album.discs.flatMap(disc => disc.tracks), { type: 'album', id: album.id, title: album.title }, album.title);
    }
    case 'playlist': {
      const playlist = await (call ? api.userdata.playlist(id, call) : api.userdata.playlist(id));
      return start(playlist.items.map(entry => entry.track), { type: 'playlist', id: playlist.id, title: playlist.name }, playlist.name);
    }
    case 'liked': {
      const first = await (call ? api.userdata.likes('track', { limit: pageSize }, call) : api.userdata.likes('track', { limit: pageSize }));
      if (!first.items.length) throw new IntentRefusal(intentText.noLiked);
      const tracks = await loadRest(first.items, first.nextCursor, (cursor, limit) => {
        checkCurrent(deps);
        return call ? api.userdata.likes('track', { cursor, limit }, call) : api.userdata.likes('track', { cursor, limit });
      }, maxPlayed, deps.signal).catch(error => {
        checkCurrent(deps);
        throw error;
      });
      return start(tracks, { type: 'liked', id: null, title: 'Liked Songs' }, 'Liked Songs');
    }
    case 'artist': {
      const artist = await api.catalog.artist(id, {}, { signal: deps.signal });
      return start(artist.topTracks, { type: 'artist', id: artist.id, title: artist.name }, artist.name);
    }
    case 'track': {
      const track = await (call ? api.catalog.track(id, {}, call) : api.catalog.track(id));
      // A song plays on its own, as one found in Search does; Autoplay goes on from it.
      return start([track], { type: 'search', id: null, title: track.title }, track.title);
    }
    case 'mix': {
      const mix = await (call ? api.radio.mix(id, call) : api.radio.mix(id));
      return start(mix.tracks, { type: 'mix', id: mix.id, title: mix.name }, mix.name);
    }
    default: throw new IntentRefusal(intentText.notFound);
  }
}

/**
 * The library's songs, shuffled. A big library is loaded page by page for a few seconds at
 * most, then what was loaded plays: Siri does not wait long.
 */
async function shuffleLibrary(deps: IntentDeps): Promise<IntentOutcome> {
  const start = (tracks: readonly TrackSummary[]) => startPlayback(tracks.slice(0, maxPlayed), true,
    { type: 'other', id: null, title: 'Songs' }, deps, Boolean(deps.carPlay), intentText.emptyLibrary);
  if (deps.local) return start(deps.local.library());
  const api = online(deps);
  const now = deps.now ?? Date.now;
  const until = now() + (deps.libraryBudgetMs ?? libraryBudgetMs);
  const tracks: TrackSummary[] = [];
  let cursor: string | undefined;
  do {
    checkCurrent(deps);
    const page = await api.catalog.tracks({ cursor, limit: pageSize, sort: 'recent' });
    tracks.push(...page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && tracks.length < maxPlayed && now() < until);
  return start(tracks);
}

/** The library's answer at once and the catalog's if it comes soon, merged as Search merges them, playable only. */
export async function search(query: string, deps: IntentDeps): Promise<IntentItem[]> {
  const q = query.trim().slice(0, 200);
  if (!q) return [];
  if (deps.local) return deps.local.search(q).slice(0, searchLimit);
  const api = online(deps);
  const params = { q, limit: searchLimit, ...api.external ? { scope: 'server' as const } : {} };
  const find = () => api.search.find(params, { signal: deps.signal });
  const first = await find().catch(() => undefined);
  checkCurrent(deps);
  if (!first) throw new IntentRefusal(intentText.offline);
  let answer = first;
  if (first.catalogStatus === 'pending') {
    await new Promise<void>(resolve => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        deps.signal?.removeEventListener('abort', onAbort);
        resolve();
      }, searchPollMs);
      deps.signal?.addEventListener('abort', onAbort, { once: true });
    });
    checkCurrent(deps);
    answer = await find().catch(() => first);
    checkCurrent(deps);
  }
  const merged = mergeSearch(answer.library, answer.catalog, deps.viewer, { query: q });
  const items = merged.top && !merged.items.some(item => sameItem(item, merged.top!)) ? [merged.top, ...merged.items] : merged.items;
  return items.filter(item => plays(item, deps)).slice(0, searchLimit).map(item => intentItem(item, deps.serverUrl));
}

function sameItem(a: SearchItem, b: SearchItem): boolean {
  return a.type === b.type && idOfSearch(a) === idOfSearch(b);
}

function idOfSearch(item: SearchItem): string {
  switch (item.type) {
    case 'album': return item.album.id;
    case 'artist': return item.artist.id;
    case 'playlist': return item.playlist.id;
    case 'mix': return item.mix.id;
    case 'track': return item.track.id;
  }
}

function plays(item: SearchItem, deps: IntentDeps): boolean {
  switch (item.type) {
    case 'album': return albumPresentation(item.album, deps.viewer) === 'normal';
    case 'track': return deps.canPlay(item.track);
    default: return true;
  }
}

export function intentItem(item: SearchItem, serverUrl: string): IntentItem {
  const art = (artwork: Artwork | null | undefined) => {
    const url = publicArtworkUrl(serverUrl, artwork, artworkSize);
    return url ? { artworkUrl: url } : {};
  };
  switch (item.type) {
    case 'album': return { id: `album:${item.album.id}`, kind: 'album', title: item.album.title, subtitle: `Album · ${item.album.artistCredit}`, ...art(item.album.artwork) };
    case 'artist': return { id: `artist:${item.artist.id}`, kind: 'artist', title: item.artist.name, subtitle: 'Artist', ...art(item.artist.image) };
    case 'playlist': return { id: `playlist:${item.playlist.id}`, kind: 'playlist', title: item.playlist.name, subtitle: `Playlist · ${item.playlist.ownerName}`, ...art(item.playlist.artworks[0]) };
    case 'mix': return { id: `mix:${item.mix.id}`, kind: 'mix', title: item.mix.name, subtitle: mixSubtitle(item.mix), ...art(item.mix.artworks[0]) };
    case 'track': return { id: `track:${item.track.id}`, kind: 'track', title: item.track.title, subtitle: `Song · ${item.track.artistCredit}`, ...art(item.track.album?.artwork) };
  }
}

/** Names for saved shortcuts' items the intents no longer remember. One the server no longer has is left out. */
async function lookup(ids: readonly string[], deps: IntentDeps): Promise<IntentItem[]> {
  if (deps.local) return deps.local.lookup(ids.slice(0, 20));
  const api = online(deps);
  const call = deps.signal ? { signal: deps.signal } : undefined;
  const found = await Promise.all(ids.slice(0, 20).map(async (id): Promise<IntentItem | null> => {
    if (id === 'liked') return { id: 'liked', kind: 'liked', title: 'Liked Songs', subtitle: 'Playlist' };
    const colon = id.indexOf(':');
    if (colon <= 0 || colon === id.length - 1) return null;
    const kind = id.slice(0, colon);
    const key = id.slice(colon + 1);
    try {
      switch (kind) {
        case 'album': return intentItem({ type: 'album', album: await (call ? api.catalog.album(key, {}, call) : api.catalog.album(key)) }, deps.serverUrl);
        case 'artist': return intentItem({ type: 'artist', artist: await (call ? api.catalog.artist(key, {}, call) : api.catalog.artist(key)) }, deps.serverUrl);
        case 'playlist': return intentItem({ type: 'playlist', playlist: await (call ? api.userdata.playlist(key, call) : api.userdata.playlist(key)) }, deps.serverUrl);
        case 'track': return intentItem({ type: 'track', track: await (call ? api.catalog.track(key, {}, call) : api.catalog.track(key)) }, deps.serverUrl);
        case 'mix': {
          const mix = await (call ? api.radio.mix(key, call) : api.radio.mix(key));
          const url = publicArtworkUrl(deps.serverUrl, mix.artworks[0], artworkSize);
          return {
            id: `mix:${mix.id}`,
            kind: 'mix',
            title: mix.name,
            subtitle: mixSubtitle(mix),
            ...(url ? { artworkUrl: url } : {}),
          };
        }
        default: return null;
      }
    } catch {
      return null;
    }
  }));
  checkCurrent(deps);
  return found.filter((item): item is IntentItem => item !== null);
}

export type DonationContext = {
  track?: TrackSummary;
  home?: HomeResponse;
  serverUrl?: string;
  keptArtwork?: (artworkId: string) => string | null;
};

/** What the session played from, as a Siri donation: only what an intent can play again. */
export function donationFor(context: PlaybackContext | null | undefined, extra?: DonationContext): MediaSuggestionItem | null {
  if (!context?.title) return null;
  let base: MediaSuggestionItem | null;
  switch (context.type) {
    case 'album':
    case 'playlist':
    case 'artist':
    case 'mix':
      base = context.id ? { id: `${context.type}:${context.id}`, kind: context.type, title: context.title } : null;
      break;
    case 'liked':
      base = { id: 'liked', kind: 'liked', title: 'Liked Songs', subtitle: 'Playlist' };
      break;
    default:
      return null;
  }
  if (!base || !extra) return base;
  const match = findHomeCollection(extra.home, base.id);
  const subtitle = base.subtitle
    ?? match?.subtitle
    ?? (base.kind === 'album' && extra.track?.artistCredit ? extra.track.artistCredit : undefined);
  const art = match?.artwork ?? match?.artworks?.[0] ?? extra.track?.album?.artwork;
  const source = art
    ? (extra.keptArtwork?.(art.id) ?? (extra.serverUrl ? publicArtworkUrl(extra.serverUrl, art, artworkSize) : null))
    : null;
  return {
    ...base,
    ...(subtitle ? { subtitle } : {}),
    ...(art ? { artwork: `${art.id}.jpg` } : {}),
    ...(source ? { artworkUrl: source } : {}),
  };
}

function findHomeCollection(home: HomeResponse | undefined, id: string) {
  if (!home) return null;
  const link = (page: string, itemId: string) => `${page}/${itemId}`;
  for (const section of home.sections) {
    if (section.kind !== 'items') continue;
    for (const item of section.items) {
      const collection = homeItemCollection(item, link);
      if (!collection || collection.kind === 'recent') continue;
      const itemId = collection.kind === 'liked' ? collection.key : `${collection.kind}:${collection.key}`;
      if (itemId === id) return collection;
    }
  }
  return null;
}

