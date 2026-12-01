import { artworkUrl } from '@squirmy/client-core';
import type { Artwork } from '@squirmy/contracts';
import type { ImageSource } from 'expo-image';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { PixelRatio } from 'react-native';
import { useServerUrl } from '../account/AccountProvider';
import { useDownloadManager, useKeptArtwork } from '../downloads/DownloadsProvider';
import { useStreamingCache } from '../streamingCache/context';
import { useRealtime } from './realtime';

/** The size covers are kept at with downloads. */
const keptSize = 600;

/**
 * The rendition of `artwork` for a view `size` points wide, with its ThumbHash as the
 * placeholder shown until it loads. A cover kept with a download is used when it is sharp
 * enough, or whenever the server cannot be reached. Null without artwork.
 */
export function useArtworkImage(artwork: Artwork | null | undefined, size: number): { source: ImageSource; placeholder?: ImageSource } | null {
  const serverUrl = useServerUrl();
  const kept = useKeptArtwork(artwork?.id);
  const { offline } = useRealtime();
  return useMemo(() => {
    const source = artworkSource(artwork, size, { serverUrl, kept, offline });
    if (!artwork || !source) return null;
    return { source, placeholder: artwork.thumbhash ? { thumbhash: artwork.thumbhash } : undefined };
  }, [artwork, kept, offline, serverUrl, size]);
}

/**
 * Where `useArtworkImage` loads a cover from, and the key expo-image caches it under: the kept
 * copy when it is sharp enough or the server cannot be reached, else the server's rendition.
 */
export function artworkSource(artwork: Artwork | null | undefined, size: number, { serverUrl, kept, offline }: {
  serverUrl: string; kept: string | null; offline: boolean;
}): { uri: string; cacheKey: string } | null {
  const pixels = size * PixelRatio.get();
  const uri = kept && (offline || pixels <= keptSize) ? kept : artworkUrl(serverUrl, artwork, pixels);
  if (!artwork || !uri) return null;
  return { uri, cacheKey: `${artwork.id}:${uri.slice(uri.lastIndexOf('/') + 1)}` };
}

/**
 * `artworkSource` for many covers at once, for a native list that loads its own: the same
 * source and cache key `Cover` would use, so the list and expo-image share one cache entry.
 * The function changes when kept covers come or go, or the connection does.
 */
export function useArtworkSources(): (artwork: Artwork, size: number) => { uri: string; key: string; thumbhash?: string } | undefined {
  const serverUrl = useServerUrl();
  const { offline } = useRealtime();
  const manager = useDownloadManager();
  const cache = useStreamingCache();
  const downloads = useSyncExternalStore(manager?.subscribe ?? noSubscription, manager?.getFilesVersion ?? noVersion);
  const cached = useSyncExternalStore(cache?.subscribe ?? noSubscription, cache?.getFilesVersion ?? noVersion);
  return useCallback((artwork: Artwork, size: number) => {
    void downloads;
    void cached;
    const kept = manager?.artworkUri(artwork.id) ?? cache?.artworkUri(artwork.id) ?? null;
    const source = artworkSource(artwork, size, { serverUrl, kept, offline });
    return source ? { uri: source.uri, key: source.cacheKey, ...artwork.thumbhash ? { thumbhash: artwork.thumbhash } : {} } : undefined;
  }, [cache, cached, downloads, manager, offline, serverUrl]);
}

const noSubscription = () => () => undefined;
const noVersion = () => 0;
