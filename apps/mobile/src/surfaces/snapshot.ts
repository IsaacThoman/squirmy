/**
 * What the widgets show and Siri suggests from, built from the session and Home. Plain data,
 * so it is tested without React Native; `SystemSurfaces` writes it into the App Group.
 */
import { artTone, madeCoverCount, mosaicCovers, publicArtworkUrl } from '@squirmy/client-core';
import type { Artwork, HomeResponse, QueueEntry, TrackSummary } from '@squirmy/contracts';
import type { MediaSuggestionItem, SurfaceItem, SurfaceNowPlaying, SurfaceSnapshot } from '../../modules/app-intents';
import { homeItemCollection } from '../library/collections';

/** Covers are fetched at this size and made smaller on the phone. */
const artworkSize = 600;
/** A large widget shows eight. */
export const recentLimit = 8;

export type SnapshotInput = {
  signedIn: boolean;
  serverUrl: string;
  now: number;
  playing: {
    current: Pick<QueueEntry, 'trackId' | 'durationMs'> | null;
    track: TrackSummary | undefined;
    playing: boolean;
    positionMs: number;
    /** The other device's name while it plays and this phone is a remote; null otherwise. */
    device: string | null;
  };
  home: HomeResponse | undefined;
  /** A cover kept on the phone (downloads, the streaming cache), as a file URL. */
  keptArtwork: (artworkId: string) => string | null;
};

export type SnapshotOutput = {
  snapshot: SurfaceSnapshot;
  artwork: Record<string, string>;
  /** True when at least one item has artwork metadata whose URL/file was unavailable. */
  missingArtwork: boolean;
};

export function surfaceSnapshot(input: SnapshotInput): SnapshotOutput {
  const artwork: Record<string, string> = {};
  let missingArtwork = false;
  const cover = (art: Artwork | null | undefined): Pick<SurfaceItem, 'artwork' | 'color'> => {
    if (!art) return {};
    const name = `${art.id}.jpg`;
    const source = input.keptArtwork(art.id) ?? publicArtworkUrl(input.serverUrl, art, artworkSize);
    if (source) artwork[name] = source;
    else missingArtwork = true;
    return { ...(source ? { artwork: name } : {}), ...(art.color ? { color: art.color } : {}) };
  };
  if (!input.signedIn) {
    return { snapshot: { version: 1, signedIn: false, nowPlaying: null, recent: [], updatedAt: input.now }, artwork, missingArtwork };
  }
  return {
    snapshot: {
      version: 1,
      signedIn: true,
      nowPlaying: nowPlaying(input, cover),
      recent: recentItems(input.home).map(({ art, arts, ...item }) => {
        const covers = arts.map(each => cover(each).artwork).filter(name => name !== undefined);
        return {
          ...item, ...cover(art),
          ...(covers.length ? { covers } : {}),
          ...(item.kind === 'mix' ? { tone: artTone(art) } : {}),
        };
      }),
      updatedAt: input.now,
    },
    artwork,
    missingArtwork,
  };
}

function nowPlaying({ playing, now }: SnapshotInput, cover: (art: Artwork | null | undefined) => Pick<SurfaceItem, 'artwork' | 'color'>): SurfaceNowPlaying | null {
  const { current, track } = playing;
  if (!current || !track) return null;
  return {
    title: track.title,
    ...(track.artistCredit ? { artist: track.artistCredit } : {}),
    ...(track.album ? { album: track.album.title } : {}),
    ...cover(track.album?.artwork),
    playing: playing.playing,
    positionMs: Math.max(0, Math.round(playing.positionMs)),
    anchorAt: now,
    durationMs: current.durationMs || track.durationMs,
    ...(playing.device ? { device: playing.device } : {}),
  };
}

type RecentItem = Omit<SurfaceItem, 'artwork' | 'color' | 'covers' | 'tone'> & {
  art: Artwork | null | undefined;
  /** The covers its drawn cover shows: four for a playlist's mosaic, up to three for a mix's row. */
  arts: Artwork[];
};

function drawnCovers(kind: SurfaceItem['kind'], artworks: readonly Artwork[]): Artwork[] {
  const covers = mosaicCovers(artworks);
  if (kind === 'mix') return covers.slice(0, madeCoverCount);
  // A playlist with fewer than four wears its first cover alone.
  return kind === 'playlist' && covers.length >= 4 ? covers.slice(0, 4) : [];
}

/** Home's Jump back in, as the widget's tiles: each opens its page in the Home tab. */
export function recentItems(home: HomeResponse | undefined): RecentItem[] {
  const section = home?.sections.find(candidate => candidate.kind === 'items' && candidate.id === 'jump-back-in');
  if (section?.kind !== 'items') return [];
  const seen = new Set<string>();
  const link = (page: string, id: string) => `${page}/${encodeURIComponent(id)}`;
  const results: RecentItem[] = [];
  for (const item of section.items) {
    const collection = homeItemCollection(item, link);
    if (!collection || collection.kind === 'recent') continue;
    const id = collection.kind === 'liked' ? collection.key : `${collection.kind}:${collection.key}`;
    if (seen.has(id)) continue;
    seen.add(id);
    results.push({
      id, kind: collection.kind, title: collection.title, subtitle: collection.subtitle,
      link: String(collection.href), art: collection.artwork ?? collection.artworks?.[0],
      arts: drawnCovers(collection.kind, collection.artworks ?? []),
    });
    if (results.length >= recentLimit) break;
  }
  return results;
}

/**
 * Items for SiriKit's Lock Screen and Control Center media suggestions: Jump back in first, then
 * Made for you mixes (deduplicated, up to `recentLimit`), each with its cached or server cover.
 */
export function suggestedMediaItems(input: {
  home: HomeResponse | undefined;
  serverUrl: string;
  keptArtwork: (artworkId: string) => string | null;
}): MediaSuggestionItem[] {
  const seen = new Set<string>();
  const link = (page: string, id: string) => `${page}/${id}`;
  const sections = ['jump-back-in', 'made-for-you']
    .map(id => input.home?.sections.find(candidate => candidate.kind === 'items' && candidate.id === id))
    .filter((section): section is Extract<HomeResponse['sections'][number], { kind: 'items' }> => section?.kind === 'items');
  const results: MediaSuggestionItem[] = [];
  for (const section of sections) {
    for (const item of section.items) {
      const collection = homeItemCollection(item, link);
      if (!collection || collection.kind === 'recent') continue;
      const id = collection.kind === 'liked' ? collection.key : `${collection.kind}:${collection.key}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const art = collection.artwork ?? collection.artworks?.[0];
      const source = art ? (input.keptArtwork(art.id) ?? publicArtworkUrl(input.serverUrl, art, artworkSize)) : null;
      results.push({
        id,
        kind: collection.kind,
        title: collection.title,
        ...(collection.subtitle ? { subtitle: collection.subtitle } : {}),
        ...(art ? { artwork: `${art.id}.jpg` } : {}),
        ...(source ? { artworkUrl: source } : {}),
      });
      if (results.length >= recentLimit) return results;
    }
  }
  return results;
}

export function suggestedMediaKey(items: readonly MediaSuggestionItem[]): string {
  return JSON.stringify(items);
}

/**
 * The snapshot without the clock, to tell whether anything shown changed: a playing song's
 * position moves on its own, so only a jump (a seek, a stall) counts.
 */
export function snapshotKey({ snapshot, artwork }: SnapshotOutput): string {
  const shown = snapshot.nowPlaying && {
    ...snapshot.nowPlaying,
    anchorAt: 0,
    // Where the song would be at a fixed time, rounded to a few seconds: steady while it plays.
    positionMs: Math.round((snapshot.nowPlaying.playing
      ? snapshot.nowPlaying.positionMs - snapshot.nowPlaying.anchorAt
      : snapshot.nowPlaying.positionMs) / 3000),
  };
  return JSON.stringify([{ ...snapshot, updatedAt: 0, nowPlaying: shown }, artwork]);
}
